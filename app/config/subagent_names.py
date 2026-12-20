"""子 Agent 的显示名称 / 模型调用名规则与主 Agent 保留工具名。

名称继续用作子图节点名、checkpoint namespace 和展示文案。只有名称不能直接
作为模型工具名时，才另存一个调用名；名称本身合规时直接把它交给
``make_sub_agent_tool``，不会生成或保存第二份“调用名”。
"""

from __future__ import annotations

import re
from typing import Any, Iterable

from app.config.models import MultiAgentConfig, SubAgentConfig


# 各内置提供商限制的严格交集：
# - OpenAI / Anthropic：a-z、A-Z、0-9、下划线、短横线，最长 64；
# - Gemini：还必须以字母或下划线开头。
# 允许字符取交集、禁止项取并集，因此不采用仅某一家允许的点号等字符。
TOOL_NAME_MAX_LEN = 64
TOOL_NAME_RE = re.compile(r"^[A-Za-z_][A-Za-z0-9_-]{0,63}$")

# 主 Agent 没有 MCP，工具集固定。这里列的是所有可能被主 Agent bind_tools
# 的内置工具名全集（即使对应功能开关当前关闭，也按保留字处理）。
MAIN_RESERVED_TOOL_NAMES = frozenset(
    {
        # 记忆工具
        "read_memory",
        "write_memory",
        # 文件工具
        "read_file",
        "write_file",
        "edit_file",
        "list_directory",
        "copy_file",
        "move_file",
        "file_delete",
        "file_search",
        # 浏览器接管工具
        "tool_01_click",
        "tool_02_type_in_content",
        "tool_03_scroll",
        "tool_04_drag",
        "tool_05_type_in_select",
        "tool_06_interact_sequence",
        "tool_07_searchable_dropdown",
        "tool_08_click_dropdown",
        "tool_10_get_full_viewport",
        "tool_20_list_tabs",
        "tool_21_switch_tab",
        "tool_30_go_back",
        "tool_31_refresh",
        "tool_32_close_tab",
        "tool_33_navigate",
        "tool_40_return_urls_of_opened_tags",
    }
)
_RESERVED_FOLDED = frozenset(name.casefold() for name in MAIN_RESERVED_TOOL_NAMES)
_ASCII_LOWER_TABLE = str.maketrans("ABCDEFGHIJKLMNOPQRSTUVWXYZ", "abcdefghijklmnopqrstuvwxyz")


class SubagentNameError(ValueError):
    """子 Agent 名称 / 调用名不符合保存约束；消息可直接展示给用户。"""


def normalize_subagent_name(value: Any) -> str:
    return str(value or "").strip()


def fold_subagent_name(value: Any) -> str:
    """互斥池比较口径：去首尾空白，仅英文字母 A-Z 转小写（与前端一致）。"""
    return normalize_subagent_name(value).translate(_ASCII_LOWER_TABLE)


def is_valid_tool_name(value: str) -> bool:
    """是否符合所有支持提供商的公共安全工具名规则。"""
    return bool(TOOL_NAME_RE.fullmatch(str(value or "")))


def is_reserved_main_tool_name(value: str) -> bool:
    return fold_subagent_name(value) in _RESERVED_FOLDED


def name_is_direct_tool_name(name: str) -> bool:
    """显示名称是否可直接作为模型工具名（只看格式，不含保留字/互斥检查）。"""
    return is_valid_tool_name(name)


def subagent_tool_name(spec: SubAgentConfig) -> str:
    """实际交给主 Agent 的工具名。

    合规名称直接返回 name；只有不合规名称才读取显式 call_name。这里不会给
    合规名称自动填一个 call_name，也不会往互斥池添加第二条记录。
    """
    name = normalize_subagent_name(spec.name)
    if name_is_direct_tool_name(name):
        return name
    return normalize_subagent_name(getattr(spec, "call_name", ""))


def subagent_tool_display_names(config: MultiAgentConfig | Iterable[SubAgentConfig]) -> dict[str, str]:
    """实际工具名 → 用户可见名称，供流式事件和历史渲染使用。"""
    subs = config.sub_agents if isinstance(config, MultiAgentConfig) else config
    return {
        subagent_tool_name(sub): normalize_subagent_name(sub.name)
        for sub in subs
        if subagent_tool_name(sub)
    }


def canonicalize_subagent_names(config: MultiAgentConfig) -> None:
    """去首尾空白；合规名称不保存调用名（忽略旧值/多余提交值）。"""
    for sub in config.sub_agents:
        sub.name = normalize_subagent_name(sub.name)
        sub.call_name = normalize_subagent_name(sub.call_name) or None
        if sub.name and name_is_direct_tool_name(sub.name):
            sub.call_name = None


def _pool_entries(config: MultiAgentConfig) -> list[tuple[str, int, str, str]]:
    """返回真实的互斥池条目：(规范值, 行下标, 字段, 原值)。

    合规名称只贡献一条（同时就是模型工具名），绝不再复制一份 call_name；
    不合规名称贡献名称本身，以及非空时显式填写的调用名。
    """
    entries: list[tuple[str, int, str, str]] = []
    for index, sub in enumerate(config.sub_agents):
        name = normalize_subagent_name(sub.name)
        if name:
            entries.append((fold_subagent_name(name), index, "name", name))
        if name and not name_is_direct_tool_name(name):
            call_name = normalize_subagent_name(sub.call_name)
            if call_name:
                entries.append((fold_subagent_name(call_name), index, "call_name", call_name))
    return entries


def validate_subagent_names(config: MultiAgentConfig) -> None:
    """校验所有名称 / 调用名、统一互斥池和主 Agent 保留字。

    只做校验，不修改配置；调用方应先 ``canonicalize_subagent_names``。
    """
    subs = config.sub_agents
    errors: list[str] = []
    for index, sub in enumerate(subs, start=1):
        name = normalize_subagent_name(sub.name)
        if not name:
            errors.append(f"第 {index} 个子 Agent 的名称不能为空。")
            continue
        if is_reserved_main_tool_name(name):
            errors.append(
                f"子 Agent 名称「{name}」是主 Agent 的保留工具名，请修改名称。"
            )
        direct = name_is_direct_tool_name(name)
        raw_call = normalize_subagent_name(sub.call_name)
        if not direct:
            if not raw_call:
                errors.append(
                    f"子 Agent「{name}」的名称不能直接用作模型工具名，请填写调用名："
                    "调用名必须以英文字母或下划线开头，只能包含英文字母、数字、下划线和短横线，"
                    "最多 64 个字符。"
                )
            elif not is_valid_tool_name(raw_call):
                errors.append(
                    f"子 Agent「{name}」的调用名「{raw_call}」不符合规范："
                    "必须以英文字母或下划线开头，只能包含英文字母、数字、下划线和短横线，"
                    "最多 64 个字符。"
                )
            elif is_reserved_main_tool_name(raw_call):
                errors.append(
                    f"子 Agent「{name}」的调用名「{raw_call}」是主 Agent 的保留工具名，不能使用。"
                )
        elif raw_call:
            # canonicalize 之后正常不会到这里；直接调用校验函数时也不允许保留
            # “合规 name + 额外 call_name”的二重身份。
            errors.append(
                f"子 Agent「{name}」的名称已可直接用作模型工具名，不应另存调用名。"
            )

    by_value: dict[str, list[tuple[int, str, str]]] = {}
    for folded, index, field, original in _pool_entries(config):
        by_value.setdefault(folded, []).append((index, field, original))
    for items in by_value.values():
        if len({index for index, _field, _original in items}) < 2:
            # 同一个子 Agent 的同一名称（合规名称直接当工具名）不和自己冲突。
            continue
        involved: list[str] = []
        for index, field, original in items:
            label = "名称" if field == "name" else "调用名"
            involved.append(f"第 {index + 1} 个子 Agent 的{label}「{original}」")
        errors.append(
            "同一 multi-agent 内所有子 Agent 的名称和调用名共用互斥池，"
            "不能重名（英文字母不区分大小写）：" + "、".join(involved)
        )

    if errors:
        raise SubagentNameError("\n".join(errors))


def canonicalize_and_validate_subagent_names(config: MultiAgentConfig) -> None:
    canonicalize_subagent_names(config)
    validate_subagent_names(config)
