"""离线验证浏览器档案池 / 端口 / 暂停 / 标签页上限 / 配色 / 接管权转移。

不启动真实浏览器：只验证 manager 的实例划分、全局档案池的优先级与租约、
浏览器关闭后的归还、程序重启后的存活档案接管、旧格式迁移、配色分配，以及
BID114 的「放弃 / 接管已有浏览器」（不关闭进程）。

运行：venv\\Scripts\\python.exe scripts\\verify_browser_sessions.py
"""

from __future__ import annotations

import json
import sys
import tempfile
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


def _is_port_ready(port):
    return port in LIVE_PORTS


def _quiet(manager):
    """停掉后台监控，避免 1.5s 轮询和手动 probe 抢时序（离线测试专用）。"""
    manager._monitor_stop.set()


def _acquire(manager, session):
    path = manager._acquire_profile(session)
    assert path, "档案分配失败"
    assert session.profile_id
    assert Path(path).is_dir()
    return path


def _attach(manager, session, port):
    """模拟浏览器已经启动：端口写进 profile 的 DevToolsActivePort 并登记为存活。"""
    launcher = session.controller.launcher
    launcher.port = port
    launcher.cdp_url = f"http://127.0.0.1:{port}/"
    launcher.ws_url = f"ws://127.0.0.1:{port}/devtools/browser/fake"
    (Path(session.profile_dir) / "DevToolsActivePort").write_text(
        f"{port}\n", encoding="utf-8"
    )
    LIVE_PORTS.add(port)
    session._probe_at = 0.0
    state = manager.probe(session)
    assert state["connected"], f"端口 {port} 应被视为已连接"


def _close(manager, session):
    """模拟用户关闭浏览器窗口：端口消失 + 连续两次探测失败。"""
    launcher = session.controller.launcher
    port = launcher.port
    if port is not None:
        LIVE_PORTS.discard(port)
    launcher.port = None
    launcher.cdp_url = None
    launcher.ws_url = None
    (Path(session.profile_dir) / "DevToolsActivePort").unlink(missing_ok=True)
    session.theme_at = time.monotonic() - 31.0  # 越过启动宽限期
    session._disconnect_count = 1  # 下一次探测即达到「连续两次失败」
    session._probe_at = 0.0
    state = manager.probe(session)
    assert not state["connected"]
    assert session.profile_id is None, "浏览器关闭后租约必须归还"
    assert session.profile_dir == ""
    assert session.controller.launcher.profile_dir is None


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


def main() -> int:
    with tempfile.TemporaryDirectory() as td:
        base = Path(td)
        old_root = bs.ROOT
        bs.ROOT = base
        try:
            with patch.object(
                BrowserLauncher, "_is_port_ready", staticmethod(_is_port_ready)
            ):
                store = Store(base)
                _write_settings(store)
                manager = bs.BrowserSessionManager(store)
                _quiet(manager)

                # ---- 1. 懒分配：创建会话时不建档案，打开浏览器时才租 ----
                a1 = manager.get("A", "会话一")
                assert a1.profile_id is None
                assert a1.profile_dir == ""
                assert manager.status("A", "会话一")["connected"] is False
                p1 = _acquire(manager, a1)
                id1 = a1.profile_id

                a2 = manager.get("A", "会话二")
                p2 = _acquire(manager, a2)
                id2 = a2.profile_id
                b1 = manager.get("B", "会话一")
                p3 = _acquire(manager, b1)
                id3 = b1.profile_id

                assert len({p1, p2, p3}) == 3
                assert a1.controller is not a2.controller
                assert a1.controller.tab_limit_override == 3
                assert b1.controller.tab_limit_override == 10
                assert id1 != id2 != id3

                # 优先级序列 = 创建顺序（seq 升序），新档案只会在末尾追加。
                assert manager._ordered_profile_ids() == [id1, id2, id3]
                assert all(
                    manager._profiles[pid]["seq"] == i
                    for i, pid in enumerate([id1, id2, id3])
                )

                # ---- 2. 配色仍按存活进程分配、互不重复 ----
                t1 = manager._allocate_theme(a1)
                t2 = manager._allocate_theme(a2)
                t3 = manager._allocate_theme(b1)
                assert t1 == {"border_color": "#ff0000", "text_color": "#ffffff"}
                assert t2 == {"border_color": "#00aa00", "text_color": "#111111"}
                assert t3["border_color"] not in {"#ff0000", "#00aa00"}

                _attach(manager, a1, 12341)
                _attach(manager, a2, 12342)
                _attach(manager, b1, 12343)
                assert manager.status("A", "会话一")["port"] == 12341
                assert a1.theme == t1 and a2.theme == t2 and b1.theme == t3
                by_thread = {
                    item["thread_id"]: item
                    for item in manager.browser_theme_entries()
                    if item["agent_id"] == "A"
                }
                assert by_thread["会话一"]["border_color"] == t1["border_color"]
                assert by_thread["会话二"]["border_color"] == t2["border_color"]

                # ---- 3. 关闭浏览器 = 归还档案；下一个会话优先拿最高优先级空闲档案 ----
                _close(manager, a2)
                assert a2.theme is None
                a3 = manager.get("A", "会话三")
                assert _acquire(manager, a3) == p2  # 中间那个档案先空出来
                assert a3.profile_id == id2
                # 颜色也随浏览器关闭而释放：a2 原来的预设色可以再次分配。
                assert manager._allocate_theme(a3)["border_color"] == "#00aa00"

                # ---- 4. 全被占用 → 新建档案，追加到序列末尾 ----
                before = set(manager._profiles)
                c1 = manager.get("B", "新会话")
                p4 = _acquire(manager, c1)
                id4 = c1.profile_id
                assert id4 not in before
                assert p4 not in {p1, p2, p3}
                assert manager._ordered_profile_ids()[-1] == id4
                assert manager._profiles[id4]["seq"] == 3
                assert Path(p4).is_dir()

                # ---- 5. 关闭最高优先级档案 → 新会话拿回它（复用率的核心） ----
                _close(manager, a1)
                d1 = manager.get("B", "复用会话")
                assert _acquire(manager, d1) == p1
                assert d1.profile_id == id1
                # 复用档案后重新启动的浏览器要重新取色（旧色已随关闭释放）。
                _write_settings(
                    store,
                    [
                        {"border_color": "#123456", "text_color": "#ffffff"},
                        {"border_color": "#654321", "text_color": "#ffffff"},
                    ],
                )
                assert manager._allocate_theme(d1)["border_color"] == "#123456"

                # ---- 6. 删会话但浏览器还活着：视作弃养，不能被「打开浏览器」自动领回 ----
                _attach(manager, b1, 12343)
                assert b1.theme is not None
                survivor_dir = b1.profile_dir
                survivor_theme = dict(b1.theme)
                survivor_id = b1.profile_id
                assert manager.release("B", "会话一") is True
                assert manager.peek("B", "会话一") is None
                assert Path(survivor_dir).is_dir()  # 不删目录
                assert survivor_id in manager._live_profiles  # 仍被存活进程占着
                assert survivor_id in manager._used_profile_ids(manager.sessions())
                # 新语义：删除会话 = 弃养（不再是 owner_released 自动复用）
                assert manager._profiles[survivor_id].get("relinquished") is True
                assert manager._profiles[survivor_id].get("owner_released") is None
                assert manager._live_profiles[survivor_id].get("abandoned") is True
                assert manager._live_profiles[survivor_id]["agent_id"] == ""

                e1 = manager.get("A", "接管会话")
                # 「打开浏览器」只做新分配，绝不接管弃养浏览器
                assert _acquire(manager, e1) != survivor_dir
                assert e1.profile_id != survivor_id
                assert survivor_id in manager._live_profiles

                # 「接管已有浏览器」才是弃养池的唯一入口
                with patch.object(
                    BrowserController, "ensure_connected", lambda self: None
                ):
                    taken6 = manager.takeover_abandoned("A", "接管会话")
                assert taken6.get("ok") is True, taken6
                assert e1.profile_id == survivor_id
                assert e1.theme == survivor_theme  # 接管存活窗口时沿用原颜色
                assert survivor_id not in manager._live_profiles

                # ---- 7. 暂停 / 标签页上限不回归 ----
                assert manager.toggle_pause("A", "会话一") is True
                assert manager.status("A", "会话一")["paused"] is True
                assert manager.toggle_pause("A", "会话一") is False

                # ---- 8. 删除 multi-agent：只摘会话，存活的浏览器转弃养 ----
                live_before = set(manager._profiles)
                released = manager.release_agent("B")
                assert released >= 1
                assert not [s for s in manager.sessions() if s.agent_id == "B"]
                assert set(manager._profiles) == live_before
                # 新语义：只对「浏览器仍存活」的档案写 relinquished；已关闭的
                # 档案不写任何标记，删除会话对全局池没有影响。
                for pid, live in manager._live_profiles.items():
                    item = manager._profiles.get(pid) or {}
                    if live.get("agent_id") == "B" or item.get("last_agent_id") == "B":
                        assert item.get("relinquished") is True
                assert all(
                    item.get("owner_released") is None
                    for item in manager._profiles.values()
                )

                # ---- 9. 程序重启：存活档案被发现，并能被原会话接管 ----
                _attach(manager, a3, 12344)  # a3 仍租着 p2
                a3_theme = dict(a3.theme)
                a3_dir = a3.profile_dir
                a3_id = a3.profile_id
                manager._monitor_stop.set()
                manager.shutdown()

                restarted = bs.BrowserSessionManager(store)
                restarted._discover_live_profiles()
                _quiet(restarted)
                assert a3_id in restarted._live_profiles
                # BID115：程序重启后会话还没进内存，状态接口也要能直接看到
                # 仍归它的浏览器（否则前端没有绿灯、也没有「放弃接管权」）。
                assert restarted.status("A", "会话三")["connected"] is True
                assert restarted.status("A", "会话三")["port"] == 12344
                # 程序重启后原会话还没进内存，别的会话不能抢它的窗口：
                # 只能拿空闲档案，或新建。
                other = restarted.get("B", "抢窗口")
                other_profile = _acquire(restarted, other)
                assert other.profile_id != a3_id
                assert other_profile != a3_dir
                adopted = restarted.get("A", "会话三")
                assert adopted.profile_id == a3_id
                assert adopted.profile_dir == a3_dir
                assert adopted.theme == a3_theme
                assert a3_id not in restarted._live_profiles
                restarted.shutdown()

                # ---- 10. 旧版「会话 → profile」映射全部导入全局池 ----
                legacy_base = base / "legacy"
                legacy_store = Store(legacy_base)
                legacy_dir = legacy_store._dir
                # 先按旧格式写两条记录（含 released 标记与配色快照）
                legacy = {
                    "A\u241f一": {
                        "agent_id": "A",
                        "thread_id": "一",
                        "agent_name": "写作助手",
                        "profile_dir": ".chrome-profiles/A/一-aaaa1111",
                        "created_at": "2026-01-02 00:00:00",
                        "theme": {"border_color": "#ff0000", "text_color": "#ffffff"},
                        "released": True,
                        "released_at": "2026-01-03 00:00:00.000001",
                    },
                    "B\u241f二": {
                        "agent_id": "B",
                        "thread_id": "二",
                        "agent_name": "研究助手",
                        "profile_dir": ".chrome-profiles/B/二-bbbb2222",
                        "created_at": "2026-01-01 00:00:00",
                    },
                }
                (legacy_dir / "browser_profiles.json").write_text(
                    json.dumps(legacy, ensure_ascii=False), encoding="utf-8"
                )
                legacy_manager = bs.BrowserSessionManager(legacy_store)
                _quiet(legacy_manager)
                assert len(legacy_manager._profiles) == 2
                ordered = legacy_manager._ordered_profile_ids()
                assert ordered[0] == bs._profile_id_for_dir(
                    ".chrome-profiles/B/二-bbbb2222"
                )
                assert ordered[1] == bs._profile_id_for_dir(
                    ".chrome-profiles/A/一-aaaa1111"
                )
                assert legacy_manager._profiles[ordered[1]]["theme"] == {
                    "border_color": "#ff0000",
                    "text_color": "#ffffff",
                }
                assert legacy_manager._profiles[ordered[1]].get("relinquished") is True
                assert legacy_manager._profiles[ordered[0]]["last_agent_id"] == "B"
                # 迁移后落盘为 v2，并留了 v1 备份
                saved = json.loads(
                    (legacy_dir / "browser_profiles.json").read_text(encoding="utf-8")
                )
                assert saved["version"] == 2
                assert isinstance(saved["profiles"], dict)
                assert (legacy_dir / "browser_profiles.v1.bak.json").is_file()
                # 旧档案进入池后也能正常租用（目录不存在时懒创建）
                l1 = legacy_manager.get("A", "新会话")
                assert _acquire(legacy_manager, l1) == str(
                    (base / ".chrome-profiles/B/二-bbbb2222").resolve()
                )
                legacy_manager.shutdown()

                # ---- 11. agent 改名只改「上次使用者」，不动档案 id / 目录 ----
                renamed = bs.BrowserSessionManager(legacy_store)
                _quiet(renamed)
                assert renamed.rename_agent("A", "A2") is True
                for profile in renamed._profiles.values():
                    assert profile["last_agent_id"] != "A"
                reloaded = bs.BrowserSessionManager(legacy_store)
                _quiet(reloaded)
                assert reloaded._ordered_profile_ids() == renamed._ordered_profile_ids()
                assert set(reloaded._profiles) == set(renamed._profiles)
                renamed.shutdown()
                reloaded.shutdown()

                # ---- 12. BID114：放弃 / 接管浏览器（不关闭进程） ----
                own_base = base / "ownership"
                own_store = Store(own_base)
                _write_settings(own_store)
                owner = bs.BrowserSessionManager(own_store)
                _quiet(owner)

                a = owner.get("A", "会话一")
                p1 = _acquire(owner, a)
                id1 = a.profile_id
                _attach(owner, a, 12501)
                t1 = owner._allocate_theme(a)
                assert owner.has_abandoned_browser() is False

                r = owner.relinquish("A", "会话一")
                assert r.get("ok") is True, r
                assert a.profile_id is None and a.profile_dir == ""
                assert a.controller.launcher.profile_dir is None
                assert a.controller.client is None  # detach_browser 已断开 CDP
                assert owner._profiles[id1].get("relinquished") is True
                assert owner._profiles[id1].get("owner_released") is None
                assert id1 in owner._live_profiles
                assert 12501 in LIVE_PORTS  # 浏览器进程仍在
                assert owner.has_abandoned_browser() is True
                assert owner.status("A", "会话一")["connected"] is False

                # 显式放弃的浏览器不会被普通浏览器工具自动领走：新会话只能新建档案。
                b = owner.get("B", "接管会话")
                p2 = _acquire(owner, b)
                assert b.profile_id != id1 and p2 != p1

                # 「接管已有浏览器」：自动挑优先级最高的弃养浏览器并重连 CDP。
                with patch.object(BrowserController, "ensure_connected", lambda self: None):
                    taken = owner.takeover_abandoned("B", "接管会话")
                assert taken.get("ok") is True, taken
                assert b.profile_id == id1
                assert b.profile_dir == p1
                assert b.theme == t1
                assert id1 not in owner._live_profiles
                assert owner._profiles[id1].get("relinquished") is None
                assert owner.has_abandoned_browser() is False
                assert owner.status("B", "接管会话")["connected"] is True

                # 两个弃养浏览器并存时，接管必须按档案创建时间取最早的那个。
                d = owner.get("B", "第二弃养")
                p2 = _acquire(owner, d)
                id2 = d.profile_id
                _attach(owner, d, 12502)
                owner._allocate_theme(d)
                assert owner.relinquish("B", "接管会话").get("ok") is True
                assert owner.relinquish("B", "第二弃养").get("ok") is True
                assert id1 in owner._live_profiles and id2 in owner._live_profiles
                e = owner.get("A", "优先接管")
                with patch.object(BrowserController, "ensure_connected", lambda self: None):
                    first = owner.takeover_abandoned("A", "优先接管")
                assert first.get("ok") is True, first
                assert e.profile_id == id1, "应按创建时间接管最早的弃养浏览器"

                # 没有归属浏览器时，放弃接口如实失败。
                f = owner.get("A", "空接管")
                assert f.profile_id is None
                assert owner.relinquish("A", "空接管").get("ok") is False
                owner.shutdown()

                # ---- 13. BID115：普通重启后进入会话即恢复，可直接放弃接管权 ----
                r_base = base / "restart_plain"
                r_store = Store(r_base)
                _write_settings(r_store)
                r1 = bs.BrowserSessionManager(r_store)
                _quiet(r1)
                ra = r1.get("A", "会话一")
                _acquire(r1, ra)
                _attach(r1, ra, 12511)
                r1._allocate_theme(ra)
                r1.shutdown()

                r2 = bs.BrowserSessionManager(r_store)
                r2._discover_live_profiles()
                _quiet(r2)
                # 会话尚未创建：状态接口按档案表现场恢复，前端直接绿灯。
                assert r2.peek("A", "会话一") is None
                assert r2.status("A", "会话一")["connected"] is True
                assert r2.status("A", "会话一")["port"] == 12511
                # 不需要先点一次「打开浏览器」，直接放弃也能成功。
                assert r2.relinquish("A", "会话一").get("ok") is True
                assert r2.peek("A", "会话一").profile_id is None
                assert r2.has_abandoned_browser() is True
                # 放弃后浏览器进程仍在，但已不属于原会话，不再给它着色。
                assert not [
                    e
                    for e in r2.browser_theme_entries()
                    if e["agent_id"] == "A" and e["thread_id"] == "会话一"
                ]
                r2.shutdown()

                # ---- 14. BID115：显式放弃后重启，浏览器仍在弃养池、不回到原会话 ----
                a_base = base / "restart_abandoned"
                a_store = Store(a_base)
                _write_settings(a_store)
                a1m = bs.BrowserSessionManager(a_store)
                _quiet(a1m)
                aa = a1m.get("A", "会话一")
                _acquire(a1m, aa)
                _attach(a1m, aa, 12512)
                a1m._allocate_theme(aa)
                abandoned_id = aa.profile_id
                assert a1m.relinquish("A", "会话一").get("ok") is True
                a1m.shutdown()

                # 14a. 程序刚启动、discovery 还没登记弃养档案时，「打开浏览器」
                # 也绝不能把弃养档案租给原会话（那会表现成「重启后自动分配」）。
                a0m = bs.BrowserSessionManager(a_store)
                _quiet(a0m)
                a0m._live_profiles.clear()
                a0 = a0m.get("A", "会话一")
                assert a0.profile_id is None
                assert a0m._acquire_profile(a0)
                assert a0.profile_id != abandoned_id
                assert a0m._profiles[abandoned_id].get("relinquished") is True
                a0m.shutdown()

                a2m = bs.BrowserSessionManager(a_store)
                a2m._discover_live_profiles()
                _quiet(a2m)
                live = list(a2m._live_profiles.values())
                assert len(live) == 1
                # 弃养 = 没有归属：归属键必须被清空，不能继续挂在最后一个放弃它的会话上。
                assert live[0].get("abandoned") is True
                assert live[0]["agent_id"] == "" and live[0]["thread_id"] == ""
                assert a2m.has_abandoned_browser() is True
                assert a2m.status("A", "会话一")["connected"] is False
                assert not [
                    e
                    for e in a2m.browser_theme_entries()
                    if e["agent_id"] == "A" and e["thread_id"] == "会话一"
                ]
                # 但它仍占着颜色：设置弹窗要能据此标「使用中」。
                abandoned_entries = [
                    e for e in a2m.browser_theme_entries() if e.get("abandoned")
                ]
                assert len(abandoned_entries) == 1
                same = a2m.get("A", "会话一")
                assert same.profile_id is None, "弃养浏览器不能被原会话自动拿回"

                # 用户看到「接管已有浏览器」时可能先点过「打开浏览器」：
                # 新租约还在启动中也不该报「该会话已经有一个浏览器」。
                new_path = a2m._acquire_profile(same)
                assert new_path and same.profile_id

                class _FakeProc:
                    terminated = False

                    def poll(self):
                        return None

                    def terminate(self):
                        self.terminated = True

                fake = _FakeProc()
                same.controller.launcher.process = fake
                with patch.object(
                    BrowserController, "ensure_connected", lambda self: None
                ):
                    taken = a2m.takeover_abandoned("A", "会话一")
                assert taken.get("ok") is True, taken
                assert taken["port"] == 12512
                assert fake.terminated is True
                assert same._probe_port == 12512
                assert a2m.has_abandoned_browser() is False
                a2m.shutdown()

                # ---- 15. BID115：同会话同时存在「弃养档案」+「普通归属档案」 ----
                # 这是运行副本复现现场的结构：弃养的 p-88 与上次 open 产生的
                # p-820 的 last_thread 都是岗查查一号。重启后普通归属应自动恢复
                # （绿灯/放弃），点「接管」应幂等成功而不是弹红字；弃养仍在池里。
                x_base = base / "restart_mixed"
                x_store = Store(x_base)
                _write_settings(x_store)
                x1 = bs.BrowserSessionManager(x_store)
                _quiet(x1)
                xa = x1.get("A", "会话一")
                _acquire(x1, xa)
                _attach(x1, xa, 12531)
                x1._allocate_theme(xa)
                x_abandoned = xa.profile_id
                assert x1.relinquish("A", "会话一").get("ok") is True

                # 同一会话再打开一个普通浏览器（模拟复现里的 p-820）。
                xa2 = x1.get("A", "会话一")
                assert xa2 is xa
                assert x1._acquire_profile(xa2)
                x_plain = xa2.profile_id
                assert x_plain != x_abandoned
                _attach(x1, xa2, 12532)
                x1._allocate_theme(xa2)
                x1.shutdown()

                x2 = bs.BrowserSessionManager(x_store)
                x2._discover_live_profiles()
                _quiet(x2)
                # 普通归属自动恢复：前端直接看到绿灯与「放弃」，不再显示「接管」。
                assert x2.status("A", "会话一")["connected"] is True
                assert x2.status("A", "会话一")["port"] == 12532
                x_entries = x2.browser_theme_entries()
                assert (
                    len(
                        [
                            e
                            for e in x_entries
                            if e["agent_id"] == "A"
                            and e["thread_id"] == "会话一"
                        ]
                    )
                    == 1
                ), "同一会话只应有一条普通归属着色，弃养条目不能重复挂回原会话"
                assert len([e for e in x_entries if e.get("abandoned")]) == 1
                # 前端在重启时已经恢复 connected=true，按钮会显示「放弃」，
                # 不会显示「接管」；因此正常 UI 路径不会去调 takeover，也就
                # 不会撞上后端「当前会话已经有一个浏览器」的保护。
                # status 只读，不应顺手创建 BrowserSession。
                assert x2.peek("A", "会话一") is None
                # 弃养档案仍在池里，仍可被另一个会话显式接管。
                assert x2._profiles[x_abandoned].get("relinquished") is True
                assert x_abandoned in x2._live_profiles
                # 弃养档案仍在池里，仍可被另一个会话显式接管。
                assert x2._profiles[x_abandoned].get("relinquished") is True
                assert x_abandoned in x2._live_profiles
                other_x = x2.get("B", "接管会话")
                with patch.object(
                    BrowserController, "ensure_connected", lambda self: None
                ):
                    got_x = x2.takeover_abandoned("B", "接管会话")
                assert got_x.get("ok") is True, got_x
                assert got_x.get("port") == 12531
                assert other_x.profile_id == x_abandoned
                x2.shutdown()

                # ---- 16. 删除「没有打开浏览器」的会话：对全局池零影响 ----
                z_base = base / "release_without_browser"
                z_store = Store(z_base)
                _write_settings(z_store)
                z = bs.BrowserSessionManager(z_store)
                _quiet(z)
                za = z.get("A", "会话一")
                z_path = _acquire(z, za)
                z_pid = za.profile_id
                assert z_pid not in z._live_profiles
                assert z.release("A", "会话一") is True
                assert z._profiles[z_pid].get("relinquished") is None
                assert z._profiles[z_pid].get("owner_released") is None
                assert z_pid not in z._live_profiles
                # 该档案仍是空闲档案，下一个会话可按优先级直接租用（新开浏览器）。
                zb = z.get("B", "新会话")
                assert _acquire(z, zb) == z_path
                assert zb.profile_id == z_pid
                z.shutdown()

                # ---- 17. 弃养浏览器关闭后，档案应回到全局池（旧标记不永久占位） ----
                y_base = base / "abandoned_closed"
                y_store = Store(y_base)
                _write_settings(y_store)
                y1 = bs.BrowserSessionManager(y_store)
                _quiet(y1)
                ya = y1.get("A", "会话一")
                _acquire(y1, ya)
                y_dir = ya.profile_dir
                _attach(y1, ya, 12541)
                y1._allocate_theme(ya)
                y_pid = ya.profile_id
                assert y1.relinquish("A", "会话一").get("ok") is True
                assert y1._profiles[y_pid].get("relinquished") is True
                # 模拟浏览器关闭：端口消失 + 文件删除 + live 清理
                LIVE_PORTS.discard(12541)
                (Path(y_dir) / "DevToolsActivePort").unlink(missing_ok=True)
                y1._live_profiles.pop(y_pid, None)
                y1.shutdown()

                y2 = bs.BrowserSessionManager(y_store)
                _quiet(y2)
                assert y2._profiles[y_pid].get("relinquished") is True
                yb = y2.get("B", "新会话")
                # 浏览器已关：弃养标记是陈旧的，_lease_profile_locked 会清掉它，
                # 让档案按全局池优先级重新参与分配。
                assert _acquire(y2, yb) == y_dir
                assert yb.profile_id == y_pid
                assert y2._profiles[y_pid].get("relinquished") is None
                y2.shutdown()

                # ---- 18. 重启后 _sessions 为空，删 agent 仍应把存活浏览器转弃养 ----
                w_base = base / "release_agent_after_restart"
                w_store = Store(w_base)
                _write_settings(w_store)
                w1 = bs.BrowserSessionManager(w_store)
                _quiet(w1)
                wa = w1.get("A", "会话一")
                _acquire(w1, wa)
                _attach(w1, wa, 12551)
                w1._allocate_theme(wa)
                w_pid = wa.profile_id
                w1.shutdown()

                w2 = bs.BrowserSessionManager(w_store)
                w2._discover_live_profiles()
                _quiet(w2)
                assert w2.sessions() == []
                assert w_pid in w2._live_profiles
                assert w2.release_agent("A") == 0  # 没有内存会话可摘
                assert w2._profiles[w_pid].get("relinquished") is True
                assert w2._live_profiles[w_pid].get("abandoned") is True
                assert w2._live_profiles[w_pid]["agent_id"] == ""
                wb = w2.get("B", "接管会话")
                with patch.object(
                    BrowserController, "ensure_connected", lambda self: None
                ):
                    got_w = w2.takeover_abandoned("B", "接管会话")
                assert got_w.get("ok") is True, got_w
                assert got_w.get("port") == 12551
                assert wb.profile_id == w_pid
                w2.shutdown()

                manager.shutdown()
        finally:
            bs.ROOT = old_root
            LIVE_PORTS.clear()
    print("verify_browser_sessions: OK")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
