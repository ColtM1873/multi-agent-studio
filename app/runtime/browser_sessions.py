"""按会话路由、按全局浏览器档案序列分配浏览器实例（ID91 / ID138）。

每个 ``(agent_id, thread_id)`` 拥有独立的 BrowserLauncher / BrowserController、
CDP 端口、标签页 LRU 与暂停标志。浏览器档案（profile）放在一条**全局序列**里：

* ``list_seq_browser_files``：唯一事实源，只 append、顺序即优先级；
* ``abandoned_pool`` / ``abandoned_exists``：弃养投影；
* ``occupied_agent_dict`` / ``occupied_session_dict``：占用投影（不落盘），
  供会话列表页 / 聊天页按事件推送刷新，不再做浏览器侧的时间轮询。

浏览器“还活着吗”不再靠端口轮询，而是打开时附着的**退出探针**：本进程拉起的浏览器用
``Popen.wait()``，程序重启后从落盘 ``process_id`` 用 Windows 进程句柄等待（或 psutil）。
探针回调只带 ``(browser_file_id, indice)``，以 id 为准；``probe_token`` / ``process_id``
防止旧代探针把新状态误清成 free。

contextvar 仍只用于把一次工具调用路由到正确的 controller / 暂停标志，不参与标签页 LRU。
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
import shutil
import sys
import threading
from collections import defaultdict
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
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

_SEQUENCE_FILE = "browser_profiles.json"
_SEQUENCE_VERSION = 3
_PROFILE_ROOT = ".chrome-profiles"
_PROFILE_DIR_ROOT = ".chrome-profiles/pool"
_PROBE_WORKERS = 8


# --------------------------------------------------------------------------- #
# 路径 / 档案 id
# --------------------------------------------------------------------------- #
def _rel_profile_path(path: object) -> str:
    """把 profile 目录归一成「相对 ROOT、正斜杠」的路径（保留大小写）。"""
    text = str(path or "").strip()
    if not text:
        return ""
    p = Path(text)
    if p.is_absolute():
        try:
            p = p.resolve().relative_to(ROOT.resolve())
        except ValueError:
            return p.as_posix().strip("/")
    else:
        p = Path(os.path.normpath(text))
    return p.as_posix().strip("/")


def _profile_path(path: object) -> Path | None:
    rel = _rel_profile_path(path)
    if not rel:
        return None
    return (ROOT / rel).resolve()


# 本函数于BID113引入；ID138 起统一使用路径 hash，不再生成无意义 uuid
def _profile_id_for_dir(profile_dir: object) -> str:
    """由 profile 路径生成稳定 id（相对 ROOT、小写、正斜杠）。"""
    rel = _rel_profile_path(profile_dir).lower()
    digest = hashlib.sha1(rel.encode("utf-8")).hexdigest()[:12]
    return f"p-{digest}"


def _port_from_path(path: object) -> int | None:
    """从某个 profile 的 DevToolsActivePort 读端口（只读文件，不发请求）。"""
    base = _profile_path(path)
    if base is None:
        return None
    active = base / "DevToolsActivePort"
    try:
        if not active.is_file():
            return None
        first = active.read_text(encoding="utf-8").splitlines()[0].strip()
        return int(first) if first.isdigit() else None
    except Exception:  # noqa: BLE001
        return None


def _looks_like_profile(path: Path) -> bool:
    try:
        return (
            (path / "DevToolsActivePort").is_file()
            or (path / "Default").is_dir()
            or (path / "Preferences").is_file()
        )
    except OSError:
        return False


# --------------------------------------------------------------------------- #
# 颜色
# --------------------------------------------------------------------------- #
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
    """生成一个边框色不与当前已占用颜色重复的随机配色。"""
    for _ in range(256):
        hue = random.random()
        saturation = random.uniform(0.58, 0.78)
        lightness = random.uniform(0.36, 0.56)
        r, g, b = colorsys.hls_to_rgb(hue, lightness, saturation)
        border = _rgb_to_hex(r * 255, g * 255, b * 255)
        if border not in used_borders:
            return {"border_color": border, "text_color": _auto_text_color(border)}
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


# --------------------------------------------------------------------------- #
# 数据结构
# --------------------------------------------------------------------------- #
@dataclass
class BrowserFileInstance:
    """一个浏览器档案（profile）及其运行时状态。

    落盘字段：id / path / colour / 三态 / obw / process_id / port。
    其余字段只在内存里（重启清零）。
    """

    browser_file_id: str
    browser_file_path: str
    colour_assigned: dict | None = None

    free: bool = True
    occupied: bool = False
    abandoned: bool = False

    # occupied by whom，即 (agent_id, thread_id)
    obw: SessionKey | None = None

    process_id: str | None = None
    port: int | None = None

    # ---- 仅内存 ----
    controller: BrowserController | None = None
    paused: bool = False
    agent_name: str = ""
    alive: bool = False
    probe_token: int = 0


@dataclass
class _PendingSession:
    """会话已开始用浏览器、但还没有分配档案时的短窗口句柄。"""

    key: SessionKey
    agent_id: str
    thread_id: str
    agent_name: str
    controller: BrowserController


# tuple[str, str] -> (agent_id, thread_id)
_current_session_key: contextvars.ContextVar[SessionKey | None] = contextvars.ContextVar(
    "current_browser_session_key", default=None
)
# 与当前上下文对应的 controller（浏览器进程句柄 + CDP 连接）
_current_controller: contextvars.ContextVar[BrowserController | None] = contextvars.ContextVar(
    "current_browser_controller", default=None
)


def _config_has_browser_takeover(cfg) -> bool:
    """本 multi-agent 是否开启了浏览器接管（主/子 agent 任一开启即可）。"""
    try:
        if bool(getattr(cfg.main_agent, "browser_takeover", False)):
            return True
    except Exception:  # noqa: BLE001
        pass
    for sub in getattr(cfg, "sub_agents", None) or []:
        if bool(getattr(sub, "browser_takeover", False)):
            return True
    return False


# --------------------------------------------------------------------------- #
# 进程退出等待（事件驱动，不轮询浏览器）
# --------------------------------------------------------------------------- #
def _wait_pid_exit(pid: int) -> bool:
    """阻塞等待某个 pid 退出。

    返回 ``True`` 表示“确实等到了退出”；``False`` 表示无法等待（pid 已不存在、
    权限不足、平台不支持等）。调用方在 ``False`` 时**不能**据此判定浏览器已关闭，
    只能放弃挂探针（降级为下次启动 probe 校正），否则程序重启后会把仍活着的
    浏览器误清成 free。
    """
    if sys.platform == "win32":
        try:
            import ctypes

            SYNCHRONIZE = 0x00100000
            INFINITE = 0xFFFFFFFF
            kernel32 = ctypes.windll.kernel32
            handle = kernel32.OpenProcess(SYNCHRONIZE, False, int(pid))
            if not handle:
                return False
            try:
                kernel32.WaitForSingleObject(handle, INFINITE)
            finally:
                kernel32.CloseHandle(handle)
            return True
        except Exception:  # noqa: BLE001
            return False
    try:
        import psutil  # type: ignore

        psutil.Process(int(pid)).wait()
        return True
    except Exception:  # noqa: BLE001
        return False


def _pid_for_port(port: int | None) -> int | None:
    """用端口反查 pid（仅旧数据没有 process_id 时的一次性兜底）。"""
    if not isinstance(port, int) or port <= 0:
        return None
    try:
        import psutil  # type: ignore

        for conn in psutil.net_connections(kind="inet"):
            laddr = getattr(conn, "laddr", None)
            if laddr is not None and laddr.port == port and conn.pid:
                return int(conn.pid)
    except Exception:  # noqa: BLE001
        return None
    return None


# --------------------------------------------------------------------------- #
# 会话路由（contextvar）
# --------------------------------------------------------------------------- #
@contextlib.contextmanager
def use_browser_session(agent_id: str, thread_id: str, agent_name: str = ""):
    """把当前上下文路由到某会话的浏览器 controller。"""
    try:
        from app.deps import browser_session_manager, config_store

        try:
            cfg = config_store.load(agent_id)
        except Exception:  # noqa: BLE001
            # 离线测试 / 配置已被删除：不要把测试会话写成真实档案。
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
    token_key = _current_session_key.set((agent_id, thread_id))
    token_ctrl = _current_controller.set(session.controller)
    try:
        yield session
    except Exception:
        try:
            browser_session_manager.abort_open(agent_id, thread_id)
        except Exception:  # noqa: BLE001
            pass
        raise
    finally:
        try:
            browser_session_manager.note_use(agent_id, thread_id)
        except Exception:  # noqa: BLE001
            pass
        _current_controller.reset(token_ctrl)
        _current_session_key.reset(token_key)


def current_browser_session():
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


# --------------------------------------------------------------------------- #
# Manager
# --------------------------------------------------------------------------- #
class BrowserSessionManager:
    def __init__(self, config_store) -> None:
        self.config_store = config_store
        self._lock = threading.RLock()
        self._sequence_path = Path(config_store._dir) / _SEQUENCE_FILE

        # 唯一事实源
        self.list_seq_browser_files: list[BrowserFileInstance] = []
        # 弃养投影
        self.abandoned_pool: set[str] = set()
        self.abandoned_exists: bool = False
        # 占用投影（不落盘；由 _sync_occupied_locked 从 list 全量重建）
        self.occupied_agent_dict: defaultdict[str, int] = defaultdict(int)
        self.occupied_session_dict: dict[SessionKey, dict] = {}

        # 会话已开始用浏览器、但还没分配档案的短窗口（不承载档案状态）
        self._pending: dict[SessionKey, _PendingSession] = {}
        self._probe_seq = 0
        self._shutdown = threading.Event()

        self._load_sequence()
        self._restore_sequence()

    # ------------------------------------------------------------------ #
    # 持久化
    # ------------------------------------------------------------------ #
    def _load_sequence(self) -> None:
        try:
            raw = json.loads(self._sequence_path.read_text(encoding="utf-8"))
        except Exception:  # noqa: BLE001
            raw = None

        items: list[dict] = []
        migrated = False
        if isinstance(raw, dict) and raw.get("version") == _SEQUENCE_VERSION and isinstance(
            raw.get("sequence"), list
        ):
            items = [row for row in raw["sequence"] if isinstance(row, dict)]
        elif isinstance(raw, dict) and raw:
            items = self._migrate_legacy(raw)
            migrated = bool(items)
            if migrated:
                self._backup_legacy()

        self.list_seq_browser_files = [self._from_dict(row) for row in items]
        for inst in self.list_seq_browser_files:
            self._normalize_instance(inst)
        self.abandoned_pool = {
            inst.browser_file_id for inst in self.list_seq_browser_files if inst.abandoned
        }
        self.abandoned_exists = bool(self.abandoned_pool)
        self._sync_occupied_locked()
        if migrated:
            self._save_locked()

    def _from_dict(self, row: dict) -> BrowserFileInstance:
        path = _rel_profile_path(row.get("browser_file_path"))
        bid = str(row.get("browser_file_id") or "").strip() or _profile_id_for_dir(path)
        inst = BrowserFileInstance(browser_file_id=bid, browser_file_path=path)
        inst.colour_assigned = _normalize_theme(row.get("colour_assigned"))
        inst.free = bool(row.get("free"))
        inst.occupied = bool(row.get("occupied"))
        inst.abandoned = bool(row.get("abandoned"))
        obw = row.get("obw")
        if isinstance(obw, (list, tuple)) and len(obw) == 2:
            inst.obw = (str(obw[0]), str(obw[1]))
        inst.process_id = str(row.get("process_id") or "").strip() or None
        port = row.get("port")
        if isinstance(port, (int, float)) and int(port) > 0:
            inst.port = int(port)
        return inst

    @staticmethod
    def _normalize_instance(inst: BrowserFileInstance) -> None:
        """三态互斥 + 缺归属的 occupied 归为 abandoned（迁移/损坏数据兜底）。"""
        if inst.occupied and not inst.obw:
            inst.occupied = False
            inst.abandoned = True
        if inst.abandoned:
            inst.occupied = False
            inst.obw = None
        if inst.occupied:
            inst.free = False
            inst.abandoned = False
        if not inst.occupied and not inst.abandoned:
            inst.free = True
            inst.obw = None
            inst.colour_assigned = None

    def _migrate_legacy(self, raw: dict) -> list[dict]:
        """把 v1（会话→profile）/ v2（profiles: id→item）迁移成 v3 序列。"""
        rows: list[dict] = []
        profiles = raw.get("profiles")
        source = profiles.values() if isinstance(profiles, dict) else raw.values()
        for order, item in enumerate(source):
            if not isinstance(item, dict):
                continue
            path = _rel_profile_path(item.get("profile_dir"))
            if not path:
                continue
            rows.append({"order": order, "item": item, "path": path})

        def _sort_key(row: dict):
            item = row["item"]
            try:
                seq = int(item.get("seq"))
            except (TypeError, ValueError):
                seq = 10**9
            return (seq, str(item.get("created_at") or ""), row["order"])

        rows.sort(key=_sort_key)
        out: list[dict] = []
        seen: set[str] = set()
        for row in rows:
            item = row["item"]
            path = row["path"]
            key = path.lower()
            if key in seen:
                continue
            seen.add(key)
            agent = str(item.get("last_agent_id") or item.get("agent_id") or "")
            thread = str(item.get("last_thread_id") or item.get("thread_id") or "")
            abandoned = bool(
                item.get("relinquished")
                or item.get("owner_released")
                or item.get("released")
            )
            occupied = (not abandoned) and bool(agent and thread)
            out.append(
                {
                    "browser_file_id": _profile_id_for_dir(path),
                    "browser_file_path": path,
                    "colour_assigned": _normalize_theme(item.get("theme")),
                    "free": not (abandoned or occupied),
                    "occupied": occupied,
                    "abandoned": abandoned,
                    "obw": [agent, thread] if occupied else None,
                    "process_id": None,
                    "port": None,
                }
            )
        return out

    def _backup_legacy(self) -> None:
        backup = self._sequence_path.with_name("browser_profiles.legacy.bak.json")
        try:
            if self._sequence_path.exists() and not backup.exists():
                shutil.copy2(self._sequence_path, backup)
        except OSError:
            logger.exception("备份旧 browser_profiles.json 失败")

    def _save_locked(self) -> None:
        try:
            self._sequence_path.parent.mkdir(parents=True, exist_ok=True)
            sequence = [
                {
                    "browser_file_id": inst.browser_file_id,
                    "browser_file_path": inst.browser_file_path,
                    "colour_assigned": inst.colour_assigned,
                    "free": inst.free,
                    "occupied": inst.occupied,
                    "abandoned": inst.abandoned,
                    "obw": list(inst.obw) if inst.obw else None,
                    "process_id": inst.process_id,
                    "port": inst.port,
                }
                for inst in self.list_seq_browser_files
            ]
            tmp = self._sequence_path.with_name(self._sequence_path.name + ".tmp")
            tmp.write_text(
                json.dumps(
                    {"version": _SEQUENCE_VERSION, "sequence": sequence},
                    ensure_ascii=False,
                    indent=2,
                ),
                encoding="utf-8",
            )
            os.replace(tmp, self._sequence_path)
        except Exception:  # noqa: BLE001
            logger.exception("保存 browser_profiles.json 失败")

    def _save(self) -> None:
        with self._lock:
            self._save_locked()

    # ------------------------------------------------------------------ #
    # 启动恢复（6.a / 6.b）
    # ------------------------------------------------------------------ #
    def _scan_disk_profiles(self) -> list[str]:
        root = ROOT / _PROFILE_ROOT
        if not root.is_dir():
            return []
        found: list[str] = []
        for dirpath, dirnames, _filenames in os.walk(root):
            p = Path(dirpath)
            if p == root:
                continue
            if _looks_like_profile(p):
                found.append(_rel_profile_path(p))
                dirnames[:] = []
        found.sort()
        return found

    def _verify_sequence_locked(self, disk: list[str]) -> bool:
        seq_paths = [inst.browser_file_path for inst in self.list_seq_browser_files]
        if len(seq_paths) != len(disk):
            return False
        if {p.lower() for p in seq_paths} != {p.lower() for p in disk}:
            return False
        return all(
            inst.browser_file_id == _profile_id_for_dir(inst.browser_file_path)
            for inst in self.list_seq_browser_files
        )

    def _restore_sequence(self) -> None:
        disk = self._scan_disk_profiles()
        with self._lock:
            consistent = self._verify_sequence_locked(disk)

        if not consistent:
            self._rebuild_sequence(disk)
            return

        pending = self.register_should_still_alive()
        alive = self._probe_many(pending)
        with self._lock:
            for inst in self.list_seq_browser_files:
                if not (inst.occupied or inst.abandoned):
                    continue
                port = alive.get(inst.browser_file_id)
                if port is None:
                    self._collapse_to_free_locked(inst)
                    continue
                inst.port = int(port)
                inst.alive = True
                if inst.abandoned:
                    self.abandoned_pool.add(inst.browser_file_id)
            self.abandoned_exists = bool(self.abandoned_pool)
            self._sync_occupied_locked()
            self._save_locked()

        # occupied 的浏览器：重连 controller + 重新写主题色（6.b.2 repaint）
        with self._lock:
            targets = [inst for inst in self.list_seq_browser_files if inst.alive]
            for inst in targets:
                if inst.occupied and inst.controller is None:
                    try:
                        self._ensure_controller_locked(inst)
                    except Exception:  # noqa: BLE001
                        logger.exception("恢复浏览器 controller 失败: %s", inst.browser_file_path)
        for inst in targets:
            if inst.occupied:
                self._repaint_theme(inst)
            self._arm_probe(inst.browser_file_id)
        self._publish()

    def _rebuild_sequence(self, disk: list[str]) -> None:
        """6.a：磁盘与序列对不上 → 按磁盘重建，全部并发重探测。"""
        with self._lock:
            previous = {inst.browser_file_path.lower(): inst for inst in self.list_seq_browser_files}
            rebuilt: list[BrowserFileInstance] = []
            for path in disk:
                prev = previous.get(path.lower())
                inst = BrowserFileInstance(
                    browser_file_id=_profile_id_for_dir(path),
                    browser_file_path=path,
                )
                if prev is not None and prev.colour_assigned:
                    inst.colour_assigned = dict(prev.colour_assigned)
                rebuilt.append(inst)
            self.list_seq_browser_files = rebuilt
            self.abandoned_pool.clear()
            self.abandoned_exists = False
            self._sync_occupied_locked()
            self._save_locked()

        pending = [
            (inst.browser_file_id, inst.browser_file_path, None)
            for inst in self.list_seq_browser_files
        ]
        alive = self._probe_many(pending)
        with self._lock:
            presets = self._color_presets()
            for inst in self.list_seq_browser_files:
                port = alive.get(inst.browser_file_id)
                if port is None:
                    inst.free = True
                    inst.occupied = False
                    inst.abandoned = False
                    inst.alive = False
                    inst.colour_assigned = None
                    inst.obw = None
                    inst.port = None
                    continue
                inst.free = False
                inst.occupied = False
                inst.abandoned = True
                inst.alive = True
                inst.port = int(port)
                inst.obw = None
                if not inst.colour_assigned:
                    inst.colour_assigned = self._allocate_colour_locked(
                        presets=presets, exclude=inst
                    )
                self.abandoned_pool.add(inst.browser_file_id)
            self.abandoned_exists = bool(self.abandoned_pool)
            self._sync_occupied_locked()
            self._save_locked()

        for inst in [i for i in self.list_seq_browser_files if i.abandoned and i.alive]:
            self._arm_probe(inst.browser_file_id)
        self._publish()

    def register_should_still_alive(self) -> list[tuple[str, str, int | None]]:
        """记录本轮启动恢复要探测的项（occupied / abandoned）。"""
        with self._lock:
            return [
                (inst.browser_file_id, inst.browser_file_path, inst.port)
                for inst in self.list_seq_browser_files
                if inst.occupied or inst.abandoned
            ]

    @staticmethod
    def _probe_one(row: tuple[str, str, int | None]) -> tuple[str, int | None]:
        bid, path, port = row
        candidate = port if isinstance(port, int) else _port_from_path(path)
        if not candidate:
            return bid, None
        try:
            if BrowserLauncher._is_port_ready(int(candidate)):
                return bid, int(candidate)
        except Exception:  # noqa: BLE001
            pass
        return bid, None

    def _probe_many(self, rows: list[tuple[str, str, int | None]]) -> dict[str, int]:
        """并发探测（一次性；绝不常驻轮询）。返回 id → port。"""
        if not rows:
            return {}
        workers = max(1, min(_PROBE_WORKERS, len(rows)))
        alive: dict[str, int] = {}
        with ThreadPoolExecutor(max_workers=workers, thread_name_prefix="browser-probe") as pool:
            for bid, port in pool.map(self._probe_one, rows):
                if port is not None:
                    alive[bid] = port
        return alive

    def _repaint_theme(self, inst: BrowserFileInstance) -> None:
        """重连 controller 并重新写主题色（Chrome 重启/迁移标记可能吞掉主题）。"""
        controller = inst.controller
        if controller is None:
            return
        try:
            controller.ensure_connected()
            from browser_agent import config as cfgmod
            from browser_agent import studio_marker

            _browser_path, browser_type = cfgmod.discover_browser()
            target = _profile_path(inst.browser_file_path)
            if target is not None:
                studio_marker.apply_profile_theme(
                    str(target), browser_type, inst.colour_assigned
                )
        except Exception:  # noqa: BLE001
            logger.exception("重启后重写浏览器主题失败: %s", inst.browser_file_path)

    # ------------------------------------------------------------------ #
    # 探针
    # ------------------------------------------------------------------ #
    def _arm_probe(self, browser_file_id: str) -> None:
        with self._lock:
            inst = self._find_by_id_locked(browser_file_id)
            if inst is None or not inst.alive:
                return
            self._probe_seq += 1
            token = self._probe_seq
            inst.probe_token = token
            indice = self.list_seq_browser_files.index(inst)
            pid = inst.process_id
            controller = inst.controller

        launcher = getattr(controller, "launcher", None) if controller is not None else None
        proc = getattr(launcher, "process", None) if launcher is not None else None
        if proc is None and not pid:
            found = _pid_for_port(inst.port)
            pid = str(found) if found else None
        if proc is None and not pid:
            # 没有句柄也没有 pid：只能靠下次启动的 probe 校正（不引入轮询）。
            return

        def _wait() -> None:
            if proc is not None:
                try:
                    proc.wait()
                except Exception:  # noqa: BLE001
                    pass
            elif pid:
                try:
                    if not _wait_pid_exit(int(pid)):
                        # 无法等待（pid 不在/权限不足）：不要误判“浏览器已关闭”。
                        return
                except Exception:  # noqa: BLE001
                    return
            if self._shutdown.is_set():
                return
            self._on_browser_exited(browser_file_id, indice, token, pid or "")

        threading.Thread(
            target=_wait,
            name="browser-exit-probe",
            daemon=True,
        ).start()

    def _locate_locked(
        self, browser_file_id: str, indice: int, token: int, pid: str
    ) -> BrowserFileInstance | None:
        inst: BrowserFileInstance | None = None
        if 0 <= indice < len(self.list_seq_browser_files):
            candidate = self.list_seq_browser_files[indice]
            if candidate.browser_file_id == browser_file_id:
                inst = candidate
        if inst is None:
            inst = self._find_by_id_locked(browser_file_id)
        if inst is None:
            return None
        if token and inst.probe_token and int(token) != int(inst.probe_token):
            return None
        if pid and inst.process_id and str(pid) != str(inst.process_id):
            return None
        return inst

    def _on_browser_exited(
        self, browser_file_id: str, indice: int, token: int, pid: str
    ) -> None:
        with self._lock:
            inst = self._locate_locked(browser_file_id, indice, token, pid)
        if inst is None:
            return
        controller = inst.controller
        if controller is not None:
            self._detach(controller)
        with self._lock:
            inst = self._locate_locked(browser_file_id, indice, token, pid)
            if inst is None:
                return
            path = inst.browser_file_path
            self._collapse_to_free_locked(inst)
            self._sync_occupied_locked()
            self._save_locked()
        self._remove_port_file(path)
        self._publish()

    @staticmethod
    def _detach(controller: BrowserController) -> None:
        try:
            controller.detach_browser()
        except Exception:  # noqa: BLE001
            logger.exception("断开浏览器 CDP 连接失败")

    @staticmethod
    def _remove_port_file(path: str) -> None:
        target = _profile_path(path)
        if target is None:
            return
        try:
            active = target / "DevToolsActivePort"
            if active.is_file():
                active.unlink()
        except OSError:
            pass

    def _collapse_to_free_locked(self, inst: BrowserFileInstance) -> None:
        if inst.abandoned:
            self.abandoned_pool.discard(inst.browser_file_id)
            if not self.abandoned_pool:
                self.abandoned_exists = False
        inst.free = True
        inst.occupied = False
        inst.abandoned = False
        inst.obw = None
        inst.colour_assigned = None
        inst.paused = False
        inst.controller = None
        inst.agent_name = ""
        inst.alive = False
        inst.port = None
        inst.process_id = None

    # ------------------------------------------------------------------ #
    # 打开浏览器
    # ------------------------------------------------------------------ #
    def get(self, agent_id: str, thread_id: str, agent_name: str = ""):
        key = (agent_id, thread_id)
        with self._lock:
            inst = self._find_occupied_locked(key)
            if inst is not None:
                if inst.controller is None:
                    self._ensure_controller_locked(inst)
                if agent_name:
                    inst.agent_name = agent_name
                self._apply_tab_limit(inst.controller, agent_id)
                return inst
            pending = self._pending.get(key)
            if pending is None:
                name = agent_name or self._agent_name(agent_id) or agent_id
                controller = self._make_controller_locked(key, agent_id, name)
                pending = _PendingSession(
                    key=key,
                    agent_id=agent_id,
                    thread_id=thread_id,
                    agent_name=name,
                    controller=controller,
                )
                self._pending[key] = pending
            return pending

    def _make_controller_locked(
        self, key: SessionKey, agent_id: str, agent_name: str
    ) -> BrowserController:
        launcher = BrowserLauncher(profile_dir=None, persist_global=False)
        controller = BrowserController(launcher=launcher)
        controller.tab_limit_override = self._tab_limit_for(agent_id)
        launcher.profile_provider = lambda: self._acquire_browser_file(key, controller)
        launcher.theme_provider = lambda: self._theme_for(key)
        # 浏览器真正启动/重连成功时立刻发布占用快照（与手动「打开浏览器」同一时间点），
        # 不依赖浏览器工具调用或整轮 run 结束时的 note_use 兜底。
        controller.on_browser_connected = lambda: self._note_connected(key, controller)
        return controller

    def _ensure_controller_locked(self, inst: BrowserFileInstance) -> None:
        """给已占用（重启恢复）的档案补一个 controller，只复用现有进程。"""
        target = _profile_path(inst.browser_file_path)
        if target is None:
            return
        launcher = BrowserLauncher(profile_dir=str(target), persist_global=False)
        controller = BrowserController(launcher=launcher)
        controller.tab_limit_override = self._tab_limit_for(inst.obw[0]) if inst.obw else None
        # 已占用：provider 直接返回本档案，绝不分配别的档案。
        launcher.profile_provider = lambda: str(target)
        launcher.theme_provider = lambda: inst.colour_assigned
        key = inst.obw
        if key:
            controller.on_browser_connected = lambda: self._note_connected(key, controller)
        inst.controller = controller

    def _acquire_browser_file(
        self, key: SessionKey, controller: BrowserController
    ) -> str:
        with self._lock:
            for inst in self.list_seq_browser_files:
                if inst.free:
                    self._occupy_locked(inst, key, controller)
                    return str(_profile_path(inst.browser_file_path) or inst.browser_file_path)
            inst = self._create_instance_locked(self._next_profile_path())
            self.list_seq_browser_files.append(inst)
            self._occupy_locked(inst, key, controller)
            return str(_profile_path(inst.browser_file_path) or inst.browser_file_path)

    def _create_instance_locked(self, path: str) -> BrowserFileInstance:
        rel = _rel_profile_path(path)
        target = _profile_path(rel)
        if target is not None:
            target.mkdir(parents=True, exist_ok=True)
        return BrowserFileInstance(
            browser_file_id=_profile_id_for_dir(rel),
            browser_file_path=rel,
        )

    def _occupy_locked(
        self, inst: BrowserFileInstance, key: SessionKey, controller: BrowserController
    ) -> None:
        inst.free = False
        inst.occupied = True
        inst.abandoned = False
        inst.obw = key
        inst.controller = controller
        inst.paused = False
        inst.port = None
        inst.process_id = None
        inst.alive = False
        pending = self._pending.get(key)
        if pending is not None and pending.agent_name:
            inst.agent_name = pending.agent_name
        else:
            inst.agent_name = self._agent_name(key[0]) or key[0]
        inst.colour_assigned = self._allocate_colour_locked(exclude=inst)
        self._sync_occupied_locked()
        self._save_locked()

    def _next_profile_path(self) -> str:
        pool = ROOT / _PROFILE_DIR_ROOT
        try:
            pool.mkdir(parents=True, exist_ok=True)
        except OSError:
            logger.exception("创建浏览器档案池目录失败")
        used: set[int] = set()
        try:
            for child in pool.iterdir():
                if child.is_dir() and child.name.isdigit():
                    used.add(int(child.name))
        except OSError:
            pass
        n = 1
        while n in used:
            n += 1
        return f"{_PROFILE_DIR_ROOT}/{n:04d}"

    def _theme_for(self, key: SessionKey) -> dict | None:
        with self._lock:
            inst = self._find_occupied_locked(key)
            if inst is not None and inst.colour_assigned:
                return dict(inst.colour_assigned)
        return None

    def note_use(self, agent_id: str, thread_id: str) -> None:
        """同步「浏览器是否已成功启动」。

        正常打开路径由 ``BrowserController.on_browser_connected`` 在启动/重连完成时
        立即调用；本轮 run 结束时 ``use_browser_session`` 的 finally 仍会调用一次，
        作为失败回滚与复用路径的兜底（已 alive 时不重复发布）。
        """
        key = (agent_id, thread_id)
        with self._lock:
            inst = self._find_occupied_locked(key)
        if inst is None:
            return
        controller = inst.controller
        if controller is None:
            return
        launcher = getattr(controller, "launcher", None)
        port = getattr(launcher, "port", None) if launcher is not None else None
        if port:
            self._on_browser_started(inst.browser_file_id)
            with self._lock:
                self._pending.pop(key, None)
            return
        proc = getattr(launcher, "process", None) if launcher is not None else None
        if proc is None or proc.poll() is not None:
            self.abort_open(agent_id, thread_id)

    def _note_connected(self, key: SessionKey, controller: BrowserController) -> None:
        """controller 连上浏览器后立即发布占用快照。

        只承认当前仍由这个 controller 持有的会话，避免已放弃/被替换的旧
        controller 迟到回调影响同一会话的新浏览器。
        """
        with self._lock:
            inst = self._find_occupied_locked(key)
            if inst is None or inst.controller is not controller:
                return
        self.note_use(*key)

    def abort_open(self, agent_id: str, thread_id: str) -> bool:
        """打开失败/异常时把“租下但没启动成功”的档案放回 free。"""
        key = (agent_id, thread_id)
        with self._lock:
            inst = self._find_occupied_locked(key)
            if inst is None:
                return False
            launcher = getattr(inst.controller, "launcher", None) if inst.controller else None
            port = getattr(launcher, "port", None) if launcher is not None else None
            if port:
                return False
            proc = getattr(launcher, "process", None) if launcher is not None else None
            if proc is not None and proc.poll() is None:
                # 进程还在启动（异常已在别处抛出）：交给探针，不在这里硬杀。
                return False
            self._collapse_to_free_locked(inst)
            self._pending.pop(key, None)
            self._sync_occupied_locked()
            self._save_locked()
        self._publish()
        return True

    def _on_browser_started(self, browser_file_id: str) -> None:
        changed = False
        with self._lock:
            inst = self._find_by_id_locked(browser_file_id)
            if inst is None or not inst.occupied:
                return
            launcher = getattr(inst.controller, "launcher", None) if inst.controller else None
            port = getattr(launcher, "port", None) if launcher is not None else None
            if not port:
                return
            proc = getattr(launcher, "process", None) if launcher is not None else None
            pid = str(getattr(proc, "pid", "") or "")
            if inst.alive and inst.port == int(port) and (not pid or inst.process_id == pid):
                return
            inst.port = int(port)
            if pid:
                inst.process_id = pid
            inst.alive = True
            self._sync_occupied_locked()
            self._save_locked()
            changed = True
        if changed:
            self._arm_probe(browser_file_id)
            self._publish()

    # ------------------------------------------------------------------ #
    # 弃养 / 领养
    # ------------------------------------------------------------------ #
    def _abandon_occupied(self, key: SessionKey) -> bool:
        with self._lock:
            inst = self._find_occupied_locked(key)
        if inst is None:
            return False
        if not inst.alive:
            with self._lock:
                inst = self._find_occupied_locked(key)
                if inst is not None:
                    self._collapse_to_free_locked(inst)
                    self._sync_occupied_locked()
                    self._save_locked()
            self._publish()
            return False

        controller = inst.controller
        if controller is not None:
            self._detach(controller)
            # BID114：放弃后旧进程句柄不能再被本会话复用/终止（浏览器仍活着）。
            launcher = getattr(controller, "launcher", None)
            if launcher is not None:
                try:
                    launcher.set_profile(None)
                except Exception:  # noqa: BLE001
                    pass
        with self._lock:
            inst = self._find_occupied_locked(key)
            if inst is None:
                return False
            inst.occupied = False
            inst.abandoned = True
            inst.obw = None
            inst.paused = False
            inst.controller = None
            self.abandoned_pool.add(inst.browser_file_id)
            self.abandoned_exists = True
            self._sync_occupied_locked()
            self._save_locked()
        self._publish()
        return True

    def relinquish(self, agent_id: str, thread_id: str) -> dict:
        """放弃当前会话对存活浏览器的接管权（不关闭浏览器进程）。"""
        key = (agent_id, thread_id)
        with self._lock:
            inst = self._find_occupied_locked(key)
        if inst is None:
            return {"ok": False, "error": "当前会话没有可放弃的存活浏览器"}
        if not inst.alive:
            self._abandon_occupied(key)
            return {"ok": False, "error": "当前浏览器已关闭，无需放弃接管权"}
        self._abandon_occupied(key)
        logger.info("会话 %s / %s 放弃浏览器接管权（浏览器进程保留）", agent_id, thread_id)
        return {"ok": True}

    def takeover_abandoned(
        self, agent_id: str, thread_id: str, agent_name: str = ""
    ) -> dict:
        """自动接管优先级最高的弃养浏览器（只重连，绝不 Popen 新进程）。"""
        key = (agent_id, thread_id)
        with self._lock:
            if self._find_occupied_locked(key) is not None:
                return {"ok": False, "error": "当前会话已经有一个浏览器"}
            target = next(
                (
                    inst
                    for inst in self.list_seq_browser_files
                    if inst.abandoned and inst.alive
                ),
                None,
            )
        if target is None:
            return {"ok": False, "error": "当前没有可接管的弃养浏览器"}

        path = target.browser_file_path
        absolute = _profile_path(path)
        if absolute is None:
            return {"ok": False, "error": "接管浏览器失败：档案不可用"}
        launcher = BrowserLauncher(profile_dir=str(absolute), persist_global=False)
        launcher.reuse_only = True
        launcher.profile_provider = lambda: str(absolute)
        controller = BrowserController(launcher=launcher)
        controller.tab_limit_override = self._tab_limit_for(agent_id)
        try:
            controller.ensure_connected()
            port = launcher.port or controller.browser_port()
            if not port:
                raise RuntimeError("CDP 未就绪")
        except Exception as exc:  # noqa: BLE001
            logger.exception("接管弃养浏览器失败")
            self._detach(controller)
            return {
                "ok": False,
                "error": f"接管浏览器失败：{type(exc).__name__}: {exc}",
            }

        with self._lock:
            inst = self._find_by_id_locked(target.browser_file_id)
            if inst is None or not inst.abandoned or inst is not target:
                self._detach(controller)
                return {"ok": False, "error": "接管浏览器失败：档案不可用"}
            inst.abandoned = False
            inst.occupied = True
            inst.obw = key
            inst.controller = controller
            inst.paused = False
            if agent_name:
                inst.agent_name = agent_name
            else:
                inst.agent_name = self._agent_name(agent_id) or agent_id
            inst.port = int(port)
            proc = getattr(launcher, "process", None)
            pid = str(getattr(proc, "pid", "") or "")
            if pid:
                inst.process_id = pid
            inst.alive = True
            self.abandoned_pool.discard(inst.browser_file_id)
            if not self.abandoned_pool:
                self.abandoned_exists = False
            self._sync_occupied_locked()
            self._save_locked()

        self._arm_probe(target.browser_file_id)
        self._publish()
        logger.info(
            "会话 %s / %s 接管了弃养浏览器（profile=%s）", agent_id, thread_id, path
        )
        return {"ok": True, "port": int(port)}

    def release(self, agent_id: str, thread_id: str) -> bool:
        """删除会话：occupied → 弃养；没有浏览器 → 零操作。"""
        key = (agent_id, thread_id)
        with self._lock:
            had_pending = key in self._pending
            self._pending.pop(key, None)
            had_occupied = self._find_occupied_locked(key) is not None
        if had_occupied:
            self._abandon_occupied(key)
        return bool(had_pending or had_occupied)

    def release_agent(self, agent_id: str) -> int:
        with self._lock:
            keys = [
                inst.obw
                for inst in self.list_seq_browser_files
                if inst.occupied and inst.obw and inst.obw[0] == agent_id
            ]
        released = 0
        for key in keys:
            if key is not None and self._abandon_occupied(key):
                released += 1
        with self._lock:
            for key in [k for k in self._pending if k[0] == agent_id]:
                self._pending.pop(key, None)
        return released

    def rename_agent(self, old_id: str, new_id: str) -> bool:
        if old_id == new_id:
            return False
        changed = False
        with self._lock:
            for inst in self.list_seq_browser_files:
                if inst.occupied and inst.obw and inst.obw[0] == old_id:
                    inst.obw = (new_id, inst.obw[1])
                    changed = True
                if inst.agent_name == old_id:
                    inst.agent_name = new_id
                    changed = True
            pending: dict[SessionKey, _PendingSession] = {}
            for (a, t), item in self._pending.items():
                if a == old_id:
                    item.agent_id = new_id
                    pending[(new_id, t)] = item
                    changed = True
                else:
                    pending[(a, t)] = item
            self._pending = pending
            if changed:
                self._sync_occupied_locked()
                self._save_locked()
        if changed:
            self._publish()
        return changed

    # ------------------------------------------------------------------ #
    # 查询 / 状态
    # ------------------------------------------------------------------ #
    def _find_by_id_locked(self, browser_file_id: str) -> BrowserFileInstance | None:
        for inst in self.list_seq_browser_files:
            if inst.browser_file_id == browser_file_id:
                return inst
        return None

    def _find_occupied_locked(self, key: SessionKey) -> BrowserFileInstance | None:
        for inst in self.list_seq_browser_files:
            if inst.occupied and inst.obw == key:
                return inst
        return None

    def _sync_occupied_locked(self) -> None:
        """从唯一事实源重建两个占用投影（不要手工加减）。"""
        agent: defaultdict[str, int] = defaultdict(int)
        session: dict[SessionKey, dict] = {}
        for idx, inst in enumerate(self.list_seq_browser_files):
            if not (inst.occupied and inst.alive and inst.obw):
                continue
            a, t = inst.obw
            agent[a] += 1
            session[(a, t)] = {
                "colour_theme": dict(inst.colour_assigned or {}),
                "browser_file_id": inst.browser_file_id,
                "browser_file_path": inst.browser_file_path,
                "port": inst.port,
                "paused": bool(inst.paused),
                "agent_name": inst.agent_name,
                "indice": idx,
            }
        self.occupied_agent_dict = agent
        self.occupied_session_dict = session

    def occupied_snapshot(self) -> dict:
        """给 SSE / chat WS 的完整占用快照。"""
        with self._lock:
            sessions = [
                {"agent_id": key[0], "thread_id": key[1], **value}
                for key, value in self.occupied_session_dict.items()
            ]
            abandoned_colours = [
                dict(inst.colour_assigned)
                for inst in self.list_seq_browser_files
                if inst.abandoned and inst.alive and inst.colour_assigned
            ]
            return {
                "has_abandoned": bool(self.abandoned_exists),
                "occupied_agent": dict(self.occupied_agent_dict),
                "occupied_session": sessions,
                "abandoned_colours": abandoned_colours,
            }

    def _publish(self) -> None:
        try:
            from app.services.browser_events import publish_browser_occupied

            publish_browser_occupied(self.occupied_snapshot())
        except Exception:  # noqa: BLE001
            logger.exception("发布浏览器占用快照失败")

    def peek(self, agent_id: str, thread_id: str) -> BrowserFileInstance | None:
        with self._lock:
            return self._find_occupied_locked((agent_id, thread_id))

    def sessions(self) -> list[BrowserFileInstance]:
        with self._lock:
            return [inst for inst in self.list_seq_browser_files if inst.occupied]

    def status(self, agent_id: str, thread_id: str) -> dict:
        with self._lock:
            inst = self._find_occupied_locked((agent_id, thread_id))
            if inst is None:
                return {
                    "connected": False,
                    "port": None,
                    "paused": False,
                    "colour": None,
                }
            return {
                "connected": bool(inst.alive),
                "port": inst.port,
                "paused": bool(inst.paused),
                "colour": dict(inst.colour_assigned or {}),
            }

    def cached_status(self, agent_id: str, thread_id: str) -> dict:
        # ID138：状态 O(1)，不再区分“缓存/实时”。
        return self.status(agent_id, thread_id)

    def has_abandoned_browser(self) -> bool:
        with self._lock:
            return bool(self.abandoned_exists)

    def browser_theme_entries(self, *, live: bool = False) -> list[dict]:
        """浏览器仍开着的会话配色（会话列表页 / 顶栏着色）。"""
        entries: list[dict] = []
        with self._lock:
            items = list(self.list_seq_browser_files)
        for inst in items:
            if not inst.alive:
                continue
            theme = _normalize_theme(inst.colour_assigned)
            if theme is None:
                continue
            if inst.occupied and inst.obw:
                entries.append(
                    {
                        "agent_id": inst.obw[0],
                        "thread_id": inst.obw[1],
                        "border_color": theme["border_color"],
                        "text_color": theme["text_color"],
                    }
                )
            elif inst.abandoned:
                entries.append(
                    {
                        "agent_id": "",
                        "thread_id": "",
                        "border_color": theme["border_color"],
                        "text_color": theme["text_color"],
                        "abandoned": True,
                    }
                )
        return entries

    def floating_entries(self) -> list[dict]:
        """系统级暂停球的会话列表（按档案序列顺序）。"""
        try:
            from app.deps import session_hub
        except Exception:  # noqa: BLE001
            session_hub = None
        with self._lock:
            items = [
                inst
                for inst in self.list_seq_browser_files
                if inst.occupied and inst.alive and inst.obw
            ]
        pending_entries: list[dict] = []
        active_entry: dict | None = None
        for inst in items:
            a, t = inst.obw  # type: ignore[misc]
            is_pending = bool(session_hub and session_hub.is_pending(a, t))
            is_active = bool(session_hub and session_hub.active_view == (a, t))
            entry = {
                "key": (a, t),
                "agent_name": inst.agent_name or a,
                "thread_id": t,
                "paused": bool(inst.paused),
                "toggle": (
                    lambda agent=a, thread=t: self.toggle_pause(agent, thread)
                ),
            }
            if is_pending:
                pending_entries.append(entry)
            elif is_active:
                active_entry = entry
        if pending_entries:
            return pending_entries
        return [active_entry] if active_entry is not None else []

    def toggle_pause(self, agent_id: str, thread_id: str) -> bool:
        with self._lock:
            inst = self._find_occupied_locked((agent_id, thread_id))
            if inst is None:
                return False
            inst.paused = not inst.paused
            paused = inst.paused
            self._sync_occupied_locked()
        self._publish()
        return paused

    def set_paused(self, agent_id: str, thread_id: str, paused: bool) -> bool:
        with self._lock:
            inst = self._find_occupied_locked((agent_id, thread_id))
            if inst is None:
                return False
            inst.paused = bool(paused)
            value = inst.paused
            self._sync_occupied_locked()
        self._publish()
        return value

    def resume_all(self) -> None:
        """把所有会话切回「继续」；悬浮球是唯一暂停入口，关闭该开关等于继续。"""
        with self._lock:
            changed = False
            for inst in self.list_seq_browser_files:
                if inst.occupied and inst.paused:
                    inst.paused = False
                    changed = True
            if changed:
                self._sync_occupied_locked()
        if changed:
            self._publish()
        try:
            # 兼容没有会话参数的单实例口径（旧调用方 / 旧前端）。
            from app.runtime.browser_tools_wrap_up import set_paused

            set_paused(False)
        except Exception:  # noqa: BLE001
            pass

    def is_current_paused(self) -> bool:
        key = _current_session_key.get()
        if key:
            with self._lock:
                inst = self._find_occupied_locked(key)
                if inst is not None:
                    return bool(inst.paused)
        try:
            from app.runtime.browser_tools_wrap_up import _legacy_is_paused

            return bool(_legacy_is_paused())
        except Exception:  # noqa: BLE001
            return False

    # ------------------------------------------------------------------ #
    # 配置辅助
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

    def _allocate_colour_locked(
        self, presets: list[dict] | None = None, exclude: BrowserFileInstance | None = None
    ) -> dict:
        if presets is None:
            presets = self._color_presets()
        used = {
            str(inst.colour_assigned.get("border_color") or "").lower()
            for inst in self.list_seq_browser_files
            if inst is not exclude and inst.colour_assigned
        }
        for preset in presets:
            border = str(preset.get("border_color") or "").lower()
            if border and border not in used:
                return dict(preset)
        return _random_browser_theme(used)

    def _tab_limit_for(self, agent_id: str) -> int | None:
        try:
            cfg = self.config_store.load(agent_id)
            return int(cfg.main_agent.browser_tab_max_number)
        except Exception:  # noqa: BLE001
            return None

    def _apply_tab_limit(self, controller: BrowserController | None, agent_id: str) -> None:
        if controller is None:
            return
        limit = self._tab_limit_for(agent_id)
        if limit is not None:
            controller.tab_limit_override = limit

    def _agent_name(self, agent_id: str) -> str:
        try:
            cfg = self.config_store.load(agent_id)
            return str(getattr(cfg, "name", "") or "")
        except Exception:  # noqa: BLE001
            return ""

    # ------------------------------------------------------------------ #
    # 退出
    # ------------------------------------------------------------------ #
    def shutdown(self) -> None:
        self._shutdown.set()
        self._save()
