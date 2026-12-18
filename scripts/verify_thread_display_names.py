"""会话显示名（后端薄字典）离线验证。

覆盖：
- 字典规整：`{A:B, B:D}` 键值交叉、撞未改名会话实际名、失效条目；
- 重命名 / 新建冲突规则与文案；
- 导入显示名的两遍分配、旧档案缺字段、批内冲突、后缀不抢待分配期望名；
- 独立 JSON 存储的落盘/重读/删除释放/agent 改名迁移；
- 旧 `ui_prefs.json` 的 `thread_alias_<agentId>` 一次性迁移。

不连数据库、不启动应用。用法（项目根目录）：

    venv\\Scripts\\python.exe scripts/verify_thread_display_names.py
"""

from __future__ import annotations

import asyncio
import json
import shutil
import sys
import tempfile
from pathlib import Path
from types import SimpleNamespace

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from app.services import thread_names as tn  # noqa: E402
from app.services.ui_prefs import UiPrefsStore  # noqa: E402


def check_clean_mapping() -> None:
    # 键值交叉合法：B 是会话 B 的 thread_id，但会话 B 已改名显示为 A。
    cross = {"A": "B", "B": "D"}
    assert tn.clean_mapping(cross, {"B", "D"}) == cross
    # 显示名 = 自己的 thread_id 等价于没有自定义名。
    assert tn.clean_mapping({"A": "A"}, {"A"}) == {}
    # 旧前端剪枝的同一组边界：重复值只留第一条、缺会话丢弃、
    # 显示名撞未改名会话实际名丢弃；但只要那个实际名对应的会话也已改名，就合法。
    threads = [
        {"thread_id": "A"},
        {"thread_id": "B"},
        {"thread_id": "D"},
        {"thread_id": "T"},
        {"thread_id": "T2"},
    ]
    mapping = {
        "A": "B",
        "B": "D",
        "X": "X",
        "缺会话": "不存在",
        "重1": "T",
        "重2": "T",
        "撞名": "A",
    }
    cleaned = tn.clean_mapping(mapping, {t["thread_id"] for t in threads})
    assert cleaned == {"A": "B", "B": "D", "重1": "T", "撞名": "A"}, cleaned
    # 如果没有「撞名 -> A」使会话 A 也改名，则 A 是未改名会话，A -> B 必须被清理。
    assert tn.clean_mapping({"A": "B", "B": "D"}, {"A", "B", "D"}) == {}

    displayed = tn.attach_display_names(
        [{"thread_id": "B"}, {"thread_id": "D"}], {"报告": "B"}
    )
    assert [t["display_name"] for t in displayed] == ["报告", "D"], displayed
    assert tn.effective_display_name({"报告": "B"}, "B") == "报告"
    assert tn.effective_display_name({"报告": "B"}, "D") == "D"


def check_validation_and_conflicts() -> None:
    assert tn.validate_new_display_name("")[0] == "display_name_empty"
    assert tn.validate_new_display_name("   ")[0] == "display_name_empty"
    assert tn.validate_new_display_name("a\nb")[0] == "display_name_invalid_char"
    assert tn.validate_new_display_name("x" * 81)[0] == "display_name_too_long"
    assert tn.validate_new_display_name(" 周报 ")[0] == ""

    threads = [
        {"thread_id": "A", "display_name": "A"},
        {"thread_id": "B", "display_name": "C"},
        {"thread_id": "D", "display_name": "D"},
    ]
    # 重命名：可等于别人已不使用的 thread_id；不能撞有效显示名。
    assert tn.rename_conflict(threads, "A", "B") is None
    conflict = tn.rename_conflict(threads, "A", "C")
    assert conflict == {"actual_name": "B", "actual_display_name": "C"}, conflict
    assert tn.rename_conflict(threads, "A", "A") is None  # 自己的当前显示名不算
    message = tn.rename_conflict_message("C", conflict or {})
    assert "{" not in message and "}" not in message

    info = tn.create_conflict(threads, "A")
    assert info["actual_taken"] and not info["display_name_taken"], info
    info = tn.create_conflict(threads, "C")
    assert not info["actual_taken"] and info["display_name_taken"], info
    assert info["owner_thread_id"] == "B"
    info = tn.create_conflict(threads, "B")
    assert info["actual_taken"] and info["actual_display_name"] == "C", info
    message = tn.create_conflict_message("C", info)
    assert "{" not in message and "}" not in message


def check_import_assignment() -> None:
    target = [
        {"thread_id": "t1", "display_name": "报告"},
        {"thread_id": "t2", "display_name": "t2"},
    ]
    items = [
        {"thread_id": "t3", "display_name": "报告"},  # 撞显示名 → 加后缀
        {"thread_id": "t4", "display_name": "新名"},  # 不冲突 → 保留
        {"thread_id": "t5", "display_name": "t2"},  # 撞未改名会话实际名 → 加后缀
        {"thread_id": "t6", "display_name": "t1"},  # t1 已改名 → 键值交叉合法
        {"thread_id": "t7", "display_name": "t7"},  # 等于实际名 → 默认显示名
    ]
    out = tn.assign_import_display_names(target, items)
    assert [x["display_name"] for x in out] == [
        "报告 (导入)",
        "新名",
        "t2 (导入)",
        "t1",
        "t7",
    ], out
    assert out[0]["display_name_renamed"] is True
    assert out[1]["display_name_renamed"] is False
    assert out[2]["display_name_renamed"] is True
    assert out[3]["display_name_renamed"] is False
    assert out[4]["display_name_renamed"] is False
    # 目标已有显示名不动、源显示名原样返回。
    assert target[0]["display_name"] == "报告"
    assert out[0]["source_display_name"] == "报告"

    # 增补 / 抢名：后缀不能抢走排在后面、但本来可以不冲突保留的期望名。
    out = tn.assign_import_display_names(
        [{"thread_id": "X", "display_name": "X"}],
        [
            {"thread_id": "N1", "display_name": "X"},
            {"thread_id": "N2", "display_name": "X (导入)"},
        ],
    )
    assert [x["display_name"] for x in out] == ["X (导入 2)", "X (导入)"], out

    # 批内同名（脏归档）：按归档顺序先到先得，后者加后缀。
    out = tn.assign_import_display_names(
        [], [{"thread_id": "N1", "display_name": "同名"}, {"thread_id": "N2", "display_name": "同名"}]
    )
    assert [x["display_name"] for x in out] == ["同名", "同名 (导入)"], out

    # 旧档案没有 display_name：回退为新 thread_id；若这个新 id 也撞目标显示名，仍要加后缀。
    out = tn.assign_import_display_names(
        [{"thread_id": "old", "display_name": "N1"}],
        [
            {"thread_id": "N1"},
            {"thread_id": "N2", "display_name": None},
        ],
    )
    assert [x["display_name"] for x in out] == ["N1 (导入)", "N2"], out
    assert out[0]["display_name_renamed"] is True

    # 空 / 非字符串 / 控制字符 → 回退为实际名并带 warning，不挡内容导入。
    out = tn.assign_import_display_names(
        [], [{"thread_id": "N1", "display_name": ""}, {"thread_id": "N2", "display_name": 123}, {"thread_id": "N3", "display_name": "a\nb"}]
    )
    assert [x["display_name"] for x in out] == ["N1", "N2", "N3"], out
    assert "为空" in out[0]["display_name_warning"], out[0]
    assert "不是字符串" in out[1]["display_name_warning"], out[1]
    assert "控制字符" in out[2]["display_name_warning"], out[2]


def check_store(tmp: Path) -> None:
    config_dir = tmp / "store_configs"
    store = tn.ThreadNameStore(config_dir)
    assert store.get("agent1") == {}
    assert store.effective_name("agent1", "T1") == "T1"

    store.set_agent("agent1", {"周报": "T1", "A": "B", "B": "D"})
    on_disk = json.loads((config_dir / tn.THREAD_NAMES_FILE_NAME).read_text(encoding="utf-8"))
    assert on_disk["version"] == 1
    assert on_disk["agents"]["agent1"]["周报"] == "T1"
    again = tn.ThreadNameStore(config_dir)
    assert again.get("agent1") == {"周报": "T1", "A": "B", "B": "D"}
    assert again.effective_name("agent1", "T1") == "周报"

    assert again.remove_thread("agent1", "T1") is True
    assert again.get("agent1") == {"A": "B", "B": "D"}
    assert again.remove_agent("agent1") is True
    assert again.get("agent1") == {}

    again.set_agent("旧 Agent", {"显示": "T1"})
    assert again.rename_agent("旧 Agent", "新 Agent") is True
    assert again.get("旧 Agent") == {}
    assert again.get("新 Agent") == {"显示": "T1"}


def check_legacy_migration(tmp: Path) -> None:
    config_dir = tmp / "legacy_configs"
    prefs = UiPrefsStore(config_dir)
    prefs.apply(
        {
            "thread_alias_agentA": json.dumps(
                {"周报": "T1", "A": "B", "B": "D"}, ensure_ascii=False
            ),
            "thread_alias_agentB": "not-json",
            "hidden_agents": "[]",
        }
    )
    store = tn.ThreadNameStore(config_dir)
    store.set_agent("agentA", {"已有": "T9"})
    count = tn.migrate_legacy_ui_prefs(store, prefs)
    assert count == 2, count
    assert store.get("agentA") == {
        "已有": "T9",
        "周报": "T1",
        "A": "B",
        "B": "D",
    }, store.get("agentA")
    assert store.get("agentB") == {}
    left = prefs.all()
    assert "thread_alias_agentA" not in left and "thread_alias_agentB" not in left
    assert left.get("hidden_agents") == "[]"
    # 再跑一次是 no-op（旧键已经清掉）。
    assert tn.migrate_legacy_ui_prefs(store, prefs) == 0


def check_identity_rename_migration(tmp: Path) -> None:
    config_dir = tmp / "identity_configs"
    config_dir.mkdir(parents=True, exist_ok=True)
    store = tn.ThreadNameStore(config_dir)
    store.set_agent("old-agent", {"老名": "T1"})
    assert tn.migrate_agent_key_file(config_dir, "old-agent", "new-agent") is True
    again = tn.ThreadNameStore(config_dir)
    assert again.get("old-agent") == {}
    assert again.get("new-agent") == {"老名": "T1"}

    # identity_migration 也要把旧 ui_prefs 的 thread_alias_<agentId> 键跟着改名。
    from app.services import identity_migration

    prefs_path = config_dir / "ui_prefs.json"
    prefs_path.write_text(
        json.dumps({"thread_alias_old-agent": "{}"}, ensure_ascii=False),
        encoding="utf-8",
    )
    identity_migration._migrate_ui_prefs(prefs_path, "old-agent", "new-agent")
    data = json.loads(prefs_path.read_text(encoding="utf-8"))
    assert "thread_alias_old-agent" not in data
    assert data.get("thread_alias_new-agent") == "{}"


def check_chat_manager(tmp: Path) -> None:
    """ChatManager 的列表/新建/重命名/删除与薄字典接线（不连数据库）。"""
    from app.services import chat as chat_module
    from app.services import threads as threads_service

    class FakeConfigStore:
        def __init__(self, base: Path):
            self._dir = base

        def load(self, agent_id: str):
            if agent_id != "agent":
                raise FileNotFoundError(agent_id)
            return SimpleNamespace(checkpoint_conn_string="fake")

    async def run() -> None:
        rows = [
            {"thread_id": "A", "checkpoints": 1, "last_updated": ""},
            {"thread_id": "B", "checkpoints": 1, "last_updated": ""},
        ]

        async def fake_list(_conn: str):
            return [dict(r) for r in rows]

        async def fake_register(_conn: str, tid: str):
            if not any(r["thread_id"] == tid for r in rows):
                rows.append({"thread_id": tid, "checkpoints": 0, "last_updated": ""})

        async def fake_delete(_conn: str, tid: str):
            rows[:] = [r for r in rows if r["thread_id"] != tid]

        original = (
            threads_service.list_threads,
            threads_service.register_thread,
            threads_service.delete_thread,
        )
        threads_service.list_threads = fake_list
        threads_service.register_thread = fake_register
        threads_service.delete_thread = fake_delete
        try:
            store = tn.ThreadNameStore(tmp / "cm_configs")
            manager = chat_module.ChatManager(FakeConfigStore(tmp), store)
            listed = await manager.list_threads("agent")
            assert [x["display_name"] for x in listed] == ["A", "B"], listed
            assert await manager.rename_thread("agent", "A", "周报") == {
                "thread_id": "A",
                "display_name": "周报",
            }
            assert store.get("agent") == {"周报": "A"}
            try:
                await manager.rename_thread("agent", "B", "周报")
                raise AssertionError("应报显示名冲突")
            except tn.ThreadNameError as exc:
                assert exc.status_code == 409, exc.status_code
            # 与已改名会话的旧 thread_id 交叉合法。
            await manager.rename_thread("agent", "B", "A")
            assert store.get("agent") == {"周报": "A", "A": "B"}, store.get("agent")
            for bad in ("A", "B", "周报"):
                try:
                    await manager.create_thread("agent", bad)
                    raise AssertionError("应报新建冲突：" + bad)
                except tn.ThreadNameError as exc:
                    assert exc.status_code == 409, (bad, exc.status_code)
            created = await manager.create_thread("agent", "C")
            assert created == {"thread_id": "C", "display_name": "C"}, created
            assert any(r["thread_id"] == "C" for r in rows)
            # 改回自己的 thread_id → 等价的默认显示名，不保留字典条目。
            await manager.rename_thread("agent", "B", "B")
            assert store.get("agent") == {"周报": "A"}, store.get("agent")
            await manager.delete_thread("agent", "A")
            assert store.get("agent") == {}, store.get("agent")
        finally:
            (
                threads_service.list_threads,
                threads_service.register_thread,
                threads_service.delete_thread,
            ) = original

    asyncio.run(run())


def main() -> int:
    tmp = Path(tempfile.mkdtemp(prefix="mas_thread_names_"))
    try:
        check_clean_mapping()
        check_validation_and_conflicts()
        check_import_assignment()
        check_store(tmp)
        check_legacy_migration(tmp)
        check_identity_rename_migration(tmp)
        check_chat_manager(tmp)
    finally:
        shutil.rmtree(tmp, ignore_errors=True)
    print("verify_thread_display_names: OK")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
