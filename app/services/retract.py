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

「撤回之后该停在 A 吗」——前缀判据（第二个边界）
--------------------------------------------------
全量总结（主动按钮 / 硬上下文阈值）会把历史压缩成「保留的 N 轮 + [总结提示, 总结正文]」，
而 `final_history_flush` 是**一次性批量裁剪**：库里并不存在「只剩保留区前半段」的中间
checkpoint。于是按上面的边界算法，撤回**保留区里**那条用户消息时，边界会落到**裁剪
之前**的某份 checkpoint 上——撤回结果会把总结早就删掉的旧消息全部翻出来（实测：总结
保留 2 轮后撤回最后一条用户消息，历史从 2 轮变成 3 轮，多出被裁掉的那一轮）。

所以补一条判定：**边界 A 的消息列表必须是「撤回前最新历史」的前缀**（逐条按 id 比较，
见 `_is_prefix_of`）。

- 是前缀：A 就是「现在这条历史往前退一步」的状态，撤回停在 A 完全正确——普通会话的
  每一次撤回都属于这种，行为与以前一字不差；撤回总结块本身也属于这种（A = 保留区）。
- 不是前缀：A 与现在之间发生过批量裁剪，A 里留着「现在这条历史里已经不存在的消息」。
  这时不能在 A 上停，而要**在 A 之后写一份 messages 为空**的 checkpoint 作为撤回之后
  「实际使用」的最新状态（历史彻底清空、模型不再看到任何旧消息）。

为什么用「前缀」而不是「认哪条消息是图写的」：阶段性总结、硬上下文续跑提示都**不**
裁剪历史，它们的 A 一定是前缀 ⇒ 撤回它们照常只退一轮，绝不会被误清空。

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
- 「补空 checkpoint」只用 checkpointer 的公开接口（`aget_tuple` / `aput` /
  `get_next_version`），因此 PostgreSQL 与 Lite 的 SQLite 两个后端共用同一份实现；
- 调用方负责保证“同一会话没有正在运行的 run”（本模块不判断运行状态）。
"""

from __future__ import annotations

import logging
from datetime import datetime, timezone

from langchain_core.messages import HumanMessage
from langgraph.checkpoint.base.id import uuid6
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


def _is_prefix_of(a_messages: list, latest_messages: list) -> bool:
    """A 的消息列表是不是「撤回前最新历史」的前缀（逐条按 id 比较）。

    判据的含义：**A 之后到「现在」只发生过正常追加**吗？

    - 是前缀 ⇒ A 就是「现在这条历史往前退一步」的状态，撤回停在 A 完全正确
      （普通会话的每一次撤回都属于这种）。
    - 不是前缀 ⇒ A 与现在之间发生过**批量裁剪**（全量总结的 `RemoveMessage`、
      「删除全部历史」等）。这时 A 里还留着「现在这条历史里已经不存在的消息」，
      撤回停在 A 就会把这些已被删掉的消息**翻出来**。

    举例（全量总结保留 2 轮，`D E F` 里 `F` 是总结块）：

    - 撤回 F（总结块）：A = `D E`，正是「最新历史去掉 F」⇒ 前缀 ⇒ 正常停在 A；
    - 再撤回 E：A = 总结**裁剪之前**的 `A B C`，不是最新历史的前缀 ⇒ 若停在 A，
      历史会突然变成 `A B C`（被裁掉的旧内容复活）⇒ 必须落成空 checkpoint。

    为什么用前缀判据而不是「认哪条消息是图写的」：阶段性总结 / 硬上下文续跑提示
    都不裁剪历史，它们的 A 一定是前缀 ⇒ 撤回它们照常只退一轮，不会被误清空。
    """
    if len(a_messages) > len(latest_messages):
        return False
    return all(
        _same_message(a, b) for a, b in zip(a_messages, latest_messages)
    )


def _decide_clear_to_empty(boundary_tuple, latest_messages: list) -> bool:
    """边界 checkpoint + 撤回前的历史 → 这次撤回要不要落成「消息全空」的新 checkpoint。

    两个后端（PostgreSQL / Lite SQLite）都调这一个函数，判定口径只有一份。
    ``boundary_tuple`` 为 None（整条线程都含目标 → 全删）时无需补空：删完本来就是空。
    """
    if boundary_tuple is None:
        return False
    boundary_messages = _messages_of(boundary_tuple)
    if not boundary_messages:
        # 边界本来就是空状态（例如全量总结保留 0 轮时的 flush 那份），不用重复补。
        return False
    return not _is_prefix_of(boundary_messages, latest_messages)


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
) -> tuple[str | None, object]:
    """从新到旧找第一个不含 target 的 checkpoint。

    返回 ``(边界 id, 边界 tuple)``；``boundary_id is None`` 表示“整条线程都含这条
    消息”（它就是会话里的第一条用户消息）→ 全删，此时 tuple 为 None。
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
            return checkpoint_id, cp_tuple
    return None, None


async def _append_empty_checkpoint(checkpointer, thread_id: str, boundary_tuple) -> str:
    """在边界 checkpoint 之后写一份 **messages 为空** 的新 checkpoint，让它成为最新。

    为什么手写而不是跑一遍图里的 `clean_all_msg`：撤回是纯存储操作，跑图要构建
    runtime（embedding / MCP，见 ID133 §六），代价与收益完全不成比例。

    写入方式只用 checkpointer 的公开接口（`aget_tuple` / `aput` / `get_next_version`），
    因此 PostgreSQL 与 Lite 的 SQLite 共用同一份实现：

    - 以边界那份 checkpoint 为底（其它 channel 原样继承，状态语义不变）；
    - 只把 ``messages`` 换成空列表，并给它一个**递增的 channel 版本**——这一步是
      关键：PG 的 `aput` 只会把「出现在 new_versions 里的 blob channel」写进
      `checkpoint_blobs`，漏了它就会出现“checkpoint 写进去了，但读出来还是旧消息”；
    - 新 checkpoint 的 id 用 UUIDv6（时间序），parent 指向边界那份；
    - ``source`` 写 ``update``：它是外部写入的状态更新，不是图跑出来的一步。
    """
    base = boundary_tuple.checkpoint
    boundary_id = (boundary_tuple.config.get("configurable") or {}).get("checkpoint_id")
    base_step = int((boundary_tuple.metadata or {}).get("step") or 0)

    channel_versions = dict(base.get("channel_versions") or {})
    next_version = checkpointer.get_next_version(
        channel_versions.get("messages"), "messages"
    )
    channel_versions["messages"] = next_version

    channel_values = dict(base.get("channel_values") or {})
    channel_values["messages"] = []

    new_id = str(uuid6(clock_seq=base_step + 1))
    checkpoint = {
        **base,
        "id": new_id,
        "ts": datetime.now(timezone.utc).isoformat(),
        "channel_values": channel_values,
        "channel_versions": channel_versions,
        "updated_channels": ["messages"],
    }
    metadata = {
        **(boundary_tuple.metadata or {}),
        "source": "update",
        "step": base_step + 1,
        "parents": {},
    }
    await checkpointer.aput(
        {
            "configurable": {
                "thread_id": thread_id,
                "checkpoint_ns": "",
                "checkpoint_id": boundary_id,
            }
        },
        checkpoint,
        metadata,
        {"messages": next_version},
    )
    return new_id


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


async def _plan_retract(
    checkpointer, conn_string: str, thread_id: str, expect_last_human_indice: int | None
) -> dict:
    """只读地算出「这次撤回会发生什么」：撤回目标、边界、以及要不要落成空状态。

    ``retract_last_user_message`` 与 ``preview_retract`` 共用这一份判定，保证前端
    弹确认框时看到的说明与真正执行的结果**永远不会漂移**。
    """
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

    boundary_id, boundary_tuple = await _locate_boundary(
        checkpointer, conn_string, thread_id, target
    )
    boundary_messages = len(_messages_of(boundary_tuple))
    # 判定必须在删除**之前**做：删除会把边界之后（含那份候选历史）全部抹掉。
    clear_to_empty = _decide_clear_to_empty(boundary_tuple, messages)
    return {
        "target": target,
        "target_indice": target_indice,
        "target_text": _real_user_text(target),
        # 撤回前最新历史的总条数（前端提示「会清掉当前的所有消息」时可以用）
        "latest_messages": len(messages),
        "boundary_id": boundary_id,
        "boundary_tuple": boundary_tuple,
        "boundary_messages": boundary_messages,
        "clear_to_empty": clear_to_empty,
        # 边界为 None = 整条线程的每个 checkpoint 都含这条消息（它是最早那条用户消息，
        # 或者这份数据只有一份 checkpoint，例如 v1 导出的会话）→ 撤回会把该会话的
        # **全部 checkpoint** 删掉。用户看到的后果与「落空」一样：所有消息都没了。
        "deleted_all": boundary_id is None,
    }


async def preview_retract(
    conn_string: str, thread_id: str, *, expect_last_human_indice: int | None = None
) -> dict:
    """只读预览：这次撤回是会「退回上一轮」，还是会「清掉当前所有消息」。

    前端点撤回图标时先问它，好把确认框的文案写准（真正撤回时后端会重新算一遍，
    期间若历史变了，仍由 ``expect_last_human_indice`` 拦下）。

    ``cleared_to_empty`` 与 ``deleted_all`` 两种情形对用户来说后果相同（消息全没），
    前端只要任一为真就要补一句「会清掉当前的所有消息」。
    ``deleted_all`` 对应「整条线程的每个 checkpoint 都含这条消息」——最早的用户消息，
    或只有一份 checkpoint 的数据（例如 v1 格式导入的会话）。
    """
    async with AsyncPostgresSaver.from_conn_string(conn_string) as checkpointer:
        await checkpointer.setup()
        plan = await _plan_retract(
            checkpointer, conn_string, thread_id, expect_last_human_indice
        )
    return {
        "retracted_text": plan["target_text"][:200],
        "last_human_indice": plan["target_indice"],
        "latest_messages": plan["latest_messages"],
        "cleared_to_empty": plan["clear_to_empty"],
        "deleted_all": plan["deleted_all"],
        "remaining_messages": (
            0 if (plan["clear_to_empty"] or plan["deleted_all"]) else plan["boundary_messages"]
        ),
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
       retracted_text, remaining_messages, cleared_to_empty,
       cleared_checkpoint_id, verified}``

    ``cleared_to_empty`` 为真表示这次撤回没有停在边界那份 A 上，而是额外补了一份
    **messages 为空**的新 checkpoint（A 与当前历史之间发生过批量裁剪，停在 A 会把
    已被裁掉的消息翻出来，见 ``_is_prefix_of``）——此时 ``remaining_messages`` 为 0、
    ``cleared_checkpoint_id`` 是那份空 checkpoint 的 id。
    """
    async with AsyncPostgresSaver.from_conn_string(conn_string) as checkpointer:
        await checkpointer.setup()
        plan = await _plan_retract(
            checkpointer, conn_string, thread_id, expect_last_human_indice
        )
        target = plan["target"]
        target_text = plan["target_text"]
        boundary_id = plan["boundary_id"]
        boundary_tuple = plan["boundary_tuple"]
        boundary_messages = plan["boundary_messages"]
        clear_to_empty = plan["clear_to_empty"]
        logger.info(
            "撤回定位：thread=%s boundary=%s boundary_messages=%s clear_to_empty=%s target=%r",
            thread_id,
            boundary_id,
            boundary_messages,
            clear_to_empty,
            target_text[:60],
        )

        counts = await _delete_after_boundary(conn_string, thread_id, boundary_id)

        cleared_checkpoint = None
        if clear_to_empty:
            # 边界那份 A 里还有消息（裁剪之前的旧消息链），必须再补一份空 checkpoint，
            # 否则撤回的结果会变成「翻出已被裁掉的历史」。
            cleared_checkpoint = await _append_empty_checkpoint(
                checkpointer, thread_id, boundary_tuple
            )

        # 只读校验：删除后最新 checkpoint 必须正好停在期望的状态上。
        after = await checkpointer.aget_tuple(
            {"configurable": {"thread_id": thread_id}}
        )
        after_messages = _messages_of(after)
        expected_messages = 0 if clear_to_empty else boundary_messages
        verified = (not any(_same_message(m, target) for m in after_messages)) and (
            len(after_messages) == expected_messages
        )
        if not verified:
            logger.error(
                "撤回后校验未通过：thread=%s boundary=%s expected_messages=%s got=%s",
                thread_id,
                boundary_id,
                expected_messages,
                len(after_messages),
            )

    return {
        **counts,
        "deleted_all": boundary_id is None,
        "retracted_text": target_text[:200],
        "remaining_messages": len(after_messages),
        "cleared_to_empty": bool(clear_to_empty),
        "cleared_checkpoint_id": cleared_checkpoint,
        "verified": bool(verified),
    }
