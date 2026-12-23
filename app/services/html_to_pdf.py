"""把内存中的 HTML 字符串打印成 PDF（不写临时 HTML 文件）。

走的是本机 Chrome / Edge 自带的打印引擎（Chromium `Page.printToPDF`）——
与用户在浏览器里按 Ctrl+P →「另存为 PDF」是同一个排版/打印管线：

- HTML 通过 CDP `Page.setDocumentContent` 直接喂给无头浏览器，**不落临时 HTML**；
- `preferCSSPageSize=true`：纸张尺寸与边距沿用 md2print 写进 HTML 的 `@page`
  （即系统设置里「PDF转换配置表」的纸张 / 边距配置）；
- 页脚用 `displayHeaderFooter=true`，左侧是最终文件名（不含扩展名，含唯一性数字），
  右侧是 `当前页 / 总页数`；不显示 `about:blank` 之类无意义 URL；
- `printBackground=false`（与 Chrome 打印框「背景图形」不勾选一致）。md2print 在 body
  上声明了 `print-color-adjust: exact`，实测代码块/表头等底色仍会保留。

浏览器使用独立临时 profile，不碰用户正在用的浏览器实例 / profile / CDP 端口；
每次转换结束都会关闭进程并清理临时目录。多个导出请求通过 `_PDF_LOCK` 串行执行。
"""

from __future__ import annotations

import base64
import html as html_lib
import os
import shutil
import subprocess
import tempfile
import threading
import time
from pathlib import Path

from browser_agent import config as browser_config
from browser_agent.cdp import CDPClient, CDPError


class HtmlToPdfError(RuntimeError):
    """HTML→PDF 转换失败（给端点转成可读的 HTTP 错误）。"""


_PDF_LOCK = threading.Lock()
_LAUNCH_TIMEOUT = 20.0
_STEP_TIMEOUT = 60.0


def _footer_template(label: str) -> str:
    """页脚：左侧最终文件名（不含扩展名），右侧 当前页 / 总页数。"""
    safe_label = html_lib.escape(str(label or ""), quote=True)
    return (
        '<div style="width:100%; font-size:8px; color:#555; padding:0 0.2in; '
        "font-family:'Segoe UI','Microsoft YaHei',Arial,sans-serif; "
        'display:flex; justify-content:space-between; align-items:center;">'
        f"<span>{safe_label}</span>"
        '<span><span class="pageNumber"></span> / <span class="totalPages"></span></span>'
        "</div>"
    )


def _wait_devtools_port(profile_dir: Path, proc: subprocess.Popen) -> tuple[int, str]:
    """等无头浏览器把真实调试端口写进 DevToolsActivePort。"""
    port_file = profile_dir / "DevToolsActivePort"
    deadline = time.monotonic() + _LAUNCH_TIMEOUT
    while time.monotonic() < deadline:
        code = proc.poll()
        if code is not None:
            raise HtmlToPdfError(f"无头浏览器启动失败（退出码 {code}）")
        try:
            lines = port_file.read_text(encoding="utf-8", errors="ignore").splitlines()
        except OSError:
            lines = []
        if len(lines) >= 2 and lines[0].strip().isdigit() and lines[1].strip():
            return int(lines[0].strip()), lines[1].strip()
        time.sleep(0.05)
    raise HtmlToPdfError("无头浏览器启动超时")


def _stop_process(proc: subprocess.Popen | None) -> None:
    """只结束本次转换自己启动的浏览器进程（含其子进程）。"""
    if proc is None or proc.poll() is not None:
        return
    try:
        proc.terminate()
        proc.wait(timeout=5)
        return
    except Exception:  # noqa: BLE001
        pass
    try:
        if os.name == "nt":
            subprocess.run(
                ["taskkill", "/PID", str(proc.pid), "/T", "/F"],
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
                timeout=10,
            )
        else:
            proc.kill()
    except Exception:  # noqa: BLE001
        pass
    try:
        proc.wait(timeout=5)
    except Exception:  # noqa: BLE001
        pass


def _remove_profile(profile_dir: str) -> None:
    """删除本次转换自己的临时 profile（Windows 句柄释放可能稍慢，重试几次）。"""
    for _ in range(10):
        try:
            shutil.rmtree(profile_dir)
            return
        except FileNotFoundError:
            return
        except OSError:
            time.sleep(0.15)
    shutil.rmtree(profile_dir, ignore_errors=True)


def html_to_pdf(html_text: str, out_path: str | Path, *, footer_label: str = "") -> Path:
    """把 HTML 字符串用无头 Chrome/Edge 打印为 PDF，写入 out_path（返回它）。

    - HTML 只在内存里，不写临时 HTML 文件；
    - 失败抛 ``HtmlToPdfError``（中文可读原因），不会留下半截 PDF；
    - ``footer_label`` 默认取 out_path 的文件名（不含扩展名）。
    """
    if not (html_text or "").strip():
        raise HtmlToPdfError("HTML 内容为空，无法生成 PDF")
    out_path = Path(out_path)
    label = footer_label if footer_label else out_path.stem

    with _PDF_LOCK:
        try:
            browser_path, _browser_type = browser_config.discover_browser()
        except FileNotFoundError as e:
            raise HtmlToPdfError(str(e)) from e
        except Exception as e:  # noqa: BLE001
            raise HtmlToPdfError(f"无法定位 Chrome / Edge：{e}") from e

        try:
            profile_dir = tempfile.mkdtemp(prefix="studio_pdf_profile_")
        except OSError as e:
            raise HtmlToPdfError(f"无法创建临时浏览器配置目录：{e}") from e

        proc: subprocess.Popen | None = None
        client: CDPClient | None = None
        tmp_out: Path | None = None
        try:
            args = [
                browser_path,
                "--headless=new",
                "--disable-gpu",
                "--no-first-run",
                "--no-default-browser-check",
                "--disable-background-networking",
                "--disable-extensions",
                "--disable-sync",
                "--metrics-recording-only",
                "--remote-debugging-port=0",
                f"--user-data-dir={profile_dir}",
                "about:blank",
            ]
            creationflags = getattr(subprocess, "CREATE_NO_WINDOW", 0) if os.name == "nt" else 0
            try:
                proc = subprocess.Popen(
                    args,
                    stdout=subprocess.DEVNULL,
                    stderr=subprocess.DEVNULL,
                    creationflags=creationflags,
                )
            except OSError as e:
                raise HtmlToPdfError(f"无法启动无头浏览器：{e}") from e

            port, ws_path = _wait_devtools_port(Path(profile_dir), proc)
            try:
                client = CDPClient(f"ws://127.0.0.1:{port}{ws_path}", command_timeout=30.0)
            except Exception as e:  # noqa: BLE001
                raise HtmlToPdfError(f"无法连接无头浏览器：{e}") from e

            try:
                target_id = client.send("Target.createTarget", {"url": "about:blank"})["targetId"]
                session = client.attach(target_id)
                client.send("Page.enable", {}, session_id=session)
                frame_id = client.send("Page.getFrameTree", {}, session_id=session)["frameTree"]["frame"]["id"]
                client.send(
                    "Page.setDocumentContent",
                    {"frameId": frame_id, "html": html_text},
                    session_id=session,
                )
                # 等 DOM/load 和 KaTeX 字体就绪（auto-render 在 DOMContentLoaded 同步跑）。
                ready = client.send(
                    "Runtime.evaluate",
                    {
                        "expression": (
                            "new Promise(r => { const done = () => document.fonts.ready.then("
                            "() => r(document.readyState + '|' + (document.body ? document.body.innerText.length : -1)));"
                            " if (document.readyState === 'complete') done();"
                            " else window.addEventListener('load', done); })"
                        ),
                        "awaitPromise": True,
                        "returnByValue": True,
                    },
                    session_id=session,
                    timeout=_STEP_TIMEOUT,
                )
                if ready.get("exceptionDetails"):
                    raise HtmlToPdfError("页面脚本执行失败，无法准备打印")
                if not str((ready.get("result") or {}).get("value", "")).startswith("complete|"):
                    raise HtmlToPdfError("页面未完成加载，无法打印")

                printed = client.send(
                    "Page.printToPDF",
                    {
                        "printBackground": False,
                        "displayHeaderFooter": True,
                        # 显式给空白模板：传空字符串会被 Chromium 当成“未设置”，
                        # 退回默认页眉（日期 + 标题）。本需求只要页脚那两段内容。
                        "headerTemplate": "<span></span>",
                        "footerTemplate": _footer_template(label),
                        "preferCSSPageSize": True,
                    },
                    session_id=session,
                    timeout=_STEP_TIMEOUT,
                )
            except CDPError as e:
                raise HtmlToPdfError(f"浏览器打印失败：{e}") from e

            raw = printed.get("data") or ""
            if not raw:
                raise HtmlToPdfError("浏览器没有返回 PDF 数据")
            try:
                pdf_bytes = base64.b64decode(raw)
            except Exception as e:  # noqa: BLE001
                raise HtmlToPdfError(f"PDF 数据解码失败：{e}") from e
            if not pdf_bytes.startswith(b"%PDF"):
                raise HtmlToPdfError("浏览器返回的 PDF 数据无效")

            try:
                out_path.parent.mkdir(parents=True, exist_ok=True)
                tmp_out = out_path.with_name(f"{out_path.name}.tmp-{os.getpid()}-{threading.get_ident()}")
                tmp_out.write_bytes(pdf_bytes)
                os.replace(tmp_out, out_path)
            except OSError as e:
                raise HtmlToPdfError(f"无法写入 PDF 文件：{e}") from e
            return out_path
        finally:
            if client is not None:
                try:
                    client.send("Browser.close", timeout=3.0)
                except Exception:  # noqa: BLE001
                    pass
                try:
                    client.close()
                except Exception:  # noqa: BLE001
                    pass
            _stop_process(proc)
            if tmp_out is not None:
                try:
                    tmp_out.unlink(missing_ok=True)
                except OSError:
                    pass
            _remove_profile(profile_dir)
