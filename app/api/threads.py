"""thread 数据访问 REST API。"""

from __future__ import annotations

import asyncio
import logging

from fastapi import APIRouter, HTTPException
from fastapi.responses import JSONResponse
from pydantic import BaseModel

from app.deps import chat_manager
from app.services.messages_json import message_to_dict
from app.services import thread_names

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api/agents/{agent_id}/threads", tags=["threads"])


class CreateThreadBody(BaseModel):
    thread_id: str


class RenameThreadBody(BaseModel):
    display_name: str = ""


class RetractBody(BaseModel):
    """撤回请求体（可省略）。

    ``expect_last_human_indice``：前端画「撤回」图标时，那条用户消息在消息列表里的
    下标。用于防「历史刚好被另一个窗口改了」时撤错内容（服务端会校验不一致就拒绝）。
    """

    expect_last_human_indice: int | None = None


def _load(agent_id: str):
    from app.deps import config_store

    try:
        return config_store.load(agent_id)
    except FileNotFoundError:
        raise HTTPException(status_code=404, detail="配置不存在")


@router.get("")
async def list_threads(agent_id: str):
    _load(agent_id)
    return await chat_manager.list_threads(agent_id)


@router.post("")
async def create_thread(agent_id: str, body: CreateThreadBody):
    _load(agent_id)
    thread_id = body.thread_id.strip()
    if not thread_id:
        raise HTTPException(status_code=400, detail="会话名称不能为空")
    async with thread_names.agent_name_lock(agent_id):
        threads = await chat_manager.list_threads(agent_id)
        conflict = thread_names.create_conflict(threads, thread_id)
        if conflict["actual_taken"] or conflict["display_name_taken"]:
            return JSONResponse(
                status_code=409,
                content={
                    "detail": thread_names.create_conflict_message(thread_id, conflict),
                    "code": "thread_name_conflict",
                    "data": conflict,
                },
            )
        await chat_manager.register_thread(agent_id, thread_id)
    return {"ok": True, "thread_id": thread_id}


@router.post("/{thread_id}/rename")
async def rename_thread(agent_id: str, thread_id: str, body: RenameThreadBody):
    """修改会话显示名（ID145：SQL 元数据 thread_meta.display_name，不再存本机字典）。"""
    _load(agent_id)
    async with thread_names.agent_name_lock(agent_id):
        threads = await chat_manager.list_threads(agent_id)
        current = next(
            (t for t in threads if str(t.get("thread_id") or "") == thread_id), None
        )
        if current is None:
            raise HTTPException(status_code=404, detail="会话不存在")
        name = str(body.display_name or "").strip()
        if not name:
            raise HTTPException(status_code=400, detail="会话显示名称不能为空")
        current_display = thread_names.effective_display_name(current)
        if name == current_display:
            return {"ok": True, "thread_id": thread_id, "display_name": current_display}
        err_code, err_msg = thread_names.validate_new_display_name(name)
        if err_code:
            return JSONResponse(
                status_code=400, content={"detail": err_msg, "code": err_code}
            )
        conflict = thread_names.rename_conflict(threads, thread_id, name)
        if conflict:
            return JSONResponse(
                status_code=409,
                content={
                    "detail": thread_names.rename_conflict_message(name, conflict),
                    "code": "display_name_conflict",
                    "data": {"name": name, **conflict},
                },
            )
        ok = await chat_manager.set_thread_display_name(agent_id, thread_id, name)
        if not ok:
            raise HTTPException(status_code=404, detail="会话不存在")
    try:
        from app.deps import session_hub

        session_hub.update_thread_display_name(agent_id, thread_id, name)
    except Exception:  # noqa: BLE001 — 仅影响悬浮球，不影响重命名本身
        logger.exception(
            "更新会话显示名缓存失败 (agent_id=%s, thread_id=%s)", agent_id, thread_id
        )
    return {"ok": True, "thread_id": thread_id, "display_name": name}


@router.delete("/{thread_id}")
async def delete_thread(agent_id: str, thread_id: str):
    _load(agent_id)
    from app.deps import session_hub

    if session_hub.is_pending(agent_id, thread_id):
        raise HTTPException(
            status_code=409,
            detail="该会话正在运行或等待验收，暂时不能删除。请等它完成并验收后再删除。",
        )
    await chat_manager.delete_thread(agent_id, thread_id)
    # 删除会话 = 把它的浏览器 profile 释放回池：
    # 不关闭浏览器、不删除 profile 目录（登录态/配色都保留），
    # 下一个需要 profile 的会话会按 FIFO 认领它。
    try:
        from app.deps import browser_session_manager

        # 释放里可能探测 CDP 端口，放线程里跑，别卡住事件循环。
        await asyncio.to_thread(
            browser_session_manager.release, agent_id, thread_id
        )
    except Exception:  # noqa: BLE001 — 释放失败不影响会话删除本身
        logger.exception(
            "释放会话浏览器 profile 失败 (agent_id=%s, thread_id=%s)", agent_id, thread_id
        )
    return {"ok": True}


@router.get("/{thread_id}/history")
async def thread_history(agent_id: str, thread_id: str, retractable: bool = True):
    """会话历史 Markdown。

    ``retractable``：是否在最后一条用户消息上画「撤回」图标。参考列（只读参照）
    传 ``0``；子图历史走另一个端点，天然不带。
    """
    _load(agent_id)
    md = await chat_manager.thread_history(
        agent_id, thread_id, retractable=retractable
    )
    if md is None:
        raise HTTPException(status_code=404, detail="该线程无 checkpoint")
    return {"markdown": md}


@router.get("/{thread_id}/retract/preview")
async def preview_retract(
    agent_id: str, thread_id: str, expect_last_human_indice: int | None = None
):
    """只读预览：这次撤回会「退回上一轮」还是「清空当前所有消息」。

    前端点撤回图标时先调它，据此在确认框里补一句「会清掉当前的所有消息」——
    因为落空判定要看边界 checkpoint 与当前历史的关系，只有后端算得出来。
    不写库；真正撤回时后端会重新判定并再校验一次 ``expect_last_human_indice``。
    """
    _load(agent_id)
    from app.deps import session_hub
    from app.services.retract import RetractError

    if session_hub.is_active(agent_id, thread_id):
        raise HTTPException(
            status_code=409,
            detail="这个会话正在运行（回复进行中），请等它结束后再撤回。",
        )
    try:
        return await chat_manager.preview_retract(
            agent_id, thread_id, expect_last_human_indice=expect_last_human_indice
        )
    except RetractError as exc:
        raise HTTPException(status_code=400, detail=str(exc))


# 撤回是「读边界 → 删数据 → 校验」三步，两次点击并发进来会互相踩（第二次会把上一次
# 刚变成“最后一条”的用户消息也撤掉）。这里按会话串行化，进程内足够（单实例应用）。
_RETRACT_LOCKS: dict[tuple[str, str], asyncio.Lock] = {}


def _retract_lock(agent_id: str, thread_id: str) -> asyncio.Lock:
    key = (agent_id, thread_id)
    lock = _RETRACT_LOCKS.get(key)
    if lock is None:
        lock = asyncio.Lock()
        _RETRACT_LOCKS[key] = lock
    return lock


@router.post("/{thread_id}/retract")
async def retract_last_user_message(
    agent_id: str, thread_id: str, body: RetractBody | None = None
):
    """撤回到**最后一条用户消息之前**：把它及之后的所有 checkpoint 从数据库删除。

    LangGraph 的 checkpoint 是冗余快照，所以这里按用户需求的做法做**真删除**（不是
    把指针挪回去）：从新到旧找到第一个不含这条 HumanMessage 的 checkpoint，删掉它之后
    的所有 checkpoint 存储。子图（子 agent）的 checkpoint 与主图同表同 `thread_id`、
    同一时间序，因此也会一起被删——子 agent 的上下文同步回退到这条消息之前。
    """
    _load(agent_id)
    from app.deps import session_hub
    from app.services.retract import RetractError

    def _busy() -> HTTPException:
        return HTTPException(
            status_code=409,
            detail="这个会话正在运行（回复进行中），请等它结束后再撤回。",
        )

    if session_hub.is_active(agent_id, thread_id):
        raise _busy()

    expect = None
    if body is not None and body.expect_last_human_indice is not None:
        expect = int(body.expect_last_human_indice)

    lock = _retract_lock(agent_id, thread_id)
    async with lock:
        # 等锁期间可能刚发出一条新消息：拿到锁后再判一次。
        if session_hub.is_active(agent_id, thread_id):
            raise _busy()
        try:
            result = await chat_manager.retract_last_user_message(
                agent_id, thread_id, expect_last_human_indice=expect
            )
        except RetractError as exc:
            raise HTTPException(status_code=400, detail=str(exc))
        except Exception:  # noqa: BLE001
            logger.exception(
                "撤回失败 (agent_id=%s, thread_id=%s)", agent_id, thread_id
            )
            raise HTTPException(
                status_code=500,
                detail=(
                    "撤回没有完成：数据库操作出错，已回滚，没有删除任何数据。"
                    "请稍后重试；如果持续失败，请查看 logs/server.log。"
                ),
            )

    # 会话中枢缓存着「本轮开始前的历史基线」与事件日志（都属于撤回前的内容），
    # 必须作废，否则刷新页面时会把旧历史填回 DOM。
    session_hub.discard_history_cache(agent_id, thread_id)
    logger.info(
        "已撤回：agent=%s thread=%s 删除 checkpoints=%s writes=%s blobs=%s 全删=%s",
        agent_id,
        thread_id,
        result.get("deleted_checkpoints"),
        result.get("deleted_writes"),
        result.get("deleted_blobs"),
        result.get("deleted_all"),
    )
    return {"ok": True, **result}


@router.get("/{thread_id}/token-usage")
async def thread_token_usage(agent_id: str, thread_id: str, sub_agent: str | None = None):
    """当前历史消息的 token 总数（主动总结百分比设置框用）。"""
    _load(agent_id)
    total = await chat_manager.history_token_usage(agent_id, thread_id, sub_agent)
    return {"total_tokens": total}


@router.get("/{thread_id}/subgraphs")
async def list_subgraphs(agent_id: str, thread_id: str):
    _load(agent_id)
    return await chat_manager.thread_subgraphs(agent_id, thread_id)


@router.get("/{thread_id}/subgraphs/{node_name:path}/history")
async def subgraph_history(agent_id: str, thread_id: str, node_name: str):
    _load(agent_id)
    md = await chat_manager.subgraph_history(agent_id, thread_id, node_name)
    if md is None:
        raise HTTPException(status_code=404, detail="该子图无 checkpoint")
    return {"markdown": md}


@router.get("/{thread_id}/messages")
async def thread_messages(agent_id: str, thread_id: str):
    _load(agent_id)
    msgs = await chat_manager.main_thread_messages(agent_id, thread_id)
    return {
        "messages": [
            {**message_to_dict(m), "msg_indice": i} for i, m in enumerate(msgs)
        ]
    }


@router.get("/{thread_id}/subgraphs/{node_name:path}/messages")
async def subgraph_messages(agent_id: str, thread_id: str, node_name: str):
    _load(agent_id)
    msgs = await chat_manager.subgraph_messages_exact(agent_id, thread_id, node_name)
    return {
        "messages": [
            {**message_to_dict(m), "msg_indice": i} for i, m in enumerate(msgs)
        ]
    }
