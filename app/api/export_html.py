"""HTML 导出（md2print）REST API。

- GET  /api/export-html-config                    返回有效配置表（默认值合并用户设置）
- POST /api/agents/{agent_id}/threads/{thread_id}/export-html
      把一段 Markdown 正文转换为独立 HTML 文件，写入系统设置里的「HTML 输出路径」。
- GET  /api/agents/{agent_id}/threads/{thread_id}/message-chain
      返回「消息链」结构（HumanMessage + 其后的 AIMessage 正文），供选块浮层展示。
- POST /api/agents/{agent_id}/threads/{thread_id}/export-chain-html
      把用户勾选的「消息链」块导出为一个连续排版的 HTML 文件（复用同一套输出路径与配置表）。
- GET  /api/agents/{agent_id}/snapshots/{snapshot_id}/message-chain
- POST /api/agents/{agent_id}/snapshots/{snapshot_id}/export-chain-html
      快照版：v2/v3 快照直接用保存的原始消息；v1 旧快照返回 ``legacy=True``，
      由前端退回「历史 DOM + data-md-b64」提取。
"""

from __future__ import annotations

import re
from datetime import datetime
from pathlib import Path

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field

from app.config.settings import load_settings
from app.deps import chat_manager, config_store
from app.services import snapshot as snapshot_service
from app.services.message_chain import build_chain_html, build_message_chain
from app.services.messages_json import dict_to_message
from md2print import DEFAULT_CONFIG, _deep_merge, markdown_to_html

router = APIRouter(tags=["export-html"])


class ExportHtmlRequest(BaseModel):
    markdown: str


class ChainExportBlock(BaseModel):
    """一个消息块：用户消息原文 + 该块里被勾选的多条 AI 正文（按原顺序）。"""

    human: str = ""
    ais: list[str] = Field(default_factory=list)


class ChainExportRequest(BaseModel):
    title: str | None = None
    blocks: list[ChainExportBlock] = Field(default_factory=list)


@router.get("/api/export-html-config")
def get_export_html_config():
    """返回 md2print 的有效配置表（默认值深合并用户已保存的覆盖项）与原始默认值。"""
    settings = load_settings(config_store._dir)
    return {
        "config": _deep_merge(DEFAULT_CONFIG, settings.export_html_config or {}),
        "defaults": DEFAULT_CONFIG,
    }


@router.post("/api/agents/{agent_id}/threads/{thread_id}/export-html")
def export_html(agent_id: str, thread_id: str, body: ExportHtmlRequest):
    settings = load_settings(config_store._dir)
    if not settings.export_html:
        raise HTTPException(status_code=400, detail="HTML 转换未开启，请先在系统设置里开启")
    if not settings.export_html_path:
        raise HTTPException(status_code=400, detail="请先在系统设置里填写 HTML 输出路径")

    markdown = (body.markdown or "").strip()
    if not markdown:
        raise HTTPException(status_code=400, detail="消息正文为空，无法转换")

    out_dir = Path(settings.export_html_path)
    try:
        out_dir.mkdir(parents=True, exist_ok=True)
    except Exception as e:  # noqa: BLE001
        raise HTTPException(status_code=400, detail=f"无法创建输出目录：{e}")

    safe_tid = re.sub(r"[^\w\-]+", "_", thread_id).strip("_") or "thread"
    ts = datetime.now().strftime("%Y%m%d_%H%M%S_%f")
    out_path = out_dir / f"{safe_tid}_{ts}.html"

    html_str = markdown_to_html(markdown, title=thread_id, config=settings.export_html_config or {})
    out_path.write_text(html_str, encoding="utf-8")
    return {"path": str(out_path)}


@router.get("/api/agents/{agent_id}/threads/{thread_id}/message-chain")
async def get_message_chain(agent_id: str, thread_id: str, sub_agent: str | None = None):
    """返回该会话（或指定子图）的消息链，供「导出消息链为连续HTML文件」浮层展示。

    与「消息目录」同一套归属思路：一条用户消息 + 它之后的 AI 正文构成一个消息块。
    只看 checkpoint 里已经落盘的消息；正在流式输出的那一轮尚不在其中。
    """
    try:
        if sub_agent:
            messages = await chat_manager.subgraph_messages_exact(agent_id, thread_id, sub_agent)
        else:
            messages = await chat_manager.main_thread_messages(agent_id, thread_id)
    except FileNotFoundError:
        raise HTTPException(status_code=404, detail="配置不存在")
    return {"blocks": build_message_chain(messages)}


@router.post("/api/agents/{agent_id}/threads/{thread_id}/export-chain-html")
def export_chain_html(agent_id: str, thread_id: str, body: ChainExportRequest):
    """把勾选的消息块导出为一个连续排版的 HTML（使用「HTML 输出路径」与配置表）。"""
    settings = _chain_export_settings()
    title = (body.title or "").strip() or thread_id
    return _write_chain_html(settings, thread_id, title, body.blocks)


@router.get("/api/agents/{agent_id}/snapshots/{snapshot_id}/message-chain")
def get_snapshot_message_chain(agent_id: str, snapshot_id: str, subagent_name: str | None = None):
    """返回快照里的消息链（v2/v3 用原始消息；v1 旧快照返回 ``legacy=True``）。"""
    try:
        messages = snapshot_service.read_snapshot_messages(agent_id, snapshot_id, subagent_name)
    except FileNotFoundError:
        raise HTTPException(status_code=404, detail="快照不存在")
    except snapshot_service.SnapshotNotEditable:
        # 旧快照只存了渲染后的 Markdown，没有原始消息：不当作错误，
        # 前端会退回「历史 DOM + data-md-b64」提取（与「导出 md 文件」的兼容思路一致）。
        return {"blocks": [], "legacy": True}
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))

    objs = []
    for m in messages or []:
        try:
            objs.append(dict_to_message(m))
        except Exception:  # noqa: BLE001 — 单条无法还原的消息不应让整个浮层打不开
            continue
    return {"blocks": build_message_chain(objs), "legacy": False}


@router.post("/api/agents/{agent_id}/snapshots/{snapshot_id}/export-chain-html")
def export_snapshot_chain_html(agent_id: str, snapshot_id: str, body: ChainExportRequest):
    """把快照里勾选的消息块导出为一个连续排版的 HTML。"""
    settings = _chain_export_settings()
    title = (body.title or "").strip() or snapshot_id
    return _write_chain_html(settings, snapshot_id, title, body.blocks)


def _chain_export_settings():
    """校验并返回「消息链导出」相关设置（开关 / 输出路径）。"""
    settings = load_settings(config_store._dir)
    if not settings.export_chain_html:
        raise HTTPException(
            status_code=400,
            detail="「导出消息链为HTML文件」未开启，请先在系统设置里开启",
        )
    if not settings.export_html_path:
        raise HTTPException(status_code=400, detail="请先在系统设置里填写 HTML 输出路径")
    return settings


def _write_chain_html(settings, base_name: str, title: str, blocks) -> dict:
    """把消息块组装成连续 HTML 并写到「HTML 输出路径」下（会话 / 快照共用）。"""
    payload = [b.model_dump() for b in (blocks or [])]
    html_str = build_chain_html(
        payload,
        labels=settings.chat_identity(),
        config=settings.export_html_config or {},
        title=title,
    )
    if not html_str.strip():
        raise HTTPException(status_code=400, detail="没有可导出的消息，请至少选择一个消息块")

    out_dir = Path(settings.export_html_path)
    try:
        out_dir.mkdir(parents=True, exist_ok=True)
    except Exception as e:  # noqa: BLE001
        raise HTTPException(status_code=400, detail=f"无法创建输出目录：{e}")

    safe = re.sub(r"[^\w\-]+", "_", base_name).strip("_") or "thread"
    ts = datetime.now().strftime("%Y%m%d_%H%M%S_%f")
    out_path = out_dir / f"{safe}_chain_{ts}.html"
    out_path.write_text(html_str, encoding="utf-8")
    return {"path": str(out_path)}


@router.post("/api/agents/{agent_id}/threads/{thread_id}/export-md")
def export_md(agent_id: str, thread_id: str, body: ExportHtmlRequest):
    """把一段 Markdown 正文原样写入系统设置里的「md 输出路径」。"""
    settings = load_settings(config_store._dir)
    if not settings.export_md:
        raise HTTPException(status_code=400, detail="md 导出未开启，请先在系统设置里开启")
    if not settings.export_md_path:
        raise HTTPException(status_code=400, detail="请先在系统设置里填写 md 输出路径")

    markdown = (body.markdown or "").strip()
    if not markdown:
        raise HTTPException(status_code=400, detail="消息正文为空，无法导出")

    out_dir = Path(settings.export_md_path)
    try:
        out_dir.mkdir(parents=True, exist_ok=True)
    except Exception as e:  # noqa: BLE001
        raise HTTPException(status_code=400, detail=f"无法创建输出目录：{e}")

    safe_tid = re.sub(r"[^\w\-]+", "_", thread_id).strip("_") or "thread"
    ts = datetime.now().strftime("%Y%m%d_%H%M%S_%f")
    out_path = out_dir / f"{safe_tid}_{ts}.md"

    out_path.write_text(markdown, encoding="utf-8")
    return {"path": str(out_path)}
