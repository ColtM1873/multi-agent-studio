"""直接打印的浏览器部分：打开已生成的 PDF，并帮忙调出打印窗口。

这条链路和 ``html_to_pdf.py`` 的无头导出不同：这里需要的是一个**可见**的
Chrome / Edge 窗口，并且打印完成后仍留给用户继续操作（选打印机、取消等），
不能自动关闭。

实现要点：

- 浏览器仍用 ``browser_agent.config.discover_browser()`` 寻找（与上一轮
  HTML→PDF 转换一致），不依赖 Windows 的 PDF 文件关联；
- 使用独立的持久化打印 profile + 临时 CDP 端口，不碰浏览器接管使用的
  profile 池 / 颜色 / 悬浮球；
- 在 PDF 页面目标上用 CDP ``Input.dispatchKeyEvent`` 真正发送 Ctrl+P，
  等待 ``chrome://print/`` 或 ``edge://print/`` 打印预览目标出现；
- 设置开启时，继续点击打印预览 Shadow DOM 中的「使用系统对话框打印」入口。
  Chrome 使用 ``#systemDialogLink``；Edge 使用 ``#system-dialog``，且后者
  可能要先展开「更多设置」。
"""

from __future__ import annotations

import hashlib
import logging
import os
import subprocess
import tempfile
import threading
import time
from pathlib import Path

from browser_agent import config as browser_config
from browser_agent.cdp import CDPClient, CDPError

logger = logging.getLogger(__name__)


class DirectPrintBrowserError(RuntimeError):
    """直接打印的浏览器环节失败（中文可读原因）。"""


_BASE_DIR = Path(__file__).resolve().parents[2]
_BROWSER_LOCK = threading.Lock()
_CLIENT: CDPClient | None = None
_PROC: subprocess.Popen | None = None
_PROFILE_DIR: Path | None = None

_PREVIEW_PREFIXES = ("chrome://print", "edge://print")
_BLANK_PAGE_URLS = {
    "about:blank",
    "chrome://newtab/",
    "chrome://new-tab-page/",
    "edge://newtab/",
}
_LAUNCH_TIMEOUT = 20.0
_PAGE_LOAD_TIMEOUT = 20.0
_PRINT_WINDOW_TIMEOUT = 15.0


def _profile_dir() -> Path:
    """专用打印浏览器档案目录（按安装目录区分，避免多个副本互抢 profile）。"""
    global _PROFILE_DIR
    if _PROFILE_DIR is None:
        key = hashlib.sha1(str(_BASE_DIR).encode("utf-8")).hexdigest()[:12]
        root = Path(tempfile.gettempdir()) / "MultiAgentStudio" / f"direct-print-{key}"
        root.mkdir(parents=True, exist_ok=True)
        _PROFILE_DIR = root
    return _PROFILE_DIR


def _read_devtools_port(port_file: Path) -> tuple[int, str] | None:
    try:
        lines = port_file.read_text(encoding="utf-8", errors="ignore").splitlines()
    except OSError:
        return None
    if len(lines) < 2:
        return None
    port_text = lines[0].strip()
    ws_path = lines[1].strip()
    if not port_text.isdigit() or not ws_path:
        return None
    return int(port_text), ws_path


def _try_reuse_client() -> CDPClient | None:
    """同一专用 profile 的打印浏览器还活着时，直接连回它。"""
    info = _read_devtools_port(_profile_dir() / "DevToolsActivePort")
    if not info:
        return None
    port, ws_path = info
    client: CDPClient | None = None
    try:
        client = CDPClient(f"ws://127.0.0.1:{port}{ws_path}", command_timeout=3.0)
        client.send("Browser.getVersion", {}, timeout=3.0)
        client.command_timeout = 30.0
        return client
    except Exception:  # noqa: BLE001 - 旧浏览器已退出或端口已失效
        if client is not None:
            try:
                client.close()
            except Exception:  # noqa: BLE001
                pass
        return None


def _launch_client() -> CDPClient:
    try:
        browser_path, _browser_type = browser_config.discover_browser()
    except Exception as exc:  # noqa: BLE001
        raise DirectPrintBrowserError(str(exc)) from exc

    profile_dir = _profile_dir()
    port_file = profile_dir / "DevToolsActivePort"
    try:
        port_file.unlink()
    except FileNotFoundError:
        pass
    except OSError:
        pass

    args = [
        browser_path,
        "--remote-debugging-port=0",
        f"--user-data-dir={profile_dir}",
        "--no-first-run",
        "--no-default-browser-check",
        "--disable-background-networking",
        "--disable-sync",
        "--disable-extensions",
        "about:blank",
    ]
    creationflags = getattr(subprocess, "DETACHED_PROCESS", 0) if os.name == "nt" else 0
    try:
        proc = subprocess.Popen(
            args,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            creationflags=creationflags,
        )
    except OSError as exc:
        raise DirectPrintBrowserError(f"无法启动用于打印的浏览器：{exc}") from exc

    deadline = time.monotonic() + _LAUNCH_TIMEOUT
    info = None
    while time.monotonic() < deadline:
        info = _read_devtools_port(port_file)
        if info:
            break
        time.sleep(0.1)
    if not info:
        raise DirectPrintBrowserError("等待打印浏览器启动超时")

    port, ws_path = info
    client: CDPClient | None = None
    try:
        client = CDPClient(f"ws://127.0.0.1:{port}{ws_path}", command_timeout=30.0)
        client.send("Browser.getVersion", {}, timeout=5.0)
    except Exception as exc:  # noqa: BLE001
        if client is not None:
            try:
                client.close()
            except Exception:  # noqa: BLE001
                pass
        raise DirectPrintBrowserError(f"无法连接打印浏览器：{exc}") from exc

    global _PROC
    _PROC = proc
    return client


def _ensure_client() -> CDPClient:
    global _CLIENT
    if _CLIENT is not None:
        try:
            _CLIENT.send("Browser.getVersion", {}, timeout=5.0)
            return _CLIENT
        except Exception:  # noqa: BLE001 - 用户关闭了打印浏览器
            try:
                _CLIENT.close()
            except Exception:  # noqa: BLE001
                pass
            _CLIENT = None

    client = _try_reuse_client()
    if client is None:
        client = _launch_client()
    _CLIENT = client
    return client


def _target_infos(client: CDPClient) -> list[dict]:
    result = client.send("Target.getTargets", {}, timeout=8.0)
    return list(result.get("targetInfos") or [])


def _is_print_preview(target: dict) -> bool:
    return str(target.get("url") or "").startswith(_PREVIEW_PREFIXES)


def _open_pdf_target(client: CDPClient, pdf_path: Path) -> tuple[str, str]:
    """把 PDF 打开为一个页面目标，返回 ``(target_id, session_id)``。

    新启动的浏览器会有一个初始空白标签页：直接导航它，避免每次多留一个
    空白标签。打印浏览器里已有其它标签时再新开一个页面。
    """
    uri = pdf_path.resolve().as_uri()

    target_id: str | None = None
    session_id: str | None = None
    try:
        blank = next(
            (
                t
                for t in _target_infos(client)
                if t.get("type") == "page"
                and str(t.get("url") or "") in _BLANK_PAGE_URLS
            ),
            None,
        )
        if blank:
            target_id = str(blank["targetId"])
            session_id = client.attach(target_id)
            client.send("Page.enable", {}, session_id=session_id, timeout=10.0)
            client.send("Page.navigate", {"url": uri}, session_id=session_id, timeout=10.0)
    except Exception:  # noqa: BLE001 - 空白页复用失败就退回新建标签
        target_id = None
        session_id = None

    if not target_id or not session_id:
        try:
            target_id = str(
                client.send(
                    "Target.createTarget",
                    {"url": uri, "background": False},
                    timeout=15.0,
                )["targetId"]
            )
            session_id = client.attach(target_id)
            client.send("Page.enable", {}, session_id=session_id, timeout=10.0)
        except CDPError as exc:
            raise DirectPrintBrowserError(f"无法在浏览器里打开 PDF：{exc}") from exc

    # 让新开的页面/窗口到前台；Edge 在后台时 Ctrl+P 可能不生效。
    try:
        client.send("Target.activateTarget", {"targetId": target_id}, timeout=8.0)
    except CDPError:
        pass
    try:
        client.send("Page.bringToFront", {}, session_id=session_id, timeout=8.0)
    except CDPError:
        pass
    return target_id, session_id


def _wait_for_pdf_document(client: CDPClient, session_id: str) -> None:
    deadline = time.monotonic() + _PAGE_LOAD_TIMEOUT
    while time.monotonic() < deadline:
        try:
            result = client.send(
                "Runtime.evaluate",
                {
                    "expression": (
                        "({ready: document.readyState || '', "
                        "type: String(document.contentType || '')})"
                    ),
                    "returnByValue": True,
                },
                session_id=session_id,
                timeout=4.0,
            )
            value = (result.get("result") or {}).get("value") or {}
            if value.get("ready") == "complete" and value.get("type") == "application/pdf":
                # PDF 插件真正开始绘制后 Ctrl+P 才稳定；给一个很短的落定时间。
                time.sleep(0.35)
                return
        except CDPError:
            pass
        time.sleep(0.15)
    raise DirectPrintBrowserError("PDF 页面没有在预期时间内加载完成")


def _send_ctrl_p(client: CDPClient, session_id: str) -> None:
    key_params = {
        "modifiers": 2,  # Ctrl
        "code": "KeyP",
        "windowsVirtualKeyCode": 80,
        "nativeVirtualKeyCode": 80,
    }
    try:
        client.send(
            "Input.dispatchKeyEvent",
            {"type": "rawKeyDown", "key": "P", **key_params},
            session_id=session_id,
            timeout=10.0,
        )
        client.send(
            "Input.dispatchKeyEvent",
            {"type": "keyUp", "key": "p", **key_params},
            session_id=session_id,
            timeout=10.0,
        )
    except CDPError as exc:
        raise DirectPrintBrowserError(f"向 PDF 页面发送 Ctrl+P 失败：{exc}") from exc


def _wait_for_print_preview(
    client: CDPClient, before_ids: set[str]
) -> dict:
    """等 Ctrl+P 打开打印预览；兼容浏览器复用已有预览目标的情况。"""
    deadline = time.monotonic() + _PRINT_WINDOW_TIMEOUT
    any_preview_since: float | None = None
    while time.monotonic() < deadline:
        previews = [t for t in _target_infos(client) if _is_print_preview(t)]
        for target in previews:
            if str(target.get("targetId") or "") not in before_ids:
                return target
        if previews:
            # 极少数浏览器版本会复用此前的 print target；不要因为不是“新 id”
            # 就一直等到超时。
            if any_preview_since is None:
                any_preview_since = time.monotonic()
            elif time.monotonic() - any_preview_since > 2.0:
                return previews[0]
        time.sleep(0.15)
    raise DirectPrintBrowserError("已打开 PDF，但浏览器没有弹出打印窗口")


_SYSTEM_DIALOG_JS = r"""
(() => {
  const find = (root, id) => {
    if (root.getElementById) {
      const direct = root.getElementById(id);
      if (direct) return direct;
    }
    for (const el of root.querySelectorAll('*')) {
      if (el.id === id) return el;
      if (el.shadowRoot) {
        const found = find(el.shadowRoot, id);
        if (found) return found;
      }
    }
    return null;
  };
  // Chrome 158: #systemDialogLink；Edge 159: #system-dialog（可能在折叠的
  // “更多设置”里）。按稳定的 id 找，不依赖当前语言下的按钮文字。
  const link = find(document, 'systemDialogLink') || find(document, 'system-dialog');
  if (!link) {
    const toggle = find(document, 'more-settings-toggle');
    if (toggle && toggle.getAttribute('aria-expanded') === 'false') toggle.click();
    return 'waiting';
  }
  link.click();
  return 'clicked';
})()
"""

_SYSTEM_DIALOG_RECT_JS = r"""
(() => {
  const find = (root, id) => {
    if (root.getElementById) {
      const direct = root.getElementById(id);
      if (direct) return direct;
    }
    for (const el of root.querySelectorAll('*')) {
      if (el.id === id) return el;
      if (el.shadowRoot) {
        const found = find(el.shadowRoot, id);
        if (found) return found;
      }
    }
    return null;
  };
  const link = find(document, 'systemDialogLink') || find(document, 'system-dialog');
  if (link) {
    link.scrollIntoView({block: 'center', inline: 'nearest'});
    const r = link.getBoundingClientRect();
    if (r.width > 0 && r.height > 0) {
      return {state: 'found', x: r.left + r.width / 2, y: r.top + r.height / 2};
    }
  }
  const toggle = find(document, 'more-settings-toggle');
  if (toggle && toggle.getAttribute('aria-expanded') === 'false') toggle.click();
  return {state: link ? 'hidden' : 'waiting'};
})()
"""


def _preview_target_exists(client: CDPClient, target_id: str) -> bool:
    try:
        return any(
            str(t.get("targetId") or "") == target_id for t in _target_infos(client)
        )
    except CDPError:
        return False


def _dispatch_mouse_click(client: CDPClient, session_id: str, x: float, y: float) -> None:
    """在打印预览页面里发一次真正的鼠标左键点击（Edge 的系统入口需要它）。"""
    client.send(
        "Input.dispatchMouseEvent",
        {"type": "mouseMoved", "x": x, "y": y},
        session_id=session_id,
        timeout=5.0,
    )
    client.send(
        "Input.dispatchMouseEvent",
        {
            "type": "mousePressed",
            "x": x,
            "y": y,
            "button": "left",
            "buttons": 1,
            "clickCount": 1,
        },
        session_id=session_id,
        timeout=5.0,
    )
    client.send(
        "Input.dispatchMouseEvent",
        {
            "type": "mouseReleased",
            "x": x,
            "y": y,
            "button": "left",
            "buttons": 0,
            "clickCount": 1,
        },
        session_id=session_id,
        timeout=5.0,
    )


def _request_system_dialog(client: CDPClient, preview_target_id: str) -> bool:
    """点击打印预览里的“使用系统对话框打印”入口。

    返回是否成功切换到了系统打印对话框。Chrome 点击后预览目标会被关闭并换成
    系统打印窗口；Edge 的预览页刚出现时第一次点击可能只完成“更多设置”
    展开/加载，需要隔一会儿再点一次才真正切换，因此这里会重试并以后续
    预览目标是否消失作为成功判据（不依赖窗口标题/系统语言）。
    """
    deadline = time.monotonic() + 15.0
    session_id: str | None = None
    while time.monotonic() < deadline:
        if not _preview_target_exists(client, preview_target_id):
            return False
        if session_id is None:
            try:
                session_id = client.attach(preview_target_id)
            except CDPError:
                if not _preview_target_exists(client, preview_target_id):
                    return False
                time.sleep(0.2)
                continue
        try:
            result = client.send(
                "Runtime.evaluate",
                {"expression": _SYSTEM_DIALOG_JS, "returnByValue": True},
                session_id=session_id,
                timeout=5.0,
            )
            value = (result.get("result") or {}).get("value")
        except CDPError:
            if not _preview_target_exists(client, preview_target_id):
                return True
            # 预览页可能重载了 renderer；丢掉旧 session 再重新 attach。
            session_id = None
            continue
        if value == "clicked":
            # Chrome 点击后预览目标会立刻销毁；给目标切换/窗口创建留一点时间。
            # 如果目标还在，继续走下面的“真实鼠标点击”（Edge 的入口需要它）。
            settle = time.monotonic() + 1.0
            while time.monotonic() < settle:
                if not _preview_target_exists(client, preview_target_id):
                    return True
                time.sleep(0.1)

        # Edge 159：直接 a.click() 不一定触发真正的系统对话框；用 CDP 发一次
        # 可信的鼠标左键点击，并在第一次点击后按需重试（打印预览刚出现时
        # 可能需要先展开/加载「更多设置」）。
        try:
            rr = client.send(
                "Runtime.evaluate",
                {"expression": _SYSTEM_DIALOG_RECT_JS, "returnByValue": True},
                session_id=session_id,
                timeout=5.0,
            )
            info = (rr.get("result") or {}).get("value") or {}
            if isinstance(info, dict) and info.get("state") == "found":
                time.sleep(0.15)
                _dispatch_mouse_click(
                    client, session_id, float(info["x"]), float(info["y"])
                )
                settle = time.monotonic() + 1.5
                while time.monotonic() < settle:
                    if not _preview_target_exists(client, preview_target_id):
                        return True
                    time.sleep(0.1)
        except (CDPError, KeyError, TypeError, ValueError):
            if not _preview_target_exists(client, preview_target_id):
                return True
            session_id = None
        time.sleep(0.2)
    return False


def open_pdf_and_print(
    pdf_path: str | Path, *, auto_system_dialog: bool = False
) -> dict:
    """在可见 Chrome / Edge 中打开 PDF 并发送 Ctrl+P。

    返回的结构固定包含：
    ``print_window`` / ``system_dialog_requested`` / ``system_dialog`` / ``error``。
    即使打印窗口环节失败，调用方仍应保留已经写出的 PDF 并告知用户路径。
    浏览器不会在这里被关闭：它要留给用户继续操作打印预览/系统对话框。
    """
    path = Path(pdf_path)
    result = {
        "print_window": False,
        "system_dialog_requested": bool(auto_system_dialog),
        "system_dialog": False,
        "error": "",
    }
    if not path.is_file():
        result["error"] = "要打印的 PDF 文件不存在"
        return result

    with _BROWSER_LOCK:
        try:
            client = _ensure_client()
            _target_id, session_id = _open_pdf_target(client, path)
            _wait_for_pdf_document(client, session_id)
            before = {
                str(t.get("targetId") or "")
                for t in _target_infos(client)
                if _is_print_preview(t)
            }
            _send_ctrl_p(client, session_id)
            preview = _wait_for_print_preview(client, before)
            result["print_window"] = True
            if auto_system_dialog:
                preview_id = str(preview.get("targetId") or "")
                result["system_dialog"] = _request_system_dialog(client, preview_id)
                if not result["system_dialog"]:
                    result["error"] = (
                        "已打开浏览器打印窗口，但未找到“使用系统对话框打印”入口；"
                        "请在打印窗口里手动点击它"
                    )
            return result
        except DirectPrintBrowserError as exc:
            result["error"] = str(exc)
            return result
        except Exception as exc:  # noqa: BLE001 - 浏览器环节绝不能吞掉已生成的 PDF
            logger.exception("直接打印的浏览器环节失败")
            result["error"] = f"{type(exc).__name__}: {exc}"
            return result
