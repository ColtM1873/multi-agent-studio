"""会话显示名的纯规则（ID145）。

显示名从"前端 localStorage 字典"下沉到后端 ``thread_meta.display_name`` 后，
重命名 / 新建 / 导入 / 旧字典迁移共用这一份判定（纯函数，便于离线断言）：

- 有效显示名 ``D(t) = display_name or thread_id``；
- 同一 multi-agent 内有效显示名唯一（沿用大小写敏感）；
- 允许显示名等于**另一个会话的 thread_id**，只要那个会话自己显示的是别的名字
  （即前端旧字典合法的 ``{A:B, B:D}`` 交叉）；因此冲突判断只收集"有效显示名"，
  不能把所有 ``thread_id`` 都当占用；
- 导入时本机已有显示名优先，导入方冲突时加 `` (导入)`` / `` (导入 2)`` 后缀。

数据库读写分别在 ``app/services/threads.py``（PG）与
``lite/app/sqlite_store.py``（Lite SQLite）。
"""

from __future__ import annotations

import asyncio
import json

MAX_DISPLAY_NAME_LEN = 80
IMPORT_SUFFIX = " (导入)"

# 每个 agent 一把异步锁：重命名 / 新建 / 导入的名称判定与写入串行。
# 单实例本机应用，进程内锁足够。
_AGENT_NAME_LOCKS: dict[str, asyncio.Lock] = {}


def agent_name_lock(agent_id: str) -> asyncio.Lock:
    key = str(agent_id or "")
    lock = _AGENT_NAME_LOCKS.get(key)
    if lock is None:
        lock = asyncio.Lock()
        _AGENT_NAME_LOCKS[key] = lock
    return lock


def effective_display_name(thread: dict) -> str:
    """该会话当前对外显示的名字。``display_name`` 可能已是有效值或为空。"""
    return str(thread.get("display_name") or thread.get("thread_id") or "")


def normalize_for_storage(thread_id: str, raw: object) -> str | None:
    """计算写进 ``thread_meta.display_name`` 的值；``None`` 表示不设自定义名。

    - ``None`` / 空串 / 仅空白 → 不设；
    - 与 ``thread_id`` 相同 → 不设（等价于回退实际名）；
    - 其他 → 原样（仅 trim），**不做长度截断**（老数据允许超过新输入上限）。
    """
    if raw is None:
        return None
    text = str(raw).strip()
    if not text or text == str(thread_id or ""):
        return None
    return text


def _has_control_char(text: str) -> bool:
    return any(ch in "\r\n\t" or ord(ch) < 32 or ord(ch) == 127 for ch in text)


def validate_new_display_name(raw: object) -> tuple[str, str]:
    """用户新输入的显示名校验；返回 ``(code, message)``，合法时均为空串。"""
    text = str(raw if raw is not None else "").strip()
    if not text:
        return "display_name_empty", "会话显示名称不能为空"
    if _has_control_char(text):
        return "display_name_invalid_char", "会话显示名称不能包含换行或控制字符"
    if len(text) > MAX_DISPLAY_NAME_LEN:
        return (
            "display_name_too_long",
            f"会话显示名称不能超过 {MAX_DISPLAY_NAME_LEN} 个字符",
        )
    return "", ""


def sanitize_import_display_name(raw: object) -> str | None:
    """归档里的显示名视为不可信输入：只接受字符串、清控制字符、trim、截到上限。

    返回 ``None`` 表示归档未带有效显示名（调用方按 ``thread_id`` 处理）。
    """
    if not isinstance(raw, str):
        return None
    text = "".join(
        " " if (ch in "\r\n\t" or ord(ch) < 32 or ord(ch) == 127) else ch
        for ch in raw
    )
    text = text[:MAX_DISPLAY_NAME_LEN].strip()
    return text or None


def rename_conflict(
    threads: list[dict], thread_id: str, new_name: str
) -> dict | None:
    """重命名冲突：只查"其它会话的有效显示名"。

    允许新名字等于另一个会话的 ``thread_id``（只要那个会话显示的不是它自己）。
    """
    tid = str(thread_id or "")
    for thread in threads or []:
        other = str(thread.get("thread_id") or "")
        if other == tid:
            continue
        if effective_display_name(thread) == new_name:
            return {
                "actual_name": other,
                "actual_display_name": effective_display_name(thread),
            }
    return None


def create_conflict(threads: list[dict], name: str) -> dict:
    """新建会话时的冲突信息（调用方按有无冲突决定是否拒绝）。"""
    actual = next(
        (t for t in (threads or []) if str(t.get("thread_id") or "") == name), None
    )
    owner = next(
        (
            t
            for t in (threads or [])
            if str(t.get("thread_id") or "") != name
            and effective_display_name(t) == name
        ),
        None,
    )
    return {
        "actual_taken": actual is not None,
        "actual_display_name": effective_display_name(actual) if actual else "",
        "display_name_taken": owner is not None,
        "owner_thread_id": str(owner.get("thread_id") or "") if owner else "",
    }


def create_conflict_message(name: str, conflict: dict) -> str:
    """新建冲突的中文人话（与旧前端文案一致；接口的 detail 兜底用）。"""
    reasons: list[str] = []
    if conflict.get("actual_taken"):
        shown = str(conflict.get("actual_display_name") or name)
        if shown == name:
            reasons.append(
                f"名称「{name}」已经是一个已有会话的实际名称（后端 thread 名），"
                f"那个会话现在也显示为「{name}」。"
            )
        else:
            reasons.append(
                f"名称「{name}」已经是一个已有会话的实际名称（后端 thread 名），"
                f"那个会话现在显示为「{shown}」。"
            )
    if conflict.get("display_name_taken"):
        reasons.append(
            f"名称「{name}」已经被另一个会话用作显示名称，"
            f"它对应的实际名称是「{conflict.get('owner_thread_id') or ''}」。"
        )
    return "\n".join("· " + reason for reason in reasons)


def rename_conflict_message(name: str, conflict: dict) -> str:
    return (
        f"命名冲突：显示名称「{name}」已经被另一个会话占用"
        f"（那个会话的实际名称是「{conflict.get('actual_name') or ''}」）。"
    )


def assign_import_display_names(
    target_threads: list[dict], items: list[dict]
) -> list[dict]:
    """给导入会话分配最终显示名（ID145 §7.3 的两遍算法）。

    ``target_threads``：目标库**导入前**的会话（每项至少 ``thread_id`` /
    ``display_name``，有效显示名已计算或可回退）；**不要**把本次新导入的会话
    放进来（它们正在分配名字）。

    ``items``：按归档顺序，每项 ``{"thread_id": 新实际名, "display_name": 归档字段}``；
    ``display_name`` 缺省/``None`` 表示旧归档（未带显示名）→ 期望显示名 = 新实际名。

    返回每项：``thread_id`` / ``source_display_name`` / ``display_name``（最终
    有效显示名）/ ``display_name_renamed`` / ``stored_display_name``（写库值，
    等于实际名时为 ``None``）。
    """
    claimed: set[str] = {effective_display_name(t) for t in (target_threads or [])}
    desired: list[str] = []
    for item in items:
        tid = str(item.get("thread_id") or "")
        clean = sanitize_import_display_name(item.get("display_name"))
        desired.append(clean or tid)

    assigned: list[str | None] = [None] * len(items)

    # 第一遍：不与目标/先前期望名冲突的期望名全部保留（按归档顺序）。
    for i, name in enumerate(desired):
        if name and name not in claimed:
            assigned[i] = name
            claimed.add(name)

    # 第二遍：其余加后缀。pending 保护尚未分配会话的期望名不被后缀抢走
    # （第一遍已把不冲突的期望名标记为已占用，这里是兜底/显式表达）。
    pending = {desired[i] for i in range(len(items)) if assigned[i] is None}
    for i, base in enumerate(desired):
        if assigned[i] is not None:
            continue
        pending.discard(base)
        number = 1
        while True:
            suffix = IMPORT_SUFFIX if number == 1 else f" (导入 {number})"
            room = MAX_DISPLAY_NAME_LEN - len(suffix)
            prefix = base
            if room > 0 and len(prefix) > room:
                prefix = prefix[:room].rstrip()
            if not prefix:
                prefix = base[: max(1, room)]
            candidate = prefix + suffix
            if candidate not in claimed and candidate not in pending:
                break
            number += 1
        assigned[i] = candidate
        claimed.add(candidate)

    out: list[dict] = []
    for i, item in enumerate(items):
        tid = str(item.get("thread_id") or "")
        final = assigned[i] or tid
        raw = item.get("display_name")
        out.append(
            {
                "thread_id": tid,
                "source_display_name": str(raw) if raw is not None else "",
                "display_name": final,
                "display_name_renamed": final != desired[i],
                "stored_display_name": None if final == tid else final,
            }
        )
    return out


def parse_legacy_alias_map(raw: object) -> dict:
    """解析旧 ``thread_alias_<agentId>`` 的 JSON 字符串；坏数据返回空 dict。"""
    if isinstance(raw, dict):
        return raw
    if not isinstance(raw, str):
        return {}
    try:
        data = json.loads(raw)
    except Exception:  # noqa: BLE001 — 坏数据不该让整个列表失败
        return {}
    return data if isinstance(data, dict) else {}


def migrate_legacy_aliases(threads: list[dict], raw_map: object) -> list[dict]:
    """把旧前端映射按现行剪枝规则换算成要写入的 ``{thread_id, display_name}``。

    规则与旧 ``pruneThreadAliasMap`` 一致：

    1. 值指向的会话不存在 → 丢弃；
    2. 同一个实际名有多条显示名 → 只留第一条；
    3. 显示名撞「另一个**未被改名**会话的实际名」→ 丢弃（否则会出现两条同名）；
    4. ``{A:A}`` 等价于无自定义名，不写；但它的值仍算"已改名"集合的成员
       （与旧剪枝一致，避免误杀 ``{A:B, B:D}``）。
    """
    if not isinstance(raw_map, dict):
        return []
    clean: dict[str, str] = {}
    for disp, act in raw_map.items():
        name = str(disp or "")
        value = "" if act is None else str(act)
        if not name or not value:
            continue
        clean[name] = value

    ids = {str(t.get("thread_id") or "") for t in (threads or [])}
    aliased = set(clean.values())
    seen: set[str] = set()
    out: list[dict] = []
    for disp, act in clean.items():
        if act not in ids or act in seen:
            continue
        if disp != act and disp in ids and disp not in aliased:
            continue
        seen.add(act)
        if disp != act:
            out.append({"thread_id": act, "display_name": disp})
    return out
