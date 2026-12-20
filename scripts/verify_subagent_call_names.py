"""离线验证子 Agent 名称 / 调用名分离（不联网、不读真实 configs、不调 LLM）。

运行：venv\\Scripts\\python.exe scripts\\verify_subagent_call_names.py
"""

from __future__ import annotations

import asyncio
import re
import sys
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

from langchain_core.messages import AIMessage, ToolMessage  # noqa: E402
from langgraph.checkpoint.memory import MemorySaver  # noqa: E402
from langgraph.store.memory import InMemoryStore  # noqa: E402
from fastapi import HTTPException  # noqa: E402

import app.runtime.graph_builder as gb  # noqa: E402
from app.api import agents as agents_api  # noqa: E402
from app.config.edits import EditRuleViolation, apply_edits  # noqa: E402
from app.config.models import (  # noqa: E402
    FileToolsConfig,
    MainAgentConfig,
    MultiAgentConfig,
    PostgresConfig,
    SubAgentConfig,
)
from app.config.subagent_names import (  # noqa: E402
    MAIN_RESERVED_TOOL_NAMES,
    SubagentNameError,
    _pool_entries,
    canonicalize_and_validate_subagent_names,
    canonicalize_subagent_names,
    is_valid_tool_name,
    subagent_tool_display_names,
    subagent_tool_name,
)
from app.runtime.browser_tools import _ALL_TOOLS  # noqa: E402
from app.runtime.file_tools import build_file_tools  # noqa: E402
from app.services.chat import AgentRuntime, make_user_input  # noqa: E402
from app.services.history_render import render_messages_to_markdown_string  # noqa: E402
from app.services import session_archive  # noqa: E402


def _sub(name: str, call_name: str | None = None) -> SubAgentConfig:
    return SubAgentConfig(
        name=name,
        call_name=call_name,
        description=f"{name} 的描述",
        system_prompt="你是子 agent。",
        api_key="sk-offline-test",
    )


def _cfg(*subs: SubAgentConfig) -> MultiAgentConfig:
    return MultiAgentConfig(
        agent_id="offline_subagent_call_names",
        name="离线子 Agent 调用名验证",
        postgres=PostgresConfig(checkpoint_database="offline_subagent_call_names"),
        main_agent=MainAgentConfig(
            system_prompt="你是主 agent。",
            api_key="sk-offline-test",
            file_tools=FileToolsConfig(enabled=False),
            memory_tools_enabled=False,
        ),
        sub_agents=list(subs),
    )


def _raises(config: MultiAgentConfig, needle: str) -> None:
    try:
        canonicalize_and_validate_subagent_names(config)
    except SubagentNameError as exc:
        assert needle in str(exc), str(exc)
    else:
        raise AssertionError(f"预期校验失败（{needle}），实际通过：{config.sub_agents}")


def test_rules() -> None:
    assert is_valid_tool_name("research_agent")
    assert is_valid_tool_name("_agent-2")
    assert is_valid_tool_name("A" + "b" * 63)  # 64 字符
    assert not is_valid_tool_name("A" + "b" * 64)  # 65 字符
    for bad in ("", "研究助手", "research agent", "1agent", "-agent", "a.b", "a/b"):
        assert not is_valid_tool_name(bad), bad

    # 合规名称直接用名称作工具名；绝不生成 call_name，池里只有一条。
    direct = _cfg(_sub("writer", "should_be_cleared"))
    canonicalize_subagent_names(direct)
    assert direct.sub_agents[0].call_name is None
    canonicalize_and_validate_subagent_names(direct)
    assert subagent_tool_name(direct.sub_agents[0]) == "writer"
    assert len(_pool_entries(direct)) == 1

    # 不合规名称必须另填调用名；合规调用名通过。
    alias = _cfg(_sub("研究助手", "research_agent"))
    canonicalize_and_validate_subagent_names(alias)
    assert subagent_tool_name(alias.sub_agents[0]) == "research_agent"
    assert subagent_tool_display_names(alias) == {"research_agent": "研究助手"}
    assert len(_pool_entries(alias)) == 2

    _raises(_cfg(_sub("研究助手")), "请填写调用名")
    _raises(_cfg(_sub("研究助手", "1agent")), "不符合规范")
    _raises(_cfg(_sub("研究助手", "a.b")), "不符合规范")
    _raises(_cfg(_sub("研究助手", "A" * 65)), "不符合规范")
    canonicalize_and_validate_subagent_names(_cfg(_sub("研究助手", "A" * 64)))

    # 主 Agent 固定保留工具名：显示名称和调用名都禁用。
    for reserved in ("read_file", "read_memory", "tool_33_navigate", "WRITE_FILE"):
        _raises(_cfg(_sub(reserved)), "保留工具名")
        _raises(_cfg(_sub("研究助手", reserved)), "保留工具名")

    # 单一互斥池：名称↔名称、调用名↔调用名、名称↔调用名都冲突，英文忽略大小写。
    _raises(_cfg(_sub("研究助手", "research_agent"), _sub("research_agent")), "互斥池")
    _raises(_cfg(_sub("研究助手", "research_agent"), _sub("研究员", "Research_Agent")), "互斥池")
    _raises(_cfg(_sub("Alpha"), _sub("alpha")), "互斥池")
    _raises(_cfg(_sub("甲", "alpha"), _sub("研究员乙", "Alpha")), "互斥池")
    canonicalize_and_validate_subagent_names(
        _cfg(
            _sub("研究助手", "research_agent"),
            _sub("写作助手", "writer_agent"),
            _sub("writer"),
        )
    )

    # 保存后调用名与名称一样锁定；只改描述可以保存。
    existing = _cfg(_sub("研究助手", "research_agent"))
    incoming = existing.model_copy(deep=True)
    incoming.sub_agents[0].description = "只改描述"
    apply_edits(existing, incoming)
    changed = existing.model_copy(deep=True)
    changed.sub_agents[0].call_name = "another_name"
    try:
        apply_edits(existing, changed)
    except EditRuleViolation as exc:
        assert "调用名" in str(exc)
    else:
        raise AssertionError("调用名保存后应禁止修改")

    _check_reserved_registry()
    _check_default_template_gate()
    _check_archive_identity()
    print("[OK] 规则、互斥池、主工具保留字与保存后锁定")


def _check_reserved_registry() -> None:
    js = (ROOT / "app/static/js/app_editor.js").read_text(encoding="utf-8")
    match = re.search(
        r"const MAIN_RESERVED_TOOL_NAMES = new Set\(\[(.*?)\]\);", js, re.S
    )
    assert match, "未找到前端保留工具名清单"
    js_names = set(re.findall(r'"([a-z0-9_]+)"', match.group(1)))
    assert js_names == set(MAIN_RESERVED_TOOL_NAMES), (
        js_names ^ set(MAIN_RESERVED_TOOL_NAMES)
    )
    assert {tool.name for tool in _ALL_TOOLS} <= MAIN_RESERVED_TOOL_NAMES
    with TemporaryDirectory() as tmp:
        file_tool_names = {tool.name for tool in build_file_tools(tmp)}
    assert file_tool_names <= MAIN_RESERVED_TOOL_NAMES
    assert len(MAIN_RESERVED_TOOL_NAMES) == 26


def _check_default_template_gate() -> None:
    valid = _cfg(_sub("研究助手", "research_agent"))
    invalid = _cfg(_sub("研究助手"))
    with patch.object(agents_api.config_store, "save_default") as save_default:
        agents_api.set_default(valid)
        assert save_default.call_count == 1
        try:
            agents_api.set_default(invalid)
        except HTTPException as exc:
            assert exc.status_code == 400 and "请填写调用名" in str(exc.detail)
        else:
            raise AssertionError("默认配置模板也不得保存不合格的子 Agent 名称")
        assert save_default.call_count == 1


def _check_archive_identity() -> None:
    exported_cfg = _cfg(_sub("研究助手", "research_agent"))
    identity = session_archive.agent_identity(exported_cfg.model_dump())
    item = identity["sub_agents"][0]
    assert item["name"] == "研究助手" and item["call_name"] == "research_agent"
    same = [dict(item)]
    ok, reason = session_archive.sub_agent_compat(identity["sub_agents"], same)
    assert ok, reason
    wrong_call = [dict(item, call_name="other_agent")]
    ok, reason = session_archive.sub_agent_compat(identity["sub_agents"], wrong_call)
    assert not ok and "调用名" in reason, reason


class _EmptyMCPClient:
    async def get_tools(self, *, server_name=None):  # noqa: ARG002
        return []


class _ScriptedModel:
    """主 Agent 用调用名委派“研究助手”，子 Agent 回答后主 Agent 收尾。"""

    def __init__(self) -> None:
        self.calls = 0
        self.bound: list[set[str]] = []

    def bind_tools(self, tools):  # noqa: ANN001
        self.bound.append({getattr(tool, "name", str(tool)) for tool in tools})
        return self

    async def ainvoke(self, messages, **kwargs):  # noqa: ANN001, ARG002
        self.calls += 1
        if self.calls == 1:
            return AIMessage(
                content="",
                tool_calls=[
                    {
                        "name": "research_agent",
                        "args": {"instruction": "整理结论"},
                        "id": "call_sub_1",
                    }
                ],
            )
        if self.calls == 2:
            return AIMessage(content="研究助手完成了整理。")
        return AIMessage(content="主 Agent 汇总完成。")


async def test_graph_and_stream() -> None:
    model = _ScriptedModel()
    original_init = gb._init_model
    gb._init_model = lambda *args, **kwargs: model  # noqa: ARG005
    try:
        cfg = _cfg(
            _sub("研究助手", "research_agent"),
            _sub("writer", "should_not_become_a_second_identity"),
        )
        checkpointer = MemorySaver()
        graph = await gb.build_world(
            cfg,
            store=InMemoryStore(),
            checkpointer=checkpointer,
            mcp_client_factory=lambda _servers: _EmptyMCPClient(),
            memory_attach=False,
        )
    finally:
        gb._init_model = original_init

    assert cfg.sub_agents[1].call_name is None
    node_names = set(graph.get_graph().nodes)
    assert "研究助手" in node_names and "writer" in node_names
    assert "research_agent" not in node_names
    assert "should_not_become_a_second_identity" not in node_names
    assert any({"research_agent", "writer"} <= names for names in model.bound)
    assert not any("研究助手" in names for names in model.bound)
    assert all("should_not_become_a_second_identity" not in names for names in model.bound)

    events: list[dict] = []

    async def emit(event: dict) -> None:
        events.append(event)

    runtime = AgentRuntime(cfg, graph, None)
    await runtime.run("alias_route", make_user_input("请让研究助手处理"), emit)

    state = await graph.aget_state({"configurable": {"thread_id": "alias_route"}})
    messages = state.values["messages"]
    calls = [
        call
        for message in messages
        for call in (getattr(message, "tool_calls", None) or [])
        if call.get("id") == "call_sub_1"
    ]
    assert calls and calls[0]["name"] == "research_agent"
    results = [
        message
        for message in messages
        if getattr(message, "type", "") == "tool"
        and getattr(message, "tool_call_id", "") == "call_sub_1"
    ]
    assert results and results[0].name == "research_agent"
    assert "研究助手完成了整理" in str(results[0].content)

    namespaces = getattr(checkpointer, "storage", {}).get("alias_route", {})
    assert any(ns.startswith("研究助手") for ns in namespaces), list(namespaces)
    assert not any(ns.startswith("research_agent") for ns in namespaces), list(namespaces)

    assert any(
        event.get("type") == "phase"
        and event.get("source") == "main"
        and event.get("phase") == "delegate"
        for event in events
    ), events
    assert any(
        event.get("type") == "tool_call"
        and event.get("name") == "research_agent"
        and event.get("display_name") == "研究助手"
        for event in events
    ), events
    assert any(
        event.get("type") == "tool_result"
        and event.get("name") == "research_agent"
        and event.get("display_name") == "研究助手"
        for event in events
    ), events
    assert any(
        event.get("type") == "subgraph_start" and event.get("name") == "研究助手"
        for event in events
    ), events
    assert any(
        event.get("type") == "text" and event.get("source") == "sub:研究助手"
        for event in events
    ), events
    assert not any(event.get("source") == "sub:research_agent" for event in events)

    labels = subagent_tool_display_names(cfg)
    history = render_messages_to_markdown_string(
        [
            AIMessage(
                content="",
                tool_calls=[
                    {"name": "research_agent", "args": {"instruction": "整理"}, "id": "call_h_1"}
                ],
            ),
            ToolMessage(name="research_agent", content="完成", tool_call_id="call_h_1"),
        ],
        tool_labels=labels,
    )
    assert "🔧 `研究助手`" in history, history
    assert "Tool 结果: `研究助手`" in history, history
    assert "research_agent" not in history, history
    print("[OK] 工具定义、别名路由、内部节点名、流式事件与历史展示")


async def main() -> None:
    test_rules()
    await test_graph_and_stream()
    print("全部通过：子 Agent 名称 / 调用名验证（未读写真实 configs / DB / 网络）")


if __name__ == "__main__":
    asyncio.run(main())
