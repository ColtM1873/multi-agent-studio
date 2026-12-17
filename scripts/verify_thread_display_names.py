"""ID145 会话显示名（后端化）离线验证。

覆盖：
- ``app.services.thread_names`` 的纯规则：输入校验、重命名/新建冲突、导入显示名分配、
  旧本机字典剪枝迁移；
- Lite SQLite 的真实 ``thread_meta``：旧库加列迁移、设置/清空/只填空/删除释放；
- ChatManager 旧 ``thread_alias_<agentId>`` 惰性迁移：成功清理+标记、失败不删可重试；
- identity_migration 对旧 ``thread_alias_`` / 迁移标记键的改名迁移。

不连真实数据库、不调 LLM、不启动应用；SQLite 用临时目录。
用法（项目根目录）：

    venv\\Scripts\\python.exe scripts\\verify_thread_display_names.py
"""

from __future__ import annotations

import asyncio
import json
import logging
import sqlite3
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from app.services import thread_names  # noqa: E402


def check_pure_rules() -> None:
    # 归一化：空/等值不设自定义名；其它 trim 后原样（不截断老数据）
    assert thread_names.normalize_for_storage("t", None) is None
    assert thread_names.normalize_for_storage("t", "") is None
    assert thread_names.normalize_for_storage("t", "   ") is None
    assert thread_names.normalize_for_storage("t", " t ") is None
    assert thread_names.normalize_for_storage("t", " 周报 ") == "周报"
    long_name = "名" * 100
    assert thread_names.normalize_for_storage("t", long_name) == long_name

    code, _ = thread_names.validate_new_display_name("")
    assert code == "display_name_empty"
    code, _ = thread_names.validate_new_display_name("a\nb")
    assert code == "display_name_invalid_char"
    code, _ = thread_names.validate_new_display_name("x" * 81)
    assert code == "display_name_too_long"
    assert thread_names.validate_new_display_name("周报") == ("", "")

    assert thread_names.effective_display_name({"thread_id": "t"}) == "t"
    assert (
        thread_names.effective_display_name({"thread_id": "t", "display_name": "周报"})
        == "周报"
    )

    # 重命名：允许与【已改名会话】的 thread_id 相同，不允许撞别人有效显示名
    threads = [
        {"thread_id": "A", "display_name": "A"},
        {"thread_id": "B", "display_name": "C"},
        {"thread_id": "D", "display_name": "D"},
    ]
    assert thread_names.rename_conflict(threads, "A", "B") is None
    conflict = thread_names.rename_conflict(threads, "A", "C")
    assert conflict == {"actual_name": "B", "actual_display_name": "C"}
    assert thread_names.rename_conflict(threads, "A", "A") is None

    # 新建冲突：实际名维度 + 显示名维度
    info = thread_names.create_conflict(threads, "A")
    assert info["actual_taken"] and not info["display_name_taken"]
    info = thread_names.create_conflict(threads, "C")
    assert not info["actual_taken"] and info["display_name_taken"]
    assert info["owner_thread_id"] == "B"
    info = thread_names.create_conflict(threads, "B")
    assert info["actual_taken"] and info["actual_display_name"] == "C"
    message = thread_names.create_conflict_message("C", info)
    assert "{" not in message and "}" not in message

    # 导入分配：目标为空时全部保留；没带/等于实际名时落库为 NULL
    out = thread_names.assign_import_display_names(
        [],
        [
            {"thread_id": "T1", "display_name": "甲"},
            {"thread_id": "T2", "display_name": None},
            {"thread_id": "T3", "display_name": "T3"},
        ],
    )
    assert [row["display_name"] for row in out] == ["甲", "T2", "T3"]
    assert [row["stored_display_name"] for row in out] == ["甲", None, None]
    assert all(not row["display_name_renamed"] for row in out)

    # 与目标有效显示名冲突：后缀逐级避开已占名
    target = [
        {"thread_id": "X", "display_name": "X"},
        {"thread_id": "Z", "display_name": "X (导入)"},
    ]
    out = thread_names.assign_import_display_names(
        target,
        [
            {"thread_id": "N1", "display_name": "X"},
            {"thread_id": "N2", "display_name": "未知"},
        ],
    )
    assert out[0]["display_name"] == "X (导入 2)", out[0]
    assert out[0]["display_name_renamed"] is True
    assert out[1]["display_name"] == "未知"
    assert out[1]["display_name_renamed"] is False

    # 脏归档：批内期望名重复 → 先到先得，后到加后缀
    out = thread_names.assign_import_display_names(
        [],
        [
            {"thread_id": "T1", "display_name": "重复"},
            {"thread_id": "T2", "display_name": "重复"},
        ],
    )
    assert out[0]["display_name"] == "重复"
    assert out[1]["display_name"] == "重复 (导入)", out[1]
    assert out[1]["display_name_renamed"] is True

    # 旧归档（无 display_name）：期望名=新实际名；与目标显示名冲突也给后缀
    out = thread_names.assign_import_display_names(
        [{"thread_id": "Other", "display_name": "新会话"}],
        [{"thread_id": "新会话", "display_name": None}],
    )
    assert out[0]["display_name"] == "新会话 (导入)", out[0]
    assert out[0]["stored_display_name"] == "新会话 (导入)"
    assert out[0]["display_name_renamed"] is True

    # 旧字典合法交叉：显示名可等于另一个已改名会话的 thread_id
    target = [
        {"thread_id": "B", "display_name": "A"},
        {"thread_id": "D", "display_name": "B"},
    ]
    out = thread_names.assign_import_display_names(
        target, [{"thread_id": "N", "display_name": "D"}]
    )
    assert out[0]["display_name"] == "D", out[0]
    assert out[0]["display_name_renamed"] is False

    # 超长归档名截断 + 冲突时后缀仍不超过 80 字符
    out = thread_names.assign_import_display_names(
        [{"thread_id": "T", "display_name": "名" * 80}],
        [{"thread_id": "N", "display_name": "名" * 100}],
    )
    assert out[0]["display_name"].endswith(" (导入)")
    assert len(out[0]["display_name"]) <= thread_names.MAX_DISPLAY_NAME_LEN

    # 旧本机字典剪枝：缺会话/重复值/撞未改名实际名 丢弃；{A:B,B:D} 合法
    thread_items = [
        {"thread_id": "A"},
        {"thread_id": "B"},
        {"thread_id": "D"},
        {"thread_id": "T"},
        {"thread_id": "T2"},
    ]
    migrated = thread_names.migrate_legacy_aliases(
        thread_items,
        {"A": "B", "B": "D", "X": "X", "缺会话": "不存在", "重1": "T", "重2": "T", "撞名": "A"},
    )
    assert migrated == [
        {"thread_id": "B", "display_name": "A"},
        {"thread_id": "D", "display_name": "B"},
        {"thread_id": "T", "display_name": "重1"},
        {"thread_id": "A", "display_name": "撞名"},
    ], migrated
    assert thread_names.migrate_legacy_aliases([], "not-json") == []
    assert thread_names.migrate_legacy_aliases([], None) == []
    print("  纯规则（校验/冲突/导入分配/旧字典剪枝）：OK")


async def check_sqlite(tmp: Path) -> None:
    from lite.app import sqlite_store

    config_dir = tmp / "configs_old"
    config_dir.mkdir(parents=True, exist_ok=True)
    old_dir = sqlite_store.CONFIG_DIR
    sqlite_store.CONFIG_DIR = config_dir
    agent_id = "旧库"
    db_path = sqlite_store.storage.sqlite_db_path(config_dir, agent_id)
    assert str(db_path).startswith(str(tmp)), "测试不能写到真实 configs"
    db_path.parent.mkdir(parents=True, exist_ok=True)
    # 造一个旧版 thread_meta（没有 display_name 列）
    conn = sqlite3.connect(str(db_path))
    conn.execute(
        "CREATE TABLE thread_meta ("
        "thread_id TEXT PRIMARY KEY, "
        "created_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime')))"
    )
    conn.execute("INSERT INTO thread_meta (thread_id) VALUES ('旧会话')")
    conn.commit()
    conn.close()

    try:
        listed = await sqlite_store.list_threads(agent_id)
        old = next(t for t in listed if t["thread_id"] == "旧会话")
        assert old["display_name"] == "旧会话", old

        assert await sqlite_store.set_thread_display_name(agent_id, "旧会话", "周报")
        assert await sqlite_store.get_thread_display_name(agent_id, "旧会话") == "周报"
        listed = await sqlite_store.list_threads(agent_id)
        assert next(t for t in listed if t["thread_id"] == "旧会话")["display_name"] == "周报"

        # 只填空：已有自定义名时不被旧字典覆盖
        assert await sqlite_store.fill_thread_display_name_if_empty(agent_id, "旧会话", "旧值")
        assert await sqlite_store.get_thread_display_name(agent_id, "旧会话") == "周报"

        await sqlite_store.register_thread(agent_id, "新会话")
        listed = await sqlite_store.list_threads(agent_id)
        assert next(t for t in listed if t["thread_id"] == "新会话")["display_name"] == "新会话"
        assert await sqlite_store.fill_thread_display_name_if_empty(agent_id, "新会话", "新名字")
        assert await sqlite_store.get_thread_display_name(agent_id, "新会话") == "新名字"

        # 设置成实际名 = 清空自定义名
        assert await sqlite_store.set_thread_display_name(agent_id, "新会话", "新会话")
        assert await sqlite_store.get_thread_display_name(agent_id, "新会话") == "新会话"

        # 不存在的会话不能凭空造 meta 行
        assert not await sqlite_store.set_thread_display_name(agent_id, "不存在", "名字")

        await sqlite_store.delete_thread(agent_id, "新会话")
        listed = await sqlite_store.list_threads(agent_id)
        assert all(t["thread_id"] != "新会话" for t in listed)
    finally:
        await sqlite_store.close_all()
        sqlite_store.CONFIG_DIR = old_dir

    # 删除后再读：回退实际名（即使没有 meta 行）
    conn = sqlite3.connect(str(db_path))
    try:
        cols = [r[1] for r in conn.execute("PRAGMA table_info(thread_meta)").fetchall()]
        assert "display_name" in cols, cols
        row = conn.execute(
            "SELECT display_name FROM thread_meta WHERE thread_id = '旧会话'"
        ).fetchone()
        assert row and row[0] == "周报"
    finally:
        conn.close()
    print("  Lite SQLite thread_meta（旧库加列/设置/只填空/删除）：OK")


async def check_legacy_migration(tmp: Path) -> None:
    from app.services.chat import ChatManager
    from app.services.ui_prefs import UiPrefsStore

    class DummyManager(ChatManager):
        def __init__(self, store, threads, fail=False):
            super().__init__(None, ui_prefs_store=store)
            self._threads = threads
            self._fail = fail
            self.filled = []

        async def _list_threads_raw(self, agent_id):
            return self._threads

        async def _fill_thread_display_name_raw(self, agent_id, thread_id, display_name):
            if self._fail:
                raise RuntimeError("模拟数据库写入失败")
            self.filled.append((agent_id, thread_id, display_name))
            return True

    store = UiPrefsStore(tmp / "prefs")
    threads = [
        {"thread_id": "t1"},
        {"thread_id": "t2"},
        {"thread_id": "t3"},
    ]
    # t3 -> t3：显示名等于自己的实际名，等价于没改名，迁移时不需要写入
    legacy = json.dumps({"显示一": "t1", "显示二": "t2", "t3": "t3"}, ensure_ascii=False)
    store.apply({"thread_alias_a": legacy})

    manager = DummyManager(store, threads)
    await manager.list_threads("a")
    assert manager.filled == [("a", "t1", "显示一"), ("a", "t2", "显示二")]
    prefs = store.all()
    assert "thread_alias_a" not in prefs
    assert prefs.get("thread_alias_migrated_a") == "1"

    # 有标记后再次出现旧键不再重复应用（避免覆盖用户之后的新显示名）
    store.apply({"thread_alias_a": legacy})
    manager.filled.clear()
    await manager.list_threads("a")
    assert manager.filled == []

    # 写入失败：旧键保留、不写标记；下次可重试成功
    store2 = UiPrefsStore(tmp / "prefs2")
    store2.apply({"thread_alias_b": json.dumps({"显示": "t1"}, ensure_ascii=False)})
    logging.disable(logging.CRITICAL)
    try:
        bad = DummyManager(store2, threads, fail=True)
        await bad.list_threads("b")
    finally:
        logging.disable(logging.NOTSET)
    prefs2 = store2.all()
    assert "thread_alias_b" in prefs2, "失败时不能删除旧字典"
    assert "thread_alias_migrated_b" not in prefs2, "失败时不能写迁移标记"
    good = DummyManager(store2, threads)
    await good.list_threads("b")
    assert good.filled == [("b", "t1", "显示")]
    prefs2 = store2.all()
    assert "thread_alias_b" not in prefs2
    assert prefs2.get("thread_alias_migrated_b") == "1"
    print("  ChatManager 旧字典惰性迁移（成功清理/失败重试）：OK")


def check_identity_key_migration(tmp: Path) -> None:
    from app.services import identity_migration

    path = tmp / "ui_prefs.json"
    path.write_text(
        json.dumps(
            {
                "thread_alias_old": "{\"显示\":\"t1\"}",
                "thread_alias_migrated_old": "1",
                "hidden_threads_old": "[\"t1\"]",
                "hidden_agents": "[\"old\"]",
            },
            ensure_ascii=False,
        ),
        encoding="utf-8",
    )
    assert identity_migration._migrate_ui_prefs(path, "old", "new") is True
    data = json.loads(path.read_text(encoding="utf-8"))
    assert data["thread_alias_new"] == "{\"显示\":\"t1\"}"
    assert data["thread_alias_migrated_new"] == "1"
    assert "thread_alias_old" not in data
    assert "thread_alias_migrated_old" not in data
    assert data["hidden_threads_new"] == "[\"t1\"]"
    assert data["hidden_agents"] == "[\"new\"]"
    print("  identity_migration 旧 thread_alias_ 键随 agent 改名迁移：OK")


def main() -> None:
    check_pure_rules()
    with tempfile.TemporaryDirectory(prefix="mathreadnames_") as raw:
        tmp = Path(raw)
        asyncio.run(check_sqlite(tmp))
        asyncio.run(check_legacy_migration(tmp))
        check_identity_key_migration(tmp)
    print("OK：ID145 会话显示名后端化全部离线验证通过")


if __name__ == "__main__":
    main()
