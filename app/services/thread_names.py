"""会话显示名：后端维护的薄字典（独立本地 JSON，不进 checkpoint 数据库）。

显示名是纯展示层映射，每个 multi-agent 一份 ``{显示名: thread_id}``：

- 有效显示名 = 字典里登记的名字；没登记时回退为 ``thread_id``；
- 显示名唯一、``thread_id`` 唯一，但键与值允许交叉
  （例如 ``{"A": "B", "B": "D"}`` 合法）；
- 重命名只改显示名，不改 ``thread_id``、消息历史或 ``thread_meta``。

本文件只负责字典本体、冲突规则与旧字典迁移；读取线程列表、导入导出
等编排分别位于 ``ChatManager`` / ``app/api/session_transfer.py``。
"""

from __future__ import annotations

import json
import logging
import os
import threading
from pathlib import Path

logger = logging.getLogger(__name__)

THREAD_NAMES_FILE_NAME = "thread_display_names.json"
FILE_VERSION = 1
LEGACY_PREF_PREFIX = "thread_alias_"
MAX_DISPLAY_NAME_LEN = 80
IMPORT_SUFFIX = " (导入)"


class ThreadNameError(ValueError):
    """可直接给接口/调用方展示的显示名规则错误。"""

    def __init__(self, message: str, status_code: int = 400):
        super().__init__(message)
        self.status_code = status_code


# ---------------------------------------------------------------------------
# 持久化：configs/thread_display_names.json
# ---------------------------------------------------------------------------
class ThreadNameStore:
    """后端拥有的显示名字典，落盘在 configs/thread_display_names.json。

    数据形如 ``{"version": 1, "agents": {"<agent_id>": {"显示名": "thread_id"}}}``。
    与 ``ui_prefs.json`` 分开：后者是通用的不透明界面偏好字符串表，不解析字典语义。
    """

    def __init__(self, config_dir: Path | str):
        self._dir = Path(config_dir)
        self._path = self._dir / THREAD_NAMES_FILE_NAME
        self._lock = threading.RLock()
        self._agents: dict[str, dict[str, str]] = self._load()

    def _load(self) -> dict[str, dict[str, str]]:
        if not self._path.exists():
            return {}
        try:
            data = json.loads(self._path.read_text(encoding="utf-8"))
        except Exception:  # noqa: BLE001
            logger.exception("会话显示名字典损坏，暂时按空字典处理：%s", self._path)
            return {}
        if not isinstance(data, dict):
            return {}
        agents = data.get("agents")
        if not isinstance(agents, dict):
            return {}
        out: dict[str, dict[str, str]] = {}
        for agent_id, mapping in agents.items():
            if not isinstance(mapping, dict):
                continue
            clean = {}
            for display, thread_id in mapping.items():
                if display is None or thread_id is None:
                    continue
                disp = str(display)
                tid = str(thread_id)
                if disp and tid:
                    clean[disp] = tid
            out[str(agent_id)] = clean
        return out

    def _persist_locked(self) -> None:
        self._dir.mkdir(parents=True, exist_ok=True)
        payload = {"version": FILE_VERSION, "agents": self._agents}
        tmp = self._path.with_name(self._path.name + ".tmp")
        tmp.write_text(
            json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8"
        )
        os.replace(tmp, self._path)

    def reload(self) -> None:
        with self._lock:
            self._agents = self._load()

    def get(self, agent_id: str) -> dict[str, str]:
        with self._lock:
            return dict(self._agents.get(str(agent_id)) or {})

    def set_agent(self, agent_id: str, mapping: dict[str, str]) -> None:
        agent_key = str(agent_id)
        clean = clean_mapping(mapping)
        with self._lock:
            if self._agents.get(agent_key, {}) == clean:
                return
            if clean:
                self._agents[agent_key] = clean
            else:
                self._agents.pop(agent_key, None)
            self._persist_locked()

    def remove_agent(self, agent_id: str) -> bool:
        with self._lock:
            changed = self._agents.pop(str(agent_id), None) is not None
            if changed:
                self._persist_locked()
            return changed

    def remove_thread(self, agent_id: str, thread_id: str) -> bool:
        """会话删除后释放它的显示名。"""
        tid = str(thread_id or "")
        with self._lock:
            old = self._agents.get(str(agent_id)) or {}
            new = {disp: act for disp, act in old.items() if str(act) != tid}
            if len(new) == len(old):
                return False
            if new:
                self._agents[str(agent_id)] = new
            else:
                self._agents.pop(str(agent_id), None)
            self._persist_locked()
            return True

    def rename_agent(self, old_agent_id: str, new_agent_id: str) -> bool:
        """身份迁移（agent_id 改名）时把整份字典跟着搬过去。"""
        old_id = str(old_agent_id)
        new_id = str(new_agent_id)
        if old_id == new_id:
            return False
        with self._lock:
            old_map = self._agents.pop(old_id, None)
            if old_map is None:
                return False
            existing = self._agents.get(new_id)
            if not existing:
                self._agents[new_id] = dict(old_map)
            else:
                merged = dict(existing)
                used_ids = set(merged.values())
                for disp, tid in old_map.items():
                    if disp in merged or tid in used_ids:
                        continue
                    merged[disp] = tid
                    used_ids.add(tid)
                self._agents[new_id] = clean_mapping(merged)
            self._persist_locked()
            return True

    def effective_name(self, agent_id: str, thread_id: str) -> str:
        with self._lock:
            mapping = dict(self._agents.get(str(agent_id)) or {})
        return effective_display_name(mapping, thread_id)


# ---------------------------------------------------------------------------
# 字典规整与展示
# ---------------------------------------------------------------------------
def clean_mapping(
    mapping: object, live_ids: set[str] | None = None
) -> dict[str, str]:
    """规整 ``{显示名: thread_id}``，保留合法的键值交叉。

    - 丢空键/空值；
    - 同一个 ``thread_id`` 只保留第一条显示名；
    - 显示名等于自己的 ``thread_id`` 视为没有自定义名（不存）；
    - 给了 ``live_ids`` 时丢指向不存在会话的条目；
    - 显示名撞「另一个**未被改名**会话的实际名」时丢弃——否则列表会出现两条
      同名会话。反过来，``{"A": "B", "B": "D"}`` 这种键值交叉必须保留：
      ``B`` 虽然是会话 B 的 thread_id，但会话 B 已改名显示为 A，并不占用显示名 B。
    """
    if not isinstance(mapping, dict):
        return {}
    out: dict[str, str] = {}
    seen_ids: set[str] = set()
    for raw_display, raw_thread_id in mapping.items():
        if raw_display is None or raw_thread_id is None:
            continue
        disp = str(raw_display)
        tid = str(raw_thread_id)
        if not disp or not tid or disp == tid:
            continue
        if live_ids is not None and tid not in live_ids:
            continue
        if tid in seen_ids or disp in out:
            continue
        out[disp] = tid
        seen_ids.add(tid)

    if live_ids is None:
        return out

    # 删掉某些条目后，本来“已改名”的会话可能变回未改名，冲突条件会变化；
    # 反复清理到稳定，保证有效显示名互不重复。
    while True:
        aliased_ids = set(out.values())
        drop = [
            disp
            for disp in out
            if disp in live_ids and disp not in aliased_ids
        ]
        if not drop:
            break
        for disp in drop:
            out.pop(disp, None)
    return out


def attach_display_names(
    threads: list[dict], mapping: dict[str, str]
) -> list[dict]:
    """给线程列表的每一项补有效 ``display_name``（没登记就是 thread_id）。"""
    by_thread: dict[str, str] = {}
    for disp, tid in (mapping or {}).items():
        by_thread.setdefault(str(tid), str(disp))
    result: list[dict] = []
    for thread in threads or []:
        item = dict(thread)
        tid = str(item.get("thread_id") or "")
        item["display_name"] = by_thread.get(tid) or tid
        result.append(item)
    return result


def effective_display_name(mapping: dict[str, str], thread_id: str) -> str:
    tid = str(thread_id or "")
    for disp, actual in (mapping or {}).items():
        if str(actual) == tid:
            return str(disp)
    return tid


# ---------------------------------------------------------------------------
# 新建 / 重命名 的命名校验
# ---------------------------------------------------------------------------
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


def prepare_import_display_name(raw: object) -> tuple[str | None, str]:
    """归档里的显示名当作不可信输入；返回 ``(可用名字或 None, warning)``。

    没带字段、空串、非字符串、含控制字符 → 视为没有有效显示名，由调用方回退到
    导入后的实际 ``thread_id``。不截断超长名字（老名字可能本来就超过输入框上限）。
    """
    if raw is None:
        return None, ""
    if not isinstance(raw, str):
        return None, "显示名不是字符串，已使用导入后的实际名称"
    text = raw.strip()
    if not text:
        return None, "显示名为空，已使用导入后的实际名称"
    if _has_control_char(text):
        return None, "显示名包含控制字符，已使用导入后的实际名称"
    return text, ""


def rename_conflict(
    threads: list[dict], thread_id: str, new_name: str
) -> dict | None:
    """重命名冲突：只查其它会话的**有效显示名**（不是所有 thread_id）。"""
    tid = str(thread_id or "")
    for thread in threads or []:
        other = str(thread.get("thread_id") or "")
        if other == tid:
            continue
        shown = str(thread.get("display_name") or other)
        if shown == new_name:
            return {"actual_name": other, "actual_display_name": shown}
    return None


def rename_conflict_message(name: str, conflict: dict) -> str:
    return (
        f"命名冲突：显示名称「{name}」已经被另一个会话占用"
        f"（那个会话的实际名称是「{conflict.get('actual_name') or ''}」）。"
    )


def create_conflict(threads: list[dict], name: str) -> dict:
    """新建会话的冲突信息：实际名维度 + 有效显示名维度。"""
    actual = next(
        (t for t in (threads or []) if str(t.get("thread_id") or "") == name),
        None,
    )
    owner = next(
        (
            t
            for t in (threads or [])
            if str(t.get("thread_id") or "") != name
            and str(t.get("display_name") or t.get("thread_id") or "") == name
        ),
        None,
    )
    return {
        "actual_taken": actual is not None,
        "actual_display_name": str(
            (actual or {}).get("display_name") or (actual or {}).get("thread_id") or ""
        ),
        "display_name_taken": owner is not None,
        "owner_thread_id": str((owner or {}).get("thread_id") or ""),
    }


def create_conflict_message(name: str, conflict: dict) -> str:
    """新建冲突的中文人话（沿用旧前端文案）。"""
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


# ---------------------------------------------------------------------------
# 导入时的显示名分配（两遍算法）
# ---------------------------------------------------------------------------
def assign_import_display_names(
    target_threads: list[dict], items: list[dict]
) -> list[dict]:
    """为导入会话分配最终显示名。

    ``target_threads``：目标库**导入前**的会话（每项至少 ``thread_id`` /
    ``display_name``）。``items``：按归档顺序，每项 ``{"thread_id": 新实际名,
    "display_name": 归档字段}``；归档缺字段/空/畸形 → 期望显示名 = 新实际名。

    规则：本机已有有效显示名一个都不动；第一遍保留全部不冲突的期望名；
    冲突者第二遍加 `` (导入)`` / `` (导入 N)`` 后缀，且后缀不能抢走其它尚未
    分配会话的期望名。``thread_id`` 冲突与本函数无关，由调用方先独立处理。
    """
    claimed: set[str] = {
        str(t.get("display_name") or t.get("thread_id") or "")
        for t in (target_threads or [])
    }
    claimed.discard("")
    desired: list[str] = []
    source_names: list[str] = []
    warnings: list[str] = []
    for item in items:
        tid = str(item.get("thread_id") or "")
        raw = item.get("display_name")
        clean, warning = prepare_import_display_name(raw)
        desired.append(clean or tid)
        source_names.append(raw if isinstance(raw, str) else "")
        warnings.append(warning)

    assigned: list[str | None] = [None] * len(items)
    for i, name in enumerate(desired):
        if name and name not in claimed:
            assigned[i] = name
            claimed.add(name)

    pending = {desired[i] for i in range(len(items)) if assigned[i] is None}
    for i, base in enumerate(desired):
        if assigned[i] is not None:
            continue
        pending.discard(base)
        number = 1
        while True:
            suffix = IMPORT_SUFFIX if number == 1 else f" (导入 {number})"
            candidate = base + suffix
            if candidate not in claimed and candidate not in pending:
                break
            number += 1
        assigned[i] = candidate
        claimed.add(candidate)

    out: list[dict] = []
    for i, item in enumerate(items):
        tid = str(item.get("thread_id") or "")
        final = assigned[i] or tid
        out.append(
            {
                "thread_id": tid,
                "source_display_name": source_names[i],
                "display_name": final,
                "display_name_renamed": final != desired[i],
                "display_name_warning": warnings[i],
            }
        )
    return out


# ---------------------------------------------------------------------------
# 旧版前端字典迁移（ui_prefs.json 的 thread_alias_<agentId>）
# ---------------------------------------------------------------------------
def parse_legacy_alias_map(raw: object) -> dict:
    if isinstance(raw, dict):
        return raw
    if not isinstance(raw, str):
        return {}
    try:
        data = json.loads(raw)
    except Exception:  # noqa: BLE001 — 坏数据不该让迁移整体失败
        return {}
    return data if isinstance(data, dict) else {}


def migrate_legacy_ui_prefs(store: ThreadNameStore, ui_prefs_store) -> int:
    """把 ``thread_alias_<agentId>`` 旧字典搬进后端薄字典，成功后删旧键。

    返回处理成功的 agent 数量。已有后端条目优先，不覆盖新数据；失败的键保留，
    下次启动可重试。
    """
    try:
        prefs = ui_prefs_store.all()
    except Exception:  # noqa: BLE001
        logger.exception("读取旧会话显示名字典失败")
        return 0
    keys = sorted(
        key
        for key in (prefs or {})
        if isinstance(key, str) and key.startswith(LEGACY_PREF_PREFIX)
    )
    handled: list[str] = []
    for key in keys:
        agent_id = key[len(LEGACY_PREF_PREFIX):]
        if not agent_id:
            continue
        try:
            raw_map = parse_legacy_alias_map(prefs.get(key))
            legacy_clean = clean_mapping(raw_map)
            existing = store.get(agent_id)
            merged = dict(existing)
            used_ids = set(merged.values())
            for disp, tid in legacy_clean.items():
                if disp in merged or tid in used_ids:
                    continue
                merged[disp] = tid
                used_ids.add(tid)
            merged = clean_mapping(merged)
            if merged != existing:
                store.set_agent(agent_id, merged)
        except Exception:  # noqa: BLE001 — 保留旧键，下次启动再试
            logger.exception("迁移旧会话显示名字典失败 (agent=%s)", agent_id)
            continue
        handled.append(key)
    if handled:
        try:
            ui_prefs_store.apply({key: None for key in handled})
        except Exception:  # noqa: BLE001
            logger.exception("清理已迁移的旧会话显示名字典失败")
    return len(handled)


def migrate_agent_key_file(config_dir: Path | str, old: str, new: str) -> bool:
    """供 identity_migration 调用：agent_id 改名时同步搬显示名字典。"""
    if old == new:
        return False
    path = Path(config_dir) / THREAD_NAMES_FILE_NAME
    if not path.exists():
        return False
    store = ThreadNameStore(config_dir)
    return store.rename_agent(old, new)
