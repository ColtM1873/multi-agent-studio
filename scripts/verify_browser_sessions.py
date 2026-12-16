"""离线验证浏览器档案序列 / 退出探针 / 占用快照 / 弃养与领养（ID138）。

不启动真实浏览器：用 fake Popen + 假端口验证 manager 的
``list_seq_browser_files``、``abandoned_pool``、``occupied_*`` 投影、关闭回调、
启动恢复 6.a/6.b、删除会话 = 弃养，以及事件总线。

运行：venv\\Scripts\\python.exe scripts\\verify_browser_sessions.py
"""

from __future__ import annotations

import asyncio
import json
import sys
import tempfile
import threading
import time
from pathlib import Path
from unittest.mock import patch

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

from browser_agent.launcher import BrowserLauncher  # noqa: E402
from browser_agent.controller import BrowserController  # noqa: E402
from app.runtime import browser_sessions as bs  # noqa: E402

LIVE_PORTS: set[int] = set()


class Cfg:
    def __init__(self, name, tab_max):
        self.name = name
        self.main_agent = type(
            "Main", (), {"browser_takeover": True, "browser_tab_max_number": tab_max}
        )()


class Store:
    def __init__(self, base: Path):
        self._dir = base / "configs"
        self._dir.mkdir(parents=True, exist_ok=True)

    def load(self, agent_id):
        if agent_id == "A":
            return Cfg("写作助手", 3)
        if agent_id == "B":
            return Cfg("研究助手", 10)
        raise FileNotFoundError(agent_id)


class FakeProc:
    """最小 Popen 替身：``wait()`` 阻塞到 ``close()``。"""

    _next_pid = 5000

    def __init__(self):
        FakeProc._next_pid += 1
        self.pid = FakeProc._next_pid
        self._event = threading.Event()
        self._alive = True

    def poll(self):
        return None if self._alive else 0

    def wait(self, timeout=None):
        self._event.wait()
        return 0

    def terminate(self):
        self.close()

    def close(self):
        self._alive = False
        self._event.set()


def _is_port_ready(port):
    return port in LIVE_PORTS


def _write_settings(store, presets=None):
    (store._dir / "settings.json").write_text(
        json.dumps(
            {
                "browser_color_presets": presets
                if presets is not None
                else [
                    {"border_color": "#ff0000", "text_color": "#ffffff"},
                    {"border_color": "#00aa00", "text_color": "#111111"},
                ]
            }
        ),
        encoding="utf-8",
    )


def _open(manager, agent, thread, port):
    """模拟一次「打开浏览器」：分配档案 → 假 launcher 就绪 → note_use。"""
    key = (agent, thread)
    session = manager.get(agent, thread)
    controller = session.controller
    path = manager._acquire_browser_file(key, controller)
    inst = manager.peek(agent, thread)
    assert inst is not None and inst.occupied
    launcher = controller.launcher
    launcher.port = port
    launcher.process = FakeProc()
    (Path(path) / "DevToolsActivePort").write_text(f"{port}\n", encoding="utf-8")
    LIVE_PORTS.add(port)
    manager.note_use(agent, thread)
    assert inst.alive, "打开后实例应为 alive"
    assert manager.occupied_agent_dict.get(agent) == sum(
        1 for k in manager.occupied_session_dict if k[0] == agent
    )
    assert key in manager.occupied_session_dict
    return inst, controller


def _fire_exit(manager, inst, *, token=None, pid=None, indice=None):
    manager._on_browser_exited(
        inst.browser_file_id,
        inst.probe_token if indice is None else indice,
        inst.probe_token if token is None else token,
        inst.process_id if pid is None else pid,
    )


def _test_open_and_colour(manager):
    inst_a, _ = _open(manager, "A", "会话一", 7101)
    inst_b, _ = _open(manager, "A", "会话二", 7102)
    assert inst_a.browser_file_id != inst_b.browser_file_id
    assert inst_a.colour_assigned["border_color"] == "#ff0000"
    assert inst_b.colour_assigned["border_color"] == "#00aa00"
    assert manager.occupied_agent_dict["A"] == 2
    assert len(manager.occupied_session_dict) == 2
    assert manager.status("A", "会话一")["connected"] is True
    snap = manager.occupied_snapshot()
    assert snap["occupied_agent"] == {"A": 2}
    assert len(snap["occupied_session"]) == 2
    return inst_a, inst_b


def _test_exit_callback(manager, inst_a, inst_b):
    # 1) indice 故意传错 → 按 browser_file_id 兜底找到
    old_token = inst_a.probe_token
    _fire_exit(manager, inst_a, indice=999)
    assert inst_a.free and inst_a.occupied is False and inst_a.obw is None
    assert inst_a.colour_assigned is None
    assert manager.occupied_agent_dict.get("A") == 1
    assert ("A", "会话一") not in manager.occupied_session_dict

    # 2) token 过期 → 直接丢弃（不能误清新状态）
    _open(manager, "A", "会话一", 7103)
    token_now = inst_a.probe_token
    inst_a_copy = inst_a
    manager._on_browser_exited(inst_a_copy.browser_file_id, 0, old_token, "")
    assert inst_a_copy.occupied is True and inst_a_copy.alive is True

    # 3) pid 不符 → 丢弃
    manager._on_browser_exited(inst_a_copy.browser_file_id, 0, token_now, "999999")
    assert inst_a_copy.occupied is True

    # 4) abandoned 关闭 → 出池
    assert manager.relinquish("A", "会话二")["ok"] is True
    assert inst_b.abandoned and inst_b.browser_file_id in manager.abandoned_pool
    assert manager.abandoned_exists is True
    _fire_exit(manager, inst_b)
    assert inst_b.free
    assert inst_b.browser_file_id not in manager.abandoned_pool
    assert manager.abandoned_exists is False


def _test_relinquish_takeover(manager):
    inst, _ = _open(manager, "A", "会话三", 7104)
    assert manager.relinquish("A", "会话三")["ok"] is True
    assert inst.abandoned and manager.abandoned_exists
    assert manager.status("A", "会话三")["connected"] is False

    # 另一会话领养：只重连，不 Popen（patch ensure_connected 复用假端口）
    def _ensure(self):
        self.launcher.port = 7104

    with patch.object(BrowserController, "ensure_connected", _ensure):
        result = manager.takeover_abandoned("B", "会话X")
    assert result["ok"] is True, result
    assert inst.occupied and inst.obw == ("B", "会话X")
    assert inst.browser_file_id not in manager.abandoned_pool
    assert manager.abandoned_exists is False
    assert manager.occupied_session_dict[("B", "会话X")]["browser_file_id"] == inst.browser_file_id

    # 已有一个浏览器 → 保护
    result2 = manager.takeover_abandoned("B", "会话X")
    assert result2["ok"] is False and "已经有一个浏览器" in result2["error"]


def _test_release(manager):
    inst, _ = _open(manager, "B", "会话Y", 7105)
    assert manager.release("B", "会话Y") is True
    assert inst.abandoned and inst.browser_file_id in manager.abandoned_pool
    # 没有浏览器的会话 → 零影响
    assert manager.release("B", "不存在的会话") is False
    assert manager.abandoned_exists is True
    inst2, _ = _open(manager, "B", "会话Z", 7106)
    assert manager.release_agent("B") >= 1
    assert inst2.abandoned
    # rename：obw 跟着改
    inst3, _ = _open(manager, "A", "会话R", 7107)
    assert manager.rename_agent("A", "A2") is True
    assert inst3.obw == ("A2", "会话R")
    # A 名下有两个 occupied（会话一 7103 + 会话R 7107），改名后一起迁到 A2
    assert manager.occupied_agent_dict.get("A2") == 2
    assert manager.occupied_agent_dict.get("A") is None
    # 改名后按新 key 能查到
    assert manager.status("A2", "会话R")["connected"] is True


def _test_restart_6b(base: Path):
    sub = base / "restart6b"
    sub.mkdir(parents=True, exist_ok=True)
    old_root = bs.ROOT
    bs.ROOT = sub
    try:
        store = Store(sub)
        _write_settings(store)
        manager = bs.BrowserSessionManager(store)
        inst_a, _ = _open(manager, "A", "会话一", 7201)
        inst_b, _ = _open(manager, "A", "会话二", 7202)
        manager.relinquish("A", "会话二")
        manager.shutdown()

        with patch.object(bs.BrowserSessionManager, "_repaint_theme", lambda self, inst: None):
            restarted = bs.BrowserSessionManager(store)
        assert restarted.status("A", "会话一")["connected"] is True
        assert restarted.status("A", "会话一")["port"] == 7201
        assert ("A", "会话一") in restarted.occupied_session_dict
        abandoned = [i for i in restarted.list_seq_browser_files if i.abandoned]
        assert any(i.port == 7202 for i in abandoned)
        assert restarted.abandoned_exists is True
        restarted.shutdown()
        return manager, restarted
    finally:
        bs.ROOT = old_root


def _test_restart_6a(base: Path):
    sub = base / "restart6a"
    sub.mkdir(parents=True, exist_ok=True)
    old_root = bs.ROOT
    bs.ROOT = sub
    try:
        store = Store(sub)
        _write_settings(store)
        manager = bs.BrowserSessionManager(store)
        _open(manager, "A", "会话一", 7301)
        manager.shutdown()
        # 磁盘上多出一个序列里没有的 profile → 对不上 → 全量重探测（全部变 abandoned）
        extra = sub / ".chrome-profiles/pool/0009"
        extra.mkdir(parents=True, exist_ok=True)
        (extra / "DevToolsActivePort").write_text("7309\n", encoding="utf-8")
        LIVE_PORTS.add(7309)
        with patch.object(bs.BrowserSessionManager, "_repaint_theme", lambda self, inst: None):
            rebuilt = bs.BrowserSessionManager(store)
        assert len(rebuilt.list_seq_browser_files) == 2
        alive = [i for i in rebuilt.list_seq_browser_files if i.alive]
        assert len(alive) == 2
        assert all(i.abandoned for i in alive)
        assert rebuilt.abandoned_exists is True
        assert all(i.occupied is False for i in alive)
    finally:
        bs.ROOT = old_root


def _test_migration(base: Path):
    """v2「会话 → profile」表迁移为 v3 序列（旧档路径保持不变）。"""
    sub = base / "migrate"
    sub.mkdir(parents=True, exist_ok=True)
    old_root = bs.ROOT
    bs.ROOT = sub
    try:
        store = Store(sub)
        _write_settings(store)
        profile = sub / ".chrome-profiles" / "Browser" / "会话-abc12345"
        profile.mkdir(parents=True, exist_ok=True)
        (profile / "DevToolsActivePort").write_text("7401\n", encoding="utf-8")
        LIVE_PORTS.add(7401)
        (store._dir / "browser_profiles.json").write_text(
            json.dumps(
                {
                    "version": 2,
                    "profiles": {
                        "p-old": {
                            "id": "p-old",
                            "profile_dir": ".chrome-profiles/Browser/会话-abc12345",
                            "seq": 0,
                            "created_at": "2026-01-01 00:00:00",
                            "last_agent_id": "A",
                            "last_thread_id": "会话一",
                            "last_agent_name": "写作助手",
                            "theme": {
                                "border_color": "#112233",
                                "text_color": "#ffffff",
                            },
                        }
                    },
                }
            ),
            encoding="utf-8",
        )
        with patch.object(bs.BrowserSessionManager, "_repaint_theme", lambda self, inst: None):
            manager = bs.BrowserSessionManager(store)
        assert len(manager.list_seq_browser_files) == 1
        inst = manager.list_seq_browser_files[0]
        assert inst.browser_file_path == ".chrome-profiles/Browser/会话-abc12345"
        assert inst.colour_assigned["border_color"] == "#112233"
        assert inst.obw == ("A", "会话一") and inst.occupied and inst.alive
        assert manager.status("A", "会话一")["connected"] is True
        assert manager.status("A", "会话一")["port"] == 7401
        assert (store._dir / "browser_profiles.legacy.bak.json").is_file()
        saved = json.loads((store._dir / "browser_profiles.json").read_text(encoding="utf-8"))
        assert saved["version"] == 3
        manager.shutdown()
    finally:
        bs.ROOT = old_root


def _test_events():
    from app.services import browser_events

    async def run():
        q = browser_events.bus.subscribe()
        browser_events.bus.publish({"has_abandoned": True, "occupied_session": []})
        await asyncio.sleep(0.02)
        event = q.get_nowait()
        assert event["type"] == "browser_occupied"
        assert event["has_abandoned"] is True
        browser_events.bus.unsubscribe(q)

    asyncio.run(run())


def _test_browser_ready_callback(manager):
    """浏览器连接就绪回调立即发布占用快照（不等工具调用 / 整轮 run 结束）。"""
    from app.services import browser_events

    key = ("A", "会话即时")
    port = 7201

    async def run():
        q = browser_events.bus.subscribe()
        try:
            session = manager.get(*key)
            ctrl = session.controller
            assert callable(getattr(ctrl, "on_browser_connected", None))
            path = ctrl.launcher.profile_provider()
            ctrl.launcher.port = port
            ctrl.launcher.process = FakeProc()
            (Path(path) / "DevToolsActivePort").write_text(
                f"{port}\n", encoding="utf-8"
            )
            LIVE_PORTS.add(port)
            # 档案已租下但浏览器按占用投影尚未 alive → 还不能着色。
            assert key not in manager.occupied_session_dict
            ctrl.on_browser_connected()  # 模拟 ensure_connected 成功后的通知
            inst = manager.peek(*key)
            assert inst is not None and inst.alive
            assert key in manager.occupied_session_dict
            await asyncio.sleep(0.02)
            assert not q.empty(), "浏览器就绪后应立即发布占用快照"
            event = q.get_nowait()
            assert event["type"] == "browser_occupied"
            assert any(
                item.get("agent_id") == key[0]
                and item.get("thread_id") == key[1]
                for item in event["occupied_session"]
            )
        finally:
            browser_events.bus.unsubscribe(q)

    asyncio.run(run())


def _test_controller_connect_hook():
    """controller 建立连接后调用 on_browser_connected，已连接快速路径不重复调用。"""
    from browser_agent.controller import BrowserController

    class _Launcher:
        port = 7401
        process = FakeProc()

        def ensure_browser(self):
            return {
                "port": 7401,
                "cdp_url": "http://127.0.0.1:7401/",
                "ws_url": "ws://127.0.0.1:7401/devtools/browser/fake",
            }

    class _CDP:
        def __init__(self, ws_url, command_timeout=None):
            self.ws_url = ws_url

        def send(self, *args, **kwargs):
            return {}

        def refresh_targets(self, *args, **kwargs):
            return [{"type": "page", "targetId": "t1", "url": "about:blank"}]

        def close(self):
            pass

    ctrl = BrowserController(launcher=_Launcher())
    calls = []
    ctrl.on_browser_connected = lambda: calls.append("connected")
    with patch("browser_agent.controller.CDPClient", _CDP), patch.object(
        ctrl, "_sync_studio_marker", lambda *a, **k: None
    ):
        ctrl.ensure_connected()
        assert calls == ["connected"]
        ctrl.ensure_connected()
        assert calls == ["connected"], "已连接快速路径不应重复触发"


def main() -> int:
    with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as td:
        base = Path(td)
        old_root = bs.ROOT
        bs.ROOT = base
        try:
            with patch.object(
                BrowserLauncher, "_is_port_ready", staticmethod(_is_port_ready)
            ), patch.object(
                bs.BrowserSessionManager, "_repaint_theme", lambda self, inst: None
            ):
                store = Store(base)
                _write_settings(store)
                manager = bs.BrowserSessionManager(store)
                try:
                    inst_a, inst_b = _test_open_and_colour(manager)
                    _test_exit_callback(manager, inst_a, inst_b)
                    _test_relinquish_takeover(manager)
                    _test_release(manager)
                    _test_browser_ready_callback(manager)
                    assert manager.list_seq_browser_files  # 序列只增不删
                finally:
                    manager.shutdown()

                _test_restart_6b(base)
                _test_restart_6a(base)
                _test_migration(base)

            _test_events()
            _test_controller_connect_hook()
        finally:
            bs.ROOT = old_root

    print("verify_browser_sessions: OK")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
