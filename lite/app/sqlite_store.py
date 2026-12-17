"""Lite 版 SQLite 会话历史存储。

为什么是「每个 agent 一个文件 + 单连接串行」：

- 实测（``AsyncSqliteSaver`` + aiosqlite）：**同一个 saver/连接**上多协程并发写
  完全安全（6 个会话并发跑图 0.1s 内完成），内部 ``asyncio.Lock`` 会把写串行化；
- 但**多个连接**同时写同一个 SQLite 文件会直接 ``database is locked``（默认日志
  模式与 WAL 都复现），即使写事务很短；
- 因此本模块让一个 agent 只保留一条连接（Lite 每个 agent 本来也只有一个运行时），
  写入天然串行。不同 agent 用不同文件，互不干扰；一个 agent 的多个会话并发时，
  所有 checkpoint 写入都排在这一条连接上，单次约 0.3~0.5ms，可接受。

读/删也复用这条连接（并在 ``saver.lock`` 内执行原生 SQL），避免与图内 checkpoint
写入跨连接竞争。**不要在持有 ``saver.lock`` 时调用 ``aget_tuple`` / ``alist`` 等
saver 方法**——它们内部会再次加锁（``asyncio.Lock`` 不可重入）。
"""

from __future__ import annotations

import asyncio
import contextlib
import json
import logging
from datetime import datetime
from pathlib import Path
from typing import Any

from langgraph.checkpoint.sqlite.aio import AsyncSqliteSaver

from app.config import storage_backend as storage
from app.services import snapshot as snapshot_service
from app.services import thread_names
from app.services.history_render import (
    _find_messages_channel,
    render_checkpoint_to_markdown_string,
    render_messages_to_markdown_string,
)

logger = logging.getLogger(__name__)

BASE_DIR = Path(__file__).resolve().parents[2]
CONFIG_DIR = BASE_DIR / "configs"

_THREAD_META_DDL = """
CREATE TABLE IF NOT EXISTS thread_meta (
    thread_id TEXT PRIMARY KEY,
    created_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
    display_name TEXT
)
"""

# 每个 agent 一条连接（AsyncSqliteSaver 内含 asyncio.Lock 串行化写）
_SAVERS: dict[str, AsyncSqliteSaver] = {}
_INIT_LOCKS: dict[str, asyncio.Lock] = {}
_EXIT_STACK: contextlib.AsyncExitStack | None = None


# ── 连接管理 ────────────────────────────────────────────────────────


async def _ensure_saver(agent_id: str) -> AsyncSqliteSaver:
    saver = _SAVERS.get(agent_id)
    if saver is not None:
        return saver

    # 首次并发访问（聊天 WS + 线程列表）时只创建一条连接
    init_lock = _INIT_LOCKS.setdefault(agent_id, asyncio.Lock())
    async with init_lock:
        saver = _SAVERS.get(agent_id)
        if saver is not None:
            return saver

        global _EXIT_STACK
        if _EXIT_STACK is None:
            _EXIT_STACK = contextlib.AsyncExitStack()
        db_path = storage.sqlite_db_path(CONFIG_DIR, agent_id)
        db_path.parent.mkdir(parents=True, exist_ok=True)
        saver = await _EXIT_STACK.enter_async_context(
            AsyncSqliteSaver.from_conn_string(str(db_path))
        )
        await saver.setup()
        # WAL 提升「写的同时读」的稳定性（写-写仍必须走同一连接）。
        await _execute(saver, "PRAGMA journal_mode=WAL")
        await _execute(saver, _THREAD_META_DDL)
        await _ensure_thread_meta_columns(saver)
        _SAVERS[agent_id] = saver
        logger.info("Lite SQLite 会话库已就绪：%s", db_path)
        return saver


async def close_all() -> None:
    """关闭所有 SQLite 连接（应用退出时调用）。"""
    global _EXIT_STACK
    stack = _EXIT_STACK
    _EXIT_STACK = None
    _SAVERS.clear()
    _INIT_LOCKS.clear()
    if stack is not None:
        try:
            await stack.aclose()
        except Exception:  # noqa: BLE001
            logger.exception("关闭 Lite SQLite 连接失败")


# ── 原生 SQL（与 saver 共用一把锁）──────────────────────────────────


async def _execute(saver: AsyncSqliteSaver, sql: str, params: tuple = ()) -> None:
    async with saver.lock:
        cur = await saver.conn.execute(sql, params)
        await cur.close()
        await saver.conn.commit()


async def _fetchall(
    saver: AsyncSqliteSaver, sql: str, params: tuple = ()
) -> list[tuple]:
    async with saver.lock:
        cur = await saver.conn.execute(sql, params)
        try:
            return list(await cur.fetchall())
        finally:
            await cur.close()


async def _ensure_thread_meta_columns(saver: AsyncSqliteSaver) -> None:
    """旧 SQLite 库增量升级（ID145）：thread_meta 增加 display_name 列，幂等。"""
    cols = await _fetchall(saver, "PRAGMA table_info(thread_meta)")
    if not any(str(row[1]) == "display_name" for row in cols):
        await _execute(saver, "ALTER TABLE thread_meta ADD COLUMN display_name TEXT")


async def get_saver(agent_id: str) -> AsyncSqliteSaver:
    """取（或惰性创建）该 agent 的 SQLite saver（供 LiteChatManager 编译图用）。"""
    return await _ensure_saver(agent_id)


def _fmt_ts(value: Any) -> str:
    """checkpoint 的 ISO 时间戳 → 本地 ``YYYY-MM-DD HH:MM``（与 PG 版展示口径一致）。"""
    if not value:
        return ""
    try:
        dt = datetime.fromisoformat(str(value).replace("Z", "+00:00"))
        return dt.astimezone().strftime("%Y-%m-%d %H:%M")
    except Exception:  # noqa: BLE001
        return str(value)[:16].replace("T", " ")


def _tuple_ts(tup) -> str:
    try:
        return str(tup.checkpoint.get("ts") or "")
    except Exception:  # noqa: BLE001
        return ""


# ── 会话列表 / 登记 / 删除 ──────────────────────────────────────────


async def register_thread(agent_id: str, thread_id: str) -> None:
    saver = await _ensure_saver(agent_id)
    await _execute(
        saver,
        "INSERT INTO thread_meta (thread_id) VALUES (?) "
        "ON CONFLICT(thread_id) DO NOTHING",
        (thread_id,),
    )


async def _thread_exists(saver: AsyncSqliteSaver, thread_id: str) -> bool:
    rows = await _fetchall(
        saver, "SELECT 1 FROM thread_meta WHERE thread_id = ?", (thread_id,)
    )
    if rows:
        return True
    try:
        rows = await _fetchall(
            saver,
            "SELECT 1 FROM checkpoints WHERE thread_id = ? LIMIT 1",
            (thread_id,),
        )
    except Exception:  # noqa: BLE001 — checkpoints 表可能尚未创建
        return False
    return bool(rows)


async def get_thread_display_name(agent_id: str, thread_id: str) -> str:
    """单条会话的有效显示名（没设置/没有 meta 行都回退成 thread_id）。"""
    saver = await _ensure_saver(agent_id)
    rows = await _fetchall(
        saver,
        "SELECT display_name FROM thread_meta WHERE thread_id = ?",
        (thread_id,),
    )
    if rows and rows[0][0]:
        return str(rows[0][0])
    return thread_id


async def _upsert_thread_display_name(
    agent_id: str, thread_id: str, display_name, *, only_if_empty: bool
) -> bool:
    stored = thread_names.normalize_for_storage(thread_id, display_name)
    saver = await _ensure_saver(agent_id)
    if not await _thread_exists(saver, thread_id):
        return False
    if only_if_empty:
        sql = (
            "INSERT INTO thread_meta (thread_id, display_name) VALUES (?, ?) "
            "ON CONFLICT(thread_id) DO UPDATE SET display_name = "
            "COALESCE(display_name, excluded.display_name)"
        )
    else:
        sql = (
            "INSERT INTO thread_meta (thread_id, display_name) VALUES (?, ?) "
            "ON CONFLICT(thread_id) DO UPDATE SET display_name = excluded.display_name"
        )
    await _execute(saver, sql, (thread_id, stored))
    return True


async def set_thread_display_name(
    agent_id: str, thread_id: str, display_name
) -> bool:
    """设置/清空自定义显示名（等于 thread_id 或空值即清空）。返回会话是否存在。"""
    return await _upsert_thread_display_name(
        agent_id, thread_id, display_name, only_if_empty=False
    )


async def fill_thread_display_name_if_empty(
    agent_id: str, thread_id: str, display_name
) -> bool:
    """仅在该会话尚无自定义显示名时写入（旧本机字典迁移用）。"""
    return await _upsert_thread_display_name(
        agent_id, thread_id, display_name, only_if_empty=True
    )


async def delete_thread(agent_id: str, thread_id: str) -> None:
    saver = await _ensure_saver(agent_id)
    async with saver.lock:
        await saver.conn.execute(
            "DELETE FROM thread_meta WHERE thread_id = ?", (thread_id,)
        )
        # SQLite saver 只有 checkpoints / writes 两张表（没有 PG 的 *_blobs 表）
        for table in ("checkpoints", "writes"):
            try:
                await saver.conn.execute(
                    f"DELETE FROM {table} WHERE thread_id = ?", (thread_id,)
                )
            except Exception:  # noqa: BLE001 — 表可能尚未创建
                logger.debug("删除 %s 中的 thread 失败（表可能不存在）", table)
        await saver.conn.commit()


async def list_threads(agent_id: str) -> list[dict]:
    saver = await _ensure_saver(agent_id)
    meta_rows = await _fetchall(
        saver,
        "SELECT thread_id, substr(created_at, 1, 16), display_name FROM thread_meta",
    )
    meta = {r[0]: (r[1], r[2]) for r in meta_rows}

    checkpoint_rows: list[tuple] = []
    try:
        checkpoint_rows = await _fetchall(
            saver,
            "SELECT thread_id, COUNT(*) FROM checkpoints GROUP BY thread_id",
        )
    except Exception:  # noqa: BLE001 — checkpoints 表由 setup 创建，异常时视为空
        logger.exception("读取 SQLite checkpoints 列表失败")

    merged: dict[str, dict] = {
        tid: {
            "thread_id": tid,
            "checkpoints": 0,
            "last_updated": created,
            "display_name": display_name or tid,
        }
        for tid, (created, display_name) in meta.items()
    }
    for tid, count in checkpoint_rows:
        # 最新 checkpoint 的 ts 需要反序列化，走 saver 接口（不要在 saver.lock 内调用）
        latest = await saver.aget_tuple({"configurable": {"thread_id": tid}})
        last_updated = _fmt_ts(_tuple_ts(latest)) if latest else ""
        merged[tid] = {
            "thread_id": tid,
            "checkpoints": int(count),
            "last_updated": last_updated
            or merged.get(tid, {}).get("last_updated", ""),
            "display_name": merged.get(tid, {}).get("display_name") or tid,
        }

    result = list(merged.values())
    result.sort(key=lambda x: x["last_updated"] or "", reverse=True)
    return result


# ── 子图 / 历史读取 ─────────────────────────────────────────────────


async def list_subgraph_nodes(agent_id: str, thread_id: str) -> list[dict]:
    saver = await _ensure_saver(agent_id)
    rows = await _fetchall(
        saver,
        "SELECT checkpoint_ns, COUNT(*) FROM checkpoints "
        "WHERE thread_id = ? AND checkpoint_ns != '' "
        "GROUP BY checkpoint_ns",
        (thread_id,),
    )

    # node_name = checkpoint_ns 的第一段（与 PG 版 split_part(ns, ':', 1) 一致）
    per_node: dict[str, dict] = {}
    for ns, count in rows:
        node_name = str(ns).split(":", 1)[0]
        item = per_node.setdefault(
            node_name,
            {"node_name": node_name, "checkpoints": 0, "last_updated": ""},
        )
        item["checkpoints"] += int(count)
        latest = await saver.aget_tuple(
            {"configurable": {"thread_id": thread_id, "checkpoint_ns": ns}}
        )
        ts = _fmt_ts(_tuple_ts(latest)) if latest else ""
        if ts > item["last_updated"]:
            item["last_updated"] = ts

    result = list(per_node.values())
    result.sort(key=lambda x: x["last_updated"] or "", reverse=True)
    return result


async def get_subgraph_messages(
    agent_id: str, thread_id: str, node_name: str
) -> list:
    """按子 agent 名聚合其所有调用（namespace）的历史，按时间排序合并。"""
    saver = await _ensure_saver(agent_id)
    rows = await _fetchall(
        saver,
        "SELECT DISTINCT checkpoint_ns FROM checkpoints "
        "WHERE thread_id = ? AND (checkpoint_ns = ? OR checkpoint_ns LIKE ?)",
        (thread_id, node_name, node_name + ":%"),
    )
    namespaces = [r[0] for r in rows]
    if not namespaces:
        return []

    tuples = []
    for ns in namespaces:
        t = await saver.aget_tuple(
            {"configurable": {"thread_id": thread_id, "checkpoint_ns": ns}}
        )
        if t:
            tuples.append(t)
    if not tuples:
        return []

    tuples.sort(key=_tuple_ts)
    merged = []
    for t in tuples:
        channel_values = t.checkpoint.get("channel_values", {})
        _key, msgs = _find_messages_channel(channel_values)
        if _key is None:
            msgs = channel_values.get("messages", [])
        merged.extend(msgs)
    return merged


async def get_main_thread_messages(agent_id: str, thread_id: str) -> list:
    saver = await _ensure_saver(agent_id)
    t = await saver.aget_tuple({"configurable": {"thread_id": thread_id}})
    if not t:
        return []
    return t.checkpoint.get("channel_values", {}).get("messages", [])


async def get_subgraph_messages_exact(
    agent_id: str, thread_id: str, node_name: str
) -> list:
    saver = await _ensure_saver(agent_id)
    t = await saver.aget_tuple(
        {"configurable": {"thread_id": thread_id, "checkpoint_ns": node_name}}
    )
    if not t:
        return []
    channel_values = t.checkpoint.get("channel_values", {})
    key, msgs = _find_messages_channel(channel_values)
    if key:
        return msgs
    return channel_values.get("messages", [])


def _last_ai_usage_tokens(messages: list) -> int:
    """取最后一条 AIMessage 的 usage_metadata.total_tokens（与图内口径一致）。"""
    from langchain_core.messages import AIMessage

    for msg in reversed(messages or []):
        if isinstance(msg, AIMessage):
            meta = msg.usage_metadata or {}
            return int(meta.get("total_tokens", 0) or 0)
    return 0


async def get_history_token_usage(
    agent_id: str, thread_id: str, node_name: str | None = None
) -> int:
    if node_name:
        messages = await get_subgraph_messages_exact(agent_id, thread_id, node_name)
    else:
        messages = await get_main_thread_messages(agent_id, thread_id)
    return _last_ai_usage_tokens(messages)


async def get_thread_history_markdown(
    agent_id: str, thread_id: str, *, retractable: bool = True, **settings
) -> str | None:
    saver = await _ensure_saver(agent_id)
    t = await saver.aget_tuple({"configurable": {"thread_id": thread_id}})
    if not t:
        return None
    return render_checkpoint_to_markdown_string(t, retractable=retractable, **settings)


# ── 消息撤回（与 PG 版同语义，见 app/services/retract.py 的模块说明）──────


async def _scan_retract_plan(
    agent_id: str, thread_id: str, expect_last_human_indice: int | None
) -> dict:
    """只读地算出撤回方案（与 PG 版的 ``_plan_retract`` 同语义）。

    SQLite 只能按 SQL 列出 checkpoint id，所以「找边界」这一段是本后端自己的；
    「要不要落成空状态」直接复用 PG 版的 `_decide_clear_to_empty` / `_is_prefix_of`，
    保证两个后端判定永远一致。
    """
    from app.services.retract import (
        RetractError,
        _decide_clear_to_empty,
        _messages_of,
        _real_user_text,
        _same_message,
    )

    saver = await _ensure_saver(agent_id)
    latest = await saver.aget_tuple({"configurable": {"thread_id": thread_id}})
    if not latest:
        raise RetractError("这个会话还没有任何消息，没有可撤回的内容。")

    messages = _messages_of(latest)
    target = None
    target_indice = -1
    for index in range(len(messages) - 1, -1, -1):
        if type(messages[index]).__name__ == "HumanMessage":
            target = messages[index]
            target_indice = index
            break
    if target is None:
        raise RetractError("这个会话里没有用户消息，没有可撤回的内容。")
    if (
        expect_last_human_indice is not None
        and int(expect_last_human_indice) != target_indice
    ):
        raise RetractError(
            "历史已经发生变化（可能刚有新消息写进来），为避免撤错内容，"
            "本次撤回已取消。请刷新会话后重新点击撤回。"
        )

    rows = await _fetchall(
        saver,
        "SELECT checkpoint_id FROM checkpoints "
        "WHERE thread_id = ? AND checkpoint_ns = '' "
        "ORDER BY checkpoint_id DESC",
        (thread_id,),
    )
    boundary: str | None = None
    boundary_tuple = None
    for checkpoint_id in [r[0] for r in rows]:
        cp_tuple = await saver.aget_tuple(
            {"configurable": {"thread_id": thread_id, "checkpoint_id": checkpoint_id}}
        )
        if cp_tuple is None:
            continue
        msgs = _messages_of(cp_tuple)
        if not any(_same_message(m, target) for m in msgs):
            boundary = checkpoint_id
            boundary_tuple = cp_tuple
            break

    return {
        "saver": saver,
        "target": target,
        "target_indice": target_indice,
        "target_text": _real_user_text(target),
        "latest_messages": len(messages),
        "boundary": boundary,
        "boundary_tuple": boundary_tuple,
        "boundary_messages": len(_messages_of(boundary_tuple)),
        "clear_to_empty": _decide_clear_to_empty(boundary_tuple, messages),
        # boundary 为 None = 每个 checkpoint 都含这条消息 ⇒ 撤回会删掉全部 checkpoint
        "deleted_all": boundary is None,
    }


async def preview_retract(
    agent_id: str, thread_id: str, *, expect_last_human_indice: int | None = None
) -> dict:
    """只读预览（Lite SQLite 版）：这次撤回会不会清空当前所有消息。"""
    plan = await _scan_retract_plan(agent_id, thread_id, expect_last_human_indice)
    return {
        "retracted_text": plan["target_text"][:200],
        "last_human_indice": plan["target_indice"],
        "latest_messages": plan["latest_messages"],
        "cleared_to_empty": plan["clear_to_empty"],
        "deleted_all": plan["deleted_all"],
        "remaining_messages": (
            0
            if (plan["clear_to_empty"] or plan["deleted_all"])
            else plan["boundary_messages"]
        ),
    }


async def retract_last_user_message(
    agent_id: str, thread_id: str, *, expect_last_human_indice: int | None = None
) -> dict:
    """撤回到最后一条用户消息之前：删掉边界之后的所有 checkpoint。

    SQLite saver 的 channel_values 就存在 ``checkpoints.checkpoint`` 这一列里（没有
    PG 的 ``checkpoint_blobs`` 表），所以只要删 ``checkpoints`` 与 ``writes`` 两张表
    里边界之后的行即可；边界算法与消息判定完全复用 PG 版的实现，保证两个后端同语义。
    """
    from app.services.retract import (
        RetractError,
        _append_empty_checkpoint,
        _messages_of,
        _same_message,
    )

    plan = await _scan_retract_plan(agent_id, thread_id, expect_last_human_indice)
    saver = plan["saver"]
    target = plan["target"]
    boundary = plan["boundary"]
    boundary_tuple = plan["boundary_tuple"]
    clear_to_empty = plan["clear_to_empty"]

    # 待删行数按「整条线程（所有 namespace）」统计：子图 checkpoint 与主图同表同
    # thread_id、同一时间序，边界之后的也要一起删。
    if boundary is None:
        rows_all = await _fetchall(
            saver, "SELECT checkpoint_id FROM checkpoints WHERE thread_id = ?", (thread_id,)
        )
    else:
        rows_all = await _fetchall(
            saver,
            "SELECT checkpoint_id FROM checkpoints "
            "WHERE thread_id = ? AND checkpoint_id > ?",
            (thread_id, boundary),
        )
    doomed = [r[0] for r in rows_all]

    async with saver.lock:
        try:
            if boundary is None:
                cur = await saver.conn.execute(
                    "DELETE FROM writes WHERE thread_id = ?", (thread_id,)
                )
            else:
                cur = await saver.conn.execute(
                    "DELETE FROM writes WHERE thread_id = ? AND checkpoint_id > ?",
                    (thread_id, boundary),
                )
            deleted_writes = cur.rowcount
            await cur.close()
            if boundary is None:
                cur = await saver.conn.execute(
                    "DELETE FROM checkpoints WHERE thread_id = ?", (thread_id,)
                )
            else:
                cur = await saver.conn.execute(
                    "DELETE FROM checkpoints WHERE thread_id = ? AND checkpoint_id > ?",
                    (thread_id, boundary),
                )
            deleted_checkpoints = cur.rowcount
            await cur.close()
            if deleted_checkpoints != len(doomed):
                await saver.conn.rollback()
                raise RetractError("撤回过程中检测到并发写入，已回滚，未删除任何数据。")
            await saver.conn.commit()
        except RetractError:
            raise
        except Exception:
            await saver.conn.rollback()
            raise

    after = await saver.aget_tuple({"configurable": {"thread_id": thread_id}})
    after_messages = _messages_of(after)
    cleared_checkpoint = None
    if clear_to_empty:
        # 复用 PG 版的公共实现：只用 checkpointer 的公开接口，SQLite 一样适用。
        cleared_checkpoint = await _append_empty_checkpoint(saver, thread_id, boundary_tuple)
        after = await saver.aget_tuple({"configurable": {"thread_id": thread_id}})
        after_messages = _messages_of(after)
    expected_messages = 0 if clear_to_empty else plan["boundary_messages"]
    verified = (not any(_same_message(m, target) for m in after_messages)) and (
        len(after_messages) == expected_messages
    )
    if not verified:
        logger.error(
            "撤回后校验未通过 (agent_id=%s, thread_id=%s): expected=%s got=%s",
            agent_id,
            thread_id,
            expected_messages,
            len(after_messages),
        )
    return {
        "deleted_checkpoints": int(deleted_checkpoints),
        "deleted_writes": int(deleted_writes),
        "deleted_blobs": 0,
        "deleted_all": boundary is None,
        "retracted_text": plan["target_text"][:200],
        "remaining_messages": len(after_messages),
        "cleared_to_empty": bool(clear_to_empty),
        "cleared_checkpoint_id": cleared_checkpoint,
        "verified": bool(verified),
    }


async def get_subgraph_history_by_node(
    agent_id: str, thread_id: str, node_name: str, **settings
) -> str | None:
    merged = await get_subgraph_messages(agent_id, thread_id, node_name)
    if not merged:
        return None
    return render_messages_to_markdown_string(
        merged, title=f"子图 [{node_name}] 历史", **settings
    )


# ── 会话导出 / 导入（与 PostgreSQL 版共用 app/services/thread_transfer 的格式）──


async def list_thread_namespaces(agent_id: str, thread_id: str) -> list[str]:
    """该会话出现过的 checkpoint namespace（`''` = 主图，其余为子 agent 名）。"""
    saver = await _ensure_saver(agent_id)
    rows = await _fetchall(
        saver,
        "SELECT DISTINCT checkpoint_ns FROM checkpoints WHERE thread_id = ?",
        (thread_id,),
    )
    return [str(r[0]) for r in rows]


async def export_thread_checkpoints(agent_id: str, thread_id: str) -> dict:
    """导出会话：每个 namespace 的**全部 checkpoint**（与普通版格式完全一致）。"""
    from app.services import thread_transfer

    namespaces = await list_thread_namespaces(agent_id, thread_id)
    if not namespaces:
        return {"thread_id": thread_id, "namespaces": {}}
    saver = await _ensure_saver(agent_id)
    return await thread_transfer.read_thread(saver, thread_id, namespaces)


async def import_thread_checkpoints(
    agent_id: str, thread_id: str, payload: dict
) -> list[str]:
    """把导出的会话数据写进 ``thread_id``（调用方保证该名字在新库中不冲突）。"""
    from app.services import thread_transfer

    saver = await _ensure_saver(agent_id)
    return await thread_transfer.write_thread(saver, thread_id, payload)



# ── 快照（Lite 保留快照功能；数据源换成 SQLite）─────────────────────


async def _collect_snapshot_data(agent_id: str, thread_id: str) -> dict | None:
    """采集快照数据：只取消息与渲染头信息（与普通版 v3 格式一致）。

    渲染推迟到「浏览快照」时用当前设置进行，因此这里不再生成 Markdown、
    也不固化 render_settings。
    """
    main_messages: list = []
    main_meta: dict = {}
    saver = await _ensure_saver(agent_id)
    main_tuple = await saver.aget_tuple({"configurable": {"thread_id": thread_id}})
    if main_tuple:
        main_messages = snapshot_service._main_messages_of(main_tuple.checkpoint)
        main_meta = snapshot_service._main_checkpoint_meta(main_tuple)

    subgraphs = []
    total = len(main_messages)
    nodes = await list_subgraph_nodes(agent_id, thread_id)
    for node in nodes:
        name = node["node_name"]
        merged = await get_subgraph_messages(agent_id, thread_id, name)
        if not merged:
            continue
        subgraphs.append(
            {
                "name": name,
                "messages": snapshot_service._message_dicts(merged),
            }
        )
        total += len(merged)

    if not main_messages and not subgraphs:
        return None

    return {
        "subgraphs": subgraphs,
        "total_messages": total,
        "main_messages": snapshot_service._message_dicts(main_messages),
        "main_meta": main_meta,
    }


async def capture_snapshot(
    conn_string: str, thread_id: str, agent_id: str, raise_on_error: bool = False
) -> dict | None:
    """采集并落盘一次快照（签名与 ``app.services.snapshot.capture_snapshot`` 兼容）。

    ``conn_string`` 在 SQLite 模式下没有意义（由 agent_id 定位文件），仅用于保持
    与普通版调用方（graph_builder / session_hub）的签名一致。
    """
    try:
        data = await _collect_snapshot_data(agent_id, thread_id)
    except Exception:  # noqa: BLE001 — 快照失败绝不影响总结主流程
        logger.exception("采集 SQLite 快照数据失败 (thread_id=%s)", thread_id)
        if raise_on_error:
            raise
        return None
    if data is None:
        return None

    now = datetime.now()
    created_at = now.strftime("%Y-%m-%d %H:%M:%S")
    stamp = now.strftime("%Y%m%d_%H%M%S_%f")
    total = data["total_messages"]
    filename = f"{snapshot_service._safe_filename(thread_id)}_{stamp}_{total}.json"

    record = {
        "agent_id": agent_id,
        "thread_id": thread_id,
        "created_at": created_at,
        "total_messages": total,
        # 与普通版 v3 一致：只存原始消息 + 主图渲染头信息。
        # 浏览时用当前设置实时渲染 Markdown，不再缓存 main / subgraphs[].markdown，
        # 也不固化 render_settings。
        "format_version": snapshot_service.SNAPSHOT_FORMAT_VERSION,
        "main_messages": data["main_messages"],
        "main_meta": data["main_meta"],
        "subgraphs": data["subgraphs"],
    }

    try:
        out_dir = snapshot_service._agent_snapshots_dir(agent_id)
        out_dir.mkdir(parents=True, exist_ok=True)
        out_path = out_dir / filename
        out_path.write_text(
            json.dumps(record, ensure_ascii=False, indent=2, default=str),
            encoding="utf-8",
        )
    except Exception:  # noqa: BLE001
        logger.exception("写 SQLite 快照文件失败 (agent_id=%s)", agent_id)
        if raise_on_error:
            raise
        return None

    return {
        "id": filename,
        "thread_id": thread_id,
        "created_at": created_at,
        "total_messages": total,
    }
