"""线程（thread）数据访问层：列表 / 删除 / 历史渲染 / 子图命名空间。"""

from __future__ import annotations

import asyncio
from contextlib import asynccontextmanager

from psycopg import AsyncConnection, errors
from langgraph.checkpoint.postgres.aio import AsyncPostgresSaver

from app.services.history_render import (
    _find_messages_channel,
    render_checkpoint_to_markdown_string,
    render_messages_to_markdown_string,
)
from app.services import thread_names


@asynccontextmanager
async def _connect(conn_string: str, *, attempts: int = 3, connect_timeout: int = 5):
    """带超时与少量重试地建立连接。

    - ``connect_timeout``：避免 host 可达但不响应时长时间挂起。
    - ``attempts``：数据库服务可能正在启动，短暂重试几次可骑过这段窗口。
    """
    last_exc: Exception | None = None
    conn: AsyncConnection | None = None
    for i in range(max(1, attempts)):
        try:
            conn = await AsyncConnection.connect(conn_string, connect_timeout=connect_timeout)
            break
        except errors.OperationalError as exc:
            last_exc = exc
            if i + 1 < attempts:
                await asyncio.sleep(0.4)
    if conn is None:
        raise last_exc if last_exc is not None else errors.OperationalError("连接数据库失败")
    try:
        yield conn
    finally:
        try:
            await conn.close()
        except Exception:
            pass


async def test_connection(conn_string: str, timeout: int = 5) -> tuple[bool, str]:
    """测试数据库连接（保存 multi-agent 时验证自动建库后的连接是否可用）。"""
    try:
        async with await asyncio.wait_for(
            AsyncConnection.connect(conn_string, connect_timeout=timeout), timeout=timeout + 2
        ):
            return True, ""
    except Exception as e:
        return False, str(e)


async def _ensure_thread_meta_table(conn: AsyncConnection) -> None:
    """会话元数据表：登记「已创建但尚未发送任何消息」的会话。

    checkpoints 表只在第一次对话时才写入，因此仅靠 checkpoints 无法列出
    「建好名字但还没发消息」的会话。这里用一张独立表把这类会话持久化。
    """
    await conn.execute(
        """
        CREATE TABLE IF NOT EXISTS thread_meta (
            thread_id TEXT PRIMARY KEY,
            created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
            display_name TEXT
        )
        """
    )
    # 旧库增量升级（ID145）：thread_meta 增加了会话显示名，幂等。
    await conn.execute(
        "ALTER TABLE thread_meta ADD COLUMN IF NOT EXISTS display_name TEXT"
    )


async def register_thread(conn_string: str, thread_id: str) -> None:
    """登记一个会话，使其在发送消息前也出现在会话列表中（幂等）。"""
    async with _connect(conn_string) as conn:
        await conn.set_autocommit(True)
        await _ensure_thread_meta_table(conn)
        await conn.execute(
            "INSERT INTO thread_meta (thread_id) VALUES (%s) ON CONFLICT (thread_id) DO NOTHING",
            (thread_id,),
        )


async def _thread_exists(conn: AsyncConnection, thread_id: str) -> bool:
    cur = await conn.execute(
        "SELECT 1 FROM thread_meta WHERE thread_id = %s", (thread_id,)
    )
    if await cur.fetchone():
        return True
    try:
        cur = await conn.execute(
            "SELECT 1 FROM checkpoints WHERE thread_id = %s LIMIT 1", (thread_id,)
        )
    except errors.UndefinedTable:
        return False
    return await cur.fetchone() is not None


async def get_thread_display_name(conn_string: str, thread_id: str) -> str:
    """单条会话的有效显示名（没设置/没有 meta 行都回退成 thread_id）。"""
    async with _connect(conn_string) as conn:
        await conn.set_autocommit(True)
        await _ensure_thread_meta_table(conn)
        cur = await conn.execute(
            "SELECT display_name FROM thread_meta WHERE thread_id = %s", (thread_id,)
        )
        row = await cur.fetchone()
    return str(row[0]) if row and row[0] else thread_id


async def _upsert_thread_display_name(
    conn_string: str, thread_id: str, display_name, *, only_if_empty: bool
) -> bool:
    stored = thread_names.normalize_for_storage(thread_id, display_name)
    async with _connect(conn_string) as conn:
        await conn.set_autocommit(True)
        await _ensure_thread_meta_table(conn)
        if not await _thread_exists(conn, thread_id):
            return False
        if only_if_empty:
            # 迁移用：绝不覆盖用户本轮已经设置的新显示名（只填空）。
            await conn.execute(
                "INSERT INTO thread_meta (thread_id, display_name) VALUES (%s, %s) "
                "ON CONFLICT (thread_id) DO UPDATE SET display_name = "
                "COALESCE(thread_meta.display_name, EXCLUDED.display_name)",
                (thread_id, stored),
            )
        else:
            await conn.execute(
                "INSERT INTO thread_meta (thread_id, display_name) VALUES (%s, %s) "
                "ON CONFLICT (thread_id) DO UPDATE SET display_name = EXCLUDED.display_name",
                (thread_id, stored),
            )
    return True


async def set_thread_display_name(
    conn_string: str, thread_id: str, display_name
) -> bool:
    """设置/清空自定义显示名（等于 thread_id 或空值即清空）。返回会话是否存在。"""
    return await _upsert_thread_display_name(
        conn_string, thread_id, display_name, only_if_empty=False
    )


async def fill_thread_display_name_if_empty(
    conn_string: str, thread_id: str, display_name
) -> bool:
    """仅在该会话尚无自定义显示名时写入（旧本机字典迁移用）。"""
    return await _upsert_thread_display_name(
        conn_string, thread_id, display_name, only_if_empty=True
    )


async def list_threads(conn_string: str) -> list[dict]:
    async with _connect(conn_string) as conn:
        await conn.set_autocommit(True)
        await _ensure_thread_meta_table(conn)
        meta_rows = await conn.execute(
            """
            SELECT thread_id, to_char(created_at, 'YYYY-MM-DD HH24:MI') AS created,
                   display_name
            FROM thread_meta
            """
        )
        meta = {r[0]: (r[1], r[2]) for r in await meta_rows.fetchall()}

        try:
            rows = await conn.execute(
                """
                SELECT thread_id,
                       COUNT(*) AS checkpoints,
                       to_char(MAX((checkpoint->>'ts')::timestamptz), 'YYYY-MM-DD HH24:MI') AS last_updated
                FROM checkpoints
                GROUP BY thread_id
                """
            )
            checkpoint_rows = await rows.fetchall()
        except errors.UndefinedTable:
            # checkpoints 表尚未创建（该 agent 还没进行过任何对话）
            checkpoint_rows = []

    # 先放「仅登记、未发消息」的会话，再用真实 checkpoint 数据覆盖
    merged: dict[str, dict] = {
        tid: {
            "thread_id": tid,
            "checkpoints": 0,
            "last_updated": created,
            "display_name": display_name or tid,
        }
        for tid, (created, display_name) in meta.items()
    }
    for r in checkpoint_rows:
        old = merged.get(r[0]) or {}
        merged[r[0]] = {
            "thread_id": r[0],
            "checkpoints": r[1],
            "last_updated": r[2],
            "display_name": old.get("display_name") or r[0],
        }

    result = list(merged.values())
    result.sort(key=lambda x: x["last_updated"] or "", reverse=True)
    return result


async def delete_thread(conn_string: str, thread_id: str) -> None:
    async with _connect(conn_string) as conn:
        await conn.set_autocommit(True)
        await _ensure_thread_meta_table(conn)
        await conn.execute("DELETE FROM thread_meta WHERE thread_id = %s", (thread_id,))
        try:
            await conn.execute("DELETE FROM checkpoints WHERE thread_id = %s", (thread_id,))
            await conn.execute("DELETE FROM checkpoint_blobs WHERE thread_id = %s", (thread_id,))
            await conn.execute("DELETE FROM checkpoint_writes WHERE thread_id = %s", (thread_id,))
        except errors.UndefinedTable:
            # checkpoints 表尚未创建 → 该会话本就只有元数据，已删除
            pass


async def get_thread_history_markdown(
    conn_string: str,
    thread_id: str,
    *,
    reasoning_expanded: bool = True,
    tool_call_expanded: bool = False,
    tool_result_expanded: bool = False,
    tool_result_full: bool = True,
    tool_result_max_lines: int = 0,
    tool_result_max_chars: int = 0,
    export_html: bool = False,
    labels: dict | None = None,
    retractable: bool = True,
) -> str | None:
    async with AsyncPostgresSaver.from_conn_string(conn_string) as cp:
        await cp.setup()
        cp_tuple = await cp.aget_tuple({"configurable": {"thread_id": thread_id}})
    if not cp_tuple:
        return None
    return render_checkpoint_to_markdown_string(
        cp_tuple,
        reasoning_expanded=reasoning_expanded,
        tool_call_expanded=tool_call_expanded,
        tool_result_expanded=tool_result_expanded,
        tool_result_full=tool_result_full,
        tool_result_max_lines=tool_result_max_lines,
        tool_result_max_chars=tool_result_max_chars,
        export_html=export_html,
        labels=labels,
        # 撤回图标只画在对话页的主会话历史里（子图历史 / 快照默认不画）。
        retractable=retractable,
    )


async def list_subgraph_nodes(conn_string: str, thread_id: str) -> list[dict]:
    """按子 agent 名（node_name）去重聚合，返回唯一子图节点。"""
    async with _connect(conn_string) as conn:
        await conn.set_autocommit(True)
        try:
            rows = await conn.execute(
                """
                SELECT split_part(checkpoint_ns, ':', 1) AS node_name,
                       COUNT(*),
                       to_char(MAX((checkpoint->>'ts')::timestamptz), 'YYYY-MM-DD HH24:MI') AS last_updated
                FROM checkpoints
                WHERE thread_id = %s AND checkpoint_ns != ''
                GROUP BY node_name
                ORDER BY MAX(checkpoint_id) DESC
                """,
                (thread_id,),
            )
            return [
                {"node_name": r[0], "checkpoints": r[1], "last_updated": r[2]}
                for r in await rows.fetchall()
            ]
        except errors.UndefinedTable:
            # checkpoints 表尚未创建（该 agent 还没进行过任何对话）→ 无子图
            return []


async def get_subgraph_messages(conn_string: str, thread_id: str, node_name: str) -> list:
    """按子 agent 名聚合其所有调用（namespace）的历史，按时间排序合并为消息列表。

    供历史渲染与快照计数/渲染复用，保证两者取到的数据完全一致。
    """
    async with _connect(conn_string) as conn:
        await conn.set_autocommit(True)
        rows = await conn.execute(
            "SELECT DISTINCT checkpoint_ns FROM checkpoints "
            "WHERE thread_id = %s AND (checkpoint_ns = %s OR checkpoint_ns LIKE %s)",
            (thread_id, node_name, node_name + ":%"),
        )
        namespaces = [r[0] for r in await rows.fetchall()]

    if not namespaces:
        return []

    tuples = []
    async with AsyncPostgresSaver.from_conn_string(conn_string) as cp:
        await cp.setup()
        for ns in namespaces:
            t = await cp.aget_tuple({"configurable": {"thread_id": thread_id, "checkpoint_ns": ns}})
            if t:
                tuples.append(t)

    if not tuples:
        return []

    tuples.sort(key=lambda t: t.checkpoint.get("ts", ""))

    merged = []
    for t in tuples:
        channel_values = t.checkpoint.get("channel_values", {})
        msg_key, msgs = _find_messages_channel(channel_values)
        if not msg_key:
            msgs = channel_values.get("messages", [])
        merged.extend(msgs)

    return merged


async def get_main_thread_messages(conn_string: str, thread_id: str) -> list:
    """主图最新 checkpoint 的 messages（与 edit 节点 state["messages"] 完全一致）。"""
    async with AsyncPostgresSaver.from_conn_string(conn_string) as cp:
        await cp.setup()
        cp_tuple = await cp.aget_tuple({"configurable": {"thread_id": thread_id}})
    if not cp_tuple:
        return []
    channel_values = cp_tuple.checkpoint.get("channel_values", {})
    return channel_values.get("messages", [])


async def get_subgraph_messages_exact(conn_string: str, thread_id: str, node_name: str) -> list:
    """子图【精确 namespace = node_name】最新 checkpoint 的消息。

    与 edit 节点的 state[state_messages_key] 一致；不做跨 namespace 合并，
    保证前端拿到的消息下标就是 msg_indice。
    """
    async with AsyncPostgresSaver.from_conn_string(conn_string) as cp:
        await cp.setup()
        t = await cp.aget_tuple(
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
    conn_string: str, thread_id: str, node_name: str | None = None
) -> int:
    """当前历史消息的 token 总数；node_name 为空时取主图，否则取该子 agent 的精确 namespace。"""
    if node_name:
        messages = await get_subgraph_messages_exact(conn_string, thread_id, node_name)
    else:
        messages = await get_main_thread_messages(conn_string, thread_id)
    return _last_ai_usage_tokens(messages)


async def get_subgraph_history_by_node(
    conn_string: str,
    thread_id: str,
    node_name: str,
    *,
    reasoning_expanded: bool = True,
    tool_call_expanded: bool = False,
    tool_result_expanded: bool = False,
    tool_result_full: bool = True,
    tool_result_max_lines: int = 0,
    tool_result_max_chars: int = 0,
    export_html: bool = False,
    labels: dict | None = None,
) -> str | None:
    """按子 agent 名聚合其所有调用（namespace）的历史，按时间排序合并。"""
    merged = await get_subgraph_messages(conn_string, thread_id, node_name)
    if not merged:
        return None

    return render_messages_to_markdown_string(
        merged,
        title=f"子图 [{node_name}] 历史",
        reasoning_expanded=reasoning_expanded,
        tool_call_expanded=tool_call_expanded,
        tool_result_expanded=tool_result_expanded,
        tool_result_full=tool_result_full,
        tool_result_max_lines=tool_result_max_lines,
        tool_result_max_chars=tool_result_max_chars,
        export_html=export_html,
        labels=labels,
    )


# ── 会话导出 / 导入（PostgreSQL 版；Lite SQLite 版在 lite/app/sqlite_store.py）──


async def list_thread_namespaces(conn_string: str, thread_id: str) -> list[str]:
    """该会话里出现过的所有 checkpoint namespace（`''` = 主图，其余为子 agent 名）。"""
    async with _connect(conn_string) as conn:
        await conn.set_autocommit(True)
        try:
            rows = await conn.execute(
                "SELECT DISTINCT checkpoint_ns FROM checkpoints WHERE thread_id = %s",
                (thread_id,),
            )
            return [r[0] for r in await rows.fetchall()]
        except errors.UndefinedTable:
            # checkpoints 表尚未创建（该 agent 还没进行过任何对话）→ 没有可导出的内容
            return []


async def export_thread_checkpoints(conn_string: str, thread_id: str) -> dict:
    """把会话**每个 namespace 的全部 checkpoint**（完整历史）序列化成可移植的 dict。

    不是只导最新一份：导入后的会话要能像原始库一样「撤回最后一条用户消息」，
    必须带上整条 checkpoint 链（见 app/services/thread_transfer.py 的模块说明）。
    """
    from app.services import thread_transfer

    namespaces = await list_thread_namespaces(conn_string, thread_id)
    if not namespaces:
        return {"thread_id": thread_id, "namespaces": {}}
    async with AsyncPostgresSaver.from_conn_string(conn_string) as cp:
        await cp.setup()
        return await thread_transfer.read_thread(cp, thread_id, namespaces)


async def import_thread_checkpoints(
    conn_string: str, thread_id: str, payload: dict
) -> list[str]:
    """把导出的会话数据（完整 checkpoint 历史）写进 ``thread_id``。

    调用方保证该名字是新会话；父子链与 pending writes 都会按 payload 还原。
    """
    from app.services import thread_transfer

    async with AsyncPostgresSaver.from_conn_string(conn_string) as cp:
        await cp.setup()
        return await thread_transfer.write_thread(cp, thread_id, payload)
