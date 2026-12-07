"""按会话路由、按全局档案池分配浏览器实例（ID91 / BID113）。

每个 ``(agent_id, thread_id)`` 拥有独立的：

* ``BrowserLauncher`` / ``BrowserController``；
* CDP 端口（各自 ``--remote-debugging-port=0``）；
* 标签页 LRU 表（仍在每个浏览器进程内部，不分桶）；
* 暂停标志。

BID113 起 **浏览器档案（profile）不再永久绑在会话上**：档案放在一个全局池里，
按创建时间作为优先级序列；会话真正要打开浏览器时才从池里租一个「当前没有被
占用」的档案，浏览器窗口关闭（进程消失）即归还。池里的档案全被占用时才新建，
新档案追加到序列末尾。

BID114 起支持**不关闭浏览器进程的接管权转移**：会话可以「放弃浏览器接管权」，
浏览器窗口继续开着并被打成可接管状态；另一个没有浏览器的会话可以「接管已有
浏览器」，自动领养优先级最高的那个并重连 CDP（页面、登录态、标签页全部保留）。
contextvar 仍只用于把一次工具调用路由到正确的 controller / 暂停标志；
**不**参与标签页 LRU 或配额（见 BID086）。
"""

from __future__ import annotations

import colorsys
import contextlib
import contextvars
import hashlib
import json
import logging
import os
import random
import re
import shutil
import threading
import time
import uuid
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, field
from datetime import datetime
from pathlib import Path

from browser_agent.config import ROOT
from browser_agent.controller import BrowserController
from browser_agent.launcher import BrowserLauncher

from app.config.settings import (
    DEFAULT_BROWSER_BORDER_COLOR,
    DEFAULT_BROWSER_TEXT_COLOR,
    load_settings,
    normalize_hex_color,
)

logger = logging.getLogger(__name__)

SessionKey = tuple[str, str]

_PROFILES_FILE = "browser_profiles.json"
# BID113：browser_profiles.json 从「会话 → profile」升级为「全局档案池」。
_PROFILES_VERSION = 2
_PROFILE_DIR_ROOT = ".chrome-profiles/pool"
_PROFILE_GRACE_SECONDS = 30.0
# BID138：端口探测是 I/O，必须并发且锁外做（详见 _probe_ports_concurrently）。
_PORT_PROBE_WORKERS = 8


# 本函数于BID113引入
def _profile_id_for_dir(profile_dir: object) -> str:
    """由 profile 目录生成稳定 id（迁移旧版「会话 → profile」映射时使用）。"""
    text = str(profile_dir or "").strip().replace("\\", "/").lower()
    digest = hashlib.sha1(text.encode("utf-8")).hexdigest()[:12]
    return f"p-{digest}"


# 本函数于BID113引入
def _new_profile_id() -> str:
    return f"p-{uuid.uuid4().hex[:12]}"

_current_session_key: contextvars.ContextVar[SessionKey | None] = contextvars.ContextVar(
    "current_browser_session_key", default=None
)
_current_controller: contextvars.ContextVar[BrowserController | None] = contextvars.ContextVar(
    "current_browser_controller", default=None
)


def _now() -> str:
    return datetime.now().strftime("%Y-%m-%d %H:%M:%S")


def _now_us() -> str:
    """带微秒的时间戳：档案池的创建/最近使用时刻需要分得出先后（BID113）。"""
    return datetime.now().strftime("%Y-%m-%d %H:%M:%S.%f")


def _slug(value: str, limit: int = 28) -> str:
    text = str(value or "").strip()
    text = re.sub(r"[^0-9a-zA-Z\u4e00-\u9fa5_-]+", "-", text)
    text = text.strip("-_")
    if not text:
        text = "session"
    return text[:limit]


def _hex_to_rgb(color: str) -> tuple[int, int, int]:
    text = color.lstrip("#")
    return int(text[0:2], 16), int(text[2:4], 16), int(text[4:6], 16)


def _rgb_to_hex(r: float, g: float, b: float) -> str:
    return "#" + "".join(f"{max(0, min(255, int(round(v)))):02x}" for v in (r, g, b))


def _auto_text_color(border: str) -> str:
    """给随机生成的边框色配一个可读的字体色（白 / 深灰）。"""
    r, g, b = _hex_to_rgb(border)
    brightness = 0.299 * r + 0.587 * g + 0.114 * b
    return "#ffffff" if brightness < 150 else "#1f2937"


def _random_browser_theme(used_borders: set[str]) -> dict:
    """生成一个边框色不与当前会话重复的随机配色。"""
    for _ in range(256):
        hue = random.random()
        saturation = random.uniform(0.58, 0.78)
        lightness = random.uniform(0.36, 0.56)
        r, g, b = colorsys.hls_to_rgb(hue, lightness, saturation)
        border = _rgb_to_hex(r * 255, g * 255, b * 255)
        if border not in used_borders:
            return {"border_color": border, "text_color": _auto_text_color(border)}
    # 极端情况下（随机空间被占满）用黄金角兜底，仍保证不与已用边框重复。
    for i in range(360):
        hue = (i * 0.61803398875) % 1.0
        r, g, b = colorsys.hls_to_rgb(hue, 0.48, 0.68)
        border = _rgb_to_hex(r * 255, g * 255, b * 255)
        if border not in used_borders:
            return {"border_color": border, "text_color": _auto_text_color(border)}
    return {"border_color": DEFAULT_BROWSER_BORDER_COLOR, "text_color": DEFAULT_BROWSER_TEXT_COLOR}


def _normalize_theme(theme: object) -> dict | None:
    if not isinstance(theme, dict):
        return None
    border = normalize_hex_color(theme.get("border_color"), DEFAULT_BROWSER_BORDER_COLOR)
    text = normalize_hex_color(theme.get("text_color"), DEFAULT_BROWSER_TEXT_COLOR)
    return {"border_color": border, "text_color": text}


@dataclass
class BrowserSession:
    key: SessionKey
    agent_id: str
    thread_id: str
    agent_name: str
    profile_dir: str
    controller: BrowserController
    # BID113：本次会话从全局档案池租用的档案 id（空 = 还没打开过浏览器 / 已归还）。
    # ``profile_at`` 是租用时刻，给「刚租下、浏览器还在启动」留宽限期，避免被别的
    # 会话当成空闲档案抢走。
    profile_id: str | None = None
    profile_at: float = 0.0
    paused: bool = False
    # 当前浏览器正在使用的配色（浏览器关闭后由 probe 清空，释放给后续会话）。
    theme: dict | None = None
    # 最近一次分配/确认配色的时间；probe 用它给「浏览器正在启动」留出宽限期。
    theme_at: float = 0.0
    # 该配色是否已经被一个真正连上的浏览器确认过。启动期（还没连上）和
    # 运行后再关闭要区别对待：前者保留 30 秒宽限，后者连续两次探测失败即可释放。
    _theme_connected: bool = False
    created_at: str = field(default_factory=_now)
    _probe_at: float = 0.0
    _probe_connected: bool = False
    _probe_port: int | None = None
    _disconnect_count: int = 0


def _config_has_browser_takeover(cfg) -> bool:
    """本 multi-agent 是否开启了浏览器接管。

    主 agent 与所有子 agent 中**只有一个**能开启（配置页隐藏其余开关，API 保存时校验），
    但判定时两边都要看：子 agent 开启后，同一个会话同样需要这个浏览器实例。
    """
    try:
        if bool(getattr(cfg.main_agent, "browser_takeover", False)):
            return True
    except Exception:  # noqa: BLE001
        pass
    for sub in getattr(cfg, "sub_agents", None) or []:
        if bool(getattr(sub, "browser_takeover", False)):
            return True
    return False


@contextlib.contextmanager
def use_browser_session(agent_id: str, thread_id: str, agent_name: str = ""):
    """把当前上下文路由到某会话的浏览器 controller。"""
    try:
        from app.deps import browser_session_manager, config_store

        try:
            cfg = config_store.load(agent_id)
        except Exception:  # noqa: BLE001
            # 离线测试 / 配置已被删除：不要把测试会话写成真实 profile。
            yield None
            return
        if not _config_has_browser_takeover(cfg):
            yield None
            return
        agent_name = agent_name or cfg.name or agent_id
    except Exception:  # noqa: BLE001
        yield None
        return
    session = browser_session_manager.get(agent_id, thread_id, agent_name)
    token_key = _current_session_key.set(session.key)
    token_ctrl = _current_controller.set(session.controller)
    try:
        yield session
    finally:
        _current_controller.reset(token_ctrl)
        _current_session_key.reset(token_key)


def current_browser_session() -> BrowserSession | None:
    key = _current_session_key.get()
    if not key:
        return None
    try:
        from app.deps import browser_session_manager

        return browser_session_manager.peek(*key)
    except Exception:  # noqa: BLE001
        return None


def current_browser_controller() -> BrowserController:
    ctrl = _current_controller.get()
    if ctrl is not None:
        return ctrl
    return BrowserController.instance()


def current_browser_key() -> SessionKey | None:
    return _current_session_key.get()


class BrowserSessionManager:
    def __init__(self, config_store) -> None:
        self.config_store = config_store
        self._sessions: dict[SessionKey, BrowserSession] = {}
        self._lock = threading.RLock()
        self._profiles_path = Path(config_store._dir) / _PROFILES_FILE
        self._profiles: dict[str, dict] = {}
        self._monitor_thread: threading.Thread | None = None
        self._monitor_stop = threading.Event()
        # 程序重启后，内存里的 ``_sessions`` 是空的，但浏览器进程可能还活着。
        # BID113：按「档案」登记存活进程（key = profile_id），用于占位与接管。
        self._live_profiles: dict[str, dict] = {}
        # BID115：``status()`` 在会话尚未建内存时按档案表恢复；浏览器已关时
        # 端口探测要等满超时，这里对「刚确认过没有」的 key 做几秒节流。
        self._own_live_miss: dict[SessionKey, float] = {}
        self._discovery_thread: threading.Thread | None = None
        self._load_profiles()
        self._start_profile_discovery()

    # ------------------------------------------------------------------ #
    # 全局浏览器档案池（BID113）
    # ------------------------------------------------------------------ #
    # 优先级序列 = ``seq`` 升序（创建越早优先级越高）；新建档案追加到末尾。
    # 档案是否「被占用」只看两处：某个仍在内存里的会话正租着它，或
    # ``_live_profiles`` 里有仍存活的浏览器进程。浏览器窗口关闭后，probe 会
    # 归还租约，档案自然回到池子里供后续会话复用。
    def _load_profiles(self) -> None:
        try:
            raw = json.loads(self._profiles_path.read_text(encoding="utf-8"))
        except Exception:  # noqa: BLE001
            raw = None
        if isinstance(raw, dict) and isinstance(raw.get("profiles"), dict):
            self._profiles = {
                str(pid): dict(item)
                for pid, item in raw["profiles"].items()
                if isinstance(item, dict)
            }
            self._normalize_profiles()
            return
        if isinstance(raw, dict) and raw:
            self._migrate_legacy_profiles(raw)
            return
        self._profiles = {}

    # 本函数于BID113引入
    def _normalize_profiles(self) -> None:
        """补齐 id / seq，并丢掉升级前的 released 标记。"""
        max_seq = -1
        missing: list[str] = []
        for pid, item in self._profiles.items():
            item.setdefault("id", pid)
            try:
                seq = int(item.get("seq"))
            except (TypeError, ValueError):
                missing.append(pid)
                continue
            if seq < 0:
                missing.append(pid)
                continue
            item["seq"] = seq
            max_seq = max(max_seq, seq)
        for pid in missing:
            max_seq += 1
            self._profiles[pid]["seq"] = max_seq
        for item in self._profiles.values():
            item.pop("released", None)
            item.pop("released_at", None)

    # 本函数于BID113引入
    def _migrate_legacy_profiles(self, raw: dict) -> None:
        """把旧版「会话 → profile」映射导入全局池。

        旧条目的 key 是 ``agent_id\\u241fthread_id``，值里带 ``profile_dir`` /
        ``created_at`` / ``theme``。这里一条都不丢：按创建时间排序后作为初始优先级，
        文本相同的目录只保留一条（合并最近使用信息与配色快照）。
        """
        legacy: list[tuple[str, int, str, dict]] = []
        for order, (pkey, item) in enumerate(raw.items()):
            if not isinstance(item, dict):
                continue
            if not str(item.get("profile_dir") or "").strip():
                continue
            legacy.append((str(item.get("created_at") or ""), order, str(pkey), item))
        legacy.sort(key=lambda row: (row[0], row[1]))

        profiles: dict[str, dict] = {}
        for seq, (_, _, pkey, item) in enumerate(legacy):
            pid = _profile_id_for_dir(item.get("profile_dir"))
            existing = profiles.get(pid)
            if existing is not None:
                theme = _normalize_theme(item.get("theme"))
                if theme and not existing.get("theme"):
                    existing["theme"] = theme
                continue
            agent_id = str(item.get("agent_id") or "")
            thread_id = str(item.get("thread_id") or "")
            if (not agent_id or not thread_id) and "\u241f" in pkey:
                agent_id, thread_id = pkey.split("\u241f", 1)
            profile = {
                "id": pid,
                "profile_dir": str(item["profile_dir"]),
                "created_at": str(item.get("created_at") or _now()),
                "seq": seq,
                "last_used_at": str(item.get("reused_at") or item.get("created_at") or ""),
                "last_agent_id": agent_id,
                "last_thread_id": thread_id,
                "last_agent_name": str(item.get("agent_name") or ""),
            }
            theme = _normalize_theme(item.get("theme"))
            if theme:
                profile["theme"] = theme
            if item.get("released"):  # 旧版「已释放」= 原会话已删除 → 新语义归并为弃养
                profile["relinquished"] = True
            profiles[pid] = profile
        self._profiles = profiles
        # 迁移前留一份原文件，避免用户的登录态映射被悄然改写后无法回溯。
        backup = self._profiles_path.with_name("browser_profiles.v1.bak.json")
        try:
            if self._profiles_path.exists() and not backup.exists():
                shutil.copy2(self._profiles_path, backup)
        except OSError:
            logger.exception("备份旧 browser_profiles.json 失败")
        self._save_profiles()
        logger.info("浏览器档案池：已把 %s 条旧 profile 记录迁移到全局池", len(profiles))

    def _save_profiles(self) -> None:
        try:
            self._profiles_path.parent.mkdir(parents=True, exist_ok=True)
            tmp = self._profiles_path.with_name(self._profiles_path.name + ".tmp")
            tmp.write_text(
                json.dumps(
                    {"version": _PROFILES_VERSION, "profiles": self._profiles},
                    ensure_ascii=False,
                    indent=2,
                ),
                encoding="utf-8",
            )
            os.replace(tmp, self._profiles_path)
        except Exception:  # noqa: BLE001
            logger.exception("保存 browser_profiles.json 失败")

    @staticmethod
    def _profile_path(profile_dir: object) -> Path | None:
        text = str(profile_dir or "").strip()
        if not text:
            return None
        path = Path(text)
        return path if path.is_absolute() else (ROOT / path)

    @classmethod
    def _port_from_profile_dir(cls, profile_dir: object) -> int | None:
        """从某个 profile 的 DevToolsActivePort 读端口（只读文件，不发请求）。"""
        path = cls._profile_path(profile_dir)
        if path is None:
            return None
        active = path / "DevToolsActivePort"
        try:
            if not active.is_file():
                return None
            first = active.read_text(encoding="utf-8").splitlines()[0].strip()
            return int(first) if first.isdigit() else None
        except Exception:  # noqa: BLE001
            return None

    # 本函数于BID113引入
    def _profile_has_port_file(self, profile_id: str) -> bool:
        item = self._profiles.get(profile_id)
        if item is None:
            return False
        path = self._profile_path(item.get("profile_dir"))
        return bool(path is not None and (path / "DevToolsActivePort").is_file())

    # 本函数于BID113引入
    def _ordered_profile_ids(self) -> list[str]:
        """优先级序列：创建越早越靠前；seq 相同再按 created_at / id 稳定排序。"""
        return [
            pid
            for pid, _ in sorted(
                self._profiles.items(),
                key=lambda pair: (
                    int(pair[1].get("seq") or 0),
                    str(pair[1].get("created_at") or ""),
                    str(pair[0]),
                ),
            )
        ]

    # 本函数于BID113引入
    def _next_profile_seq(self) -> int:
        return (
            max((int(item.get("seq") or 0) for item in self._profiles.values()), default=-1)
            + 1
        )

    # 本函数于BID113引入
    def _create_profile_locked(self) -> str:
        pid = _new_profile_id()
        rel = f"{_PROFILE_DIR_ROOT}/{pid}"
        path = (ROOT / rel).resolve()
        path.mkdir(parents=True, exist_ok=True)
        self._profiles[pid] = {
            "id": pid,
            "profile_dir": rel,
            "created_at": _now_us(),
            "seq": self._next_profile_seq(),
        }
        self._save_profiles()
        logger.info("新建浏览器档案 %s（池内档案全部被占用）", rel)  # BID113
        return pid

    # 本函数于BID113引入
    def _profile_dir_of(self, profile_id: str) -> str | None:
        item = self._profiles.get(profile_id)
        if item is None:
            return None
        path = self._profile_path(item.get("profile_dir"))
        if path is None:
            return None
        try:
            path.mkdir(parents=True, exist_ok=True)
        except OSError:
            logger.exception("创建浏览器档案目录失败: %s", path)
            return None
        return str(path)

    # 本函数于BID113引入
    def _profile_port_alive(self, profile_id: str) -> bool:
        item = self._profiles.get(profile_id)
        if item is None:
            return False
        port = self._port_from_profile_dir(item.get("profile_dir"))
        if port is None:
            return False
        try:
            return BrowserLauncher._is_port_ready(port)
        except Exception:  # noqa: BLE001
            return False

    # 本函数于BID113引入
    def _live_entry_locked(self, profile_id: str, port: int | None = None) -> dict | None:
        """构造 ``_live_profiles`` 条目（存活浏览器的事实快照）。

        BID114/BID115：用户显式放弃或「浏览器还开着时删除会话」都归并为
        ``relinquished``；旧版 ``owner_released`` 只作兼容读取。弃养档案在
        磁盘上仍保留 ``last_agent_id``/``last_thread_id``，但它已经**不属于**
        那个会话：程序重启后既不能给原会话着色，也不能被原会话自动领回。
        因此这里把归属键清空并打 ``abandoned``；它仍留在 ``_live_profiles``
        里占色，也可通过「接管已有浏览器」显式领养。
        """
        item = self._profiles.get(profile_id)
        if item is None:
            return None
        if port is None:
            port = self._port_from_profile_dir(item.get("profile_dir"))
        if port is None:
            return None
        entry = {
            "agent_id": str(item.get("last_agent_id") or ""),
            "thread_id": str(item.get("last_thread_id") or ""),
            "agent_name": str(item.get("last_agent_name") or ""),
            "port": port,
            "theme": _normalize_theme(item.get("theme")),
            "checked_at": time.monotonic(),
        }
        if item.get("relinquished") or item.get("owner_released"):
            # 新语义：删除会话（浏览器仍开着）与用户点「放弃」都归并为弃养。
            # ``owner_released`` 只作为旧版数据兼容读取，不再新写。
            entry["agent_id"] = ""
            entry["thread_id"] = ""
            entry["agent_name"] = ""
            entry["abandoned"] = True
        return entry

    # 本函数于BID113引入
    def _mark_live_locked(self, profile_id: str) -> bool:
        entry = self._live_entry_locked(profile_id)
        if entry is None:
            return False
        try:
            if not BrowserLauncher._is_port_ready(int(entry["port"])):
                return False
        except Exception:  # noqa: BLE001
            return False
        self._live_profiles[profile_id] = entry
        self._ensure_monitor()
        return True

    # 本函数于BID113引入
    def _live_port_ready_locked(self, profile_id: str) -> bool:
        live = self._live_profiles.get(profile_id)
        if not live:
            return False
        port = live.get("port")
        if not isinstance(port, int):
            return False
        try:
            return BrowserLauncher._is_port_ready(port)
        except Exception:  # noqa: BLE001
            return False

    # 本函数于BID114引入
    @staticmethod
    def _profile_is_abandoned(item: dict | None) -> bool:
        """该档案背后是否有一个「可被其他会话接管」的存活浏览器。

        * 用户点击「放弃浏览器接管权」→ ``relinquished``；
        * 删除会话时浏览器还开着 → 新语义同样写 ``relinquished``（逻辑归并，
          不再新写 ``owner_released``）；``owner_released`` 只兼容旧数据；
        * 极旧数据没有所有者信息 → 也视为可接管，避免留下永远没人认领的窗口。
        """
        item = item or {}
        if item.get("relinquished") or item.get("owner_released"):
            return True
        return not item.get("last_agent_id") and not item.get("last_thread_id")

    # 本函数于BID138引入
    @staticmethod
    def _probe_ports_concurrently(
        items: list[tuple[str, int]],
    ) -> set[str]:
        """并发探测多个 ``(profile_id, port)``，返回端口真正就绪的档案 id。

        **必须在 manager 锁外调用**（ID101/ID137 第 8 条：每 2 秒一次的
        ``/api/browser/status`` 与 ``/api/sessions`` 只读内存，不能被网络 I/O 拖住）。

        为什么必须并发：浏览器关掉之后 ``DevToolsActivePort`` 文件仍留在档案
        目录里，而部分 Windows 环境对「没有进程监听」的 loopback 端口不返回
        RST，而是丢弃 SYN —— ``BrowserLauncher._is_port_ready()`` 于是要等满
        ``timing.launch.port_probe_timeout``（默认 1 秒）才判失败。弃养档案
        越多，串行探测就越接近「档案数 × 1 秒」，那正是「点接管卡 5~6 秒」的
        来源（BID138）。
        """
        unique: dict[str, int] = {}
        for pid, port in items:
            if isinstance(port, int):
                unique.setdefault(pid, port)
        ready: set[str] = set()
        if not unique:
            return ready
        workers = max(1, min(_PORT_PROBE_WORKERS, len(unique)))
        with ThreadPoolExecutor(
            max_workers=workers, thread_name_prefix="browser-port-probe"
        ) as pool:
            pending = {
                pool.submit(BrowserLauncher._is_port_ready, port): pid
                for pid, port in unique.items()
            }
            for future, pid in pending.items():
                try:
                    if future.result():
                        ready.add(pid)
                except Exception:  # noqa: BLE001
                    continue
        return ready

    # 本函数于BID114引入；BID138 起改为锁外并发探测
    def _discover_abandoned(self) -> set[str]:
        """把磁盘上「可接管但还没进内存」的存活浏览器登记进 ``_live_profiles``。

        程序刚启动时 discovery 线程可能还没扫到这个档案；用户点「接管已有浏览器」
        必须当场再确认一次，否则会误报「当前没有可接管的弃养浏览器」。
        只处理已标记可接管的档案（``relinquished`` / 旧 ``owner_released`` / 无主），
        不会碰普通归属。

        BID138：探测从「锁内逐个串行」改成「锁内取快照 → 锁外并发探测 → 锁内登记」。
        返回本次确认存活并登记的档案 id 集合。
        """
        with self._lock:
            pending: list[tuple[str, int]] = []
            for pid in self._ordered_profile_ids():
                if pid in self._live_profiles:
                    continue
                if not self._profile_is_abandoned(self._profiles.get(pid)):
                    continue
                item = self._profiles.get(pid) or {}
                port = self._port_from_profile_dir(item.get("profile_dir"))
                if isinstance(port, int):
                    pending.append((pid, port))
        if not pending:
            return set()
        ready = self._probe_ports_concurrently(pending)
        if not ready:
            return set()
        registered: set[str] = set()
        with self._lock:
            for pid, port in pending:
                if pid not in ready or pid in self._live_profiles:
                    continue
                # 探测期间档案可能被租走/被别的会话接管：复查仍是弃养才登记。
                if not self._profile_is_abandoned(self._profiles.get(pid)):
                    continue
                entry = self._live_entry_locked(pid, port=port)
                if entry is None or not entry.get("abandoned"):
                    continue
                self._live_profiles[pid] = entry
                registered.add(pid)
            if registered:
                self._ensure_monitor()
        return registered

    # 本函数于BID114引入；BID138 起改为锁外并发探测
    def _find_abandoned_live(self) -> str | None:
        """按优先级（档案创建时间）找第一个可接管的弃养浏览器。

        BID138：先锁内按 ``seq`` 取出候选快照，再锁外并发探测，最后锁内按原顺序
        返回第一个仍存活的；探测失败的条目照旧从 ``_live_profiles`` 剔除。
        这样「只有 1 台活着、其余都已关闭」的现实场景不再逐个付 1 秒超时。
        """
        with self._lock:
            candidates: list[tuple[str, int | None]] = []
            for pid in self._ordered_profile_ids():
                if pid not in self._live_profiles:
                    continue
                if not self._profile_is_abandoned(self._profiles.get(pid)):
                    continue
                port = self._live_profiles[pid].get("port")
                candidates.append((pid, port if isinstance(port, int) else None))
        if not candidates:
            return None
        ready = self._probe_ports_concurrently(
            [(pid, port) for pid, port in candidates if port is not None]
        )
        with self._lock:
            for pid, port in candidates:
                if port is not None and pid in ready:
                    # 探测期间可能被接走/释放：落状态前重新确认一次。
                    if pid in self._live_profiles and self._profile_is_abandoned(
                        self._profiles.get(pid)
                    ):
                        return pid
                    continue
                self._live_profiles.pop(pid, None)
        return None

    # 本函数于BID114引入
    def has_abandoned_browser(self) -> bool:
        """是否存在可被接管的弃养浏览器（只读内存，绝不联网）。"""
        with self._lock:
            for pid in self._live_profiles:
                if self._profile_is_abandoned(self._profiles.get(pid)):
                    return True
        return False

    # 本函数于BID113引入
    def _used_profile_ids(
        self,
        sessions,
        exclude: BrowserSession | None = None,
    ) -> set[str]:
        """当前仍被占用的档案 id 集合（与颜色占用判定同构）。"""
        now = time.monotonic()
        used: set[str] = set()
        for item in sessions:
            if item is exclude or not item.profile_id:
                continue
            occupied = bool(item._probe_connected)
            if not occupied:
                if item._theme_connected:
                    # 曾经连上过：连续两次探测失败才视为真正关闭。
                    occupied = item._disconnect_count < 2
                else:
                    # 刚租下、浏览器还在启动：30 秒宽限 + 进程仍存活时继续占着。
                    occupied = (
                        now - item.profile_at <= _PROFILE_GRACE_SECONDS
                    ) or self._launch_pending(item)
            if occupied:
                used.add(item.profile_id)
        used.update(self._live_profiles)
        return used

    # 本函数于BID113引入
    def _release_lease_locked(self, session: BrowserSession) -> None:
        session.profile_id = None
        session.profile_dir = ""
        session.profile_at = 0.0
        session.theme = None
        session.theme_at = 0.0
        session._theme_connected = False
        session._probe_connected = False
        session._probe_port = None
        session._disconnect_count = 0
        launcher = getattr(session.controller, "launcher", None)
        if launcher is not None:
            launcher.set_profile(None)

    # 本函数于BID114引入
    def _abandon_session_locked(self, session: BrowserSession) -> bool:
        """让一个会话与当前浏览器档案解除关系（不关闭浏览器进程）。

        新语义下「被删除的会话」与「用户点放弃」归并为同一条弃养线：

        * 浏览器仍存活 → 档案写 ``relinquished``，live 条目变成 abandoned
          （空归属键），之后只能通过「接管已有浏览器」显式领养；
        * 浏览器已关 / 本来就没打开 → 只退租，**不写任何标记**，删除会话
          对全局档案池没有任何影响（旧版 ``owner_released`` 不再新写）。

        返回是否真的留下了一个仍存活的浏览器进程。
        """
        pid = session.profile_id
        keep_live = False
        port = session._probe_port
        if port is None:
            try:
                port = session.controller.browser_port()
            except Exception:  # noqa: BLE001
                port = None
        if port is None and pid and pid in self._profiles:
            # 兜底：会话的探测缓存可能还没建立；直接读档案的 DevToolsActivePort。
            port = self._port_from_profile_dir(self._profiles[pid].get("profile_dir"))
        if pid and pid in self._profiles and port and BrowserLauncher._is_port_ready(port):
            item = self._profiles[pid]
            theme = _normalize_theme(session.theme)
            if theme:
                item["theme"] = dict(theme)
            item["relinquished"] = True
            item.pop("owner_released", None)
            entry = self._live_entry_locked(pid, port=port)
            if entry is not None:
                self._live_profiles[pid] = entry
                keep_live = True
            self._save_profiles()
        self._release_lease_locked(session)
        session.paused = False
        return keep_live

    # 本函数于BID114引入
    @staticmethod
    def _detach_session_browser(session: BrowserSession) -> None:
        """在 manager 锁**之外**断开会话的 CDP 连接。

        锁顺序：``detach_browser`` 会拿 controller 的 ``_op_lock``/``_connect_lock``；
        浏览器工具线程则可能持 controller 锁再回头拿 manager 锁。若 manager 锁
        包住这里，就会 ABBA 死锁，所以必须先锁外断开、再锁内标记退租。
        """
        try:
            session.controller.detach_browser()
        except Exception:  # noqa: BLE001
            logger.exception("断开浏览器 CDP 连接失败（不影响放弃接管权）")

    # 本函数于BID113引入
    def _lease_profile_locked(
        self,
        session: BrowserSession,
        profile_id: str,
        *,
        live: bool = False,
    ) -> str | None:
        """把某个档案租给会话；``live=True`` 表示接管仍在运行的浏览器。"""
        path = self._profile_dir_of(profile_id)
        if path is None:
            return None
        item = self._profiles[profile_id]
        session.profile_id = profile_id
        session.profile_dir = path
        session.profile_at = time.monotonic()
        session._disconnect_count = 0
        launcher = getattr(session.controller, "launcher", None)
        if launcher is not None:
            launcher.set_profile(path)
            if live:
                # 接管的浏览器保持它原来的颜色；新启动的进程由 theme_provider 重新取色。
                live_item = self._live_profiles.get(profile_id) or {}
                # 已经有存活端口：直接记成已连接，避免「刚接管、监控还没探到」的
                # 30 秒空窗里被别的会话当成空闲档案领走。
                port = live_item.get("port")
                if isinstance(port, int):
                    session._probe_connected = True
                    session._probe_port = port
                    session._probe_at = time.monotonic()
                session._theme_connected = True
                theme = _normalize_theme(live_item.get("theme")) or _normalize_theme(
                    item.get("theme")
                )
                if theme:
                    session.theme = theme
                    session.theme_at = time.monotonic()
                    launcher.theme = theme
        item["last_used_at"] = _now_us()
        item["last_agent_id"] = session.agent_id
        item["last_thread_id"] = session.thread_id
        item["last_agent_name"] = session.agent_name
        # BID113/BID114：档案重新出租，旧的删除/放弃标记作废。
        item.pop("owner_released", None)
        item.pop("relinquished", None)
        if live:
            self._live_profiles.pop(profile_id, None)
        self._save_profiles()
        logger.debug(
            "浏览器档案 %s 租给 %s / %s（live=%s）",
            profile_id,
            session.agent_id,
            session.thread_id,
            live,
        )
        return path

    # 本函数于BID138引入
    def _own_live_candidates_locked(
        self, session: BrowserSession
    ) -> list[tuple[str, int]]:
        """锁内：列出本会话「上次使用者」名下、未弃养的浏览器候选（含端口）。

        BID138：只做快照（读档案 / 读 ``DevToolsActivePort``），不发任何网络
        请求；探测由调用方在锁外完成。这样 ``get()`` 不再把 1 秒级的端口超时
        带进 manager 锁里。
        """
        candidates: list[tuple[str, int]] = []
        for pid in self._ordered_profile_ids():
            item = self._profiles.get(pid) or {}
            # BID114/BID115：弃养（含旧数据 owner_released）只能走「接管已有浏览器」，
            # 不能被程序重启/下一次运行自动拿回去。
            if item.get("relinquished") or item.get("owner_released"):
                continue
            live = self._live_profiles.get(pid)
            if live is not None and live.get("abandoned"):
                continue
            if (
                str(item.get("last_agent_id") or ""),
                str(item.get("last_thread_id") or ""),
            ) != session.key:
                continue
            port = live.get("port") if live is not None else None
            if not isinstance(port, int):
                port = self._port_from_profile_dir(item.get("profile_dir"))
            if isinstance(port, int):
                candidates.append((pid, port))
        return candidates

    # 本函数于BID113引入
    def _adopt_own_live_locked(self, session: BrowserSession) -> bool:
        """程序重启后，把本会话上次留下的存活浏览器直接接回来（不启动新进程）。

        BID115：程序刚启动时 discovery 线程可能还没扫完，``_live_profiles``
        为空。这里先按磁盘档案表把「上次使用者就是本会话」的存活浏览器登记
        进来，再走统一的租用逻辑；否则用户点「放弃浏览器接管权」时会被
        误报「当前会话没有可放弃的存活浏览器」。

        本函数是**锁内串行**版本，给 ``_acquire_profile()`` 这类本来就在锁内
        的路径用；``get()`` 走锁外并发的 ``_adopt_own_live()``。
        """
        for pid, port in self._own_live_candidates_locked(session):
            try:
                ready = BrowserLauncher._is_port_ready(port)
            except Exception:  # noqa: BLE001
                ready = False
            if not ready:
                self._live_profiles.pop(pid, None)
                continue
            if self._lease_profile_locked(session, pid, live=True):
                return True
        return False

    # 本函数于BID138引入
    def _adopt_own_live(self, session: BrowserSession) -> bool:
        """``_adopt_own_live_locked`` 的锁外并发版本（``get()`` 专用）。

        端口探测在 manager 锁外并发完成；只有「确认活着」的档案才回锁内租用。
        租用前复查 ``session.profile_id``，避免探测窗口里被别的路径抢先租上。
        """
        with self._lock:
            candidates = self._own_live_candidates_locked(session)
        if not candidates:
            return False
        ready = self._probe_ports_concurrently(candidates)
        with self._lock:
            for pid, _port in candidates:
                if session.profile_id:
                    return True
                if pid in ready:
                    if self._lease_profile_locked(session, pid, live=True):
                        return True
                    continue
                self._live_profiles.pop(pid, None)
        return False

    # 本函数于BID115引入
    def _recover_own_live(self, agent_id: str, thread_id: str) -> int | None:
        """程序重启后，按「上次使用者」找回本会话仍在监听的浏览器端口。

        只读内存 + 档案上的端口，不创建 ``BrowserSession``、不连 CDP。用于
        ``/api/browser/status``：用户刚点进会话时 discovery 线程可能还没扫完，
        这里现场确认一次，前端就能直接看到「打开浏览器」绿灯与「放弃接管权」。
        用户显式放弃（``relinquished``）的档案不参与恢复。
        """
        key = (agent_id, thread_id)
        with self._lock:
            live_candidates: list[tuple[str, int]] = []
            for pid, live in list(self._live_profiles.items()):
                if live.get("abandoned"):
                    continue
                if (
                    str(live.get("agent_id") or ""),
                    str(live.get("thread_id") or ""),
                ) != key:
                    continue
                port = live.get("port")
                if isinstance(port, int):
                    live_candidates.append((pid, port))
            miss_at = self._own_live_miss.get(key)
            candidates: list[tuple[str, int]] = []
            for pid in self._ordered_profile_ids():
                item = self._profiles.get(pid) or {}
                if item.get("relinquished"):
                    continue
                if (
                    str(item.get("last_agent_id") or ""),
                    str(item.get("last_thread_id") or ""),
                ) != key:
                    continue
                port = self._port_from_profile_dir(item.get("profile_dir"))
                if isinstance(port, int):
                    candidates.append((pid, port))
        # 端口探测（最多 1 秒/个）必须在 manager 锁外做，否则会拖住
        # /api/sessions 这类同样每 2 秒轮询、只读内存的接口（ID101）。
        # BID138：候选之间并发探测，再按原顺序取第一个就绪的——同一会话可能
        # 换过好几个档案，串行探测会把每次 status 轮询拖成「候选数 × 1 秒」。
        ready_live = self._probe_ports_concurrently(live_candidates)
        with self._lock:
            for pid, port in live_candidates:
                if pid in ready_live:
                    self._own_live_miss.pop(key, None)
                    self._ensure_monitor()
                    return port
                self._live_profiles.pop(pid, None)
        with self._lock:
            # 只有「没有候选档案」时 miss 才值得缓存；有候选但端口还没就绪
            # （浏览器正在启动）必须继续探测，别让前端在启动窗口里显示「接管」。
            if (
                not candidates
                and miss_at is not None
                and time.monotonic() - miss_at < 5.0
            ):
                return None
        ready_disk = self._probe_ports_concurrently(candidates)
        with self._lock:
            for pid, port in candidates:
                if pid not in ready_disk:
                    continue
                entry = self._live_entry_locked(pid, port=port)
                if entry is not None and not entry.get("abandoned"):
                    self._live_profiles[pid] = entry
                    self._own_live_miss.pop(key, None)
                    self._ensure_monitor()
                    return port
        with self._lock:
            # 只有「确实没有候选档案」才缓存 miss。有候选但端口暂时没就绪
            # （浏览器正在启动）时不缓存，下一轮轮询继续确认，避免前端在
            # 启动窗口里仍显示「接管」并让用户点到它。
            if not candidates and not live_candidates:
                self._own_live_miss[key] = time.monotonic()
        return None

    # 本函数于BID113引入
    def _acquire_profile(self, session: BrowserSession) -> str | None:
        """在真正启动浏览器之前，从全局池里给会话分配一个档案。

        「打开浏览器」在会话已经拥有浏览器时是绿灯禁用的，正常重启的恢复
        由 ``status()`` 完成；这里只负责：**会话尚未绑定 profile** 的兜底
        绑定（Agent 工具 / 提示接管 / 直接 API 进入连接链路），以及在没有
        本会话旧浏览器时租空闲档案 / 新建。它绝不接管弃养池，也绝不接管
        别的会话仍开着的浏览器（那只能走「接管已有浏览器」）。

        顺序：
        1. 本会话已有租约且仍然有效 → 继续用（断线重连不换档案）；
        2. 兜底绑定本会话上次留下的存活浏览器（只认自己的 last_*，不碰弃养）；
        3. 按优先级序列找第一个没有被任何会话 / 存活进程占用的档案；
           仍存活的档案只登记进 ``_live_profiles``（占位/着色），不租用；
        4. 全都被占用 → 新建一个，追加到序列末尾。
        """
        with self._lock:
            # 1) 已租用：确认没有在极端竞态里被别的会话抢走。
            if session.profile_id and session.profile_id in self._profiles:
                other = next(
                    (
                        item
                        for item in self._sessions.values()
                        if item is not session and item.profile_id == session.profile_id
                    ),
                    None,
                )
                if other is None:
                    path = self._profile_dir_of(session.profile_id)
                    if path is not None:
                        session.profile_dir = path
                        return path
                self._release_lease_locked(session)

            # 2) 兜底绑定本会话自己的存活浏览器（正常重启由 status 恢复，
            #    此时「打开浏览器」已绿灯禁用，用户不会走到这里）。
            if self._adopt_own_live_locked(session):
                return session.profile_dir

            # 3) 优先级最高、浏览器已关闭的空闲档案。
            used = self._used_profile_ids(self._sessions.values(), exclude=session)
            for pid in self._ordered_profile_ids():
                if pid in used:
                    continue
                if self._profile_port_alive(pid):
                    # 仍开着的浏览器绝不租给「打开浏览器」：它属于原会话或
                    # 弃养池。弃养/旧 owner_released 会在这里被登记为 abandoned。
                    self._mark_live_locked(pid)
                    continue
                # 浏览器已关：档案回到池里；旧 relinquished/owner_released 标记
                # 由 _lease_profile_locked 清掉，不会永久占着池位。
                path = self._lease_profile_locked(session, pid)
                if path:
                    return path

            # 4) 全被占用 → 新建并追加到优先级序列末尾。
            pid = self._create_profile_locked()
            return self._lease_profile_locked(session, pid)

    def _start_profile_discovery(self) -> None:
        if self._monitor_stop.is_set():
            return
        if self._discovery_thread is not None and self._discovery_thread.is_alive():
            return
        # BID113：只要还有档案留着 DevToolsActivePort，就值得扫描——浏览器可能
        # 是上一个进程启动的，仍占着某个档案（与是否带主题无关）。
        if not any(self._profile_has_port_file(pid) for pid in self._profiles):
            return
        self._discovery_thread = threading.Thread(
            target=self._discover_live_profiles,
            name="browser-profile-discovery",
            daemon=True,
        )
        self._discovery_thread.start()

    def _discover_live_profiles(self) -> None:
        """找出程序重启后仍在监听的浏览器档案（后台线程，慢一点没关系）。"""
        try:
            with self._lock:
                items = [(pid, dict(item)) for pid, item in self._profiles.items()]
            for pid, item in items:
                if self._monitor_stop.is_set():
                    return
                port = self._port_from_profile_dir(item.get("profile_dir"))
                if port is None:
                    continue
                try:
                    connected = BrowserLauncher._is_port_ready(port)
                except Exception:  # noqa: BLE001
                    connected = False
                if not connected:
                    continue
                with self._lock:
                    if pid in self._live_profiles:
                        continue
                    entry = self._live_entry_locked(pid, port=port)
                    if entry is None:
                        continue
                    self._live_profiles[pid] = entry
                # 发现存活浏览器后让后台监控持续复核，关掉时及时归还档案与颜色。
                self._ensure_monitor()
        except Exception:  # noqa: BLE001
            logger.exception("扫描重启后仍存活的浏览器档案失败")

    # ------------------------------------------------------------------ #
    # 档案池：删会话 = 退租（不关浏览器、不删目录）
    # ------------------------------------------------------------------ #
    def release(self, agent_id: str, thread_id: str) -> bool:
        """会话被删除时归还它的档案租约（BID113 / BID114 / BID115）。

        * **不关闭**浏览器进程、**不删除**档案目录（登录态/主题都留着）；
        * 只摘掉内存里的 ``BrowserSession``（档案本身仍留在全局池里）；
        * 若浏览器进程还活着，把它转入弃养池（``relinquished`` + live abandoned）：
          颜色仍算程序级占用，但任何会话都必须点「接管已有浏览器」才能领养；
        * 进程已关 / 从未打开 = 租约自然结束，**不写任何标记**，删除会话无影响。

        返回是否真的摘掉了一个内存会话。
        """
        key = (agent_id, thread_id)
        keep_live = False
        with self._lock:
            session = self._sessions.get(key)
            if session is None:
                return False
        # 锁外断开 CDP（锁顺序见 _detach_session_browser 的说明）。
        self._detach_session_browser(session)
        with self._lock:
            session = self._sessions.get(key)
            if session is None:
                return False
            # BID114：放弃/删除共用同一套「留活口」逻辑：档案转可接管。
            keep_live = self._abandon_session_locked(session)
            self._sessions.pop(key, None)
        if keep_live:
            # 让后台监控继续探测它；浏览器关掉时档案与颜色才真正空闲下来。
            self._ensure_monitor()
        return True

    # 本函数于BID114引入
    def relinquish(self, agent_id: str, thread_id: str) -> dict:
        """放弃当前会话对存活浏览器的接管权（不关闭浏览器进程）。"""
        with self._lock:
            session = self._sessions.get((agent_id, thread_id))
        if session is None:
            # BID115：程序重启后内存会话是空的，但浏览器仍属于这个会话。
            # 这里按档案表把它接回来，用户不需要先点一次「打开浏览器」。
            session = self.get(agent_id, thread_id)
        if not session.profile_id:
            # discovery 线程可能还没扫完：现场按档案表恢复一次。
            self._recover_own_live(agent_id, thread_id)
            with self._lock:
                self._adopt_own_live_locked(session)
        with self._lock:
            if not session.profile_id:
                return {"ok": False, "error": "当前会话没有可放弃的存活浏览器"}
        state = self.probe(session, max_age=0.0)
        if not state.get("connected"):
            return {"ok": False, "error": "当前浏览器已关闭，无需放弃接管权"}
        # 先锁外断开 CDP；浏览器进程保持运行。随后再锁内标记「可被接管」。
        self._detach_session_browser(session)
        with self._lock:
            session = self._sessions.get((agent_id, thread_id))
            if session is None or not session.profile_id:
                return {"ok": False, "error": "当前会话没有可放弃的存活浏览器"}
            keep_live = self._abandon_session_locked(session)
        if not keep_live:
            return {"ok": False, "error": "当前浏览器已关闭，无需放弃接管权"}
        self._ensure_monitor()
        logger.info(
            "会话 %s / %s 放弃浏览器接管权（浏览器进程保留）", agent_id, thread_id
        )
        return {"ok": True}

    # 本函数于BID114引入；BID138 起探测移出锁并并发
    def takeover_abandoned(
        self, agent_id: str, thread_id: str, agent_name: str = ""
    ) -> dict:
        """自动接管优先级最高的弃养浏览器（不启动新进程）。

        BID138：本方法是「点一下卡 5~6 秒」的修复点。死掉的弃养档案
        ``DevToolsActivePort`` 残留仍在，而空闲 loopback 端口上的连接探测要等满
        ``port_probe_timeout``（默认 1 秒）。因此这里遵守两条规矩：

        1. **先找、找不到才扫**：前端能显示「接管已有浏览器」，说明
           ``has_abandoned_browser()``（只读 ``_live_profiles``）已经是真；
           正常路径直接命中，一次探测都不做。只有 live 里确实没有可接管条目时
           （程序刚启动、discovery 未扫完）才现场扫磁盘。
        2. **探测一律在 manager 锁外做**：锁只用来取快照与落状态，避免把
           ``/api/browser/status``（2 秒轮询）和 ``/api/sessions`` 一起拖住。
        """
        session = self.get(agent_id, thread_id, agent_name)
        # 1) 本会话是否已经有一台浏览器：快照在锁内取，探测在锁外做。
        #    锁外探测必然有一个 1 秒级窗口，窗口里同一会话的租约可能被别的
        #    路径改写；pid 对不上就重取一次快照，不让探测结果落到新租约上。
        connected = False
        lease_pid: str | None = None
        for _attempt in range(2):
            with self._lock:
                current_pid = session.profile_id
                current_port = session._probe_port
            if not current_pid:
                lease_pid = None
                connected = False
                break
            port = current_port
            if port is None:
                try:
                    port = session.controller.browser_port()
                except Exception:  # noqa: BLE001
                    port = None
            if port is None:
                port = self._port_from_profile_dir(
                    (self._profiles.get(current_pid) or {}).get("profile_dir")
                )
            connected = False
            if isinstance(port, int):
                try:
                    connected = BrowserLauncher._is_port_ready(port)
                except Exception:  # noqa: BLE001
                    connected = False
            with self._lock:
                if session.profile_id == current_pid:
                    lease_pid = current_pid
                    break
        else:
            return {
                "ok": False,
                "error": "接管浏览器失败：浏览器状态正在变化，请重试",
            }
        with self._lock:
            if session.profile_id:
                item = self._profiles.get(session.profile_id) or {}
                if (
                    connected
                    and lease_pid == session.profile_id
                    and self._profile_is_abandoned(item)
                ):
                    # 状态错位：这个档案本来就在弃养池里，先退租再走正常接管，
                    # 别把「已经有一个浏览器」误报给用户。
                    self._release_lease_locked(session)
                elif connected and lease_pid == session.profile_id:
                    return {"ok": False, "error": "当前会话已经有一个浏览器"}
                else:
                    # 快照时本会话没有租约、探测窗口里才被别的路径租上：不碰
                    # 别人的租约，直接继续走接管查找（原本就没有本会话浏览器）。
                    if lease_pid is not None:
                        # 只在真正连上时才算「已经有一个浏览器」。如果只是本会话
                        # 刚拉起、端口还没就绪的进程，先关掉它再接管弃养浏览器，
                        # 否则会留下一个孤儿窗口并让用户看到「已经有一个浏览器」。
                        if self._launch_pending(session):
                            launcher = getattr(session.controller, "launcher", None)
                            if launcher is not None:
                                try:
                                    launcher.close()
                                except Exception:  # noqa: BLE001
                                    logger.exception("关闭未就绪的浏览器失败（继续接管）")
                        # 失败/过期的租约：释放，避免占着档案却连不上。
                        self._release_lease_locked(session)
        # 2) 先找已登记的弃养条目；确实没有才现场扫磁盘。两步都不持 lock。
        pid = self._find_abandoned_live()
        if pid is None:
            self._discover_abandoned()
            pid = self._find_abandoned_live()
        if pid is None:
            return {"ok": False, "error": "当前没有可接管的弃养浏览器"}
        with self._lock:
            # 探测期间目标可能被别的会话接走或被监控剔除：落状态前复查一次。
            if pid not in self._live_profiles or not self._profile_is_abandoned(
                self._profiles.get(pid)
            ):
                return {"ok": False, "error": "接管浏览器失败：档案不可用"}
            path = self._lease_profile_locked(session, pid, live=True)
            if not path:
                return {"ok": False, "error": "接管浏览器失败：档案不可用"}
        try:
            # 接管的是已经打开的浏览器：只重连 CDP，绝不 Popen 新进程。
            session.controller.ensure_connected()
            state = self.probe(session, max_age=0.0)
            if not state.get("connected"):
                raise RuntimeError("CDP 未就绪")
        except Exception as exc:  # noqa: BLE001
            logger.exception("接管弃养浏览器失败")
            # 先锁外断开可能半建成的 CDP，再锁内把档案放回「可接管」。
            self._detach_session_browser(session)
            with self._lock:
                self._abandon_session_locked(session)
            return {
                "ok": False,
                "error": f"接管浏览器失败：{type(exc).__name__}: {exc}",
            }
        self._ensure_monitor()
        session.paused = False  # BID114：新接管的浏览器从「可操作」开始，不继承旧的暂停状态
        logger.info(
            "会话 %s / %s 接管了弃养浏览器（profile=%s）", agent_id, thread_id, pid
        )
        return {"ok": True, "port": state.get("port")}

    def release_agent(self, agent_id: str) -> int:
        """删除 multi-agent 时归还它名下所有会话的档案租约（不关浏览器、不删目录）。

        新语义：**只有浏览器仍存活**的档案才转为弃养（``relinquished``）；
        浏览器已关 / 从未打开的档案不写任何标记，删除会话对全局池没有影响。
        程序重启后 ``_sessions`` 为空、但浏览器还开着的，也在这里转为弃养。
        """
        keys = [key for key in list(self._sessions) if key[0] == agent_id]
        released = 0
        for key in keys:
            if self.release(*key):
                released += 1
        with self._lock:
            changed = False
            for pid, live in list(self._live_profiles.items()):
                item = self._profiles.get(pid)
                if item is None:
                    continue
                live_agent = str(live.get("agent_id") or "")
                last_agent = str(item.get("last_agent_id") or "")
                if agent_id not in (live_agent, last_agent):
                    continue
                if not item.get("relinquished"):
                    if not self._live_port_ready_locked(pid):
                        self._live_profiles.pop(pid, None)
                        continue
                    item["relinquished"] = True
                    item.pop("owner_released", None)
                    changed = True
                entry = self._live_entry_locked(pid)
                if entry is not None and self._live_profiles.get(pid) != entry:
                    self._live_profiles[pid] = entry
                    changed = True
            # discovery 线程可能还没登记；删除 agent 时按档案表再确认一次，
            # 仍存活的浏览器同样转弃养，已关闭的不写标记。
            for pid in self._ordered_profile_ids():
                if pid in self._live_profiles:
                    continue
                item = self._profiles.get(pid) or {}
                if str(item.get("last_agent_id") or "") != agent_id:
                    continue
                if not self._profile_port_alive(pid):
                    continue
                item["relinquished"] = True
                item.pop("owner_released", None)
                entry = self._live_entry_locked(pid)
                if entry is not None:
                    self._live_profiles[pid] = entry
                changed = True
            if changed:
                self._save_profiles()
        return released

    # ------------------------------------------------------------------ #
    # 浏览器配色（按会话取色，互不重复）
    # ------------------------------------------------------------------ #
    def _color_presets(self) -> list[dict]:
        try:
            settings = load_settings(self.config_store._dir)
        except Exception:  # noqa: BLE001
            return []
        out: list[dict] = []
        for item in settings.browser_color_presets or []:
            raw = item.model_dump() if hasattr(item, "model_dump") else item
            theme = _normalize_theme(raw)
            if theme:
                out.append(theme)
        return out

    @staticmethod
    def _launch_pending(session: BrowserSession) -> bool:
        """浏览器进程已经拉起、但 CDP 端口还没就绪（或启动较慢）。

        全新 profile 首次启动 Chrome 可能远超 30 秒；端口没就绪并不等于启动失败。
        这时如果按「超过 30 秒就释放」处理，另一个会话会拿到同一个预设色（撞色）。
        只要 ``launcher.process`` 还活着，就视为「仍在启动、继续占色」。
        """
        launcher = getattr(session.controller, "launcher", None)
        process = getattr(launcher, "process", None)
        if process is None:
            return False
        try:
            return process.poll() is None
        except Exception:  # noqa: BLE001
            return False

    @staticmethod
    def _used_borders(sessions, exclude: BrowserSession | None = None) -> set[str]:
        """只统计「确实还占着」的颜色。

        * 端口已连上：占用；
        * 刚分配、浏览器还在启动（还没连上）：30 秒内占用，避免启动期撞色；
          进程仍活着时继续占用（慢启动不能算失败）；
        * 曾经连上、之后关闭：连续两次探测失败后就不再占用，让预设色能尽快复用；
        * 从未连上且超过 30 秒（且进程已退出）：视为启动失败，释放。
        """
        now = time.monotonic()
        used: set[str] = set()
        for item in sessions:
            if item is exclude or not item.theme:
                continue
            occupied = bool(item._probe_connected)
            if not occupied:
                if item._theme_connected:
                    # 曾经连上过：连续两次探测失败才视为真正关闭。
                    occupied = item._disconnect_count < 2
                else:
                    # 还没连上：30 秒启动宽限 + 进程仍存活时继续占色，
                    # 不能被启动期的探测次数提前打破。
                    occupied = (
                        now - item.theme_at <= 30.0
                    ) or BrowserSessionManager._launch_pending(item)
            if not occupied:
                continue
            border = item.theme.get("border_color")
            if border:
                used.add(str(border).lower())
        return used

    # 本函数于BID113引入
    def _profile_theme(self, profile_id: str | None) -> dict | None:
        item = self._profiles.get(profile_id or "")
        if not item:
            return None
        return _normalize_theme(item.get("theme"))

    def _save_profile_theme(self, session: BrowserSession, theme: dict) -> None:
        # BID113：配色快照跟着「档案」走，不再跟着会话。
        item = self._profiles.get(session.profile_id or "")
        if item is None:
            return
        item["theme"] = dict(theme)
        self._save_profiles()

    def _allocate_theme(self, session: BrowserSession) -> dict:
        """给「即将启动的浏览器进程」分配一个配色。

        颜色是**程序级的活动进程资源**，不是 profile / 会话的持久属性：

        * 占用集合 = 当前所有仍存活的浏览器进程（活跃会话 + 程序重启后
          发现仍在监听的浏览器）；
        * 按用户预设列表顺序取第一个没被占用的；列表用尽则随机不重复；
        * 进程关闭后颜色立即回到池子（``probe`` / ``_refresh_live_profiles``
          把它从占用集合里摘掉），下一次启动重新按列表分配，不沿用旧色。
        """
        with self._lock:
            used = self._used_borders(self._sessions.values(), exclude=session)
            # 程序重启后发现的存活浏览器不在 _sessions 里，但颜色仍被它们占着。
            for item in self._live_profiles.values():
                theme = _normalize_theme(item.get("theme"))
                if theme:
                    used.add(theme["border_color"].lower())

            for preset in self._color_presets():
                if preset["border_color"].lower() in used:
                    continue
                session.theme = preset
                session.theme_at = time.monotonic()
                session._theme_connected = False
                session._disconnect_count = 0
                self._save_profile_theme(session, preset)
                return preset

            theme = _random_browser_theme(used)
            session.theme = theme
            session.theme_at = time.monotonic()
            session._theme_connected = False
            session._disconnect_count = 0
            self._save_profile_theme(session, theme)
            return theme

    def _browser_connected(self, controller: BrowserController) -> bool:
        try:
            # browser_port() 本身只在端口可用时才返回非空值。
            return bool(controller.browser_port())
        except Exception:  # noqa: BLE001
            return False

    def rename_agent(self, old_id: str, new_id: str) -> bool:
        """agent 改名时同步档案上的「上次使用者」；不移动正在使用的档案目录。"""
        if old_id == new_id:
            return False
        changed = False
        with self._lock:
            for item in self._profiles.values():  # BID113
                if str(item.get("last_agent_id") or "") != old_id:
                    continue
                item["last_agent_id"] = new_id
                changed = True
            for live in self._live_profiles.values():  # BID113
                if str(live.get("agent_id") or "") != old_id:
                    continue
                live["agent_id"] = new_id
                changed = True
            if changed:
                self._save_profiles()
        return changed

    # ------------------------------------------------------------------ #
    # session 获取 / 状态
    # ------------------------------------------------------------------ #
    def get(
        self, agent_id: str, thread_id: str, agent_name: str = ""
    ) -> BrowserSession:
        key = (agent_id, thread_id)
        with self._lock:
            session = self._sessions.get(key)
            if session is not None:
                if agent_name and session.agent_name != agent_name:
                    session.agent_name = agent_name
                self._apply_tab_limit(session)
                launcher = session.controller.launcher
                if launcher.profile_provider is None:  # BID113
                    launcher.profile_provider = (
                        lambda s=session: self._acquire_profile(s)
                    )
                # 颜色只跟「仍存活的浏览器进程」走：进程在，恢复它当前的颜色；
                # 进程已关，旧色作废（下次启动按预设列表重新分配）。
                if session.theme is None and session.profile_id:  # BID113
                    saved = self._profile_theme(session.profile_id)
                    if saved and self._browser_connected(session.controller):
                        session.theme = saved
                        session.theme_at = time.monotonic()
                        session._theme_connected = True
                        session._disconnect_count = 0
                        session.controller.launcher.theme = saved
                if launcher.theme_provider is None:
                    launcher.theme_provider = lambda s=session: self._allocate_theme(s)
                return session
            if not agent_name:
                try:
                    cfg = self.config_store.load(agent_id)
                    agent_name = cfg.name or agent_id
                except Exception:  # noqa: BLE001
                    agent_name = agent_id
            # BID113：创建会话时**不**分配档案，真正打开浏览器时再向全局池租。
            launcher = BrowserLauncher(profile_dir=None, persist_global=False)
            controller = BrowserController(launcher=launcher)
            controller.tab_limit_override = self._tab_limit_for(agent_id)
            session = BrowserSession(
                key=key,
                agent_id=agent_id,
                thread_id=thread_id,
                agent_name=agent_name or agent_id,
                profile_dir="",
                controller=controller,
            )
            launcher.profile_provider = lambda s=session: self._acquire_profile(s)
            launcher.theme_provider = lambda s=session: self._allocate_theme(s)
            self._sessions[key] = session
        # BID138：程序重启后，本会话上次打开的浏览器可能还活着，要直接接回来
        # （BID113），但端口探测是 1 秒级网络 I/O，必须在锁外并发做——否则每次
        # 新建 session 都会把 /api/browser/status（2 秒轮询）与 /api/sessions 拖住。
        self._adopt_own_live(session)
        with self._lock:
            self._ensure_monitor()
        try:
            from app.runtime.floating_stop import FloatingStop

            FloatingStop.instance().ensure_started()
        except Exception:  # noqa: BLE001
            pass
        return session

    def _ensure_monitor(self) -> None:
        if self._monitor_thread is not None and self._monitor_thread.is_alive():
            return
        self._monitor_thread = threading.Thread(
            target=self._monitor_loop, name="browser-session-monitor", daemon=True
        )
        self._monitor_thread.start()

    def _monitor_loop(self) -> None:
        """后台探测各会话浏览器端口；Tk 线程只读缓存，不做 HTTP/CDP 探测。"""
        while not self._monitor_stop.is_set():
            for session in self.sessions():
                try:
                    self.probe(session, max_age=0.0)
                except Exception:  # noqa: BLE001
                    pass
            try:
                self._refresh_live_profiles()
            except Exception:  # noqa: BLE001
                pass
            self._monitor_stop.wait(1.5)

    def _refresh_live_profiles(self) -> None:
        """复核程序重启后发现的浏览器档案；关掉后档案与颜色都要真正空闲下来。"""
        with self._lock:
            items = list(self._live_profiles.items())
        now = time.monotonic()
        for profile_id, item in items:  # BID113：key 是档案 id
            if now - float(item.get("checked_at") or 0.0) < 1.0:
                continue
            try:
                connected = BrowserLauncher._is_port_ready(int(item["port"]))
            except Exception:  # noqa: BLE001
                connected = False
            item["checked_at"] = now
            if not connected:
                with self._lock:
                    self._live_profiles.pop(profile_id, None)

    def shutdown(self) -> None:
        self._monitor_stop.set()
        thread = self._discovery_thread
        if thread is not None and thread.is_alive():
            # 启动扫描最多卡在一次 HTTP 探测上；退出时等一小会儿，避免
            # 临时目录/测试环境已经销毁后线程还在读 profile。
            thread.join(timeout=2.0)

    def peek(self, agent_id: str, thread_id: str) -> BrowserSession | None:
        return self._sessions.get((agent_id, thread_id))

    def _tab_limit_for(self, agent_id: str) -> int | None:
        try:
            cfg = self.config_store.load(agent_id)
            return int(cfg.main_agent.browser_tab_max_number)
        except Exception:  # noqa: BLE001
            return None

    def _apply_tab_limit(self, session: BrowserSession) -> None:
        limit = self._tab_limit_for(session.agent_id)
        if limit is not None:
            session.controller.tab_limit_override = limit

    def probe(self, session: BrowserSession, *, max_age: float = 1.0) -> dict:
        now = time.monotonic()
        if now - session._probe_at < max_age:
            return {
                "connected": session._probe_connected,
                "port": session._probe_port,
                "paused": session.paused,
            }
        port = session.controller.browser_port()
        connected = bool(port and BrowserLauncher._is_port_ready(port))
        session._probe_at = now
        session._probe_connected = connected
        session._probe_port = port
        if connected:
            session._disconnect_count = 0
            session._theme_connected = True
        else:
            # 浏览器关闭：暂停状态复位，下次重新打开时不会仍被短路。
            session.paused = False
            # 浏览器进程还活着（只是 CDP 端口尚未就绪 / 启动较慢）时不算「断开」，
            # 否则慢启动会被误判成启动失败并释放颜色，导致两个会话撞色。
            if not self._launch_pending(session):
                session._disconnect_count += 1
            # 同时释放颜色，让后续会话可以按优先级重新使用它。
            # - 浏览器真正连过：连续两次探测失败即可释放（约 3 秒），
            #   不要让它继续白占预设色；
            # - 还没连上：给 30 秒启动宽限（覆盖 launch ready_timeout=25s），
            #   超过仍连不上且进程已退出才视为启动失败并释放。
            if session._disconnect_count >= 2:
                if session._theme_connected or (
                    time.monotonic() - session.theme_at > 30.0
                ):
                    session.theme = None
                    session.theme_at = 0.0
                    session._theme_connected = False
                    # BID113：浏览器进程关闭 = 档案租约结束，档案回到全局池，
                    # 下一个打开浏览器的会话按优先级重新取用它。
                    with self._lock:
                        self._release_lease_locked(session)
        return {"connected": connected, "port": port, "paused": session.paused}

    def status(self, agent_id: str, thread_id: str) -> dict:
        """实时状态：必要时真的去连一次 CDP 端口（会阻塞到 connect 超时）。

        UI 的 2 秒轮询不要直接用它，见 ``cached_status()``。

        BID115：程序重启后内存里还没有这个会话，但浏览器可能仍属于它。这里
        按档案表现场恢复一次，前端进入会话时就应看到「打开浏览器」绿灯与
        「放弃浏览器接管权」，用户不必先点一次「打开浏览器」。只恢复普通
        归属，用户显式放弃的浏览器仍留在弃养池里。
        """
        session = self.peek(agent_id, thread_id)
        if session is None:
            port = self._recover_own_live(agent_id, thread_id)
            return {"connected": bool(port), "port": port, "paused": False}
        if not session.profile_id:
            port = self._recover_own_live(agent_id, thread_id)
            if port:
                with self._lock:
                    self._adopt_own_live_locked(session)
        return self.probe(session)

    def cached_status(self, agent_id: str, thread_id: str) -> dict:
        """只读后台监控线程维护的探测缓存，**绝不发网络请求**。

        会话选择页 / 悬浮球这类每 2 秒一次的高频接口必须走这里：真实探测要为每个
        会话连一次 CDP 端口，浏览器关掉之后端口 connect 会等满超时（约 1 秒），
        多浏览器任务下 ``/api/sessions`` 会被拖到数秒，而页面渲染又在等这个响应。
        缓存由 ``_monitor_loop`` 每 1.5 秒刷新一次，对「列表着色」这种派生 UI 来说
        延迟完全够用。
        """
        session = self.peek(agent_id, thread_id)
        if session is None:
            return {"connected": False, "port": None, "paused": False}
        return {
            "connected": bool(session._probe_connected),
            "port": session._probe_port,
            "paused": session.paused,
        }

    def browser_theme_entries(self, *, live: bool = False) -> list[dict]:
        """返回「浏览器仍开着」的会话及其配色，供会话列表着色。

        默认 ``live=False``：只读监控线程的探测缓存，不联网，接口因此是毫秒级。
        ``live=True`` 保留旧行为（当场探测，可能阻塞 1~2 秒/会话），供离线验证或
        需要「立刻拿到真实连接状态」的调用方使用。
        """
        entries: list[dict] = []
        seen: set[SessionKey] = set()
        for session in sorted(self.sessions(), key=lambda s: s.created_at):
            seen.add(session.key)
            try:
                if live:
                    state = self.probe(session, max_age=1.0)
                else:
                    state = {
                        "connected": bool(session._probe_connected),
                        "port": session._probe_port,
                    }
            except Exception:  # noqa: BLE001
                continue
            if not state.get("connected"):
                continue
            theme = _normalize_theme(session.theme)
            if theme is None:
                # 兼容旧档案 / 程序重启后尚未触发 launch 的极少数情况。
                theme = self._profile_theme(session.profile_id)  # BID113
                if theme is None:
                    continue
                session.theme = theme
                session.theme_at = time.monotonic()
                session._theme_connected = True
            entries.append(
                {
                    "agent_id": session.agent_id,
                    "thread_id": session.thread_id,
                    "border_color": theme["border_color"],
                    "text_color": theme["text_color"],
                }
            )
        # 程序重启后发现的存活浏览器：不创建 BrowserSession，只做列表着色。
        with self._lock:
            discovered = list(self._live_profiles.items())
        now = time.monotonic()
        for profile_id, item in discovered:  # BID113：key 是档案 id
            if item.get("abandoned"):
                # 用户显式放弃的浏览器不属于任何会话：不能给原会话的行/名称
                # 着色；但它仍占着颜色，设置弹窗要据此标「使用中」（BID115）。
                theme = _normalize_theme(item.get("theme"))
                if theme is not None:
                    entries.append(
                        {
                            "agent_id": "",
                            "thread_id": "",
                            "border_color": theme["border_color"],
                            "text_color": theme["text_color"],
                            "abandoned": True,
                        }
                    )
                continue
            live_key = (
                str(item.get("agent_id") or ""),
                str(item.get("thread_id") or ""),
            )
            if not live_key[0] or not live_key[1] or live_key in seen:
                continue
            if live and now - float(item.get("checked_at") or 0.0) >= 1.0:
                try:
                    connected = BrowserLauncher._is_port_ready(int(item["port"]))
                except Exception:  # noqa: BLE001
                    connected = False
                item["checked_at"] = now
                if not connected:
                    with self._lock:
                        self._live_profiles.pop(profile_id, None)
                    continue
            theme = _normalize_theme(item.get("theme"))
            if theme is None:
                continue
            entries.append(
                {
                    "agent_id": live_key[0],
                    "thread_id": live_key[1],
                    "border_color": theme["border_color"],
                    "text_color": theme["text_color"],
                }
            )
        return entries

    def sessions(self) -> list[BrowserSession]:
        with self._lock:
            return list(self._sessions.values())

    def toggle_pause(self, agent_id: str, thread_id: str) -> bool:
        session = self.peek(agent_id, thread_id)
        if session is None:
            return False
        session.paused = not session.paused
        return session.paused

    def set_paused(self, agent_id: str, thread_id: str, paused: bool) -> bool:
        session = self.get(agent_id, thread_id)
        session.paused = bool(paused)
        return session.paused

    def resume_all(self) -> None:
        """把所有会话切回「继续」状态，并清掉旧的全局暂停标志。

        语义来自主界面菜单「显示浏览器暂停悬浮球」：悬浮球本质是一个**刹车**，
        用户选择让刹车消失就等于选择继续。因此关闭该开关时必须调用这里，否则
        会话会停在一个没有任何恢复入口的暂停态（悬浮球是唯一的暂停入口）。
        """
        for session in self.sessions():
            session.paused = False
        try:
            # 兼容没有会话参数的单实例口径（旧调用方 / 旧前端）。
            from app.runtime.browser_tools_wrap_up import set_paused

            set_paused(False)
        except Exception:  # noqa: BLE001
            pass

    def is_current_paused(self) -> bool:
        key = _current_session_key.get()
        if key:
            session = self.peek(*key)
            return bool(session and session.paused)
        try:
            from app.runtime.browser_tools_wrap_up import _legacy_is_paused

            return bool(_legacy_is_paused())
        except Exception:  # noqa: BLE001
            return False

    # ------------------------------------------------------------------ #
    # OS 悬浮球数据源
    # ------------------------------------------------------------------ #
    def floating_entries(self) -> list[dict]:
        """返回当前应显示在系统级暂停球里的会话（按创建顺序）。"""
        try:
            from app.deps import session_hub
        except Exception:  # noqa: BLE001
            session_hub = None
        pending_entries: list[dict] = []
        active_entry: dict | None = None
        for session in sorted(self.sessions(), key=lambda s: s.created_at):
            # 使用后台监控线程维护的缓存，避免 Tk 线程里做阻塞探测。
            state = self.probe(session, max_age=5.0)
            if not state["connected"]:
                continue
            pending = bool(
                session_hub and session_hub.is_pending(session.agent_id, session.thread_id)
            )
            active = bool(
                session_hub and session_hub.active_view == session.key
            )
            entry = {
                "key": session.key,
                "agent_name": session.agent_name,
                "thread_id": session.thread_id,
                "paused": bool(state["paused"]),
                "toggle": (
                    lambda a=session.agent_id, t=session.thread_id: self.toggle_pause(a, t)
                ),
            }
            if pending:
                pending_entries.append(entry)
            elif active:
                active_entry = entry
        # 验收后立刻从“多项列表”里去掉该会话；若此时已经没有待验收会话，
        # 只剩当前正在看的浏览器，则回退到原来的单实例悬浮球样式。
        if pending_entries:
            return pending_entries
        return [active_entry] if active_entry is not None else []
