"""桌面应用窗口：用 Edge WebView2（pywebview）承载前端界面。

把原先「浏览器里多一个标签页」的前台，换成真正独立的应用窗口：
拥有自己的标题、任务栏图标/槽位与 Alt+Tab 切换项，不再依附浏览器。

约定：
- 本模块只负责「窗口」，不碰 uvicorn / 托盘。WebView2 的 GUI 主循环必须跑在
  主线程（pywebview 强制），因此调用方要保证在主线程调用 `start()`。
- 托盘（pystray）与 uvicorn 各自跑在后台线程。
- 窗口关闭默认「隐藏到托盘」，由托盘负责恢复；只有 `quit()` 才真正关闭。
"""

from __future__ import annotations

import ctypes
import hashlib
import html as _html
import logging
import os
import sys
import threading
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent
ICON = ROOT / "icon.ico"
PROFILE_DIR = ROOT / "webview_profile"
APP_TITLE = "Multi-Agent Studio"
APP_ID = "Anomalyco.MultiAgentStudio"

_WEBVIEW2_KEY = r"SOFTWARE\WOW6432Node\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}"

# pywebview 6.2.1 在 WebView2 初始化失败时不会同步抛异常：只在 "pywebview" logger
# 记一条 ERROR，窗口已经 shown 但永远不会 loaded（空白窗口 = 本应用的近黑底色）。
# 因此必须主动监听日志 + 等首次 loaded，不能只看 available() / load_url() 是否返回。
INIT_FAILED_PREFIX = "WebView2 initialization failed"
START_LOAD_TIMEOUT = 30.0

# 启动页：在真正的界面（本地服务）就绪前先显示它，避免低配机器上直接呈现
# 「无法访问 / 连接错误」。纯内联 HTML，不依赖网络；就绪后由 navigate() 切到应用。
BOOT_HTML = """<!doctype html>
<html lang="zh"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Multi-Agent Studio</title>
<style>
  html,body{height:100%;margin:0}
  body{background:#0b0d12;color:#e8eaf0;font-family:system-ui,"Segoe UI","Microsoft YaHei",sans-serif;
       display:flex;align-items:center;justify-content:center}
  .boot{max-width:560px;padding:32px;text-align:center}
  .spin{width:46px;height:46px;margin:0 auto 24px;border-radius:50%;
        border:4px solid rgba(255,255,255,.15);border-top-color:#7c4dff;animation:sp 1s linear infinite}
  @keyframes sp{to{transform:rotate(360deg)}}
  h1{font-size:20px;margin:0 0 14px;font-weight:600}
  p{color:#9aa3b2;line-height:1.85;margin:8px 0;font-size:14px}
  .t{margin-top:18px;color:#c7cbd6;font-size:13px}
</style></head>
<body><div class="boot">
  <div class="spin"></div>
  <h1>正在启动 Multi-Agent Studio…</h1>
  <p>程序正在加载运行环境与数据库服务，请稍候。</p>
  <p>首次启动、或电脑配置较低时会更久一些（可能需要 1～2 分钟）。</p>
  <p>此窗口就绪后会自动进入界面，请不要关闭。</p>
  <div class="t">已等待 <span id="s">0</span> 秒</div>
</div>
<script>
  (function(){var n=0;setInterval(function(){n++;var e=document.getElementById('s');if(e)e.textContent=n;},1000);})();
</script>
</body></html>"""

_window = None
_target_url = None
_quitting = False
_lock = threading.Lock()
_start_failure: str | None = None


class WindowStartFailed(RuntimeError):
    """WebView2 桌面窗口在启动期没有加载出页面；调用方应回退默认浏览器。"""


def _can_write_dir(path: Path) -> bool:
    """真正往目录里写一个探针文件。

    不能只用 os.access(path, W_OK)：Windows 上它对被 ACL 拒绝的目录也可能返回 True，
    随后 WebView2 初始化失败、窗口停在空白（黑屏）状态。
    """
    try:
        path.mkdir(parents=True, exist_ok=True)
        probe = path / f".write_probe_{os.getpid()}"
        probe.write_text("ok", encoding="utf-8")
        probe.unlink()
        return True
    except OSError:
        return False


def _profile_dir_candidates() -> list[Path]:
    """WebView2 用户数据目录候选：优先安装目录（沿用原行为），再退到每用户可写目录。

    安装目录被放到只读位置、受 ACL / 安全软件限制、或在网络共享上时，WebView2 无法
    在其中创建用户数据目录，会在窗口已显示后初始化失败留下黑屏；回退目录不依赖
    程序目录权限，也避免不同副本共用同一份 Browser 进程数据。
    """
    candidates = [PROFILE_DIR]
    local = os.environ.get("LOCALAPPDATA") or str(Path.home() / "AppData" / "Local")
    if local:
        tag = hashlib.sha1(str(ROOT).encode("utf-8")).hexdigest()[:10]
        candidates.append(Path(local) / "MultiAgentStudio" / f"webview_profile_{tag}")
    return candidates


def _resolve_profile_dir() -> Path:
    for candidate in _profile_dir_candidates():
        if _can_write_dir(candidate):
            return candidate
    return PROFILE_DIR


class _WebViewInitErrorHandler(logging.Handler):
    """捕获 pywebview 异步初始化失败（后台 WinForms / WebView2 线程产生）。"""

    def emit(self, record: logging.LogRecord) -> None:
        global _start_failure
        try:
            if record.levelno < logging.ERROR:
                return
            message = record.getMessage()
        except Exception:
            return
        if INIT_FAILED_PREFIX in message and not _start_failure:
            lines = [line.strip() for line in message.strip().splitlines() if line.strip()]
            _start_failure = lines[0] if lines else INIT_FAILED_PREFIX


def _watch_first_load() -> None:
    """等启动页真正 loaded；失败/超时就销毁窗口，让 start() 抛错回退浏览器。

    既覆盖 pywebview 的错误日志（初始化立即失败），也覆盖完全没有日志、loaded 事件
    永不到来的挂起情形。正常路径下启动页是内联 HTML，通常不到一秒就 loaded。
    """
    global _quitting, _start_failure
    with _lock:
        window = _window
    if window is None:
        return
    events = getattr(window, "events", None)
    loaded = getattr(events, "loaded", None)
    closed = getattr(events, "closed", None)
    deadline = time.monotonic() + START_LOAD_TIMEOUT
    while time.monotonic() < deadline:
        if _quitting:
            return
        if _start_failure:
            break
        if loaded is not None and loaded.is_set():
            return
        if closed is not None and closed.is_set():
            return
        time.sleep(0.1)
    if _quitting:
        return
    if loaded is not None and loaded.is_set():
        return
    if not _start_failure:
        _start_failure = f"WebView2 桌面窗口在 {START_LOAD_TIMEOUT:g} 秒内没有加载出启动页"
    # tray 模式默认 hide_on_close=True：closing 处理器会在非 _quitting 时取消关闭并隐藏
    # 窗口。所以必须先把 _quitting 置位（放行关闭），否则 destroy() 只会把黑窗口藏起来，
    # webview.start() 不会返回，看门狗的浏览器回退永远不会执行。
    with _lock:
        _quitting = True
    try:
        window.destroy()
    except Exception:
        pass


# 启动失败页：后端一直起不来（端口被占用 / 数据库服务失败）时替换启动页，
# 给用户一个能看懂的原因和下一步，而不是让「已等待 N 秒」无限转下去。
BOOT_ERROR_HTML = """<!doctype html>
<html lang="zh"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Multi-Agent Studio</title>
<style>
  html,body{height:100%;margin:0}
  body{background:#0b0d12;color:#e8eaf0;font-family:system-ui,"Segoe UI","Microsoft YaHei",sans-serif;
       display:flex;align-items:center;justify-content:center}
  .box{max-width:640px;padding:32px;text-align:center}
  .icon{font-size:38px;margin-bottom:12px}
  h1{font-size:20px;margin:0 0 16px;font-weight:600}
  p{color:#c7cbd6;line-height:1.85;margin:8px 0;font-size:14px;white-space:pre-line;text-align:left}
</style></head>
<body><div class="box">
  <div class="icon">⚠️</div>
  <h1>程序没有启动成功</h1>
  <p>__MESSAGE__</p>
  <p>可从右下角托盘图标选择「退出」，然后重新启动程序。</p>
</div></body></html>"""


def _set_app_user_model_id() -> None:
    if sys.platform != "win32":
        return
    try:
        ctypes.windll.shell32.SetCurrentProcessExplicitAppUserModelID(APP_ID)
    except Exception:
        pass


def has_webview2_runtime() -> bool:
    if sys.platform != "win32":
        return False
    import winreg

    for hive in (winreg.HKEY_LOCAL_MACHINE, winreg.HKEY_CURRENT_USER):
        try:
            with winreg.OpenKey(hive, _WEBVIEW2_KEY) as key:
                winreg.QueryValueEx(key, "pv")
                return True
        except OSError:
            continue
    return False


def available() -> bool:
    try:
        import webview  # noqa: F401
    except Exception:
        return False
    return has_webview2_runtime()


def _closing_handler(window):
    def _handler():
        global _quitting
        if _quitting:
            return True
        try:
            window.hide()
        except Exception:
            pass
        return False

    return _handler


def create_main_window(
    url: str,
    *,
    hide_on_close: bool = True,
    width: int = 1280,
    height: int = 880,
    maximized: bool = False,
):
    global _window
    import webview

    _set_app_user_model_id()
    window = webview.create_window(
        APP_TITLE,
        url,
        width=width,
        height=height,
        min_size=(900, 600),
        confirm_close=False,
        background_color="#0b0d12",
        maximized=maximized,
        text_select=True,
    )
    if hide_on_close:
        window.events.closing += _closing_handler(window)
    _window = window
    return window


def create_boot_window(
    url: str,
    *,
    hide_on_close: bool = True,
    width: int = 1280,
    height: int = 880,
    maximized: bool = False,
):
    """创建窗口并先显示「正在启动…」页；服务就绪后调用 navigate() 切到应用。"""
    global _window, _target_url
    import webview

    _set_app_user_model_id()
    _target_url = url
    window = webview.create_window(
        APP_TITLE,
        html=BOOT_HTML,
        width=width,
        height=height,
        min_size=(900, 600),
        confirm_close=False,
        background_color="#0b0d12",
        maximized=maximized,
        text_select=True,
    )
    if hide_on_close:
        window.events.closing += _closing_handler(window)
    _window = window
    return window


def navigate(url: str | None = None) -> bool:
    """把窗口从启动页导航到真正的界面地址（服务就绪后调用）。"""
    with _lock:
        window = _window
    target = url or _target_url
    if window is None or not target:
        return False
    try:
        window.load_url(target)
        return True
    except Exception:
        return False


def show_boot_error(message: str) -> bool:
    """后端没起来时，把启动页换成可读的错误页（替代无限读秒）。"""
    with _lock:
        window = _window
    if window is None:
        return False
    try:
        window.load_html(BOOT_ERROR_HTML.replace("__MESSAGE__", _html.escape(message or "")))
        return True
    except Exception:
        return False


def start(debug: bool = False) -> None:
    global _start_failure
    import webview

    _start_failure = None
    profile_dir = _resolve_profile_dir()
    if profile_dir != PROFILE_DIR:
        print(
            f"[desktop] 安装目录下的 WebView2 用户数据目录不可写，已改用：{profile_dir}",
            flush=True,
        )

    kwargs = {}
    if ICON.exists():
        kwargs["icon"] = str(ICON)

    # 必须在 webview.start 前挂上：初始化失败的错误可能在 start 刚进入 GUI 循环时就产生。
    init_error_handler = _WebViewInitErrorHandler()
    pywebview_logger = logging.getLogger("pywebview")
    pywebview_logger.addHandler(init_error_handler)
    try:
        webview.start(
            gui="edgechromium",
            debug=debug,
            private_mode=False,
            storage_path=str(profile_dir),
            func=_watch_first_load,
            **kwargs,
        )
    finally:
        pywebview_logger.removeHandler(init_error_handler)

    reason = _start_failure
    if reason:
        # 从 webview.start() 正常返回后抛给调用方：tray.py / run.py / lite 的
        # 现有 except 分支会继续执行「等后端就绪 → 打开默认浏览器」，而不是留黑窗。
        raise WindowStartFailed(reason)


def current_url() -> str:
    """窗口当前加载的地址（拿不到时返回空串）。用来区分「已进入应用界面」与「还停在启动页」。

    `get_current_url()` 会等 `loaded` 事件（最多 20s）；页面正在导航时直接返回空串，
    避免把 `/api/focus` 卡住。
    """
    with _lock:
        window = _window
    if window is None:
        return ""
    try:
        loaded = getattr(getattr(window, "events", None), "loaded", None)
        if loaded is not None and not loaded.is_set():
            return ""
        return str(window.get_current_url() or "")
    except Exception:
        return ""


def show_window() -> bool:
    """把窗口唤到前台；返回 False 表示窗口不可用（已销毁 / GUI 未就绪 / 正在退出）。

    调用方（`/api/focus`）必须把这个结果如实返回：残留进程的 HTTP 可能还活着，
    但窗口已经唤不出来，不能让它冒充「已打开的本程序」。
    """
    with _lock:
        window = _window
        quitting = _quitting
    if window is None or quitting:
        return False
    try:
        # GUI 未初始化（webview.start 尚未跑完）时 window.gui 为 None，
        # 此时 show() 会阻塞在 shown 事件上直到超时，不能算「已唤出」。
        if getattr(window, "gui", None) is None:
            return False
        window.show()
        window.restore()
        return True
    except Exception:
        return False


def quit() -> None:
    global _quitting
    with _lock:
        _quitting = True
        window = _window
    if window is not None:
        try:
            window.destroy()
        except Exception:
            pass
