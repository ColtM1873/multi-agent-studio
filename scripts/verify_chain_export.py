"""离线验证「消息链导出为连续 HTML」的后端逻辑（不连数据库、不启动服务）。

覆盖：
1. `build_message_chain` 的消息块归属（Human + 其后的 AI 正文；跳过 reasoning / tool_call /
   ToolMessage；没有 AI 正文的块丢弃）；
2. 记忆吸附包装被剥掉，只留用户真正输入的原文；
3. `build_chain_markdown` 的排版（用户消息进引用块、不同块之间用水平线、块内不插水平线、
   不出现强制分页）；
4. 交给 md2print 后产出可打印 HTML（含标题 / KaTeX、不含思考内容）；
5. `Settings` 新旧字段兼容（缺字段默认开启、默认 3 / 5 行）与行数钳制；
6. 导出端点的校验分支与正常写入（monkeypatch `load_settings`，不碰真实 settings.json）。

用法：`venv\\Scripts\\python.exe scripts\\verify_chain_export.py`
"""

from __future__ import annotations

import shutil
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from langchain_core.messages import AIMessage, HumanMessage, ToolMessage  # noqa: E402

from app.config.settings import Settings  # noqa: E402
from app.runtime.prompts import MEMORY_ATTACH_MARKER, USER_MSG_PREFIX  # noqa: E402
from app.services.message_chain import build_chain_markdown, build_message_chain  # noqa: E402

WORK = Path("tmp_chain_export_test")
if WORK.exists():
    shutil.rmtree(WORK)
WORK.mkdir(parents=True)

# --- 1. 消息块归属 ---------------------------------------------------------
messages = [
    HumanMessage(content="第一个问题"),
    AIMessage(content=[
        {"type": "reasoning", "reasoning": "这里是思考内容"},
        {"type": "text", "text": "第一段回答"},
        {"type": "tool_call", "name": "tool_x", "args": {}, "id": "t1"},
    ], tool_calls=[{"name": "tool_x", "args": {}, "id": "t1"}]),
    ToolMessage(content="工具结果不应进入消息链", name="tool_x", tool_call_id="t1"),
    AIMessage(content=[{"type": "text", "text": "第二段回答"}]),
    HumanMessage(content="第二个问题（AI 还没回答）"),
    AIMessage(content=[{"type": "reasoning", "reasoning": "只有思考"}]),  # 无正文 → 不形成块
]
blocks = build_message_chain(messages)
assert len(blocks) == 1, blocks
assert blocks[0]["human"]["text"] == "第一个问题"
assert [a["text"] for a in blocks[0]["ais"]] == ["第一段回答", "第二段回答"], blocks[0]
print("[1] 消息块归属 OK（1 块 / 2 条 AI 正文，跳过思考与工具结果）")

# --- 2. 记忆吸附包装 → 只留真实原文 ----------------------------------------
wrapped = f"{USER_MSG_PREFIX}真正的问题{MEMORY_ATTACH_MARKER}吸附到的记忆内容"
blocks2 = build_message_chain([HumanMessage(content=wrapped), AIMessage(content="回答")])
assert blocks2[0]["human"]["text"] == "真正的问题", blocks2[0]["human"]
print("[2] 记忆吸附剥离 OK")

# --- 3. Markdown 排版 ------------------------------------------------------
labels = {
    "user_name": "用户",
    "user_icon": "🧑",
    "assistant_name": "Assistant",
    "assistant_icon": "🤖",
    "reasoning_icon": "🧠",
}
md = build_chain_markdown(
    [
        {"human": "问题一\n第二行", "ais": ["回答一甲", "回答一乙"]},
        {"human": "问题二", "ais": ["回答二"]},
    ],
    labels=labels,
)
assert "> **🧑 用户**" in md, md
assert "> 问题一" in md and "> 第二行" in md, md
assert "回答一甲\n\n回答一乙" in md, md   # 同一块内的多条 AI 正文只用空行分隔
assert md.count("\n---\n") == 1, md      # 两个块之间只有一条水平线
assert "page-break-after: always" not in md
assert "思考内容" not in md and "工具结果" not in md
print("[3] Markdown 排版 OK（引用块 / 块间水平线 / 块内空行）")

# 空选择 → 空字符串（端点据此报 400）
assert build_chain_markdown([], labels=labels) == ""
assert build_chain_markdown([{"human": "只有问题", "ais": []}], labels=labels) == ""
print("[3b] 空选择 OK")

# --- 4. md2print 产出（纯 Markdown 路径，保留引用块） ----------------------
from md2print import markdown_to_html  # noqa: E402

html = markdown_to_html(md, title="会话 <测试>", config={})
assert "<title>会话 &lt;测试&gt;</title>" in html, html[:200]
assert "<blockquote>" in html and "问题一" in html
assert "回答一甲" in html and "回答二" in html
assert "katex" in html.lower()
assert "<hr" in html
print("[4] md2print 产出 OK，HTML 大小", len(html), "bytes")

# --- 4b. 正式导出文档：用户消息是带淡蓝底色的自定义块 + 公式预处理 ----------
from app.services.message_chain import build_chain_html  # noqa: E402

chain_html = build_chain_html(
    [
        {"human": "问题一：公式 $E=mc^2$ 是什么意思？", "ais": ["回答一"]},
        {"human": "问题二", "ais": ["回答二甲", "回答二乙"]},
    ],
    labels=labels,
    config={"page": {"size": "A4"}},
    title="连续导出",
)
assert "class=\"chain-user\"" in chain_html, chain_html[:500]
assert "background:#eff6ff" in chain_html
assert "font-size:12.5pt" in chain_html
assert "问题一" in chain_html and "回答一" in chain_html and "回答二乙" in chain_html
assert "DSHCHAINUSER" not in chain_html, "占位符没有被替换"
assert "\\(E=mc^2\\)" in chain_html, "用户消息里的 $…$ 应转成 \\(…\\) 供 KaTeX 渲染"
assert chain_html.count("class=\"chain-user\"") == 2, chain_html.count("class=\"chain-user\"")
assert "<hr" in chain_html
print("[4b] 用户消息块（淡蓝底 / 大字号 / 公式）OK，HTML 大小", len(chain_html), "bytes")

# --- 5. Settings 兼容与钳制 ------------------------------------------------
s = Settings.model_validate_json('{"export_html": false}')
assert s.export_chain_html is True
assert s.chain_export_human_lines == 3 and s.chain_export_ai_lines == 5
assert "chain_export_human_lines" in s.model_dump()
s2 = Settings(chain_export_human_lines=0, chain_export_ai_lines=999)
assert s2.chain_export_human_lines == 1 and s2.chain_export_ai_lines == 50
print("[5] Settings 兼容 / 钳制 OK")

# --- 6. 导出端点 ------------------------------------------------------------
from app.api import export_html as eh  # noqa: E402

_real_load = eh.load_settings


def _fake_settings(**over):
    st = Settings()
    st.export_html_path = str(WORK)     # 绝不写真实输出目录
    st.export_chain_html = True
    for k, v in over.items():
        setattr(st, k, v)
    return st


def _with_settings(st):
    eh.load_settings = lambda _dir: st


try:
    _with_settings(_fake_settings(export_chain_html=False))
    try:
        eh.export_chain_html("a", "t", eh.ChainExportRequest(blocks=[eh.ChainExportBlock(human="q", ais=["a"])]))
        raise AssertionError("未开启开关时不应成功")
    except Exception as e:  # HTTPException
        assert "未开启" in str(getattr(e, "detail", e)), e
    print("[6a] 关闭开关 → 400 OK")

    _with_settings(_fake_settings(export_html_path=""))
    try:
        eh.export_chain_html("a", "t", eh.ChainExportRequest(blocks=[eh.ChainExportBlock(human="q", ais=["a"])]))
        raise AssertionError("输出路径为空时不应成功")
    except Exception as e:
        assert "HTML 输出路径" in str(getattr(e, "detail", e)), e
    print("[6b] 输出路径为空 → 400 OK")

    _with_settings(_fake_settings())
    try:
        eh.export_chain_html("a", "t", eh.ChainExportRequest(blocks=[]))
        raise AssertionError("空选择不应成功")
    except Exception as e:
        assert "至少选择一个消息块" in str(getattr(e, "detail", e)), e
    print("[6c] 空选择 → 400 OK")

    _with_settings(_fake_settings())
    r = eh.export_chain_html(
        "agent x", "thread/一",
        eh.ChainExportRequest(
            title="我的会话",
            blocks=[
                eh.ChainExportBlock(human="什么是梯度下降？", ais=["梯度下降是一种优化方法。"]),
                eh.ChainExportBlock(human="再解释一下学习率", ais=["学习率控制步长。", "太大可能发散。"]),
            ],
        ),
    )
    out = Path(r["path"])
    assert out.parent.resolve() == WORK.resolve(), out
    assert out.name.startswith("thread_") and "_chain_" in out.name and out.suffix == ".html", out.name
    body = out.read_text(encoding="utf-8")
    assert "<title>我的会话</title>" in body
    assert "什么是梯度下降？" in body and "学习率控制步长。" in body
    assert "class=\"chain-user\"" in body and "background:#eff6ff" in body
    assert body.count("<hr") == 1
    print("[6d] 正常导出 OK ->", out.name, len(body), "bytes")

    # 快照导出端点：文件名以快照 id 打头，内容同样有用户消息块
    r2 = eh.export_snapshot_chain_html(
        "agent x", "snap 一",
        eh.ChainExportRequest(
            title="快照会话",
            blocks=[eh.ChainExportBlock(human="快照里的问题", ais=["快照里的回答"])],
        ),
    )
    out2 = Path(r2["path"])
    assert out2.parent.resolve() == WORK.resolve(), out2
    assert out2.name.startswith("snap_") and "_chain_" in out2.name, out2.name
    body2 = out2.read_text(encoding="utf-8")
    assert "快照里的问题" in body2 and "快照里的回答" in body2 and "class=\"chain-user\"" in body2
    print("[6e] 快照导出端点 OK ->", out2.name)

    # 快照消息链：v2/v3 走原始消息；v1 返回 legacy=True（前端退回 DOM）
    from app.services import snapshot as snapshot_service  # noqa: E402
    from app.services.messages_json import message_to_dict  # noqa: E402

    _real_read = snapshot_service.read_snapshot_messages
    try:
        snapshot_service.read_snapshot_messages = lambda *a, **k: [
            message_to_dict(HumanMessage(content="快照问题")),
            message_to_dict(AIMessage(content=[{"type": "text", "text": "快照回答"}])),
        ]
        got = eh.get_snapshot_message_chain("a", "s")
        assert got["legacy"] is False, got
        assert got["blocks"][0]["human"]["text"] == "快照问题", got
        assert got["blocks"][0]["ais"][0]["text"] == "快照回答", got
        print("[6f] 快照消息链（原始消息）OK")

        def _legacy(*_a, **_k):
            raise snapshot_service.SnapshotNotEditable("旧快照")

        snapshot_service.read_snapshot_messages = _legacy
        got2 = eh.get_snapshot_message_chain("a", "s")
        assert got2 == {"blocks": [], "legacy": True}, got2
        print("[6g] 快照消息链（v1 legacy）OK")
    finally:
        snapshot_service.read_snapshot_messages = _real_read
finally:
    eh.load_settings = _real_load

shutil.rmtree(WORK, ignore_errors=True)
print("ALL OK")
