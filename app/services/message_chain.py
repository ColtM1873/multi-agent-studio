"""「消息链」整理与连续 HTML 导出用的文档组装。

一个「消息块」= 一条 HumanMessage + 它之后的若干条 AIMessage 的**正文 text**
（不含思考 reasoning、不含工具调用 / 工具结果）。会话里常常出现「用户问一句 →
AI 调工具 → AI 再给正文」的多轮结构，所以一个消息块里可能有多条带 text 的 AIMessage；
这些 AIMessage 各自成为一个可单独勾选的子项（见前端导出浮层）。

本模块只做纯数据整理与文档组装（不碰数据库、不负责写文件），供：
- `GET  /api/agents/{id}/threads/{tid}/message-chain` 返回浮层要展示的消息块；
- `POST /api/agents/{id}/threads/{tid}/export-chain-html` 生成连续 HTML；
- 快照的 `.../snapshots/{sid}/message-chain` 与 `.../export-chain-html` 复用同一套逻辑。

复用 `history_render` 的既有口径：
- `_extract_ai_text`：只取 `content` 里 `type == "text"` 的块（排除 reasoning / tool_call）；
- `_split_user_content`：剥掉「记忆吸附」包装，只留用户真正输入的原文。
"""

from __future__ import annotations

import html
import re
import secrets

from app.services.history_render import (
    _extract_ai_text,
    _normalize_labels,
    _split_user_content,
)
from md2print import DEFAULT_CONFIG, _deep_merge, markdown_to_html

# 用户消息块的样式：贴近 app 内「用户消息气泡」——淡蓝底 + 左侧蓝边 + 圆角右侧，
# 字号比正文（11pt）更大，打印出来能一眼分清「问题」与「回答」。
_USER_BG = "#eff6ff"
_USER_BORDER = "#9db7d5"
_USER_LABEL_FALLBACK = "#24496e"
_USER_TEXT_FALLBACK = "#1f2328"

# 用户消息里显式数学公式：$$…$$ / \[…\] / \(…\) / $…$。
# 先把公式片段换成占位符，这样换行转 <br> 不会切断跨行公式；最后再还原成
# 客户端 KaTeX auto-render 认识的分隔符（单 $ 转成 \(…\)，因为 auto-render 默认
# 只认 $$、\[、\( 三种）。
_USER_MATH_PATTERNS = (
    (re.compile(r"\$\$(.+?)\$\$", re.S), "$$", "$$"),
    (re.compile(r"\\\[(.+?)\\\]", re.S), "\\[", "\\]"),
    (re.compile(r"\\\((.+?)\\\)", re.S), "\\(", "\\)"),
    # 单 $…$：与 md2print 的保护口径一致（不跨行、首尾不能是空白、不能吃掉 \$）
    (re.compile(r"(?<!\\)\$(?!\s)([^\n$]+?)(?<!\s)\$(?!\$)"), "\\(", "\\)"),
)

_PLACEHOLDER_RE = re.compile(r"\u0003(\d+)\u0003")


def _human_text(msg) -> str:
    """取用户消息的真实原文（剥掉记忆吸附包装；换行保留）。"""
    content = getattr(msg, "content", "")
    real, _memory = _split_user_content("" if content is None else str(content))
    return real


def build_message_chain(messages) -> list[dict]:
    """把消息列表整理成 `[{human: {msg_indice,text}, ais: [{msg_indice,text}]}]`。

    - 每条 HumanMessage 开启一个新消息块；
    - 其后的 AIMessage 只要有正文 text 就挂到当前块；
    - SystemMessage / ToolMessage / 其它类型不进入消息链；
    - 没有任何 AI 正文的块（例如尚未回答的提问）会被丢弃。
    """
    blocks: list[dict] = []
    current: dict | None = None
    for idx, msg in enumerate(messages or []):
        mtype = type(msg).__name__
        if mtype == "HumanMessage":
            current = {
                "human": {"msg_indice": idx, "text": _human_text(msg)},
                "ais": [],
            }
            blocks.append(current)
        elif mtype == "AIMessage" and current is not None:
            text = _extract_ai_text(getattr(msg, "content", ""))
            if text and text.strip():
                current["ais"].append({"msg_indice": idx, "text": text})
    return [b for b in blocks if b["ais"]]


def _quote_lines(text: str) -> str:
    """把一段文本逐行加上 Markdown 引用前缀（空行写成单个 `>`，保持段落分隔）。"""
    lines = str(text).replace("\r\n", "\n").replace("\r", "\n").split("\n")
    return "\n".join(">" + (" " + line if line else "") for line in lines)


def build_chain_markdown(blocks, labels: dict | None = None, markers: list | None = None) -> str:
    """把选中的消息块组装成 md2print 可渲染的 Markdown。

    ``markers``：传入一个空列表时，用户消息不写成引用块，而是写成一个唯一占位行，
    同时把 ``{"token": ..., "text": ...}`` 追加进该列表；随后由 `build_chain_html`
    把这些占位段替换成带淡蓝底色的用户消息块（这样可以自定义字号 / 背景，
    而纯 Markdown 引用块做不到）。不传时退回普通引用块，便于单独使用/测试。
    """
    labels = _normalize_labels(labels)
    parts: list[str] = []
    for block in blocks or []:
        if not isinstance(block, dict):
            continue
        human = str(block.get("human") or "")
        ais = block.get("ais") or []
        ai_texts: list[str] = []
        for ai in ais:
            text = str(ai or "").replace("\r\n", "\n").replace("\r", "\n").strip("\n")
            if text.strip():
                ai_texts.append(text)
        # 没有 AI 正文的块不导出（与 build_message_chain 的「无 AI 不形成块」口径一致）。
        if not ai_texts:
            continue
        inner: list[str] = []
        if human.strip():
            if markers is not None:
                token = f"DSHCHAINUSER{secrets.token_hex(6)}{len(markers)}"
                markers.append({"token": token, "text": human})
                inner.append(token)
            else:
                head = f'**{labels["user_icon"]} {labels["user_name"]}**'
                inner.append("> " + head + "\n>\n" + _quote_lines(human))
        inner.extend(ai_texts)
        if inner:
            parts.append("\n\n".join(inner))
    if not parts:
        return ""
    return "\n\n---\n\n".join(parts).strip() + "\n"


def _css_color(value, fallback: str) -> str:
    """只接受 #rgb / #rrggbb（含 8 位）形式，避免用户配置里混入奇怪内容破坏内联样式。"""
    text = str(value or "").strip()
    return text if re.fullmatch(r"#[0-9a-fA-F]{3,8}", text) else fallback


def _user_text_html(text: str) -> str:
    """用户消息原文 → HTML（转义 + 换行转 <br>；公式分隔符保留给客户端 KaTeX 渲染）。"""
    raw = str(text).replace("\r\n", "\n").replace("\r", "\n")
    segments: list[tuple[str, str, str]] = []

    def stash(match, open_delim: str, close_delim: str) -> str:
        segments.append((open_delim, match.group(1), close_delim))
        return f"\u0003{len(segments) - 1}\u0003"

    for pattern, open_delim, close_delim in _USER_MATH_PATTERNS:
        raw = pattern.sub(lambda m, o=open_delim, c=close_delim: stash(m, o, c), raw)
    out = html.escape(raw, quote=False).replace("\n", "<br>")

    def restore(match) -> str:
        open_delim, body, close_delim = segments[int(match.group(1))]
        return open_delim + html.escape(body, quote=False) + close_delim

    return _PLACEHOLDER_RE.sub(restore, out)


def _user_block_html(text: str, labels: dict, colors: dict) -> str:
    """生成一个用户消息块（淡蓝底、左侧蓝边、比正文更大的字号）。"""
    icon = html.escape(labels["user_icon"], quote=False)
    name = html.escape(labels["user_name"], quote=False)
    text_color = _css_color(colors.get("text"), _USER_TEXT_FALLBACK)
    label_color = _css_color(colors.get("h2"), _USER_LABEL_FALLBACK)
    return (
        '<div class="chain-user" style="margin:1em 0;padding:8px 14px;'
        f'border-left:3px solid {_USER_BORDER};border-radius:0 8px 8px 0;'
        f'background:{_USER_BG};color:{text_color};font-size:12.5pt;line-height:1.65;'
        '-webkit-print-color-adjust:exact;print-color-adjust:exact;">'
        f'<div style="font-size:10.5pt;font-weight:700;color:{label_color};margin-bottom:4px;">'
        f"{icon} {name}</div>"
        '<div class="chain-user-text" style="font-size:12.5pt;line-height:1.65;">'
        f"{_user_text_html(text)}</div>"
        "</div>"
    )


def build_chain_html(
    blocks,
    labels: dict | None = None,
    config: dict | None = None,
    title: str = "消息链",
) -> str:
    """把选中的消息块组装成一份完整的、可打印的 HTML 文档（md2print 模板 + 配置表）。

    用户消息用自定义的淡蓝底色块插入；AI 正文仍走 md2print 的 Markdown 排版。
    没有可导出内容时返回空串，由调用方给出 400 提示。
    """
    labels = _normalize_labels(labels)
    markers: list[dict] = []
    markdown = build_chain_markdown(blocks, labels, markers=markers)
    if not markdown.strip():
        return ""
    html_str = markdown_to_html(markdown, title=title, config=config or {})
    colors = (_deep_merge(DEFAULT_CONFIG, config or {}).get("colors") or {})
    for item in markers:
        html_str = html_str.replace(
            f"<p>{item['token']}</p>",
            _user_block_html(item["text"], labels, colors),
            1,
        )
    return html_str
