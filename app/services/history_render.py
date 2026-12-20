"""Checkpoint → Markdown 字符串渲染（迁自 view_checkpoint_md.py，改为返回字符串供 GUI/API 使用）。"""

from __future__ import annotations

import ast
import base64
import io
import json
import re
from datetime import datetime

from langgraph.checkpoint.base import CheckpointTuple

from app.config.settings import (
    DEFAULT_CHAT_ASSISTANT_ICON,
    DEFAULT_CHAT_ASSISTANT_NAME,
    DEFAULT_CHAT_REASONING_ICON,
    DEFAULT_CHAT_USER_ICON,
    DEFAULT_CHAT_USER_NAME,
)
from app.runtime.prompts import MEMORY_ATTACH_MARKER, USER_MSG_PREFIX

# 聊天界面称谓与图标的兜底默认值（真正生效值来自 Settings.chat_identity()）
_DEFAULT_LABELS = {
    "user_name": DEFAULT_CHAT_USER_NAME,
    "user_icon": DEFAULT_CHAT_USER_ICON,
    "assistant_name": DEFAULT_CHAT_ASSISTANT_NAME,
    "assistant_icon": DEFAULT_CHAT_ASSISTANT_ICON,
    "reasoning_icon": DEFAULT_CHAT_REASONING_ICON,
}


def _normalize_labels(labels: dict | None) -> dict:
    """把（可能缺项 / 为空的）称谓配置补齐成完整可用的 dict。"""
    out = dict(_DEFAULT_LABELS)
    if isinstance(labels, dict):
        for key in out:
            value = labels.get(key)
            if value is None:
                continue
            text = str(value).strip()
            if text:
                out[key] = text
    return out


def _find_messages_channel(channel_values: dict):
    """自动探测 channel_values 里哪个 key 是消息列表。"""
    for key, val in channel_values.items():
        if isinstance(val, list) and val and hasattr(val[0], "content"):
            return key, val
    return None, []


def render_checkpoint_to_markdown_string(
    cp_tuple: CheckpointTuple,
    *,
    show_reasoning: bool = True,
    show_tool_calls: bool = True,
    tool_result_full: bool = True,
    tool_result_max_lines: int = 0,
    tool_result_max_chars: int = 0,
    messages_key=None,
    title: str = "Checkpoint",
    reasoning_expanded: bool = True,
    tool_call_expanded: bool = False,
    tool_result_expanded: bool = False,
    export_html: bool = False,
    labels: dict | None = None,
    tool_labels: dict[str, str] | None = None,
    retractable: bool = False,
) -> str:
    buf = io.StringIO()
    render_checkpoint_to_markdown(
        cp_tuple,
        buf,
        show_reasoning=show_reasoning,
        show_tool_calls=show_tool_calls,
        tool_result_full=tool_result_full,
        tool_result_max_lines=tool_result_max_lines,
        tool_result_max_chars=tool_result_max_chars,
        messages_key=messages_key,
        title=title,
        reasoning_expanded=reasoning_expanded,
        tool_call_expanded=tool_call_expanded,
        tool_result_expanded=tool_result_expanded,
        export_html=export_html,
        labels=labels,
        tool_labels=tool_labels,
        retractable=retractable,
    )
    return buf.getvalue()


def render_checkpoint_to_markdown(
    cp_tuple: CheckpointTuple,
    md_file,
    *,
    show_reasoning: bool = True,
    show_tool_calls: bool = True,
    tool_result_full: bool = True,
    tool_result_max_lines: int = 0,
    tool_result_max_chars: int = 0,
    messages_key=None,
    title: str = "Checkpoint",
    reasoning_expanded: bool = True,
    tool_call_expanded: bool = False,
    tool_result_expanded: bool = False,
    export_html: bool = False,
    labels: dict | None = None,
    tool_labels: dict[str, str] | None = None,
    retractable: bool = False,
):
    w = md_file.write
    labels = _normalize_labels(labels)
    cp = cp_tuple.checkpoint
    metadata = cp_tuple.metadata or {}

    ts_raw = cp.get("ts", "")
    try:
        dt = datetime.fromisoformat(ts_raw)
        local_dt = dt.astimezone()
        ts_str = local_dt.strftime("%Y-%m-%d %H:%M:%S %Z")
    except Exception:
        ts_str = ts_raw

    source = metadata.get("source", "?")
    step = metadata.get("step", "?")

    w(f"## 📋 {title}\n\n")
    w("| 属性 | 值 |\n")
    w("|---|---|\n")
    w(f"| 时间 | {ts_str} |\n")
    w(f"| Source | `{source}` |\n")
    w(f"| Step | `{step}` |\n")

    tid = cp_tuple.config.get("configurable", {}).get("thread_id", "")
    cid = cp_tuple.config.get("configurable", {}).get("checkpoint_id", "")
    if tid:
        w(f"| Thread | `{tid}` |\n")
    if cid:
        w(f"| Checkpoint ID | `{cid}` |\n")
    w("\n---\n\n")

    channel_values = cp.get("channel_values", {})
    if messages_key:
        messages = channel_values.get(messages_key, [])
    else:
        messages = channel_values.get("messages", [])
        if not messages:
            _, messages = _find_messages_channel(channel_values)

    render_messages(
        messages,
        md_file,
        show_reasoning=show_reasoning,
        show_tool_calls=show_tool_calls,
        tool_result_full=tool_result_full,
        tool_result_max_lines=tool_result_max_lines,
        tool_result_max_chars=tool_result_max_chars,
        reasoning_expanded=reasoning_expanded,
        tool_call_expanded=tool_call_expanded,
        tool_result_expanded=tool_result_expanded,
        export_html=export_html,
        labels=labels,
        tool_labels=tool_labels,
        retractable=retractable,
    )


def render_messages(
    messages,
    md_file,
    *,
    title: str | None = None,
    show_reasoning: bool = True,
    show_tool_calls: bool = True,
    tool_result_full: bool = True,
    tool_result_max_lines: int = 0,
    tool_result_max_chars: int = 0,
    reasoning_expanded: bool = True,
    tool_call_expanded: bool = False,
    tool_result_expanded: bool = False,
    export_html: bool = False,
    labels: dict | None = None,
    tool_labels: dict[str, str] | None = None,
    retractable: bool = False,
):
    """渲染一个消息列表（供单 checkpoint 与聚合子图历史复用）。

    ``retractable``：是否在**最后一条用户消息**上画「撤回」图标。只有对话页的主会话
    历史（``threads.get_thread_history_markdown``）传 True；子图历史、快照、会话导出
    都保持 False——撤回是「整条会话」的操作，在只读视图里没有意义。
    """
    w = md_file.write
    labels = _normalize_labels(labels)
    if title:
        w(f"## {title}\n\n")

    last_human_indice = -1
    if retractable:
        for i in range(len(messages) - 1, -1, -1):
            if type(messages[i]).__name__ == "HumanMessage":
                last_human_indice = i
                break

    counts = {"HumanMessage": 0, "AIMessage": 0, "ToolMessage": 0, "SystemMessage": 0}
    human_index = 0
    for msg_indice, msg in enumerate(messages):
        msg_type = type(msg).__name__
        counts[msg_type] = counts.get(msg_type, 0) + 1
        if msg_type == "HumanMessage":
            _render_human(
                msg,
                w,
                human_index,
                msg_indice,
                labels,
                retractable=(msg_indice == last_human_indice),
            )
            human_index += 1
        elif msg_type == "AIMessage":
            _render_ai(
                msg, w, show_reasoning, show_tool_calls, reasoning_expanded,
                tool_call_expanded, export_html, msg_indice, labels, tool_labels,
            )
        elif msg_type == "ToolMessage":
            _render_tool(
                msg,
                w,
                tool_result_expanded,
                msg_indice,
                full=tool_result_full,
                max_lines=tool_result_max_lines,
                max_chars=tool_result_max_chars,
                tool_labels=tool_labels,
            )
        elif msg_type == "SystemMessage":
            w('<details class="system-msg-block" data-msg-indice="%d"><summary>📌 SystemMessage</summary>\n\n' % msg_indice)
            w(f"{_escape_md(str(msg.content))}\n\n")
            w("</details>\n\n")
        else:
            w(f'<details class="other-msg-block" data-msg-indice="{msg_indice}"><summary>📦 {msg_type}</summary>\n\n')
            w(f"```\n{_escape_md(str(msg.content))[:2000]}\n```\n\n")
            w("</details>\n\n")

    w('<div id="stats-anchor" class="msg-stats">📊 消息统计 · ' + " · ".join(
        f"{mtype} {cnt}" for mtype, cnt in counts.items() if cnt > 0
    ))

    total_input = 0
    total_output = 0
    for msg in messages:
        if type(msg).__name__ == "AIMessage":
            um = getattr(msg, "usage_metadata", {}) or {}
            total_input += um.get("input_tokens", 0)
            total_output += um.get("output_tokens", 0)
    if total_input or total_output:
        w(f" · Input {total_input:,} tok · Output {total_output:,} tok")
    w("</div>\n\n")


def render_messages_to_markdown_string(
    messages,
    *,
    title: str | None = None,
    show_reasoning: bool = True,
    show_tool_calls: bool = True,
    tool_result_full: bool = True,
    tool_result_max_lines: int = 0,
    tool_result_max_chars: int = 0,
    reasoning_expanded: bool = True,
    tool_call_expanded: bool = False,
    tool_result_expanded: bool = False,
    export_html: bool = False,
    labels: dict | None = None,
    tool_labels: dict[str, str] | None = None,
    retractable: bool = False,
) -> str:
    buf = io.StringIO()
    render_messages(
        messages,
        buf,
        title=title,
        show_reasoning=show_reasoning,
        show_tool_calls=show_tool_calls,
        tool_result_full=tool_result_full,
        tool_result_max_lines=tool_result_max_lines,
        tool_result_max_chars=tool_result_max_chars,
        reasoning_expanded=reasoning_expanded,
        tool_call_expanded=tool_call_expanded,
        tool_result_expanded=tool_result_expanded,
        export_html=export_html,
        labels=labels,
        tool_labels=tool_labels,
        retractable=retractable,
    )
    return buf.getvalue()


def _split_user_content(content: str) -> tuple[str, str]:
    """把（可能被记忆吸附包装过的）用户消息拆成 (真实原文, 记忆附着文本)。

    未包装时返回 (原文, "")；graph_builder 只在检索到记忆时才包装，所以
    返回的 memory 非空即代表这条用户消息确实发生了记忆附着。
    """
    s = str(content)
    if USER_MSG_PREFIX not in s:
        return s, ""
    rest = s.split(USER_MSG_PREFIX, 1)[1]
    if MEMORY_ATTACH_MARKER in rest:
        real, memory = rest.split(MEMORY_ATTACH_MARKER, 1)
        return real, memory
    return rest, ""


def _extract_user_summary(content: str) -> str:
    """从（可能被记忆吸附包装过的）用户消息里提取真正的原文（压成单行用）。"""
    return _split_user_content(content)[0].strip()


def _render_human(
    msg, w, idx: int, msg_indice: int, labels: dict, retractable: bool = False
):
    content = str(msg.content)
    real_text, memory = _split_user_content(content)
    escaped = _escape_html(real_text).replace("\n", "<br>")
    summary = _escape_html(real_text).replace("\n", " ")
    w(f'<div id="user-msg-{idx}" class="user-msg-block" data-msg-indice="{msg_indice}" data-summary="{summary}">\n')
    # 图标与称谓可在「系统设置 → 聊天图标及称谓自定义」里改（默认 🧑 用户）
    w(
        f'<div class="user-msg-head">{_escape_html(labels["user_icon"])} '
        f'<strong>{_escape_html(labels["user_name"])}</strong></div>\n'
    )
    # 撤回按钮：只画在**整段历史的最后一条用户消息**上（由 render_messages 传入）。
    # 放在引用块内容**之后**并用 float:right，落在消息框右下角；点击由前端全局事件
    # 委托处理（.retract-btn），历史反复重渲染也不会丢事件。
    retract_html = ""
    if retractable:
        retract_html = (
            '<button type="button" class="retract-btn"'
            ' title="撤回这条消息及其之后的所有消息（含子 agent 的回复，不可恢复）"'
            ' aria-label="撤回这条消息及其之后的所有消息">↩</button>'
        )
    if memory.strip():
        # 记忆附着默认不显示，只在用户消息框最右侧放一个按钮，点击才展开本次附着的记忆。
        mem_html = _escape_html(memory.strip()).replace("\r\n", "\n").replace("\n", "<br>")
        w(
            f'<blockquote class="user-msg-quote has-mem">'
            f'<button type="button" class="mem-attach-btn" title="查看本条消息自动附着的记忆">🔖 记忆附着</button>'
            f'{escaped}'
            f'{retract_html}'
            f'</blockquote>\n'
        )
        w(f'<div class="mem-attach-panel" hidden>{mem_html}</div>\n')
    else:
        w(f'<blockquote class="user-msg-quote">{escaped}{retract_html}</blockquote>\n')
    w("</div>\n")


def _extract_ai_text(content) -> str:
    """提取 AI 消息的正文（text），不包含思考（reasoning）与工具调用。"""
    if isinstance(content, str):
        return content
    parts = []
    for block in content:
        if isinstance(block, dict) and block.get("type") == "text":
            parts.append(block.get("text", ""))
    return "\n\n".join(parts)


def _render_ai(msg, w, show_reasoning, show_tool_calls, reasoning_expanded=True, tool_call_expanded=False, export_html=False, msg_indice=0, labels=None, tool_labels=None):
    labels = _normalize_labels(labels)
    tool_labels = tool_labels or {}
    content = msg.content
    tool_calls = getattr(msg, "tool_calls", []) or []
    # 有些模型把 tool call 只编码在 content 的 tool_call block 里（.tool_calls 为空）。
    # 这里把「.tool_calls 未覆盖的 content tool_call block」也收集进来，避免这类被静默丢弃。
    content_tool_calls = []
    if isinstance(content, list):
        for block in content:
            if isinstance(block, dict) and block.get("type") == "tool_call":
                content_tool_calls.append(
                    {
                        "name": block.get("name", "?"),
                        "args": block.get("args", {}),
                        "id": block.get("id", ""),
                    }
                )
    seen_ids = {tc.get("id", "") for tc in tool_calls}
    for tc in content_tool_calls:
        if tc.get("id") not in seen_ids:
            seen_ids.add(tc.get("id"))
            tool_calls.append(tc)
    um = getattr(msg, "usage_metadata", {}) or {}
    # 缺失的用量字段不显示（不要用 "?" 占位，否则看起来像出错且用户无从处理）。
    input_tok = um.get("input_tokens")
    output_tok = um.get("output_tokens")
    cache = (um.get("input_token_details") or {}).get("cache_read", 0)

    data_attr = ""
    if export_html:
        raw_text = _extract_ai_text(content)
        if raw_text and raw_text.strip():
            b64 = base64.b64encode(raw_text.encode("utf-8")).decode("ascii")
            data_attr = f' data-md-b64="{b64}"'

    # 助手消息左侧线条的颜色/开关由前端 CSS 变量统一控制（见 app.css 的 .ai-msg-block）。
    w(f'<div class="ai-msg-block" data-msg-indice="{msg_indice}"{data_attr}>\n\n')
    # 图标与称谓可在「系统设置 → 聊天图标及称谓自定义」里改（默认 🤖 Assistant）
    header = f'<strong>{_escape_html(labels["assistant_icon"])} {_escape_html(labels["assistant_name"])}</strong>  '
    # 只拼接「确实存在」的用量项；全都没有时整块不输出（不显示 "↑? ↓?"）。
    tok_str = ""
    if input_tok is not None:
        tok_str += f"↑{input_tok}"
    if output_tok is not None:
        tok_str += (" " if tok_str else "") + f"↓{output_tok}"
    if cache:
        tok_str += f"  💾cache:{cache}"
    if tok_str:
        header += f"<sub>{tok_str}</sub>"
    # 行尾必须留空行结束 HTML block，否则紧跟的正文会被当成 HTML 原文输出。
    w(f"{header}\n\n")

    if isinstance(content, list):
        for block in content:
            if not isinstance(block, dict):
                continue
            btype = block.get("type", "")
            if btype == "reasoning" and show_reasoning:
                r = block.get("reasoning", "")
                open_attr = " open" if reasoning_expanded else ""
                # 思考内容按 Markdown 渲染（公式 / 加粗 / 标题），与正文共用前端 renderMd 管线
                # （裸公式识别 / 激进公式识别在此同样生效）。用空行把 <div class="reasoning-body">
                # 与内容隔开，markdown-it 才会把其中内容当 Markdown 解析，否则整块被当 HTML block
                # 原样输出。标题只在思考块内以更小字号呈现（CSS .reasoning-body h1~h6）。
                w(f'<details class="reasoning-block"{open_attr}>\n<summary>{_escape_html(labels["reasoning_icon"])} 思考过程</summary>\n\n')
                w('<div class="reasoning-body reasoning-md">\n\n')
                w(f"{str(r)}\n\n")
                w("</div>\n\n")
                w("</details>\n\n")
            elif btype == "text":
                w(f"{block.get('text', '')}\n\n")
            elif btype == "tool_call" and show_tool_calls:
                pass
    elif isinstance(content, str):
        w(f"{content}\n\n")

    if show_tool_calls and tool_calls:
        for tc in tool_calls:
            tc_name = tc.get("name", "?")
            shown_name = tool_labels.get(tc_name, tc_name)
            open_attr = " open" if tool_call_expanded else ""
            w(f"<details{open_attr}>\n<summary>🔧 `{shown_name}`</summary>\n\n")
            w(f"```json\n{_format_args(tc.get('args', {}))}\n```\n")
            w("</details>\n\n")
    w("</div>\n\n")


# 浏览器工具名（重编号后为 tool_0..tool_10）用于判断是否附「查看 content」按钮：
# 只有浏览器工具的返回里才有 content 字段，其他工具（记忆/文件等）不会命中。
_BROWSER_TOOL_NAME_RE = re.compile(r"^tool_\d+_")

def _try_parse_tool_output(content: str):
    """解析工具返回的文本，返回 (格式化文本, 解析后的对象)；无法解析则 (原文本, None)。

    兼容两种历史格式：
    - 旧版浏览器工具返回合法 JSON（``json.dumps`` 产物）；
    - 新版浏览器工具让 ``ToolMessage`` 直接接收 dict，其 content 被序列化为
      Python ``repr`` 字符串（单引号、``\\n`` 转义），用 ``ast.literal_eval`` 还原。
    解析出的对象仅接受 dict / list，展示时统一重新序列化为缩进 JSON。
    """
    s = content.strip()
    if not s or not (s.startswith("{") or s.startswith("[")):
        return content, None

    obj = None
    try:
        obj = json.loads(s)
    except Exception:  # noqa: BLE001
        try:
            obj = ast.literal_eval(s)
        except Exception:  # noqa: BLE001
            return content, None

    if not isinstance(obj, (dict, list)):
        return content, None
    try:
        pretty = json.dumps(obj, ensure_ascii=False, indent="\t")
    except (TypeError, ValueError):
        return content, None
    return pretty, obj


def _apply_tool_result_limits(text: str, max_lines: int, max_chars: int) -> tuple[str, bool]:
    """按「最多行数 / 最多字数」截断（0 表示不限；两个都填则触发任意一个即截断）。"""
    truncated = False
    if max_chars and max_chars > 0 and len(text) > max_chars:
        text = text[:max_chars]
        truncated = True
    if max_lines and max_lines > 0:
        lines = text.split("\n")
        if len(lines) > max_lines:
            text = "\n".join(lines[:max_lines])
            truncated = True
    return text, truncated


def _render_tool(
    msg,
    w,
    tool_result_expanded=False,
    msg_indice=0,
    *,
    full: bool = True,
    max_lines: int = 0,
    max_chars: int = 0,
    tool_labels: dict[str, str] | None = None,
):
    name = getattr(msg, "name", "") or "unknown_tool"
    shown_name = (tool_labels or {}).get(name, name)
    content = msg.content
    if isinstance(content, list):
        text_parts = []
        for block in content:
            if isinstance(block, dict):
                if block.get("type") == "text":
                    text_parts.append(block.get("text", ""))
                elif block.get("type") == "reasoning":
                    text_parts.append(f"[reasoning: {block.get('reasoning', '')[:200]}...]")
        content = "\n\n".join(text_parts)

    content_str = str(content)
    # 工具返回（JSON 或 Python repr）→ 结构化后再展示；否则原样。
    pretty, parsed = _try_parse_tool_output(content_str)
    display = pretty
    truncated = False
    if not full:
        display, truncated = _apply_tool_result_limits(display, max_lines, max_chars)

    line_count = len(pretty.split("\n"))
    open_attr = " open" if tool_result_expanded else ""

    # 浏览器工具（且返回里含 content 字段）：附「查看 content」按钮（内容以 base64 放在
    # data 属性里，点击时在前端弹窗展示，避免把大段 DOM 再内联进 markdown）。
    btn_html = ""
    if parsed is not None and _BROWSER_TOOL_NAME_RE.match(str(name)):
        content_value = parsed.get("content") if isinstance(parsed, dict) else None
        if isinstance(content_value, str):
            # 去掉引号后把 \n / \t 还原成真实换行与 tab 再展示。
            human = (
                content_value.replace("\\r\\n", "\n")
                .replace("\\n", "\n")
                .replace("\\t", "\t")
            )
            b64 = base64.b64encode(human.encode("utf-8")).decode("ascii")
            btn_html = (
                '<button type="button" class="tool-content-btn" '
                f'data-tool-content-b64="{b64}" '
                'title="查看本条工具结果 content 字段的完整内容">📄 查看 content</button>'
            )

    # 换行转 <br>，避免内容里的空行让 markdown-it 提前终止 HTML block（见 ID22/ID27）。
    body_html = _escape_html(display).replace("\r\n", "\n").replace("\n", "<br>")
    summary_line = f"{line_count} 行"
    if truncated:
        summary_line += " — 已截断"

    w(f'<details class="tool-msg-block"{open_attr} data-msg-indice="{msg_indice}">\n')
    w(f"<summary>✅ Tool 结果: `{shown_name}` ({summary_line})</summary>\n\n")
    w(f'<div class="tool-result-wrap"><div class="tool-result-body">{btn_html}')
    w(f'<div class="tool-result-text">{body_html}</div>')
    if truncated:
        w('<div class="tool-result-trunc">…（已按设置截断显示）</div>')
    w("</div></div>\n\n</details>\n\n")


def _format_args(args: dict, max_str_len: int = 500) -> str:
    import json

    formatted = {}
    for k, v in args.items():
        if isinstance(v, str) and len(v) > max_str_len:
            formatted[k] = v[:max_str_len] + f"...（截断，原 {len(v)} 字符）"
        else:
            formatted[k] = v
    return json.dumps(formatted, indent=2, ensure_ascii=False)


def _escape_md(text: str) -> str:
    return text


def _escape_html(text: str) -> str:
    return (
        text.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")
        .replace('"', "&quot;").replace("'", "&#39;")
    )
