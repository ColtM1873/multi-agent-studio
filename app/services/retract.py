"""消息撤回：把会话的 checkpoint 序列回退到「最后一条用户消息之前」。

为什么必须**真删**checkpoint
--------------------------------
LangGraph 的 checkpoint 是冗余存储：每跑完一个 super-step 就落一份完整状态快照。
如果「撤回」只是把读取指针挪回前面那个 checkpoint（保留后面的行），那么后续对话会
在旧分支上继续追加，再做一次连续撤回时「第一个不包含这条 HumanMessage 的
checkpoint」就会被残留分支干扰（旧分支里也存在不含该消息的快照），边界算错。
所以这里按用户需求的做法：**把边界之后的所有 checkpoint 存储从数据库删掉**。

边界怎么定（与需求逐字对应）
----------------------------
按 `checkpoints` 的 `checkpoint_id`（UUIDv6，字符串序 = 时间序）**从新到旧**扫描主图
（`checkpoint_ns = ''`）的 checkpoint，找到第一个**不包含**目标 HumanMessage 的，
它就是边界；边界之后的所有行——**包括子图 namespace、checkpoint_writes，以及不再
被任何剩余 checkpoint 引用的 checkpoint_blobs**——全部删除。

为什么子图也会跟着回退
----------------------
子图的 checkpoint 与主图共用同一个 `thread_id`、共用同一张表（namespace 是子 agent
名，例如 `sub_helper`），且 `checkpoint_id` 是同一个时间序。子图在「被撤回的那一轮」
里写下的所有 checkpoint 都排在边界之后，因此会被一起删掉；子图随后读取到的最新
checkpoint 自动变成「这一轮开始之前」的那一份——即子 agent 的上下文也回退到用户
那条消息之前，不需要额外做任何事。

若整条线程里没有任何 checkpoint 缺少这条消息（它就是会话里的第一条用户消息），
说明“边界在第一个 checkpoint 之前”，于是删除该线程的**全部** checkpoint：这样用户
可以从最后一条一路撤到完全没有消息（会话本身与 `thread_meta` 保留，列表里仍然可见）。

安全约定
--------
- 用**精确的 `thread_id` + `checkpoint_id`** 做条件，绝不用 `LIKE`（见 ID46 事故）；
- 整个删除在一个事务里完成，并对 `rowcount` 做断言；
- 删除后用 checkpointer 重新读一次最新 checkpoint 做**只读校验**（消息条数 + 目标
  消息是否真的消失），失败只报错、不影响已完成的删除结果；
- 调用方负责保证“同一会话没有正在运行的 run”（本模块不判断运行状态）。
"""

from __future__ import annotations

import logging

from langchain_core.messages import HumanMessage
from langgraph.checkpoint.postgres.aio import AsyncPostgresSaver
from psycopg import errors

from app.services.history_render import _split_user_content
from app.services.threads import _connect

logger = logging.getLogger(__name__)

# 最多往回扫多少个 checkpoint 去定位边界。正常情况下 1~3 个就够（目标消息是最后一条
# 用户消息），这里给一个宽松上限，扫不到就报错而不是无限扫。
_MAX_SCAN = 500

# 一个 blob 只要还被该 namespace 里任何一个剩余 checkpoint 的 channel_versions 引用，
# 就不能删。用 CTE 先把「还被引用的 (ns, channel, version)」一次性收集出来再比对，
# 避免对每个 blob 都做一遍相关子查询。
_UNREFERENCED_BLOBS_SQL = """
WITH used AS (
    SELECT DISTINCT
           c.checkpoint_ns AS ns,
           cv.key   AS channel,
           cv.value AS version
    FROM checkpoints c,
         LATERAL jsonb_each_text(c.checkpoint -> 'channel_versions') AS cv(key, value)
    WHERE c.thread_id = %s
)
DELETE FROM checkpoint_blobs bl
WHERE bl.thread_id = %s
  AND NOT EXISTS (
      SELECT 1 FROM used u
      WHERE u.ns = bl.checkpoint_ns
        AND u.channel = bl.channel
        AND u.version = bl.version
  )
"""


class RetractError(Exception):
    """撤回失败；异常信息可以直接展示给用户。"""


def _messages_of(cp_tuple) -> list:
    """取一个 checkpoint 里的消息列表（与 history_render 的探测口径一致）。"""
    if cp_tuple is None:
        return []
    values = (getattr(cp_tuple, "checkpoint", None) or {}).get("channel_values") or {}
    messages = values.get("messages")
    if isinstance(messages, list):
        return messages
    for value in values.values():
        if isinstance(value, list) and value and hasattr(value[0], "content"):
            return value
    return []


def _same_message(a, b) -> bool:
    """两条消息是不是同一个（优先 id，退化为类型 + 原文）。"""
    id_a = getattr(a, "id", None)
    id_b = getattr(b, "id", None)
    if id_a and id_b:
        return str(id_a) == str(id_b)
    if type(a).__name__ != type(b).__name__:
        return False
    return str(getattr(a, "content", "")) == str(getattr(b, "content", ""))


def _real_user_text(msg) -> str:
    """用户消息的真实原文（剥掉记忆吸附包装，供前端提示用）。"""
    try:
        return _split_user_content(str(getattr(msg, "content", "")))[0].strip()
    except Exception:  # noqa: BLE001 - 只用于提示文案
        return ""


async def _main_checkpoint_ids(conn_string: str, thread_id: str) -> list[str]:
    """主图（`checkpoint_ns = ''`）的 checkpoint id，按时间倒序。"""
    async with _connect(conn_string) as conn:
        await conn.set_autocommit(True)
        try:
            rows = await conn.execute(
                "SELECT checkpoint_id FROM checkpoints "
                "WHERE thread_id = %s AND checkpoint_ns = '' "
                "ORDER BY checkpoint_id DESC",
                (thread_id,),
            )
            return [r[0] for r in await rows.fetchall()]
        except errors.UndefinedTable:
            # checkpoints 表还没创建 = 这个会话一条消息都没发过
            return []


async def _locate_boundary(
    checkpointer, conn_string: str, thread_id: str, target
) -> tuple[str | None, int]:
    """从新到旧找第一个不含 target 的 checkpoint；返回 (边界 id, 该 checkpoint 的消息数)。

    边界为 None 表示“整条线程都含这条消息”（它就是会话里的第一条用户消息）→ 全删。
    """
    ids = await _main_checkpoint_ids(conn_string, thread_id)
    for index, checkpoint_id in enumerate(ids):
        if index >= _MAX_SCAN:
            raise RetractError(
                "这个会话的 checkpoint 数量太多，无法在安全扫描范围内定位撤回边界；"
                "已取消，未删除任何数据。"
            )
        cp_tuple = await checkpointer.aget_tuple(
            {"configurable": {"thread_id": thread_id, "checkpoint_id": checkpoint_id}}
        )
        if cp_tuple is None:
            continue
        messages = _messages_of(cp_tuple)
        if not any(_same_message(m, target) for m in messages):
            return checkpoint_id, len(messages)
    return None, 0


async def _delete_after_boundary(
    conn_string: str, thread_id: str, boundary_id: str | None
) -> dict:
    """在单个事务里删掉边界之后的 checkpoint 存储，并断言删除行数。"""
    async with _connect(conn_string) as conn:
        await conn.set_autocommit(True)
        async with conn.transaction():
            if boundary_id is None:
                cursor = await conn.execute(
                    "DELETE FROM checkpoint_writes WHERE thread_id = %s", (thread_id,)
                )
                deleted_writes = cursor.rowcount
                cursor = await conn.execute(
                    "DELETE FROM checkpoints WHERE thread_id = %s", (thread_id,)
                )
                deleted_checkpoints = cursor.rowcount
            else:
                cursor = await conn.execute(
                    "SELECT checkpoint_id FROM checkpoints "
                    "WHERE thread_id = %s AND checkpoint_id > %s",
                    (thread_id, boundary_id),
                )
                doomed = [r[0] for r in await cursor.fetchall()]
                if not doomed:
                    raise RetractError("撤回边界之后没有可删除的 checkpoint，已取消。")
                # 先删 pending writes（按精确 id 列表），再删 checkpoint 本体。
                cursor = await conn.execute(
                    "DELETE FROM checkpoint_writes "
                    "WHERE thread_id = %s AND checkpoint_id = ANY(%s::text[])",
                    (thread_id, doomed),
                )
                deleted_writes = cursor.rowcount
                cursor = await conn.execute(
                    "DELETE FROM checkpoints "
                    "WHERE thread_id = %s AND checkpoint_id > %s",
                    (thread_id, boundary_id),
                )
                deleted_checkpoints = cursor.rowcount
                if deleted_checkpoints != len(doomed):
                    # 行数对不上说明有并发写入，整笔回滚，宁可失败也不留半截状态。
                    raise RetractError(
                        "撤回过程中检测到并发写入，已回滚，未删除任何数据。"
                    )
            # blob 是按 (ns, channel, version) 存的，先删 checkpoint 再清理没人引用的。
            cursor = await conn.execute(
                _UNREFERENCED_BLOBS_SQL, (thread_id, thread_id)
            )
            deleted_blobs = cursor.rowcount
    return {
        "deleted_checkpoints": deleted_checkpoints,
        "deleted_writes": deleted_writes,
        "deleted_blobs": deleted_blobs,
    }


async def retract_last_user_message(
    conn_string: str, thread_id: str, *, expect_last_human_indice: int | None = None
) -> dict:
    """撤回到**最后一条用户消息之前**（删掉它及之后的所有 checkpoint 存储）。

    ``expect_last_human_indice``：前端画图标时看到的「最后一条用户消息」在消息列表里的
    下标。传入时会做一致性校验——如果历史在此期间变了（例如另一个窗口刚发了一条新
    消息），server 端的“最后一条用户消息”已经不是用户点的那一条，直接拒绝，避免撤掉
    比用户预期更多的内容。不传则跳过校验。

    返回给接口层的信息：
    ``{deleted_checkpoints, deleted_writes, deleted_blobs, deleted_all,
       retracted_text, remaining_messages, verified}``
    """
    async with AsyncPostgresSaver.from_conn_string(conn_string) as checkpointer:
        await checkpointer.setup()
        latest = await checkpointer.aget_tuple(
            {"configurable": {"thread_id": thread_id}}
        )
        if latest is None:
            raise RetractError("这个会话还没有任何消息，没有可撤回的内容。")

        messages = _messages_of(latest)
        target = None
        target_indice = -1
        for index in range(len(messages) - 1, -1, -1):
            if isinstance(messages[index], HumanMessage):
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

        target_text = _real_user_text(target)
        boundary_id, boundary_messages = await _locate_boundary(
            checkpointer, conn_string, thread_id, target
        )
        logger.info(
            "撤回定位：thread=%s boundary=%s boundary_messages=%s target=%r",
            thread_id,
            boundary_id,
            boundary_messages,
            target_text[:60],
        )

        counts = await _delete_after_boundary(conn_string, thread_id, boundary_id)

        # 只读校验：删除后最新 checkpoint 必须正好停在边界那一份上。
        after = await checkpointer.aget_tuple(
            {"configurable": {"thread_id": thread_id}}
        )
        after_messages = _messages_of(after)
        verified = (not any(_same_message(m, target) for m in after_messages)) and (
            len(after_messages) == boundary_messages
        )
        if not verified:
            logger.error(
                "撤回后校验未通过：thread=%s boundary=%s expected_messages=%s got=%s",
                thread_id,
                boundary_id,
                boundary_messages,
                len(after_messages),
            )

    return {
        **counts,
        "deleted_all": boundary_id is None,
        "retracted_text": target_text[:200],
        "remaining_messages": len(after_messages),
        "verified": bool(verified),
    }
