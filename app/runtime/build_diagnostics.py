"""构建运行环境失败时的结构化诊断与人话文案。

这里只做纯逻辑（不建图、不联网、不读数据库）：

* ``MissingApiKeyError``：在构建模型前就找出没填 API Key 的主 / 子 Agent；
* ``MCPConnectionError``：逐项记录哪个子 Agent 的哪个 MCP 连不上、为什么；
* ``format_*``：把上面两类异常转成用户能照着排查的中文说明。

会话启动失败时由 ``SessionHub`` 调这里生成前端可见文案；原始堆栈仍由
``SessionHub`` 使用 ``logger.exception`` 写入 ``logs/server.log``。
"""

from __future__ import annotations

import re
from http import HTTPStatus
from typing import Any

from app.config.models import MCPServerConfig, MultiAgentConfig


class MissingApiKeyError(RuntimeError):
    """一个或多个 Agent 的 API Key 为空。"""

    def __init__(self, multi_agent_name: str, missing: list[dict[str, str]]):
        self.multi_agent_name = multi_agent_name or ""
        # 每项：{"role": "main" | "sub", "name": 子 Agent 名称（主 Agent 为空）}
        self.missing = missing
        super().__init__(format_missing_api_key_error(self))


class MCPConnectionError(RuntimeError):
    """某个子 Agent 的一个或多个 MCP server 连接失败。"""

    def __init__(self, sub_agent_name: str, failures: list[dict[str, str]]):
        self.sub_agent_name = sub_agent_name
        # 每项：name / transport / target / reason / raw
        self.failures = failures
        super().__init__(self._legacy_message())

    def _legacy_message(self) -> str:
        """兼容旧格式：日志、离线测试与旧调用方仍可从 RuntimeError 文本里读到归属。"""
        names = ", ".join(
            f"{f.get('name', '')} ({f.get('transport', '')})" for f in self.failures
        )
        details = " | ".join(
            f"{f.get('name', '')}: {f.get('raw', '')}" for f in self.failures
        )
        return (
            f"子 agent [{self.sub_agent_name}] 的 MCP 服务器连接失败：[{names}]，"
            f"请确认这些服务已启动且鉴权配置正确。原始错误: {details}"
        )


def find_missing_api_keys(config: MultiAgentConfig) -> list[dict[str, str]]:
    """返回没有填写 API Key 的 Agent；主 Agent 在前，子 Agent 按配置顺序。"""
    missing: list[dict[str, str]] = []
    if not str(getattr(config.main_agent, "api_key", "") or "").strip():
        missing.append({"role": "main", "name": ""})
    for spec in config.sub_agents or []:
        if not str(getattr(spec, "api_key", "") or "").strip():
            missing.append({"role": "sub", "name": str(getattr(spec, "name", "") or "")})
    return missing


def format_missing_api_key_error(err: MissingApiKeyError) -> str:
    name = (err.multi_agent_name or "").strip()
    if name:
        lines = [
            f"无法初始化该会话的运行环境：Multi-Agent「{name}」里以下 Agent 没有填写 API Key。"
        ]
    else:
        lines = ["无法初始化该会话的运行环境：以下 Agent 没有填写 API Key。"]

    for item in err.missing:
        if item.get("role") == "main":
            lines.append("• 主 Agent：API Key 未填写")
        else:
            lines.append(f"• 子 Agent「{item.get('name', '')}」：API Key 未填写")

    lines.append(
        "请打开这个 Multi-Agent 的配置页，在对应 Agent 的模型设置里补全 API Key，"
        "保存后重试。"
    )
    return "\n".join(lines)


def _one_line(value: Any, limit: int = 500) -> str:
    text = re.sub(r"\s+", " ", str(value or "")).strip()
    if len(text) > limit:
        return text[: limit - 1].rstrip() + "…"
    return text


def _walk_exceptions(exc: BaseException) -> list[BaseException]:
    """展开 ExceptionGroup 与 __cause__/__context__，保留出现顺序。"""
    out: list[BaseException] = []
    seen: set[int] = set()

    def walk(current: BaseException | None) -> None:
        if current is None or id(current) in seen:
            return
        seen.add(id(current))
        out.append(current)
        subs = getattr(current, "exceptions", None)
        if subs:
            for sub in subs:
                if isinstance(sub, BaseException):
                    walk(sub)
        walk(current.__cause__)
        walk(current.__context__)

    walk(exc)
    return out


def _status_code(exc: BaseException) -> int | None:
    response = getattr(exc, "response", None)
    code = getattr(response, "status_code", None)
    if isinstance(code, int):
        return code
    code = getattr(exc, "status_code", None)
    return code if isinstance(code, int) else None


def _leaf_exception(exc: BaseException) -> BaseException:
    """挑一个最适合展示/归类的叶子异常：有 HTTP 响应状态的优先。"""
    candidates = _walk_exceptions(exc)
    for item in candidates:
        if _status_code(item) is not None:
            return item
    for item in candidates:
        if not getattr(item, "exceptions", None):
            return item
    return exc


def describe_mcp_error(exc: BaseException) -> str:
    """把 anyio TaskGroup 的 ExceptionGroup 剥到可读的叶子异常。

    对 HTTP 401/403/400/5xx 等，叶子是带 ``response`` 的 httpx.HTTPStatusError，
    保留它的状态码与 URL；没有状态码时退到第一个叶子（如 ConnectError）。
    """
    leaf = _leaf_exception(exc)
    detail = _one_line(leaf)
    name = type(leaf).__name__
    return f"{name}: {detail}" if detail else name


def _reason_for_http_status(code: int) -> str:
    try:
        phrase = HTTPStatus(code).phrase
    except ValueError:
        phrase = ""
    status_text = f"HTTP {code} {phrase}".strip()
    if code == 401:
        return (
            f"服务器返回 {status_text}：鉴权未通过。请检查该 MCP 的请求头"
            "（如 Authorization / X-API-Key）是否填写正确、是否已过期。"
        )
    if code == 403:
        return (
            f"服务器返回 {status_text}：当前凭据没有访问权限。"
            "请检查请求头、账号权限或 IP 白名单。"
        )
    if code == 404:
        return (
            f"服务器返回 {status_text}：这个地址不存在。"
            "请检查该 MCP 的 URL（尤其是末尾路径）是否填写正确。"
        )
    if code == 400:
        return (
            f"服务器返回 {status_text}：请求被拒绝。可能是 URL 指向的不是兼容的 MCP 端点，"
            "或请求头 / 协议版本不被接受。"
        )
    if code == 405:
        return (
            f"服务器返回 {status_text}：这个地址不接受 MCP 请求。"
            "请确认 URL 指向的是 MCP 端点，而不是普通网页或其他服务。"
        )
    if code == 406:
        return (
            f"服务器返回 {status_text}：服务器不接受当前的请求头。"
            "请检查 Accept、鉴权等请求头是否符合该 MCP 的要求。"
        )
    if code == 429:
        return (
            f"服务器返回 {status_text}：请求被限流。"
            "请稍后重试，或检查该 MCP 服务的调用额度。"
        )
    if 500 <= code <= 599:
        return (
            f"MCP 服务器内部出错（{status_text}）。"
            "请查看该 MCP 服务自己的日志；如果它是本地服务，请确认它已正确启动、依赖齐全。"
        )
    if 400 <= code <= 499:
        return (
            f"服务器返回 {status_text}：MCP 握手被拒绝。"
            "请检查 URL、请求头，以及该 MCP 服务是否兼容当前客户端协议。"
        )
    return f"服务器返回 {status_text}，MCP 握手没有成功。"


def _explain_mcp_failure(
    exc: BaseException,
    server: MCPServerConfig,
    http_trace: dict[str, Any] | None = None,
) -> str:
    transport = getattr(server, "transport", "http")
    url = str(getattr(server, "url", "") or "").strip()
    command = str(getattr(server, "command", "") or "").strip()
    if transport == "http" and not url:
        return "配置不完整：没有填写这个 MCP 的 URL，无法连接。"
    if transport == "stdio" and not command:
        return "配置不完整：没有填写这个 MCP 的启动命令（command），无法启动服务。"

    candidates = _walk_exceptions(exc)
    type_names = {type(item).__name__ for item in candidates}
    text_all = " ".join(_one_line(item) for item in candidates).lower()
    trace = http_trace or {}

    leaf = _leaf_exception(exc)
    status = _status_code(leaf)
    if status is None:
        # 顶层 ExceptionGroup 里可能只有内层；再检查一遍所有候选。
        for item in candidates:
            status = _status_code(item)
            if status is not None:
                break
    if status is None:
        trace_status = trace.get("status")
        if isinstance(trace_status, int):
            status = trace_status

    if status is not None and status != 200:
        return _reason_for_http_status(status)

    content_type = str(trace.get("content_type") or "").lower()
    if status == 200 and content_type and not any(
        marker in content_type for marker in ("json", "event-stream")
    ):
        return (
            f"服务器返回 HTTP 200，但内容是 {content_type}，不是 MCP 协议响应。"
            "URL 可能指向了普通网页或其他服务，请确认填写的是 MCP 端点地址。"
        )

    if (
        "gaierror" in type_names
        or "getaddrinfo failed" in text_all
        or "name or service not known" in text_all
        or "temporary failure in name resolution" in text_all
        or "nodename nor servname" in text_all
        or "failed to resolve" in text_all
    ):
        return (
            "无法解析 MCP 服务器的域名（DNS 解析失败）。"
            "请检查 URL 中的域名拼写、本机网络和 DNS 设置。"
        )

    if (
        any("ssl" in name.lower() or "certificate" in name.lower() for name in type_names)
        or "certificate verify failed" in text_all
        or "ssl:" in text_all
        or "tls" in text_all
    ):
        return (
            "HTTPS 证书校验失败或 TLS 握手失败。"
            "请检查该 MCP 的证书、系统时间，以及代理是否拦截了 HTTPS 连接。"
        )

    if (
        any(
            name in type_names
            for name in (
                "ConnectTimeout",
                "ReadTimeout",
                "WriteTimeout",
                "PoolTimeout",
                "TimeoutError",
                "TimeoutException",
            )
        )
        or "timed out" in text_all
        or "timeout" in text_all
    ):
        return (
            "等待 MCP 响应超时。MCP 服务可能没有启动、被网络或代理阻断，或服务卡住了；"
            "请确认该 MCP 服务正常，并检查 URL 是否正确。"
        )

    if "FileNotFoundError" in type_names:
        return (
            f"找不到启动命令「{command}」。请检查命令是否拼对，"
            "以及它是否已经安装并在 PATH 中。"
        )
    if "PermissionError" in type_names:
        return (
            f"没有权限执行启动命令「{command}」。"
            "请检查文件权限，或安全软件是否拦截了它。"
        )

    if "session terminated" in text_all or "session has been terminated" in text_all:
        return (
            "MCP 会话在握手完成前被服务端终止。常见原因是 URL 路径不对（例如返回 404）、"
            "该地址不是兼容的 MCP 端点，或服务端内部出错；请结合原始错误和该 MCP 服务的日志检查。"
        )

    if (
        "connection closed" in text_all
        or "connection reset" in text_all
        or "connection aborted" in text_all
        or "server disconnected" in text_all
        or "remote protocol error" in text_all
        or "eof occurred" in text_all
        or "broken pipe" in text_all
        or any(
            name in type_names
            for name in ("RemoteProtocolError", "ServerDisconnectedError")
        )
    ):
        if transport == "stdio":
            return (
                "MCP 子进程退出或关闭了连接。通常是启动命令 / 参数有误、缺少依赖，"
                "或进程启动后立即报错退出；请查看该 MCP 服务自身的 stderr 日志。"
            )
        return (
            "连接在 MCP 握手过程中被关闭或中断。对方可能不是兼容的 MCP 服务、"
            "服务启动后立即退出，或网络中间设备断开了连接；请检查 URL 路径和该 MCP 服务的日志。"
        )

    if (
        "ConnectError" in type_names
        or "ConnectionError" in type_names
        or "connection refused" in text_all
        or "all connection attempts failed" in text_all
        or "actively refused" in text_all
        or "winerror 10061" in text_all
    ):
        return (
            "无法连接到 MCP 服务器：连接被拒绝或目标地址不可达。"
            "请确认 MCP 服务已启动、URL 的地址和端口正确，并检查本机网络和代理。"
        )

    if "args" in text_all and "required" in text_all and transport == "stdio":
        return (
            "MCP 启动配置不完整：stdio 连接缺少 args（启动参数）。"
            "请在 MCP 配置里检查启动命令与参数。"
        )
    if "Unsupported transport" in text_all or "unsupported transport" in text_all:
        return (
            "MCP 配置里的连接方式（transport）不受支持。"
            "本项目只支持 http 和 stdio；请改成其中一种。"
        )
    if (
        "unsupportedprotocol" in text_all
        or "unsupported protocol" in text_all
        or "invalid url" in text_all
        or "invalid type for url" in text_all
    ):
        return (
            "MCP 的 URL 格式不正确。请填写完整的 http:// 或 https:// 地址。"
        )

    detail = _one_line(leaf, 300)
    if detail:
        return f"发生了未归类的连接错误（{type(leaf).__name__}）：{detail}"
    return f"发生了未归类的连接错误（{type(leaf).__name__}）。"


def diagnose_mcp_failure(
    exc: BaseException,
    server: MCPServerConfig,
    *,
    http_trace: dict[str, Any] | None = None,
) -> dict[str, str]:
    """生成单个 MCP server 的失败明细。"""
    transport = getattr(server, "transport", "http")
    if transport == "http":
        target = str(getattr(server, "url", "") or "").strip()
    else:
        target = str(getattr(server, "command", "") or "").strip()
    return {
        "name": str(getattr(server, "name", "") or ""),
        "transport": str(transport or ""),
        "target": target,
        "reason": _explain_mcp_failure(exc, server, http_trace=http_trace),
        "raw": describe_mcp_error(exc),
    }


def format_mcp_connection_error(err: MCPConnectionError) -> str:
    lines = [
        f"无法初始化该会话的运行环境：子 Agent「{err.sub_agent_name}」的 MCP 服务连接失败。"
    ]
    for index, failure in enumerate(err.failures, 1):
        name = failure.get("name") or "未命名"
        transport = failure.get("transport") or ""
        transport_label = "HTTP" if transport == "http" else transport
        target = failure.get("target") or "（未填写）"
        target_label = "地址" if transport == "http" else "启动命令"
        lines.append(
            f"{index}. MCP「{name}」（{transport_label}，{target_label}：{target}）"
        )
        lines.append(f"   原因：{failure.get('reason') or '未知原因'}")
        lines.append(f"   原始错误：{failure.get('raw') or '（没有更具体的信息）'}")
    lines.append(
        "请按上面的原因检查对应 MCP 的配置或服务状态，修复后重试。"
    )
    lines.append(
        "（历史消息的「编辑模式」与「删除全部历史」不需要 MCP，可以照常使用。）"
    )
    return "\n".join(lines)
