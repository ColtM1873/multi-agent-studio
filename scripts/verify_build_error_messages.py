"""离线验证：缺 API Key / MCP 连不上时的「人话报错」。

覆盖：

1. 主 Agent 或某个子 Agent 没填 API Key → 错误里点名具体 Agent；
2. MCP 握手失败 → 错误里点名子 Agent、具体 MCP、失败原因与原始错误；
3. 同一个子 Agent 有多个 MCP 都失败 → 逐项列出，而不是只报第一个；
4. 真实 langchain-mcp-adapters 对本地假端点返回 404 时，能从捕获的 HTTP 状态
   说出「404 Not Found」，而不是只有 McpError: Session terminated；
5. build_mcp_client 对空 args 的 stdio 配置也会传 args 键。

不联网（只起 127.0.0.1 的假 HTTP 端点）、不连数据库、不调 LLM。
运行：venv\\Scripts\\python.exe scripts\\verify_build_error_messages.py
"""

from __future__ import annotations

import asyncio
import sys
import threading
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

import httpx  # noqa: E402
from langgraph.checkpoint.memory import MemorySaver  # noqa: E402
from langgraph.store.memory import InMemoryStore  # noqa: E402

import app.runtime.graph_builder as gb  # noqa: E402
from app.config.models import (  # noqa: E402
    FileToolsConfig,
    MCPServerConfig,
    MainAgentConfig,
    MultiAgentConfig,
    PostgresConfig,
    SubAgentConfig,
)
from app.runtime.build_diagnostics import (  # noqa: E402
    MCPConnectionError,
    MissingApiKeyError,
    diagnose_mcp_failure,
    find_missing_api_keys,
    format_missing_api_key_error,
)
from app.services.chat import ChatManager  # noqa: E402
from app.services.session_hub import SessionHub, _format_build_error  # noqa: E402


def _make_config(
    *,
    main_key: str = "sk-offline-main",
    sub_keys: dict[str, str] | None = None,
    servers: list[MCPServerConfig] | None = None,
) -> MultiAgentConfig:
    sub_keys = sub_keys if sub_keys is not None else {"weather_agent": "sk-offline-sub"}
    return MultiAgentConfig(
        agent_id="offline_build_errors",
        name="离线报错验证",
        postgres=PostgresConfig(checkpoint_database="offline_build_errors"),
        main_agent=MainAgentConfig(
            system_prompt="你是主 Agent。",
            api_key=main_key,
            file_tools=FileToolsConfig(enabled=False),
            memory_tools_enabled=False,
        ),
        sub_agents=[
            SubAgentConfig(
                name=name,
                description="子 Agent",
                system_prompt="你是子 Agent。",
                api_key=key,
                mcp_servers=servers or [],
            )
            for name, key in sub_keys.items()
        ],
    )


def _test_missing_api_keys() -> None:
    config = _make_config(
        main_key="   ",
        sub_keys={
            "weather_agent": "",
            "research_agent": "sk-ok",
            "maps_agent": "\t\n",
        },
    )
    missing = find_missing_api_keys(config)
    assert [item["role"] for item in missing] == ["main", "sub", "sub"], missing
    assert [item["name"] for item in missing] == ["", "weather_agent", "maps_agent"], missing

    err = MissingApiKeyError(config.name, missing)
    text = _format_build_error(err)
    assert "主 Agent" in text and "API Key 未填写" in text, text
    assert "子 Agent「weather_agent」" in text and "子 Agent「maps_agent」" in text, text
    assert "research_agent" not in text, text
    assert config.name in text, text
    assert "请稍后重试" not in text and "logs/server.log" not in text, text

    only_sub = _make_config(main_key="sk-ok", sub_keys={"research_agent": ""})
    sub_text = _format_build_error(
        MissingApiKeyError(only_sub.name, find_missing_api_keys(only_sub))
    )
    assert "子 Agent「research_agent」" in sub_text, sub_text
    assert "主 Agent" not in sub_text, sub_text

    # ChatManager 在碰数据库 / embedding 之前也要先拦下（错误同一类型/文案）。
    try:
        ChatManager._raise_if_missing_api_keys(config)
    except MissingApiKeyError as exc:
        assert "weather_agent" in format_missing_api_key_error(exc)
    else:
        raise AssertionError("ChatManager 应该在建图前拦下缺失的 API Key")

    print("[OK] 缺 API Key：点名主 Agent 与具体子 Agent，且不把未缺失的 Agent 列进去")


async def _test_missing_api_key_blocks_build_before_mcp() -> None:
    config = _make_config(
        main_key="",
        sub_keys={"weather_agent": ""},
        servers=[MCPServerConfig(name="s", url="http://x/mcp")],
    )
    factory_called = False

    def factory(_servers):
        nonlocal factory_called
        factory_called = True
        raise AssertionError("缺 API Key 时不应该先碰 MCP")

    try:
        await gb.build_world(
            config,
            store=InMemoryStore(),
            checkpointer=MemorySaver(),
            mcp_client_factory=factory,
            mcp_tools_mode="strict",
        )
    except MissingApiKeyError as exc:
        text = _format_build_error(exc)
        assert "主 Agent" in text and "weather_agent" in text, text
    else:
        raise AssertionError("缺 API Key 时 build_world 应该失败")
    assert factory_called is False, "缺 API Key 的错误必须在连接 MCP 之前报出来"
    print("[OK] build_world：缺 API Key 在建图最开始就失败，不会误报成 MCP 问题")


async def _test_session_hub_emits_missing_key_message() -> None:
    config = _make_config(main_key="", sub_keys={"weather_agent": ""})
    error = MissingApiKeyError(config.name, find_missing_api_keys(config))

    class Manager:
        def has_runtime(self, agent_id):
            return False

        async def get_runtime(self, agent_id):
            raise error

        async def get_local_runtime(self, agent_id):
            raise error

    hub = SessionHub(Manager())
    ok, _ = await hub.start("offline_agent", "offline_thread", content="你好")
    assert ok is False
    record = hub.get_record("offline_agent", "offline_thread")
    assert record.status == "completed" and record.end_reason == "error"
    messages = [e.get("message", "") for e in record.events if e.get("type") == "error"]
    assert messages, record.events
    assert "主 Agent" in messages[-1] and "子 Agent「weather_agent」" in messages[-1], messages
    assert "请稍后重试" not in messages[-1], messages
    print("[OK] SessionHub：发送消息时 emit 的 error 事件就是点名 Agent 的人话")


def _http_status_error(code: int, url: str) -> httpx.HTTPStatusError:
    request = httpx.Request("POST", url)
    response = httpx.Response(code, request=request)
    return httpx.HTTPStatusError(
        f"Client error '{code} {HTTPStatus(code).phrase}' for url '{url}'",
        request=request,
        response=response,
    )


class _FakeMCPClient:
    def __init__(self, errors: dict[str, BaseException]):
        self.errors = errors
        self.calls: list[str] = []

    async def get_tools(self, *, server_name=None):
        assert server_name is not None
        self.calls.append(server_name)
        raise self.errors[server_name]


async def _test_mcp_failures_are_specific() -> None:
    weather = MCPServerConfig(name="weather", transport="http", url="https://weather.invalid/mcp")
    maps = MCPServerConfig(name="maps", transport="http", url="http://127.0.0.1:9/mcp")
    config = _make_config(servers=[weather, maps])
    unauth = ExceptionGroup(
        "unhandled errors in a TaskGroup",
        [_http_status_error(401, weather.url)],
    )
    fake = _FakeMCPClient({"weather": unauth, "maps": TimeoutError("timed out")})

    try:
        await gb.build_world(
            config,
            store=InMemoryStore(),
            checkpointer=MemorySaver(),
            mcp_client_factory=lambda _servers: fake,
            mcp_tools_mode="strict",
        )
    except MCPConnectionError as exc:
        # 旧口径仍要成立：日志 / 旧测试可以从 RuntimeError 文本看到子 Agent 与 server 名。
        legacy = str(exc)
        assert "MCP 服务器连接失败" in legacy and "weather_agent" in legacy, legacy
        assert "weather" in legacy and "maps" in legacy, legacy
        assert "401 Unauthorized" in legacy and "TimeoutError" in legacy, legacy
        assert exc.sub_agent_name == "weather_agent"
        assert [item["name"] for item in exc.failures] == ["weather", "maps"], exc.failures

        text = _format_build_error(exc)
        for expected in (
            "子 Agent「weather_agent」",
            "MCP「weather」",
            "MCP「maps」",
            "HTTP 401 Unauthorized",
            "鉴权",
            "超时",
            "TimeoutError",
            "https://weather.invalid/mcp",
            "http://127.0.0.1:9/mcp",
            "历史消息的「编辑模式」与「删除全部历史」不需要 MCP",
        ):
            assert expected in text, (expected, text)
        assert "原始错误" in text, text
    else:
        raise AssertionError("MCP 连不上时 build_world 应该失败")
    assert fake.calls == ["weather", "maps"], fake.calls
    print("[OK] MCP 失败：逐项列出子 Agent / MCP 名 / 地址 / 原因 / 原始错误（401 + 超时）")


def _test_failure_reason_classification() -> None:
    http_server = MCPServerConfig(name="github", url="https://api.githubcopilot.com/mcp/")
    auth_failure = diagnose_mcp_failure(
        ExceptionGroup("task group", [_http_status_error(401, http_server.url)]),
        http_server,
    )
    assert auth_failure["name"] == "github" and auth_failure["transport"] == "http"
    assert auth_failure["target"] == http_server.url
    assert "401 Unauthorized" in auth_failure["reason"] and "鉴权" in auth_failure["reason"]
    assert "HTTPStatusError" in auth_failure["raw"]

    not_found = diagnose_mcp_failure(
        RuntimeError("Session terminated"),
        MCPServerConfig(name="wrong_path", url="https://mcp.invalid/mcp"),
        http_trace={"status": 404, "content_type": "text/plain"},
    )
    assert "404 Not Found" in not_found["reason"], not_found

    html = diagnose_mcp_failure(
        TimeoutError(),
        MCPServerConfig(name="web", url="https://mcp.invalid/mcp"),
        http_trace={"status": 200, "content_type": "text/html; charset=utf-8"},
    )
    assert "text/html" in html["reason"] and "不是 MCP 协议响应" in html["reason"], html

    refused = diagnose_mcp_failure(
        httpx.ConnectError("All connection attempts failed"),
        MCPServerConfig(name="local", url="http://127.0.0.1:8888/mcp"),
    )
    assert "无法连接" in refused["reason"] and "端口" in refused["reason"], refused

    dns = diagnose_mcp_failure(
        httpx.ConnectError("getaddrinfo failed"),
        MCPServerConfig(name="dns", url="https://no-such-host.invalid/mcp"),
    )
    assert "DNS" in dns["reason"], dns

    missing_url = diagnose_mcp_failure(
        TypeError("Invalid type for url. Expected str or httpx.URL, got <class 'NoneType'>: None"),
        MCPServerConfig(name="no_url", url=None),
    )
    assert "没有填写" in missing_url["reason"] and "URL" in missing_url["reason"], missing_url

    stdio = MCPServerConfig(
        name="local_tools",
        transport="stdio",
        command="definitely-not-an-installed-mcp-command",
    )
    missing_command = diagnose_mcp_failure(
        FileNotFoundError(2, "The system cannot find the file specified."),
        stdio,
    )
    assert "找不到启动命令" in missing_command["reason"], missing_command
    assert missing_command["target"] == stdio.command
    assert "FileNotFoundError" in missing_command["raw"]

    stdio_closed = diagnose_mcp_failure(RuntimeError("Connection closed"), stdio)
    assert "子进程" in stdio_closed["reason"] and "stderr" in stdio_closed["reason"], stdio_closed
    print("[OK] MCP 原因归类：401 / 404 / 返回 HTML / 连接失败 / DNS / 缺 URL / 命令不存在 / 进程退出")


class _StatusHandler(BaseHTTPRequestHandler):
    status = 404
    body = b"not found"
    content_type = "text/plain"

    def do_POST(self):
        length = int(self.headers.get("content-length") or 0)
        if length:
            self.rfile.read(length)
        self.send_response(self.status)
        self.send_header("Content-Type", self.content_type)
        self.send_header("Content-Length", str(len(self.body)))
        self.end_headers()
        self.wfile.write(self.body)

    def log_message(self, *_args):
        pass


def _serve(status: int) -> tuple[ThreadingHTTPServer, threading.Thread]:
    handler = type("Handler", (_StatusHandler,), {"status": status})
    server = ThreadingHTTPServer(("127.0.0.1", 0), handler)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    return server, thread


async def _test_real_adapter_status_capture() -> None:
    servers = [_serve(404), _serve(401)]
    try:
        for srv, expected_status in zip(servers, (404, 401)):
            url = f"http://127.0.0.1:{srv[0].server_port}/mcp"
            config = MCPServerConfig(name="probe", transport="http", url=url)
            client = gb.build_mcp_client([config])
            # 拿同一个 dict 的引用（不能写 `or {}`：空 dict 为假会换成新对象，读不到后续捕获）。
            trace = client._studio_mcp_http_traces["probe"]
            assert trace == {}, "请求前不应有捕获状态"
            try:
                await asyncio.wait_for(client.get_tools(server_name="probe"), timeout=10)
            except BaseException as exc:  # noqa: BLE001 - 适配器可能抛 ExceptionGroup
                failure = diagnose_mcp_failure(exc, config, http_trace=trace)
                expected = "404 Not Found" if expected_status == 404 else "401 Unauthorized"
                assert expected in failure["reason"], (expected, failure, trace)
                if expected_status == 404:
                    # 适配器自己只给 Session terminated；状态码是新的捕获补出来的。
                    assert "Session terminated" in failure["raw"], failure
            else:
                raise AssertionError(f"假 {expected_status} 端点不应握手成功")
    finally:
        for srv, _thread in servers:
            srv.shutdown()
            srv.server_close()
    print("[OK] 真实适配器：本地 404 / 401 叶子异常的 HTTP 状态码被捕获并写进原因")


async def _test_mcp_check_api_reason() -> None:
    from app.api.agents import CheckMcpBody, mcp_check

    for status, expected, detail in (
        (401, "401 Unauthorized", "鉴权"),
        (404, "404 Not Found", "地址不存在"),
    ):
        srv, _thread = _serve(status)
        try:
            url = f"http://127.0.0.1:{srv.server_port}/mcp"
            result = await mcp_check(CheckMcpBody(transport="http", url=url, headers={}))
            assert result["ok"] is False, result
            assert expected in result["error"], result
            assert detail in result["error"] and "原始错误" in result["error"], result
        finally:
            srv.shutdown()
            srv.server_close()
    print("[OK] /api/mcp-check：401 / 404 红灯原因也改成中文归类，并保留原始错误")


def _test_build_mcp_client_shapes() -> None:
    client = gb.build_mcp_client(
        [
            MCPServerConfig(name="no_args", transport="stdio", command="echo", args=[]),
            MCPServerConfig(name="remote", transport="http", url="http://127.0.0.1:9/mcp"),
        ]
    )
    stdio = client.connections["no_args"]
    assert stdio["args"] == [], stdio
    assert "httpx_client_factory" in client.connections["remote"]
    assert set(getattr(client, "_studio_mcp_http_traces", {})) == {"remote"}
    print("[OK] build_mcp_client：stdio 空 args 也传 args 键；HTTP 连接带状态捕获工厂")


async def main() -> int:
    _test_missing_api_keys()
    await _test_missing_api_key_blocks_build_before_mcp()
    await _test_session_hub_emits_missing_key_message()
    _test_failure_reason_classification()
    await _test_mcp_failures_are_specific()
    await _test_real_adapter_status_capture()
    await _test_mcp_check_api_reason()
    _test_build_mcp_client_shapes()

    generic = _format_build_error(ValueError("unexpected boom"))
    assert "ValueError" in generic and "unexpected boom" in generic, generic
    assert "请稍后重试" not in generic, generic
    print("[OK] 未知构建错误也带具体类型与原因，不再只有通用一句话")

    print("verify_build_error_messages: OK")
    return 0


if __name__ == "__main__":
    raise SystemExit(asyncio.run(main()))
