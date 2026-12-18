"""多实例会话状态 / 验收 API（ID91）。"""

from __future__ import annotations

from fastapi import APIRouter
from pydantic import BaseModel

from app.deps import session_hub

router = APIRouter(prefix="/api/sessions", tags=["sessions"])


class ActiveViewBody(BaseModel):
    agent_id: str | None = None
    thread_id: str | None = None
    visible: bool = True


@router.get("")
async def list_sessions():
    import asyncio

    sessions, counts = await session_hub.snapshot_pending()

    def enrich():
        # ID138：浏览器占用数据改由 /api/browser/occupied + SSE 推送提供，
        # 这里只补齐会话自身的展示字段；接口不再随 2 秒轮询携带浏览器数据。
        try:
            from app.deps import thread_name_store
        except Exception:  # noqa: BLE001
            thread_name_store = None
        for item in sessions:
            if not item.get("agent_name"):
                try:
                    from app.deps import config_store

                    item["agent_name"] = config_store.load(item["agent_id"]).name
                except Exception:  # noqa: BLE001
                    item["agent_name"] = item["agent_id"]
            if thread_name_store is not None:
                try:
                    item["display_name"] = thread_name_store.effective_name(
                        item["agent_id"], item["thread_id"]
                    )
                except Exception:  # noqa: BLE001
                    item["display_name"] = item.get("thread_id") or ""
        return sessions

    # 配置读取放到线程池，避免未来改动阻塞事件循环。
    await asyncio.to_thread(enrich)
    active = session_hub.active_view
    return {
        "sessions": sessions,
        "counts": counts,
        "active": (
            {"agent_id": active[0], "thread_id": active[1]}
            if active
            else None
        ),
    }


@router.post("/{agent_id}/threads/{thread_id}/accept")
async def accept_session(agent_id: str, thread_id: str):
    ok = await session_hub.accept(agent_id, thread_id)
    if not ok:
        return {"ok": False, "error": "该会话当前没有待验收的完成状态"}
    return {"ok": True}


@router.post("/active")
def set_active_view(body: ActiveViewBody):
    session_hub.set_active_view(body.agent_id, body.thread_id, body.visible)
    return {"ok": True}
