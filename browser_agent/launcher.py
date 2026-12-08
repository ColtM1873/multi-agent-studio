"""Launch / reuse a Chromium-based browser with the DevTools protocol enabled.

Key requirements (see ID03):
  * ``--remote-debugging-port=0`` -> real port is written to ``DevToolsActivePort``.
  * ``--user-data-dir`` must point to a NON-default directory (Chrome 136+).

ID91：传入 ``profile_dir`` 时为该会话独立启动；只读写这个 profile 的
``DevToolsActivePort``，不碰全局 ``last_port``。
"""

from __future__ import annotations

import logging
import subprocess
import sys
import time
from pathlib import Path
from typing import Callable, Optional

import requests

from . import config as cfgmod
from . import studio_marker
from . import timing

logger = logging.getLogger(__name__)


class BrowserLaunchError(RuntimeError):
    pass


class BrowserLauncher:
    def __init__(
        self,
        profile_dir: Optional[str] = None,
        persist_global: bool = True,
        theme: Optional[dict] = None,
        theme_provider: Optional[Callable[[], Optional[dict]]] = None,
    ) -> None:
        self.process: Optional[subprocess.Popen] = None
        self.port: Optional[int] = None
        self.ws_url: Optional[str] = None
        self.cdp_url: Optional[str] = None
        self.user_data_dir: Optional[str] = None
        # ID91：按会话隔离浏览器时，每个实例有自己的 profile / 端口；
        # 不读写全局 config.json 的 last_port（那是单实例兼容路径）。
        self.profile_dir = str(profile_dir) if profile_dir else None
        self.persist_global = bool(persist_global)
        # BID113：多实例会话不再把 profile 永久绑在会话上。真正要启动/接管浏览器时，
        # 由 profile_provider 从全局档案池里现取「优先级最高且未被占用」的档案。
        self.profile_provider: Optional[Callable[[], Optional[str]]] = None
        # ID138：「接管已有浏览器」只能复用现有进程；端口文件缺失/不可用时宁可报错，
        # 也绝不 Popen 一个新窗口（否则会留下孤儿窗口并丢失原页面）。
        self.reuse_only: bool = False
        # 浏览器配色：theme 可直接给定；theme_provider 在真正 launch() 前现取，
        # 这样「按用户列表顺序取色 / 不重复」的分配落在实际打开浏览器的时刻。
        self.theme: Optional[dict] = theme
        self.theme_provider = theme_provider

    # 本函数于BID113引入
    def set_profile(self, profile_dir: Optional[str]) -> None:
        """切换到另一个浏览器档案（profile 目录），并清掉属于旧档案的端口状态。

        只有目录真的变了才清：同一档案断线重连时 ``self.port`` 仍然有效，
        清掉会让下一次 ``ensure_browser()`` 多等一轮端口探测。
        """
        text = str(profile_dir) if profile_dir else None
        if text == self.profile_dir:
            return
        self.profile_dir = text
        self.port = None
        self.ws_url = None
        self.cdp_url = None
        self.theme = None
        # BID114：换档案 = 与旧浏览器进程解除关系。放弃接管权时浏览器进程仍活着，
        # 但它的句柄不能再被这个会话拿去复用/终止，所以这里一并丢掉。
        self.process = None

    # ------------------------------------------------------------------ #
    # public API
    # ------------------------------------------------------------------ #
    def ensure_browser(self) -> dict:
        """Reuse a live browser if possible, otherwise launch a fresh one."""
        if self.profile_provider is not None:
            # BID113：先决定本次要用的档案。分配必须在「复用旧进程」之前完成，
            # 否则空租约会拿着旧档案的端口去复用，池子的优先级就形同虚设。
            try:
                chosen = self.profile_provider()
            except Exception:  # noqa: BLE001
                logger.exception("选择浏览器档案失败")
            else:
                if chosen:
                    self.set_profile(chosen)
        existing = self._reuse_existing()
        if existing:
            return existing
        if self.reuse_only:
            # ID138：接管路径只允许复用，绝不启动新进程。
            raise BrowserLaunchError("目标浏览器已不可用，无法接管（不会新开窗口）。")
        return self.launch()

    def launch(self) -> dict:
        browser_path, browser_type = cfgmod.discover_browser()
        # BID113：按会话隔离的实例必须显式拿到档案目录；绝不回退到单实例的全局
        # profile，否则两个会话会同时占用同一个 user-data-dir。
        if self.persist_global:
            user_data_dir = self.profile_dir or cfgmod.get_user_data_dir()  # BID113
        else:
            user_data_dir = self.profile_dir  # BID113
        if not user_data_dir:
            raise BrowserLaunchError("未分配浏览器档案，无法启动浏览器。")  # BID113
        Path(user_data_dir).mkdir(parents=True, exist_ok=True)
        self.user_data_dir = user_data_dir

        theme = self.theme
        if self.theme_provider is not None:
            try:
                provided = self.theme_provider()
                if provided:
                    theme = provided
            except Exception:  # noqa: BLE001
                logger.exception("选择浏览器配色失败，沿用当前/默认配色")
        self.theme = theme
        studio_marker.apply_profile_theme(user_data_dir, browser_type, theme)

        active_port_file = Path(user_data_dir) / "DevToolsActivePort"
        if active_port_file.exists():
            try:
                active_port_file.unlink()
            except OSError:
                pass

        args = [
            browser_path,
            "--remote-debugging-port=0",
            f"--user-data-dir={user_data_dir}",
            "--no-first-run",
            "--no-default-browser-check",
            "--disable-background-networking",
            "--disable-background-timer-throttling",
            "--disable-renderer-backgrounding",
            # 窗口被其它窗口完全遮挡时 Chrome 的 Windows 原生遮挡检测会把页面标成
            # ``document.hidden``，rAF 随之冻结：组件库的浮层入场过渡会永久停在首帧
            # （opacity 0 / 0×0），导致「可点击下拉」点不开、候选抓不到（BID072 实测）。
            # 关掉遮挡后台化 + 遮挡计算，使页面在仅被遮挡时仍保持可见/可渲染。
            "--disable-backgrounding-occluded-windows",  # BID072
            "--disable-features=Translate,BackForwardCache,AcceptCHFrame,MediaRouter,"  # BID072
            "CalculateNativeWinOcclusion",  # BID072
            # BID112：Chrome 158 实测只要带 ``--remote-debugging-port``，
            # ``navigator.webdriver`` 就恒为 true（与 ``--enable-automation`` 等效），
            # 大量站点的风控/验证码据此直接拒绝或判验证失败。关掉 Blink 的
            # ``AutomationControlled`` 特性后实测恢复为 false，且不改其它指纹。
            "--disable-blink-features=AutomationControlled",  # BID112
            # BID112：Chrome 会把 ``--disable-blink-features`` 当成「不受支持的命令行
            # 标记」并弹黄色信息栏（稳定性和安全性会有所下降）。``--test-type`` 是
            # 官方测试参数，启动器会据此跳过这条 infobar；实测 ``navigator.webdriver``
            # 仍为 false，其它指纹不变。
            "--test-type",  # BID112
            "--disable-popup-blocking",
            "--disable-prompt-on-repost",
            "--disable-sync",
            "--metrics-recording-only",
            "--password-store=basic",
            "--use-mock-keychain",
            "--remote-allow-origins=*",
            "about:blank",
        ]

        if (browser_type or "").strip().lower() == "edge":
            args[1:1] = studio_marker.edge_extension_args(user_data_dir, theme)

        creationflags = 0
        if sys.platform == "win32":
            creationflags = 0x00000008  # DETACHED_PROCESS (do not block console)

        try:
            self.process = subprocess.Popen(
                args,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
                creationflags=creationflags,
            )
        except OSError as exc:  # pragma: no cover - platform dependent
            raise BrowserLaunchError(f"启动浏览器失败: {exc}") from exc

        port = self._read_devtools_port(
            active_port_file, timeout=timing.get().launch.ready_timeout
        )
        self.port = port
        self.cdp_url = f"http://127.0.0.1:{port}/"
        ws_url = self._wait_until_ready(port, timeout=timing.get().launch.ready_timeout)
        self.ws_url = ws_url

        if self.persist_global:
            cfgmod.update_config(
                last_port=port,
                last_cdp_url=self.cdp_url,
                browser_path=browser_path,
            )
        return {"port": port, "cdp_url": self.cdp_url, "ws_url": ws_url}

    def close(self) -> None:
        if self.process and self.process.poll() is None:
            try:
                self.process.terminate()
            except OSError:
                pass
        self.process = None

    # ------------------------------------------------------------------ #
    # internals
    # ------------------------------------------------------------------ #
    def _reuse_existing(self) -> Optional[dict]:
        # 本进程拉起的浏览器已经退出：端口探测必然失败，别再为此各等一次超时。
        if self._process_exited():
            self.port = None
            self.cdp_url = None
            self.ws_url = None
            return None
        if self.port and self.ws_url and self._is_port_ready(self.port):
            return {"port": self.port, "cdp_url": self.cdp_url, "ws_url": self.ws_url}

        if self.profile_dir:
            port = self._port_from_profile()
        elif self.persist_global:  # BID113：会话实例没有档案时绝不读全局 last_port
            cfg = cfgmod.load_config()
            port = cfg.get("last_port")
        else:
            port = None  # BID113
        if isinstance(port, int) and self._is_port_ready(port):
            try:
                ws_url = self._wait_until_ready(port, timeout=timing.get().launch.reuse_timeout)
            except BrowserLaunchError:
                return None
            self.port = port
            self.cdp_url = f"http://127.0.0.1:{port}/"
            self.ws_url = ws_url
            return {"port": port, "cdp_url": self.cdp_url, "ws_url": ws_url}
        return None

    def _port_from_profile(self) -> Optional[int]:
        """从该 profile 的 ``DevToolsActivePort`` 读出端口；不依赖全局 last_port。"""
        if not self.profile_dir:
            return None
        path = Path(self.profile_dir) / "DevToolsActivePort"
        try:
            if not path.is_file():
                return None
            first = path.read_text(encoding="utf-8").splitlines()[0].strip()
            return int(first) if first.isdigit() else None
        except Exception:  # noqa: BLE001
            return None

    def _process_exited(self) -> bool:
        """本进程拉起的浏览器是否已经退出（只查进程表，不联网、瞬时返回）。"""
        if self.process is None:
            return False
        try:
            return self.process.poll() is not None
        except Exception:  # noqa: BLE001
            return False

    def current_port(self) -> Optional[int]:
        """返回该 launcher 当前可用端口（不启动浏览器）。

        这是所有「状态轮询」的热路径：会话列表 2 秒一轮、后台监控 1.5 秒一轮都要
        问一次。两个必须遵守的约束：

        * **浏览器进程已退出就直接返回**，不要再去连端口。Windows 上向一个已关闭
          的本地端口 connect 会被静默丢弃（不是立刻 RST），必须等满 connect 超时
          （``port_probe_timeout`` 默认 1 秒）。多浏览器任务里被关掉的浏览器会一直
          留在会话表里，每次轮询都白等 1~2 秒，会话选择页因此卡到几秒。
        * **同一个端口只探一次**：``launch()`` 之后 ``self.port`` 就是该 profile 的
          ``DevToolsActivePort``，再探一遍纯属重复超时（旧实现因此把单次开销翻倍）。
        """
        if self._process_exited():
            # 进程都退出了，端口/WS 地址必然失效；清掉避免被后续逻辑当成仍可复用。
            self.port = None
            self.cdp_url = None
            self.ws_url = None
            return None
        if self.port and self._is_port_ready(self.port):
            return self.port
        port = self._port_from_profile() if self.profile_dir else None
        if isinstance(port, int) and port != self.port and self._is_port_ready(port):
            self.port = port
            self.cdp_url = f"http://127.0.0.1:{port}/"
            return port
        if not self.profile_dir:
            if not self.persist_global:
                return None  # BID113：会话实例没有档案时不回退全局 last_port
            cfg = cfgmod.load_config()
            port = cfg.get("last_port")
            if isinstance(port, int) and self._is_port_ready(port):
                self.port = port
                self.cdp_url = f"http://127.0.0.1:{port}/"
                return port
        return None

    @staticmethod
    def _read_devtools_port(active_port_file: Path, timeout: float) -> int:
        deadline = time.time() + timeout
        while time.time() < deadline:
            if active_port_file.is_file():
                try:
                    text = active_port_file.read_text(encoding="utf-8").strip()
                except OSError:
                    text = ""
                if text:
                    first_line = text.splitlines()[0].strip()
                    if first_line.isdigit():
                        return int(first_line)
            time.sleep(timing.get().launch.devtools_poll_interval)
        raise BrowserLaunchError(
            "等待 DevToolsActivePort 超时；请确认浏览器已启动且 --user-data-dir 为非默认目录。"
        )

    @staticmethod
    def _is_port_ready(port: int) -> bool:
        try:
            resp = requests.get(
                f"http://127.0.0.1:{port}/json/version",
                timeout=timing.get().launch.port_probe_timeout,
            )
            return resp.status_code == 200
        except requests.RequestException:
            return False

    @staticmethod
    def _wait_until_ready(port: int, timeout: float) -> str:
        deadline = time.time() + timeout
        last_err: Optional[Exception] = None
        while time.time() < deadline:
            try:
                resp = requests.get(
                    f"http://127.0.0.1:{port}/json/version",
                    timeout=timing.get().launch.port_probe_timeout,
                )
                if resp.status_code == 200:
                    data = resp.json()
                    ws_url = data.get("webSocketDebuggerUrl")
                    if ws_url:
                        return ws_url
            except (requests.RequestException, ValueError) as exc:
                last_err = exc
            time.sleep(timing.get().launch.cdp_poll_interval)
        raise BrowserLaunchError(f"等待 CDP 就绪超时: {last_err}")
