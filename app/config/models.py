"""多 agent 配置模型（pydantic v2）。

一份 MultiAgentConfig 就是"一个 multi-agent"的全部定义，
落盘为 configs/<agent_id>.json。用户通过 GUI 表单填写，不直接接触 JSON。
"""

from __future__ import annotations

from typing import Any, Literal

from pydantic import BaseModel, Field, field_validator  # BID086: field_validator

from app.config.db_names import join_conn_string

DEFAULT_HTML_REPORT_PROMPT = (
    "不错，请把你的回答输出为一份html文件，使用你所拥有的FileTools，自拟文件名。"
)


class PostgresConfig(BaseModel):
    prefix: str = ""
    suffix: str = "?sslmode=disable"
    # 旧版字段：过去用于让每个 multi-agent 各自指定 store 库。
    # 现在所有 multi-agent 统一使用全局 store 数据库（Settings.global_store_database），
    # 保存时由后端覆盖成全局值；保留字段只为兼容旧 configs/*.json。
    store_database: str = "Long_Term_Memory"
    # 身份绑定：会话历史归属哪个库。创建后不可改。
    checkpoint_database: str
    store_namespace: tuple[str, ...] = ("Li", "memories")

    def store_conn_string(self) -> str:
        return join_conn_string(self.prefix, self.store_database, self.suffix)

    def checkpoint_conn_string(self) -> str:
        return join_conn_string(self.prefix, self.checkpoint_database, self.suffix)


class EmbeddingConfig(BaseModel):
    model_name: str = "BAAI/bge-m3"
    device: str = "cpu"
    local_files_only: bool = False
    cache_folder: str = ""
    encode_normalize: bool = True
    dims: int = 1024
    hf_endpoint: str = "https://hf-mirror.com"


class SummaryConfig(BaseModel):
    """主 agent 的阶段性总结/清空历史阈值。"""

    summarize_gap_tokenwise: int = 8 * 10000
    flush_history_tokenwise: int = 60 * 10000
    # 硬上下文上限（tokens）：每次「要发起下一轮模型调用」之前先看上一轮实测的
    # 上下文 token 数，一旦达到该值就先做一次被动全量总结，再继续任务。
    # 用于「模型一直输出、上下文持续膨胀」这种自动阈值来不及拦的场景（如显存极小
    # 的本地部署）；建议设为「硬上下文上限 - 5k~10k」。
    # None = 关闭（不做硬上限保护）。
    solid_summarize_tokenwise: int | None = None
    reserve_message_round: int = 0


class SubSummaryConfig(BaseModel):
    """子 agent 的清空历史阈值。"""

    flush_history_tokenwise: int = 20 * 10000
    # 子 agent 的硬上下文上限（tokens），语义同 SummaryConfig.solid_summarize_tokenwise。
    solid_summarize_tokenwise: int | None = None
    reserve_message_round: int = 4


class ModelConfig(BaseModel):
    """LLM 生成配置：供应商/模型 + 可选采样参数。

    provider_mode 决定 init_chat_model 的构造方式：
    - official: 直接用 ``provider:model`` 前缀走内置 provider。
    - openai_compatible: 固定 model_provider="openai" 并携带 base_url，
      适配任意符合 OpenAI Chat Completion 协议的第三方模型。
    provider_name 是非内置供应商的展示名（如 siliconflow）；内置供应商留空，
    其供应商信息已包含在 ``llm_provider_name`` 的 ``provider:model`` 前缀里。
    采样参数为 None 表示不传（沿用模型默认值）。
    """

    provider_mode: Literal["official", "openai_compatible"] = "official"
    provider_name: str = ""
    base_url: str = ""
    # 只对 openai_compatible 生效：请求 base_url 时不读取环境变量 / 系统全局代理。
    # 本地部署的模型（如 http://127.0.0.1:8000/v1）必须开启，否则 Clash 等代理会
    # 把请求转走，表现为连不上本地 server。主/子 agent 各自配置，互不影响。
    base_url_no_proxy: bool = False
    temperature: float | None = None
    top_k: int | None = None
    top_p: float | None = None
    max_tokens: int | None = None
    repetition_penalty: float | None = None
    # 显式开关：把历史 assistant 消息的 reasoning_content 原样回传给模型。
    # 只对 openai_compatible 生效——部分端点（如阿里云百炼 Qwen3.8 Thinking +
    # 工具调用，preserve_thinking 默认 true）要求每轮完整回传历史思考内容，
    # 缺失或截断会掉性能甚至调用失败。DeepSeek 配置仍由 graph_builder 自动回填，
    # 无需勾选（见 inner_docs/ID29）；复用 v1.3.0 的字段名，旧配置里的 true 继续有效。
    preserve_reasoning_content: bool = False


class FileToolsConfig(BaseModel):
    """文件读写工具配置（主 agent 与子 agent 共用同一套字段）。

    字段语义：
    - ``enabled``：是否向该 agent 注入程序自带的文件读写工具（read_file / write_file /
      edit_file / list_directory / file_search / copy_file / move_file / file_delete）。
      关闭后该 agent 没有任何本地文件读写能力，``root_dir`` 也就不再有任何意义
      （前端会把工作目录填入项置灰，可读不可写）。影响图编译。
    - ``root_dir``：该 agent 读写本地文件的根目录。
    - ``use_main_root``：**仅子 agent 有意义**。为 True 时该子 agent 实时使用主 agent 的
      工作目录（主 agent 的目录改了它也跟着改），自己那份 ``root_dir`` 只是被保留着，
      等开关关掉后继续用。主 agent 忽略该字段。
    """

    enabled: bool = True
    root_dir: str = ""
    use_main_root: bool = False


class MCPServerConfig(BaseModel):
    name: str
    transport: Literal["http", "stdio"] = "http"
    url: str | None = None
    # http transport 的请求头，例如 {"Authorization": "Bearer <token>"}。
    # 远端 MCP（如 GitHub 的 https://api.githubcopilot.com/mcp/）需要鉴权时必填。
    headers: dict[str, str] = Field(default_factory=dict)
    command: str | None = None
    args: list[str] = Field(default_factory=list)
    env: dict[str, str] = Field(default_factory=dict)


class MainAgentConfig(BaseModel):
    system_prompt: str
    api_key: str
    llm_provider_name: str = "deepseek:deepseek-v4-pro"
    model: ModelConfig = Field(default_factory=ModelConfig)
    file_tools: FileToolsConfig = Field(default_factory=FileToolsConfig)
    embedding: EmbeddingConfig = Field(default_factory=EmbeddingConfig)
    summary: SummaryConfig = Field(default_factory=SummaryConfig)
    html_report: bool = False
    html_report_prompt: str = DEFAULT_HTML_REPORT_PROMPT
    react_prompt: bool = True
    # 浏览器接管：开启后向主 agent 注入一组浏览器接管工具（占用上下文，按需开启）。
    # 影响图编译（工具绑定），改动后由 update_agent 的 invalidate 触发重建。
    browser_takeover: bool = False
    # 本字段于BID086引入
    # 允许 Agent 保留的最大标签页数（只在开启浏览器接管时生效）。默认 4，最小 3：
    # 聚焦中的标签页永远不能关，上限设成 1~2 就会逼出「新页和聚焦页只能留一个」的
    # 死结。计数按**浏览器进程**（一个 CDP 端口一张 LRU 表），不按 agent / 会话分。
    browser_tab_max_number: int = 4
    # 记忆读写：开启后向主 agent 注入记忆工具（write_memory / read_memory），
    # 让 agent 能长期存取信息。影响图编译（工具绑定），改动后由 update_agent 的 invalidate 触发重建。
    memory_tools_enabled: bool = True

    # 本函数于BID086引入
    @field_validator("browser_tab_max_number", mode="before")
    @classmethod
    def _coerce_browser_tab_max_number(cls, value):
        """把前端/旧配置里的任意值收敛成 3~50 的整数（非法值回退默认值 4）。

        前端提交的是字符串；旧配置里没有这个字段；手改 JSON 也可能填 0 / 999。
        钳在 3~50 与 ``browser_agent.prefs`` 的口径保持一致，避免两边对不上。
        """
        if value is None or value == "":
            return 4
        try:
            number = int(value)
        except (TypeError, ValueError):
            return 4
        return max(3, min(50, number))


class SubAgentConfig(BaseModel):
    name: str
    # 只有 name 不能直接用作模型工具名时才填写；合规名称不生成、不保存调用名。
    # 保存后与 name 一样锁定，模型工具定义与子图路由通过同一套校验保证唯一。
    call_name: str | None = None
    description: str
    system_prompt: str
    api_key: str
    llm_provider_name: str = "deepseek:deepseek-v4-pro"
    model: ModelConfig = Field(default_factory=ModelConfig)
    mcp_servers: list[MCPServerConfig] = Field(default_factory=list)
    # 子 agent 自己的文件读写工具配置。
    # 老配置里没有这个字段 → 默认「关闭」，保持老版本「子 agent 没有文件读写工具」的行为；
    # 用户在配置页给子 agent 打开后才会在构建子图时注入文件工具。
    file_tools: FileToolsConfig = Field(default_factory=lambda: FileToolsConfig(enabled=False))
    # 消息通道键名，由系统自动生成（父子消息键必须唯一），用户不填。
    state_messages_key: str | None = None
    # 每个子 agent 独立的 token 计数键名，由系统自动生成（父子键必须唯一），用户不填。
    history_token_measure_key: str | None = None
    # 每个子 agent 独立的「提取的总结 AI 消息」键名，由系统自动生成（父子键必须唯一），用户不填。
    extracted_summary_ai_msg_key: str | None = None
    # 每个子 agent 独立的「硬上下文上限」state 键名，由系统自动生成（父子/兄弟键必须唯一），用户不填。
    # 它是「该子 agent 的硬上限 token 数」这个 channel 的名字，与 summary 里的数值分开存。
    solid_summarize_threshold_key: str | None = None
    # 每个子 agent 独立的「硬上限模式」state 键名，由系统自动生成（父子/兄弟键必须唯一），用户不填。
    # 命中硬上限后置 True，收回时（receiving_instruction）读取并复位。
    solid_summarize_mode_key: str | None = None
    summary: SubSummaryConfig = Field(default_factory=SubSummaryConfig)
    react_prompt: bool = True
    # 浏览器接管：开启后向该子 agent 注入一组浏览器接管工具（占用上下文，按需开启）。
    # 约束：主 agent 与所有子 agent 中**只能有一个**开启（同一个会话里主 / 子 agent 共用
    # 同一个浏览器 profile / CDP 端口 / 配色，见 ID91）。配置页勾选任意一个后其余开关
    # 隐藏，保存时 API 还会再校验一次。影响图编译（工具绑定），改动后由 update_agent
    # 的 invalidate 触发重建。
    browser_takeover: bool = False


class OutputConfig(BaseModel):
    stream_output_dir: str = ""


class MultiAgentConfig(BaseModel):
    agent_id: str
    name: str
    postgres: PostgresConfig
    main_agent: MainAgentConfig
    sub_agents: list[SubAgentConfig] = Field(default_factory=list)
    output: OutputConfig = Field(default_factory=OutputConfig)

    @property
    def checkpoint_conn_string(self) -> str:
        return self.postgres.checkpoint_conn_string()

    @property
    def store_conn_string(self) -> str:
        return self.postgres.store_conn_string()

    def browser_takeover_agents(self) -> list[str]:
        """返回开启了浏览器接管的 agent 标识（主 agent 记为 ``"main"``，子 agent 记其 name）。

        设计口径：**主 agent 与所有子 agent 中只能有一个开启**——同一个会话里主 / 子
        agent 共用同一个浏览器 profile / CDP 端口 / 配色（ID91）。正常配置下这里最多
        一个元素；出现多个说明 JSON 被手改过，调用方可据此报错或兜底。
        """
        owners: list[str] = []
        if self.main_agent.browser_takeover:
            owners.append("main")
        for sub in self.sub_agents:
            if sub.browser_takeover:
                owners.append(sub.name)
        return owners

    @property
    def has_browser_takeover(self) -> bool:
        """本 multi-agent 是否需要浏览器（主 agent 或任一子 agent 任一开启即为真）。"""
        return bool(self.browser_takeover_agents())
