"""会话 checkpoint 的**后端中立**导出 / 导入。

为什么不能直接读写数据库表：两种会话历史后端的表结构完全不同——

- 普通版 / Lite+PostgreSQL（`AsyncPostgresSaver`）：``checkpoints`` +
  ``checkpoint_blobs`` + ``checkpoint_writes``，checkpoint 是 JSONB，
  通道值（messages 等）单独存在 ``checkpoint_blobs`` 里；
- Lite+SQLite（`AsyncSqliteSaver`）：只有 ``checkpoints`` + ``writes`` 两张表，
  checkpoint / value 都是序列化后的 BLOB，没有 blobs 分表。

因此这里**只通过 checkpointer 的公开接口**（``alist`` / ``aget_tuple`` / ``aput`` /
``aput_writes``）拿 / 放数据，并用 langgraph 自带的 `JsonPlusSerializer`
把整份 checkpoint（含 `channel_values` 里的 LangChain 消息对象）序列化成
``(type, bytes)``，再 base64 塞进 JSON。这样导出的会话可以：

- 在 Lite / 非 Lite、PostgreSQL / SQLite 之间互相导入（「导出会话共通」）；
- 完整保留消息对象、工具调用、usage_metadata 等，而不只是渲染后的 Markdown。

导出格式（payload）是 **v2：完整 checkpoint 历史** ::

    {
      "thread_id": "...",
      "format_version": 2,
      "namespaces": {
        "": {"checkpoints": [
            {"checkpoint_id": "...", "parent_checkpoint_id": null | "...",
             "checkpoint_type": "msgpack", "checkpoint": "<b64>",
             "metadata": {...},
             "pending_writes": [{"task_id": "...", "channel": "...",
                                 "type": "...", "value": "<b64>"}]},
            ...   # 按 checkpoint_id 升序 = 时间正序
        ]},
        "子agent名": {"checkpoints": [...]}
      }
    }

为什么必须导全链，而不是「每个 namespace 只导最新一份」：checkpoint 是**冗余快照**，
「撤回最后一条用户消息」这类操作要靠「从新到旧找第一个不含这条消息的 checkpoint」来
定位边界。只导最新一份的话，导入后的会话里任意一次撤回都会退到「什么都没有」——
所有用户消息一起消失。导全链之后，导入的会话与原始数据库**逐条吻合**，撤回、连续撤回、
子图自动回退都照常工作。

体积代价：与「该会话在数据库里占用的 checkpoint/blobs 体积」同量级（同一个状态的
快照会被重复携带），zip 压缩后重复内容基本被吃掉。人可读的 `conversation.md` 仍然只
渲染最新一份消息列表，供不装本程序的人查看。

兼容性：读取时同时认 v1（`namespaces[ns]` 直接是一个 checkpoint 对象，只有最新一份），
所以旧导出文件仍可导入；v1 导进来的会话撤回时会一次退到空（数据本身就只有一份）。
"""

from __future__ import annotations

import base64
import json
import logging
from collections.abc import Iterable
from typing import Any

from langgraph.checkpoint.serde.jsonplus import JsonPlusSerializer

logger = logging.getLogger(__name__)

# 与 checkpointer 默认 serde 同一实现：它能把 BaseMessage 等对象序列化成 msgpack。
serde = JsonPlusSerializer()

# payload 自身的格式版本（与 zip manifest 的 format_version 分开演进：
# manifest 描述「归档容器」，这里描述「单会话 checkpoint 数据的排布」）。
PAYLOAD_FORMAT_VERSION = 2


def _b64e(data: bytes) -> str:
    return base64.b64encode(data or b"").decode("ascii")


def _b64d(text: Any) -> bytes:
    return base64.b64decode(str(text or ""))


def _jsonable(value: Any) -> Any:
    """把 metadata 之类的东西收敛成纯 JSON（保留中文，非 JSON 类型转字符串）。"""
    try:
        return json.loads(json.dumps(value, ensure_ascii=False, default=str))
    except Exception:  # noqa: BLE001 — 兜底：宁可丢元数据也不要整份导出失败
        return {}


def _dump_entry(tup) -> dict:
    """把一个 ``CheckpointTuple`` 转成 payload 里的一条记录（含 pending writes）。"""
    ctype, cdata = serde.dumps_typed(tup.checkpoint)
    parent = ((tup.parent_config or {}).get("configurable") or {}).get("checkpoint_id")
    writes: list[dict] = []
    for item in tup.pending_writes or []:
        try:
            task_id, channel, value = item
            wtype, wdata = serde.dumps_typed(value)
        except Exception:  # noqa: BLE001
            continue
        writes.append(
            {
                "task_id": str(task_id),
                "channel": str(channel),
                "type": wtype,
                "value": _b64e(wdata),
            }
        )
    return {
        "checkpoint_id": str(tup.checkpoint.get("id") or ""),
        "parent_checkpoint_id": str(parent) if parent else None,
        "checkpoint_type": ctype,
        "checkpoint": _b64e(cdata),
        "metadata": _jsonable(tup.metadata),
        "pending_writes": writes,
    }


async def read_thread(saver: Any, thread_id: str, namespaces: list[str]) -> dict:
    """读出一个会话**每个 namespace 的全部 checkpoint**（含各自的 pending writes）。

    ``saver`` 是 AsyncPostgresSaver / AsyncSqliteSaver 之一；``namespaces`` 由调用方
    先用各自后端的方式列出（空字符串表示主图，子 agent 名表示子图）。
    ``alist`` 两个后端都有，且按 checkpoint_id 倒序返回；这里统一排成时间正序。
    """
    out: dict[str, Any] = {}
    for ns in namespaces:
        entries: list[dict] = []
        try:
            async for tup in saver.alist(
                {"configurable": {"thread_id": thread_id, "checkpoint_ns": ns}}
            ):
                try:
                    entries.append(_dump_entry(tup))
                except Exception:  # noqa: BLE001 — 单条坏数据不拖垮整份导出
                    logger.exception(
                        "序列化会话 checkpoint 失败（thread=%s ns=%s）", thread_id, ns
                    )
        except Exception:  # noqa: BLE001 — 某个子图读失败不应让整个导出失败
            logger.exception("读取会话 checkpoint 失败（thread=%s ns=%s）", thread_id, ns)
            continue
        if not entries:
            continue
        entries.sort(key=lambda e: str(e.get("checkpoint_id") or ""))
        out[str(ns)] = {"checkpoints": entries}
    return {
        "thread_id": thread_id,
        "format_version": PAYLOAD_FORMAT_VERSION,
        "namespaces": out,
    }


def _entries_of(item: Any) -> list[dict]:
    """取出一个 namespace 的 checkpoint 列表，兼容 v1（单条）与 v2（列表）。"""
    if not isinstance(item, dict):
        return []
    raw = item.get("checkpoints")
    if isinstance(raw, list):
        return [e for e in raw if isinstance(e, dict)]
    # v1：namespaces[ns] 本身就是「唯一那份 checkpoint」的记录
    return [item] if item.get("checkpoint") else []


def _latest_entry(item: Any) -> dict | None:
    entries = _entries_of(item)
    if not entries:
        return None
    return max(entries, key=lambda e: str(e.get("checkpoint_id") or ""))


def _field(obj: Any, key: str, default: Any = None) -> Any:
    if isinstance(obj, dict):
        return obj.get(key, default)
    return getattr(obj, key, default)


def used_sub_agents(
    payload: Any,
    names: Iterable[str],
    tool_name_to_agent: dict[str, str] | None = None,
) -> set[str] | None:
    """从现有导出数据判断一个会话用过哪些子 agent（只读，不要求导出端改格式）。

    返回「调用过或已有子图数据」的子 agent 名字；``None`` 表示无法可靠判断，
    调用方应维持严格规则。判定依据全部来自会话现有 checkpoint，不依赖
    conversation.md、配置里的子 agent 清单或额外持久化记录。

    - 扫描主图**全部** checkpoint：历史可能被总结裁剪，只看最新一份会漏掉旧调用。
    - 主图消息里指向该子 agent 的工具调用、工具结果、相关父子图指令状态，以及
      已存在的同名子图数据，都算「用过」。
    - 缺主图、checkpoint 无法反序列化或消息形状异常时不能证明「未用过」→ ``None``。
    - 初始 checkpoint 可能还没有 messages 通道（例如只有 ``__start__``），按空消息处理。
    """
    wanted = {str(name) for name in (names or []) if str(name)}
    tool_map = {
        str(tool_name): str(agent_name)
        for tool_name, agent_name in (tool_name_to_agent or {}).items()
        if str(tool_name) and str(agent_name)
    }
    if not wanted:
        return set()
    if not isinstance(payload, dict):
        return None
    namespaces = payload.get("namespaces")
    if not isinstance(namespaces, dict):
        return None

    used: set[str] = set()
    # 只要还保存着该子 agent 的子图 checkpoint，即使没有找到主图工具调用，也不能
    # 在接收配置里省掉它，否则这份已有历史会没有对应节点/状态通道可读。
    for ns, item in namespaces.items():
        ns_name = str(ns)
        if ns_name in wanted and _entries_of(item):
            used.add(ns_name)

    entries = _entries_of(namespaces.get(""))
    if not entries:
        return None
    state_dict_channels = (
        "instructions_for_subagents",
        "instructions_ids",
        "subagents_reports_submit",
    )
    for entry in entries:
        try:
            checkpoint = serde.loads_typed(
                (
                    str(entry.get("checkpoint_type") or ""),
                    _b64d(entry.get("checkpoint")),
                )
            )
        except Exception:  # noqa: BLE001 — 读不明白就不能当作「没调用过」
            return None
        if not isinstance(checkpoint, dict):
            return None
        values = checkpoint.get("channel_values")
        if not isinstance(values, dict):
            return None
        messages = values.get("messages")
        if messages is not None and not isinstance(messages, list):
            return None
        for message in messages or []:
            tool_calls = _field(message, "tool_calls")
            if isinstance(tool_calls, list):
                for call in tool_calls:
                    name = _field(call, "name")
                    if isinstance(name, str) and name in wanted:
                        used.add(name)
                    elif isinstance(name, str) and tool_map.get(name) in wanted:
                        used.add(tool_map[name])
            if _field(message, "type") == "tool":
                name = _field(message, "name")
                if isinstance(name, str) and name in wanted:
                    used.add(name)
                elif isinstance(name, str) and tool_map.get(name) in wanted:
                    used.add(tool_map[name])
        for channel in state_dict_channels:
            mapping = values.get(channel)
            if isinstance(mapping, dict):
                for name in mapping:
                    if isinstance(name, str) and name in wanted:
                        used.add(name)
    return used


async def write_thread(saver: Any, thread_id: str, payload: dict) -> list[str]:
    """把 `read_thread` 的结果写进 ``thread_id`` 这个会话。

    按 checkpoint_id 升序逐条写，并把 ``parent_checkpoint_id`` 还原成真实的父子链；
    每条 checkpoint 的 pending writes 用 ``aput_writes`` 挂回它自己那一份。

    返回成功写入的 namespace 列表（主图为 ``""``）。写入前不清理目标会话：
    调用方必须保证 ``thread_id`` 是**新会话名**（导入时会先算出不冲突的名字）。
    """
    written: list[str] = []
    for ns, item in (payload.get("namespaces") or {}).items():
        entries = _entries_of(item)
        entries.sort(key=lambda e: str(e.get("checkpoint_id") or ""))
        if not entries:
            continue
        ok_any = False
        for entry in entries:
            try:
                checkpoint = serde.loads_typed(
                    (
                        str(entry.get("checkpoint_type") or ""),
                        _b64d(entry.get("checkpoint")),
                    )
                )
            except Exception:  # noqa: BLE001
                logger.exception(
                    "反序列化会话 checkpoint 失败（thread=%s ns=%s）", thread_id, ns
                )
                continue
            if not isinstance(checkpoint, dict):  # 兜底：坏数据直接跳过
                continue
            metadata = entry.get("metadata") or {}
            # new_versions 决定哪些通道要落 blob（PG 版按它写 checkpoint_blobs）；
            # 用 checkpoint 自带的 channel_versions 即可完整还原。
            new_versions = dict(checkpoint.get("channel_versions") or {})
            config: dict[str, Any] = {
                "configurable": {"thread_id": thread_id, "checkpoint_ns": ns}
            }
            parent = entry.get("parent_checkpoint_id")
            if parent:
                # aput 用 configurable.checkpoint_id 当 parent_checkpoint_id
                config["configurable"]["checkpoint_id"] = str(parent)
            try:
                await saver.aput(config, checkpoint, metadata, new_versions)
            except Exception:  # noqa: BLE001
                logger.exception(
                    "写入会话 checkpoint 失败（thread=%s ns=%s id=%s）",
                    thread_id,
                    ns,
                    checkpoint.get("id"),
                )
                continue
            ok_any = True

            # pending writes 属于「运行到一半的残留」，有就还原、失败不影响主体。
            by_task: dict[str, list[tuple[str, Any]]] = {}
            for w in entry.get("pending_writes") or []:
                try:
                    value = serde.loads_typed(
                        (str(w.get("type") or ""), _b64d(w.get("value")))
                    )
                except Exception:  # noqa: BLE001
                    continue
                by_task.setdefault(str(w.get("task_id") or ""), []).append(
                    (str(w.get("channel") or ""), value)
                )
            if by_task:
                wconfig = {
                    "configurable": {
                        "thread_id": thread_id,
                        "checkpoint_ns": ns,
                        "checkpoint_id": str(checkpoint.get("id") or ""),
                    }
                }
                for task_id, writes in by_task.items():
                    try:
                        await saver.aput_writes(wconfig, writes, task_id)
                    except Exception:  # noqa: BLE001
                        logger.exception(
                            "写入会话 pending writes 失败（thread=%s ns=%s task=%s）",
                            thread_id,
                            ns,
                            task_id,
                        )
        if ok_any:
            written.append(ns)
    return written


def count_checkpoints(payload: dict) -> int:
    """整份 payload 里 checkpoint 的总条数（导出清单 / 导入向导展示用）。"""
    total = 0
    for item in (payload.get("namespaces") or {}).values():
        total += len(_entries_of(item))
    return total


def count_messages(payload: dict) -> int:
    """主图**最新** checkpoint 里的消息条数（用于导出清单 / 导入结果展示）。"""
    entry = _latest_entry((payload.get("namespaces") or {}).get(""))
    if not entry:
        return 0
    try:
        checkpoint = serde.loads_typed(
            (str(entry.get("checkpoint_type") or ""), _b64d(entry.get("checkpoint")))
        )
    except Exception:  # noqa: BLE001
        return 0
    values = checkpoint.get("channel_values") or {} if isinstance(checkpoint, dict) else {}
    msgs = values.get("messages")
    if isinstance(msgs, list):
        return len(msgs)
    # 主图消息键固定是 messages；找不到时退回第一个 list 通道
    for value in values.values():
        if isinstance(value, list):
            return len(value)
    return 0
