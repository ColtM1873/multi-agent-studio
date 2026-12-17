"use strict";

/* ================= 常量 ================= */
const DEFAULT_HTML_PROMPT = "不错，请把你的回答输出为一份html文件，使用你所拥有的FileTools，自拟文件名。";
const EMB_OPTIONS = ["BAAI/bge-m3", "BAAI/bge-large-zh-v1.5", "BAAI/bge-small-zh-v1.5"];

const HF_OPTIONS = [
  { v: "", label: "官方 huggingface.co" },
  { v: "https://hf-mirror.com", label: "hf-mirror（国内镜像）" },
];
const SSL_OPTIONS = [
  { v: "", label: "无字符串（视数据库设置启用/关闭 SSL）" },
  { v: "?sslmode=prefer", label: "prefer（有 SSL 就启用，无则明文）" },
  { v: "?sslmode=require", label: "require（必须 SSL，不校验证书）" },
  { v: "?sslmode=verify-ca", label: "verify-ca（校验 CA 证书）" },
  { v: "?sslmode=verify-full", label: "verify-full（校验 CA + 主机名）" },
];

// 已内置集成（requirements 已安装对应 langchain 包）的 provider 前缀
const OFFICIAL_PROVIDERS = ["openai", "anthropic", "deepseek", "google_genai"];
const isOfficialProvider = (name) => OFFICIAL_PROVIDERS.includes(String(name || "").trim().toLowerCase());

// 导出会话加密的固定前缀：密码少于 10 个字符时后端会自动拼在密码前面。
// 必须与 app/services/session_archive.py 的 PASSWORD_PREFIX 完全一致（仅用于界面展示）。
const SESSION_PASSWORD_PREFIX = "Multi-Agent-Studio-Session-Password";

/* 把历史配置里的 llm_provider_name 拆成「供应商 + 模型名」。
 * 内置供应商存的是 provider:model；OpenAI 兼容模式只存裸模型名。 */
function splitModelRef(ref) {
  const raw = String(ref || "").trim();
  const i = raw.indexOf(":");
  if (i > 0) return { provider: raw.slice(0, i).trim(), model: raw.slice(i + 1).trim() };
  return { provider: "", model: raw };
}

function modelDisplayParts(llmName, mc) {
  mc = mc || {};
  const isCompat = mc.provider_mode === "openai_compatible";
  if (isCompat) {
    // 兼容模式存的是裸模型名，不能按冒号拆分（模型名本身可能含冒号）。
    // 旧版第三方配置没有单独的供应商字段，用 custom 兜底，避免误判成内置供应商。
    return {
      provider: String(mc.provider_name || "").trim() || "custom",
      model: String(llmName || "").trim(),
    };
  }
  return splitModelRef(llmName);
}
// 可选采样参数：int 标记是否取整（top_k / max_tokens 为整数）；desc/range 为提示文案
const EXTRA_PARAMS = [
  {
    key: "temperature", int: false, min: "0", step: "0.1",
    desc: "采样温度：值越高输出越随机、越发散，越低越确定、越保守。",
    range: "小数，常见范围 0.0 ~ 2.0",
  },
  {
    key: "top_k", int: true, min: "1", step: "1",
    desc: "Top-K 采样：仅从概率最高的 K 个 token 中抽样。",
    range: "正整数，常见范围 1 ~ 100",
  },
  {
    key: "top_p", int: false, min: "0", step: "0.01",
    desc: "Top-P（核）采样：取累计概率达到 p 的最小 token 集合。",
    range: "小数，范围 0.0 ~ 1.0",
  },
  {
    key: "max_tokens", int: true, min: "1", step: "1",
    desc: "单次回复的最大输出 token 数。",
    range: "正整数",
  },
  {
    key: "repetition_penalty", int: false, min: "0", step: "0.1",
    desc: "重复惩罚：大于 1 时抑制已出现内容的重复。",
    range: "小数，常见范围 0.0 ~ 2.0（1.0 为不惩罚）",
  },
];

/* ================= i18n ================= */
let lang = localStorage.getItem("lang") || "zh";
const I18N_EN = {
  "<数据库名>": "<database name>",
  "Agent 回答中…": "Agent is answering…",
  "Agent 思考中…": "Agent is thinking…",
  "主 agent": "Main agent",
  "{actor} 思考中": "{actor} is thinking",
  "{actor} 回答中": "{actor} is answering",
  "{actor} 编辑工具调取指令": "{actor} is composing a tool call",
  "{actor} 给子 agent 发布任务": "{actor} is dispatching a task to a sub-agent",
  "{actor} 等待工具执行完毕": "{actor} is waiting for the tool to finish",
  "未调用": "Not called",
  "等待输出…": "Waiting for output…",
  "选择子 agent": "Select sub-agent",
  "Embedding 模型离线模式": "Embedding offline mode",
  "HTML 报告生成 prompt": "HTML report generation prompt",
  "MCP 服务器": "MCP server",
  "Multi-Agent 配置": "Multi-Agent configurations",
  "SSL 模式": "SSL mode",
  "WebSocket 连接失败": "WebSocket connection failed",
  "agent 回复完成时播放的提示音，切换即试听。": "Chime played when the agent finishes replying; switch to preview.",
  "ber（下滑音）": "ber (descending)",
  "checkpoint 库": "checkpoint database",
  "chime（双音上行）": "chime (rising two-tone)",
  "ding（清脆单音）": "ding (crisp single tone)",
  "embedding 模型": "embedding model",
  "embedding 维度": "embedding dimension",
  "embedding 缓存目录": "embedding cache directory",
  "embedding 镜像": "embedding mirror",
  "hf-mirror（国内镜像）": "hf-mirror (China mirror)",
  "prefer（有 SSL 就启用，无则明文）": "prefer (SSL if available, plaintext otherwise)",
  "require（必须 SSL，不校验证书）": "require (SSL required, no certificate verification)",
  "verify-ca（校验 CA 证书）": "verify-ca (verify CA certificate)",
  "verify-full（校验 CA + 主机名）": "verify-full (verify CA + hostname)",
  "DeepSeek 思考模式 + 工具调用时，官方 LangChain 会丢弃历史思考内容、可能偶发 400。勾选后在本项目内运行时回填该内容（不改动官方库）。": "In DeepSeek thinking mode with tool calls, official LangChain drops historical reasoning content, which can cause intermittent 400s. When enabled, this project restores it at runtime (the official library is not modified).",
  "启用 DeepSeek reasoning_content 保留修复": "Enable DeepSeek reasoning_content preservation fix",
  "✅ 回复已完成": "✅ Reply completed",
  "万": "×10,000",
  "下载 embedding 模型时使用的 HuggingFace 镜像源；国内推荐 hf-mirror。": "HuggingFace mirror used when downloading the embedding model; hf-mirror is recommended in China.",
  "不会删除数据库里的会话历史": "Conversation history in the database will not be deleted",
  "个": "",
  "主 agent": "main agent",
  "主 agent 的系统提示词，定义其角色与行为。": "System prompt for the main agent, defining its role and behavior.",
  "主 agent 输出完后，询问是否将结果生成 HTML 报告。": "After the main agent finishes, ask whether to generate an HTML report from the result.",
  "主会话": "Main conversation",
  "主机:port": "host:port",
  "主模型": "Main model",
  "云端/企业库请选择 SSL 模式": "For cloud/enterprise databases, choose an SSL mode",
  "仅鼠标（Enter 只换行）": "Mouse only (Enter adds a newline)",
  "会话": "Conversations",
  "会话历史归属的库名，即连接串里最后一个 / 后面的那一段（如 postgresql://…:5432/这里）。保存时如果该库不存在，程序会自动创建；创建后不可更改。": "Database that holds the conversation history, i.e. the segment after the last / in the connection string (e.g. postgresql://…:5432/this-part). If it does not exist, the app creates it automatically when saving. Cannot be changed after creation.",
  "例如 C:\\Agent_WorkPlace": "e.g. C:\\Agent_WorkPlace",
  "例如 my-agent": "e.g. my-agent",
  "例如 my_agent_checkpoints": "e.g. my_agent_checkpoints",
  "例如 postgresql://user:passwd@localhost:5432/": "e.g. postgresql://user:passwd@localhost:5432/",
  "例如 sk-...": "e.g. sk-...",
  "例如 web_search_agent": "e.g. web_search_agent",
  "例如 研究助理": "e.g. Research Assistant",
  "例如：你是一名研究助理，负责理解用户问题，将复杂任务拆解并委派给合适的子 agent，汇总后给出结构化、准确的回答。请使用中文。": "e.g. You are a research assistant who understands user questions, breaks down complex tasks and delegates them to suitable sub-agents, then summarizes into structured, accurate answers. Please respond in Chinese.",
  "例如：你是一名联网搜索子 agent，负责为主 agent 检索网页信息，最终输出检索到的原文或相关片段。": "e.g. You are a web search sub-agent that retrieves web information for the main agent and outputs the original text or relevant excerpts.",
  "例如：负责联网搜索，将需要查询的内容与注意事项告知它，它会返回检索到的原文片段。": "e.g. Handles web search; tell it what to search and any caveats, and it returns the retrieved excerpts.",
  "保存": "Save",
  "修改未保存时提醒": "Warn on unsaved changes",
  "停止": "Stop",
  "停止中": "Stopping…",
  "共": "Total",
  "创建后不可增删改名": "Sub-agents cannot be added/removed/renamed after creation",
  "创建后不可更改": "Cannot be changed after creation",
  "删除": "Delete",
  "加载Embedding模型中": "Loading embedding model…",
  "加载中…": "Loading…",
  "加载历史中…": "Loading history…",
  "千": "×1,000",
  "协议": "Protocol",
  "参数，逗号分隔（stdio）": "Arguments, comma-separated (stdio)",
  "发送": "Send",
  "发送失败，消息已保留在输入框": "Send failed; message kept in the input box",
  "发送消息后自动跟随最新输出": "Auto-follow the latest output after sending",
  "发送新消息后，聊天区自动下滑到最新消息并跟随流式输出；鼠标上滑即可停止跟随，方便回看历史，不会像图钉那样锁死。": "After you send a message, the chat area scrolls to the latest message and follows the streaming output. Scroll up to stop following and review history — unlike the pin button, it does not lock.",
  "发送键": "Send key",
  "发送，": "to send, ",
  "取消": "Cancel",
  "返回": "Back",
  "本次Agent循环失败/被中断，是否将 原发送信息回填？": "This agent run failed or was interrupted. Restore the original sent message?",
  // 失败回填气泡里的补充提醒。只有后端只读确认了「checkpoint 尾部就是那条还没被回复的
  // 用户消息」时才会显示：此时直接重发原文是安全的——半截 AIMessage 从未落库，重发时
  // 主图入口 we_dont_want_unresponded_human_msg 会自动削掉尾部连续未回复的旧 HumanMessage。
  "可以考虑在网络稳定之后，直接原样重发。\n程序会自动清除 助手 发到一半被截断的消息，以及你之前发送的 没有被完整回复的消息。": "You can just resend the exact same message once your network is stable.\nThe program will automatically clear the assistant reply that was cut off halfway, and your earlier message that never got a complete reply.",
  "回填": "Restore",
  "丢弃": "Discard",
  "可增删": "Can add/remove",
  "名称": "Name",
  "向量维度；bge-m3 为 1024，换模型需对应调整。": "Vector dimension; 1024 for bge-m3, adjust if you change models.",
  "否": "No",
  "启用 HTML 报告": "Enable HTML report",
  "吸附记忆条数": "Memories to attach",
  "命令（stdio）": "Command (stdio)",
  "唯一标识，用作配置文件名 configs/&lt;id&gt;.json，创建后不可更改。": "Unique ID, used as the config filename configs/&lt;id&gt;.json. Cannot be changed after creation.",
  "回复完成提示音": "Reply completion chime",
  "基本信息": "Basic info",
  "子 agent": "sub-agent",
  "子 agent 标识，会作为工具名呈现给主 agent，创建后不可更改。": "Sub-agent ID, shown to the main agent as a tool name. Cannot be changed after creation.",
  "完整连接串示例": "Full connection string example",
  "官方 huggingface.co": "Official huggingface.co",
  "工具结果": "Tool result",
  "工具调用": "Tool call",
  "已保存": "Saved",
  "已关闭 Embedding 模型离线模式：每次打开会联网校验。若已获取模型缓存，建议重新开启以跳过校验。": "Embedding offline mode disabled: it verifies online every time it opens. If you already have the model cached, re-enable it to skip verification.",
  "已创建": "Created",
  "已删除": "Deleted",
  "已设为默认配置": "Set as default configuration",
  "库名": "Database name",
  "开启后，主 agent 收到用户消息时会先从记忆库语义检索 N 条相关记忆，附在用户消息里一起传入。此设置影响图编译，进入某个 multi-agent 后不可改动，需退回主界面。": "When enabled, the main agent retrieves N relevant memories from the memory store and attaches them to the user message. This affects graph compilation and cannot be changed after entering a multi-agent; go back to the main screen.",
  "开启 ReAct Prompt": "Enable ReAct Prompt",
  "用于长程多工具调用的严肃任务处理场景；日常聊天可关闭以节省 token 并加快响应。": "For serious task scenarios involving long-range, multi-tool calls; disable for everyday chat to save tokens and speed up responses.",
  "恢复默认": "Restore default",
  "换行键": "Newline key",
  "换行）": "to break)",
  "描述该子 agent 能力，作为工具描述呈现给主 agent。": "Describes the sub-agent's capability, shown to the main agent as a tool description.",
  "数据库名": "Database name",
  "数据库地址": "Database address",
  "主Agent工作目录": "Main agent working directory",
  "文件工具": "File tools",
  "PDF 表格提取": "PDF table extraction",
  "新建 / 编辑 multi-agent 时，空输入框显示灰色示例文字，帮助快速上手。": "When creating/editing a multi-agent, empty inputs show gray example text to help you get started.",
  "新建 multi-agent": "New multi-agent",
  "新建会话": "New conversation",
  "无": "None",
  "未发送消息": "No messages sent yet",
  "无字符串（视数据库设置启用/关闭 SSL）": "No string (SSL enabled/disabled by database settings)",
  "无需提前下载，首次配置会自动下载（需连接 Hugging Face Hub，国内网络可能连不上）。若已离线缓存过，可在下方缓存目录直接使用。": "No need to download in advance; it downloads automatically on first setup (requires connecting to Hugging Face Hub, which may be blocked in China). If already cached, use the cache directory below.",
  "是": "Yes",
  "显示名称，创建后不可更改（与历史会话绑定）。": "Display name, cannot be changed after creation (bound to conversation history).",
  "显示输入示例（灰色占位字）": "Show input examples (gray placeholders)",
  "显示「注入当前日期」按钮": "Show the \"Inject current date\" button",
  "开启后，聊天输入框右侧会出现「注入当前日期」按钮；开启该按钮后，发送消息时会在用户消息前面拼接当前日期。": "When enabled, an \"Inject current date\" button appears next to the chat input. When that button is on, the current date is prepended to your message when sending.",
  "注入当前日期": "Inject current date",
  "开启后，发送消息时会在用户消息前面拼接当前日期。": "When enabled, the current date is prepended to your message when sending.",
  "显示「注入当前时间」按钮": "Show the \"Inject current time\" button",
  "开启后，聊天输入框右侧会出现「注入当前时间」按钮；开启该按钮后，发送消息时会在用户消息前面拼接当前时间。": "When enabled, an \"Inject current time\" button appears next to the chat input. When that button is on, the current time is prepended to your message when sending.",
  "注入当前时间": "Inject current time",
  "开启后，发送消息时会在用户消息前面拼接当前时间。": "When enabled, the current time is prepended to your message when sending.",
  "显示「代码输入模式」按钮": "Show the \"Code input mode\" button",
  "开启后，聊天输入框右侧会出现「代码输入模式」按钮；开启该按钮后，在输入框内按 Tab 会插入 4 个空格（而不是切换焦点）。": "When enabled, a \"Code input mode\" button appears next to the chat input. When that button is on, pressing Tab inside the input inserts 4 spaces instead of moving focus.",
  "代码输入模式": "Code input mode",
  "开启后，在输入框内按 Tab 会插入 4 个空格宽的缩进（可一次退格整块删除），而不是把焦点切换到下一个按钮。": "When enabled, pressing Tab inside the input inserts a 4-space-wide indent (removable with a single Backspace) instead of moving focus to the next button.",
  "发送框设置": "Message input settings",
  "用于集中管理聊天输入框相关的显示与注入开关。": "Manage display and injection switches related to the chat input box.",
  "开启常用prompt注入功能": "Enable common-prompt injection",
  "开启后，会话页会出现「注入常用prompt」「编辑会话常用prompt」按钮，主界面会出现「编辑全局常用prompt」按钮；关闭后这三个按钮都不再显示，但已保存的全局常用 prompt 库与每个会话的设置都会一直保留。": "When enabled, the chat view shows the \"Inject common prompt\" and \"Edit session common prompt\" buttons, and the main screen shows \"Edit global common prompts\". When disabled these three buttons are hidden, but the saved global prompt library and each session's setting are always kept.",
  "注入常用prompt": "Inject common prompt",
  "编辑全局常用prompt": "Edit global common prompts",
  "编辑会话常用prompt": "Edit session common prompt",
  "会话常用prompt": "Session common prompt",
  "会话常用prompt显示行数": "Lines shown for session common prompts",
  "常用 prompt": "Common prompts",
  "会话页「编辑会话常用prompt」弹窗里，每条常用 prompt 最多显示的行数（1~50，默认 10）。超出的行会被裁掉，并在最后一行末尾显示省略号；想看全文可点该条右侧的「编辑」，在独立编辑窗口里查看。": "How many lines each common prompt may show in the session \"Edit session common prompt\" dialog (1-50, default 10). Extra lines are clipped and end with an ellipsis; click Edit on the entry to see the full text in the separate editor window.",
  "点击开启：发送时把当前会话的常用 prompt 拼接到消息中（日期行下方、你输入的内容上方）": "Click to enable: this session's common prompt is inserted into your message when sending (below the date line, above your own input).",
  "已开启：发送时会把当前会话的常用 prompt 拼接到消息中（日期行下方、你输入的内容上方；发送后自动关闭）": "On: this session's common prompt will be inserted into your message when sending (below the date line, above your own input; turns off automatically after sending).",
  "当前会话还没有设置常用 prompt，请先点「编辑会话常用prompt」设置。": "This session has no common prompt yet. Click \"Edit session common prompt\" to set one first.",
  "用于当前会话：开启「注入常用prompt」后，发送消息时会把下方内容拼接到消息中（日期行下方、你输入的内容上方）。内容取自全局常用prompt库里本会话指向的那一条，改了会一起变。": "For this session: when \"Inject common prompt\" is on, the content below is inserted into your message when sending (below the date line, above your own input). The content comes from the entry this session points to in the global library, so edits there apply here too.",
  "每条常用 prompt 显示为一个预览框（最多三行，超出部分不显示）；点框内内容会打开一个独立的编辑窗口，在编辑窗口里点「保存」即生效。": "Each common prompt is shown as a preview box (at most three lines; anything beyond is hidden). Click the content to open a separate editor window; click Save there to apply the change.",
  "新增一条": "Add one",
  "全局常用prompt库为空：点下方「+ 新增一条」添加。": "The global common-prompt library is empty. Click \"+ Add one\" below to add an entry.",
  "点击编辑": "Click to edit",
  "编辑常用prompt": "Edit common prompt",
  "新增常用prompt": "Add common prompt",
  "已保存常用 prompt": "Common prompt saved",
  "确定删除这条常用 prompt？删除后，指向它的会话会回到「未设置」。": "Delete this common prompt? Sessions pointing to it will go back to \"not set\".",
  "确定删除这条常用 prompt（当前会话正在使用）？删除后，本会话和所有指向它的会话都会回到「未设置」。": "Delete this common prompt (currently used by this session)? This session and every session pointing to it will go back to \"not set\".",
  "已删除该条常用 prompt": "Common prompt deleted",
  "已删除该条常用 prompt，当前会话已回到「未设置」": "Common prompt deleted; this session is back to \"not set\"",
  "这条常用 prompt 已不存在，请关闭后重新打开": "This common prompt no longer exists. Close and reopen this dialog.",
  "常用 prompt 内容": "Common prompt content",
  "例如：请用简体中文回答，先给结论再给理由。": "e.g. Answer in Simplified Chinese; give the conclusion first, then the reasoning.",
  "直接输入": "Enter manually",
  "从下方全局库中选取一条，作为当前会话的常用 prompt。保存的是「指向该条的指针」：以后在主界面改了这一条，本会话会跟着一起变（该条被删除则本会话回到「未设置」）。每条右侧的「编辑」「删除」会直接修改全局库，删除后所有指向它的会话都会回到「未设置」。": "Pick one entry from the global library below as this session's common prompt. What is saved is a pointer to that entry: editing it on the main screen updates this session too (if that entry is deleted, this session goes back to \"not set\"). The \"Edit\" and \"Delete\" buttons on each row modify the global library directly; once an entry is deleted, every session pointing to it goes back to \"not set\".",
  "直接输入常用prompt": "Type a common prompt",
  "新增常用 prompt 失败": "Failed to add the common prompt",
  "全局常用prompt库为空：可点「直接输入」新建一条，或先到主界面「编辑全局常用prompt」新增条目。": "The global common-prompt library is empty. Click \"Enter manually\" to create one, or add entries via \"Edit global common prompts\" on the main screen first.",
  "请先选取一条常用 prompt": "Please pick a common prompt first",
  "常用 prompt 不能为空": "Common prompt cannot be empty",
  "清空（不设置）": "Clear (none)",
  "已保存当前会话的常用 prompt": "Saved this session's common prompt",
  "已清空当前会话的常用 prompt": "Cleared this session's common prompt",
  "点击查看完整内容": "Click to view the full content",
  "开启浏览器接管功能": "Enable browser takeover",
  "开启后，会向主 agent 注入一组浏览器接管工具（占用上下文）。只有需要让 agent 操作浏览器时才开启。<br/><br/>⚠ 主 agent 与所有子 agent 中只能有一个开启浏览器接管（同一个会话里主 / 子 agent 共用同一个浏览器实例）：勾选这里之后，所有子 agent 的「开启浏览器接管功能」开关都会隐藏；想换成某个子 agent，先取消这里的勾选。<br/><br/>由主 agent 开启时，会话页有「打开浏览器」「提示Agent开始接管浏览器」「隐私遮蔽模式」「注入 敏感信息替换列表」四个常驻按钮；此外，当前会话有归属的存活浏览器时会在「注入 敏感信息替换列表」上方显示「放弃浏览器接管权」，没有归属浏览器但存在被放弃接管权的浏览器时显示「接管已有浏览器」。": "When enabled, a set of browser-takeover tools is injected into the main agent (consuming context). Only turn it on when the agent needs to operate a browser.<br/><br/>⚠ Only one of the main agent and all sub-agents may enable browser takeover (within a conversation the main agent and sub-agents share one browser instance): once this is checked, every sub-agent's \"Enable browser takeover\" switch is hidden; to switch to a sub-agent, uncheck this first.<br/><br/>When enabled on the main agent, the chat page shows four persistent buttons: \"Open browser\", \"Ask the agent to start taking over the browser\", \"Privacy masking mode\" and \"Inject sensitive-info replacement list\"; additionally, \"Relinquish browser ownership\" appears above \"Inject sensitive-info replacement list\" while this conversation owns a live browser, and \"Take over an existing browser\" appears when it owns none but some browser's ownership was relinquished.",
  "开启后，会向该子 agent 注入一组浏览器接管工具（占用上下文）。只有需要让这个子 agent 操作浏览器时才开启。<br/><br/>⚠ 主 agent 与所有子 agent 中只能有一个开启浏览器接管（同一个会话里主 / 子 agent 共用同一个浏览器实例）：主 agent 已开启时这里不会显示；多个子 agent 之间也只能开启一个，勾选后其余开关都会隐藏。<br/><br/>由子 agent 开启时，会话页只显示「打开浏览器」以及按状态出现的「放弃浏览器接管权 / 接管已有浏览器」按钮（「提示Agent开始接管浏览器」「隐私遮蔽模式」「注入 敏感信息替换列表」目前只在主 agent 开启时提供）。": "When enabled, a set of browser-takeover tools is injected into this sub-agent (consuming context). Only turn it on when this sub-agent needs to operate a browser.<br/><br/>⚠ Only one of the main agent and all sub-agents may enable browser takeover (within a conversation the main agent and sub-agents share one browser instance): this switch is not shown when the main agent already enabled it, and only one of several sub-agents may enable it — once checked, the other switches are hidden.<br/><br/>When enabled on a sub-agent, the chat page shows only the \"Open browser\" button plus the state-dependent \"Relinquish browser ownership / Take over an existing browser\" button (\"Ask the agent to start taking over the browser\", \"Privacy masking mode\" and \"Inject sensitive-info replacement list\" are currently available only when the main agent enables takeover).",
  "允许 Agent保留的最大标签页数": "Max tabs the agent may keep",
  "Agent 主动关闭标签页要花掉上下文，实际上很少这么做；于是「目前打开的标签页有哪些」会越列越长、白烧 token。这里设一个上限，超出的标签页按 LRU（最久未使用的先关）自动关闭，并在返回给模型的内容里注明关了哪些。<br/><br/>计数按浏览器进程算：同一个浏览器里的所有标签页都算在内（包括你自己手动打开的），当前聚焦的标签页永不关闭。两个 multi-agent 共用同一个浏览器时，按最近一次配置的 multi-agent 的值为准。<br/><br/>默认 4，最小 3（聚焦页不能关，1~2 会逼出「新页和聚焦页只能留一个」的死结），最大 50。<br/><br/>这一项属于浏览器本身（本 multi-agent 共用一份值）：主 agent 或子 agent 谁开启「开启浏览器接管功能」，它就显示在谁的开关下面。": "Closing tabs costs the agent context, so it rarely does it — and the list of currently open tabs keeps growing, burning tokens for nothing. Set a cap here: tabs beyond it are closed automatically by LRU (least recently used first), and the reply to the model notes which ones were closed.<br/><br/>Tabs are counted per browser process: every tab in that browser counts (including ones you opened yourself), and the focused tab is never closed. If two multi-agents share one browser, the value configured most recently applies.<br/><br/>Default 4, minimum 3 (the focused tab cannot be closed; 1–2 would force a dead end where the new tab and the focused tab cannot coexist), maximum 50.<br/><br/>This cap belongs to the browser itself (one shared value per multi-agent): it is shown under the switch of whichever agent (main or sub) enables browser takeover.",
  "开启记忆读取/写入功能": "Enable memory read/write",
  "开启后，会向主 agent 注入记忆读写工具（write_memory / read_memory），让 agent 能长期存取与检索信息；关闭后主 agent 不再拥有记忆读写工具。此设置影响图编译；「记忆吸附」是另一项功能，不受本开关影响。": "When enabled, memory read/write tools (write_memory / read_memory) are injected into the main agent so it can store and retrieve information long-term; when disabled the main agent no longer has memory read/write tools. This affects graph compilation; \"memory attachment\" is a separate feature and is not affected by this switch.",
  "开启文件读写功能": "Enable file read/write",
  "开启后，会向该 agent 注入文件读写工具（read_file / write_file / edit_file / list_directory / file_search 等）。关闭后该 agent 不再拥有任何本地文件读写能力，下方的工作目录相关内容也会一起隐藏。此设置影响图编译。": "When enabled, file read/write tools (read_file / write_file / edit_file / list_directory / file_search, etc.) are injected into this agent. When disabled the agent has no local file access at all and the working-directory options below are hidden as well. This affects graph compilation.",
  "主Agent读写本地文件的根目录；仅在「开启文件读写功能」打开时生效。": "Root directory where the main agent reads/writes local files; only takes effect when \"Enable file read/write\" is on.",
  "子Agent工作目录": "Sub-agent working directory",
  "该子 agent 读写本地文件的根目录，可以与其他子 agent、主 agent 都不相同；仅在它自己的「开启文件读写功能」打开时生效。": "Root directory where this sub-agent reads/writes local files. It may differ from the main agent and from other sub-agents; only takes effect when this sub-agent's own \"Enable file read/write\" is on.",
  "使用主agent工作目录": "Use main agent working directory",
  "开启后，本子 agent 直接使用主 agent 的工作目录（主 agent 的目录改了，这里也跟着改）；下方「子Agent工作目录」填入项会隐藏。": "When enabled, this sub-agent uses the main agent's working directory directly (if the main directory changes later, this follows). The \"Sub-agent working directory\" field below is then hidden.",
  "简化 文件读写功能 配置选项": "Simplify file read/write options",
  "开启后回到老版本方式：主 agent 恒拥有文件读写工具、子 agent 恒没有；配置页不再显示「开启文件读写功能」「使用主agent工作目录」「子Agent工作目录」，主Agent工作目录始终可编辑。关闭后，主 / 子 agent 各自都能单独开启文件读写功能并设置自己的工作目录。": "When enabled, the old behaviour returns: the main agent always has the file tools and sub-agents never do; the editor no longer shows \"Enable file read/write\", \"Use main agent working directory\" or \"Sub-agent working directory\", and the main agent working directory stays editable. When disabled, the main agent and every sub-agent can each enable the file tools and set their own working directory.",
  "显示浏览器接管说明弹窗": "Show the browser-takeover intro popup",
  "每次打开浏览器时，弹窗说明红色浮动按钮（停止/继续）的作用。关闭后不再弹出。": "Each time the browser is opened, show a popup explaining the red floating button (Stop/Continue). Turn off to suppress it.",
  "显示浏览器暂停悬浮球": "Show browser pause floating ball",
  "开启后，浏览器接管期间屏幕上会显示一个始终置顶的「暂停 / 继续」悬浮球（默认在右上角，可拖动；用于随时叫停 Agent 的浏览器操作）；关闭后不再显示，避免遮挡视线或在前台操作时误点到暂停。悬浮球本质是一个刹车：关闭它等于选择继续，因此关闭时会自动把所有会话切换为「继续」状态。默认开启。": "When on, an always-on-top \"Pause / Continue\" ball is shown on screen while the browser is taken over (top-right by default, draggable; it lets you stop the agent's browser actions at any time); when off it is hidden, so it neither blocks your view nor catches accidental clicks. The ball is a brake: hiding it means choosing to continue, so turning it off automatically switches every session back to \"Continue\". On by default.",
  "提示Agent开始接管浏览器": "Ask the agent to start taking over the browser",
  "打开浏览器": "Open browser",
  "浏览器已打开（当前只支持接管一个浏览器）": "Browser already open (only one browser can be taken over)",
  "继续": "Continue",
  "拖动": "Drag",
  "拖动调整大小": "Drag to resize",
  "拖动移动": "Drag to move",
  "浏览器接管说明": "Browser takeover guide",
  "知道了": "Got it",
  "这是「浏览器接管」控制按钮。红色表示 Agent 可以操作浏览器；点击它会把状态切到绿色「继续」，此时 Agent 的所有浏览器操作会被立即暂停，等待你的后续指示。你可以在它旁边的 ✥ 把手处拖动它，避免遮挡页面。再次点击可恢复。": "This is the browser-takeover control. Red means the agent may operate the browser; click it to switch to green \"Continue\", which immediately pauses all browser actions until you give further instructions. Drag the ✥ handle beside it to move it out of the way. Click again to resume.",
  "已在桌面显示一个始终置顶的「停止」悬浮按钮（无论切到哪个应用或页面都能看到）。红色表示 Agent 可以操作浏览器；点击它变成绿色「继续」，此时 Agent 的所有浏览器操作会被立即暂停，等待你的后续指示。可拖动它旁边的 ✥ 把手移动位置，再次点击可恢复。": "A desktop-level, always-on-top \"Stop\" button has been shown (visible no matter which app or page you switch to). Red means the agent may operate the browser; click it to turn green \"Continue\", which immediately pauses all browser actions until you give further instructions. Drag the ✥ handle beside it to move it. Click again to resume.",
  "请先点击「继续」按钮，再提示 Agent 接管浏览器。": "Please click \"Continue\" first, then ask the agent to take over.",
  "打开浏览器失败": "Failed to open the browser",
  "放弃浏览器接管权": "Relinquish browser ownership", // BID114
  "接管已有浏览器": "Take over an existing browser", // BID114
  "放弃对当前浏览器的接管权（浏览器窗口保留，可被其他会话接管）": "Give up control of the current browser (the browser window stays open and can be taken over by another conversation)", // BID114
  "自动接管优先级最高的、已被放弃接管权的浏览器": "Automatically take over the highest-priority browser whose ownership was relinquished", // BID114
  "已放弃浏览器接管权": "Browser ownership relinquished", // BID114
  "已接管浏览器": "Browser taken over", // BID114
  "放弃浏览器接管权失败": "Failed to relinquish browser ownership", // BID114
  "接管已有浏览器失败": "Failed to take over the existing browser", // BID114
  "Agent 正在运行，请等本轮结束后再操作浏览器接管权": "The agent is running; change browser ownership after this round finishes.", // BID114
  "获取当前页面内容失败": "Failed to fetch the current page content",
  "本对话已注入过接管提示（每个对话仅注入一次）": "This conversation already has the takeover hint (only once per conversation).",
  "已开启：发送时会把当前聚焦标签页内容追加到消息之后（发送后自动关闭）": "On: the focused tab's content will be appended after your message when sending (turns off automatically after sending).",
  "正在获取当前页面内容…": "Fetching the current page content…",
  "📋 当前页面内容 注入块": "📋 Current page content injection block",
  "（发送时会自动附加到消息）": "(automatically appended to the message when sending)",
  "编辑敏感信息表单": "Edit sensitive info form",
  "用于浏览器接管：Agent 遇到表单类「可填入元素」时填 <名称>，后台会替换成右侧的真实内容；左侧填「名称」，右侧填「真实内容」。表单里没有的名称会按 Agent 原文原样填入。": "For browser takeover: when the agent fills a form-like \"fillable element\", it writes <name>; the backend replaces it with the real content on the right. Put the name on the left and the real content on the right. Names not in the form are filled exactly as the agent wrote them.",
  "信息名称（表项）": "Info name (field)",
  "实际填入内容": "Actual content to fill",
  "例如 姓名": "e.g. Name",
  "例如 张三": "e.g. John Doe",
  "删除本行": "Delete this row",
  "在下方新增一行": "Add a new row below",
  "确定删除这一行敏感信息吗？": "Delete this sensitive-info row?",
  "注入 敏感信息替换列表": "Inject sensitive-info replacement list",
  "敏感信息替换列表：": "Sensitive-info replacement list:",
  "📋 敏感信息替换列表 注入块": "📋 Sensitive-info replacement list injection block",
  "已开启：发送时会把敏感信息替换列表附加到消息之后（发送后自动关闭）": "On: the sensitive-info replacement list will be appended after your message when sending (turns off automatically after sending).",
  "点击开启：发送时把敏感信息替换列表附加到消息之后，供后台把 <名称> 替换为真实值": "Click to enable: append the sensitive-info replacement list after your message when sending, so the backend can replace <name> with real values.",
  "请遇到如下需要填写的内容时，直接将下述列表中的名称原文加上<>包裹后填入。比如，若下述列表中有「姓名」，那么在遇到「请输入你姓名」之后的可填入元素时，直接填写为<姓名>即可。CDP 在后台实现时，会将下列列表中的名称原文（带<>包裹）替换为真实值；若列表中没有对应名称，则按原文原样填入。": "When you encounter a field to fill, write the name from the list below wrapped in <> and fill that in. For example, if the list contains \"Name\", then for a fillable element after \"Please enter your name\", fill it with <Name>. The CDP backend will replace the wrapped name with the real value; if a name is not in the list, fill it exactly as written.",
  "敏感信息表单为空，请先在主界面「编辑敏感信息表单」中添加": "The sensitive-info form is empty. Please add entries via \"Edit sensitive info form\" on the main screen first.",
  // 这条 key 必须与 app.js 里 buildSensitiveText() 的实际文案逐字一致（含 \n），
  // 否则英文界面下会静默显示中文（原有旧 key 已与代码脱节，故补上正确的一条）。
  "请遇到如下需要填写的内容时，直接将下述列表中的名称原文加上<>包裹后填入。\n比如，若下述列表中有「姓名」，那么在遇到以「请输入你姓名」为提示的可输入元素时，直接填写为<姓名>即可。\nCDP 在后台实现时，会识别使用<>包裹的通义替换词，并将其替换为具体的真实值。": "When you need to fill in a field, write the name from the list below wrapped in <>. For example, if the list contains \"Name\", then for an input whose hint is \"Please enter your name\", fill in <Name>. The CDP backend recognizes such wrapped names and replaces them with the real values.",
  "暂无会话": "No conversations yet",
  "所有会话均已隐藏": "All conversations are hidden",
  "隐藏": "Hide",
  "取消隐藏": "Unhide",
  "已隐藏": "Hidden",
  "显示隐藏对话": "Show hidden conversations",
  "显示隐藏multi-agent配置": "Show hidden multi-agent configs",
  "所有 multi-agent 配置均已隐藏": "All multi-agent configs are hidden",
  "Multi-Agent卡片样式设置": "Multi-agent card style settings",
  "各式颜色设置": "All Color Settings",
  "集中管理界面里的各类颜色与外观：文字、配对符号、Markdown 渲染、浏览器、卡片样式、会话列表按钮、顶部按钮栏、消息侧边线条。每一项点开后单独调整，改完点「保存」生效。": "Manage all colors and appearance in one place: text, paired symbols, Markdown rendering, browsers, card style, conversation-list buttons, the top button bar and message side lines. Open an item to adjust it; click Save to apply.",
  "顶部按钮栏颜色设置": "Top button bar colors",
  "会话页顶部按钮栏里每个按钮的底色与字体颜色，可分别单独设置。底色默认「无颜色」（沿用现在的白底），自定义的底色会自动调淡成一层浅色。": "Background and text color of every button in the conversation view's top button bar, configured separately. The background defaults to \"no color\" (the current white background); a custom background is automatically lightened to a pale tint.",
  "两个字号调整按钮（普通字体、思考字体）不在此列。编辑模式按钮进入编辑模式后显示为「退出编辑模式」，那时的颜色由「退出编辑模式按钮颜色」接管。": "The two font-size controls (body text and reasoning) are not included. In edit mode the edit button turns into \"Exit edit mode\"; its color then comes from \"Exit edit mode button color\".",
  "底色": "Background",
  "底色（会自动调淡成浅色）": "Background (automatically lightened)",
  "字体颜色": "Text color",
  "无颜色（沿用现在的白底）": "No color (keep the current white background)",
  "边框与文字颜色": "Border and text color",
  "会话列表里「重命名」按钮的边框与文字颜色（底色固定为白色），默认黑色。": "Border and text color of the Rename button in the conversation list (background stays white). Defaults to black.",
  "该按钮的显示开关仍在「进阶设置 → 显示重命名按钮」；关闭开关只会隐藏按钮，这里设置的颜色会保留。": "The button's visibility switch stays in Advanced settings → Show rename button. Turning it off only hides the button; the color set here is kept.",
  "进入编辑模式后，顶栏「退出编辑模式」按钮的边框与文字颜色（底色固定为白色），默认与编辑模式徽标一致的绿色。": "Border and text color of the Exit edit mode button in the top bar while in edit mode (background stays white). Defaults to the same green as the edit-mode badge.",
  "「进入编辑模式」按钮本身的配色可在「顶部按钮栏颜色设置」里调整；两个状态是分开的。": "The Enter edit mode button's own colors are configured in \"Top button bar colors\"; the two states are separate.",
  "主会话选择下拉": "Main conversation selector",
  "会话按钮颜色": "Session button colors",
  "导入本机设置": "Import local settings",
  "已导入本机设置": "Local settings imported",
  "导入失败：设置桥接未加载": "Import failed: settings bridge not loaded",
  "将当前界面的本机设置（隐藏列表、卡片外观等）上传到后端保存，用于从旧浏览器迁移。确定继续？": "Upload this interface's local settings (hidden lists, card appearance, etc.) to the backend, for migrating from an old browser. Continue?",
  "调整主界面 multi-agent 卡片的按钮配色 / 样式、绶带与背景，仅本机生效。": "Adjust button colors/styles, ribbon and background of the home-screen multi-agent cards. Applies to this machine only.",
  "显示绶带": "Show ribbon",
  "按钮颜色": "Button colors",
  "按钮样式": "Button style",
  "开启 = 颜色底白字，关闭 = 白底框线": "On = solid color with white text, off = white background with outline",
  "绶带": "Ribbon",
  "颜色": "Color",
  "条数": "Count",
  "卡片背景": "Card background",
  "背景颜色": "Background color",
  "暂无用户消息": "No user messages yet",
  "有未保存的修改，确定离开？": "You have unsaved changes. Leave anyway?",
  "编辑模式中有未保存的修改，请先退出编辑模式并提交或撤销改动后再发送。": "You have unsaved changes in edit mode. Exit edit mode (submit or discard) before sending.",
  "本地模型缓存路径，留空用 Hugging Face 默认缓存。": "Local model cache path; leave empty to use Hugging Face's default cache.",
  "本地连接，自动使用 sslmode=disable": "Local connection, auto sslmode=disable",
  "模型 provider": "Model provider",
  "模型来源": "Model source",
  "模型配置": "Model configuration",
  "模型供应商": "Model provider",
  "模型名称": "Model name",
  "模型标识": "Model ID",
  "请填写模型供应商": "Please enter the model provider",
  "请填写模型名称": "Please enter the model name",
  "非内置供应商需要填写 base_url。": "A non-built-in provider requires base_url.",
  "内置支持：openai / anthropic / deepseek / google_genai。填入其他供应商时，程序会自动按 OpenAI 兼容协议接入，并显示 base_url 选项。": "Built-in support: openai / anthropic / deepseek / google_genai. For any other provider, the app automatically uses the OpenAI-compatible protocol and shows the base_url option.",
  "填写该供应商提供的模型 ID，例如 deepseek-v4-pro、gpt-5、claude-sonnet-4-5。": "Enter the model ID provided by this vendor, e.g. deepseek-v4-pro, gpt-5, or claude-sonnet-4-5.",
  "例如：deepseek-v4-pro": "e.g. deepseek-v4-pro",
  "非内置供应商需要填写；内置供应商会自动使用官方端点。": "Required for non-built-in providers; built-in providers use their official endpoint automatically.",
  "base_url 不走全局代理": "Bypass the global proxy for base_url",
  "本地部署的模型（如 http://127.0.0.1:8000/v1）请勾选「base_url 不走全局代理」，否则请求会走全局代理，连不上本地 server。": "For locally hosted models (e.g. http://127.0.0.1:8000/v1), enable \"Bypass the global proxy for base_url\"; otherwise requests go through the global proxy and cannot reach the local server.",
  "回传思考内容（reasoning_content）": "Send reasoning content back (reasoning_content)",
  "需要每轮收到历史思考内容的端点（如阿里云百炼 Qwen3.8 Thinking + 工具调用）请勾选。思考内容会原样放在 assistant 的 reasoning_content 字段回传，不拼进 content。": "Enable for endpoints that require the full historical reasoning content on every turn (e.g. Alibaba Cloud Bailian Qwen3.8 Thinking with tool calls). Reasoning is sent back verbatim in the assistant message's reasoning_content field and is never merged into content.",
  "思考过程": "Thinking process",
  "思考字号（相对正文）": "Reasoning font size (relative to body)",
  "思考字号减小": "Decrease reasoning font size",
  "思考字号增大": "Increase reasoning font size",
  "正文字号": "Body font size",
  "正文字号减小": "Decrease body font size",
  "正文字号增大": "Increase body font size",
  "进阶设置": "Advanced settings",
  "聊天界面": "Chat interface",
  "会话界面体现浏览器字体主题色": "Show browser text theme color in the conversation view",
  "开启后，会话页顶栏的会话名右侧会显示一个实心小圆点，颜色取该会话浏览器的「字体主题色」（太亮时自动压暗）。关闭时（默认）只保留会话名整块的浅底色与同色细描边（浏览器边框主色），不显示圆点。": "When enabled, a small solid dot appears to the right of the conversation name in the chat header, colored with that conversation's browser text theme color (automatically darkened when too bright). When disabled (default), only the tinted background and matching thin outline on the conversation name (the browser border color) remain, and the dot is hidden.",
  "左上角会话名称固定占比": "Fixed-width conversation name area",
  "开启后（默认），会话页左上角的会话名区域固定占顶栏水平宽度的一定比例，不随会话名称长短变化：右侧按钮的位置更稳定，浏览器底色块的面积也保持一致（不会因为名称短而很淡、名称长而抢眼）。名称太长时在区域内自动换行；🧵 图标始终单行并上下居中。": "When enabled (default), the conversation-name area in the top-left corner occupies a fixed share of the header's horizontal width instead of following the name length: the buttons on the right stay in stable positions, and the browser color block keeps the same visual weight (neither faint for short names nor dominant for long ones). Long names wrap inside the area; the 🧵 icon always stays on a single line and is vertically centered.",
  "名称占比分数": "Name area width fraction",
  "会话名区域占顶栏水平宽度的比例，默认四分之一。只在上面「左上角会话名称固定占比」开启时生效；比例越大，名称区域越宽、长名称越不容易换行。": "Share of the header's horizontal width taken by the conversation-name area, default one quarter. Only applies when \"Fixed-width conversation name area\" above is enabled; a larger share leaves more room and makes long names wrap less.",
  "消息列表可缩放": "Resizable message list",
  "渲染用户消息中的加粗记号": "Render bold markers in user messages",
  "开启后（默认），流式回显、历史浏览与消息目录里的用户消息会把 **加粗** 记号渲染成粗体；标题、列表、代码等其它 markdown 一律不渲染，避免破坏界面整齐。只支持 ** 写法，__ 写法保留原文（避免误伤 __init__ 这类标识符）。": "When enabled (default), **bold** markers in user messages are rendered as bold in the live echo, history view and message directory; other markdown (headings, lists, code, ...) is never rendered, so the layout stays tidy. Only the ** form is supported; __ is left as plain text to avoid mangling identifiers such as __init__.",
  "消息目录单条多行显示": "Multi-line entries in message directory",
  "开启后（默认），「消息目录」里每条用户消息保留原有的分行结构，单行过长也会自动折行；最多显示的行数见下一项，超出的内容在最后一行末尾显示省略号（不会另起一行）。关闭后恢复成单行摘要：整条消息折成一行，按抽屉宽度用省略号截断。": "When enabled (default), each user message in the Message directory keeps its original line breaks, and long lines wrap automatically. The maximum number of lines is set by the next option; anything beyond it is truncated with an ellipsis at the end of the last line (no extra line is added). When disabled, entries go back to a single-line summary: the whole message is flattened into one line and truncated with an ellipsis based on the drawer width.",
  "消息目录单条 最多显示行数": "Max lines per directory entry",
  "「消息目录单条多行显示」开启时生效：每条用户消息在目录里最多显示几行（含长行自动折行后的行数），默认 3，取值范围 1~20。超出的内容在最后一行末尾显示省略号，不会另起一行。": "Only applies when \"Multi-line entries in message directory\" is enabled: the maximum number of lines shown per user message in the directory (including lines produced by automatic wrapping), default 3, range 1-20. Anything beyond is truncated with an ellipsis at the end of the last line, without adding a new line.",
  "消息目录小标题居中显示": "Center message directory subtitles",
  "开启后，消息目录里展开的小标题（该条用户消息之后 AI 回复中的最高一级标题）在能完整显示时居中；关闭时左对齐。默认跟随「消息目录单条多行显示」：多行开启时左对齐（与多行条目风格一致），多行关闭时居中（与单行摘要的居中风格一致）。标题长到需要省略号时始终左对齐。": "When enabled, the expandable subtitles in the message directory (the top-level headings in the AI reply that follows each user message) are centered when they fit on one line; when disabled, they are left-aligned. The default follows \"Multi-line entries in message directory\": left-aligned when multi-line is on (matching the multi-line entry style), centered when it is off (matching the single-line summary style). Subtitles that need an ellipsis always stay left-aligned.",
  "退出编辑模式按钮颜色": "Exit edit mode button color",
  "进入编辑模式后，顶栏「退出编辑模式」按钮的边框与文字颜色（底色固定为白色）。点击色块可自定义，默认与编辑模式徽标一致的绿色。": "Border and text color of the 'Exit edit mode' button in the top bar while in edit mode (background stays white). Click the swatch to customize; the default green matches the edit-mode badge.",
  "开启后，会话页「消息目录」面板可拖动左边缘调整宽度（右边缘固定对齐「消息目录」按钮），消息超过三条时下边缘也可拖动调整高度；大小按窗口比例记忆，关闭后面板恢复固定宽度。": "When enabled, the Message directory panel in the chat view can be resized by dragging its left edge (its right edge stays aligned with the Message directory button); the bottom edge can also be dragged when there are more than three messages. The size is remembered as a share of the window. When disabled, the panel returns to a fixed width.",
  "拖动调整宽度": "Drag to resize width",
  "拖动调整高度": "Drag to resize height",
  "全局配置设置": "Global configuration settings",
  "历史浏览时各板块默认展开 / 折叠": "Default expand/collapse of sections when browsing history",
  "历史浏览时，思考过程板块默认展开还是折叠。": "Whether the reasoning section is expanded or collapsed by default when browsing history.",
  "历史浏览时，工具调用板块默认展开还是折叠。": "Whether the tool call section is expanded or collapsed by default when browsing history.",
  "历史浏览时，工具结果板块默认展开还是折叠。": "Whether the tool result section is expanded or collapsed by default when browsing history.",
  "开启后默认展开": "Expanded by default when enabled",
  "流式显示子 agent 工具": "Stream sub-agent tools",
  "流式输出时显示的内容": "Content shown during streaming",
  "输入消息缓存": "Input message cache",
  "其他": "Other",
  "已输入未发送消息跨multi-agent流转": "Sync unsent input across multi-agents",
  "开启后，你在任意 multi-agent 输入框中输入的内容，会同步更新所有 multi-agent 的未发送消息缓存（等效于共用一个缓存）；关闭后各 multi-agent 独立保存。未发送的消息会持久化到本地，退出程序后下次打开仍会保留。": "When enabled, text you type in any multi-agent input box is synced to all multi-agents' unsent-message caches (equivalent to sharing one cache); when disabled, each multi-agent keeps its own. Unsent text is persisted locally and restored the next time you open the app after quitting.",
  "开启后，流式输出时子 agent 的工具调用与工具结果会像主 agent 一样实时显示；关闭则只显示子 agent 的正文与思考。": "When enabled, a sub-agent's tool calls and tool results stream in real time like the main agent's; when disabled, only the sub-agent's text and reasoning are shown.",
  "浏览器接管": "Browser takeover",
  "浏览器工具debug模式": "Browser tool debug mode",
  "开启后，LLM 每次调用浏览器工具都会在程序根目录的 browser_tools_DEBUG_logs 文件夹下，按小时记录一份日志（含整个 viewport 的原始 DOM、处理后的 DOM、LLM 输入、工具返回的 content），便于排查。": "When enabled, every browser tool call by the LLM writes an hourly log under the browser_tools_DEBUG_logs folder in the program root (the whole viewport's raw DOM, processed DOM, LLM input and returned content) to help troubleshooting.",
  "浏览器工具解析图片标签": "Parse image tags in browser tool output", // BID080
  "开启后，浏览器工具会把网页里的图片解析成 [图片] 标签（有 alt 时附带一行文本）返回给 LLM；关闭时（默认），[图片] 行以及因此变空的 [..] 结构标签父链会被整条删除，不输出任何图片信息。": "When enabled, the browser tool renders images in web pages as [图片] tags (with one line of alt text when available) for the LLM; when disabled (the default), the [图片] line and any [..] structural parent chain left empty by its removal are deleted entirely, so no image information is returned.", // BID080
  // BID088：浏览器工具返回内容是否携带 url（默认关闭）
  "浏览器工具返回内容携带url": "Include URLs in browser tool output", // BID088
  "开启后，浏览器工具的返回内容会带上当前页面地址（url）。关闭时（默认），除专门返回「tab 到 url 映射表」的工具外，其余工具的返回内容都不含 url：全量返回的 [document] 首行只保留标题，增量里的「页面地址已变化」也不再附地址本体。页面地址常带一长串没有语义的随机字符，关闭可节省上下文、减少干扰。": "When enabled, browser tool output carries the current page URL. When disabled (the default), only the dedicated 'tab to URL map' tool returns URLs; every other tool omits them: the [document] line of a full return keeps only the title, and the 'page address changed' notice in an incremental return no longer carries the address. Page URLs often contain a long run of meaningless random characters, so disabling this saves context and noise.", // BID088
  // BID084：可交互元素整合 / 分隔符 / 英文渲染
  "浏览器可交互元素整合": "Merge interactive browser elements",
  "开启后（默认），返回给 LLM 的可交互元素会从 `<可点击元素 eN>内容</可点击元素 eN>` 压缩成 `<可点击元素 eN : 内容>`，取消闭合标签，可显著节省上下文长度。可滚动元素不参与整合。": "When enabled (the default), interactive elements returned to the LLM are compressed from `<可点击元素 eN>content</可点击元素 eN>` into `<可点击元素 eN : content>`, dropping the closing tag to save context. Scrollable elements are not merged.",
  "整合分隔符": "Merge separator",
  "连接元素编号与内容的符号，默认英文冒号 `:`。例如设为 `|` 时输出 `<可点击元素 eN | 内容>`。": "Symbol between the element id and its content; defaults to a colon `:`. For example, `|` produces `<可点击元素 eN | content>`.",
  "浏览器交互元素使用英文渲染": "Render interactive elements in English",
  "开启后，可交互元素标签改用英文渲染（如 `<Click elem 23>`、`<Scroll elem 1>`），工具调用的元素编号直接传数字（如 23）。只替换标签与术语，提示语正文仍为中文。": "When enabled, interactive element tags are rendered in English (e.g. `<Click elem 23>`, `<Scroll elem 1>`), and tool calls take the bare number (e.g. 23). Only tags/terms change; notice prose stays Chinese.",
  "隐私遮蔽模式": "Privacy masking mode",
  "开启隐私遮蔽模式": "Enable privacy masking mode",
  "暂不开启": "Not now",
  "隐私遮蔽模式已开启": "Privacy masking mode enabled",
  "已开启：浏览器工具返回给 LLM 的内容与预览块都会把真实敏感值替换为 <名称>；点击关闭": "On: browser tool output and the preview block replace real sensitive values with <name> before reaching the LLM; click to turn off",
  "点击开启隐私遮蔽模式：在网页内容返回给 LLM 前，把敏感信息真实值替换为 <名称>": "Click to enable privacy masking: replace real sensitive values with <name> before web content reaches the LLM",
  "建议开启隐私遮蔽模式": "Enabling privacy masking mode is recommended",
  "隐私遮蔽模式开启后，所有从浏览器返回给 LLM 的网页内容（DOM、diff 等）以及下方「提示接管」预览块，都会在交给 LLM 之前，把其中出现的、与敏感信息表单「真实内容」相同的文字全部替换为对应的 <名称>，从而完全不向 LLM 暴露这些真实信息。\n\n⚠️ 请慎重填写：不要加入过于常见的信息。例如表单里填了「年龄 → 17」，那么网页里独立的 17 都会被替换成 <年龄>（纯数字/纯英文会做边界判断以减少误伤，例如 2017 不会被替换，但 17 岁会被替换）。请尽量只填写足够独特的内容。": "When privacy masking is on, all web content returned from the browser to the LLM (DOM, diff, etc.) and the 'hint takeover' preview block below will have any text matching a sensitive-info 'real value' replaced with the corresponding <name> before it reaches the LLM, so the real values are never exposed to the LLM.\n\n⚠️ Fill with care: do not add overly common values. For example, if you set 'age → 17', every standalone 17 in web content becomes <age> (pure numbers/English get boundary checks to reduce false hits, e.g. 2017 is left alone but '17 years' is replaced). Prefer values that are unique enough.",
  "字体颜色设置": "Font color settings",
  "配对符号颜色设置": "Bracket pair color settings",
  "md渲染颜色设置": "Markdown render color settings",
  "显示配对符号多彩化": "Colorize bracket pairs in rendered messages",
  "染色配对符号加粗显示": "Bold colored bracket pairs",
  "开启后（默认），输入框与编辑弹窗里已经染色的配对符号会用描边加粗显示，颜色更容易辨认；不影响消息渲染。": "When enabled (default), colored bracket pairs in the input box and edit popup are stroked bold so the colors are easier to tell apart; rendered messages are unaffected.",
  "开启后（默认），流式输出、历史浏览、快照与编辑模式里的配对符号（()[]{}、<>、/* */、LaTeX 定界符等）会按嵌套层级着色；关闭后消息渲染恢复纯色，输入栏与编辑弹窗仍保持彩色。": "When enabled (default), bracket pairs in streaming output, history, snapshots and edit mode (()[]{}、<>、/* */, LaTeX delimiters, etc.) are colored by nesting level. When disabled, rendered messages revert to plain colors; the input box and edit window stay colored.",
  "为输入栏、编辑视窗与消息渲染中的配对符号（括号、公式定界符等）着色。同一父括号下的同级括号同色；父与子、同一条嵌套链上的任意两层自动取对比色。": "Colors bracket pairs (parentheses, formula delimiters, etc.) in the input box, edit window and rendered messages. Siblings under the same parent share a color; a parent and its child, and any two levels on the same nesting chain, automatically get contrasting colors.",
  "所有自定义颜色地位平等，按内容位置循环使用；数量不足时自动补充程序内置色板，保证嵌套层级对比鲜明。": "All custom colors are equal: they are cycled by content position. If there are too few, the built-in palette is appended to keep nested levels clearly contrasting.",
  "消息渲染颜色池": "Rendered-message color pool",
  "输入栏编辑颜色池": "Input/edit color pool",
  "同时渲染全角括号（中文）": "Also colorize full-width CJK brackets",
  "开启后，本池还会给中文全角括号（）、【】、《》、「」等着色；默认关闭。": "When enabled, this pool also colors full-width Chinese brackets such as （）、【】、《》 and 「」. Off by default.",
  "尚未自定义颜色，当前使用程序内置色板。": "No custom colors yet; the built-in palette is in use.",
  "新增颜色": "Add color",
  "清空本池": "Clear this pool",
  "标题": "Heading",
  "引用": "Blockquote",
  "行内公式": "Inline formula",
  "展示公式": "Display formula",
  "未自定义时保持现有主题颜色；仅影响会话里的消息渲染，不影响导出文件。": "Leave a color unset to keep the current theme color. Only affects chat rendering, not exported files.",
  "若同时开启「显示配对符号多彩化」，公式里的配对符号优先按配对符号颜色渲染。": "If bracket-pair coloring is enabled, bracket symbols inside formulas use the bracket colors first.",
  "恢复全部默认": "Reset all to defaults",
  "开启后，在输入框内按 Tab 会插入 4 个空格宽的缩进（可一次退格整块删除），而不是把焦点切换到下一个按钮。": "When enabled, pressing Tab inside the input inserts a 4-space-wide indent (removable with a single Backspace) instead of moving focus to the next button.",
  "聊天图标及称谓自定义": "Chat icons & labels",
  "自定义聊天界面里用户 / 助手 / 思考过程板块的图标与称谓。": "Customize the icons and labels of the user, the assistant and the reasoning section in the chat UI.",
  "用户称谓": "User label",
  "用户图标": "User icon",
  "助手称谓": "Assistant label",
  "助手图标": "Assistant icon",
  "思考图标": "Reasoning icon",
  "选择图标": "Choose icon",
  "自定义图标（可直接输入任意 emoji 或短文字）": "Custom icon (any emoji or short text)",
  "留空则使用默认值。": "Leave empty to use the default.",
  "称谓与图标只影响聊天界面的显示，不会改变实际发送给模型的内容。": "Labels and icons only affect the chat UI; they do not change what is actually sent to the model.",
  "图标与称谓保存后，重新进入会话（或刷新历史）即可看到新样式。": "After saving, re-enter the conversation (or refresh the history) to see the new style.",
  "正文": "Body text",
  "调整各板块文字颜色，仅本机生效。": "Adjust the text color of each section; applies on this machine only.",
  "内置模型": "Built-in models",
  "任意第三方模型（OpenAI 协议）": "Any third-party model (OpenAI protocol)",
  "模型名": "Model name",
  "格式「供应商:模型名」，如 deepseek:deepseek-v4-pro。已内置集成：openai / anthropic / deepseek / google_genai。": "Format 'provider:model', e.g. deepseek:deepseek-v4-pro. Built-in providers: openai / anthropic / deepseek / google_genai.",
  "填纯模型名，不要带供应商前缀（如 deepseek:）。第三方模型的 llm-provider 固定为 openai，不能是其他。": "Bare model name only, without a provider prefix (e.g. no \"deepseek:\"). Third-party models always use \"openai\" as the llm-provider.",
  "应指向 /v1 根路径，LangChain 会自动拼接 /chat/completions。不要把 /chat/completions 写进 base_url，否则会 404。": "Point to the /v1 root path; LangChain appends /chat/completions automatically. Do not include /chat/completions, or you'll get a 404.",
  "额外选项": "Extra options",
  "请确认你的模型 API 提供商支持 {param} 参数": "Please confirm your model's API provider supports the {param} parameter",
  "该 provider 未内置集成，建议切换为「任意第三方模型（OpenAI 协议）」": "This provider is not built-in; switch to 'Any third-party model (OpenAI protocol)' instead.",
  "采样温度：值越高输出越随机、越发散，越低越确定、越保守。": "Sampling temperature: higher = more random/creative, lower = more deterministic/conservative.",
  "Top-K 采样：仅从概率最高的 K 个 token 中抽样。": "Top-K sampling: sample only from the K highest-probability tokens.",
  "Top-P（核）采样：取累计概率达到 p 的最小 token 集合。": "Top-P (nucleus) sampling: take the smallest token set whose cumulative probability reaches p.",
  "单次回复的最大输出 token 数。": "Maximum output tokens per reply.",
  "重复惩罚：大于 1 时抑制已出现内容的重复。": "Repetition penalty: values > 1 discourage repeating already-generated content.",
  "小数，常见范围 0.0 ~ 2.0": "Decimal, typical range 0.0 ~ 2.0",
  "正整数，常见范围 1 ~ 100": "Positive integer, typical range 1 ~ 100",
  "小数，范围 0.0 ~ 1.0": "Decimal, range 0.0 ~ 1.0",
  "正整数": "Positive integer",
  "小数，常见范围 0.0 ~ 2.0（1.0 为不惩罚）": "Decimal, typical range 0.0 ~ 2.0 (1.0 = no penalty)",
  "正在下载 embedding 模型": "Downloading embedding model",
  "正在准备 / 校验缓存…": "Preparing / verifying cache…",
  "此操作不可撤销。": "This action cannot be undone.",
  "没有缓存时请勿开启；已有缓存时建议开启，跳过每次联网校验。": "Do not enable without a cache; if cached, enable it to skip online verification every time.",
  "消息目录": "Message directory",
  "主动全量总结": "Proactive Full Summary",
  "主动全量总结失败": "Proactive summary failed",
  "默认总结百分比": "Default summary percentage",
  "全量总结时，提示模型把历史压缩到的目标比例（占历史 token 的百分比）。默认与推荐 20%（即五分之一），数值越小越省 token。": "When doing a full summary, the target ratio (as a percentage of history tokens) the model is told to compress to. Default and recommended: 20% (one fifth). Smaller values save more tokens.",
  "主动总结时手动设置总结百分比": "Set summary percentage manually on proactive summary",
  "开启后，点击「主动全量总结」会先弹出百分比设置框，可为本次总结单独指定压缩比例；关闭时直接使用上面的默认总结百分比。": "When enabled, clicking 'Proactive Full Summary' first opens a percentage dialog so you can set the compression ratio for this summary; when disabled, the default summary percentage above is used directly.",
  "请设置本次总结的目标百分比（占当前历史 token 的比例）。": "Set the target percentage for this summary (as a share of the current history tokens).",
  "将 {total} tokens 数量的历史消息压缩为 {target} tokens": "Compress {total} tokens of history into {target} tokens",
  "开始总结": "Start summary",
  "记忆检索相似度门槛": "Memory retrieval similarity thresholds",
  "取值范围 0~1": "Range 0~1",
  "主动搜索记忆门槛": "Proactive memory search threshold",
  "主 agent 主动调用搜索记忆工具时的语义相似度门槛，取值范围 0~1。分数低于该门槛的记忆不会被返回；数值越大越严格、返回的记忆越少。": "Semantic similarity threshold when the main agent proactively calls the memory search tool, range 0~1. Memories scoring below it are not returned; larger values are stricter and return fewer memories.",
  "自动吸附记忆门槛": "Automatic memory attach threshold",
  "收到用户消息时自动检索并吸附相关记忆的语义相似度门槛，取值范围 0~1。分数低于该门槛的记忆不会被吸附；数值越大越严格、吸附的记忆越少。": "Semantic similarity threshold for automatically retrieving and attaching relevant memories on an incoming user message, range 0~1. Memories scoring below it are not attached; larger values are stricter and attach fewer memories.",
  "添加 MCP": "Add MCP",
  "添加子 agent": "Add sub-agent",
  "清空历史时保留最近几轮对话。": "Keep the most recent turns when clearing history.",
  "点击检测健康状态": "Click to check health",
  "用户": "User",
  "用户名:passwd": "user:passwd",
  "留空则使用默认缓存目录": "Leave empty to use the default cache directory",
  "登录凭据": "Credentials",
  "确定删除会话": "Delete conversation?",
  "确定删除配置": "Delete configuration?",
  "确认": "Confirm",
  "确认生成后注入给主 agent 的提示词（可恢复默认）。": "Prompt injected into the main agent after confirmation (can restore default).",
  "离线模式 = 只从本地缓存加载 embedding 模型、不联网校验。没有缓存时请勿开启（会报错）；已有缓存时建议开启，跳过每次联网校验。": "Offline mode = load the embedding model only from the local cache without online verification. Do not enable without a cache (it will error); if cached, enable it to skip verification each time.",
  "移除": "Remove",
  "系统设置": "Settings",
  "URL（http）": "URL (http)",
  "请求头（http），如 Authorization: Bearer xxx；按第一个冒号切成 dict，多个用 ; 分隔，勿加引号": "Headers (http), e.g. Authorization: Bearer xxx; split at the first colon into a dict, separate multiple with ;, no quotes",
  "查看 JSON 格式示例": "View JSON example",
  "JSON 格式示例": "JSON example",
  "该 MCP 表项在配置文件（configs/*.json）中的存储形态：": "How this MCP entry is stored in the config file (configs/*.json):",
  "关闭": "Close",
  "查找": "Find",
  "上一个": "Previous",
  "下一个": "Next",
  "无结果": "No results",
  "打开链接失败": "Failed to open link",
  "组成：": "Consists of:",
  "编辑": "Edit",
  "编辑 multi-agent 配置时，若做了改动但未保存就离开，弹窗确认。": "When editing a multi-agent config, prompt on leaving with unsaved changes.",
  "编辑默认配置": "Edit default configuration",
  "聊天输入框里，按该键发送消息。": "Press this key in the chat input to send.",
  "自定义…": "Custom…",
  "自定义模型名": "Custom model name",
  "自定义镜像地址": "Custom mirror URL",
  "表单已按默认配置预填，请修改差异项。创建后子 agent 不可增删改名。": "The form is pre-filled from the default configuration; modify the differences. Sub-agents cannot be added/removed/renamed after creation.",
  "记忆吸附": "Memory attachment",
  "记忆附着": "Attached memory",
  "查看本条消息自动附着的记忆": "View the memory attached to this message",
  "裸公式识别": "Auto-detect bare formulas",
  "模型偶尔不带 $ 或 \\( 分隔符直接输出公式（如 s_{t+1}=f(s_t,a_t)）。开启后自动识别并渲染，适合科研 / 数理场景；日常场景建议关闭，以免误判普通文本。": "Models sometimes output formulas without $ or \\( delimiters (e.g. s_{t+1}=f(s_t,a_t)). When enabled, they are detected and rendered automatically—useful for research/math scenarios. Keep it off in everyday use to avoid misinterpreting plain text.",
  "激进公式渲染": "Aggressive formula rendering",
  "在「裸公式识别」基础上更激进：支持单字符上下标（如 V_φ、V^π）、希腊字母与数学符号，并会把「看起来是公式」的代码块 / 行内代码也渲染成公式。适合数理场景，可能误判普通文本或代码，建议按需开启。": "More aggressive than auto-detecting bare formulas: also supports single-character sub/superscripts (e.g. V_φ, V^π), Greek letters and math symbols, and renders code blocks / inline code that look like formulas. Suited to math-heavy scenarios; may misinterpret plain text or code, so enable as needed.",
  "渲染用户消息中的公式": "Render formulas in user messages",
  "开启后，你发送的消息（流式回显与历史浏览）里的公式也会按上面的「裸公式识别 / 激进公式渲染」设置渲染，「消息目录」里的用户消息同步显示渲染效果；消息发送框内始终不渲染。默认开启。": "When enabled, formulas in your own messages (live echo and history browsing) are rendered using the same \"auto-detect bare formulas / aggressive formula rendering\" settings above, and the message directory shows the rendered result too. The message input box is never rendered. Enabled by default.",
  "设为默认": "Set as default",
  "设置已保存": "Settings saved",
  "该子 agent 可用的工具来源；程序不负责启动，需外部自行启动。": "Tool sources available to this sub-agent; the program does not start them—start them externally.",
  "该子 agent 所用模型的 API 密钥（明文存本地配置）。": "API key for this sub-agent's model (stored in plain text locally).",
  "该子 agent 的系统提示词。": "System prompt for this sub-agent.",
  "该模型供应商的 API 密钥（明文存本地配置）。": "API key for this model provider (stored in plain text locally).",
  "请填写 checkpoint 数据库名": "Please fill in the checkpoint database name",
  "请填写名称": "Please fill in the name",
  "子 agent 名称不能为空": "Sub-agent name cannot be empty",
  "请确认": "Please confirm",
  "请先选择要总结的子 agent": "Please select a sub-agent to summarize first",
  "跟随最新输出 · 按住可拖动": "Follow latest output · hold to drag",
  "输入消息…": "Type a message…",
  "输入消息（": "Type a message (",
  "输入消息（Enter 发送，Shift+Enter 换行）": "Type a message (Enter to send, Shift+Enter for newline)",
  "输入消息（点击发送，Enter 换行）": "Type a message (click to send, Enter for newline)",
  "返回会话": "Back to conversation",
  "还没有任何 multi-agent 配置": "No multi-agent configurations yet",
  "连接前缀": "Connection prefix",
  "连接后缀": "Connection suffix",
  "（无）": "(none)",
  "数据库连接填写方式": "How to fill the database connection",
  "两种方式二选一：不熟悉「连接前缀/连接后缀」时，可直接粘贴一条完整的连接串，程序会自动拆分。": "Pick either way: if you're unfamiliar with the 'connection prefix/suffix', just paste a full connection string and it will be split automatically.",
  "分步填写（连接前缀 / 连接后缀）": "Step-by-step (connection prefix / suffix)",
  "直接填写完整连接串": "Paste a full connection string",
  "连接前缀 = 连接串里「数据库名」前面的全部内容：协议://用户名:密码@主机:端口/。<br/><br/>例如 postgresql://user:passwd@localhost:5432/<br/><br/>它回答「连到哪台数据库服务器、用哪个账号」。注意结尾的斜杠 / 不能少，数据库名填在上一栏「checkpoint 数据库」。": "Connection prefix = everything before the database name in the connection string: protocol://user:password@host:port/.<br/><br/>e.g. postgresql://user:passwd@localhost:5432/<br/><br/>It answers 'which database server, with which account'. Note the trailing slash / is required; the database name goes in the 'checkpoint database' field above.",
  "格式：postgresql://用户名:密码@主机:端口/（以斜杠 / 结尾）": "Format: postgresql://user:password@host:port/ (must end with a slash /)",
  "连接后缀 = 连接串里「数据库名」后面的部分，通常是 ? 开头的参数，最主要的是 SSL 模式。<br/><br/>例如 ?sslmode=disable、?sslmode=require。<br/><br/>本地数据库用 sslmode=disable 即可；云端/企业数据库按服务商要求选择。": "Connection suffix = everything after the database name, usually parameters starting with ?, most importantly the SSL mode.<br/><br/>e.g. ?sslmode=disable, ?sslmode=require.<br/><br/>For a local database, sslmode=disable is fine; for cloud/enterprise databases, choose per your provider's requirement.",
  "完整连接串": "Full connection string",
  "直接粘贴数据库服务商提供的整条连接串（PostgreSQL 官方 URI 格式）。<br/><br/>例如 postgresql://user:passwd@localhost:5432/mydb?sslmode=disable<br/><br/>程序会自动拆出连接前缀、数据库名、连接后缀；其中的数据库名会同步到上面的「checkpoint 数据库」。": "Paste the whole connection string provided by your database vendor (official PostgreSQL URI format).<br/><br/>e.g. postgresql://user:passwd@localhost:5432/mydb?sslmode=disable<br/><br/>The app splits it into connection prefix, database name and connection suffix; the database name is synced to the 'checkpoint database' field above.",
  "按当前填写内容实时拼出的完整连接串（密码已脱敏）。": "The full connection string composed in real time from what you filled in (password masked).",
  "已识别": "Recognized",
  "请粘贴完整连接串": "Please paste a full connection string",
  "连接串必须以 postgresql:// 或 postgres:// 开头": "The connection string must start with postgresql:// or postgres://",
  "连接串缺少数据库名，格式应为 …/<数据库名>": "The connection string is missing the database name; format should be …/<database name>",
  "连接串缺少主机地址": "The connection string is missing the host address",
  "连接串里的数据库名与已绑定的 checkpoint 库不一致，创建后不可更换。": "The database name in the connection string differs from the bound checkpoint database, which cannot be changed after creation.",
  "全局postgres连接设置": "Global PostgreSQL connection settings",
  "使用全局 postgres 连接设置": "Use global PostgreSQL connection settings",
  "勾选后，本 multi-agent 直接使用主界面「系统设置 → 全局postgres连接设置」里的连接前缀与连接后缀（主机 / 账号 / 密码 / SSL）；你仍可单独填写自己的 checkpoint 数据库名。取消勾选可为本 multi-agent 单独设置连接。": "When checked, this multi-agent uses the connection prefix and suffix (host / account / password / SSL) configured under Settings → Global PostgreSQL connection settings on the main screen; you can still fill in your own checkpoint database name. Uncheck to set the connection separately for this multi-agent.",
  "当前使用的全局连接（密码已脱敏）：": "Current global connection in use (password masked):",
  "如需修改全局连接，请到主界面齿轮设置 →「全局postgres连接设置」。": "To change the global connection, go to the main screen gear settings → 'Global PostgreSQL connection settings'.",
  "什么是「完整连接串」（conn string）：数据库厂商提供的一整条连接地址，长这样：": "What is a 'full connection string' (conn string): the complete connection address provided by the database vendor, like this:",
  "我们自造的「连接前缀 / 连接后缀」是什么意思：把上面这条连接串从「数据库名」处切成两半——数据库名前面的一段（协议、账号密码、主机端口）叫连接前缀，数据库名后面的一段（? 开头的 SSL 等参数）叫连接后缀。": "What our custom 'connection prefix / suffix' means: split the connection string above into two halves at the database name — the part before the database name (protocol, account/password, host/port) is the connection prefix, and the part after it (parameters starting with ?, such as SSL) is the connection suffix.",
  "填写方式": "Fill-in method",
  "预览（密码已脱敏）": "Preview (password masked)",
  "清除全局设置": "Clear global settings",
  "确定清除全局 postgres 连接设置吗？清除后各 multi-agent 将恢复为单独填写的界面。": "Clear the global PostgreSQL connection settings? After clearing, each multi-agent returns to the individually-filled interface.",
  "已清除全局连接设置": "Global connection settings cleared",
  "请填写连接前缀": "Please fill in the connection prefix",
  "全局连接设置已保存": "Global connection settings saved",
  "保存时自动创建": "Created automatically on save",
  "长期记忆分组": "Long-term memory group",
  "相同分组共用长期记忆，不同分组互相隔离": "Multi-agents in the same group share long-term memory; different groups are isolated from each other",
  "长期记忆（agent 用 write_memory 存下的知识、偏好、结论等）都放在同一个全局记忆库里，靠「分组」区分归属。<br/><br/>① 分组相同：这些 multi-agent 共用同一份长期记忆，能读到彼此写下的内容；<br/>② 分组不同：彼此完全隔离，互相检索不到对方的记忆；<br/>③ 写一层即可（例如 default）；需要更细的划分时，可写多层并用逗号分隔（例如 teamA,projectX）；<br/>④ 不能为空。修改本项后，本 multi-agent 会改用新分组读写记忆：旧分组里的记忆不会被删除，但本 multi-agent 不再读取它。<br/><br/>分组按字符串完全匹配：大小写不同、多一个空格都会被当作不同分组。想让几个 multi-agent 共享经验，就把这里写成完全相同的一串。": "Long-term memory (knowledge, preferences, conclusions saved by an agent via write_memory) all lives in one global memory database and is separated by 'group'.<br/><br/>① Same group: these multi-agents share the same long-term memory and can read what each other wrote;<br/>② Different groups: fully isolated — neither can retrieve the other's memories;<br/>③ One level is enough (e.g. default); for finer separation use several levels separated by commas (e.g. teamA,projectX);<br/>④ Cannot be empty. After changing this, the multi-agent reads and writes memory under the new group: memories in the old group are not deleted, but this multi-agent no longer reads them.<br/><br/>Groups match exactly as strings: different letter case or an extra space counts as a different group. To let several multi-agents share experience, enter exactly the same value here.",
  "用途：让所有 multi-agent 共用同一套数据库连接（主机、账号、密码、SSL）；每个 multi-agent 仍需填写自己的 checkpoint 数据库名（保存时程序会自动建库），长期记忆统一使用全局 store 数据库。": "Purpose: let all multi-agents share the same database connection (host, account, password, SSL). Each multi-agent still fills in its own checkpoint database name (the app creates it automatically on save), and long-term memory always uses the global store database.",
  "所以这里只需填「前缀 + 后缀」即可，checkpoint 数据库名由每个 multi-agent 各自填写；也可以直接粘贴整条连接串，程序会自动帮你切出前缀与后缀（其中的数据库名会被忽略）。": "So you only need to fill in 'prefix + suffix' here; the checkpoint database name is filled in by each multi-agent. Alternatively, paste the whole connection string and the app extracts the prefix and suffix automatically (the database name in it is ignored).",
  "这里粘贴的完整串只用于提取「连接前缀 / 连接后缀」，其中的数据库名会被忽略（checkpoint 库名由每个 multi-agent 各自填写）。": "The full string pasted here is only used to extract the connection prefix / suffix; its database name is ignored (each multi-agent fills in its own checkpoint database name).",
  "用于集中管理全局 postgres、store 数据库、embedding 与自动（及主动）总结设置。": "Manage the global PostgreSQL connection, store database, embedding, and automatic (& proactive) summary settings here.",
  "当前全局 store 数据库：": "Current global store database: ",
  "全局store数据库名称": "Global store database name",
  "迁移旧 store 数据库": "Migrate legacy store databases",
  "所有 multi-agent 的长期记忆都统一存放在这个 PostgreSQL 数据库里；不同 multi-agent 是否共用记忆只由内部的命名空间决定。": "All multi-agents store long-term memory in this PostgreSQL database. Whether different multi-agents share memories is determined only by the internal namespace.",
  "修改名称会直接把现有数据库改名（ALTER DATABASE RENAME），已有记忆会一并保留，不会新建再迁移。": "Changing the name renames the existing database in place (ALTER DATABASE RENAME). Existing memories are preserved; no new database or migration is involved.",
  "store 数据库名称": "Store database name",
  "默认 Long_Term_Memory；只能包含字母、数字、下划线或连字符。": "Defaults to Long_Term_Memory; only letters, digits, underscores or hyphens are allowed.",
  "默认 Long_Term_Memory。改名后，所有 multi-agent 的长期记忆会继续使用改名后的数据库。": "Defaults to Long_Term_Memory. After renaming, all multi-agents keep using the renamed database.",
  "store 数据库名称只能包含字母、数字、下划线或连字符，且必须以字母、数字或下划线开头": "The store database name may only contain letters, digits, underscores or hyphens, and must start with a letter, digit or underscore",
  "「postgres」等系统库名称不能作为 store 数据库": "System databases such as 'postgres' cannot be used as the store database",
  "全局 store 数据库已更新": "Global store database updated",
  "没有需要迁移的旧 store 数据库": "No legacy store databases need migration",
  "旧版本允许每个 multi-agent 使用不同的 store 数据库。现在长期记忆统一存放到：": "Older versions allowed each multi-agent to use a different store database. Long-term memory is now stored in: ",
  "迁移会把原数据库里的记忆复制到当前库，并允许修改「新数据库中的 namespace」。复制并校验成功后，程序会删除原数据库；系统库 postgres 永不删除。": "Migration copies memories from the original database into the current one and lets you edit the namespace in the new database. After copying and verification succeed, the original database is deleted; the system database postgres is never deleted.",
  "原数据库：": "Original database: ",
  "系统库，不删除": "System database; not deleted",
  "使用它的 multi-agent：": "Multi-agents using it: ",
  "没有可迁移的记忆条目。": "No memory entries to migrate.",
  "移除这条迁移记录": "Remove this migration record",
  "稍后再说": "Later",
  "开始迁移": "Start migration",
  "确定移除这条迁移记录吗？只会删除记录，不会删除数据库里的任何数据。": "Remove this migration record? Only the record is deleted; no data in the database is touched.",
  "没有可迁移的记忆条目": "No memory entries to migrate",
  "新的命名空间不能为空": "The new namespace cannot be empty",
  "迁移中…": "Migrating…",
  "即将把记忆复制到当前 store 数据库，并在校验成功后删除原数据库。确定开始迁移吗？": "Memories will be copied into the current store database, and the original database will be deleted after verification. Start migration?",
  "有迁移失败：": "Migration failed: ",
  "迁移完成": "Migration complete",
  "全局embedding模型设置": "Global embedding model settings",
  "使用全局 embedding 模型设置": "Use global embedding model settings",
  "勾选后，本 multi-agent 直接使用主界面「系统设置 → 全局embedding模型设置」里的 embedding 模型、维度、镜像、缓存目录与离线模式；取消勾选可为本 multi-agent 单独设置。": "When checked, this multi-agent uses the embedding model, dimension, mirror, cache directory and offline mode configured under Settings → Global embedding model settings on the main screen. Uncheck to set them separately for this multi-agent.",
  "当前使用的全局 embedding 配置：": "Current global embedding configuration in use:",
  "如需修改，请到主界面齿轮设置 →「全局embedding模型设置」。": "To change it, go to the main screen gear settings → 'Global embedding model settings'.",
  "用途：让所有 multi-agent 共用同一套 embedding（向量化）模型配置，multi-agent 配置页勾选「使用全局 embedding 模型设置」即可，无需每个都重复填写。": "Purpose: let all multi-agents share the same embedding (vectorization) model configuration; just check 'Use global embedding model settings' on each multi-agent page instead of filling it in repeatedly.",
  "embedding 模型用于把文字转成向量、做长期记忆的语义检索。换模型时必须同步修改「embedding 维度」，否则检索会出错；首次使用会自动下载模型。": "The embedding model turns text into vectors for semantic retrieval of long-term memory. When changing models you must update the 'embedding dimension' accordingly, otherwise retrieval will fail; the model is downloaded automatically on first use.",
  "确定清除全局 embedding 模型设置吗？清除后各 multi-agent 将恢复为单独填写的界面。": "Clear the global embedding model settings? After clearing, each multi-agent returns to the individually-filled interface.",
  "已清除全局 embedding 设置": "Global embedding settings cleared",
  "请填写 embedding 模型名": "Please fill in the embedding model name",
  "全局 embedding 设置已保存": "Global embedding settings saved",
  "展开 / 收起说明": "Expand / collapse description",
  "自动阶段性总结阈值": "Auto stage-summary threshold",
  "自动全量总结阈值": "Auto full-summary threshold",
  "硬上下文总结": "Hard context summary",
  "自动总结阈值": "Auto summary thresholds",
  "已开启（点击关闭）": "On (click to turn off)",
  "已关闭（点击开启）": "Off (click to turn on)",
  "已关闭": "Off",
  "请填写硬上下文总结阈值": "Please fill in the hard context summary threshold",
  "仅建议在本地部署等「明确知道模型上下文硬上限」的场景下开启。建议填「硬上下文上限 − 5k~10k tokens」（给输出留余量）。开启后，每次要向模型发起下一次请求之前，程序都会用上一轮实测的上下文 token 数做校验：一旦达到该值，就先做一次被动全量总结再继续任务。设置得当可基本保证绝不超出硬上限，防止 OOM。关闭则不做这项保护。": "Only recommended when the model's hard context limit is known (e.g. local deployment). Use 'hard context limit minus 5k-10k tokens' (leaving room for output). Before each next model request, the program checks the context token count measured in the last round; once it reaches this value, a passive full summary is made first, then the task continues. With a sensible value this basically guarantees the hard limit is never exceeded, preventing OOM. When off, this protection is disabled.",
  "自动以及主动全量总结后，需要保留的会话轮数": "Turns to keep after automatic and proactive full summaries",
  "累计 token 达到该值时触发一次阶段性总结。关闭本开关后不再自动触发。": "A stage summary is triggered once accumulated tokens reach this value. Turning this switch off disables auto triggering.",
  "累计 token 达到该值时清空历史（只保留最近几轮）。关闭本开关后不再自动触发。": "History is cleared once accumulated tokens reach this value (only the most recent turns are kept). Turning this switch off disables auto triggering.",
  "全局自动（及主动）总结设置": "Global automatic (& proactive) summary settings",
  "使用全局自动（及主动）总结设置": "Use global automatic (& proactive) summary settings",
  "勾选后，本 multi-agent 直接使用主界面「系统设置 → 全局自动（及主动）总结设置」里的自动阶段性总结阈值、自动全量总结阈值与保留轮数；取消勾选可为本 multi-agent 单独设置。": "When checked, this multi-agent uses the auto stage-summary threshold, auto full-summary threshold and turns-to-keep configured under Settings → Global automatic (& proactive) summary settings on the main screen. Uncheck to set them separately for this multi-agent.",
  "当前使用的全局总结配置：": "Current global summary configuration in use:",
  "如需修改，请到主界面齿轮设置 →「全局自动（及主动）总结设置」。": "To change it, go to the main screen gear settings → 'Global automatic (& proactive) summary settings'.",
  "用途：让所有 multi-agent 共用同一套「自动阶段性总结 / 自动全量总结 / 硬上下文总结」阈值，multi-agent 配置页勾选「使用全局自动（及主动）总结设置」即可，无需每个都重复填写。": "Purpose: let all multi-agents share the same 'auto stage-summary / auto full-summary / hard-context summary' thresholds; just check 'Use global automatic (& proactive) summary settings' on each multi-agent page instead of filling them in repeatedly.",
  "注意：这些阈值会影响图编译；修改后请保存对应的 multi-agent 才会真正生效。": "Note: these thresholds affect graph compilation; after changing them, save the corresponding multi-agent for the change to take effect.",
  "确定清除全局总结设置吗？清除后各 multi-agent 将恢复为单独填写的界面。": "Clear the global summary settings? After clearing, each multi-agent returns to the individually-filled interface.",
  "已清除全局总结设置": "Global summary settings cleared",
  "全局总结设置已保存": "Global summary settings saved",
  "该子 agent 累计 token 达到该值时清空历史（只保留最近几轮）。关闭本开关后不再自动触发。": "This sub-agent's history is cleared once accumulated tokens reach this value (only the most recent turns are kept). Turning this switch off disables auto triggering.",
  "子 agent 累计 token 达到该值时清空历史（只保留最近几轮）。关闭本开关后不再自动触发。": "The sub-agent clears its history once accumulated tokens reach this value (only the most recent turns are kept). Turning this switch off disables auto triggering.",
  "子 agent 清空历史时保留最近几轮对话。": "Keep the most recent turns when the sub-agent clears history.",
  "使用全局子 agent 总结设置": "Use global sub-agent summary settings",
  "勾选后，本子 agent 直接使用主界面「系统设置 → 全局自动（及主动）总结设置 → 子 agent」里的清空历史阈值与保留轮数；取消勾选可为本子 agent 单独设置。": "When checked, this sub-agent uses the clear-history threshold and turns-to-keep configured under Settings → Global automatic (& proactive) summary settings → Sub-agent on the main screen. Uncheck to set them separately for this sub-agent.",
  "当前使用的全局子 agent 总结配置：": "Current global sub-agent summary configuration in use:",
  "主 agent 与子 agent 各自保留一套：主 agent 用下面「主 agent」三个阈值，子 agent 用「子 agent」两个阈值。注意：这些阈值会影响图编译；修改后请保存对应的 multi-agent 才会真正生效。": "Main agent and sub-agent each keep their own set: the main agent uses the three thresholds under 'Main agent' below, and sub-agents use the two under 'Sub-agent'. Note: these thresholds affect graph compilation; after changing them, save the corresponding multi-agent for the change to take effect.",
  "读取 PDF 时，用基于框线的检测把表格转成 Markdown 并嵌回正文；关闭后只返回正文文本。": "When reading PDFs, use ruled-line detection to convert tables to Markdown and embed them back into the body; when disabled, only the body text is returned.",
  "行": "lines",
  "除发送键外，其余 Enter 组合均换行。": "All Enter combos except the send key insert a newline.",
  "默认配置已保存": "Default configuration saved",
  "（无历史）": "(no history)",
  "（空消息）": "(empty message)",
  "、": ", ",
  "。": ".",
  "转换 HTML": "Export HTML",
  "HTML 输出路径": "HTML output path",
  "HTML 转换配置表": "HTML export config",
  "已生成 HTML": "HTML generated",
  "开启后，浏览历史时每条助手回复下方会出现「转换 HTML」按钮，可将该回复转成可打印的 HTML 文件。": "When enabled, an 'Export HTML' button appears below each assistant reply in history to convert it into a printable HTML file.",
  "生成 HTML 文件的输出目录（绝对路径）。": "Output directory (absolute path) where generated HTML files are saved.",
  "导出 md 文件": "Export MD",
  "已生成 md 文件": "MD file generated",
  "md 输出路径": "MD output path",
  "开启后，浏览历史时每条助手回复下方会出现「导出 md 文件」按钮，可将该回复保存为 Markdown 文件。": "When enabled, an 'Export MD' button appears below each assistant reply in history to save it as a Markdown file.",
  "生成 md 文件的输出目录（绝对路径）。": "Output directory (absolute path) where generated MD files are saved.",
  "导出消息链为HTML文件": "Export message chain as HTML",
  "将消息链导出为连续HTML文件": "Export message chain as continuous HTML",
  "把本次会话的消息链（用户消息 + AI 回复正文，不含思考与工具调用）导出成一个连续排版的 HTML 文件；点开后勾选要导出的消息块。": "Export this session's message chain (user messages + AI reply text, excluding reasoning and tool calls) as one continuously laid-out HTML file; click to open it and pick the message blocks to export.",
  "当前会话正在流式输出，请等待本轮输出结束后再导出": "This session is still streaming. Please wait until the current round finishes before exporting.",
  "没有可导出的消息（消息链为空）": "No messages to export (the message chain is empty).",
  "没有可导出的消息（该快照可能生成于旧版本，未保存 AI 正文原文）": "No messages to export (this snapshot may come from an old version that did not save the original AI reply text).",
  "把本次快照的消息链（用户消息 + AI 回复正文，不含思考与工具调用）导出成一个连续排版的 HTML 文件；点开后勾选要导出的消息块。": "Export this snapshot's message chain (user messages + AI reply text, excluding reasoning and tool calls) as one continuously laid-out HTML file; click to open it and pick the message blocks to export.",
  "勾选要导出的消息块：每条用户消息与其后的 AI 回复正文为一个消息块；只有一个 AI 回复时整块点击即可选中，有多个 AI 回复时外框/用户消息区域控制整块、内部各条 AI 可单独勾选（每块至少保留一条）。": "Pick the message blocks to export: each user message plus the AI reply text after it forms one block. With a single AI reply, click anywhere in the block to select it; with several AI replies, the outer frame / user-message area toggles the whole block and each AI reply can be ticked separately (at least one per block).",
  "全选": "Select all",
  "清空选择": "Clear selection",
  "导出HTML": "Export HTML",
  "每个消息块至少要保留一条 AI 回复": "Each message block must keep at least one AI reply selected.",
  "请至少选择一个消息块": "Please select at least one message block.",
  "导出中…": "Exporting…",
  "启用「导出消息链为HTML文件」": "Enable \"Export message chain as HTML\"",
  "开启后（默认），会话页顶部按钮区会出现「将消息链导出为连续HTML文件」按钮；分屏模式下左右两列各一个。关闭后按钮不再显示，已保存的消息与设置不受影响。": "When enabled (default), an \"Export message chain as continuous HTML\" button appears in the chat view's top button area; in split mode each column gets one. When disabled, the button is hidden; saved messages and settings are unaffected.",
  "浮层预览行数": "Preview line counts in the picker",
  "HumanMessage 显示行数": "HumanMessage preview lines",
  "导出浮层里每条用户消息（HumanMessage）默认显示的行数（1~50，默认 3）。超出的内容在最后一行末尾显示省略号。": "Default number of lines shown for each user message (HumanMessage) in the export picker (1–50, default 3). Overflow is clipped with an ellipsis at the end of the last line.",
  "AIMessage 显示行数": "AIMessage preview lines",
  "导出浮层里每条 AI 回复正文（AIMessage 的 text 内容，不含思考与工具调用）默认显示的行数（1~50，默认 5）。超出的内容在最后一行末尾显示省略号。": "Default number of lines shown for each AI reply text (AIMessage text content, excluding reasoning and tool calls) in the export picker (1–50, default 5). Overflow is clipped with an ellipsis at the end of the last line.",
  "导出时使用系统设置里的「HTML 输出路径」与「HTML 转换配置表」：用户消息以引用块（含聊天称谓标题）融入 AI 回复之间，连续排版、不强制分页，尽量节约纸张。输出路径为空时无法导出。": "Export uses \"HTML output path\" and \"HTML export config\" from system settings: user messages are mixed into the AI replies as blockquotes (with the chat identity label), laid out continuously without forced page breaks to save paper. Export fails when the output path is empty.",
  "显示转换本地md按钮": "Show the \"Convert local md to HTML\" button",
  "开启后，会话页「编辑会话常用prompt」左侧会出现「将本地md转换为HTML」按钮：点它可从本机选择一个 .md 文件，用上面的「HTML 转换配置表」把它转成可打印 HTML，并保存在该 md 文件同目录下（同名 .html；已存在时另存为带时间戳的文件）。": "When enabled, a \"Convert local md to HTML\" button appears to the left of \"Edit session common prompt\" in the chat view. Click it to pick a local .md file; it is converted into a printable HTML with the \"HTML export config\" above and saved next to the md file (same name .html; a timestamped file is created instead if it already exists).",
  "将本地md转换为HTML": "Convert local md to HTML",
  "选择一个本地 .md 文件，用系统设置里的「HTML 转换配置表」把它转成可打印 HTML，保存在该 md 文件所在目录（同名 .html；已存在时另存为带时间戳的文件）。": "Pick a local .md file and convert it into a printable HTML with the \"HTML export config\" from system settings. The HTML is saved next to the md file (same name .html; a timestamped file is created instead if it already exists).",
  "选择要转换为 HTML 的 Markdown 文件": "Select a Markdown file to convert to HTML",
  "请选择 Markdown 文件…": "Select a Markdown file…",
  "显示转换本地PDF按钮": "Show the \"Convert local PDF to md\" button",
  "开启后，会话页「将本地md转换为HTML」左侧会出现「将本地PDF转换为md」按钮：点它可从本机选择一个 .pdf 文件，复用文件工具的 PDF→Markdown 转换（是否提取表格由「进阶设置 → 📄 PDF 表格提取」决定），并保存在该 PDF 文件同目录下（同名 .md；已存在时另存为带时间戳的文件）。": "When enabled, a \"Convert local PDF to md\" button appears to the left of \"Convert local md to HTML\" in the chat view. Click it to pick a local .pdf file; it is converted to Markdown with the same converter used by the file tools (whether tables are extracted is controlled by \"Advanced settings → PDF table extraction\") and saved next to the PDF (same name .md; a timestamped file is created instead if it already exists).",
  "将本地PDF转换为md": "Convert local PDF to md",
  "选择一个本地 .pdf 文件，复用文件工具的 PDF→Markdown 转换（是否提取表格由「进阶设置 → 📄 PDF 表格提取」决定），保存在该 PDF 文件所在目录（同名 .md；已存在时另存为带时间戳的文件）。": "Pick a local .pdf file and convert it to Markdown with the same converter used by the file tools (table extraction is controlled by \"Advanced settings → PDF table extraction\"). The .md is saved next to the PDF (same name .md; a timestamped file is created instead if it already exists).",
  "选择要转换为 Markdown 的 PDF 文件": "Select a PDF file to convert to Markdown",
  "请选择 PDF 文件…": "Select a PDF file…",
  "已取消": "Cancelled",
  "调整导出 HTML 的纸张、预览与配色。": "Adjust page, preview and color settings of the exported HTML.",
  "纸张": "Page",
  "纸张尺寸": "Page size",
  "上边距": "Top margin",
  "右边距": "Right margin",
  "下边距": "Bottom margin",
  "左边距": "Left margin",
  "预览": "Preview",
  "最大宽度": "Max width",
  "画布背景色": "Canvas color",
  "内边距": "Page padding",
  "配色": "Colors",
  "页面背景": "Page background",
  "链接": "Link",
  "标题 1": "Heading 1",
  "标题 2": "Heading 2",
  "标题 3": "Heading 3",
  "标题 4": "Heading 4",
  "标题 5": "Heading 5",
  "标题 6": "Heading 6",
  "加粗": "Bold",
  "斜体": "Italic",
  "引用文字": "Blockquote text",
  "引用边框": "Blockquote border",
  "水平线": "Horizontal rule",
  "列表标记": "List marker",
  "行内代码背景": "Inline code background",
  "代码块背景": "Code block background",
  "代码块边框": "Code block border",
  "表格边框": "Table border",
  "表头背景": "Table header background",
  "代码·关键字": "Code keyword",
  "代码·字符串": "Code string",
  "代码·注释": "Code comment",
  "代码·数字": "Code number",
  "代码·内建": "Code builtin",
  "代码·函数": "Code function",
  "代码·常量": "Code constant",
  "代码·变量": "Code variable",
  "浏览器交互延迟设置": "Browser interaction delay settings",
  "浏览器颜色自定义": "Browser color presets",
  "为每个会话的浏览器指定边框色与字体主题色。按列表顺序依次分配；仍开着浏览器的会话会占用其颜色，已占用的会跳过；列表用完或全部被占用时自动生成不重复的随机颜色。": "Set a border color and a text theme color for each session's browser. Colors are assigned in list order; colors held by sessions whose browser is still open are skipped. When the list runs out, or every color is occupied, unique random colors are generated.",
  "浏览器边框颜色": "Browser border color",
  "浏览器字体主题色": "Browser text theme color",
  "优先级": "Priority",
  "使用中": "In use",
  "新增配色": "Add color",
  "上移": "Move up",
  "下移": "Move down",
  "清空全部": "Clear all",
  "尚未设置配色。每打开一个浏览器会自动生成不重复的随机颜色。": "No presets yet. Each browser will get a unique random color.",
  "颜色会在下一次打开浏览器时生效。": "Colors apply the next time a browser is opened.",
  "主色用于标签栏/边框和地址栏强调色；字体色用于标签文字与地址栏选中文字（不同浏览器内核表现略有差异）。": "The border color drives the tab strip/frame and address-bar accents; the text color drives tab labels and selected address-bar text (minor differences across browser engines).",
  "工具调用结果显示设置": "Tool result display settings",
  "展示完整工具调用结果": "Show full tool result",
  "流式输出": "Streaming output",
  "查看历史消息": "Viewing history messages",
  "最多展示多少行": "Maximum lines to show",
  "最多展示多少字": "Maximum characters to show",
  "超过该行数即截断显示；填 0 表示不限。": "Truncate when the line count exceeds this; 0 means unlimited.",
  "超过该字数即截断显示；填 0 表示不限。与行数上限同时填写时，触发任意一个就截断。": "Truncate when the character count exceeds this; 0 means unlimited. When both limits are set, hitting either one truncates.",
  "设置工具调用结果在「流式输出」和「查看历史消息」中的展示方式：可展示完整结果，或按「最多行数 / 最多字数」截断（0 表示不限；两个上限都填时，触发任意一个就截断）。工具结果若是单行 JSON，会先结构化再展示。": "Configure how tool results are shown in streaming output and when viewing history: show the full result, or truncate by maximum lines / characters (0 means unlimited; when both limits are set, hitting either one truncates). A single-line JSON tool result is pretty-printed before display.",
  "查看 content": "View content",
  "查看本条工具结果 content 字段的完整内容": "View the full content of this tool result's content field",
  "工具结果 content": "Tool result content",
  "…（已按设置截断显示）": "… (truncated by settings)",
  "正在获取当前页面内容，请稍候…": "Fetching the current page content, please wait…",
  "调整 LLM 操作浏览器时各环节的等待时长，单位为秒。数值越小响应越快，但过小可能抓不到刚加载 / 刚跳转的页面；数值越大越稳妥但更慢。修改保存后，下一次浏览器工具调用即生效。": "Tune the wait times (in seconds) at each step of browser interaction. Smaller values respond faster but may miss pages that just loaded or navigated; larger values are safer but slower. Changes take effect on the next browser tool call.",
  "导航与稳定化（对延迟影响最大）": "Navigation & stabilization (biggest latency impact)",
  "页面就绪与标签页": "Page ready & tabs",
  "CDP 命令与探测超时": "CDP command & probe timeouts",
  "浏览器启动": "Browser launch",
  "拟人交互微延迟（每项为 [最小, 最大] 随机秒数）": "Human-like micro delays (each is a random [min, max] in seconds)",
  "导航宽限窗口": "Navigation grace window",
  "仅对『可能触发跳转』的元素（a[href] / 表单提交 / role=link 等）生效：点击后先等导航「开始」的最长时间。此类元素通常立刻开始跳转并提前结束等待，只有迟迟不跳转时才等满。默认 4.0 秒。": "Applies only to elements that may navigate (a[href] / form submit / role=link): the max time to first wait for the navigation to *start* after a click. Such elements usually start navigating at once and end the wait early; only a stalled navigation waits the full window. Default 4.0 s.",
  "非导航点击宽限": "Non-navigating click grace",
  "对『不会触发跳转』的元素（普通按钮 / 图标 / 光标手势等）点击后，等待导航「开始」的短宽限。这类元素几乎不会导航，短等待 + 判稳即可，避免每次点击都空等数秒。默认 0.6 秒。": "A short wait for a navigation to *start* after clicking an element that cannot navigate (plain buttons / icons / cursor:pointer shapes). These almost never navigate, so a short wait plus settling suffices and avoids wasting seconds on every click. Default 0.6 s.",
  "导航提交等待超时": "Navigation commit timeout",
  "确认导航「已开始」后，等待新文档提交（Page.frameNavigated）的最长时间。正常情况下提交是瞬时的，此值只在导航中途失败 / 取消时兜底。默认 2.0 秒。": "After a navigation has *begun*, the max time to wait for the new document to commit (Page.frameNavigated). Commit is normally instant; this only backstops a navigation that fails / is cancelled midway. Default 2.0 s.",
  "导航提交后内容等待": "Content wait after commit",
  "新文档提交后，额外等待 load 事件的上限（若 load 已触发则立即结束）。用于给异步内容一点时间，但不再为『load 迟迟不来』死等。默认 1.5 秒。": "After the new document commits, the extra cap for waiting on the load event (ends immediately if load already fired). Gives async content a little time without blocking forever when load never arrives. Default 1.5 s.",
  "新标签页/空壳加载超时": "New-tab/blank-shell load timeout",
  "新标签页首次就绪（tool_8）以及页面为空壳时等待正文出现的最长时间。不再用于普通点击后的导航等待。默认 15.0 秒。": "The max time to wait for a new tab's first ready (tool_9) and for content to appear when a page is a bare shell. No longer used for navigation waits after ordinary clicks. Default 15.0 s.",
  "DOM 判稳静默窗": "DOM quiet window",
  "页面的 DOM 指纹（readyState + outerHTML 长度）连续保持不变达到这个时长，才认为页面渲染完成。异步渲染（SPA）常需要它兜底；太小会抓到中间态。默认 0.7 秒。": "The page is considered settled only once its DOM fingerprint (readyState + outerHTML length) stays unchanged for this long. Async rendering (SPAs) often needs it; too small may capture an intermediate state. Default 0.7 s.",
  "判稳总超时": "Max settle timeout",
  "等待 DOM 判稳的总上限；超过则不再等待，直接返回当前页面。默认 2.0 秒。": "The overall cap for waiting until the DOM settles; after this it returns the current page without waiting further. Default 2.0 s.",
  "判稳探测间隔": "Settle probe interval",
  "判稳过程中每隔多久探测一次 DOM 指纹。越小判定越及时，但探测命令更频繁。默认 0.15 秒。": "How often to probe the DOM fingerprint while settling. Smaller reacts sooner but sends probes more often. Default 0.15 s.",
  "导航宽限轮询间隔": "Navigation grace poll interval",
  "在「导航宽限窗口」内，每隔多久检查一次导航是否已经开始。默认 0.05 秒。": "How often to check whether a navigation has started, within the navigation grace window. Default 0.05 s.",
  "标签页就绪等待超时": "Tab-ready timeout",
  "切换标签页（tool_4）时，等待该页 readyState 变为 complete 的最长时间。默认 15.0 秒。": "When switching tabs (tool_5), the max time to wait for the tab's readyState to become complete. Default 15.0 s.",
  "标签页就绪轮询间隔": "Tab-ready poll interval",
  "切换标签页时轮询 readyState 的间隔。默认 0.15 秒。": "The readyState polling interval when switching tabs. Default 0.15 s.",
  "新标签页轮询间隔": "New-tab poll interval",
  "打开新标签页（tool_8）时，轮询 readyState 与 location.href 的间隔。默认 0.1 秒。": "When opening a new tab (tool_9), the polling interval for readyState and location.href. Default 0.1 s.",
  "关闭标签页等待超时": "Close-tab timeout",
  "关闭标签页后，等待该标签页真正从目标列表消失的最长时间。默认 3.0 秒。": "After closing a tab, the max time to wait for it to actually disappear from the target list. Default 3.0 s.",
  "关闭标签页轮询间隔": "Close-tab poll interval",
  "关闭标签页时的轮询间隔。默认 0.1 秒。": "The polling interval when closing a tab. Default 0.1 s.",
  "CDP 命令超时": "CDP command timeout",
  "单条 Chrome DevTools Protocol 命令的默认超时。抓取 DOM、注入点击等绝大多数命令都使用它；过小会在慢页面上误报超时。默认 30.0 秒。": "Default timeout for a single Chrome DevTools Protocol command. Used by most commands (DOM capture, click injection, etc.); too small reports false timeouts on slow pages. Default 30.0 s.",
  "短探测超时": "Short probe timeout",
  "轻量探测命令（读取 readyState、hasFocus、主帧树等）的超时，比默认命令超时短。默认 3.0 秒。": "Timeout for lightweight probe commands (reading readyState, hasFocus, main frame tree, etc.), shorter than the default command timeout. Default 3.0 s.",
  "输入事件等待超时": "Input event timeout",
  "鼠标 / 键盘输入事件的单次等待上限。输入是『发了就算数』的最佳努力操作；某台机器上个别事件确认很慢时，超时即继续，避免一次点击被拖成几十秒。默认 2.0 秒。": "Per-event wait cap for mouse / keyboard input. Input is fire-and-forget best-effort; if an individual event's ACK is slow on some machine, the wait times out and continues, so one click is never dragged into tens of seconds. Default 2.0 s.",
  "原始 HTML 读取超时": "Raw HTML read timeout",
  "debug 模式下读取整页原始 HTML 的超时，仅影响调试日志。默认 20.0 秒。": "Timeout for reading the full raw HTML in debug mode; only affects debug logs. Default 20.0 s.",
  "启动就绪总超时": "Launch-ready timeout",
  "启动浏览器后，等待 DevToolsActivePort 端口文件与 CDP 服务就绪的总超时。机器慢或安全软件拦截时可调大。默认 25.0 秒。": "After launching the browser, the overall timeout for the DevToolsActivePort file and CDP service to become ready. Increase on slow machines or when security software interferes. Default 25.0 s.",
  "端口文件轮询间隔": "Port-file poll interval",
  "启动时轮询 DevToolsActivePort 文件的间隔。默认 0.1 秒。": "The polling interval for the DevToolsActivePort file during launch. Default 0.1 s.",
  "CDP 服务轮询间隔": "CDP service poll interval",
  "启动时轮询 /json/version 等待 CDP 服务就绪的间隔。默认 0.2 秒。": "The polling interval for /json/version while waiting for the CDP service during launch. Default 0.2 s.",
  "复用浏览器就绪超时": "Reuse-ready timeout",
  "复用上一次已启动的浏览器时，等待其 CDP 就绪的超时；超时则改为重新启动。默认 2.0 秒。": "When reusing a previously launched browser, the timeout for its CDP to become ready; on timeout it launches a fresh one. Default 2.0 s.",
  "端口探测超时": "Port probe timeout",
  "检测浏览器端口是否存活（GET /json/version）的单次超时，也用于浮动按钮的连接状态轮询。默认 1.0 秒。": "Single-attempt timeout for checking whether the browser port is alive (GET /json/version); also used by the floating button's connection polling. Default 1.0 s.",
  "鼠标移动每步间隔": "Mouse move per-step interval",
  "拟人移动鼠标时，每个中间点的间隔范围（随机取值）。减小可加快点击，但过小可能被反爬识别。默认 0.008 ~ 0.025 秒。": "Interval range between each intermediate point when moving the mouse human-likely (random). Smaller speeds up clicks but may be detected by anti-bot. Default 0.008 ~ 0.025 s.",
  "元素定位后停顿": "Post-locate settle",
  "把元素滚动进视口后、获取其几何信息前的停顿。默认 0.05 ~ 0.12 秒。": "Pause after scrolling an element into view and before reading its geometry. Default 0.05 ~ 0.12 s.",
  "点击悬停停顿": "Click hover settle",
  "鼠标移到目标上后、按下鼠标之前的停顿。默认 0.04 ~ 0.12 秒。": "Pause after moving onto the target and before pressing. Default 0.04 ~ 0.12 s.",
  "按下到松开停顿": "Press-to-release settle",
  "鼠标按下与松开之间的停顿。默认 0.05 ~ 0.12 秒。": "Pause between mouse press and release. Default 0.05 ~ 0.12 s.",
  "输入聚焦停顿": "Input focus settle",
  "点击输入框聚焦后、开始输入前的停顿。默认 0.08 ~ 0.18 秒。": "Pause after clicking to focus an input and before typing. Default 0.08 ~ 0.18 s.",
  "清空输入框停顿": "Input clear settle",
  "清空输入框原有内容后的停顿。默认 0.05 ~ 0.10 秒。": "Pause after clearing an input's existing content. Default 0.05 ~ 0.10 s.",
  "逐字符输入间隔": "Per-character typing interval",
  "逐字符输入时，每个字符之间的间隔。长文本会明显累加耗时，是输入类操作最主要的延迟来源。默认 0.03 ~ 0.12 秒。": "Interval between characters when typing. Long text accumulates noticeably; this is the main latency source for input actions. Default 0.03 ~ 0.12 s.",
  "拖动按下停顿": "Drag press settle",
  "拖动时在起点按下鼠标前后的停顿。默认 0.05 ~ 0.12 秒。": "Pause around pressing the mouse at the drag start point. Default 0.05 ~ 0.12 s.",
  "拖动移动每步间隔": "Drag move per-step interval",
  "拖动过程中鼠标移动每个中间点的间隔。默认 0.01 ~ 0.03 秒。": "Interval between each intermediate point while dragging. Default 0.01 ~ 0.03 s.",
  "滚动步间停顿": "Scroll step settle",
  "每次滚动（滚轮 / 整页）后等待页面响应的停顿；滚动类操作可能连续多步，累加后较可观。默认 0.15 ~ 0.35 秒。": "Pause after each scroll (wheel / full page) to let the page respond; scrolling may run several steps, so it adds up. Default 0.15 ~ 0.35 s.",
  "快照": "Snapshots",
  "快照列表": "Snapshot list",
  "暂无快照": "No snapshots yet",
  "条消息": "messages",
  "确定删除快照": "Delete snapshot?",
  "查看已删除multi-agent的快照": "View snapshots of deleted multi-agents",
  "暂无已删除的multi-agent": "No deleted multi-agents",
  "个快照": "snapshots",
  "删除全部快照": "Delete all snapshots",
  "确定删除该 multi-agent 的全部快照": "Delete all snapshots of this multi-agent?",
  "重命名": "Rename",
  "重命名快照": "Rename snapshot",
  "会话名称": "Session name",
  "快照名称不能为空": "Snapshot name cannot be empty",
  "已重命名": "Renamed",
  // 会话显示名称（重命名 / 新建会话）相关文案。显示名存在后端 thread_meta.display_name（ID145）。
  "重命名会话": "Rename session",
  "会话显示名称": "Session display name",
  "会话显示名称不能为空": "Session display name cannot be empty",
  "会话实际名称": "Actual session name",
  "会话名称不能为空": "Session name cannot be empty",
  "创建": "Create",
  "创建后会以同名显示在会话列表里；之后可用「重命名」修改显示名称，实际名称与历史数据不会被改动。": "It will be shown under the same name in the session list; you can later change the display name with 'Rename' — the actual name and history stay untouched.",
  "命名冲突": "Naming conflict",
  "实际名称": "actual name",
  "实际名称：{name}": "Actual name: {name}",
  "实际名称（后端会话名）：": "Actual name (backend session name): ",
  "重命名只改显示名称，不会改动会话历史与后端 thread 名。": "Renaming only changes the display name; the conversation history and the backend thread name are untouched.",
  "修改会话的显示名称（不会改动后端会话名与历史）": "Change the session's display name (the backend session name and history are untouched)",
  "名称「{name}」已经是一个已有会话的实际名称（后端 thread 名），那个会话现在也显示为「{name}」。": "The name '{name}' is already the actual name (backend thread name) of an existing session, and that session is displayed as '{name}' too.",
  "名称「{name}」已经是一个已有会话的实际名称（后端 thread 名），那个会话现在显示为「{shown}」。": "The name '{name}' is already the actual name (backend thread name) of an existing session, which is currently displayed as '{shown}'.",
  "名称「{name}」已经被另一个会话用作显示名称，它对应的实际名称是「{act}」。": "The name '{name}' is already used as the display name of another session, whose actual name is '{act}'.",
  "命名冲突：显示名称「{name}」已经被另一个会话占用（那个会话的实际名称是「{act}」）。": "Naming conflict: the display name '{name}' is already taken by another session (whose actual name is '{act}').",
  "会话「{a}」的显示名因冲突已改为「{b}」": "The display name of session '{a}' was changed to '{b}' due to a conflict.",
  "会话「{a}」已导入，但显示名没有保存成功：{err}": "Session '{a}' was imported, but its display name could not be saved: {err}",
  "显示重命名按钮": "Show rename button",
  "开启后，会话列表里每个会话的「隐藏」按钮左侧会显示「重命名」按钮，可修改该会话的显示名称；显示名称保存在该 multi-agent 的会话数据里，会随导出/导入会话一起迁移，不会改动后端 thread 名与历史数据。关闭后该按钮不再显示（已改好的显示名称仍然保留）。": "When enabled, a 'Rename' button appears to the left of 'Hide' for every session in the session list, letting you change that session's display name; display names are stored with the multi-agent's session data and travel with session export/import, and never change the backend thread name or history. When disabled, the button is hidden (display names you already set are kept).",
  "重命名按钮颜色": "Rename button color",
  "会话列表里「重命名」按钮的边框与文字颜色（底色固定为白色）。点击色块可自定义，默认黑色。仅在上面的「显示重命名按钮」开启时可见。": "Border and text color of the 'Rename' button in the session list (the background stays white). Click the swatch to customize; black by default. Only visible when 'Show rename button' above is enabled.",
  "等待确认…": "Awaiting confirmation…",
  "历史消息任意时间可编辑": "Edit any historical message",
  "开启编辑模式": "Enable edit mode",
  "开启后，会话界面右上角会出现「进入编辑模式」按钮，可编辑历史消息。": "When enabled, an 'Enter Edit Mode' button appears at the top-right of the chat view to edit historical messages.",
  "开启后，无论多久远的历史消息都能进入编辑模式编辑；关闭时只编辑最近一轮对话。": "When enabled, messages of any age can be edited in edit mode; when disabled, only the latest turn is editable.",
  "历史消息所有类型可编辑": "Edit all message types",
  "开启后，用户消息、思考过程、工具调用、工具结果都能编辑；关闭时只编辑 AI 回复正文。": "When enabled, user messages, reasoning, tool calls and tool results can all be edited; when disabled, only AI reply text is editable.",
  "进入编辑模式": "Enter Edit Mode",
  "退出编辑模式": "Exit Edit Mode",
  "编辑模式": "Edit Mode",
  "确认改动": "Apply",
  "撤销改动": "Undo",
  "是否提交对历史消息的更改": "Submit changes to the historical messages?",
  "更改已生效": "Changes applied",
  "编辑历史消息失败": "Failed to edit history message",
  "写入中": "Writing…",
  "加载模型中": "Loading model…",
  "写入失败，失败原因：": "Write failed. Reason: ",
  "写入超时（超过 30 秒未完成），请重试。": "Write timed out (over 30 seconds). Please retry.",
  "无法连接到服务端，请确认程序仍在运行后重试。": "Cannot connect to the server. Please make sure the app is still running and retry.",
  "连接已断开，写入未完成。": "Connection closed; the write was not completed.",
  "（已停止提交剩余 {n} 处改动）": " (stopped submitting the remaining {n} change(s))",
  "关闭": "Close",
  "未知错误": "Unknown error",
  "当前处于编辑模式，请先退出编辑模式后再离开。是否退出编辑模式？": "You are in edit mode. Exit edit mode before leaving?",
  "查看/编辑记忆库": "View / Edit Memory Store",
  "重试": "Retry",
  "数据库服务正在启动，请稍候…": "The database service is starting. Please wait…",
  "程序正在为你加载数据库服务，通常很快；电脑配置较低时可能需要 1～2 分钟。就绪后会自动进入，请不要关闭窗口。": "The app is loading the database service. This is usually quick; on slower computers it may take 1–2 minutes. The interface will open automatically once ready — please don't close this window.",
  "已等待 {sec} 秒": "Waited {sec}s",
  "暂无记忆": "No memories yet",
  "更新于": "Updated at",
  "编辑记忆": "Edit Memory",
  "主题": "Subject",
  "内容": "Content",
  "主题不能为空": "Subject cannot be empty",
  "确定删除该条记忆？此操作不可撤销。": "Delete this memory? This cannot be undone.",
  "删除全部历史消息": "Delete all history messages",
  "删除全部历史消息后不可恢复。可先归档为快照再删除，或直接删除。": "Deleted history cannot be restored. You can archive it as a snapshot first and then delete, or delete directly.",
  "归档为快照后删除": "Archive as snapshot, then delete",
  "直接删除": "Delete directly",
  "已归档为快照（{n} 条消息）": "Archived as snapshot ({n} messages)",
  "归档快照失败，已取消删除": "Failed to archive snapshot; deletion cancelled",
  "删除全部历史消息失败": "Failed to delete all history messages",
  "归档快照失败，失败原因：": "Failed to archive snapshot. Reason: ",
  "删除全部历史消息失败，失败原因：": "Failed to delete all history messages. Reason: ",
  "操作未完成，请重试。": "The operation did not complete. Please retry.",
  "连接已断开，操作未完成。": "Connection closed; the operation did not complete.",
  "撤回会删除这条用户消息及其之后的所有消息：AI 回复、子 agent 的回复与工具调用记录都会一并消失，子 agent 的对话上下文也会同步回退到这条消息之前。此操作不可恢复，是否确认撤回？": "Withdrawing deletes this user message and everything after it: AI replies, sub-agent replies and tool-call records all disappear, and sub-agent conversation context is rolled back to before this message as well. This cannot be undone. Withdraw anyway?",
  "确认撤回": "Withdraw",
  "撤回失败": "Failed to withdraw",
  "已撤回这条消息及其之后的所有消息": "Withdrew this message and everything after it",
  "已撤回，但后端校验未通过，请检查历史是否正常（详见 logs/server.log）。": "Withdrawn, but the backend verification did not pass. Please check whether the history looks right (see logs/server.log).",
  "已撤回：当前的所有消息已被清空（不会恢复被裁掉的旧对话）。": "Withdrawn: all current messages have been cleared (the trimmed-away earlier conversation is not restored).",
  "已撤回：这个会话的历史已全部清空（不可恢复）。": "Withdrawn: this session's entire history has been cleared (cannot be undone).",
  "注意：这次撤回会清掉当前的所有消息（不只是这条之后的），无法恢复。": "Note: this withdrawal will clear ALL messages in this session (not just the ones after this message). This cannot be undone.",
  "回复还在进行中，请等它结束再撤回。": "A reply is still in progress; wait until it finishes before withdrawing.",
  "namespace": "namespace",
  "唯一标识：同时用作 agent_id（配置文件名 configs/&lt;名称&gt;.json）与 checkpoint 数据库名。创建后不可更改；不能与其他 multi-agent 重名。": "Unique identity: used both as agent_id (config file configs/<name>.json) and as the checkpoint database name. Cannot be changed after creation; must be unique across multi-agents.",
  "该 multi-agent 的内部标识（agent_id / checkpoint 数据库）仍与名称不一致：程序下次启动会自动改名；如果一直不变，请查看 logs/server.log 或 configs/identity_migration.json。": "This multi-agent's internal identifiers (agent_id / checkpoint database) still differ from its name. The app will try to rename them on the next start; if this persists, check logs/server.log or configs/identity_migration.json.",
  "请填写长期记忆分组": "Please fill in the long-term memory group",
  "长期记忆分组的单个层级不能包含点号，请用逗号分隔层级（例如 teamA,projectX）": "A single memory group level cannot contain a dot; separate levels with commas (e.g. teamA,projectX)",
  "名称不能是「.」或「..」": "The name cannot be '.' or '..'",
  "名称不能以点开头（会变成隐藏文件）": "The name cannot start with a dot (it would become a hidden file)",
  "「postgres」等系统库名称不能作为 multi-agent 名称": "System database names such as 'postgres' cannot be used as a multi-agent name",
  "「settings」等程序内部配置文件名不能作为 multi-agent 名称": "Internal config file names such as 'settings' cannot be used as a multi-agent name",
  "名称不能以点或空格结尾（Windows 文件名限制）": "The name cannot end with a dot or space (Windows filename restriction)",
  "名称不能包含这些字符：": "The name cannot contain these characters: ",
  "（名称会同时用作文件名与数据库名）": " (the name is used as both the file name and the database name)",
  "名称过长：最多 63 字节（约 21 个汉字或 63 个英文字符），因为名称会直接作为 checkpoint 数据库名。": "Name too long: at most 63 bytes (about 21 Chinese characters or 63 English characters), because the name is used directly as the checkpoint database name.",
  "服务器：": "Server: ",
  "数据库：": "Database: ",
  "（未填写）": "(not filled in)",
  "（填写名称后自动生成）": "(generated after you enter a name)",
  "服务器只由连接前缀里的 host:port 决定；同一 host:port 才是同一台 PostgreSQL。pgAdmin 里的「服务器」名字只是连接配置的显示名，不改变数据位置。": "The server is determined only by host:port in the connection prefix; only the same host:port is the same PostgreSQL instance. The 'server' names in pgAdmin are just display names for connection profiles and do not change where data lives.",
  "连接串里的数据库名": "The database name in the connection string",
  "会被忽略：实际库名由名称自动生成。": " is ignored: the actual database name is generated from the name.",
  "按当前填写内容实时拼出的完整连接串（密码已脱敏）。数据库名一栏只是示例，实际由名称自动生成。": "Connection string composed live from the current inputs (password masked). The database name shown is only a sample; the actual one is generated from the name.",
  "连接前缀 = 连接串里「数据库名」前面的全部内容：协议://用户名:密码@主机:端口/。<br/><br/>例如 postgresql://user:passwd@localhost:5432/<br/><br/>它回答「连到哪台数据库服务器、用哪个账号」。注意结尾的斜杠 / 不能少；数据库名由名称自动生成，不需要在这里填。": "Connection prefix = everything before the database name in the connection string: protocol://user:password@host:port/.<br/><br/>e.g. postgresql://user:passwd@localhost:5432/<br/><br/>It answers 'which database server, with which account'. The trailing slash / is required; the database name is generated from the name, so it is not needed here.",
  "直接粘贴数据库服务商提供的整条连接串（PostgreSQL 官方 URI 格式）。<br/><br/>例如 postgresql://user:passwd@localhost:5432/mydb?sslmode=disable<br/><br/>程序只从中拆出连接前缀、连接后缀；其中的数据库名会被忽略，实际库名由名称自动生成。": "Paste the whole connection string provided by your database vendor (official PostgreSQL URI format).<br/><br/>e.g. postgresql://user:passwd@localhost:5432/mydb?sslmode=disable<br/><br/>The app only extracts the connection prefix and suffix; the database name in it is ignored and the actual database is derived from the name.",
  "勾选后，本 multi-agent 直接使用主界面「系统设置 → 全局postgres连接设置」里的连接前缀与连接后缀（主机 / 账号 / 密码 / SSL）；checkpoint 数据库名仍由名称自动生成。取消勾选可为本 multi-agent 单独设置连接。": "When checked, this multi-agent uses the connection prefix and suffix (host / account / password / SSL) configured under Settings → Global PostgreSQL connection settings on the main screen; the checkpoint database name is still derived from the name. Uncheck to set the connection separately for this multi-agent.",
  "用途：让所有 multi-agent 共用同一套数据库连接（主机、账号、密码、SSL）；checkpoint 数据库名由每个 multi-agent 的名称自动生成（保存时程序会自动建库），长期记忆统一使用全局 store 数据库。": "Purpose: let all multi-agents share the same database connection (host, account, password, SSL). The checkpoint database name is derived from each multi-agent's name (the app creates it automatically on save), and long-term memory always uses the global store database.",
  "所以这里只需填「前缀 + 后缀」即可，checkpoint 数据库名由每个 multi-agent 的名称自动生成；也可以直接粘贴整条连接串，程序会自动帮你切出前缀与后缀（其中的数据库名会被忽略）。": "So you only need to fill in 'prefix + suffix' here; each multi-agent's checkpoint database name is derived from its name. Alternatively, paste the whole connection string and the app extracts the prefix and suffix automatically (the database name in it is ignored).",
  "迁移前会先按连接前缀识别服务器（host:port）：同一 host:port 才是同一台 PostgreSQL；pgAdmin 里的「服务器」名字只是连接配置的显示名，不改变数据位置。": "Before migrating, the app identifies the server from the connection prefix (host:port): only the same host:port is the same PostgreSQL instance. The 'server' names in pgAdmin are just display names for connection profiles and do not change where data lives.",
  "（未知）": "(unknown)",
  "正在进行的对话": "Ongoing conversations",
  "查看正在进行的对话": "View ongoing conversations",
  "当前有 {a} 个对话正在进行": "{a} conversation(s) in progress",
  "当前有 {a} 个对话正在进行，{b} 个已经完工": "{a} conversation(s) in progress, {b} completed",
  "正在进行": "In progress",
  "已经完工": "Completed",
  "任务完成": "Completed",
  "该会话正在进行": "This conversation is in progress",
  "该会话正在运行或等待验收，暂时不能隐藏或删除": "This conversation is running or awaiting acceptance and cannot be hidden or deleted yet.",
  "该 multi-agent 还有进行中或待验收的会话，暂时不能编辑、隐藏或删除": "This multi-agent still has an in-progress or unaccepted conversation and cannot be edited, hidden, or deleted yet.",
  "该 multi-agent 有会话正在进行": "A conversation of this multi-agent is in progress",
  "该会话的浏览器已打开（每个会话使用独立浏览器实例）": "This conversation's browser is open (each conversation uses an independent browser instance)",
  "该会话的浏览器已打开；圆点颜色与「会话选择」页的浏览器标记一致（浅底=边框色，圆点=字体主题色）": "This conversation's browser is open; the dot color matches the browser marker on the conversation list (tint = border color, dot = text theme color)",
  "该会话正在运行或等待验收，暂时不能删除。请等它完成并验收后再删除。": "This conversation is running or awaiting acceptance and cannot be deleted yet. Please wait until it is completed and accepted.",
  /* ── 会话导出 / 导入 ─────────────────────────────────────────── */
  "开启导出对话功能": "Enable conversation export",
  "开启后，会话选择页底部会出现「导出会话」按钮，可把选中的会话连同所属 multi-agent 配置一起打包导出；主界面也会出现「导入会话」按钮。": "When enabled, an “Export conversations” button appears at the bottom of the conversation list: it packs the selected conversations together with their multi-agent config into one file. An “Import conversations” button also appears on the main screen.",
  "导出会话加密": "Encrypt exported conversations",
  "导出的会话会包含该 multi-agent 配置里的模型调用 API key（以及子 agent 的 key、MCP 鉴权头等敏感内容）。若导出文件会离开本机，建议开启加密；开启后导入时必须输入同一个密码。": "Exported conversations contain the model API keys of that multi-agent config (plus sub-agent keys, MCP auth headers and other sensitive data). If the file may leave this machine, encryption is recommended. When enabled, the same password is required to import.",
  "配置导出会话加密密码": "Export encryption password",
  "配置密码": "Set password",
  "已设置（{n} 个字符）": "Set ({n} characters)",
  "未设置": "Not set",
  "密码已记录，点「保存」后生效": "Password recorded — click “Save” to apply",
  "显示密码": "Show password",
  "显示前缀": "Show prefix",
  "隐藏前缀": "Hide prefix",
  "固定前缀（密码少于 10 个字符时会自动拼在密码前面，可选中复制）：": "Fixed prefix (prepended automatically when the password is shorter than 10 characters; you can select and copy it):",
  "导出会话会把该 multi-agent 的完整配置一起打包，其中包含模型调用 API key。设置密码后，导出的文件会用 AES-256-GCM 加密（扩展名 .zip.enc），导入时必须输入同一个密码。": "Exporting a conversation also packs the whole multi-agent config, which contains model API keys. With a password set, the exported file is encrypted with AES-256-GCM (extension .zip.enc) and the same password is required to import it.",
  "密码少于 10 个字符时，程序会自动在密码前面补上固定的长前缀再用于加密；导入时输入同样的原始密码即可，不需要自己加前缀。": "If the password is shorter than 10 characters, the app automatically prepends a fixed long prefix before encrypting. When importing, just enter the same original password — you do not need to type the prefix.",
  "导出会话": "Export conversations",
  "确定导出": "Confirm export",
  "正在导出，请稍候…": "Exporting, please wait…",
  "已取消导出": "Export canceled",
  "已导出到：{path}": "Exported to: {path}",
  "已导出 {n} 个会话": "{n} conversation(s) exported",
  "（{m} 个空会话已跳过）": " ({m} empty conversation(s) skipped)",
  "请先选择要导出的会话": "Please select the conversation(s) to export first",
  "导出的会话会包含模型 API key；若文件会离开本机，建议在系统设置里开启「导出会话加密」": "Exported conversations contain model API keys; if the file may leave this machine, consider enabling “Encrypt exported conversations” in Settings",
  "导入会话": "Import conversations",
  "选择要导入的会话文件": "Choose a conversation export file",
  "选择会话导出位置": "Choose where to save the exported file",
  "请输入导出时设置的密码：": "Enter the password used when exporting:",
  "确定": "OK",
  "来自「{name}」的 {n} 个会话": "{n} conversation(s) from “{name}”",
  "导出文件里的子 agent：": "Sub-agents in this file: ",
  "（无子 agent）": " (none)",
  "加载到本机已有的 multi-agent 配置": "Load into an existing multi-agent on this machine",
  "连同原来的 multi-agent 配置一并导入": "Import the original multi-agent config as well",
  "（无法迁入）": " (cannot be migrated)",
  "无法迁入：{reason}": "cannot be migrated: {reason}",
  "本机已有的配置都无法迁入（原因见上面的选项）；可以选择「连同原来的 multi-agent 配置一并导入」，或点「取消」。": "None of the local configs can take these conversations (see the reasons above). You can choose “Import the original multi-agent config as well”, or click “Cancel”.",
  "只把会话并进去，不会新建配置，也不会改动那张卡片的模型 / prompt / 子 agent 设置。": "Only merges the conversations into it — no new config is created and that card's model / prompt / sub-agent settings are not changed.",
  "总会新建一个 multi-agent 配置（名称不能与已有配置重名）。": "Always creates a new multi-agent config (the name must not duplicate an existing one).",
  "本机有重名的 multi-agent 卡片。若你其实想把这些会话并进那张卡片，请选择上面的": "A local multi-agent card already has this name. If you actually want to merge these conversations into that card, choose",
  "；若要连同配置一并导入，给下面新建的配置起一个不重名的名称即可。": " above; if you want to import the config as well, just give the new config below a unique name.",
  "本机已有同名配置「{name}」，但与要导入的会话不匹配：{reason}。请给下面新建的配置起一个不重名的名称。": "A local config named “{name}” already exists but does not match these conversations: {reason}. Please give the new config below a unique name.",
  "新建 multi-agent 配置的名称（不能与本机已有配置重名）：": "Name of the new multi-agent config (must not duplicate an existing one):",
  "请填写新建的 multi-agent 配置名称": "Please enter a name for the new multi-agent config",
  "本机已有同名配置，请换一个名称": "A local config already uses that name; please choose another",
  "正在导入，请稍候…": "Importing, please wait…",
  "已为导入的会话新建 multi-agent 配置「{name}」": "Created multi-agent “{name}” for the imported conversations",
  "已导入 {n} 个会话到「{name}」": "{n} conversation(s) imported into “{name}”",
  "有 {n} 个会话导入失败": "{n} conversation(s) failed to import",
  "会话「{a}」已重命名为「{b}」（本机已有同名会话）": "“{a}” was renamed to “{b}” because a conversation with that name already exists",
  "请选择要导入到哪个本机配置": "Please choose which local config to import into",
  "附着参考会话": "Attach reference conversation",
  "取消参考会话附着": "Detach reference conversation",
  "取消右侧参考会话，回到单会话界面（不会删除任何消息）": "Detach the reference conversation on the right and return to the single-conversation view (no messages will be deleted).",
  "选择一个 multi-agent 里的会话，在当前页面右侧附着为参考（不可发送消息，只用于参照）": "Choose a conversation from a multi-agent and attach it on the right as a reference (read-only; you cannot send messages there).",
  "选择会话": "Choose a conversation",
  "当前会话": "Current conversation",
  "显示隐藏的 multi-agent": "Show hidden multi-agents",
  "显示隐藏的会话": "Show hidden conversations",
  "没有可选的 multi-agent": "No multi-agent available",
  "选择要附着到右侧的参考会话：": "Choose the reference conversation to attach on the right:",
  "点击一个 multi-agent，再选择它的一个会话。附着后右侧会显示该会话的历史与流式输出（只读参照，不参与发送）；也允许附着当前会话本身。": "Click a multi-agent, then choose one of its conversations. The right column will show that conversation's history and streaming output (read-only reference; it does not send messages). Attaching the current conversation itself is also allowed.",
  "参考会话所属的 multi-agent 已不存在，已取消附着": "The multi-agent that owned the reference conversation no longer exists; the attachment was removed.",
  "拖动调整左右宽度（2:8 ~ 8:2）": "Drag to resize the left/right split (2:8 to 8:2)",
  "是否提交对历史消息的更改（左右两列的改动会一起提交）": "Submit the edits to the history messages? Edits from both columns will be submitted together.",
  "两个会话都在流式输出中，暂不能进入编辑模式": "Both conversations are streaming; edit mode is unavailable right now.",
  "当前处于编辑模式，请先退出编辑模式后再切换参考会话。是否退出编辑模式？": "You are in edit mode. Exit edit mode before switching the reference conversation?",
  "请先退出编辑模式后再操作": "Exit edit mode before using this action.",
  "参考会话加载中，请稍候…": "The reference conversation is still loading. Please wait…",
  "调整会话宽度": "Adjust conversation width",
  "退出会话宽度调整模式": "Exit width adjustment mode",
  "进入宽度调整模式：拖动左侧竖线调整会话渲染区与输入栏的左边界，拖动右侧竖线调整会话渲染区的右边界；只影响历史/流式渲染区与输入栏左侧，不影响顶部按钮栏。退出时按当前窗口大小保存宽度比例。": "Enter width adjustment: drag the left vertical line to move the left edge of the rendered conversation and the input bar, and drag the right vertical line to move the right edge of the rendered conversation. Only the history/streaming area and the input bar's left edge are affected; the top button bar is not. The ratio is saved for the current window size when you exit.",
  "退出宽度调整模式并保存当前窗口大小下的宽度比例": "Exit width adjustment mode and save the width ratio for the current window size",
  "拖动调整会话渲染区与输入栏的左边界": "Drag to adjust the left edge of the conversation and the input bar",
  "拖动调整会话渲染区的右边界": "Drag to adjust the right edge of the rendered conversation",
  "请先退出编辑模式后再调整宽度": "Exit edit mode before adjusting the width.",
  "消息侧边线条设置": "Message side line settings",
  "调整各类消息左侧线条的显示与颜色，仅本机生效。": "Control the display and color of the left-side line on each kind of message; applies to this machine only.",
  "开启消息侧边线条": "Enable message side lines",
  "开启用户消息侧边线条": "Enable user message side line",
  "开启工具消息侧边线条": "Enable tool message side line",
  "开启助手消息侧边线条": "Enable assistant message side line",
  "线条颜色": "Line color",
};
const t = (s) => (lang === "zh" || !I18N_EN[s]) ? s : I18N_EN[s];
function setLang(l) {
  lang = l;
  localStorage.setItem("lang", l);
  render();
}

/* ================= 工具 ================= */
const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

async function api(path, opts = {}) {
  const res = await fetch(path, { headers: { "Content-Type": "application/json" }, ...opts });
  if (!res.ok) {
    let body = null;
    try { body = await res.json(); } catch (e) {}
    const err = new Error((body && body.detail) || res.statusText);
    err.status = res.status;
    if (body) { err.code = body.code; err.retryable = body.retryable; err.data = body.data; }
    throw err;
  }
  return res.json();
}

function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

function brk(s) { return esc(s).replace(/\n/g, "<br>"); }

function toast(msg, isError = false) {
  let wrap = $(".toast-wrap");
  if (!wrap) { wrap = document.createElement("div"); wrap.className = "toast-wrap"; document.body.appendChild(wrap); }
  const el = document.createElement("div");
  el.className = "toast" + (isError ? " error" : "");
  el.textContent = msg;
  wrap.appendChild(el);
  setTimeout(() => el.remove(), 4000);
}

function esc(s) { return String(s ?? "").replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c])); }

/* ================= 浮层（弹窗）可拖动调整大小 / 移动 / 位置尺寸落盘 =================
   需求：所有可弹出的浮层都能拖动边缘改变大小——左上角拖动处管“上 / 左”，
   右下角拖动处管“右 / 下”；也可拖动标题移动位置。尺寸与位置持久记忆
   （存 localStorage，由 ui_prefs_bridge 落盘到后端），下次打开保持。
   位置以“占可移动范围（视口尺寸 - 浮层尺寸）的比例”存储，因此整个窗口放大/缩小时，
   浮层上下左右边距的比例保持不变、位置稳定，且始终被钳制在视口内、不会显示不全。 */
const MODAL_GEOM_KEY = "modal-geom";
const MODAL_MIN_W = 220, MODAL_MIN_H = 120, MODAL_MARGIN = 8;

function loadModalGeomMap() {
  try {
    const v = JSON.parse(localStorage.getItem(MODAL_GEOM_KEY) || "{}");
    return (v && typeof v === "object") ? v : {};
  } catch (e) { return {}; }
}
function saveModalGeom(key, geom) {
  if (!key) return;
  try {
    const map = loadModalGeomMap();
    map[key] = geom;
    localStorage.setItem(MODAL_GEOM_KEY, JSON.stringify(map));
  } catch (e) { /* ignore */ }
}

const _floatingPanels = [];

function enableFloatingResize(el, key, opts) {
  if (!el || el.dataset.floatingResize === "1") return;
  el.dataset.floatingResize = "1";
  key = modalGeomKey(key);
  opts = opts || {};
  const minW = opts.minW || MODAL_MIN_W;
  const minH = opts.minH || MODAL_MIN_H;
  const margin = MODAL_MARGIN;
  const vw = () => document.documentElement.clientWidth;
  const vh = () => document.documentElement.clientHeight;
  // 可选：把浮层限制在某个列容器内（分屏时由分裂按钮栏打开的浮层不允许跨过中间分隔线）
  const boundsEl = opts.boundsEl || null;
  const boundsRect = () => boundsEl
    ? boundsEl.getBoundingClientRect()
    : { left: 0, top: 0, width: vw(), height: vh() };
  // 列内浮层：列极窄（分屏 2:8）时允许缩到比全局下限更小，否则 min-width 会盖过
  // max-width，弹窗仍会越过竖直中线。非列内浮层保持原来的 220×120 下限。
  const minSize = (B) => boundsEl
    ? { w: Math.max(120, Math.min(minW, B.width - 2 * margin)), h: Math.max(80, Math.min(minH, B.height - 2 * margin)) }
    : { w: minW, h: minH };

  const stored = loadModalGeomMap()[key];
  let geom = (stored && typeof stored === "object") ? Object.assign({}, stored) : null;
  let curW = 0, curH = 0, curLeft = 0, curTop = 0;
  let materialized = false;

  const tl = document.createElement("div");
  tl.className = "float-resize-handle float-resize-tl";
  tl.title = t("拖动调整大小");
  const br = document.createElement("div");
  br.className = "float-resize-handle float-resize-br";
  br.title = t("拖动调整大小");
  el.appendChild(tl);
  el.appendChild(br);

  const syncHandles = () => {
    let left, top, right, bottom;
    if (materialized) { left = curLeft; top = curTop; right = curLeft + curW; bottom = curTop + curH; }
    else {
      const r = el.getBoundingClientRect();
      left = r.left; top = r.top; right = r.right; bottom = r.bottom;
    }
    tl.style.left = Math.round(left) + "px";
    tl.style.top = Math.round(top) + "px";
    br.style.left = Math.round(right) + "px";
    br.style.top = Math.round(bottom) + "px";
  };

  const apply = () => {
    el.style.position = "fixed";
    el.style.margin = "0";
    el.style.maxWidth = "none";
    el.style.maxHeight = "none";
    el.style.right = "auto";
    el.style.bottom = "auto";
    el.style.width = Math.round(curW) + "px";
    el.style.height = Math.round(curH) + "px";
    el.style.left = Math.round(curLeft) + "px";
    el.style.top = Math.round(curTop) + "px";
    syncHandles();
  };

  const layoutFromGeom = () => {
    const B = boundsRect();
    const mn = minSize(B);
    const maxW = Math.max(mn.w, B.width - 2 * margin);
    const maxH = Math.max(mn.h, B.height - 2 * margin);
    curW = Math.max(mn.w, Math.min(geom.w || maxW, maxW));
    curH = Math.max(mn.h, Math.min(geom.h || maxH, maxH));
    const fx = typeof geom.fx === "number" ? geom.fx : 0.5;
    const fy = typeof geom.fy === "number" ? geom.fy : 0.5;
    if (boundsEl) {
      const freeX = Math.max(0, B.width - 2 * margin - curW);
      const freeY = Math.max(0, B.height - 2 * margin - curH);
      curLeft = B.left + margin + fx * freeX;
      curTop = B.top + margin + fy * freeY;
    } else {
      const freeX = Math.max(0, B.width - curW);
      const freeY = Math.max(0, B.height - curH);
      curLeft = fx * freeX;
      curTop = fy * freeY;
      curLeft = Math.max(margin, Math.min(curLeft, Math.max(margin, vw() - curW - margin)));
      curTop = Math.max(margin, Math.min(curTop, Math.max(margin, vh() - curH - margin)));
    }
    materialized = true;
    apply();
  };

  const capture = () => {
    const B = boundsRect();
    const freeX = Math.max(0, B.width - curW);
    const freeY = Math.max(0, B.height - curH);
    if (boundsEl) {
      const innerX = Math.max(0, B.width - 2 * margin - curW);
      const innerY = Math.max(0, B.height - 2 * margin - curH);
      geom = {
        w: Math.round(curW), h: Math.round(curH),
        fx: innerX ? Math.min(Math.max(0, (curLeft - B.left - margin) / innerX), 1) : 0,
        fy: innerY ? Math.min(Math.max(0, (curTop - B.top - margin) / innerY), 1) : 0,
      };
      return;
    }
    geom = {
      w: Math.round(curW), h: Math.round(curH),
      fx: freeX ? Math.min(Math.max(0, curLeft / freeX), 1) : 0,
      fy: freeY ? Math.min(Math.max(0, curTop / freeY), 1) : 0,
    };
  };

  const materialize = () => {
    if (materialized) return;
    const r = el.getBoundingClientRect();
    const B = boundsRect();
    const mn = minSize(B);
    const maxW = Math.max(mn.w, (boundsEl ? B.width : vw()) - 2 * margin);
    const maxH = Math.max(mn.h, (boundsEl ? B.height : vh()) - 2 * margin);
    curW = Math.max(mn.w, Math.min(r.width || mn.w, maxW));
    curH = Math.max(mn.h, Math.min(r.height || mn.h, maxH));
    if (boundsEl) {
      curLeft = Math.min(Math.max(B.left + margin, r.left), Math.max(B.left + margin, B.left + B.width - curW - margin));
      curTop = Math.min(Math.max(B.top + margin, r.top), Math.max(B.top + margin, B.top + B.height - curH - margin));
    } else {
      curLeft = Math.min(Math.max(margin, r.left), Math.max(margin, vw() - curW - margin));
      curTop = Math.min(Math.max(margin, r.top), Math.max(margin, vh() - curH - margin));
    }
    capture();
    materialized = true;
    apply();
  };

  const startDrag = (e, mode) => {
    if (e.button != null && e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    materialize();
    const sx = e.clientX, sy = e.clientY;
    const s = { left: curLeft, top: curTop, w: curW, h: curH };
    const onMove = (ev) => {
      const dx = ev.clientX - sx, dy = ev.clientY - sy;
      const B = boundsRect();
      const mn = minSize(B);
      if (mode === "move") {
        curW = s.w; curH = s.h;
        curLeft = Math.min(Math.max(B.left + margin, s.left + dx), Math.max(B.left + margin, B.left + B.width - s.w - margin));
        curTop = Math.min(Math.max(B.top + margin, s.top + dy), Math.max(B.top + margin, B.top + B.height - s.h - margin));
      } else if (mode === "tl") {
        const right = s.left + s.w, bottom = s.top + s.h;
        curLeft = Math.min(Math.max(B.left + margin, s.left + dx), Math.max(B.left + margin, right - mn.w));
        curTop = Math.min(Math.max(B.top + margin, s.top + dy), Math.max(B.top + margin, bottom - mn.h));
        curW = right - curLeft;
        curH = bottom - curTop;
      } else { // br
        curLeft = s.left; curTop = s.top;
        curW = Math.min(Math.max(mn.w, s.w + dx), Math.max(mn.w, B.left + B.width - margin - s.left));
        curH = Math.min(Math.max(mn.h, s.h + dy), Math.max(mn.h, B.top + B.height - margin - s.top));
      }
      apply();
    };
    const onUp = () => {
      document.removeEventListener("pointermove", onMove);
      document.removeEventListener("pointerup", onUp);
      document.removeEventListener("pointercancel", onUp);
      document.body.classList.remove("floating-dragging");
      capture();
      saveModalGeom(key, geom);
    };
    document.addEventListener("pointermove", onMove);
    document.addEventListener("pointerup", onUp);
    document.addEventListener("pointercancel", onUp);
    document.body.classList.add("floating-dragging");
  };

  tl.addEventListener("pointerdown", (e) => startDrag(e, "tl"));
  br.addEventListener("pointerdown", (e) => startDrag(e, "br"));

  const dragBy = opts.dragBy || "h3";
  const title = dragBy ? el.querySelector(dragBy) : null;
  if (title) {
    title.classList.add("float-drag-handle");
    if (!title.title) title.title = t("拖动移动");
    title.addEventListener("pointerdown", (e) => {
      if (e.target.closest("button, a, input, select, textarea, .info-icon")) return;
      startDrag(e, "move");
    });
  }

  const onWindowResize = () => {
    if (!el.isConnected) return;
    if (materialized && geom) layoutFromGeom();
    else syncHandles();
  };
  _floatingPanels.push({ el, onWindowResize });

  if (window.ResizeObserver) {
    try {
      new ResizeObserver(() => { if (!materialized && el.isConnected) syncHandles(); }).observe(el);
    } catch (e) { /* ignore */ }
  }

  if (geom && geom.w > 0 && geom.h > 0) {
    layoutFromGeom();
  } else if (opts.materialize) {
    materialize();
    saveModalGeom(key, geom);
  } else {
    syncHandles();
  }
}

function repositionFloatingPanels() {
  for (let i = _floatingPanels.length - 1; i >= 0; i--) {
    const p = _floatingPanels[i];
    if (!p.el.isConnected) { _floatingPanels.splice(i, 1); continue; }
    try { p.onWindowResize(); } catch (e) { /* ignore */ }
  }
}
window.addEventListener("resize", repositionFloatingPanels);

/* 把浮层挂进某一列（分屏时由分裂按钮栏打开的浮层）：
   · mask 走列内绝对定位，弹窗在该列内居中；
   · 几何用 split:<side>:<name> 单独落盘，并始终夹在本列范围内。 */
function mountScopedModal(mask, scopeEl, side, name) {
  if (!scopeEl) { document.body.appendChild(mask); return; }
  mask.classList.add("modal-mask-scoped");
  scopeEl.appendChild(mask);
  const modal = mask.querySelector(".modal");
  if (modal) {
    modal.style.width = "min(760px, calc(100% - 24px))";
    enableFloatingResize(modal, `split:${side || "x"}:${name}`, { boundsEl: scopeEl });
  }
}

/* 自动为任何插入到 body 的 .modal-mask > .modal 启用上述能力（无需在每个弹窗里手动接线）。
   每个弹窗用 .modal 上的 data-modal-key 区分，以便分别记忆尺寸与位置。 */
const _floatingModalObserver = new MutationObserver((muts) => {
  for (const mut of muts) {
    if (!mut.addedNodes) continue;
    mut.addedNodes.forEach((n) => {
      if (n.nodeType !== 1 || !n.classList || !n.classList.contains("modal-mask")) return;
      const el = n.querySelector(".modal");
      if (!el) return;
      const key = el.dataset.modalKey || ("modal:" + (el.className || "").trim());
      enableFloatingResize(el, key, {});
    });
  }
});
if (document.body) _floatingModalObserver.observe(document.body, { childList: true });

/* 通用只读内容查看弹窗：在当前视窗内弹出，展示消息注入块 / 记忆附着等全文。
   bodyHtml 需为已转义好的 HTML；onClose 用于复位触发按钮的高亮态。 */
function showContentModal(title, bodyHtml, onClose) {
  const mask = document.createElement("div");
  mask.className = "modal-mask";
  mask.innerHTML = `<div class="modal content-view-modal" data-modal-key="contentView">
    <h3>${title || ""}</h3>
    <div class="modal-body content-view-body">${bodyHtml || ""}</div>
    <div class="modal-actions"><button class="btn primary" data-close>${t("关闭")}</button></div>
  </div>`;
  document.body.appendChild(mask);
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    mask.remove();
    if (onClose) onClose();
  };
  mask.querySelector("[data-close]").onclick = close;
  mask.addEventListener("click", (e) => { if (e.target === mask) close(); });
  return mask;
}

/* ================= 记忆库（查看 / 编辑） ================= */

function fmtMemoryTime(iso) {
  if (!iso) return "";
  const d = new Date(iso);
  if (isNaN(d.getTime())) return String(iso);
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

async function openMemoryStoreModal(opts = {}) {
  const agentId = opts.agentId || S.agentId;
  if (!agentId) return;
  // 分屏时由某一列的「查看/编辑记忆库」打开：浮层挂在该列内部，只覆盖这一列，
  // 尺寸/位置单独落盘（split:<side>:memoryStore），不与非分屏参数混淆。
  const scopeEl = opts.scopeEl || null;
  const side = opts.side || null;
  const mask = document.createElement("div");
  mask.className = "modal-mask" + (scopeEl ? " modal-mask-scoped" : "");
  mask.innerHTML = `<div class="modal memory-modal" data-modal-key="memoryStore">
    <h3>🧠 ${t("查看/编辑记忆库")}</h3>
    <div class="modal-body memory-list" id="memoryList"><div class="muted">${t("加载中…")}</div></div>
    <div class="modal-actions">
      <button class="btn primary" data-close>${t("关闭")}</button>
    </div>
  </div>`;
  if (scopeEl) {
    scopeEl.appendChild(mask);
    const modal = mask.querySelector(".modal");
    if (modal) {
      modal.style.width = "min(760px, calc(100% - 24px))";
      enableFloatingResize(modal, `split:${side || "x"}:memoryStore`, { boundsEl: scopeEl });
    }
  } else {
    document.body.appendChild(mask);
  }
  const close = () => mask.remove();
  mask.querySelector("[data-close]").onclick = close;
  mask.addEventListener("click", (e) => { if (e.target === mask) close(); });

  const listEl = mask.querySelector("#memoryList");
  const load = async () => {
    listEl.innerHTML = `<div class="muted">${t("加载中…")}</div>`;
    try {
      const items = await api(`/api/agents/${encodeURIComponent(agentId)}/memories`);
      renderMemoryList(items, listEl, load, { agentId, scopeEl, side });
    } catch (e) {
      listEl.innerHTML = `<div class="muted">${brk(e.message)}</div>`;
    }
  };
  await load();
}

function renderMemoryList(items, root, reload, opts = {}) {
  const agentId = opts.agentId || S.agentId;
  root.innerHTML = "";
  if (!items || !items.length) {
    root.innerHTML = `<div class="muted">${t("暂无记忆")}</div>`;
    return;
  }
  const list = document.createElement("div");
  list.className = "memory-items";
  items.forEach((it) => {
    const entries = Object.entries(it.value || {});
    const subject = entries.length ? entries[0][0] : "";
    const content = entries.length ? String(entries[0][1]) : "";
    const row = document.createElement("div");
    row.className = "memory-item";
    row.innerHTML = `
      <div class="memory-item-main">
        <div class="memory-subject">${esc(subject)}</div>
        <div class="memory-content">${esc(content)}</div>
        <div class="memory-meta">${t("更新于")} ${esc(fmtMemoryTime(it.updated_at))}</div>
      </div>
      <div class="memory-item-actions">
        <button class="btn small" data-act="edit">${t("编辑")}</button>
        <button class="btn small danger" data-act="del">${t("删除")}</button>
      </div>`;
    row.querySelector('[data-act="del"]').onclick = async () => {
      // 列内记忆库打开时，删除确认也留在同一列内，不越过中间分隔线。
      const ans = await askConfirm(t("确定删除该条记忆？此操作不可撤销。"), {
        scopeEl: opts.scopeEl || null,
        side: opts.side || "",
      });
      if (ans !== "yes") return;
      try {
        await api(`/api/agents/${encodeURIComponent(agentId)}/memories/${encodeURIComponent(it.key)}`, { method: "DELETE" });
        toast(t("已删除"));
        await reload();
      } catch (e) { toast(e.message, true); }
    };
    row.querySelector('[data-act="edit"]').onclick = () => {
      openMemoryEditModal(subject, content, async (newSubject, newContent) => {
        try {
          await api(`/api/agents/${encodeURIComponent(agentId)}/memories/${encodeURIComponent(it.key)}`, {
            method: "PUT",
            body: JSON.stringify({ value: { [newSubject]: newContent } }),
          });
          toast(t("已保存"));
          await reload();
        } catch (e) { toast(e.message, true); }
      }, { scopeEl: opts.scopeEl || null, side: opts.side || null });
    };
    list.appendChild(row);
  });
  root.appendChild(list);
}

function openMemoryEditModal(subject, content, onSave, opts = {}) {
  const scopeEl = opts.scopeEl || null;
  const side = opts.side || null;
  const mask = document.createElement("div");
  mask.className = "modal-mask" + (scopeEl ? " modal-mask-scoped" : "");
  mask.innerHTML = `<div class="modal memory-edit-modal" data-modal-key="memoryEdit">
    <h3>${t("编辑记忆")}</h3>
    <label class="memory-field-label">${t("主题")}</label>
    <input class="memory-edit-subject" type="text" value="${esc(subject)}">
    <label class="memory-field-label">${t("内容")}</label>
    <textarea class="memory-edit-content" rows="7">${esc(content)}</textarea>
    <div class="modal-actions">
      <button class="btn" data-cancel>${t("取消")}</button>
      <button class="btn primary" data-save>${t("保存")}</button>
    </div>
  </div>`;
  if (scopeEl) {
    scopeEl.appendChild(mask);
    const modal = mask.querySelector(".modal");
    if (modal) {
      modal.style.width = "min(560px, calc(100% - 24px))";
      enableFloatingResize(modal, `split:${side || "x"}:memoryEdit`, { boundsEl: scopeEl });
    }
  } else {
    document.body.appendChild(mask);
  }
  let closed = false;
  const close = () => { if (!closed) { closed = true; mask.remove(); } };
  mask.querySelector("[data-cancel]").onclick = close;
  mask.addEventListener("click", (e) => { if (e.target === mask) close(); });
  mask.querySelector("[data-save]").onclick = async () => {
    const newSubject = mask.querySelector(".memory-edit-subject").value.trim();
    const newContent = mask.querySelector(".memory-edit-content").value;
    if (!newSubject) { toast(t("主题不能为空"), true); return; }
    await onSave(newSubject, newContent);
    close();
  };
}


/* 记忆附着包装标记（与后端 app/runtime/prompts.py 保持一致）：流式回放的用户消息
 * 可能带这些包装，前端拆出真实原文与附着记忆，给用户消息框加「记忆附着」按钮。 */
const USER_MSG_PREFIX = "用户此次发送的信息如下：\n";
const MEMORY_ATTACH_MARKER = "\n与用户此次发送信息相关联的记忆如下：";
function splitUserMemory(raw) {
  const s = String(raw ?? "");
  if (!s.startsWith(USER_MSG_PREFIX)) return { text: s, memory: "" };
  const rest = s.slice(USER_MSG_PREFIX.length);
  const i = rest.indexOf(MEMORY_ATTACH_MARKER);
  if (i < 0) return { text: rest, memory: "" };
  return { text: rest.slice(0, i), memory: rest.slice(i + MEMORY_ATTACH_MARKER.length).trim() };
}

/* 工具调用结果显示（与后端 app/services/history_render.py 的行为保持一致）：
 * - 单行 JSON → 先结构化（tab 缩进）再展示；
 * - 按「工具调用结果显示设置」截断（full / 最多行数 / 最多字数）；
 * - 浏览器工具结果若含 content 字段，附「查看 content」按钮（base64 携带，点击弹窗）。 */
const BROWSER_TOOL_NAME_RE = /^tool_\d+_/;
function toolResultDisplayCfg(kind) {
  const s = settingsCache || {};
  if (kind === "stream") {
    return {
      full: s.tool_result_stream_full !== false,
      maxLines: (+s.tool_result_stream_max_lines) || 0,
      maxChars: (+s.tool_result_stream_max_chars) || 0,
    };
  }
  return {
    full: s.tool_result_history_full === true,
    maxLines: (+s.tool_result_history_max_lines) || 0,
    maxChars: (+s.tool_result_history_max_chars) || 0,
  };
}
function tryParseSingleLineJson(text) {
  const s = String(text ?? "").trim();
  if (!s || s.indexOf("\n") >= 0) return null;
  if (!(s.startsWith("{") || s.startsWith("["))) return null;
  try { return JSON.parse(s); } catch (e) { return null; }
}
function formatToolResultText(raw, cfg) {
  let display = String(raw ?? "");
  const obj = tryParseSingleLineJson(display);
  if (obj !== null) { try { display = JSON.stringify(obj, null, "\t"); } catch (e) {} }
  let truncated = false;
  if (!cfg.full) {
    if (cfg.maxChars > 0 && display.length > cfg.maxChars) { display = display.slice(0, cfg.maxChars); truncated = true; }
    if (cfg.maxLines > 0) {
      const lines = display.split("\n");
      if (lines.length > cfg.maxLines) { display = lines.slice(0, cfg.maxLines).join("\n"); truncated = true; }
    }
  }
  return { display, truncated, obj };
}
function buildToolResultHtml(name, raw) {
  const cfg = toolResultDisplayCfg("stream");
  const { display, truncated, obj } = formatToolResultText(raw, cfg);
  let btn = "";
  if (obj && typeof obj === "object" && BROWSER_TOOL_NAME_RE.test(String(name)) && typeof obj.content === "string") {
    const human = obj.content.replace(/\\r\\n/g, "\n").replace(/\\n/g, "\n").replace(/\\t/g, "\t");
    btn = `<button type="button" class="tool-content-btn" data-tool-content-b64="${utf8ToB64(human)}" title="${t("查看本条工具结果 content 字段的完整内容")}">📄 ${t("查看 content")}</button>`;
  }
  const body = esc(display).replace(/\r\n/g, "\n").replace(/\n/g, "<br>");
  const truncNote = truncated ? `<div class="tool-result-trunc">${t("…（已按设置截断显示）")}</div>` : "";
  const head = `✅ ${t("工具结果")} (<code>${esc(name)}</code>)`;
  return `<div class="tool-result-wrap tool-msg-block"><div class="tool-result-body">${btn}<div class="tool-result-head">${head}</div><div class="tool-result-text">${body}</div>${truncNote}</div></div>`;
}

/* token 单位换算 */
function tokToUnit(t) {
  t = +t || 0;
  if (t && t % 10000 === 0) return { v: t / 10000, u: "万" };
  if (t && t % 1000 === 0) return { v: t / 1000, u: "千" };
  return { v: t, u: "千" };
}
function unitToTok(v, u) { return Math.round((+v || 0) * (u === "万" ? 10000 : 1000)); }

/* 连接前缀 host 解析 */
function hostOfPrefix(prefix) {
  const m = String(prefix || "").match(/@([^:/\s]+)/);
  return m ? m[1] : "";
}
function isLocalPrefix(prefix) {
  const h = hostOfPrefix(prefix).replace(/^\[|\]$/g, "");
  return h === "localhost" || h === "127.0.0.1" || h === "::1";
}

/* 确认弹窗
   opts.buttons 可自定义按钮（按数组顺序从左到右渲染）：
     primary = 蓝底白字主按钮；soft = 浅蓝底蓝字按钮；danger = 红色文字危险按钮；
     都不传 = 普通按钮。
     [{ v: "no", label: t("否") }, { v: "archive", label: t("归档为快照后删除"), soft: true },
      { v: "delete", label: t("直接删除"), primary: true }]
   不传时保持原样「否 / 是」，返回值是对应按钮的 v。 */
function askConfirm(prompt, opts) {
  return new Promise(resolve => {
    const pink = opts && opts.pink;
    // 可选：把确认框限制在某一列内部（分屏时由分裂按钮栏打开的破坏性操作确认）。
    const scopeEl = (opts && opts.scopeEl) || null;
    const side = (opts && opts.side) || "";
    const buttons = (opts && opts.buttons) || [
      { v: "no", label: t("否") },
      { v: "yes", label: t("是"), primary: true },
    ];
    const btnHtml = buttons.map(b =>
      `<button class="btn${b.primary ? " primary" : ""}${b.soft ? " soft" : ""}${b.danger ? " danger" : ""}" data-v="${esc(b.v)}">${esc(b.label)}</button>`
    ).join("");
    const mask = document.createElement("div");
    mask.className = "modal-mask";
    mask.innerHTML = `
      <div class="modal${pink ? " modal-pink" : ""}" data-modal-key="confirm">
        <h3>${t("确认")}</h3>
        <div class="modal-body">${esc(prompt)}</div>
        <div class="modal-actions">
          ${btnHtml}
        </div>
      </div>`;
    mountScopedModal(mask, scopeEl, side, "confirm");
    mask.querySelectorAll("[data-v]").forEach(b => b.onclick = () => { resolve(b.dataset.v); mask.remove(); });
  });
}

/* 主动总结：百分比设置弹窗（输入框 + 滑条 + 压缩前后 token 预览）
   返回用户选定的百分比；取消返回 null。 */
function askSummaryPercent(defaultPercent, totalTokens, opts) {
  return new Promise(resolve => {
    const scopeEl = (opts && opts.scopeEl) || null;
    const side = (opts && opts.side) || "";
    const min = 1, max = 100;
    const clamp = v => Math.min(max, Math.max(min, Math.round(+v || 0)));
    let pct = clamp(defaultPercent || 20);
    const fmt = n => Number(n || 0).toLocaleString();
    const targetOf = p => Math.round((+totalTokens || 0) * p / 100);
    const mask = document.createElement("div");
    mask.className = "modal-mask";
    mask.innerHTML = `
      <div class="modal" style="width:440px;" data-modal-key="summaryPercent">
        <h3>📝 ${t("主动全量总结")}</h3>
        <div class="modal-body">${t("请设置本次总结的目标百分比（占当前历史 token 的比例）。")}</div>
        <div class="summary-percent-row">
          <input type="number" id="sumPctInput" min="${min}" max="${max}" step="1" value="${pct}"><span class="pct-suffix">%</span>
        </div>
        <input type="range" id="sumPctRange" min="${min}" max="${max}" step="1" value="${pct}" class="summary-percent-range">
        <div class="summary-token-preview" id="sumTokenPreview"></div>
        <div class="modal-actions">
          <button class="btn" id="sumPctCancel">${t("取消")}</button>
          <button class="btn primary" id="sumPctStart">${t("开始总结")}</button>
        </div>
      </div>`;
    mountScopedModal(mask, scopeEl, side, "summaryPercent");
    const input = mask.querySelector("#sumPctInput");
    const range = mask.querySelector("#sumPctRange");
    const preview = mask.querySelector("#sumTokenPreview");
    const updatePreview = () => {
      preview.textContent = t("将 {total} tokens 数量的历史消息压缩为 {target} tokens")
        .replace("{total}", fmt(+totalTokens || 0))
        .replace("{target}", fmt(targetOf(pct)));
    };
    input.oninput = () => {
      const v = +input.value;
      if (isFinite(v)) { pct = clamp(v); range.value = pct; updatePreview(); }
    };
    input.onchange = () => { pct = clamp(input.value); input.value = pct; range.value = pct; updatePreview(); };
    range.oninput = () => { pct = clamp(range.value); input.value = pct; updatePreview(); };
    mask.querySelector("#sumPctCancel").onclick = () => { mask.remove(); resolve(null); };
    mask.querySelector("#sumPctStart").onclick = () => { mask.remove(); resolve(pct); };
    updatePreview();
  });
}

/* ================= 会话导入（主界面「导入会话」） =================
   流程：后端弹资源管理器选文件 → 加密则输入密码 → 后端解析出「迁移计划」
        → 这里问「导入到本机已有配置」还是「连同原配置一并导入」→ 执行 → 报告结果。
   密码规则（少于 10 个字符自动补前缀）完全在后端，用户只需记住原始密码。 */
function askSessionPassword(promptText) {
  return new Promise(resolve => {
    const mask = document.createElement("div");
    mask.className = "modal-mask";
    mask.innerHTML = `
      <div class="modal" style="width:440px;" data-modal-key="sessionPassword">
        <h3>🔐 ${t("导入会话")}</h3>
        <div class="modal-body">${esc(promptText)}</div>
        <input type="password" id="sessionPwInput" autocomplete="off" style="width:100%;">
        <div class="modal-actions">
          <button class="btn" id="sessionPwCancel">${t("取消")}</button>
          <button class="btn primary" id="sessionPwOk">${t("确定")}</button>
        </div>
      </div>`;
    document.body.appendChild(mask);
    const input = mask.querySelector("#sessionPwInput");
    const done = (value) => { mask.remove(); resolve(value); };
    mask.querySelector("#sessionPwCancel").onclick = () => done(null);
    mask.querySelector("#sessionPwOk").onclick = () => done(input.value);
    input.onkeydown = (e) => {
      if (e.key === "Enter") { e.preventDefault(); done(input.value); }
      if (e.key === "Escape") { e.preventDefault(); done(null); }
    };
    input.focus();
  });
}

function askImportTargetChoice(plan) {
  return new Promise(resolve => {
    const locals = plan.local_configs || [];
    const usable = locals.filter(c => c.compatible);
    const same = plan.same_name_config || null;
    const subNames = (plan.exported_agent.sub_agents || []).join("、");
    const sessionLines = (plan.sessions || []).slice(0, 20).map(s =>
      `<div class="muted" style="font-size:12px;line-height:1.6;">· ${esc(s.display_name || s.name || s.thread_id)}（${s.message_count} ${t("条消息")}）</div>`
    ).join("");
    // 两种语义：
    // ① 加载到本机已有配置 —— 只会把会话并进去，永不新建配置；
    // ② 连同原配置一并导入 —— 永远新建一个配置，所以名称不能与任何本机配置重名。
    const options = locals.map(c => {
      const selected = (same && same.agent_id === c.agent_id && c.compatible) ? " selected" : "";
      // 不能迁入的配置：直接被禁选，并把人话原因写进选项文本（tooltip 在深色下拉里看不到）
      const label = c.compatible
        ? esc(c.name)
        : `${esc(c.name)} — ${t("无法迁入：{reason}").replace("{reason}", esc(c.reason || ""))}`;
      return `<option value="${esc(c.agent_id)}"${c.compatible ? "" : " disabled"}${selected} title="${esc(c.reason || "")}">${label}</option>`;
    }).join("");
    const noUsableHint = usable.length
      ? ""
      : `<div class="warn-hint" style="margin:6px 0 10px 26px;line-height:1.7;">${t("本机已有的配置都无法迁入（原因见上面的选项）；可以选择「连同原来的 multi-agent 配置一并导入」，或点「取消」。")}</div>`;
    // 选「连同原配置一并导入」时，如果有重名配置：兼容 → 提示可以改选第 1 个选项（高亮选项名）；
    // 不兼容 → 说明原因。两者都要求给新建的配置填一个不重名的名称。
    const sameHint = !same
      ? ""
      : (same.compatible
          ? `<div class="import-same-hint" style="margin:10px 0 8px 26px;">
               ${t("本机有重名的 multi-agent 卡片。若你其实想把这些会话并进那张卡片，请选择上面的")}
               <b class="opt-ref">${t("加载到本机已有的 multi-agent 配置")}</b>${t("；若要连同配置一并导入，给下面新建的配置起一个不重名的名称即可。")}
             </div>`
          : `<div class="warn-hint" style="margin:10px 0 8px 26px;line-height:1.7;">
               ${t("本机已有同名配置「{name}」，但与要导入的会话不匹配：{reason}。请给下面新建的配置起一个不重名的名称。")
                   .replace("{name}", esc(same.name)).replace("{reason}", esc(same.reason || ""))}
             </div>`);
    const mask = document.createElement("div");
    mask.className = "modal-mask";
    mask.innerHTML = `
      <div class="modal" style="width:620px;max-height:82vh;overflow:auto;" data-modal-key="importSession">
        <h3>📥 ${t("导入会话")}</h3>
        <div class="muted" style="line-height:1.8;margin-bottom:8px;">
          ${t("来自「{name}」的 {n} 个会话").replace("{name}", esc(plan.exported_agent.name || plan.exported_agent.agent_id || "?")).replace("{n}", String((plan.sessions || []).length))}<br/>
          ${t("导出文件里的子 agent：")}${subNames ? esc(subNames) : t("（无子 agent）")}
        </div>
        <div class="muted" style="max-height:110px;overflow:auto;margin-bottom:12px;">${sessionLines}</div>
        <label class="import-mode-row">
          <input type="radio" name="importMode" value="existing" id="importModeExisting" ${usable.length ? "checked" : "disabled"}>
          <span>${t("加载到本机已有的 multi-agent 配置")}</span>
        </label>
        <div class="muted" style="margin:2px 0 6px 26px;font-size:12px;line-height:1.6;">${t("只把会话并进去，不会新建配置，也不会改动那张卡片的模型 / prompt / 子 agent 设置。")}</div>
        <select id="importTargetSel" style="width:calc(100% - 26px);margin:0 0 10px 26px;${usable.length ? "" : "display:none;"}" ${usable.length ? "" : "disabled"}>
          ${options}
        </select>
        ${noUsableHint}
        <label class="import-mode-row">
          <input type="radio" name="importMode" value="with_config" id="importModeNew" ${usable.length ? "" : "checked"}>
          <span>${t("连同原来的 multi-agent 配置一并导入")}</span>
        </label>
        <div class="muted" style="margin:2px 0 0 26px;font-size:12px;line-height:1.6;">${t("总会新建一个 multi-agent 配置（名称不能与已有配置重名）。")}</div>
        <div id="importSameHint" style="display:none;">${sameHint}</div>
        <div id="importNewNameRow" style="display:none;margin:8px 0 4px 26px;">
          <div class="muted" style="margin-bottom:6px;">${t("新建 multi-agent 配置的名称（不能与本机已有配置重名）：")}</div>
          <input type="text" id="importNewName" class="export-pw-input" value="${esc(plan.suggested_name || "")}">
          <div class="err-hint" id="importNewNameHint" style="display:none;margin-top:6px;"></div>
        </div>
        <div class="modal-actions">
          <button class="btn" id="importCancel">${t("取消")}</button>
          <button class="btn primary" id="importOk">${t("确定")}</button>
        </div>
      </div>`;
    document.body.appendChild(mask);
    const existingRadio = mask.querySelector("#importModeExisting");
    const newRadio = mask.querySelector("#importModeNew");
    const sel = mask.querySelector("#importTargetSel");
    const nameRow = mask.querySelector("#importNewNameRow");
    const nameInput = mask.querySelector("#importNewName");
    const nameHint = mask.querySelector("#importNewNameHint");
    const sameHintBox = mask.querySelector("#importSameHint");
    const syncMode = () => {
      const useExisting = !!(existingRadio && existingRadio.checked);
      if (sel) sel.disabled = !useExisting;
      if (nameRow) nameRow.style.display = useExisting ? "none" : "";
      if (sameHintBox) sameHintBox.style.display = useExisting ? "none" : "";
      if (nameHint) nameHint.style.display = "none";
    };
    if (existingRadio) existingRadio.onchange = syncMode;
    if (newRadio) newRadio.onchange = syncMode;
    syncMode();
    mask.querySelector("#importCancel").onclick = () => { mask.remove(); resolve(null); };
    mask.querySelector("#importOk").onclick = () => {
      if (existingRadio && existingRadio.checked) {
        const target = (sel && sel.value) || "";
        if (!target) { toast(t("请选择要导入到哪个本机配置"), true); return; }
        mask.remove();
        resolve({ mode: "existing", target_agent_id: target });
        return;
      }
      // 「连同原配置一并导入」：必须填一个不重名的新名称
      const name = String((nameInput && nameInput.value) || "").trim();
      const fail = (msg) => {
        if (!nameHint) { toast(msg, true); return; }
        nameHint.textContent = msg;
        nameHint.style.display = "";
        if (nameInput) nameInput.focus();
      };
      if (!name) { fail(t("请填写新建的 multi-agent 配置名称")); return; }
      const nameErr = validateAgentName(name);
      if (nameErr) { fail(nameErr); return; }
      const clash = locals.find(c =>
        String(c.name || "").toLowerCase() === name.toLowerCase() ||
        String(c.agent_id || "").toLowerCase() === name.toLowerCase()
      );
      if (clash) { fail(t("本机已有同名配置，请换一个名称")); return; }
      mask.remove();
      resolve({ mode: "with_config", new_agent_name: name });
    };
  });
}

async function startImportSession() {
  let selected;
  try {
    selected = await api("/api/session-import/select", {
      method: "POST",
      body: JSON.stringify({ title: t("选择要导入的会话文件") }),
    });
  } catch (e) { toast(e.message, true); return; }
  if (!selected || selected.canceled) return;

  let password = "";
  if (selected.encrypted) {
    password = await askSessionPassword(t("请输入导出时设置的密码："));
    if (password === null) return;
  }

  let plan;
  try {
    plan = await api("/api/session-import/plan", {
      method: "POST",
      body: JSON.stringify({ path: selected.path, password }),
    });
  } catch (e) { toast(e.message, true); return; }

  const choice = await askImportTargetChoice(plan);
  if (!choice) return;

  const body = {
    path: selected.path,
    password,
    mode: choice.mode,
    target_agent_id: choice.target_agent_id || "",
    new_agent_name: choice.new_agent_name || "",
  };

  toast(t("正在导入，请稍候…"));
  let res;
  try {
    res = await api("/api/session-import/apply", { method: "POST", body: JSON.stringify(body) });
  } catch (e) { toast(e.message, true); return; }

  (res.warnings || []).forEach(w => toast(w));
  if (res.created_config) {
    toast(t("已为导入的会话新建 multi-agent 配置「{name}」").replace("{name}", res.agent_name));
  }
  if (res.imported) {
    toast(t("已导入 {n} 个会话到「{name}」").replace("{n}", String(res.imported)).replace("{name}", res.agent_name));
  }
  if (res.failed) {
    const firstError = (res.results || []).find(r => !r.ok);
    toast(
      t("有 {n} 个会话导入失败").replace("{n}", String(res.failed)) +
      (firstError && firstError.error ? `：${firstError.error}` : ""),
      true
    );
  }
  (res.results || []).filter(r => r.ok && r.renamed).forEach(r => {
    toast(t("会话「{a}」已重命名为「{b}」（本机已有同名会话）")
      .replace("{a}", r.source_thread_id).replace("{b}", r.thread_id));
  });
  // ID145：显示名（重命名映射）随会话走；冲突加后缀 / 写入失败都要让用户看到。
  (res.results || []).filter(r => r.ok && r.display_name_renamed).forEach(r => {
    toast(t("会话「{a}」的显示名因冲突已改为「{b}」")
      .replace("{a}", r.source_thread_id).replace("{b}", r.display_name));
  });
  (res.results || []).filter(r => r.ok && r.display_name_error).forEach(r => {
    toast(t("会话「{a}」已导入，但显示名没有保存成功：{err}")
      .replace("{a}", r.source_thread_id).replace("{err}", r.display_name_error), true);
  });
  if (res.ok) {
    settingsCache = null;
    renderAgents();
  }
}

/* 导出会话加密密码：单独一个浮层（设置面板里只放按钮 + 状态）。
   窄窗口下把输入框挤在主设置列表的右列会窄得没法输入，所以拆出来。 */
function openExportPasswordModal(current, onSaved) {
  const mask = document.createElement("div");
  mask.className = "modal-mask";
  mask.innerHTML = `
    <div class="modal" style="width:520px;" data-modal-key="exportSessionPassword">
      <h3>🔐 ${t("配置导出会话加密密码")}</h3>
      <div class="muted" style="line-height:1.8;margin-bottom:12px;">
        ${t("导出会话会把该 multi-agent 的完整配置一起打包，其中包含模型调用 API key。设置密码后，导出的文件会用 AES-256-GCM 加密（扩展名 .zip.enc），导入时必须输入同一个密码。")}
      </div>
      <input type="password" id="exportPwInput" class="export-pw-input" autocomplete="new-password">
      <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;margin-top:10px;">
        <label class="import-mode-row" style="margin:0;">
          <input type="checkbox" id="exportPwShow"><span>${t("显示密码")}</span>
        </label>
        <button class="btn small" id="exportPwPrefixBtn" type="button">${t("显示前缀")}</button>
      </div>
      <div id="exportPwPrefixRow" style="display:none;margin-top:10px;">
        <div class="muted" style="margin-bottom:4px;">${t("固定前缀（密码少于 10 个字符时会自动拼在密码前面，可选中复制）：")}</div>
        <div class="export-pw-prefix" id="exportPwPrefix">${esc(SESSION_PASSWORD_PREFIX)}</div>
      </div>
      <div class="muted" style="line-height:1.7;margin-top:10px;">
        ${t("密码少于 10 个字符时，程序会自动在密码前面补上固定的长前缀再用于加密；导入时输入同样的原始密码即可，不需要自己加前缀。")}
      </div>
      <div class="modal-actions">
        <button class="btn" id="exportPwCancel">${t("取消")}</button>
        <button class="btn primary" id="exportPwSave">${t("保存")}</button>
      </div>
    </div>`;
  document.body.appendChild(mask);
  const input = mask.querySelector("#exportPwInput");
  input.value = current || "";
  const save = () => {
    const value = input.value;
    mask.remove();
    onSaved(value);
  };
  mask.querySelector("#exportPwShow").onchange = (e) => {
    input.type = e.target.checked ? "text" : "password";
  };
  // 「显示前缀」：把后端会拼上去的固定前缀灰字显示出来（只读，但可以选中复制）
  const prefixRow = mask.querySelector("#exportPwPrefixRow");
  const prefixBtn = mask.querySelector("#exportPwPrefixBtn");
  prefixBtn.onclick = () => {
    const open = prefixRow.style.display === "none";
    prefixRow.style.display = open ? "" : "none";
    prefixBtn.textContent = open ? t("隐藏前缀") : t("显示前缀");
  };
  mask.querySelector("#exportPwCancel").onclick = () => mask.remove();
  mask.querySelector("#exportPwSave").onclick = save;
  input.onkeydown = (e) => {
    if (e.key === "Enter") { e.preventDefault(); save(); }
    if (e.key === "Escape") { e.preventDefault(); mask.remove(); }
  };
  input.focus();
  input.select();
}

function parseHeaders(str) {
  const out = {};
  (str || "").split(/[;\n]/).forEach(part => {
    const i = part.indexOf(":");
    if (i <= 0) return;
    const k = part.slice(0, i).trim();
    const v = part.slice(i + 1).trim();
    if (k) out[k] = v;
  });
  return out;
}

function headersToStr(h) {
  return Object.entries(h || {}).map(([k, v]) => `${k}: ${v}`).join("; ");
}

async function checkMcp(transport, url, command, headers) {
  try {
    return await api("/api/mcp-check", { method: "POST", body: JSON.stringify({ transport, url: url || null, headers: headers || {}, command: command || null }) });
  } catch (e) { return { ok: false, error: String((e && e.message) || e) }; }
}

/* 展示某个 MCP 表项保存到配置文件后的 JSON 形态 */
function showMcpJsonExample(obj) {
  const mask = document.createElement("div");
  mask.className = "modal-mask";
  mask.innerHTML = `
    <div class="modal" style="width:560px;max-height:82vh;overflow:auto;" data-modal-key="mcpJsonExample">
      <h3>${t("JSON 格式示例")}</h3>
      <div class="muted" style="margin-bottom:8px;">${t("该 MCP 表项在配置文件（configs/*.json）中的存储形态：")}</div>
      <pre class="json-preview">${esc(JSON.stringify(obj, null, 2))}</pre>
      <div class="modal-actions">
        <button class="btn primary" id="mcpJsonClose">${t("关闭")}</button>
      </div>
    </div>`;
  document.body.appendChild(mask);
  mask.querySelector("#mcpJsonClose").onclick = () => mask.remove();
  mask.onclick = e => { if (e.target === mask) mask.remove(); };
}

/* 系统设置 */
/* 「退出编辑模式」按钮颜色：只改边框与文字，底色固定白色。
   颜色存在后端设置里（各式颜色设置 → 退出编辑模式按钮颜色），这里把颜色写进 CSS 变量。 */
const EXIT_EDIT_DEFAULT_COLOR = "#16a34a";
function normalizeHexColor(v) {
  const s = String(v || "").trim();
  return /^#[0-9a-fA-F]{6}$/.test(s) ? s.toLowerCase() : EXIT_EDIT_DEFAULT_COLOR;
}
function applyExitEditColor(color) {
  document.documentElement.style.setProperty("--exit-edit-color", normalizeHexColor(color));
}
/* 会话列表「重命名」按钮的颜色（默认黑框黑字，白底固定）。
   与上面的「退出编辑模式按钮颜色」同构：颜色存后端设置（各式颜色设置 → 重命名按钮颜色），
   这里写进 CSS 变量。 */
const THREAD_RENAME_DEFAULT_COLOR = "#111111";
function normalizeThreadRenameColor(v) {
  const s = String(v || "").trim();
  return /^#[0-9a-fA-F]{6}$/.test(s) ? s.toLowerCase() : THREAD_RENAME_DEFAULT_COLOR;
}
function applyThreadRenameColor(color) {
  document.documentElement.style.setProperty(
    "--thread-rename-color",
    normalizeThreadRenameColor(color),
  );
}
async function getSettings() {
  if (!settingsCache) {
    settingsCache = await api("/api/settings");
    applyExitEditColor(settingsCache.exit_edit_color);
    applyThreadRenameColor(settingsCache.thread_rename_button_color);
  }
  return settingsCache;
}
async function saveSettings(s) {
  settingsCache = await api("/api/settings", { method: "PUT", body: JSON.stringify(s) });
  applyExitEditColor(settingsCache.exit_edit_color);
  applyThreadRenameColor(settingsCache.thread_rename_button_color);
  return settingsCache;
}

/* 提示音：Web Audio 合成，无需音频文件 */
function playSound(type) {
  if (!type || type === "none") return;
  try {
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    const t = ctx.currentTime;
    const tone = (freq, start, dur, vol, endFreq) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "sine";
      osc.frequency.setValueAtTime(freq, t + start);
      if (endFreq) osc.frequency.exponentialRampToValueAtTime(endFreq, t + start + dur);
      gain.gain.setValueAtTime(vol, t + start);
      gain.gain.exponentialRampToValueAtTime(0.001, t + start + dur);
      osc.connect(gain).connect(ctx.destination);
      osc.start(t + start);
      osc.stop(t + start + dur + 0.02);
    };
    if (type === "ber") tone(1200, 0, 0.28, 0.25, 520);
    else if (type === "ding") tone(880, 0, 0.25, 0.25);
    else if (type === "chime") { tone(660, 0, 0.2, 0.2); tone(880, 0.12, 0.25, 0.2); }
  } catch (e) {}
}

/* 缩放 */
let zoomPct = parseInt(localStorage.getItem("md-zoom") || "100", 10);
function applyZoom() {
  document.documentElement.style.setProperty("--md-font-size", (15 * zoomPct / 100).toFixed(1) + "px");
}

/* 缩放锚点：记录缩放前视口顶端的文本/元素位置，缩放后回滚使其仍停留在视口顶部，避免长内容乱跳 */
function captureZoomAnchor(offsetX, offsetY) {
  const pane = $("#historyPane");
  if (!pane) return null;
  const rect = pane.getBoundingClientRect();
  if (rect.height < 8) return null;
  // 命中点默认取面板左上角内侧 1px；会话宽度调整模式下左缘被拖动细线覆盖，
  // 调用方可以传更大的偏移把命中点挪进内容区（ID140）。
  const x = rect.left + (offsetX || 1);
  const y = rect.top + (offsetY || 1);
  let range = null;
  if (document.caretRangeFromPoint) range = document.caretRangeFromPoint(x, y);
  else if (document.caretPositionFromPoint) {
    const pos = document.caretPositionFromPoint(x, y);
    if (pos) { range = document.createRange(); range.setStart(pos.offsetNode, pos.offset); range.collapse(true); }
  }
  if (range && range.startContainer && pane.contains(range.startContainer)) {
    return { range: range, beforeTop: range.getBoundingClientRect().top };
  }
  let el = document.elementFromPoint(x, y);
  if (!el || !pane.contains(el)) el = pane;
  return { el: el, beforeTop: el.getBoundingClientRect().top };
}
function restoreZoomAnchor(anchor) {
  if (!anchor) return;
  const pane = $("#historyPane");
  if (!pane) return;
  const afterTop = anchor.range ? anchor.range.getBoundingClientRect().top : anchor.el.getBoundingClientRect().top;
  pane.scrollTop += (afterTop - anchor.beforeTop);
}

function changeZoom(delta) {
  const anchor = captureZoomAnchor();
  zoomPct = Math.min(200, Math.max(60, zoomPct + delta));
  localStorage.setItem("md-zoom", String(zoomPct));
  applyZoom();
  restoreZoomAnchor(anchor);
}

/* 思考字号（相对正文的百分比） */
let reasoningZoomPct = parseInt(localStorage.getItem("reasoning-zoom") || "100", 10);
function applyReasoningZoom() {
  document.documentElement.style.setProperty("--reasoning-font-scale", (reasoningZoomPct / 100).toFixed(2));
}
function changeReasoningZoom(delta) {
  const anchor = captureZoomAnchor();
  reasoningZoomPct = Math.min(200, Math.max(50, reasoningZoomPct + delta));
  localStorage.setItem("reasoning-zoom", String(reasoningZoomPct));
  applyReasoningZoom();
  restoreZoomAnchor(anchor);
}

/* 板块字体颜色 */
const COLOR_FIELDS = [
  { key: "color-reasoning", css: "--reasoning-color", def: "#6b7280" },
  { key: "color-content", css: "--content-color", def: "#1f2328" },
  { key: "color-tool-result", css: "--tool-result-color", def: "#475569" },
];
function getColor(key, def) { return localStorage.getItem(key) || def; }
function applyColors() {
  const root = document.documentElement;
  for (const f of COLOR_FIELDS) {
    const v = localStorage.getItem(f.key);
    if (v) root.style.setProperty(f.css, v);
    else root.style.removeProperty(f.css);
  }
}

/* 消息侧边线条（纯前端显示偏好，localStorage）：
   - 总开关默认关闭（不显示任何侧边线条）；
   - 子开关默认开启（打开总开关后三类消息各自显示）；
   - 颜色默认：用户灰、助手绿（沿用现有），工具原先没有线条，取与工具文字相近的低调灰蓝；
   - 关闭时把颜色变量设为 transparent，但 CSS 仍保留 3px 边框占位，消息文字位置不会跳。 */
const MSG_SIDE_KEYS = {
  on: "msg-side-line-on",
  user: "msg-side-line-user",
  tool: "msg-side-line-tool",
  assistant: "msg-side-line-assistant",
  userColor: "msg-side-line-user-color",
  toolColor: "msg-side-line-tool-color",
  assistantColor: "msg-side-line-assistant-color",
};
const MSG_SIDE_DEFAULTS = {
  userColor: "#9ca3af",
  toolColor: "#94a3b8",
  assistantColor: "#4CAF50",
};
function msgSideLineGet(key, def) {
  const v = localStorage.getItem(key);
  return v == null ? def : v;
}
function msgSideLineColor(v, def) {
  return /^#[0-9a-f]{6}$/i.test(String(v || "")) ? String(v) : def;
}
function applyMsgSideLine() {
  const root = document.documentElement;
  const on = msgSideLineGet(MSG_SIDE_KEYS.on, "0") === "1";
  const pick = (key, colorKey, defColor) =>
    (on && msgSideLineGet(key, "1") === "1")
      ? msgSideLineColor(msgSideLineGet(colorKey, defColor), defColor)
      : "transparent";
  root.style.setProperty("--user-msg-line-color", pick(MSG_SIDE_KEYS.user, MSG_SIDE_KEYS.userColor, MSG_SIDE_DEFAULTS.userColor));
  root.style.setProperty("--tool-msg-line-color", pick(MSG_SIDE_KEYS.tool, MSG_SIDE_KEYS.toolColor, MSG_SIDE_DEFAULTS.toolColor));
  root.style.setProperty("--assistant-msg-line-color", pick(MSG_SIDE_KEYS.assistant, MSG_SIDE_KEYS.assistantColor, MSG_SIDE_DEFAULTS.assistantColor));
}

/* Multi-Agent 配置卡片外观（纯 localStorage，仅本机生效） */
const CARD_THEME_BLUE = "#4f46e5";
const CARD_BG_DEF = "#ffffff";
const CARD_BTN_COLORS = [
  { key: "card-btn-edit-color", label: "编辑", def: CARD_THEME_BLUE },
  { key: "card-btn-default-color", label: "设为默认", def: CARD_THEME_BLUE },
  { key: "card-btn-hide-color", label: "隐藏", def: CARD_THEME_BLUE },
  { key: "card-btn-danger-color", label: "删除", def: "#dc2626" },
];
const CARD_BTN_STYLES = [
  { key: "card-btn-edit-style", label: "编辑", def: "solid" },
  { key: "card-btn-default-style", label: "设为默认", def: "outline" },
  { key: "card-btn-hide-style", label: "隐藏", def: "outline" },
  { key: "card-btn-danger-style", label: "删除", def: "outline" },
];
function cardGet(key, def) { const v = localStorage.getItem(key); return v == null ? def : v; }
function cardSetOrClear(key, val, def) {
  if (String(val).toLowerCase() === String(def).toLowerCase()) localStorage.removeItem(key);
  else localStorage.setItem(key, val);
}
function cardRibbonCount() {
  const n = parseInt(cardGet("card-ribbon-count", "2"), 10);
  return Math.min(5, Math.max(1, isNaN(n) ? 2 : n));
}
function ribbonWidth(n) { return Math.round((18 + 9 * (n - 1)) * 2.828) + 12; }
function agentRibbonsHTML() {
  const n = cardRibbonCount();
  let inner = "";
  for (let i = 0; i < n; i++) inner += `<i style="--i:${i}"></i>`;
  return `<div class="agent-ribbons" data-n="${n}" style="--card-ribbon-w:${ribbonWidth(n)}px;">${inner}</div>`;
}
function isDarkColor(hex) {
  const m = /^#?([0-9a-f]{6})$/i.exec(String(hex || "").trim());
  if (!m) return false;
  const v = parseInt(m[1], 16);
  const r = (v >> 16) & 255, g = (v >> 8) & 255, b = v & 255;
  return (0.299 * r + 0.587 * g + 0.114 * b) < 140;
}
function applyCardSettings() {
  const root = document.documentElement;
  const setVar = (name, val) => root.style.setProperty(name, val);
  setVar("--card-btn-edit", cardGet("card-btn-edit-color", CARD_THEME_BLUE));
  setVar("--card-btn-default", cardGet("card-btn-default-color", CARD_THEME_BLUE));
  setVar("--card-btn-hide", cardGet("card-btn-hide-color", CARD_THEME_BLUE));
  setVar("--card-btn-danger", cardGet("card-btn-danger-color", "#dc2626"));
  root.dataset.styleEdit = cardGet("card-btn-edit-style", "solid");
  root.dataset.styleDefault = cardGet("card-btn-default-style", "outline");
  root.dataset.styleHide = cardGet("card-btn-hide-style", "outline");
  root.dataset.styleDanger = cardGet("card-btn-danger-style", "outline");
  setVar("--card-ribbon-color", cardGet("card-ribbon-color", CARD_THEME_BLUE));
  root.dataset.cardRibbon = cardGet("card-ribbon-show", "1") === "0" ? "0" : "1";
  const bg = cardGet("card-bg", "");
  if (bg) {
    setVar("--card-bg", bg);
    const dark = isDarkColor(bg);
    setVar("--card-fg", dark ? "#ffffff" : "#1f2328");
    setVar("--card-meta", dark ? "rgba(255,255,255,.78)" : "#6b7280");
    setVar("--card-code-bg", dark ? "rgba(255,255,255,.16)" : "#f1f5f9");
  } else {
    root.style.removeProperty("--card-bg");
    root.style.removeProperty("--card-fg");
    root.style.removeProperty("--card-meta");
    root.style.removeProperty("--card-code-bg");
  }
  const n = cardRibbonCount();
  const w = ribbonWidth(n) + "px";
  $$(".agent-ribbons").forEach(el => {
    el.style.setProperty("--card-ribbon-w", w);
    if (+el.dataset.n !== n) {
      el.dataset.n = n;
      el.innerHTML = Array.from({ length: n }, (_, i) => `<i style="--i:${i}"></i>`).join("");
    }
  });
}

/* HTML 导出（md2print） */
const HTML_CFG_SCHEMA = [
  { section: "纸张", items: [
    { p: ["page", "size"], label: "纸张尺寸", type: "text" },
    { p: ["page", "margin", "top"], label: "上边距", type: "text" },
    { p: ["page", "margin", "right"], label: "右边距", type: "text" },
    { p: ["page", "margin", "bottom"], label: "下边距", type: "text" },
    { p: ["page", "margin", "left"], label: "左边距", type: "text" },
  ]},
  { section: "预览", items: [
    { p: ["preview", "max_width"], label: "最大宽度", type: "text" },
    { p: ["preview", "canvas"], label: "画布背景色", type: "color" },
    { p: ["preview", "page_padding"], label: "内边距", type: "text" },
  ]},
  { section: "配色", items: [
    { p: ["colors", "text"], label: "正文", type: "color" },
    { p: ["colors", "background"], label: "页面背景", type: "color" },
    { p: ["colors", "link"], label: "链接", type: "color" },
    { p: ["colors", "h1"], label: "标题 1", type: "color" },
    { p: ["colors", "h2"], label: "标题 2", type: "color" },
    { p: ["colors", "h3"], label: "标题 3", type: "color" },
    { p: ["colors", "h4"], label: "标题 4", type: "color" },
    { p: ["colors", "h5"], label: "标题 5", type: "color" },
    { p: ["colors", "h6"], label: "标题 6", type: "color" },
    { p: ["colors", "strong"], label: "加粗", type: "color" },
    { p: ["colors", "em"], label: "斜体", type: "color" },
    { p: ["colors", "blockquote_text"], label: "引用文字", type: "color" },
    { p: ["colors", "blockquote_border"], label: "引用边框", type: "color" },
    { p: ["colors", "hr"], label: "水平线", type: "color" },
    { p: ["colors", "list_marker"], label: "列表标记", type: "color" },
    { p: ["colors", "inline_code_bg"], label: "行内代码背景", type: "color" },
    { p: ["colors", "code_bg"], label: "代码块背景", type: "color" },
    { p: ["colors", "code_border"], label: "代码块边框", type: "color" },
    { p: ["colors", "table_border"], label: "表格边框", type: "color" },
    { p: ["colors", "table_header_bg"], label: "表头背景", type: "color" },
    { p: ["colors", "code_keyword"], label: "代码·关键字", type: "color" },
    { p: ["colors", "code_string"], label: "代码·字符串", type: "color" },
    { p: ["colors", "code_comment"], label: "代码·注释", type: "color" },
    { p: ["colors", "code_number"], label: "代码·数字", type: "color" },
    { p: ["colors", "code_builtin"], label: "代码·内建", type: "color" },
    { p: ["colors", "code_function"], label: "代码·函数", type: "color" },
    { p: ["colors", "code_constant"], label: "代码·常量", type: "color" },
    { p: ["colors", "code_variable"], label: "代码·变量", type: "color" },
  ]},
];

/* 浏览器交互延迟设置（browser_agent/timing.py） */
const BROWSER_DELAY_SCHEMA = [
  { section: "导航与稳定化（对延迟影响最大）", items: [
    { p: ["nav", "grace_seconds"], label: "导航宽限窗口", def: 4.0, step: 0.1,
      desc: "仅对『可能触发跳转』的元素（a[href] / 表单提交 / role=link 等）生效：点击后先等导航「开始」的最长时间。此类元素通常立刻开始跳转并提前结束等待，只有迟迟不跳转时才等满。默认 4.0 秒。" },
    { p: ["nav", "short_grace_seconds"], label: "非导航点击宽限", def: 0.6, step: 0.1,
      desc: "对『不会触发跳转』的元素（普通按钮 / 图标 / 光标手势等）点击后，等待导航「开始」的短宽限。这类元素几乎不会导航，短等待 + 判稳即可，避免每次点击都空等数秒。默认 0.6 秒。" },
    { p: ["nav", "commit_timeout"], label: "导航提交等待超时", def: 2.0, step: 0.5,
      desc: "确认导航「已开始」后，等待新文档提交（Page.frameNavigated）的最长时间。正常情况下提交是瞬时的，此值只在导航中途失败 / 取消时兜底。默认 2.0 秒。" },
    { p: ["nav", "load_grace_seconds"], label: "导航提交后内容等待", def: 1.5, step: 0.5,
      desc: "新文档提交后，额外等待 load 事件的上限（若 load 已触发则立即结束）。用于给异步内容一点时间，但不再为『load 迟迟不来』死等。默认 1.5 秒。" },
    { p: ["nav", "load_timeout"], label: "新标签页/空壳加载超时", def: 15.0, step: 0.5,
      desc: "新标签页首次就绪（tool_8）以及页面为空壳时等待正文出现的最长时间。不再用于普通点击后的导航等待。默认 15.0 秒。" },
    { p: ["nav", "quiet_seconds"], label: "DOM 判稳静默窗", def: 0.7, step: 0.1,
      desc: "页面的 DOM 指纹（readyState + outerHTML 长度）连续保持不变达到这个时长，才认为页面渲染完成。异步渲染（SPA）常需要它兜底；太小会抓到中间态。默认 0.7 秒。" },
    { p: ["nav", "quiet_timeout"], label: "判稳总超时", def: 2.0, step: 0.5,
      desc: "等待 DOM 判稳的总上限；超过则不再等待，直接返回当前页面。默认 2.0 秒。" },
    { p: ["nav", "probe_interval"], label: "判稳探测间隔", def: 0.15, step: 0.01,
      desc: "判稳过程中每隔多久探测一次 DOM 指纹。越小判定越及时，但探测命令更频繁。默认 0.15 秒。" },
    { p: ["nav", "settle_poll_interval"], label: "导航宽限轮询间隔", def: 0.05, step: 0.01,
      desc: "在「导航宽限窗口」内，每隔多久检查一次导航是否已经开始。默认 0.05 秒。" },
  ]},
  { section: "页面就绪与标签页", items: [
    { p: ["ready", "timeout"], label: "标签页就绪等待超时", def: 15.0, step: 0.5,
      desc: "切换标签页（tool_4）时，等待该页 readyState 变为 complete 的最长时间。默认 15.0 秒。" },
    { p: ["ready", "poll_interval"], label: "标签页就绪轮询间隔", def: 0.15, step: 0.01,
      desc: "切换标签页时轮询 readyState 的间隔。默认 0.15 秒。" },
    { p: ["ready", "new_tab_poll_interval"], label: "新标签页轮询间隔", def: 0.1, step: 0.01,
      desc: "打开新标签页（tool_8）时，轮询 readyState 与 location.href 的间隔。默认 0.1 秒。" },
    { p: ["ready", "close_timeout"], label: "关闭标签页等待超时", def: 3.0, step: 0.5,
      desc: "关闭标签页后，等待该标签页真正从目标列表消失的最长时间。默认 3.0 秒。" },
    { p: ["ready", "close_poll_interval"], label: "关闭标签页轮询间隔", def: 0.1, step: 0.01,
      desc: "关闭标签页时的轮询间隔。默认 0.1 秒。" },
  ]},
  { section: "CDP 命令与探测超时", items: [
    { p: ["cdp", "command_timeout"], label: "CDP 命令超时", def: 30.0, step: 1,
      desc: "单条 Chrome DevTools Protocol 命令的默认超时。抓取 DOM、注入点击等绝大多数命令都使用它；过小会在慢页面上误报超时。默认 30.0 秒。" },
    { p: ["cdp", "probe_timeout"], label: "短探测超时", def: 3.0, step: 0.5,
      desc: "轻量探测命令（读取 readyState、hasFocus、主帧树等）的超时，比默认命令超时短。默认 3.0 秒。" },
    { p: ["cdp", "input_timeout"], label: "输入事件等待超时", def: 2.0, step: 0.5,
      desc: "鼠标 / 键盘输入事件的单次等待上限。输入是『发了就算数』的最佳努力操作；某台机器上个别事件确认很慢时，超时即继续，避免一次点击被拖成几十秒。默认 2.0 秒。" },
    { p: ["cdp", "outer_html_timeout"], label: "原始 HTML 读取超时", def: 20.0, step: 1,
      desc: "debug 模式下读取整页原始 HTML 的超时，仅影响调试日志。默认 20.0 秒。" },
  ]},
  { section: "浏览器启动", items: [
    { p: ["launch", "ready_timeout"], label: "启动就绪总超时", def: 25.0, step: 1,
      desc: "启动浏览器后，等待 DevToolsActivePort 端口文件与 CDP 服务就绪的总超时。机器慢或安全软件拦截时可调大。默认 25.0 秒。" },
    { p: ["launch", "devtools_poll_interval"], label: "端口文件轮询间隔", def: 0.1, step: 0.01,
      desc: "启动时轮询 DevToolsActivePort 文件的间隔。默认 0.1 秒。" },
    { p: ["launch", "cdp_poll_interval"], label: "CDP 服务轮询间隔", def: 0.2, step: 0.01,
      desc: "启动时轮询 /json/version 等待 CDP 服务就绪的间隔。默认 0.2 秒。" },
    { p: ["launch", "reuse_timeout"], label: "复用浏览器就绪超时", def: 2.0, step: 0.5,
      desc: "复用上一次已启动的浏览器时，等待其 CDP 就绪的超时；超时则改为重新启动。默认 2.0 秒。" },
    { p: ["launch", "port_probe_timeout"], label: "端口探测超时", def: 1.0, step: 0.1,
      desc: "检测浏览器端口是否存活（GET /json/version）的单次超时，也用于浮动按钮的连接状态轮询。默认 1.0 秒。" },
  ]},
  { section: "拟人交互微延迟（每项为 [最小, 最大] 随机秒数）", items: [
    { p: ["actions", "move_step"], label: "鼠标移动每步间隔", def: [0.008, 0.025], pair: true, step: 0.005,
      desc: "拟人移动鼠标时，每个中间点的间隔范围（随机取值）。减小可加快点击，但过小可能被反爬识别。默认 0.008 ~ 0.025 秒。" },
    { p: ["actions", "node_box"], label: "元素定位后停顿", def: [0.05, 0.12], pair: true, step: 0.01,
      desc: "把元素滚动进视口后、获取其几何信息前的停顿。默认 0.05 ~ 0.12 秒。" },
    { p: ["actions", "click_hover"], label: "点击悬停停顿", def: [0.04, 0.12], pair: true, step: 0.01,
      desc: "鼠标移到目标上后、按下鼠标之前的停顿。默认 0.04 ~ 0.12 秒。" },
    { p: ["actions", "click_press"], label: "按下到松开停顿", def: [0.05, 0.12], pair: true, step: 0.01,
      desc: "鼠标按下与松开之间的停顿。默认 0.05 ~ 0.12 秒。" },
    { p: ["actions", "input_focus"], label: "输入聚焦停顿", def: [0.08, 0.18], pair: true, step: 0.01,
      desc: "点击输入框聚焦后、开始输入前的停顿。默认 0.08 ~ 0.18 秒。" },
    { p: ["actions", "input_clear"], label: "清空输入框停顿", def: [0.05, 0.10], pair: true, step: 0.01,
      desc: "清空输入框原有内容后的停顿。默认 0.05 ~ 0.10 秒。" },
    { p: ["actions", "type_char"], label: "逐字符输入间隔", def: [0.03, 0.12], pair: true, step: 0.01,
      desc: "逐字符输入时，每个字符之间的间隔。长文本会明显累加耗时，是输入类操作最主要的延迟来源。默认 0.03 ~ 0.12 秒。" },
    { p: ["actions", "drag_press"], label: "拖动按下停顿", def: [0.05, 0.12], pair: true, step: 0.01,
      desc: "拖动时在起点按下鼠标前后的停顿。默认 0.05 ~ 0.12 秒。" },
    { p: ["actions", "drag_move"], label: "拖动移动每步间隔", def: [0.01, 0.03], pair: true, step: 0.005,
      desc: "拖动过程中鼠标移动每个中间点的间隔。默认 0.01 ~ 0.03 秒。" },
    { p: ["actions", "scroll_settle"], label: "滚动步间停顿", def: [0.15, 0.35], pair: true, step: 0.01,
      desc: "每次滚动（滚轮 / 整页）后等待页面响应的停顿；滚动类操作可能连续多步，累加后较可观。默认 0.15 ~ 0.35 秒。" },
  ]},
];

function cfgGet(obj, path) {
  let c = obj;
  for (const k of path) { if (c == null) return ""; c = c[k]; }
  return c == null ? "" : c;
}
function cfgSet(obj, path, val) {
  let c = obj;
  for (let i = 0; i < path.length - 1; i++) {
    if (c[path[i]] == null) c[path[i]] = {};
    c = c[path[i]];
  }
  c[path[path.length - 1]] = val;
}

function b64ToUtf8(b64) {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new TextDecoder("utf-8").decode(bytes);
}
function utf8ToB64(s) {
  const bytes = new TextEncoder().encode(String(s));
  let bin = "";
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin);
}

async function exportHtml(markdown) {
  try {
    const r = await api(`/api/agents/${encodeURIComponent(S.agentId)}/threads/${encodeURIComponent(S.threadId)}/export-html`, {
      method: "POST", body: JSON.stringify({ markdown }),
    });
    toast(`${t("已生成 HTML")}：${r.path}`);
  } catch (e) { toast(e.message, true); }
}

async function exportMd(markdown) {
  try {
    const r = await api(`/api/agents/${encodeURIComponent(S.agentId)}/threads/${encodeURIComponent(S.threadId)}/export-md`, {
      method: "POST", body: JSON.stringify({ markdown }),
    });
    toast(`${t("已生成 md 文件")}：${r.path}`);
  } catch (e) { toast(e.message, true); }
}

// 「将本地md转换为HTML」：后端弹 Windows 文件选择窗口，选中后把该 md 转成可打印 HTML，
// 写在其同目录下（同名 .html；已存在时另存为带时间戳的文件，不覆盖）。配置复用
// 系统设置里的「HTML 转换配置表」。对话框是阻塞的，等待期间按钮置灰并给出提示。
async function convertLocalMd(btn) {
  const original = btn ? btn.textContent : "";
  if (btn) { btn.disabled = true; btn.textContent = `⏳ ${t("请选择 Markdown 文件…")}`; }
  try {
    const r = await api("/api/convert-local-md", {
      method: "POST",
      body: JSON.stringify({ title: t("选择要转换为 HTML 的 Markdown 文件") }),
    });
    if (r && r.canceled) { toast(t("已取消")); return; }
    toast(`${t("已生成 HTML")}：${r.path}`);
  } catch (e) {
    toast(e.message, true);
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = original; }
  }
}

// 「将本地PDF转换为md」：后端弹 Windows 文件选择窗口，选中后用文件工具的 PDF → Markdown
// 转换（是否提取表格由「进阶设置 → 📄 PDF 表格提取」决定）把该 PDF 转成 Markdown，写在
// 其同目录下（同名 .md；已存在时另存为带时间戳的文件，不覆盖）。对话框是阻塞的，等待期间
// 按钮置灰并给出提示。
async function convertLocalPdf(btn) {
  const original = btn ? btn.textContent : "";
  if (btn) { btn.disabled = true; btn.textContent = `⏳ ${t("请选择 PDF 文件…")}`; }
  try {
    const r = await api("/api/convert-local-pdf", {
      method: "POST",
      body: JSON.stringify({ title: t("选择要转换为 Markdown 的 PDF 文件") }),
    });
    if (r && r.canceled) { toast(t("已取消")); return; }
    toast(`${t("已生成 md 文件")}：${r.path}`);
  } catch (e) {
    toast(e.message, true);
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = original; }
  }
}

function injectExportButtons(rootEl) {
  // 先清掉从 innerHTML 快照（SessionStream 的 baseHtml、快照/编辑态恢复）带过来的
  // 旧按钮行：快照不保留 onclick，留着就是点不动的死按钮。每次重建才能保证可点。
  $$(".ai-msg-block .export-html-row", rootEl).forEach(el => el.remove());
  if (!settingsCache) return;
  const showHtml = settingsCache.export_html;
  const showMd = settingsCache.export_md;
  if (!showHtml && !showMd) return;
  $$(".ai-msg-block[data-md-b64]", rootEl).forEach(block => {
    const wrap = document.createElement("div");
    wrap.className = "export-html-row";
    if (showHtml) {
      const btn = document.createElement("button");
      btn.className = "btn small export-html-btn";
      btn.type = "button";
      btn.textContent = `🖨 ${t("转换 HTML")}`;
      btn.onclick = () => exportHtml(b64ToUtf8(block.dataset.mdB64));
      wrap.appendChild(btn);
    }
    if (showMd) {
      const btn = document.createElement("button");
      btn.className = "btn small export-md-btn";
      btn.type = "button";
      btn.textContent = `📄 ${t("导出 md 文件")}`;
      btn.onclick = () => exportMd(b64ToUtf8(block.dataset.mdB64));
      wrap.appendChild(btn);
    }
    block.appendChild(wrap);
  });
}

/* ================= 消息链导出为连续 HTML（选块浮层） =================
   需求：会话页顶部「将消息链导出为连续HTML文件」按钮 → 浮层展示整个消息链，
   一条用户消息 + 其后的 AI 正文为一个「消息块」；勾选后交给后端用「HTML 输出路径」
   与「HTML 转换配置表」生成一份连续排版、适合打印学习的 HTML。
   消息数据来自 /message-chain（后端按 checkpoint 整理），不依赖历史 DOM 里的
   data-md-b64（后者只在「转换 HTML / 导出 md」开启时才存在）。 */
function chainExportClampLines(v, def) {
  const n = parseInt(v, 10);
  return Number.isFinite(n) ? Math.min(50, Math.max(1, n)) : def;
}

function chainExportCheckHTML() {
  return `<span class="chain-check" aria-hidden="true"></span>`;
}

/* 浮层预览只显示 N 行：先压掉空行（与「消息目录单条多行显示」同一口径），
   否则原文里的段落空行也会被 -webkit-line-clamp 算进行数，看起来就像
   「设置 5 行却只显示 3 行」。导出时仍使用未压缩的原文。 */
function chainPreviewText(raw) {
  return compactMsgDirectoryLines(String(raw == null ? "" : raw)).trim();
}

/* 旧版（v1）快照没有保存原始消息，只有当时渲染好的 Markdown：从当前通道的
   历史 DOM 里按「用户消息块 + 其后的 AI 正文」提取。AI 原文取自
   `.ai-msg-block[data-md-b64]`（与「导出 md 文件」按钮完全同一个数据源），
   因此 v1 快照能导出 md 时，就同样能导出消息链。 */
function chainBlocksFromSnapshotDom(rootEl) {
  const blocks = [];
  let current = null;
  $$(".user-msg-block, .ai-msg-block", rootEl).forEach((node) => {
    if (node.classList.contains("user-msg-block")) {
      const quote = node.querySelector(".user-msg-quote");
      const raw = (quote && quote.dataset.userText)
        || node.dataset.userText
        || node.dataset.summary
        || (quote ? quote.textContent : "")
        || "";
      current = { human: { text: raw }, ais: [] };
      blocks.push(current);
      return;
    }
    if (!current || !node.classList.contains("ai-msg-block")) return;
    const b64 = node.dataset.mdB64;
    if (!b64) return;
    const text = b64ToUtf8(b64);
    if (text && text.trim()) current.ais.push({ text });
  });
  return blocks.filter((b) => b.ais.length);
}

/* 生成一个消息块的 HTML。single = 块内只有一条 AI 正文（整块点击）；
   multi = 有多条 AI 正文（HumanMessage 区域/外框选整块，内部各条可单独勾选）。 */
function chainExportBlockHTML(block, bi, humanLines, aiLines, labels) {
  const ais = (block && block.ais) || [];
  const multi = ais.length > 1;
  const humanText = (block && block.human && block.human.text) || "";
  const humanBody = humanText
    ? `<div class="chain-text" style="-webkit-line-clamp:${humanLines}">${renderUserMsgText(chainPreviewText(humanText), true)}</div>`
    : `<div class="chain-text muted">${t("（空消息）")}</div>`;
  const aiHTML = ais.map((ai, k) => `
      <div class="chain-ai-item on" data-ai="${k}">
        ${multi ? chainExportCheckHTML() : ""}
        <div class="chain-ai-body">
          <div class="chain-ai-label">${esc(labels.assistantIcon)} ${esc(labels.assistantName)}</div>
          <div class="chain-text" style="-webkit-line-clamp:${aiLines}">${renderUserMsgText(chainPreviewText(ai && ai.text), true)}</div>
        </div>
      </div>`).join("");
  if (!multi) {
    return `<div class="chain-block single on" data-block="${bi}">
      <div class="chain-block-head">
        ${chainExportCheckHTML()}
        <div class="chain-human-body">
          <div class="chain-human-label">${esc(labels.userIcon)} ${esc(labels.userName)}</div>
          ${humanBody}
        </div>
      </div>
      <div class="chain-ai-list">${aiHTML}</div>
    </div>`;
  }
  return `<div class="chain-block multi on" data-block="${bi}">
    <div class="chain-human">
      ${chainExportCheckHTML()}
      <div class="chain-human-body">
        <div class="chain-human-label">${esc(labels.userIcon)} ${esc(labels.userName)}</div>
        ${humanBody}
      </div>
    </div>
    <div class="chain-ai-list">${aiHTML}</div>
  </div>`;
}

/* 打开「将消息链导出为连续HTML文件」浮层（会话页与快照页共用）。
   opts: {
     loadBlocks: async () => [{human:{text}, ais:[{text}]}],   // 取当前要展示的消息链
     exportPayload: async (blocks, title) => 文件路径,          // 真正落盘（会话/快照各自的端点）
     title, busy（可选，函数）, emptyMessage（可选）
   } */
let chainExportPickerOpening = false;   // 防止连点两次同时打开两个浮层
async function openChainExportPicker(opts) {
  const o = opts || {};
  if (typeof o.loadBlocks !== "function" || typeof o.exportPayload !== "function") return;
  if (chainExportPickerOpening) return;
  if (typeof o.busy === "function" && o.busy()) {
    toast(t("当前会话正在流式输出，请等待本轮输出结束后再导出"));
    return;
  }
  let blocks;
  chainExportPickerOpening = true;
  try {
    blocks = (await o.loadBlocks()) || [];
  } catch (e) { chainExportPickerOpening = false; toast(e.message, true); return; }
  chainExportPickerOpening = false;
  if (!blocks.length) {
    toast(o.emptyMessage || t("没有可导出的消息（消息链为空）"));
    return;
  }

  let st = settingsCache;
  try { st = await getSettings(); } catch (e) { st = st || {}; }
  const humanLines = chainExportClampLines(st.chain_export_human_lines, 3);
  const aiLines = chainExportClampLines(st.chain_export_ai_lines, 5);
  const labels = chatIdentity();

  const mask = document.createElement("div");
  mask.className = "modal-mask";
  mask.innerHTML = `
    <div class="modal chain-pick-modal" data-modal-key="chainExport">
      <h3>🧾 ${t("将消息链导出为连续HTML文件")}</h3>
      <div class="muted chain-pick-sub">${t("勾选要导出的消息块：每条用户消息与其后的 AI 回复正文为一个消息块；只有一个 AI 回复时整块点击即可选中，有多个 AI 回复时外框/用户消息区域控制整块、内部各条 AI 可单独勾选（每块至少保留一条）。")}</div>
      <div class="chain-pick-list" id="chainPickList">${blocks.map((b, i) => chainExportBlockHTML(b, i, humanLines, aiLines, labels)).join("")}</div>
      <div class="modal-actions chain-pick-actions">
        <button class="btn small" id="chainPickAll" type="button">${t("全选")}</button>
        <button class="btn small" id="chainPickNone" type="button">${t("清空选择")}</button>
        <button class="btn" id="chainPickCancel" type="button">${t("取消")}</button>
        <button class="btn primary" id="chainPickExport" type="button">${t("导出HTML")}</button>
      </div>
    </div>`;
  document.body.appendChild(mask);

  const listEl = mask.querySelector("#chainPickList");
  // 默认全选：用户多半想导出整条问答链，需要缩小范围时再逐块取消。
  const state = blocks.map((b) => ({ on: true, ais: (b.ais || []).map(() => true) }));

  const syncBlock = (bi) => {
    const el = listEl.querySelector(`.chain-block[data-block="${bi}"]`);
    if (!el) return;
    const st2 = state[bi];
    el.classList.toggle("on", st2.on);
    $$(".chain-ai-item", el).forEach((item) => {
      const ai = parseInt(item.dataset.ai, 10);
      item.classList.toggle("on", st2.on && !!st2.ais[ai]);
    });
  };
  const toggleBlock = (bi) => {
    const st2 = state[bi];
    st2.on = !st2.on;
    // 整块开关是「全选 / 取消」语义：打开时把块内所有 AI 正文都选上。
    st2.ais = (blocks[bi].ais || []).map(() => st2.on);
    syncBlock(bi);
  };
  const toggleAi = (bi, ai) => {
    const st2 = state[bi];
    if (!st2.on) {
      // 块整体未选中时点内部某条 AI：直接打开该块，但只选这一条。
      st2.on = true;
      st2.ais = (blocks[bi].ais || []).map(() => false);
      st2.ais[ai] = true;
      syncBlock(bi);
      return;
    }
    if (st2.ais[ai]) {
      if (st2.ais.filter(Boolean).length <= 1) {
        toast(t("每个消息块至少要保留一条 AI 回复"));
        return;
      }
      st2.ais[ai] = false;
    } else {
      st2.ais[ai] = true;
    }
    syncBlock(bi);
  };
  listEl.addEventListener("click", (ev) => {
    const blk = ev.target.closest(".chain-block");
    if (!blk) return;
    const bi = parseInt(blk.dataset.block, 10);
    const aiItem = ev.target.closest(".chain-ai-item");
    if (aiItem && blk.classList.contains("multi") && aiItem.closest(".chain-block") === blk) {
      ev.stopPropagation();
      toggleAi(bi, parseInt(aiItem.dataset.ai, 10));
      return;
    }
    toggleBlock(bi);
  });

  mask.querySelector("#chainPickAll").onclick = () => {
    state.forEach((st2, bi) => {
      st2.on = true;
      st2.ais = (blocks[bi].ais || []).map(() => true);
      syncBlock(bi);
    });
  };
  mask.querySelector("#chainPickNone").onclick = () => {
    state.forEach((st2, bi) => {
      st2.on = false;
      st2.ais = (blocks[bi].ais || []).map(() => false);
      syncBlock(bi);
    });
  };
  const close = () => mask.remove();
  mask.querySelector("#chainPickCancel").onclick = close;
  mask.addEventListener("click", (ev) => { if (ev.target === mask) close(); });

  const exportBtn = mask.querySelector("#chainPickExport");
  exportBtn.onclick = async () => {
    const payloadBlocks = [];
    blocks.forEach((b, bi) => {
      const st2 = state[bi];
      if (!st2.on) return;
      const ais = (b.ais || []).filter((_, ai) => st2.ais[ai]).map((ai) => String((ai && ai.text) || ""));
      if (!ais.length) return;
      payloadBlocks.push({ human: String((b.human && b.human.text) || ""), ais });
    });
    if (!payloadBlocks.length) {
      toast(t("请至少选择一个消息块"), true);
      return;
    }
    const original = exportBtn.textContent;
    exportBtn.disabled = true;
    exportBtn.textContent = `⏳ ${t("导出中…")}`;
    try {
      const path = await o.exportPayload(payloadBlocks, o.title || "");
      toast(`${t("已生成 HTML")}：${path}`);
      close();
    } catch (e) {
      toast(e.message, true);
      exportBtn.disabled = false;
      exportBtn.textContent = original;
    }
  };
}

/* 未保存提醒 */
function bindDirty(container) {
  editorDirty = false;
  container.addEventListener("input", () => { editorDirty = true; });
  container.addEventListener("change", () => { editorDirty = true; });
}
async function confirmLeave() {
  if (!editorDirty) return true;
  try { const s = await getSettings(); if (!s.warn_unsaved_changes) return true; } catch (e) {}
  return confirm(t("有未保存的修改，确定离开？"));
}
function maskedPrefix(p) {
  return String(p || "")
    .replace(/\/\/([^:@/]+):[^@/]+@/, "//$1:passwd@")
    .replace(/(@[^:/]+):\d+\//, "$1:port/");
}
/* 从连接前缀里提取「服务器」= host:port。这是后端唯一认识的服务器身份：
 * 同一 host:port 才是同一台 PostgreSQL；pgAdmin 里的服务器名字只是显示名。 */
function connServerLabel(prefix) {
  const p = String(prefix || "").trim();
  if (!p) return "";
  const rest = p.replace(/^[a-z][a-z0-9+.-]*:\/\//i, "");
  const at = rest.lastIndexOf("@");
  let hp = at >= 0 ? rest.slice(at + 1) : rest;
  hp = hp.split("/")[0].split("?")[0];
  return hp;
}

/* 完整连接串 ⇄ 前缀 + 数据库名 + 后缀
 * PostgreSQL URI 规范：postgresql://用户名:密码@主机:端口/数据库名?参数
 * prefix = 数据库名之前（含结尾斜杠），database = 库名，suffix = ? 开头的参数。 */
function parseConnString(raw) {
  const s = String(raw || "").trim();
  if (!s) return { ok: false, empty: true, error: t("请粘贴完整连接串") };
  const scheme = s.match(/^([a-z][a-z0-9+.-]*):\/\//i);
  if (!scheme) return { ok: false, error: t("连接串必须以 postgresql:// 或 postgres:// 开头") };
  const rest = s.slice(scheme[0].length);
  const at = rest.lastIndexOf("@");
  const slash = rest.indexOf("/", at >= 0 ? at : 0);
  if (slash < 0) return { ok: false, error: t("连接串缺少数据库名，格式应为 …/<数据库名>") };
  const authority = rest.slice(0, slash);
  if (!authority) return { ok: false, error: t("连接串缺少主机地址") };
  let tail = rest.slice(slash + 1);
  let database = tail, suffix = "";
  const q = tail.indexOf("?");
  if (q >= 0) { database = tail.slice(0, q); suffix = tail.slice(q); }
  database = database.replace(/\/+$/, "");
  if (!database) return { ok: false, error: t("连接串缺少数据库名，格式应为 …/<数据库名>") };
  return { ok: true, prefix: scheme[0] + authority + "/", database, suffix };
}
function composeConnString(prefix, database, suffix) {
  return String(prefix || "") + String(database || "") + String(suffix || "");
}
/* 连接后缀控件（本地 → readonly 固定 sslmode=disable；远端 → SSL 下拉）。
 * 抽成顶层函数，供 multi-agent 编辑器与「全局连接设置」弹窗共用。
 * suffixId 默认 "f_suffix"（编排器），全局弹窗传自己的 id 以免冲突。 */
function pgSuffixCtrlHTML(local, value, suffixId) {
  const id = suffixId || "f_suffix";
  return local
    ? `<input id="${id}" value="${esc(value || "?sslmode=disable")}" readonly><span class="hint">${t("本地连接，自动使用 sslmode=disable")}</span>`
    : `<select id="${id}">${SSL_OPTIONS.map(o => `<option value="${esc(o.v)}" ${(value || "") === o.v ? "selected" : ""}>${esc(t(o.label))}</option>`).join("")}${SSL_OPTIONS.some(o => o.v === (value || "")) ? "" : `<option value="${esc(value || "")}" selected>${esc(value || t("（无）"))}</option>`}</select><span class="hint">${t("云端/企业库请选择 SSL 模式")}</span>`;
}
function currentPgMode() {
  const r = document.querySelector('input[name="pg_conn_mode"]:checked');
  return r ? r.value : "split";
}
/* 收集当前表单的连接信息（两种填写方式归一化成 prefix/suffix）。
 * 数据库名不再由用户填写：它由「名称」自动生成，所以这里不返回 database。 */
function collectPgConn() {
  if (currentPgMode() === "full") {
    const parsed = parseConnString($("#f_conn_full").value);
    if (parsed.ok) {
      let suffix = parsed.suffix;
      if (!suffix && isLocalPrefix(parsed.prefix)) suffix = "?sslmode=disable";
      return { ok: true, prefix: parsed.prefix, suffix };
    }
    return { ok: false, error: parsed.error, prefix: "", suffix: "" };
  }
  const s = $("#f_suffix");
  return { ok: true, prefix: $("#f_prefix").value, suffix: s ? s.value || "" : "" };
}

/* ================= Markdown 渲染器 ================= */
const md = window.markdownit ? (() => {
  const inst = window.markdownit({
    html: true,
    linkify: true,
    breaks: true,
    highlight(code, lang) {
      if (lang && window.hljs && window.hljs.getLanguage(lang)) {
        try { return '<pre class="hljs"><code>' + window.hljs.highlight(code, { language: lang }).value + "</code></pre>"; } catch (e) {}
      }
      return '<pre class="hljs"><code>' + inst.utils.escapeHtml(code) + "</code></pre>";
    },
  });
  // CJK 强调补丁：CommonMark 的侧翼规则在中文里会误伤——
  // `这是**"引用"**` 中 `**` 左侧是汉字（非空白/标点）、右侧是引号（标点），
  // 会被判为「不能开启」，导致加粗失效。这里放宽：只要一侧是 CJK 字符、另一侧是标点，
  // 就允许该 `*`/`**`/`_` 开启或闭合（纯 ASCII 场景不受影响，仍按 CommonMark 处理）。
  if (inst.inline && inst.inline.State) {
    const isCjkChar = (cp) => cp > 0 && (
      (cp >= 0x2E80 && cp <= 0x303F) || (cp >= 0x3040 && cp <= 0x30FF) ||
      (cp >= 0x3400 && cp <= 0x4DBF) || (cp >= 0x4E00 && cp <= 0x9FFF) ||
      (cp >= 0xAC00 && cp <= 0xD7AF) || (cp >= 0xF900 && cp <= 0xFAFF) ||
      (cp >= 0xFE10 && cp <= 0xFE4F) || (cp >= 0xFF00 && cp <= 0xFFEF) ||
      (cp >= 0x20000 && cp <= 0x2FA1F) ||
      cp === 0x2018 || cp === 0x2019 || cp === 0x201C || cp === 0x201D ||
      cp === 0x2013 || cp === 0x2014 || cp === 0x2026 || cp === 0x00B7
    );
    const isPunctCp = (cp) => cp > 0 && /\p{P}/u.test(String.fromCodePoint(cp));
    const cpBefore = (s, i) => {
      if (i <= 0) return -1;
      const c = s.charCodeAt(i - 1);
      if (c >= 0xDC00 && c <= 0xDFFF && i >= 2) {
        const p = s.charCodeAt(i - 2);
        if (p >= 0xD800 && p <= 0xDBFF) return (p - 0xD800) * 0x400 + (c - 0xDC00) + 0x10000;
      }
      return c;
    };
    const cpAfter = (s, i) => {
      if (i >= s.length) return -1;
      const c = s.charCodeAt(i);
      if (c >= 0xD800 && c <= 0xDBFF && i + 1 < s.length) {
        const n = s.charCodeAt(i + 1);
        if (n >= 0xDC00 && n <= 0xDFFF) return (c - 0xD800) * 0x400 + (n - 0xDC00) + 0x10000;
      }
      return c;
    };
    const origScanDelims = inst.inline.State.prototype.scanDelims;
    inst.inline.State.prototype.scanDelims = function (start, canSplitWord) {
      const res = origScanDelims.call(this, start, canSplitWord);
      if (res.can_open && res.can_close) return res;
      const before = cpBefore(this.src, start);
      const after = cpAfter(this.src, start + res.length);
      let canOpen = res.can_open, canClose = res.can_close;
      if (!canOpen && isCjkChar(before) && isPunctCp(after)) canOpen = true;
      if (!canClose && isPunctCp(before) && isCjkChar(after)) canClose = true;
      if (canOpen !== res.can_open || canClose !== res.can_close) {
        return { can_open: canOpen, can_close: canClose, length: res.length };
      }
      return res;
    };
  }
  if (window.texmath && window.katex) {
    try {
      inst.use(window.texmath, {
        engine: window.katex,
        delimiters: ["dollars", "brackets"],
        katexOptions: { throwOnError: false },
      });
    } catch (e) {}
  }
  if (window.katex) {
    // 让独占一行的 \[...\] / $$...$$ 成为 paragraph 的终止符：
    // 否则 paragraph 会连行吞掉它们，texmath 的 block 规则没机会在行首生效。
    inst.block.ruler.before("paragraph", "math_block_line", function (state, startLine, endLine, silent) {
      const start = state.bMarks[startLine] + state.tShift[startLine];
      const max = state.eMarks[startLine];
      const line = state.src.slice(start, max);
      const isBracketStart = line.length >= 2 && line.charCodeAt(0) === 92 && line[1] === "[";
      const isDollarStart = line.startsWith("$$");
      if (!isBracketStart && !isDollarStart) return false;
      // 行首是公式开始（单行或多行）就终止 paragraph，交给 texmath 的 block 规则跨行匹配
      if (silent) return true;
      let content = null;
      if (isBracketStart && line.endsWith("\\]") && line.length >= 4) {
        content = line.slice(2, -2);
      } else if (isDollarStart && line.endsWith("$$") && line.length >= 4) {
        content = line.slice(2, -2);
      }
      if (content === null) return false;
      const token = state.push("math_block_line", "math", 0);
      token.content = content;
      token.block = true;
      token.map = [startLine, startLine + 1];
      state.line = startLine + 1;
      return true;
    }, { alt: ["paragraph", "reference", "blockquote", "list"] });
    inst.renderer.rules.math_block_line = function (tokens, idx) {
      try {
        return window.katex.renderToString(tokens[idx].content, { displayMode: true, throwOnError: false });
      } catch (e) {
        return esc(tokens[idx].content);
      }
    };
    // 行内 \[...\] 兜底：texmath 的 brackets 只有 \(...\) 行内规则，没有 \[...\] 行内规则，
    // 导致 \[...\] 出现在段落中间（非独占一行）时被 escape 规则吃掉反斜杠、按原文显示。
    inst.inline.ruler.before("escape", "math_inline_bracket", function (state, silent) {
      const pos = state.pos;
      const src = state.src;
      if (src.charCodeAt(pos) !== 92 || src[pos + 1] !== "[") return false;
      const close = src.indexOf("\\]", pos + 2);
      if (close === -1) return false;
      const nl = src.indexOf("\n", pos);
      if (nl !== -1 && close > nl) return false;
      const content = src.slice(pos + 2, close).trim();
      if (!silent) {
        const token = state.push("math_inline_bracket", "math", 0);
        token.content = content;
        token.markup = "\\[";
      }
      state.pos = close + 2;
      return true;
    });
    inst.renderer.rules.math_inline_bracket = function (tokens, idx) {
      try {
        return window.katex.renderToString(tokens[idx].content, { displayMode: false, throwOnError: false });
      } catch (e) {
        return esc(tokens[idx].content);
      }
    };
  }
  return inst;
})() : null;
/* 裸公式识别：模型偶尔不带 $/\( 分隔符直接输出 LaTeX（如 s_{t+1}=f(s_t,a_t)）。
   按启发式把「强信号」片段包裹成 \(...\) 交给 KaTeX；强信号 = \命令 或 花括号/数字上下标。
   激进模式（aggressive=true）：额外支持单字符上下标（V_φ、V^π）、希腊字母与 Unicode 数学符号，
   并把「看起来是公式」的代码块 / 行内代码去掉代码标记后一并识别。 */
function isBareMathChar(c, aggressive) {
  if (!c) return false;
  if (/[A-Za-z0-9_^{}().,=+\-*/<>|'~]/.test(c)) return true;
  if (aggressive && /[\u00c0-\u024f\u0370-\u03ff\u1f00-\u1fff\u2200-\u22ff≈≠≤≥±−×÷⋅∞∑∫√∂∇∈∉⊂⊃∪∩→←↔∅∀∃∝∼≃≅≡≪≫]/.test(c)) return true;
  return false;
}
function isBareMathOp(c, aggressive) {
  if (!c) return false;
  // 注意：不把表格分隔符 | 当作可跨空格的运算符，否则会吞掉 markdown 表格的竖线
  if (/[=+\-*/<>,^_]/.test(c)) return true;
  if (aggressive && /[−≈≠≤≥±×÷⋅Σ∑∫∏∐]/.test(c)) return true;
  return false;
}
/* 需要参数的 LaTeX 命令。`\mathcal D`、`\sqrt 2` 这类「命令 + 空格 + 参数」的写法如果在
   空格处截断，KaTeX 会因为缺参数把命令原样画出来（正文色，但用户看到的就是 `\mathcal`
   这串反斜杠），所以这些命令要跨过空格把参数一起纳入公式。 */
const LATEX_ARG_CMDS = "mathcal|mathbb|mathbf|mathrm|mathit|mathsf|mathtt|text|operatorname|sqrt|hat|bar|vec|tilde|dot|ddot|overline|underline|widehat|widetilde|left|right|big|Big|bigg|Bigg|pmod|bmod";
/* 二元运算符类的命令：`\cdot v_j(x)` 里命令后的空格不是断点，公式应当继续。 */
const LATEX_BINOP_CMDS = "cdot|times|div|pm|mp|ast|star|circ|bullet|cup|cap|setminus|oplus|otimes|odot|wedge|vee|land|lor|leq|geq|neq|approx|equiv|simeq|cong|propto|subset|supset|subseteq|supseteq|in|notin|ni|to|rightarrow|leftarrow|leftrightarrow|Rightarrow|Leftarrow|Leftrightarrow|mapsto|implies|iff|prec|succ|parallel|perp|mid";
const LATEX_CONT_CMD_RE = new RegExp("^\\\\(?:" + LATEX_ARG_CMDS + "|" + LATEX_BINOP_CMDS + ")$");
/* k 位置起是不是一个「英文单词」（≥2 个小写字母，且后面不是 _ ^ { ( [ 数字这类数学续接）：
   命令后空格续接时遇到普通单词就停下（`x \in support` 不该把 support 吃进公式）。 */
function isPlainWordAt(s, k) {
  let j = k;
  while (j < s.length && /[a-z]/.test(s[j])) j++;
  if (j - k < 2) return false;
  return !/[_\^{(\[0-9]/.test(s[j] || "");
}
function bareMathSeedEnd(s, i, aggressive) {
  const c = s[i];
  if (c === undefined) return -1;
  if (c === "\\") {
    const m = /\\[A-Za-z]+/.exec(s.slice(i));
    return m ? i + m[0].length : -1;
  }
  const seedStart = aggressive
    ? /[A-Za-z0-9\u00c0-\u024f\u0370-\u03ff)\]}]/
    : /[A-Za-z0-9)\]}]/;
  if (!seedStart.test(c)) return -1;
  const nxt = s[i + 1];
  if (nxt !== "_" && nxt !== "^") return -1;
  const after = s[i + 2];
  if (after === "{") {
    let j = i + 3, depth = 1;
    while (j < s.length && depth > 0) {
      if (s[j] === "{") depth++;
      else if (s[j] === "}") depth--;
      j++;
    }
    return depth === 0 ? j : -1;
  }
  if (/[0-9]/.test(after || "")) return i + 3;
  if (aggressive && after && !/\s/.test(after)) {
    // 单字符上下标（V_φ、s_t）；若下划线后是整词（user_name）则视为 snake_case，不当公式
    const afterAfter = s[i + 3];
    if (!/[A-Za-z0-9]/.test(after) || !/[A-Za-z0-9]/.test(afterAfter || "")) return i + 3;
  }
  return -1;
}
function matchOpenBraceLeft(s, closeIdx) {
  let depth = 0;
  for (let j = closeIdx; j >= 0; j--) {
    const c = s[j];
    if (c === "\n") return -1;
    if (c === "}") depth++;
    else if (c === "{") { depth--; if (depth === 0) return j; }
  }
  return -1;
}
function bareMathExpandLeft(s, start, aggressive) {
  while (start > 0) {
    const c = s[start - 1];
    if (c === "}") {
      // 左侧是花括号组：整组纳入，避免公式从组中间开始导致括号不配平
      const open = matchOpenBraceLeft(s, start - 1);
      if (open >= 0) { start = open; continue; }
    }
    if (isBareMathChar(c, aggressive)) { start--; continue; }
    if (c === " " || c === "\t") {
      let k = start - 1;
      while (k > 0 && (s[k] === " " || s[k] === "\t")) k--;
      const leftCh = s[k];
      if (!isBareMathChar(leftCh, aggressive)) break;
      if (isBareMathOp(leftCh, aggressive)) { start = k; continue; }
      if (s[start] === "\\") {
        // 段首是「命令 + 空格 + 操作数」时（如 `\mathcal D`），左侧若是一个英文单词
        // （≥2 个字母，如 `support of \mathcal D` 里的 `of`）就不要并进公式：否则单词会
        // 变成数学斜体、还丢掉词间空格。单个字母 / 数字（`a \cdot b`、`2 \sqrt x`）仍合并。
        let cs = start + 1;
        while (cs < s.length && /[A-Za-z]/.test(s[cs])) cs++;
        if (LATEX_CONT_CMD_RE.test(s.slice(start, cs))) {
          let ws = k;
          while (ws >= 0 && /[A-Za-z]/.test(s[ws])) ws--;
          if (k - ws >= 2) break;
        }
        start = k;
        continue;
      }
    }
    break;
  }
  return start;
}
function bareMathExpandRight(s, end, aggressive) {
  let depth = 0;
  while (end < s.length) {
    const c = s[end];
    if (depth > 0) {
      // 已在未闭合的 {} 内：一路吞到配对为止（允许中文/空格等任意非换行字符），保证花括号配平
      if (c === "\n") break;
      if (c === "{") depth++;
      else if (c === "}") depth--;
      end++;
      continue;
    }
    if (c === "{") { depth++; end++; continue; }
    if (isBareMathChar(c, aggressive)) { end++; continue; }
    if (c === "\\" && /[A-Za-z]/.test(s[end + 1] || "")) {
      end += 2;
      while (end < s.length && /[A-Za-z]/.test(s[end])) end++;
      continue;
    }
    if (c === " " || c === "\t") {
      let k = end;
      while (k < s.length && (s[k] === " " || s[k] === "\t")) k++;
      const prev = s[end - 1];
      const nxt = s[k];
      const prevOk = isBareMathOp(prev, aggressive);
      const nxtOk = isBareMathOp(nxt, aggressive) || (nxt === "\\" && /[A-Za-z]/.test(s[k + 1] || ""));
      if (prevOk || nxtOk) { end = k; continue; }
      // 「命令 + 空格 + 操作数」：`\mathcal D` / `\cdot v_j(x)` 不能被空格切开
      let cs = end - 1;
      while (cs >= 0 && /[A-Za-z]/.test(s[cs])) cs--;
      const cmdTail = cs >= 0 && s[cs] === "\\" ? s.slice(cs, end) : "";
      if (LATEX_CONT_CMD_RE.test(cmdTail) && nxt && /[A-Za-z0-9{[(\\]/.test(nxt) && !isPlainWordAt(s, k)) {
        end = k;
        continue;
      }
    }
    break;
  }
  while (end > 0 && (s[end - 1] === " " || s[end - 1] === "\t")) end--;
  return end;
}
/* 把公式片段里的中文/CJK 连续段包成 \text{...}，让 KaTeX 以正体排版（纯 CJK 段不含 LaTeX 特殊字符，无需转义） */
function cjkToLatexText(s) {
  return s.replace(/[\u3000-\u303f\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\uff00-\uffef]+/g, (m) => "\\text{" + m + "}");
}
/* 判断代码（代码块 / 行内代码）内容是否「像公式」：只有含明确数学信号才去掉代码标记，
   避免把普通代码当公式。仅激进模式使用。 */
const MATH_LIKE_RE = /\\(?:frac|sqrt|sum|prod|int|iint|oint|alpha|beta|gamma|delta|epsilon|varepsilon|zeta|eta|theta|vartheta|iota|kappa|lambda|mu|nu|xi|pi|rho|sigma|tau|upsilon|phi|varphi|chi|psi|omega|Gamma|Delta|Theta|Lambda|Xi|Pi|Sigma|Phi|Psi|Omega|mathbb|mathcal|mathbf|mathrm|text|cdot|times|div|pm|mp|leq|geq|neq|approx|equiv|in|notin|subset|supset|cup|cap|infty|partial|nabla|forall|exists|to|rightarrow|leftarrow|leftrightarrow|begin|end)\b/;
function isMathLikeText(t) {
  const core = String(t == null ? "" : t);
  if (!core.trim()) return false;
  if (/[\u0370-\u03ff\u1f00-\u1fff\u2200-\u22ff]/.test(core)) return true;
  if (/[≈≠≤≥±−×÷⋅∞∑∫√∂∇∈∉⊂⊃∪∩→←↔∅∀∃∝∼≃≅≡≪≫]/.test(core)) return true;
  if (/[\^_]\{/.test(core)) return true;
  if (MATH_LIKE_RE.test(core)) return true;
  return false;
}
/* 按 CommonMark 围栏规则把字符串切成「普通文本 / 围栏代码块」片段：
   开启围栏必须在行首（最多 3 个前导空格），闭合围栏必须是同种字符且不短于开启围栏。
   绝不能再用全局正则 ```` ```...``` ```` 盲配——正文 / HTML 块里偶然出现的单个 ```
   （例如工具结果里转义后仍保留的说明文字）会与真正的围栏错配，配对整体错位后
   激进模式会把「真围栏 + 假围栏」之间的普通文本误判为公式代码块并删掉标记，
   遗留一个孤立围栏；markdown-it 会把该孤立围栏当作代码块开头，把其后所有内容
   （含后续消息的 HTML）全部吞进代码块。 */
function splitFencedCode(s) {
  const lines = s.split("\n");
  const parts = [];
  let segStart = 0;
  let i = 0;
  while (i < lines.length) {
    const open = /^( {0,3})(`{3,}|~{3,})(.*)$/.exec(lines[i]);
    if (open && !(open[2][0] === "`" && open[3].indexOf("`") !== -1)) {
      const ch = open[2][0];
      const len = open[2].length;
      let j = i + 1;
      for (; j < lines.length; j++) {
        const close = /^( {0,3})(`{3,}|~{3,})[ \t]*$/.exec(lines[j]);
        if (close && close[2][0] === ch && close[2].length >= len) break;
      }
      if (j < lines.length) {
        if (i > segStart) parts.push({ type: "text", text: lines.slice(segStart, i).join("\n") });
        parts.push({ type: "code", raw: lines.slice(i, j + 1).join("\n"), inner: lines.slice(i + 1, j).join("\n") });
        i = j + 1;
        segStart = i;
        continue;
      }
    }
    i++;
  }
  if (segStart < lines.length) parts.push({ type: "text", text: lines.slice(segStart).join("\n") });
  return parts;
}
/* HTML 块 / 标签整体不进「裸公式识别」：markdown-it 对 HTML 块是原样透传（不做 inline
   解析），在块内插入 `\(...\)` 永远不会被渲染成公式，只会变成可见的坏文本；更严重的是
   标签里的 `>`、属性里的字符都是「数学字符」，会被 bareMathExpandLeft/Right 吞进公式，
   把标签与属性写坏。历史渲染里的用户消息就是 `<div … data-summary="…">` +
   `<blockquote class="user-msg-quote">` 组成的 HTML 块——一旦开标签被改写，
   `applyUserMathToHistoryHtml` 的 `(<blockquote class="user-msg-quote…">)` 就匹配不上，
   整条用户消息漏渲染公式，还会把 `\(`、`\)` 字面量漏到界面上。
   这里只做「等长遮罩」（把字符换成 \u0001），位置与原文一一对应，裸公式扫描跳过这些区间，
   最后仍从原始串重建输出，HTML 逐字节不变。 */
const HTML_BLOCK_TAGS = /^(?:address|article|aside|base|basefont|blockquote|body|caption|center|col|colgroup|dd|details|dialog|dir|div|dl|dt|fieldset|figcaption|figure|footer|form|frame|frameset|h[1-6]|head|header|hr|html|iframe|legend|li|link|main|menu|menuitem|nav|noframes|ol|optgroup|option|p|param|search|section|summary|table|tbody|td|tfoot|th|thead|title|tr|track|ul)$/i;
function maskHtmlForBareMath(s) {
  const chars = s.split("");
  const MASK = "\u0001";
  const maskLine = (start, len) => { for (let k = start; k < start + len; k++) chars[k] = MASK; };
  let pos = 0;
  let inBlock = false;
  let prevBlank = true;
  for (const line of s.split("\n")) {
    const trimmed = line.trim();
    if (inBlock) {
      if (trimmed) maskLine(pos, line.length);
      else inBlock = false;
    } else {
      const m = /^ {0,3}<(\/?)([A-Za-z][A-Za-z0-9-]*)/.exec(line);
      // 与 markdown-it 的 html_block 规则对齐：块级标签（type 6）与 script/pre/style/textarea
      // （type 1）可以打断段落；其它「整行只有一个标签」的写法（type 7）只在空行之后开启。
      const startsBlock =
        (m && HTML_BLOCK_TAGS.test(m[2])) ||
        /^ {0,3}<(?:script|pre|style|textarea)\b/i.test(line) ||
        (prevBlank && /^ {0,3}<(?:\/?[A-Za-z]|!|\?)/.test(line));
      if (startsBlock) {
        inBlock = true;
        maskLine(pos, line.length);
      }
    }
    prevBlank = !trimmed;
    pos += line.length + 1;
  }
  return chars.join("");
}
function autodetectMath(text, aggressive) {
  const stash = [];
  const P = "\u0001";
  const keep = (m) => { stash.push(m); return P + (stash.length - 1) + P; };
  let s = String(text == null ? "" : text).replace(/\r\n?/g, "\n");
  if (aggressive) {
    // 代码块 / 行内代码：内容像公式就去掉代码标记让公式参与识别，否则按原样保护
    s = splitFencedCode(s)
      .map((p) => (p.type === "code" ? (isMathLikeText(p.inner) ? p.inner : keep(p.raw)) : p.text))
      .join("\n");
    s = s.replace(/`([^`\n]*)`/g, (m, inner) => (isMathLikeText(inner) ? inner : keep(m)));
  } else {
    s = splitFencedCode(s)
      .map((p) => (p.type === "code" ? keep(p.raw) : p.text))
      .join("\n");
    s = s.replace(/`[^`\n]*`/g, keep);
  }
  s = s.replace(/\$\$[\s\S]*?\$\$/g, keep);
  s = s.replace(/\\\[[\s\S]*?\\\]/g, keep);
  s = s.replace(/\\\([^\n]*?\\\)/g, keep);
  s = s.replace(/\$[^$\n]*?\$/g, keep);
  // 保护 markdown 强调标记的连续运行（** / __ / ~~），避免被裸公式识别吞掉而破坏加粗/斜体；
  // 必须在代码块保护之后执行，否则代码块内的占位符无法被最终还原。单字符 * / _ 仍作数学字符。
  s = s.replace(/\*{2,}/g, keep);
  s = s.replace(/_{2,}/g, keep);
  s = s.replace(/~{2,}/g, keep);

  // 裸公式识别只在「非 HTML」区域里进行（scan 是等长遮罩副本，输出仍从 s 重建）。
  const scan = maskHtmlForBareMath(s);
  const spans = [];
  for (let i = 0; i < scan.length; i++) {
    const se = bareMathSeedEnd(scan, i, aggressive);
    if (se < 0) continue;
    const start = bareMathExpandLeft(scan, i, aggressive);
    const end = bareMathExpandRight(scan, se, aggressive);
    if (start >= end) { i = se - 1; continue; }
    if (scan.slice(start, end).indexOf(P) !== -1) { i = se - 1; continue; }
    spans.push({ start, end });
    i = end - 1;
  }
  spans.sort((a, b) => a.start - b.start);
  const merged = [];
  for (const sp of spans) {
    const last = merged[merged.length - 1];
    if (last && sp.start <= last.end) last.end = Math.max(last.end, sp.end);
    else merged.push({ start: sp.start, end: sp.end });
  }
  let out = "", pos = 0;
  for (const sp of merged) {
    const raw = s.slice(sp.start, sp.end);
    if (raw.trim() === "") continue;
    // 花括号配平校验：不平衡（被截断/未闭合）就不包裹，避免 KaTeX 红色错误框
    const bare = raw.replace(/\\[{}]/g, "");
    if ((bare.match(/\{/g) || []).length !== (bare.match(/\}/g) || []).length) continue;
    out += s.slice(pos, sp.start) + "\\(" + cjkToLatexText(raw) + "\\)";
    pos = sp.end;
  }
  out += s.slice(pos);
  return out.replace(new RegExp(P + "(\\d+)" + P, "g"), (m, idx) => stash[+idx]);
}
function bareMathEnabled() { return !!(settingsCache && settingsCache.bare_math_detect); }
function aggressiveMathEnabled() { return !!(settingsCache && settingsCache.aggressive_math_detect); }

/* ================= 用户消息（HumanMessage）公式渲染 =================
   需求：流式回显与历史渲染里的用户消息也要渲染公式，渲染方式由「裸公式识别 /
   激进公式渲染」设置决定；消息发送框（输入框）始终不渲染。
   - 开关：系统设置 → 公式识别 →「渲染用户消息中的公式」（默认开启）。
   - 用户消息其余部分保持纯文本：这里**不跑整个 markdown-it**（否则 `*`/`#`/列表/
     行首缩进都会被当语法，破坏 ID09 的空白保留），只把公式片段交给 KaTeX，
     其余字符照常 esc()，与原来的纯文本回显等价。
   - 显式分隔符（$$…$$、\[…\]、\(…\)、$…$）始终渲染（与 renderMd 里的 texmath 一致）；
     开「裸公式识别」后再识别无分隔符公式；「激进公式渲染」再放宽（含代码块去壳）。 */
function userMsgMathEnabled() {
  return !!(settingsCache && settingsCache.render_user_message_math);
}
/* 用户消息里的加粗记号（**xxx**）：只渲染这一种 markdown（标题 / 列表 / 代码等
   一律不渲染，避免破坏界面整齐）。开关默认开启。 */
function userMsgBoldEnabled() {
  return !!(settingsCache && settingsCache.render_user_message_bold);
}
/* 用户消息的「纯文本段」输出：整体 esc（HTML 安全）后把 **…** 换成 <strong>，
   最后把换行转成 <br>。加粗允许跨行（markdown 语义），也允许跨公式——公式在
   正文里先被替换成占位符，所以 `**a $x$ b**` 能整体加粗。__x__ 刻意不处理
   （与 Python 的 __init__ 这类标识符冲突）。 */
function formatUserPlainText(text) {
  let out = esc(text);
  if (userMsgBoldEnabled()) out = out.replace(/\*\*([^*]+?)\*\*/g, "<strong>$1</strong>");
  return out.replace(/\n/g, "<br>");
}
/* 扫描围栏代码块区间：行首（≤3 空格）开启、同字符且不短于开启才能闭合（与
   splitFencedCode 的 CommonMark 规则一致）。未闭合的围栏不返回区间（按普通文本处理）。
   额外给出围栏行的精确范围（openEnd / closeStart / closeEnd），供激进模式「去壳」时
   只删围栏行、保留换行。 */
function scanFencedRanges(raw) {
  const ranges = [];
  const lines = raw.split("\n");
  let pos = 0, open = null;
  for (const line of lines) {
    if (open) {
      const close = /^( {0,3})(`{3,}|~{3,})[ \t]*$/.exec(line);
      if (close && close[2][0] === open.ch && close[2].length >= open.len) {
        ranges.push({
          start: open.start,
          end: pos + line.length,
          innerStart: open.bodyStart,
          innerEnd: Math.max(open.bodyStart, pos - 1),
          openEnd: open.start + open.lineLen,
          closeStart: pos,
          closeEnd: pos + line.length,
        });
        open = null;
      }
    } else {
      const m = /^( {0,3})(`{3,}|~{3,})(.*)$/.exec(line);
      if (m && !(m[2][0] === "`" && m[3].indexOf("`") !== -1)) {
        open = { ch: m[2][0], len: m[2].length, start: pos, lineLen: line.length, bodyStart: pos + line.length + 1 };
      }
    }
    pos += line.length + 1;
  }
  return ranges;
}
/* 在用户消息原文里找出所有公式片段，返回 { segs, drops }：
   - segs：公式片段 [{start, end, tex, display}]（按 start 升序）；
   - drops：输出时要删掉的区间（激进模式下被「去壳」的围栏行 / 行内代码反引号）。
   用「等长遮罩」保证扫描位置与原文一一对应：代码块 / 已识别的公式被替换成 \u0001，
   后续扫描既不会重复识别，也不会跨过它们乱合并。 */
function findUserMathSegments(raw) {
  const aggressive = aggressiveMathEnabled();
  const bare = aggressive || bareMathEnabled();
  const n = raw.length;
  const chars = raw.split("");
  const drops = [];
  const mask = (a, b) => {
    const from = Math.max(0, a), to = Math.min(n, b);
    for (let k = from; k < to; k++) chars[k] = "\u0001";
  };
  const drop = (a, b) => {
    if (b > a) drops.push({ start: a, end: b });
    mask(a, b);
  };
  // 1) 围栏代码块：非激进模式整段跳过；激进模式「像公式」的代码块去壳（只删围栏行）
  for (const rg of scanFencedRanges(raw)) {
    const inner = raw.slice(rg.innerStart, rg.innerEnd);
    if (aggressive && isMathLikeText(inner)) {
      drop(rg.start, rg.openEnd);
      drop(rg.closeStart, rg.closeEnd);
    } else {
      mask(rg.start, rg.end);
    }
  }
  // 2) 行内代码：与围栏代码同样的策略
  chars.join("").replace(/`([^`\n]*)`/g, (m, inner, off) => {
    if (aggressive && isMathLikeText(inner)) {
      drop(off, off + 1);
      drop(off + m.length - 1, off + m.length);
    } else {
      mask(off, off + m.length);
    }
    return m;
  });
  const segs = [];
  const push = (start, end, tex, display) => {
    segs.push({ start, end, tex, display });
    mask(start, end);
  };
  // 3) 显式分隔符公式：长的先扫（$$ / \[ 之后才是 $ / \(），扫到即遮罩，避免嵌套重识别
  for (const spec of [
    { re: /\$\$([\s\S]*?)\$\$/g, display: true },
    { re: /\\\[([\s\S]*?)\\\]/g, display: true },
    { re: /\\\(([^\n]*?)\\\)/g, display: false },
    { re: /\$([^$\n]*?)\$/g, display: false },
  ]) {
    const src = chars.join("");
    src.replace(spec.re, (m, inner, off) => {
      if (!inner.trim()) return m;
      if (src.slice(off, off + m.length).indexOf("\u0001") !== -1) return m;
      push(off, off + m.length, inner, spec.display);
      return m;
    });
  }
  // 3.5) 保护连续的强调标记（** / __ / ~~）：用户消息按纯文本显示，这些符号本身
  // 没有 markdown 语义，但绝不能被裸公式识别吞进公式里（否则用户看到的符号会丢）。
  chars.join("").replace(/\*{2,}|_{2,}|~{2,}/g, (m, off) => {
    mask(off, off + m.length);
    return m;
  });
  // 4) 裸公式（无分隔符）：复用 autodetectMath 的种子 / 扩展函数，语义与 AI 消息一致
  if (bare) {
    const work = chars.join("");
    const spans = [];
    for (let i = 0; i < work.length; i++) {
      const se = bareMathSeedEnd(work, i, aggressive);
      if (se < 0) continue;
      const start = bareMathExpandLeft(work, i, aggressive);
      const end = bareMathExpandRight(work, se, aggressive);
      if (start >= end) { i = se - 1; continue; }
      if (work.slice(start, end).indexOf("\u0001") !== -1) { i = se - 1; continue; }
      spans.push({ start, end });
      i = end - 1;
    }
    spans.sort((a, b) => a.start - b.start);
    const merged = [];
    for (const sp of spans) {
      const last = merged[merged.length - 1];
      if (last && sp.start <= last.end) last.end = Math.max(last.end, sp.end);
      else merged.push({ start: sp.start, end: sp.end });
    }
    for (const sp of merged) {
      const seg = raw.slice(sp.start, sp.end);
      if (!seg.trim()) continue;
      // 花括号配平校验：不平衡（被截断/未闭合）就不渲染，避免 KaTeX 红色错误框
      const bareBraces = seg.replace(/\\[{}]/g, "");
      if ((bareBraces.match(/\{/g) || []).length !== (bareBraces.match(/\}/g) || []).length) continue;
      push(sp.start, sp.end, cjkToLatexText(seg), false);
    }
  }
  segs.sort((a, b) => a.start - b.start);
  drops.sort((a, b) => a.start - b.start);
  return { segs, drops };
}
function renderTexHtml(tex, display) {
  if (window.katex) {
    try {
      // 用户自己写的 LaTeX 往往不如模型规范，解析错误是常态：
      // - errorColor 设为 inherit，KaTeX 的错误渲染不再用红色（默认 #cc0000）；
      // - strict 设为 ignore，避免在控制台反复教育用户「这样写不合法」。
      // throwOnError:false 时 KaTeX 会把原始 LaTeX 原样显示出来，这正是期望行为。
      let html = window.katex.renderToString(tex, {
        displayMode: !!display,
        throwOnError: false,
        errorColor: "inherit",
        strict: "ignore",
      });
      // 错误渲染还会带 title="ParseError: ..." 的悬停提示（等于在教用户怎么写），
      // 用户消息只需要「允许错误」：去掉这个提示，保留原 LaTeX 文本。
      html = html.replace(/(<span class="katex-error"[^>]*?)\s+title="[^"]*"/, "$1");
      return html;
    } catch (e) {}
  }
  return esc(display ? "$$" + tex + "$$" : "$" + tex + "$");
}
/* 多行 LaTeX：\\ 换行、\newline / \cr、以及 aligned / array / cases 这类环境。
   它们在 KaTeX 里会排成多行，放进「消息目录」的单行摘要会把目录项撑高，所以
   目录场景回退为原文文本（历史区仍正常渲染多行公式）。 */
function isMultiLineTex(tex) {
  const s = String(tex || "");
  if (/\\\\/.test(s)) return true;
  if (/\\(?:newline|cr)\b/.test(s)) return true;
  if (/\\begin\s*\{/.test(s)) return true;
  return false;
}
/* 消息目录摘要只渲染前这么多个字符内的公式：目录项是单行 + 省略号，抽屉再宽
   也显示不了这么多（13px 字体下一行也就百来个字符）；超长用户消息（几千字 +
   几十个公式）全量 KaTeX 渲染会把目录打开变慢，其余部分保持原文文本即可。 */
const DIR_LABEL_MATH_CHARS = 800;
/* 消息目录多行摘要：先把「完全空行」去掉——用户写消息时常用连续回车分组，
   但目录每项能显示的行数有限，空行会白白占掉行数。
   · 统一换行符；
   · 去掉每行行尾空白（含行内只有空格 / 制表符 / 全角空格 / 不换行空格的行，
     这些行会变成真空行；`[^\S\n]` 排除换行，避免把换行本身吃掉）；
   · 连续两个及以上换行压成一个（即连续空行只留一个换行）。
   行首缩进不动，保留原有的结构感。 */
function compactMsgDirectoryLines(text) {
  return String(text == null ? "" : text)
    .replace(/\r\n?/g, "\n")
    .replace(/[^\S\n]+$/gm, "")
    .replace(/\u200b+$/gm, "")
    .replace(/\n{2,}/g, "\n");
}
/* 消息目录每一项的显示文字：
   - 消息原本有任何字符（哪怕只有空格 / 制表符 / 全角空格）→ 按上面的压缩结果显示；
     压缩后可能为空，此时目录项仍然保留（显示为空白条目、可点击跳转），
     不能因为「压成空」就把这一项丢掉；
   - 只有消息本身完全是空串时，才用「（空消息）」占位。 */
function msgDirectoryItemLabel(raw, multi, emptyText) {
  const text = String(raw == null ? "" : raw);
  if (!text.length) return emptyText || "";
  return multi ? compactMsgDirectoryLines(text).trim() : text.replace(/\s+/g, " ").trim();
}
/* 把一条用户消息的原文渲染成 HTML：公式 → KaTeX，其余 → 纯文本（换行仍是 <br>）。
   inlineOnly：消息目录那种「必须单行」的场景，把块级公式也按行内渲染，并把
   多行公式（\\ / aligned 等）回退为原文，避免撑破单行目录项。 */
function renderUserMsgText(text, inlineOnly) {
  const raw = String(text == null ? "" : text).replace(/\r\n?/g, "\n");
  if (!userMsgMathEnabled() || !md) return formatUserPlainText(raw);
  const { segs, drops } = findUserMathSegments(raw);
  if (!segs.length && !drops.length) return formatUserPlainText(raw);
  // 把「公式片段」和「要删掉的片段（激进去壳）」按原文位置合并成一条事件流
  const marks = [];
  for (const d of drops) marks.push({ start: d.start, end: d.end, drop: true });
  for (const sg of segs) marks.push({ start: sg.start, end: sg.end, seg: sg });
  marks.sort((a, b) => a.start - b.start);
  const renderLimit = inlineOnly ? DIR_LABEL_MATH_CHARS : Infinity;
  // 公式先渲染成 HTML、正文里先用占位符占位：这样加粗记号可以跨公式配对
  // （**a $x$ b** 整体加粗），最后再统一还原公式 HTML（与 autodetectMath 同一套路）。
  const formulas = [];
  let body = "", pos = 0;
  for (const mk of marks) {
    if (mk.start < pos) continue;
    body += esc(raw.slice(pos, mk.start));
    if (!mk.drop) {
      if (mk.start >= renderLimit || (inlineOnly && isMultiLineTex(mk.seg.tex))) {
        // 单行摘要里不排多行公式 / 不再渲染过长消息尾部的公式：保留原文，交给 CSS 省略号截断
        body += esc(raw.slice(mk.start, mk.end));
      } else {
        body += "\u0002" + formulas.length + "\u0002";
        formulas.push(renderTexHtml(mk.seg.tex, !inlineOnly && mk.seg.display));
      }
    }
    pos = mk.end;
  }
  body += esc(raw.slice(pos));
  if (userMsgBoldEnabled()) body = body.replace(/\*\*([^*]+?)\*\*/g, "<strong>$1</strong>");
  body = body.replace(/\u0002(\d+)\u0002/g, (m, i) => formulas[+i] || "");
  return body.replace(/\n/g, "<br>");
}
/* 后端历史渲染把用户消息输出成 <blockquote class="user-msg-quote">转义文本</blockquote>
   （换行是 <br>）。这里把它还原成原文，再按上面的规则重新渲染公式；其它结构一律不动。

   ⚠ blockquote 里除了用户正文，还可能夹着**后端注入的真按钮**（是 HTML 片段，不是
   用户输入）：记忆附着按钮在正文最前面（ID58），撤回按钮在正文最后面（ID133：`float:right`
   必须放正文之后才落右下角）。它们必须在「反转义 → 重新 esc」之前先剥出来原样保留，
   否则会和正文一起被 esc 成字面文本——界面上只剩一段 `<button …>↩</button>` 死文本、
   没有可点的按钮（这就是 ID133/ID134 撤回图标的实际故障形态）。 */
function unescapeUserQuoteHtml(html) {
  return String(html)
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&");
}
function applyUserMathToHistoryHtml(html) {
  if (html.indexOf("user-msg-quote") === -1) return html;
  const mathOn = userMsgMathEnabled();
  return html.replace(
    /(<blockquote class="user-msg-quote[^"]*">)([\s\S]*?)(<\/blockquote>)/g,
    (m, open, body, close) => {
      // 记忆附着的按钮在 blockquote 内部最前面，必须原样保留
      let btn = "";
      const bm = /^<button\b[\s\S]*?<\/button>/.exec(body);
      if (bm) { btn = bm[0]; body = body.slice(bm[0].length); }
      // 撤回按钮在 blockquote 内部最末尾，同样原样保留（只在真的有这个按钮时才剥，
      // 用 class 精确匹配，避免误吃正文里可能出现的其它 button 片段）
      let tail = "";
      const tm = /(<button\b[^>]*\bclass="retract-btn"[^>]*>[\s\S]*?<\/button>)\s*$/.exec(body);
      if (tm) { tail = tm[1]; body = body.slice(0, tm.index); }
      const raw = unescapeUserQuoteHtml(body);
      // 把原文挂到 blockquote 上：消息目录的「单条多行显示」要保留原始换行，
      // 而 data-summary 是为单行摘要折过行的，不能再还原。（换行写成 &#10;，
      // 属性值保持单行源码；浏览器 dataset 读出来仍是换行。）
      const openTag = open.slice(0, -1) + ` data-user-text="${esc(raw).replace(/\n/g, "&#10;")}">`;
      if (!raw.trim() || !mathOn) return openTag + btn + body + tail + close;
      return openTag + btn + renderUserMsgText(raw) + tail + close;
    }
  );
}
/* ===== 暂不启用：前端「$ 公式守卫」 =====
   背景：曾试图在这里把「明显不是公式」的 `$...$` 转义掉，避免 PDF 转换出的乱码
   （如 `1$#"$`）被 texmath 当公式渲染出 KaTeX ParseError。后经确认：
   - 该报错出现在 VSCode 的 Markdown 预览里，与本项目的会话渲染链路无关；
   - PDF 转换侧已在后端把表格单元格里的 `$` 转义成 `\$`，新转换结果不再含裸 `$`。
   因此**会话界面（历史/流式/快照）的渲染模式保持原样，不启用这段守卫**。
   若将来需要，在 renderMd 里对 autodetectMath 的结果套一层 sanitizeMathDollars 即可。
function isGarbageMathContent(inner) {
  if (!inner || !inner.trim()) return true;
  // 真正的 HTML 标签（如表格里的 <br>）——不是 `$x<y$` 这种正常不等式
  if (/<[a-zA-Z][a-zA-Z0-9]*(\s|\/|>)/.test(inner)) return true;
  // LaTeX 里裸出现的 # % &（`\%` 这种转义过的合法写法不算）
  if (/(?<!\\)[#%&]/.test(inner)) return true;
  if (/[\u0000-\u0008\u000b\u000c]/.test(inner)) return true;
  return false;
}
function sanitizeMathDollars(text) {
  const src = String(text == null ? "" : text);
  if (src.indexOf("$") === -1) return src;
  const displays = [];
  let s = src.replace(/\$\$[\s\S]*?\$\$/g, (m) => {
    displays.push(m);
    return "\u0002" + (displays.length - 1) + "\u0002";
  });
  s = s.replace(/(^|[^\\])\$([^$\n]*?)\$/g, (m, pre, inner) => {
    return isGarbageMathContent(inner) ? pre + "\\$" + inner + "\\$" : m;
  });
  return s.replace(/\u0002(\d+)\u0002/g, (m, idx) => displays[+idx]);
}
   ===== 暂不启用结束 ===== */
/* 模型在思考/正文里写出 `<title>`、`<script>`、`<style>`、`<textarea>` 这类字面量时，
   markdown-it（html:true）会把它当成真正的 HTML 透传；而这些是 raw-text 元素：一旦没有
   闭合标签，浏览器会把**它之后的所有内容**都当成该元素的文本吞掉、不再渲染——症状就是
   「流式或快照渲染到某句话突然停住，后面全都不出现」。在 renderMd 入口统一把它们降级成
   普通字符（`&lt;`，浏览器显示出来仍是 `<`）。
   只针对 raw-text 元素与 `<!--` 注释：服务端 history_render 生成的 div/details/summary
   等展示标签不受影响，数学比较写法（`a < b`）也不受影响。 */
const RAW_TEXT_TAG_RE = /<(?=\/?(?:title|textarea|script|style|xmp|iframe|noembed|noframes|plaintext|noscript)\b|!--)/gi;
function guardRawTextTags(s) {
  return String(s == null ? "" : s).replace(RAW_TEXT_TAG_RE, "&lt;");
}
/* ================= 配对符号着色（输入栏 / 编辑弹窗 / 渲染消息共用） =================
   需求：()[]{}<>、/* *\/、LaTeX 的 $ $$ \( \) \[ \] \| \Vert | 按嵌套层级多色显示；同一父括号下的
   同级同色、父与子（以及同一条嵌套链上的任意两层）颜色不同；用户可在设置里自定义
   颜色池（默认用程序内置色板，对用户不可见）。
   实现要点：
   · 扫描器只识别符号、绝不修改原文本；着色只包一层 inline span（只改 color），
     不改变字体、空白与布局；
   · 渲染消息走「HTML 层 DOM 文本节点」着色，必须在 md / KaTeX 渲染之后执行，
     此时 $$ 已被公式渲染吃掉、代码围栏已变成 <pre><code>，不会误判 markdown 语法；
   · 输入栏 / 编辑弹窗走「透明 textarea + 底层 mirror」，mirror 必须与 textarea 同字体、
     同内边距、同换行规则；
   · 颜色索引 = (顶层序号 + 嵌套深度) % 色板长度：同级同色；父子取色板相邻索引
     （色板已按感知距离排序，相邻 = 对比鲜明）；同一条链在色板长度内不重复。
   · 中文全角括号由两个颜色池各自的开关控制，默认关闭。 */
const PAIR_DEFAULT_PALETTE = ["#2563eb", "#4d7c0f", "#dc2626", "#0e7490", "#c026d3", "#059669", "#b45309", "#7c3aed"];
const PAIR_POOL_KEY = { render: "pair-colors-render", input: "pair-colors-input" };
const PAIR_FULLWIDTH_KEY = { render: "pair-colors-render-fullwidth", input: "pair-colors-input-fullwidth" };
// 输入侧「染色符号加粗显示」：默认开。只作用于输入框 / 编辑弹窗的彩色镜像，
// 用 text-stroke 描边加粗（不改变字形宽度，避免与 textarea 的光标错位）。
const PAIR_BOLD_KEY = "pair-bold-input";
const PAIR_POOL_MAX = 64;
const PAIR_MIRROR_TEXT_LIMIT = 200000; // 输入框 mirror 上限；超过后退化为纯文本镜像
// 注意：渲染侧不做任何「长度上限」跳过。历史/快照这类大容器走 pairLazyColorize：
// 先插入未着色的 HTML，再按「可见优先 + 空闲分批」着色，
// 所以整篇长度不再决定「有没有颜色」，只决定什么时候着色。
const PAIR_ASCII_OPEN = { "(": "round", "[": "square", "{": "curly" };
const PAIR_ASCII_CLOSE = { ")": "round", "]": "square", "}": "curly" };
// LaTeX 定界符尺寸命令：\left...\right 与 \bigl...\bigr 系列。这些命令连同紧跟的
// 定界符（( [ \{ | \| . 等）作为一个配对符号整体着色；命令后必须不是字母，
// 否则 \leftarrow / \rightarrow 这类命令会被误判。
const PAIR_TEX_LEFT_CMDS = ["\\biggl", "\\Biggl", "\\bigl", "\\Bigl", "\\left"];
const PAIR_TEX_RIGHT_CMDS = ["\\biggr", "\\Biggr", "\\bigr", "\\Bigr", "\\right"];
const PAIR_TEX_DELIM_CHARS = "([{|<)]}>";
function pairTexSizeCmdAt(src, i) {
  const matches = (cmd) => {
    if (!src.startsWith(cmd, i)) return false;
    const after = i + cmd.length;
    return !(after < src.length && /[A-Za-z]/.test(src[after]));
  };
  for (const cmd of PAIR_TEX_LEFT_CMDS) if (matches(cmd)) return { open: true, len: cmd.length };
  for (const cmd of PAIR_TEX_RIGHT_CMDS) if (matches(cmd)) return { open: false, len: cmd.length };
  return null;
}
function pairTexDelimiterLen(src, i) {
  if (i >= src.length) return 0;
  const ch = src[i];
  if (ch === "\\") {
    const nx = src[i + 1];
    return (nx === "{" || nx === "}" || nx === "|" || nx === ".") ? 2 : 0;
  }
  return PAIR_TEX_DELIM_CHARS.includes(ch) ? 1 : 0;
}
/* 范数 / 双竖线定界符：\| \Vert \lVert \rVert 是同一个可见符号（KaTeX 一律渲染成
   U+2225 ∥，并非 U+2223 ∣，后者是单竖线 |x| 的形态）。它们没有「固定的开/闭写法」，
   开闭由当前栈顶判定（与 $ 同一套规则）；整条命令（\lVert 是 6 个字符）作为一个
   配对符号整体着色，和 \{ 的「整对一起上色」保持一致。 */
const PAIR_TEX_NORM_CMDS = ["\\lVert", "\\rVert", "\\Vert"];
const PAIR_NORM_VISIBLE = "\u2225";
/* 单竖线（绝对值 / 取模 |x|）的可见形态：KaTeX 把 |、\left|、\lvert、\vert、\mid
   一律渲染成 U+2223 ∣（实测确认，\left| 也不是 ASCII 的 |），所以渲染侧只认这个字符。 */
const PAIR_BAR_VISIBLE = "\u2223";
function pairTexNormCmdLen(src, i) {
  if (src[i] !== "\\") return 0;
  if (src[i + 1] === "|") return 2; // \|
  for (const cmd of PAIR_TEX_NORM_CMDS) {
    if (!src.startsWith(cmd, i)) continue;
    // 命令后必须不是字母，否则 \Vertx / \lVertex 这类会被误判（同 \leftarrow 的防呆）。
    const after = i + cmd.length;
    if (after < src.length && /[A-Za-z]/.test(src[after])) continue;
    return cmd.length;
  }
  return 0;
}
const PAIR_FULLWIDTH_OPEN = { "（": "）", "【": "】", "《": "》", "〈": "〉", "「": "」", "『": "』", "〔": "〕" };
const PAIR_FULLWIDTH_CLOSE = {};
for (const _pairOpenCh of Object.keys(PAIR_FULLWIDTH_OPEN)) {
  PAIR_FULLWIDTH_CLOSE[PAIR_FULLWIDTH_OPEN[_pairOpenCh]] = _pairOpenCh;
}
const PAIR_BLOCK_TAGS = new Set([
  "P", "LI", "H1", "H2", "H3", "H4", "H5", "H6", "PRE", "BLOCKQUOTE",
  "TD", "TH", "DT", "DD", "CAPTION", "SUMMARY", "DIV", "SECTION", "ARTICLE",
  "TABLE", "UL", "OL", "DETAILS", "FIGURE", "FIGCAPTION", "ASIDE", "HEADER",
  "FOOTER", "NAV", "MAIN",
]);
const PAIR_DOM_SKIP_SELECTOR = ".katex-mathml, annotation, script, style, template, textarea, title, svg";
const PAIR_HINT_RE = /[()\[\]{}<>$\\\/（）【】《》〈〉「」『』〔〕|\u2223\u2225]/;

function normalizePairColor(value, fallback) {
  let text = String(value == null ? "" : value).trim();
  if (!text) return fallback;
  if (!text.startsWith("#")) text = "#" + text;
  if (/^#[0-9a-f]{3}$/i.test(text)) {
    text = "#" + text.slice(1).split("").map(ch => ch + ch).join("");
  }
  return /^#[0-9a-f]{6}$/i.test(text) ? text.toLowerCase() : fallback;
}

/* 读用户颜色池：归一、去重、限量。空数组 = 使用程序内置色板。 */
function pairPool(scope) {
  const key = PAIR_POOL_KEY[scope] || PAIR_POOL_KEY.render;
  let raw = [];
  try { raw = JSON.parse(localStorage.getItem(key) || "[]"); } catch (e) { raw = []; }
  if (!Array.isArray(raw)) return [];
  const out = [];
  const seen = new Set();
  for (const item of raw) {
    const color = normalizePairColor(item, null);
    if (!color || seen.has(color)) continue;
    seen.add(color);
    out.push(color);
    if (out.length >= PAIR_POOL_MAX) break;
  }
  return out;
}

function pairFullwidth(scope) {
  const key = PAIR_FULLWIDTH_KEY[scope] || PAIR_FULLWIDTH_KEY.render;
  return localStorage.getItem(key) === "1";
}

function pairBoldEnabled() {
  return localStorage.getItem(PAIR_BOLD_KEY) !== "0";
}

function applyPairBold() {
  document.documentElement.classList.toggle("pair-bold-input", pairBoldEnabled());
}

/* CIE Lab 感知距离：用于把色板排成「相邻索引对比最强」的顺序。
   输入输出都是 #rrggbb；距离越大越容易区分。 */
function pairHexToRgb(hex) {
  const text = normalizePairColor(hex, "#000000").slice(1);
  return [0, 2, 4].map(i => parseInt(text.slice(i, i + 2), 16) / 255);
}
function pairRgbToLab(rgb) {
  const lin = rgb.map(v => (v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4)));
  const r = lin[0], g = lin[1], b = lin[2];
  let x = (r * 0.4124 + g * 0.3576 + b * 0.1805) / 0.95047;
  let y = (r * 0.2126 + g * 0.7152 + b * 0.0722) / 1.0;
  let z = (r * 0.0193 + g * 0.1192 + b * 0.9505) / 1.08883;
  const f = v => (v > 0.008856 ? Math.cbrt(v) : 7.787 * v + 16 / 116);
  x = f(x); y = f(y); z = f(z);
  return [116 * y - 16, 500 * (x - y), 200 * (y - z)];
}
function pairLabDistance(a, b) {
  const la = pairRgbToLab(pairHexToRgb(a));
  const lb = pairRgbToLab(pairHexToRgb(b));
  return Math.hypot(la[0] - lb[0], la[1] - lb[1], la[2] - lb[2]);
}
/* 最远点遍历：每次都挑「与已选集合最小距离最大」的颜色。
   注意这只是排序、不是优先级——用户池里的每个颜色都会被循环使用。 */
function pairContrastOrder(colors) {
  const rest = colors.slice();
  if (rest.length <= 2) return rest;
  const out = [rest.shift()];
  while (rest.length) {
    let bestIndex = 0;
    let bestScore = -1;
    for (let i = 0; i < rest.length; i++) {
      let nearest = Infinity;
      for (const chosen of out) nearest = Math.min(nearest, pairLabDistance(rest[i], chosen));
      if (nearest > bestScore) { bestScore = nearest; bestIndex = i; }
    }
    out.push(rest.splice(bestIndex, 1)[0]);
  }
  return out;
}

/* 有效色板：用户池优先；不足 8 色时补程序内置色（仅用于保证对比度与层级不重复）。
   结果按 localStorage 原始串缓存：输入/渲染每帧都会取色板，避免重复做 Lab 排序。 */
const pairPaletteMemo = {
  render: { sig: null, palette: null },
  input: { sig: null, palette: null },
};
function buildPairPalette(scope) {
  const poolKey = PAIR_POOL_KEY[scope] || PAIR_POOL_KEY.render;
  const sig = (localStorage.getItem(poolKey) || "") + "\u0001";
  const memo = pairPaletteMemo[scope] || pairPaletteMemo.render;
  if (memo.sig === sig) return memo.palette;
  const user = pairPool(scope);
  let palette;
  if (!user.length) {
    palette = PAIR_DEFAULT_PALETTE.slice();
  } else {
    const base = user.slice();
    const seen = new Set(base);
    for (const color of PAIR_DEFAULT_PALETTE) {
      if (base.length >= 8) break;
      if (!seen.has(color)) { seen.add(color); base.push(color); }
    }
    palette = pairContrastOrder(base);
  }
  memo.sig = sig;
  memo.palette = palette;
  return palette;
}

/* 把两套色板写进根节点 CSS 变量（输入 / 渲染各自独立，互不影响）。 */
function applyPairPaletteVars() {
  const root = document.documentElement;
  for (let i = 0; i < PAIR_POOL_MAX; i++) {
    root.style.removeProperty("--pair-color-render-" + i);
    root.style.removeProperty("--pair-color-input-" + i);
  }
  for (const scope of ["render", "input"]) {
    const palette = buildPairPalette(scope);
    palette.forEach((color, index) => {
      root.style.setProperty("--pair-color-" + scope + "-" + index, color);
    });
  }
}

/* 配对扫描：返回 [{ open, openLen, close, closeLen, depth, topIndex }]。
   不修改文本；未闭合 / 无对应开括号的符号不产出 pair（保持默认颜色）。 */
function pairScan(text, opts) {
  const src = String(text == null ? "" : text);
  const fullwidth = !!(opts && opts.fullwidth);
  // 渲染消息的代码块里 $ 常是变量/货币、\( 常是字面反斜杠：由调用方关掉这两种公式
  // 定界符，避免它们把代码里的括号嵌套深度带偏。输入栏始终开启（用户会写 LaTeX）。
  const dollars = !(opts && opts.dollars === false);
  const tex = !(opts && opts.tex === false);
  // 单竖线（| 绝对值 / 取模）是冲突面最大的一类符号，必须按上下文收窄：
  //   · bars:"math"   —— 输入栏 / 编辑弹窗：只有栈里已存在公式定界符帧（$ $$ \( \[）时才认。
  //     纯文本里的 |（markdown 表格、shell 管道、逻辑或…）一律不参与，避免误配。
  //   · bars:"always" —— 渲染侧 KaTeX 组：公式已经被渲染成 ∣(U+2223)，此时组内每个 ∣
  //     都确定来自公式，可以放心配对。普通段落 / 表格 / 代码块都传 false。
  const barsMode = (opts && opts.bars) || "";
  const barsAlways = barsMode === "always";
  const barsMath = barsMode === "math";
  const barsEnabled = barsAlways || barsMath;
  // 渲染消息时，行内 <code> 的字符区间通过 formulaMask 标出来：这些位置上的 `$` / `\(`
  // 是字面量，不参与公式定界符识别（括号仍正常配对，不会切断外层括号）。
  const formulaMask = (opts && opts.formulaMask) || null;
  const formulaBlocked = (pos) => !!(formulaMask && formulaMask[pos]);
  const pairs = [];
  const stack = [];
  let topSeq = 0;
  const n = src.length;
  const openFrame = (type, pos, len) => {
    const parent = stack[stack.length - 1];
    const topIndex = parent ? parent.topIndex : topSeq++;
    stack.push({ type, pos, len, topIndex });
  };
  const closeFrame = (type, pos, len) => {
    for (let k = stack.length - 1; k >= 0; k--) {
      if (stack[k].type !== type) continue;
      const frame = stack[k];
      stack.length = k;
      pairs.push({
        type,
        open: frame.pos, openLen: frame.len,
        close: pos, closeLen: len,
        depth: k, topIndex: frame.topIndex,
      });
      return true;
    }
    return false;
  };
  // 不占栈的成对符号（<> 标签、代码注释）：同样继承当前顶层序号与深度
  const immediate = (type, openPos, openLen, closePos, closeLen) => {
    const parent = stack[stack.length - 1];
    pairs.push({
      type,
      open: openPos, openLen,
      close: closePos, closeLen,
      depth: stack.length,
      topIndex: parent ? parent.topIndex : topSeq++,
    });
  };
  const sameLine = (from, to) => {
    const nl = src.indexOf("\n", from);
    return nl === -1 || nl >= to;
  };
  // 单个 $ 的启发式：同行情景 + 非空 + 有数学信号 或 定界符内侧「左右对称、至多一个空格」。
  // · 推荐写法是 `$x$`（内侧不留空格）；但用户明确要求容忍 `$ xxx $`（两侧各空一格）这种
  //   手写习惯，此时要把两个 $ 也配对染色。texmath 的 dollars 规则要求首尾非空白，所以
  //   这种写法本来就不会被渲染成公式、$ 会原样显示在正文里，配对着色认它不会改变渲染结果。
  // · 货币 `$5 and $10` 的内侧留白不对称（左 0 格 / 右 1 格），仍然拒绝，避免误染色。
  // · 只容忍一个空格（含制表符按 1 计），`$  x  $` 这类多空格写法不配——它对货币的
  //   保护更弱，且不符合用户描述的「空一个空格」。
  const dollarCloseOk = (openPos, closePos) => {
    if (!sameLine(openPos, closePos)) return false;
    const inner = src.slice(openPos + 1, closePos);
    if (!inner.trim() || inner.length > 400) return false;
    if (inner.indexOf("$") !== -1) return false;
    if (/[\\^_{}=]/.test(inner)) return true;
    const leadPad = /^[ \t]*/.exec(inner)[0].length;
    const trailPad = /[ \t]*$/.exec(inner)[0].length;
    return leadPad === trailPad && leadPad <= 1;
  };
  // 「此刻是否在公式里」：栈里存在公式定界符帧（$ $$ \( \[）即为真。
  // 单竖线只在公式内启用，这是它和括号最大的区别——普通文本里的 | 太多、语义太杂。
  const inMathContext = () => {
    for (let k = stack.length - 1; k >= 0; k--) {
      const type = stack[k].type;
      if (type === "dollar" || type === "ddollar" || type === "texround" || type === "texsquare") return true;
    }
    return false;
  };

  let i = 0;
  while (i < n) {
    const ch = src[i];
    // 反斜杠序列：\( \) \[ \] 是公式定界符；\{ \} 也成对（两个字符一起着色）；
    // \left \right / \bigl \bigr 等命令连同紧随的定界符算一个配对符号；
    // 其余 \command 跳过命令名（不参与配对）。
    if (ch === "\\") {
      if (!tex || formulaBlocked(i)) { i++; continue; }
      const nx = src[i + 1];
      if (nx === "\\") { i += 2; continue; }
      if (nx === "(") { openFrame("texround", i, 2); i += 2; continue; }
      if (nx === "[") { openFrame("texsquare", i, 2); i += 2; continue; }
      if (nx === ")") { closeFrame("texround", i, 2); i += 2; continue; }
      if (nx === "]") { closeFrame("texsquare", i, 2); i += 2; continue; }
      if (nx === "{") { openFrame("texcurly", i, 2); i += 2; continue; }
      if (nx === "}") { closeFrame("texcurly", i, 2); i += 2; continue; }
      // 范数 / 双竖线：\| 、\Vert 、\lVert 、\rVert。它们没有固定开闭写法，
      // 按栈顶判定（栈顶是同类型就闭合，否则开启），与 $ 的规则一致。
      const normLen = pairTexNormCmdLen(src, i);
      if (normLen) {
        const topNorm = stack[stack.length - 1];
        if (topNorm && topNorm.type === "texnorm") closeFrame("texnorm", i, normLen);
        else openFrame("texnorm", i, normLen);
        i += normLen;
        continue;
      }
      const sizeCmd = pairTexSizeCmdAt(src, i);
      if (sizeCmd) {
        const total = sizeCmd.len + pairTexDelimiterLen(src, i + sizeCmd.len);
        if (sizeCmd.open) openFrame("texdelim", i, total);
        else closeFrame("texdelim", i, total);
        i += total;
        continue;
      }
      i += 2;
      continue;
    }
    // 代码块注释 /* ... */
    if (ch === "/" && src[i + 1] === "*") {
      const close = src.indexOf("*/", i + 2);
      if (close !== -1) { immediate("comment", i, 2, close, 2); i = close + 2; continue; }
    }
    // HTML 注释 <!-- ... -->
    if (ch === "<" && src.startsWith("<!--", i)) {
      const close = src.indexOf("-->", i + 4);
      if (close !== -1) { immediate("comment", i, 4, close, 3); i = close + 3; continue; }
    }
    // $ / $$ 公式定界符
    if (ch === "$" && dollars && !formulaBlocked(i)) {
      const isDouble = src[i + 1] === "$";
      const type = isDouble ? "ddollar" : "dollar";
      const len = isDouble ? 2 : 1;
      const top = stack[stack.length - 1];
      if (top && top.type === type) {
        if (type === "dollar" && !dollarCloseOk(top.pos, i)) {
          stack.pop();
        } else {
          closeFrame(type, i, len);
        }
      } else {
        openFrame(type, i, len);
      }
      i += len;
      continue;
    }
    // <>：像标签/类型参数才配对（"<" 后紧跟非空白、">" 前紧邻非空白、不跨行）
    if (ch === "<") {
      const nx = src[i + 1];
      if (nx && !/\s/.test(nx) && nx !== "=" && nx !== "<") {
        openFrame("angle", i, 1);
        i++;
        continue;
      }
    }
    if (ch === ">" && i > 0 && !/\s/.test(src[i - 1])) {
      const top = stack[stack.length - 1];
      if (top && top.type === "angle") { closeFrame("angle", i, 1); i++; continue; }
    }
    // 双竖线 ∥（U+2225）：KaTeX 把 \| / \Vert / \lVert / \rVert 都渲染成这个字符，
    // 所以渲染侧消息里能看到的只有它——不认它，公式里的范数就永远没有配对色。
    // 与 $ 一样按「栈顶同类型即闭合」判定开闭，单个落单的 ∥ 不产出 pair。
    if (ch === PAIR_NORM_VISIBLE) {
      const top = stack[stack.length - 1];
      if (top && top.type === "texnorm") closeFrame("texnorm", i, 1);
      else openFrame("texnorm", i, 1);
      i += 1;
      continue;
    }
    // 单竖线：绝对值 / 取模（|x|、|\alpha|）。输入侧是 ASCII 的 |，渲染侧（KaTeX 之后）
    // 只剩 ∣(U+2223)。两条硬约束防止误配：
    //   ① 只在明确上下文启用（bars:"math" 要求栈里有公式帧；bars:"always" 只给 KaTeX 组）；
    //   ② 相邻两个竖线（|| 逻辑或、||x|| 的非标准写法）不产出「空配对」：
    //      作废前一个开符号，当前这个重新当开符号，这样 |x||y| 仍能各自成对。
    if (barsEnabled && (ch === "|" || ch === PAIR_BAR_VISIBLE) && (barsAlways || inMathContext())) {
      const topBar = stack[stack.length - 1];
      if (topBar && topBar.type === "bar") {
        if (i === topBar.pos + topBar.len) {
          stack.pop(); // 相邻：前一个作废，下面重新开
        } else {
          closeFrame("bar", i, 1);
          i += 1;
          continue;
        }
      }
      openFrame("bar", i, 1);
      i += 1;
      continue;
    }
    if (PAIR_ASCII_OPEN[ch]) { openFrame(PAIR_ASCII_OPEN[ch], i, 1); i++; continue; }
    if (PAIR_ASCII_CLOSE[ch]) { closeFrame(PAIR_ASCII_CLOSE[ch], i, 1); i++; continue; }
    if (fullwidth) {
      if (PAIR_FULLWIDTH_OPEN[ch]) { openFrame("fw:" + ch, i, 1); i++; continue; }
      if (PAIR_FULLWIDTH_CLOSE[ch]) { closeFrame("fw:" + PAIR_FULLWIDTH_CLOSE[ch], i, 1); i++; continue; }
    }
    i++;
  }
  return pairs;
}

function pairColorIndex(pair, count) {
  if (!(count > 0)) return 0;
  return ((pair.topIndex + pair.depth) % count + count) % count;
}

/* 输入栏 / 编辑弹窗的 mirror HTML：不透明字符原样转义，配对符号包 span。
   文本里的换行与制表符原样保留（外层用 white-space: pre-wrap + tab-size: 4）。 */
function renderPairHtml(text, scope) {
  const src = String(text == null ? "" : text);
  if (!src) return "";
  const palette = buildPairPalette(scope);
  if (!palette.length) return esc(src);
  if (src.length > PAIR_MIRROR_TEXT_LIMIT) return esc(src);
  const pairs = pairScan(src, { fullwidth: pairFullwidth(scope), bars: "math" });
  if (!pairs.length) return esc(src);
  const colors = new Int16Array(src.length).fill(-1);
  for (const pair of pairs) {
    const index = pairColorIndex(pair, palette.length);
    for (let k = pair.open; k < pair.open + pair.openLen && k < src.length; k++) colors[k] = index;
    for (let k = pair.close; k < pair.close + pair.closeLen && k < src.length; k++) colors[k] = index;
  }
  let out = "";
  let i = 0;
  while (i < src.length) {
    const index = colors[i];
    let j = i + 1;
    while (j < src.length && colors[j] === index) j++;
    const chunk = esc(src.slice(i, j));
    if (index >= 0) out += `<span class="pair-sym" style="color:var(--pair-color-${scope}-${index})">${chunk}</span>`;
    else out += chunk;
    i = j;
  }
  return out;
}

/* 渲染消息：区分两种作用域——
   · 块级元素：块内文本（含行内 strong/code 等）连续配对；跨块不配对；
   · .katex：公式内部单独配对（KaTeX 的隐藏 MathML 副本会被跳过）。
   行内公式不会打断外层块的分组：公式前后的普通文本仍属于同一个块组，
   所以 "(见 $x$ 的结论)" 这类括号仍能配对。 */
function pairKatexElement(node, root) {
  let el = node.parentElement;
  while (el && el !== root) {
    if (el.classList && el.classList.contains("katex")) return el;
    el = el.parentElement;
  }
  return null;
}

function pairBlockElement(node, root) {
  let el = node.parentElement;
  while (el && el !== root) {
    if (PAIR_BLOCK_TAGS.has(el.tagName)) return el;
    el = el.parentElement;
  }
  return root;
}

function pairSegAt(segs, pos) {
  let lo = 0, hi = segs.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const seg = segs[mid];
    if (pos < seg.start) hi = mid - 1;
    else if (pos >= seg.end) lo = mid + 1;
    else return seg;
  }
  return null;
}

/* 把一个定界符区间按文本节点切开，记到 byNode（相对节点偏移）。
   $$、<!-- 这类跨字符定界符可能跨节点，故按位置逐段映射。 */
function pairAddRange(byNode, segs, start, len, colorIndex) {
  let pos = start;
  const end = start + len;
  while (pos < end) {
    const seg = pairSegAt(segs, pos);
    if (!seg) return;
    const stop = Math.min(end, seg.end);
    let list = byNode.get(seg.node);
    if (!list) { list = []; byNode.set(seg.node, list); }
    list.push({ start: pos - seg.start, end: stop - seg.start, color: colorIndex });
    pos = stop;
  }
}

/* 在同一个文本节点内按「从后往前」拆分并包 span，避免偏移漂移。 */
function pairWrapNodeRanges(node, ranges, scope) {
  ranges.sort((a, b) => (b.start - a.start) || (b.end - a.end));
  const host = node;
  for (const range of ranges) {
    if (range.end <= range.start) continue;
    if (range.start >= host.length) continue;
    const target = host.splitText(range.start);
    target.splitText(range.end - range.start);
    const span = document.createElement("span");
    span.className = "pair-sym";
    span.style.color = "var(--pair-color-" + scope + "-" + range.color + ")";
    target.parentNode.insertBefore(span, target);
    span.appendChild(target);
  }
}

function pairColorizeDom(root, scope) {
  const palette = buildPairPalette(scope);
  if (!palette.length) return;
  const fullwidth = pairFullwidth(scope);
  const groups = [];
  const blockGroups = new Map();
  let lastBlock = null;
  let lastKatex = null;
  let katexGroup = null;
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let node = null;
  while ((node = walker.nextNode())) {
    const value = node.nodeValue;
    if (!value) continue;
    const parent = node.parentElement;
    if (!parent) continue;
    if (parent.closest(PAIR_DOM_SKIP_SELECTOR)) continue;
    const katexEl = pairKatexElement(node, root);
    let group;
    if (katexEl) {
      if (katexEl !== lastKatex) {
        katexGroup = { text: "", segs: [], codeRanges: [], dollars: true, tex: true, bars: "always" };
        groups.push(katexGroup);
        lastKatex = katexEl;
      }
      group = katexGroup;
    } else {
      lastKatex = null;
      katexGroup = null;
      const blockEl = pairBlockElement(node, root);
      if (blockEl !== lastBlock) {
        const isCode = blockEl.tagName === "PRE" || blockEl.tagName === "CODE";
        const created = { text: "", segs: [], codeRanges: [], dollars: !isCode, tex: !isCode, bars: false };
        groups.push(created);
        blockGroups.set(blockEl, created);
        lastBlock = blockEl;
      }
      group = blockGroups.get(blockEl);
    }
    if (!group) continue;
    const start = group.text.length;
    group.text += value;
    group.segs.push({ node, start, end: start + value.length });
    // 行内 <code>（不是整段 <pre> 代码块）里的 $ / \( 是字面量：只屏蔽「公式定界符」
    // 识别，括号仍照常配对——所以 "见 `code` 的结论)" 这类外层括号不会被切断。
    if (!katexEl && parent.closest("code") && !parent.closest("pre")) {
      group.codeRanges.push([start, start + value.length]);
    }
  }
  for (const group of groups) {
    let formulaMask = null;
    if (group.codeRanges && group.codeRanges.length) {
      formulaMask = new Uint8Array(group.text.length);
      for (const [from, to] of group.codeRanges) formulaMask.fill(1, from, to);
    }
    const pairs = pairScan(group.text, {
      fullwidth, dollars: group.dollars, tex: group.tex, formulaMask, bars: group.bars,
    });
    if (!pairs.length) continue;
    const byNode = new Map();
    for (const pair of pairs) {
      const index = pairColorIndex(pair, palette.length);
      pairAddRange(byNode, group.segs, pair.open, pair.openLen, index);
      pairAddRange(byNode, group.segs, pair.close, pair.closeLen, index);
    }
    for (const [textNode, ranges] of byNode) pairWrapNodeRanges(textNode, ranges, scope);
  }
}

/* 复用「历史 HTML 快照」时（切视图回来 / 外层重新挂载）用：先剥掉上次着色的
   .pair-sym span（还原纯文本），再按当前设置重新着色。这样设置变更后不会残留旧颜色，
   也不会因为快照是旧版本而整段没有颜色。 */
function pairStripDom(root) {
  if (!root || typeof root.querySelectorAll !== "function") return;
  const spans = root.querySelectorAll(".pair-sym");
  if (!spans.length) return;
  const parents = new Set();
  spans.forEach(span => {
    const parent = span.parentNode;
    if (!parent) return;
    while (span.firstChild) parent.insertBefore(span.firstChild, span);
    parent.removeChild(span);
    parents.add(parent);
  });
  // 合并被拆开来的相邻文本节点，避免碎片影响后续扫描。
  parents.forEach(parent => { try { parent.normalize(); } catch (e) { /* ignore */ } });
}

/* 大容器（历史 / 快照）的懒着色：不做任何「长度上限」跳过。
   · 首屏：同步只给视口附近（含 1200px 预取）的顶层消息块着色，先出颜色；
   · 其余块：定时器分批（每批 ~8ms）补齐，不阻塞输入与滚动；
   · 滚动/缩放：优先补当前可见块。
   最终所有块都会着色，只是着色时机分散，长历史不会因为「整篇太大」而整段无色。 */
const pairLazyState = new WeakMap();
const PAIR_LAZY_MARGIN = 1200;
const PAIR_LAZY_BATCH_MS = 8;

function pairLazyColorize(container, scope) {
  if (!container) return;
  const previous = pairLazyState.get(container);
  if (previous) { try { previous.destroy(); } catch (e) { /* ignore */ } }
  if (scope === "render" && !pairRenderEnabled()) return;
  if (!buildPairPalette(scope).length) return;
  // 容器还没挂进文档（临时节点）：退化为一次性着色。
  if (!container.isConnected) { pairColorizeDom(container, scope); return; }

  const pane = container.closest("#historyPane, .history-pane") || null;
  const pending = Array.from(container.children).filter(el => el && el.nodeType === 1);
  let destroyed = false;
  let timer = 0;
  let scrollTimer = 0;

  const takeVisible = () => {
    const rootRect = pane ? pane.getBoundingClientRect() : { top: 0, bottom: window.innerHeight || 0 };
    const top = rootRect.top - PAIR_LAZY_MARGIN;
    const bottom = rootRect.bottom + PAIR_LAZY_MARGIN;
    const picked = [];
    for (let i = pending.length - 1; i >= 0; i--) {
      const el = pending[i];
      if (!el.isConnected) { pending.splice(i, 1); continue; }
      const r = el.getBoundingClientRect();
      if (r.bottom < top || r.top > bottom) continue;
      pending.splice(i, 1);
      picked.unshift(el);
    }
    return picked;
  };
  const colorizeList = (list) => {
    for (const el of list) { if (el.isConnected) pairColorizeDom(el, scope); }
  };
  const drainBatch = () => {
    timer = 0;
    if (destroyed || !pending.length) return;
    const started = (typeof performance !== "undefined" ? performance.now() : Date.now());
    while (pending.length) {
      const el = pending.shift();
      if (el.isConnected) pairColorizeDom(el, scope);
      const now = (typeof performance !== "undefined" ? performance.now() : Date.now());
      if (now - started > PAIR_LAZY_BATCH_MS) break;
    }
    if (pending.length) scheduleBatch();
  };
  const scheduleBatch = () => {
    if (destroyed || timer) return;
    timer = setTimeout(drainBatch, 16);
  };
  const onScroll = () => {
    if (destroyed || scrollTimer) return;
    scrollTimer = setTimeout(() => {
      scrollTimer = 0;
      if (destroyed) return;
      colorizeList(takeVisible());
      if (pending.length) scheduleBatch();
    }, 16);
  };
  const destroy = () => {
    if (destroyed) return;
    destroyed = true;
    if (pane) pane.removeEventListener("scroll", onScroll);
    document.removeEventListener("scroll", onScroll, true);
    window.removeEventListener("resize", onScroll);
    if (timer) { clearTimeout(timer); timer = 0; }
    if (scrollTimer) { clearTimeout(scrollTimer); scrollTimer = 0; }
  };
  pairLazyState.set(container, { destroy });
  if (pane) pane.addEventListener("scroll", onScroll, { passive: true });
  // 捕获阶段兜住所有滚动容器（快照 / 参考列不一定命中上面的 pane）。
  document.addEventListener("scroll", onScroll, true);
  window.addEventListener("resize", onScroll);
  // 首屏先同步处理可见块（立即有颜色），剩余块交给分批。
  colorizeList(takeVisible());
  if (pending.length) scheduleBatch();
}

/* 历史 / 快照的统一入口：先插入未着色的 HTML，再挂懒着色。 */
function setHistoryHtml(el, markdown) {
  if (!el) return;
  el.innerHTML = renderMd(markdown, { lazy: true });
  pairLazyColorize(el, "render");
}

function pairRepairDom(root, scope) {
  if (!root) return;
  pairStripDom(root);
  pairLazyColorize(root, scope);
}

function pairRenderEnabled() {
  return !(settingsCache && settingsCache.render_pair_symbol_colors === false);
}

/* 渲染消息的 HTML 后处理入口：解成 DOM → 文本节点着色 → 序列化回 HTML。
   必须在 md / KaTeX 渲染之后调用；只改 color，不动文本与结构。 */
function colorizePairHtml(html, scope) {
  const source = String(html == null ? "" : html);
  if (!source) return source;
  if (scope === "render" && !pairRenderEnabled()) return source;
  if (!PAIR_HINT_RE.test(source)) return source;
  // 离线 Node 验证脚本会用一个极简的 document 桩加载渲染函数；没有真实 DOM 树时
  // 直接返回原 HTML（不改变渲染结果，也不让离线测试报错）。
  if (typeof document === "undefined" || typeof document.createElement !== "function"
      || typeof document.createTreeWalker !== "function") return source;
  const box = document.createElement("div");
  if (!box || typeof box.innerHTML !== "string") return source;
  box.innerHTML = source;
  pairColorizeDom(box, scope);
  return box.innerHTML;
}

/* 新增颜色池条目时用的随机色（不与现有条目重复；仅 UI 用途，后端无分配逻辑）。 */
function pairRandomColor(used) {
  const seen = new Set((used || []).map(color => String(color).toLowerCase()));
  for (let i = 0; i < 120; i++) {
    const hue = Math.floor(Math.random() * 360);
    const sat = 58 + Math.floor(Math.random() * 22);
    const light = 36 + Math.floor(Math.random() * 16);
    const color = browserHslToHex(hue / 360, sat / 100, light / 100);
    if (!seen.has(color)) return color;
  }
  return PAIR_DEFAULT_PALETTE[0];
}

const PAIR_MIRROR_COMPARE_LIMIT = 60000; // 超过此长度不再逐次做「彩色/纯文本等高」量测，直接纯文本镜像

function pairHighlightSize(textarea) {
  let borderX = 0, borderY = 0;
  try {
    const cs = getComputedStyle(textarea);
    borderX = (parseFloat(cs.borderLeftWidth) || 0) + (parseFloat(cs.borderRightWidth) || 0);
    borderY = (parseFloat(cs.borderTopWidth) || 0) + (parseFloat(cs.borderBottomWidth) || 0);
  } catch (e) { /* ignore */ }
  // clientWidth 已扣掉滚动条与边框；加回边框后正好等于「文本内容 + padding + 边框」，
  // 与镜像层（box-sizing: border-box、同样的 border/padding）逐像素对齐。
  return { width: textarea.clientWidth + borderX, height: textarea.clientHeight + borderY };
}

/* 填充镜像内容。彩色 span 在极少数折行边界会让行数比 textarea 多一行（Chromium 对
   inline 元素边界的折行处理差异），所以这里用「彩色 / 纯文本等高」做校验：
   两者内容高度不一致时自动退化为纯文本镜像——宁可这一帧不着色，也绝不与光标错位。 */
function pairApplyMirrorContent(textarea, highlight, value, scope) {
  // 仅当内容以换行结尾时补一个零宽空格：pre-wrap 容器才会画出最后那一行，
  // 与 textarea 的光标行保持一致；普通文本末尾不补，避免零宽字符参与折行。
  const tail = value.endsWith("\n") ? "\u200b" : "";
  const plain = esc(value) + tail;
  let chosen = plain;
  if (value.length <= PAIR_MIRROR_COMPARE_LIMIT) {
    const colored = renderPairHtml(value, scope) + tail;
    if (colored !== plain) {
      const previousHeight = highlight.style.height;
      highlight.style.height = "auto";
      highlight.innerHTML = colored;
      const coloredHeight = highlight.offsetHeight;
      highlight.innerHTML = plain;
      const plainHeight = highlight.offsetHeight;
      highlight.style.height = previousHeight;
      if (Math.abs(coloredHeight - plainHeight) <= 1) chosen = colored;
    }
  }
  highlight.innerHTML = chosen;
  return chosen !== plain;
}

/* 输入栏 mirror 同步：彩色层贴在透明 textarea 下面，几何 / 滚动逐像素跟随。
   textarea 自己的文字设为透明、caret 保持可见；输入法组合期间由 .ime-composing
   回退到原生显示（见 setupMsgHighlight 与 app.css），否则中文组合串不可见。 */
function syncMsgHighlight() {
  const editor = $("#msgEditor");
  const input = $("#msgInput");
  const highlight = $("#msgInputHighlight");
  if (!editor || !input || !highlight) return;
  const size = pairHighlightSize(input);
  highlight.style.width = size.width + "px";
  highlight.style.left = input.offsetLeft + "px";
  highlight.style.top = input.offsetTop + "px";
  pairApplyMirrorContent(input, highlight, input.value, "input");
  highlight.style.height = size.height + "px";
  highlight.scrollTop = input.scrollTop;
  highlight.scrollLeft = input.scrollLeft;
  editor.classList.add("hl-ready");
}

function syncMsgHighlightScroll() {
  const input = $("#msgInput");
  const highlight = $("#msgInputHighlight");
  if (!input || !highlight) return;
  highlight.scrollTop = input.scrollTop;
  highlight.scrollLeft = input.scrollLeft;
}

function setupMsgHighlight() {
  const editor = $("#msgEditor");
  const input = $("#msgInput");
  if (!editor || !input || input._msgHighlightBound) return;
  input._msgHighlightBound = true;
  input.addEventListener("input", syncMsgHighlight);
  input.addEventListener("scroll", syncMsgHighlightScroll);
  input.addEventListener("compositionstart", () => editor.classList.add("ime-composing"));
  input.addEventListener("compositionend", () => {
    editor.classList.remove("ime-composing");
    syncMsgHighlight();
  });
  // 输入栏高度随窗口/布局变化；ResizeObserver 保证 mirror 的宽高与 textarea 一致。
  if (window.ResizeObserver) {
    const observer = new ResizeObserver(() => syncMsgHighlight());
    observer.observe(input);
    input._msgHighlightObserver = observer;
  }
  syncMsgHighlight();
}

/* 编辑弹窗的 mirror：与消息输入栏同一套思路，作用域是弹窗内的 textarea。 */
function setupEditPopupHighlight(popup, textarea) {
  const editor = popup.querySelector(".edit-popup-editor");
  const highlight = popup.querySelector(".edit-highlight");
  if (!editor || !highlight || !textarea) return;
  const sync = () => {
    const size = pairHighlightSize(textarea);
    highlight.style.width = size.width + "px";
    highlight.style.left = textarea.offsetLeft + "px";
    highlight.style.top = textarea.offsetTop + "px";
    pairApplyMirrorContent(textarea, highlight, textarea.value, "input");
    highlight.style.height = size.height + "px";
    highlight.scrollTop = textarea.scrollTop;
    highlight.scrollLeft = textarea.scrollLeft;
    editor.classList.add("hl-ready");
  };
  const syncScroll = () => {
    highlight.scrollTop = textarea.scrollTop;
    highlight.scrollLeft = textarea.scrollLeft;
  };
  textarea.addEventListener("input", sync);
  textarea.addEventListener("scroll", syncScroll);
  textarea.addEventListener("compositionstart", () => editor.classList.add("ime-composing"));
  textarea.addEventListener("compositionend", () => {
    editor.classList.remove("ime-composing");
    sync();
  });
  if (window.ResizeObserver) {
    const observer = new ResizeObserver(() => sync());
    observer.observe(textarea);
    popup._hlObserver = observer;
  }
  sync();
}

/* ===== md 渲染颜色（标题 / 列表符号 / 加粗 / 引用 / 表格边框 / 公式） =====
   与「字体颜色设置」同一套范式：纯 localStorage 显示偏好，有自定义才写 CSS 变量；
   未设置时 CSS 回退到现有主题色，观感与改动前完全一致。 */
const MD_COLOR_FIELDS = [
  { key: "md-color-heading", css: "--md-h-color", def: "#1f2328" },
  { key: "md-color-bullet", css: "--md-bullet-color", def: "#1f2328" },
  { key: "md-color-bold", css: "--md-bold-color", def: "#1f2328" },
  { key: "md-color-quote", css: "--md-quote-color", def: "#59636e" },
  { key: "md-color-table-border", css: "--md-table-border", def: "#d1d9e0" },
  { key: "md-color-inline-math", css: "--md-inline-math-color", def: "#1f2328" },
  { key: "md-color-display-math", css: "--md-display-math-color", def: "#1f2328" },
];
function applyMdColors() {
  const root = document.documentElement;
  for (const field of MD_COLOR_FIELDS) {
    const value = normalizePairColor(localStorage.getItem(field.key), null);
    if (value) root.style.setProperty(field.css, value);
    else root.style.removeProperty(field.css);
  }
}

function renderMd(text, opts) {
  const t = guardRawTextTags(text);
  if (!md) return esc(t);
  let html;
  if (aggressiveMathEnabled()) html = md.render(autodetectMath(t, true));
  else if (bareMathEnabled()) html = md.render(autodetectMath(t, false));
  else html = md.render(t);
  // 历史 / 快照 / 子图历史里的用户消息也要渲染公式（纯文本语义不变，只换公式片段）
  const rendered = applyUserMathToHistoryHtml(html);
  // 配对符号着色必须放在最后：公式与 markdown 都已渲染完成，不会把 $$ / 代码围栏误判成括号。
  // lazy：大容器由调用方（setHistoryHtml）插入 DOM 后再按可见块着色。
  if (opts && opts.lazy) return rendered;
  return colorizePairHtml(rendered, "render");
}

/* ================= 状态 ================= */
const S = { view: "agents", agentId: null, agentName: null, threadId: null, snapshotId: null, snapshotFromDeleted: false, editingDefault: false };
const app = $("#app");
let ws = null;
let isRunning = false;
let statusMode = "idle";
let currentReplyEl = null;
let editorDirty = false;
let settingsCache = null;
let pgConnMode = "split";
let pinned = localStorage.getItem("pin-follow") === "1";

/* ================= 分屏 / 附着参考会话（本机偏好 + 视图状态） =================
   设计要点：
   · 附着关系按「主会话」落盘（localStorage → ui_prefs_bridge 镜像到后端），
     所以返回会话、关闭窗口、退出托盘后再打开同一个会话，参考会话仍在；
   · 分屏比例、分屏下的图钉位置/跟随状态、消息目录尺寸、编辑框尺寸都单独落盘，
     不与单会话参数共享；
   · 两个会话都可以正在流式输出（多实例会话本来就支持），参考列的 SessionStream
     与主会话一样常驻、可回放；只是输入/发送仍然只属于主会话。 */
const CHAT_ATTACH_KEY = "chat-ref-attach";
const CHAT_SPLIT_RATIO_KEY = "split-ratio";
const SPLIT_PIN_POS_KEY = "split-pin-pos";
const SPLIT_PIN_FOLLOW_KEY = "split-pin-follow";
const SPLIT_MSG_DRAWER_KEY = "split-msg-drawer-geom";
const SPLIT_EDIT_POPUP_KEY = "split-edit-popup-size";
const CHAT_SCROLL_KEY = "chat-scroll-anchors";
const ATTACH_PICKER_HIDDEN_AGENTS_KEY = "attach-picker-show-hidden-agents";
const ATTACH_PICKER_HIDDEN_THREADS_KEY = "attach-picker-show-hidden-threads";
const SPLIT_MIN_RATIO = 0.2;
const SPLIT_MAX_RATIO = 0.8;
// 单会话「调整会话宽度」：左右边界按「前端窗口大小」分别落盘，
// 键采用 `${innerWidth}x${innerHeight}`，值为相对 chatBody 宽度的比例 {l, r}。
// 用户每进入一次调整模式并退出，就按当时的窗口大小写一条，不对所有可能尺寸预生成。
const CHAT_WIDTH_ADJUST_KEY = "chat-width-adjust";
const CHAT_WIDTH_ADJUST_MAX_KEYS = 120;

let chatViewSeq = 0;
let activeChatStreams = [];
let chatScrollFlushHandlers = [];
let chatHoverSide = "main";
// 分屏视图里新开的浮层使用独立的 modal-geom 命名空间（"split:<原key>"），
// 与非分屏模式的位置/尺寸互不影响；列内 scoped 浮层自己带 split: 前缀，不再二次加。
let modalGeomScope = "";
function modalGeomKey(key) {
  if (!modalGeomScope || !key) return key;
  const text = String(key);
  if (text.startsWith("split:")) return text;
  return `${modalGeomScope}:${text}`;
}
// 分屏时由 renderChatView 写入：{ main: { rootEl, paneEl, historyEl }, ref: {...} }
// Ctrl+F 用它把查找范围限制在「鼠标所在的那一列」，查找栏也挂在该列内部。
let chatSplitScopes = null;
// 单会话「调整会话宽度」控制器（分屏时不创建）。切视图/重建前必须 dispose，
// 否则 window/document 监听与两条拖动线会残留。
let chatWidthCtl = null;

function loadJsonPref(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    if (raw == null) return fallback;
    const v = JSON.parse(raw);
    return v == null ? fallback : v;
  } catch (e) { return fallback; }
}
function saveJsonPref(key, value) {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch (e) { /* ignore */ }
}
// 关键状态（附着关系 / 分栏比例）立即写一次后端，不依赖 ui_prefs_bridge 的 250ms
// 防抖：用户选完参考会话马上关窗口/退出托盘时也要能落盘。
function syncUiPrefNow(key) {
  try {
    const value = localStorage.getItem(key);
    fetch("/api/ui-prefs", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ updates: { [key]: value } }),
      keepalive: true,
    }).catch(() => { /* 离线时 localStorage 仍有值 */ });
  } catch (e) { /* ignore */ }
}
function attachMap() {
  const v = loadJsonPref(CHAT_ATTACH_KEY, {});
  return (v && typeof v === "object") ? v : {};
}
function getAttachFor(agentId, threadId) {
  const v = attachMap()[sessionKeyOf(agentId, threadId)];
  return (v && v.agentId && v.threadId)
    ? { agentId: String(v.agentId), threadId: String(v.threadId), agentName: String(v.agentName || "") }
    : null;
}
function setAttachFor(agentId, threadId, target) {
  const map = attachMap();
  map[sessionKeyOf(agentId, threadId)] = {
    agentId: String(target.agentId),
    threadId: String(target.threadId),
    agentName: String(target.agentName || ""),
  };
  saveJsonPref(CHAT_ATTACH_KEY, map);
  syncUiPrefNow(CHAT_ATTACH_KEY);
}
function clearAttachFor(agentId, threadId) {
  const map = attachMap();
  const key = sessionKeyOf(agentId, threadId);
  if (!(key in map)) return;
  delete map[key];
  saveJsonPref(CHAT_ATTACH_KEY, map);
  syncUiPrefNow(CHAT_ATTACH_KEY);
}
function splitRatio() {
  const v = parseFloat(localStorage.getItem(CHAT_SPLIT_RATIO_KEY));
  if (!isFinite(v)) return 0.5;
  return Math.min(SPLIT_MAX_RATIO, Math.max(SPLIT_MIN_RATIO, v));
}
function saveSplitRatio(v) {
  try { localStorage.setItem(CHAT_SPLIT_RATIO_KEY, String(v)); } catch (e) { /* ignore */ }
  syncUiPrefNow(CHAT_SPLIT_RATIO_KEY);
}
/* 会话宽度调整（单会话）：
   - 每个「窗口大小」单独一条，键为 `${innerWidth}x${innerHeight}`；
   - 值 { l, r } 是左右收进量占 chatBody 宽度的比例（0~1），读取时按当前宽度换算；
   - 只影响历史/流式渲染区（#historyPane）的左右边界与输入栏（#inputPane）的左边界，
     顶部按钮栏（.chat-head）与顶栏（.topbar）不参与。 */
function chatWidthWindowKey() {
  return `${Math.round(window.innerWidth)}x${Math.round(window.innerHeight)}`;
}
function chatWidthAdjustMap() {
  const v = loadJsonPref(CHAT_WIDTH_ADJUST_KEY, {});
  return (v && typeof v === "object" && !Array.isArray(v)) ? v : {};
}
function readChatWidthAdjustForWindow() {
  const entry = chatWidthAdjustMap()[chatWidthWindowKey()];
  if (!entry || typeof entry !== "object") return null;
  const l = Number(entry.l), r = Number(entry.r);
  if (!isFinite(l) || !isFinite(r)) return null;
  return { l: Math.min(1, Math.max(0, l)), r: Math.min(1, Math.max(0, r)) };
}
function saveChatWidthAdjustForWindow(leftRatio, rightRatio) {
  const map = chatWidthAdjustMap();
  const clean = (v) => Math.round(Math.min(1, Math.max(0, Number(v) || 0)) * 10000) / 10000;
  map[chatWidthWindowKey()] = { l: clean(leftRatio), r: clean(rightRatio), ts: Date.now() };
  // 同一窗口大小的记录会覆盖；不同窗口大小各存一条，超出上限时淘汰最旧的。
  const keys = Object.keys(map);
  if (keys.length > CHAT_WIDTH_ADJUST_MAX_KEYS) {
    keys.sort((a, b) => ((map[a] && map[a].ts) || 0) - ((map[b] && map[b].ts) || 0));
    keys.slice(0, keys.length - CHAT_WIDTH_ADJUST_MAX_KEYS).forEach((k) => { delete map[k]; });
  }
  saveJsonPref(CHAT_WIDTH_ADJUST_KEY, map);
  syncUiPrefNow(CHAT_WIDTH_ADJUST_KEY);
}
function readSplitPinPos(side) {
  const m = loadJsonPref(SPLIT_PIN_POS_KEY, {});
  return (m && typeof m === "object" && m[side] && typeof m[side] === "object") ? m[side] : null;
}
function saveSplitPinPos(side, pos) {
  const m = loadJsonPref(SPLIT_PIN_POS_KEY, {});
  m[side] = pos;
  saveJsonPref(SPLIT_PIN_POS_KEY, m);
}
function readSplitPinFollow(side) {
  const m = loadJsonPref(SPLIT_PIN_FOLLOW_KEY, {});
  return !!(m && typeof m === "object" && m[side]);
}
function saveSplitPinFollow(side, on) {
  const m = loadJsonPref(SPLIT_PIN_FOLLOW_KEY, {});
  m[side] = !!on;
  saveJsonPref(SPLIT_PIN_FOLLOW_KEY, m);
}
function readChatScrollAnchor(agentId, threadId) {
  const m = loadJsonPref(CHAT_SCROLL_KEY, {});
  const a = m && m[sessionKeyOf(agentId, threadId)];
  return (a && typeof a === "object") ? a : null;
}
function writeChatScrollAnchor(agentId, threadId, pane) {
  if (!pane || !pane.isConnected) return;
  let anchor;
  try { anchor = capturePaneAnchor(pane); } catch (e) { return; }
  const map = loadJsonPref(CHAT_SCROLL_KEY, {});
  const key = sessionKeyOf(agentId, threadId);
  map[key] = Object.assign({}, anchor, { ts: Date.now() });
  // 限制条目数量，避免长期使用后 localStorage/后端偏好文件无限膨胀
  const keys = Object.keys(map);
  if (keys.length > 300) {
    keys.sort((a, b) => (map[a].ts || 0) - (map[b].ts || 0));
    keys.slice(0, keys.length - 300).forEach((k) => { delete map[k]; });
  }
  saveJsonPref(CHAT_SCROLL_KEY, map);
}
function bindChatScrollPersistence(pane, agentId, threadId) {
  if (!pane) return () => {};
  let timer = null;
  const flush = () => {
    if (timer) { clearTimeout(timer); timer = null; }
    writeChatScrollAnchor(agentId, threadId, pane);
  };
  pane.addEventListener("scroll", () => {
    if (timer) return;
    timer = setTimeout(() => { timer = null; writeChatScrollAnchor(agentId, threadId, pane); }, 250);
  }, { passive: true });
  chatScrollFlushHandlers.push(flush);
  return flush;
}
function flushChatScrollAnchors() {
  chatScrollFlushHandlers.forEach((fn) => { try { fn(); } catch (e) { /* ignore */ } });
  chatScrollFlushHandlers = [];
}

/* 图钉（跟随最新输出）：单会话 / 分屏左右列各绑一个实例。
   · 位置按「占所在列可移动范围的比例」落盘，拖动分隔线/窗口缩放后仍在同一相对位置；
   · 分屏模式下左右列各自一份（split-pin-pos / split-pin-follow），不动单会话的 pin-pos。 */
function bindChatPin(opts) {
  const pinBtn = opts.pinBtn;
  const boundsEl = opts.boundsEl;
  const side = opts.side || null;
  const paneEl = opts.paneEl || (() => boundsEl.querySelector(".history-pane"));
  if (!pinBtn || !boundsEl) return { reposition: () => {}, isPinned: () => false };
  const DEFAULT_W = 34, DEFAULT_H = 34;
  const readPos = () => side ? readSplitPinPos(side) : loadJsonPref("pin-pos", null);
  const storePos = (ratio) => {
    if (side) saveSplitPinPos(side, ratio);
    else saveJsonPref("pin-pos", ratio);
  };
  let pinnedState = !!opts.initialPinned;
  let customPos = null;
  let dragged = false;

  // 可选「内缩量」：单会话开启「调整会话宽度」后，图钉也只在渲染区内活动，
  // 不飘到左右留白里；分屏不传（返回 0），行为与原来一致。
  const insetOf = () => {
    if (typeof opts.inset !== "function") return { left: 0, right: 0 };
    try {
      const v = opts.inset() || {};
      return { left: Math.max(0, Number(v.left) || 0), right: Math.max(0, Number(v.right) || 0) };
    } catch (e) { return { left: 0, right: 0 }; }
  };
  const maxLeft = () => {
    const ins = insetOf();
    return Math.max(0, boundsEl.clientWidth - ins.left - ins.right - (pinBtn.offsetWidth || DEFAULT_W));
  };
  const maxTop = () => Math.max(0, boundsEl.clientHeight - (pinBtn.offsetHeight || DEFAULT_H));
  const clamp = (v, lo, hi) => Math.min(Math.max(v, lo), Math.max(lo, hi));
  const posFromRatio = (r) => ({
    left: Math.round(insetOf().left + clamp(+r.rx || 0, 0, 1) * maxLeft()),
    top: Math.round(clamp(+r.ry || 0, 0, 1) * maxTop()),
  });
  const ratioFromPos = (pos) => ({
    rx: maxLeft() ? clamp((pos.left - insetOf().left) / maxLeft(), 0, 1) : 0,
    ry: maxTop() ? clamp(pos.top / maxTop(), 0, 1) : 0,
  });
  const defaultPos = () => {
    const bw = pinBtn.offsetWidth || DEFAULT_W, bh = pinBtn.offsetHeight || DEFAULT_H;
    const ins = insetOf();
    const inset = (typeof opts.bottomInset === "function") ? (opts.bottomInset() || 0) : 0;
    return {
      left: Math.max(ins.left, boundsEl.clientWidth - ins.right - bw - 28),
      top: Math.max(0, boundsEl.clientHeight - inset - bh - 24),
    };
  };
  const apply = (pos) => {
    pinBtn.style.left = Math.round(pos.left) + "px";
    pinBtn.style.top = Math.round(pos.top) + "px";
    pinBtn.style.right = "auto";
    pinBtn.style.bottom = "auto";
  };
  const clampPos = (pos) => ({
    left: clamp(pos.left, insetOf().left, insetOf().left + maxLeft()),
    top: clamp(pos.top, 0, maxTop()),
  });
  const updateActive = () => { pinBtn.classList.toggle("active", pinnedState); };
  const reposition = () => {
    if (!pinBtn.isConnected) return;
    if (customPos) apply(posFromRatio(customPos));
    else apply(clampPos(defaultPos()));
  };
  const stored = readPos();
  if (stored && typeof stored.rx === "number") {
    customPos = stored;
    apply(posFromRatio(stored));
  } else if (stored && typeof stored.left === "number") {
    // 兼容旧格式（绝对像素）：换算成比例后按当前列尺寸放置
    customPos = ratioFromPos(stored);
    apply(posFromRatio(customPos));
  } else {
    apply(clampPos(defaultPos()));
  }
  updateActive();

  pinBtn.onclick = () => {
    if (dragged) { dragged = false; return; }
    pinnedState = !pinnedState;
    if (side) saveSplitPinFollow(side, pinnedState);
    else { try { localStorage.setItem("pin-follow", pinnedState ? "1" : "0"); } catch (e) {} }
    updateActive();
    if (opts.onToggle) opts.onToggle(pinnedState);
    if (pinnedState) {
      const pane = typeof paneEl === "function" ? paneEl() : paneEl;
      if (pane) pane.scrollTop = pane.scrollHeight;
    }
  };

  let dragState = null;
  pinBtn.addEventListener("mousedown", (e) => {
    if (e.button != null && e.button !== 0) return;
    dragState = { x: e.clientX, y: e.clientY, left: pinBtn.offsetLeft, top: pinBtn.offsetTop };
    dragged = false;
    e.preventDefault();
  });
  window.addEventListener("mousemove", (e) => {
    if (!dragState) return;
    const dx = e.clientX - dragState.x, dy = e.clientY - dragState.y;
    if (!dragged && (Math.abs(dx) > 3 || Math.abs(dy) > 3)) dragged = true;
    if (!dragged) return;
    pinBtn.style.left = clamp(dragState.left + dx, insetOf().left, insetOf().left + maxLeft()) + "px";
    pinBtn.style.top = clamp(dragState.top + dy, 0, maxTop()) + "px";
  });
  window.addEventListener("mouseup", () => {
    if (!dragState) return;
    if (dragged) {
      customPos = ratioFromPos({ left: pinBtn.offsetLeft, top: pinBtn.offsetTop });
      storePos(customPos);
    }
    dragState = null;
  });
  window.addEventListener("resize", () => { if (pinBtn.isConnected) reposition(); });
  return {
    reposition,
    isPinned: () => pinnedState,
    setPinned: (v) => { pinnedState = !!v; updateActive(); },
  };
}

/* ================= 会话宽度调整（单会话） =================
   需求：宽屏下 md 里的居中内容离两侧文本太远，读起来累。单会话时允许用一个模式
   把「历史/流式渲染区」整体收窄：
   - 左侧竖线：从渲染区顶部一直延伸到输入栏底部，拖动它同时改渲染区与输入栏的左边界
     （两者始终对齐）；
   - 右侧竖线：只在渲染区高度内，拖动它把渲染区右边界向内收（输入栏右侧固定占满窗口）；
   - 顶部按钮栏（.chat-head / .topbar）完全不参与；
   - 附着参考会话（分屏）时不生效（渲染层不创建控制器、按钮也不显示）。
   落盘按「窗口大小」各存一套（见 saveChatWidthAdjustForWindow），每次退出调整模式
   按当时的窗口大小写一次。 */
function initChatWidthAdjust(opts) {
  const chatBody = opts.chatBody;
  const historyPane = opts.historyPane;
  const inputPane = opts.inputPane;
  if (!chatBody || !historyPane || !inputPane) return null;

  let adjusting = false;
  let disposed = false;
  let leftPx = 0;
  let rightPx = 0;
  let leftRatio = 0;
  let rightRatio = 0;
  let raf = 0;
  let ro = null;
  // 窗口尺寸停止变化多久后应用（见 onResize）：拖窗口动画的每帧都应用，会在若干
  // 「存过记录的尺寸」之间反复收窄 / 放开，看起来是连续跳，而且每帧都要做一次锚点采集。
  let resizeTimer = 0;
  const RESIZE_SETTLE_MS = 140;
  // 方向三（resize 停止后再应用）的短路开关（ID141）：置 false 时回到「每帧应用」，
  // 只保留方向二（阅读位置不变量）。实测「延迟应用」会留下可见残影，先短路方向三做对照；
  // 恢复方向三只需把这里改回 true。
  const RESIZE_DEFER_APPLY = false;
  // 是否已经写过一次宽度样式：首帧必须写一次，之后「像素没变」就整段跳过（拖动时 pointermove 很密）。
  let applied = false;

  const leftHandle = document.createElement("div");
  leftHandle.className = "chat-width-handle chat-width-handle-left";
  leftHandle.id = "chatWidthHandleLeft";
  leftHandle.title = t("拖动调整会话渲染区与输入栏的左边界");
  const rightHandle = document.createElement("div");
  rightHandle.className = "chat-width-handle chat-width-handle-right";
  rightHandle.id = "chatWidthHandleRight";
  rightHandle.title = t("拖动调整会话渲染区的右边界");
  // 突出把手：跨在边界上、比细线更醒目的抓手。满距时外侧被窗口裁掉，
  // 内侧仍留约 14px，用户不用把鼠标怼到系统窗口边框上也能抓住并拉出来。
  const leftGrip = document.createElement("div");
  leftGrip.className = "chat-width-grip chat-width-grip-left";
  leftGrip.id = "chatWidthGripLeft";
  leftGrip.title = t("拖动调整会话渲染区与输入栏的左边界");
  const rightGrip = document.createElement("div");
  rightGrip.className = "chat-width-grip chat-width-grip-right";
  rightGrip.id = "chatWidthGripRight";
  rightGrip.title = t("拖动调整会话渲染区的右边界");
  chatBody.appendChild(leftHandle);
  chatBody.appendChild(rightHandle);
  chatBody.appendChild(leftGrip);
  chatBody.appendChild(rightGrip);

  const gutterEl = () => chatBody.querySelector(".gutter.gutter-vertical");
  // 原始左右内边距：右边界靠 padding-right 内缩，元素右缘（以及滚动条、图钉）保持不动。
  const basePadLeft = (() => {
    const v = parseFloat(getComputedStyle(historyPane).paddingLeft);
    return isFinite(v) ? v : 22;
  })();
  const basePadRight = (() => {
    const v = parseFloat(getComputedStyle(historyPane).paddingRight);
    return isFinite(v) ? v : 22;
  })();
  // 顶部内边距：只用于把「字符级锚点」的命中点挪进内容区（见 captureReadingFast）。
  const basePadTop = (() => {
    const v = parseFloat(getComputedStyle(historyPane).paddingTop);
    return isFinite(v) ? v : 18;
  })();
  const scrollbarWidth = () => Math.max(0, historyPane.offsetWidth - historyPane.clientWidth);
  // 最小渲染宽度 = 整个宽度的 5%（不允许收窄到 5% 以下；给两侧突出把手留空间）。
  const minPaneWidth = () => {
    const w = chatBody.clientWidth || 0;
    return Math.max(1, Math.round(w * 0.05));
  };
  const insetAvail = () => {
    const w = chatBody.clientWidth || 0;
    // 内容宽度 = w - leftPx - 滚动条 - 左内边距 - 右内边距 - rightPx，故可分配的总收窄量要扣掉两侧内边距。
    return Math.max(0, w - scrollbarWidth() - basePadLeft - basePadRight - minPaneWidth());
  };
  // 渲染内容右缘（右线 / 右把手所在位置）：扣掉滚动条与右内边距。
  const contentRightPx = () => {
    const w = chatBody.clientWidth || 0;
    return Math.max(0, w - scrollbarWidth() - basePadRight - rightPx);
  };
  const clampInsets = (l, r) => {
    const avail = insetAvail();
    let L = Math.max(0, Math.min(Number(l) || 0, avail));
    let R = Math.max(0, Math.min(Number(r) || 0, Math.max(0, avail - L)));
    L = Math.max(0, Math.min(L, Math.max(0, avail - R)));
    return { l: L, r: R };
  };
  const layoutHandles = () => {
    if (disposed) return;
    const w = chatBody.clientWidth || 0;
    const cr = contentRightPx();
    // 细线：中心对齐边界；左边界贴窗口左缘时仍有 7px 露在窗口内。
    leftHandle.style.left = Math.round(leftPx - 7) + "px";
    rightHandle.style.left = Math.round(cr - 7) + "px";
    rightHandle.style.height = Math.max(0, historyPane.offsetHeight) + "px";
    // 把手宽 44px，中心与边界线严格对齐（对称）：
    // 满距时外侧一半被窗口裁掉，内侧仍有 22px 可抓；拉窄后跨在边界上，视觉上明显凸出。
    const gripTop = Math.max(8, Math.round(historyPane.offsetHeight / 2 - 46));
    leftGrip.style.left = Math.round(leftPx - 22) + "px";
    leftGrip.style.top = gripTop + "px";
    rightGrip.style.left = Math.round(cr - 22) + "px";
    rightGrip.style.top = gripTop + "px";
  };
  /* 宽度变化时的「阅读位置不变量」（ID140）：宽度一改整篇就重新折行，而 scrollTop
     只是像素滚距，所以必须自己把阅读位置拉回来。两档精度，都复用现成工具，不新造锚点：
       - 低频（resize 结束后应用 / enter / 初始化）：capturePaneAnchor + restorePaneAnchor，
         「视口第一行」语义锚点，自带 atBottom（贴底就仍贴底），精确到行，
         代价是 O(文本节点数)；
       - 高频（拖把手时 pointermove 很密）：captureZoomAnchor / restoreZoomAnchor，
         一次命中测试（O(1)，不遍历 DOM），贴底判定自己算（与图钉同一 48px 语义）。
     采集必须在写样式之前、恢复在写样式之后，中间不能插入任何异步。 */
  const captureReading = () => capturePaneAnchor(historyPane);
  const restoreReading = (anchor) => restorePaneAnchor(historyPane, anchor);
  /* 字符级锚点（廉价）：在几个候选点里挑第一个「真正拿到文本节点 Range」的。
     固定一个偏移点不保险——调整模式下面板左缘被拖动细线覆盖，而消息块自带
     border-left + padding-left 缩进，命中点落在这段空白里时 caretRangeFromPoint
     会返回元素级锚点（beforeTop === afterTop，补偿恒为 0）。
     最多 4 次命中测试，仍是 O(1)；全都没拿到文本就返回 null（不补偿，好过乱跳）。 */
  const captureCharAnchor = () => {
    const rect = historyPane.getBoundingClientRect();
    if (rect.height < 8) return null;
    const pts = [
      [1, 1],                                          // 面板左上角内侧：非调整模式下浏览器吸附到第一行文字
      [basePadLeft + 6, basePadTop + 6],               // 调整模式：避开覆盖在面板左缘的拖动细线
      [basePadLeft + 24, basePadTop + 8],              // 再往右：跳过消息块的 border + padding 缩进
      [Math.round(rect.width / 2), basePadTop + 8],    // 兜底：水平中线
    ];
    for (let i = 0; i < pts.length; i++) {
      const a = captureZoomAnchor(pts[i][0], pts[i][1]);
      if (a && a.range) return a;
    }
    return null;
  };
  const captureReadingFast = () => {
    const atBottom = historyPane.scrollHeight - historyPane.scrollTop - historyPane.clientHeight < 48;
    if (atBottom) return { atBottom: true, anchor: null };
    return { atBottom: false, anchor: captureCharAnchor() };
  };
  const restoreReadingFast = (reading) => {
    if (!reading || disposed || !historyPane.isConnected) return;
    if (reading.atBottom) { historyPane.scrollTop = historyPane.scrollHeight; return; }
    restoreZoomAnchor(reading.anchor);
  };
  const apply = (l, r, fast) => {
    if (disposed) return;
    const c = clampInsets(l, r);
    const nextLeft = Math.round(c.l);
    const nextRight = Math.round(c.r);
    // 像素没变就什么都不用做：拖动把手时 pointermove 很密，避免无意义的重排与锚点采集。
    if (applied && nextLeft === leftPx && nextRight === rightPx) { layoutHandles(); return; }
    leftPx = nextLeft;
    rightPx = nextRight;
    applied = true;
    const w = chatBody.clientWidth || 0;
    leftRatio = w ? leftPx / w : 0;
    rightRatio = w ? rightPx / w : 0;
    const reading = fast ? captureReadingFast() : captureReading();
    historyPane.style.marginLeft = leftPx + "px";
    // 右边界：只把内容通过 padding-right 收窄，元素右缘不动 → 滚动条 / 图钉不跟着动。
    historyPane.style.marginRight = "";
    historyPane.style.paddingRight = (basePadRight + rightPx) + "px";
    inputPane.style.marginLeft = leftPx + "px";
    inputPane.style.marginRight = "";
    const g = gutterEl();
    if (g) {
      // 上下拉伸条（Split 的横向 gutter）只在水平方向跟随「左边界」，右端一律拉到
      // 窗口最右边：输入栏右侧本来就占满窗口，若跟着右边界内缩，调整宽度后整条拉伸条
      // 会只剩中间一小段能上下拖（用户明确要求延伸到最右边）。
      g.style.marginLeft = leftPx + "px";
      g.style.marginRight = "";
    }
    layoutHandles();
    if (fast) restoreReadingFast(reading); else restoreReading(reading);
  };
  const applyForWindow = (fast) => {
    const w = chatBody.clientWidth || 0;
    const saved = readChatWidthAdjustForWindow();
    // fast 只由「resize 每帧」路径传入：每帧做语义锚点（O(文本节点数)）会卡，改用廉价字符锚点。
    if (saved) apply(saved.l * w, saved.r * w, fast);
    else apply(0, 0, fast);
  };
  const saveCurrent = () => saveChatWidthAdjustForWindow(leftRatio, rightRatio);

  const syncButton = () => {
    const btn = document.getElementById("chatWidthAdjustBtn");
    if (!btn) return;
    btn.textContent = adjusting ? `↔️ ${t("退出会话宽度调整模式")}` : `↔️ ${t("调整会话宽度")}`;
    btn.title = adjusting
      ? t("退出宽度调整模式并保存当前窗口大小下的宽度比例")
      : t("进入宽度调整模式：拖动左侧竖线调整会话渲染区与输入栏的左边界，拖动右侧竖线调整会话渲染区的右边界；只影响历史/流式渲染区与输入栏左侧，不影响顶部按钮栏。退出时按当前窗口大小保存宽度比例。");
    btn.classList.toggle("active", adjusting);
  };
  const setAdjusting = (on) => {
    adjusting = !!on;
    const appEl = document.getElementById("app");
    if (appEl) appEl.classList.toggle("chat-width-adjusting", adjusting);
    // body 上再挂一份：全局悬浮球等挂在 body 的按钮也一起置灰。
    document.body.classList.toggle("chat-width-adjusting", adjusting);
    syncButton();
    if (!adjusting) document.body.classList.remove("chat-width-resizing");
  };
  const enter = () => {
    if (disposed || adjusting) return;
    // 挂起的「resize 停止后再应用」不再需要：这里会立刻应用一次。
    if (resizeTimer) { clearTimeout(resizeTimer); resizeTimer = 0; }
    // 窗口大小可能变了：进入时先按当前窗口大小的记录复位一次。
    applyForWindow();
    // 消息目录抽屉是 fixed 浮层，调整宽度时先收起，避免遮挡拖动线。
    $$(".msg-drawer-panel").forEach((p) => { try { closeMsgDrawer(p); } catch (e) { /* ignore */ } });
    setAdjusting(true);
  };
  const exit = (save) => {
    if (!adjusting) return;
    // 挂起的「resize 停止后再应用」一并取消：退出时已经按当前尺寸保存过了。
    if (resizeTimer) { clearTimeout(resizeTimer); resizeTimer = 0; }
    setAdjusting(false);
    if (save !== false) saveCurrent();
  };

  // 三条抓取区（左细线 / 左把手 / 右细线 / 右把手）共用同一套拖动逻辑。
  // 左线同时改渲染区与输入栏的左边界；右线改内容右边界（滚动条与图钉不动）。
  const bindDrag = (el, side) => {
    el.addEventListener("pointerdown", (ev) => {
      if (!adjusting) return;
      if (ev.button != null && ev.button !== 0) return;
      ev.preventDefault();
      ev.stopPropagation();
      const rect = chatBody.getBoundingClientRect();
      // 记录按下点相对边界的偏移，拖动时线跟手，不会在按下瞬间跳动。
      const anchor = side === "left" ? leftPx : contentRightPx();
      const grabOffset = ev.clientX - rect.left - anchor;
      const onMove = (e2) => {
        const w = chatBody.clientWidth || 0;
        const sw = scrollbarWidth();
        const avail = insetAvail();
        const x = e2.clientX - rect.left - grabOffset;
        if (side === "left") {
          const L = Math.max(0, Math.min(x, Math.max(0, avail - rightPx)));
          apply(L, rightPx, true);
        } else {
          const R = Math.max(0, Math.min(w - sw - basePadRight - x, Math.max(0, avail - leftPx)));
          apply(leftPx, R, true);
        }
      };
      const onUp = () => {
        document.removeEventListener("pointermove", onMove);
        document.removeEventListener("pointerup", onUp);
        document.removeEventListener("pointercancel", onUp);
        document.body.classList.remove("chat-width-resizing");
      };
      document.body.classList.add("chat-width-resizing");
      document.addEventListener("pointermove", onMove);
      document.addEventListener("pointerup", onUp);
      document.addEventListener("pointercancel", onUp);
    });
  };
  bindDrag(leftHandle, "left");
  bindDrag(rightHandle, "right");
  bindDrag(leftGrip, "left");
  bindDrag(rightGrip, "right");

  const onResize = () => {
    if (disposed) return;
    if (adjusting) {
      // 调整模式：窗口变了要立刻重新夹取，否则线 / 把手会越界。保留每帧（rAF）处理。
      if (raf) return;
      raf = requestAnimationFrame(() => {
        raf = 0;
        if (disposed) return;
        // 窗口动画期间可能夹取宽度：用廉价锚点，避免每帧全篇扫描。
        apply(leftPx, rightPx, true);
      });
      return;
    }
    // 方向三已短路（RESIZE_DEFER_APPLY=false）：回到「每帧应用」，与改动前一致；
    // 但每帧都做语义锚点会卡，所以这条路径用廉价锚点（行级精度），方向二仍然生效。
    if (!RESIZE_DEFER_APPLY) {
      if (raf) return;
      raf = requestAnimationFrame(() => {
        raf = 0;
        if (disposed) return;
        applyForWindow(true);
      });
      return;
    }
    // 方向三：等窗口尺寸停下来再一次性应用（ID140）。
    // 拖窗口动画期间每帧都应用的话，会在若干个「存过记录的尺寸」之间反复收窄 / 放开，
    // 看起来就是连续跳；静默 RESIZE_SETTLE_MS 之后一次到位（应用本身在同一帧内完成）。
    if (resizeTimer) clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => {
      resizeTimer = 0;
      if (disposed) return;
      applyForWindow();
    }, RESIZE_SETTLE_MS);
  };
  const onVisibility = () => {
    // WebView2 关闭窗口（隐藏到托盘）时页面仍存活，只能靠可见性感知：
    // 按需求「关闭前端窗口即退出调整模式」，此时保存一次并退出。
    if (document.visibilityState === "hidden" && adjusting) exit(true);
  };
  const onPageHide = () => { if (adjusting) exit(true); };

  window.addEventListener("resize", onResize);
  document.addEventListener("visibilitychange", onVisibility);
  window.addEventListener("pagehide", onPageHide);
  if (window.ResizeObserver) {
    ro = new ResizeObserver(() => { layoutHandles(); });
    try { ro.observe(chatBody); ro.observe(historyPane); } catch (e) { /* ignore */ }
  }

  // 初始布局：有当前窗口大小的记录就应用，否则左右都占满（0）。
  applyForWindow();

  return {
    isAdjusting: () => adjusting,
    enter,
    exit,
    applyForWindow,
    save: saveCurrent,
    dispose: () => {
      if (disposed) return;
      // 直接切视图/重建时若还在调整模式：按当时的窗口大小保存一次再清理。
      if (adjusting) { setAdjusting(false); saveCurrent(); }
      disposed = true;
      if (raf) { cancelAnimationFrame(raf); raf = 0; }
      if (resizeTimer) { clearTimeout(resizeTimer); resizeTimer = 0; }
      window.removeEventListener("resize", onResize);
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("pagehide", onPageHide);
      if (ro) { try { ro.disconnect(); } catch (e) { /* ignore */ } }
      try { leftHandle.remove(); rightHandle.remove(); } catch (e) { /* ignore */ }
      document.body.classList.remove("chat-width-resizing");
      document.body.classList.remove("chat-width-adjusting");
      const appEl = document.getElementById("app");
      if (appEl) appEl.classList.remove("chat-width-adjusting");
    },
  };
}

/* ================= 多实例会话（ID91） ================= */
// 每个 (agent_id, thread_id) 一个 SessionStream；切视图只解绑 DOM，不丢 WebSocket/
// 缓冲；页面刷新后靠后端 run_id+seq 回放重建。
const sessionStreams = new Map();
let activeSessionStream = null;
let sessionSnapshot = { sessions: [], counts: { running: 0, completed: 0 } };
// ID138：浏览器占用快照。进入列表/聊天页拉一次，之后由 SSE（列表页）
// 与 chat WS（browser_occupied 事件）推送更新；不再随 /api/sessions 每 2 秒轮询。
let browserOccupied = {
  hasAbandoned: false,
  agents: new Map(),
  sessions: new Map(),
  abandonedColours: [],
};
let browserEventsSource = null;
let sessionPollTimer = null;
let sessionBallOpen = false;
let threadsStatusTimer = null;
let threadsBrowserAbort = null;
let chatBrowserAbort = null;

function sessionKeyOf(agentId, threadId) { return String(agentId) + "\u0000" + String(threadId); }

function ensureBrowserEvents() {
  if (browserEventsSource) return;
  try {
    browserEventsSource = new EventSource("/api/browser/occupied/stream");
    browserEventsSource.onmessage = (ev) => {
      try { applyBrowserOccupiedSnapshot(JSON.parse(ev.data)); } catch (e) { /* 忽略坏帧 */ }
    };
    // EventSource 自带断线重连；重连后首帧就是完整快照，能自愈。
    browserEventsSource.onerror = () => {};
  } catch (e) {
    browserEventsSource = null;
  }
}

async function refreshBrowserOccupied() {
  try { applyBrowserOccupiedSnapshot(await api("/api/browser/occupied")); } catch (e) { /* 忽略 */ }
}

function applyBrowserOccupiedSnapshot(snap) {
  if (!snap || typeof snap !== "object") return;
  const sessions = new Map();
  for (const item of (snap.occupied_session || [])) {
    if (!item || !item.agent_id || !item.thread_id) continue;
    sessions.set(sessionKeyOf(item.agent_id, item.thread_id), item);
  }
  browserOccupied = {
    hasAbandoned: !!snap.has_abandoned,
    agents: new Map(Object.entries(snap.occupied_agent || {})),
    sessions,
    abandonedColours: Array.isArray(snap.abandoned_colours) ? snap.abandoned_colours : [],
  };
  try { syncChatBrowserIndicators(); } catch (e) { /* ignore */ }
  window.dispatchEvent(new CustomEvent("browser-occupied", { detail: snap }));
}

function getSessionStream(agentId, agentName, threadId) {
  const key = sessionKeyOf(agentId, threadId);
  let stream = sessionStreams.get(key);
  if (!stream) {
    stream = new SessionStream(agentId, agentName, threadId);
    sessionStreams.set(key, stream);
  } else if (agentName) {
    stream.agentName = agentName;
  }
  return stream;
}
function sessionInfoOf(agentId, threadId) {
  return (sessionSnapshot.sessions || []).find(
    (s) => s.agent_id === agentId && s.thread_id === threadId
  ) || null;
}
function browserThemeOf(agentId, threadId) {
  const item = browserOccupied.sessions.get(sessionKeyOf(agentId, threadId));
  return (item && item.colour_theme) ? item.colour_theme : null;
}
function isSessionPending(info) {
  if (!info) return false;
  return ["starting", "running", "stopping", "waiting"].includes(info.status)
    || (info.status === "completed" && !info.accepted);
}

// 卡片状态：只要该 multi-agent 还有任意一个未验收会话，就整体锁住卡片操作。
// 多个会话里只要有一个仍在跑，就优先显示「正在进行」；全部完工待验收才显示「任务完成」。
function agentSessionState(agentId) {
  const list = (sessionSnapshot.sessions || []).filter(
    (s) => s.agent_id === agentId && isSessionPending(s)
  );
  if (!list.length) return "";
  return list.some((s) => s.status !== "completed") ? "running" : "done";
}

function runStateTagHtml(state, title) {
  if (state === "done") return `<span class="thread-run-state done">${t("任务完成")}</span>`;
  if (state === "running") {
    return `<span class="thread-run-state running" title="${esc(title || t("该会话正在进行"))}">
      <span class="thread-run-viewport"><span class="thread-run-track"><span>${t("正在进行")}</span><span>${t("正在进行")}</span></span></span>
    </span>`;
  }
  return "";
}

function syncAgentCardStates() {
  if (S.view !== "agents") return;
  $$(".agent-card").forEach((card) => {
    const state = agentSessionState(card.dataset.id);
    const holder = $(".agent-card-state", card);
    if (holder) holder.innerHTML = runStateTagHtml(state, t("该 multi-agent 有会话正在进行"));
    const locked = !!state;
    $$("button[data-act]", card).forEach((btn) => {
      if (!["edit", "hide", "del"].includes(btn.dataset.act)) return;
      btn.disabled = locked;
      if (locked) btn.title = t("该 multi-agent 还有进行中或待验收的会话，暂时不能编辑、隐藏或删除");
      else btn.removeAttribute("title");
    });
  });
}

let sessionsInFlight = null;
async function refreshSessions() {
  // 同一时刻只发一个 /api/sessions：这个接口由全局 2 秒轮询、各视图进入、
  // 验收后刷新共同触发，重复请求只会互相拖慢（浏览器会话多时尤其明显）。
  if (sessionsInFlight) return sessionsInFlight;
  const task = (async () => {
    try {
      sessionSnapshot = await api("/api/sessions");
      // ID145：把后端给出的会话显示名放进页面缓存（悬浮球、标题等同步渲染位置用）。
      (sessionSnapshot.sessions || []).forEach((s) => {
        rememberThreadDisplayName(s.agent_id, s.thread_id, s.display_name || s.thread_id);
      });
    } catch (e) {
      return sessionSnapshot;
    }
    updateSessionBall();
    syncAgentCardStates();
    // 会话页顶栏的浏览器颜色标识跟着同一份快照刷新（浏览器开了/关了都会自动更新）。
    syncChatBrowserIndicators();
    return sessionSnapshot;
  })();
  sessionsInFlight = task;
  try {
    return await task;
  } finally {
    if (sessionsInFlight === task) sessionsInFlight = null;
  }
}

async function acceptSession(agentId, threadId) {
  try {
    const r = await api(`/api/sessions/${encodeURIComponent(agentId)}/threads/${encodeURIComponent(threadId)}/accept`, { method: "POST" });
    await refreshSessions();
    return !!r.ok;
  } catch (e) {
    return false;
  }
}

function reportActiveView(agentId, threadId) {
  api("/api/sessions/active", {
    method: "POST",
    body: JSON.stringify({
      agent_id: agentId || null,
      thread_id: threadId || null,
      visible: document.visibilityState === "visible",
    }),
  }).catch(() => {});
}

/* ---------- 应用内悬浮球（WebView2 DOM，非 OS 窗口） ---------- */
function sessionBallSize() {
  const wrap = $("#sessionBallWrap");
  if (wrap && wrap.style.display !== "none") {
    // offsetWidth/Height 不受入场缩放动画影响，避免刚显示时量到缩小后的尺寸而夹偏。
    if (wrap.offsetWidth > 0 && wrap.offsetHeight > 0) {
      return { w: wrap.offsetWidth, h: wrap.offsetHeight };
    }
  }
  return { w: 320, h: 40 };
}
function sessionBallLayoutPos(wrap) {
  const left = Number.parseFloat(wrap.style.left);
  const top = Number.parseFloat(wrap.style.top);
  if (Number.isFinite(left) && Number.isFinite(top)) return { x: left, y: top };
  const r = wrap.getBoundingClientRect();
  return { x: r.left, y: r.top };
}
function clampSessionBallPos(pos, size) {
  const dims = size || sessionBallSize();
  const w = dims.w || 320, h = dims.h || 40, m = 8;
  return {
    x: Math.min(Math.max(m, pos.x), Math.max(m, window.innerWidth - w - m)),
    y: Math.min(Math.max(m, pos.y), Math.max(m, window.innerHeight - h - m)),
  };
}
function loadSessionBallPos() {
  try {
    const p = JSON.parse(localStorage.getItem("session-ball-pos") || "null");
    if (p && typeof p.x === "number" && typeof p.y === "number") return p;
  } catch (e) {}
  // 先放在右边缘，等悬浮球真正显示、量到实际宽度后再夹紧（避免用猜测宽度留出空隙）。
  return { x: window.innerWidth - 8, y: Math.round(window.innerHeight * 0.55) };
}
function applySessionBallPos(pos) {
  const wrap = $("#sessionBallWrap");
  if (!wrap) return;
  wrap.style.left = pos.x + "px";
  wrap.style.top = pos.y + "px";
}
function ensureSessionBall() {
  if ($("#sessionBallWrap")) return;
  const wrap = document.createElement("div");
  wrap.id = "sessionBallWrap";
  wrap.className = "session-ball-wrap";
  wrap.style.display = "none";
  wrap.innerHTML = `
    <div class="session-ball-panel" id="sessionBallPanel" style="display:none;"></div>
    <button type="button" class="session-ball" id="sessionBallBtn" title="${t("查看正在进行的对话")}">
      <span class="session-ball-glow"></span>
      <span class="session-ball-text" id="sessionBallText"></span>
    </button>`;
  document.body.appendChild(wrap);
  applySessionBallPos(loadSessionBallPos());

  const btn = $("#sessionBallBtn");
  const panel = $("#sessionBallPanel");
  btn.onclick = (e) => {
    e.stopPropagation();
    if (btn.dataset.dragged === "1") { btn.dataset.dragged = "0"; return; }
    sessionBallOpen = !sessionBallOpen;
    panel.style.display = sessionBallOpen ? "" : "none";
    updateSessionBallPanel();
    if (sessionBallOpen) requestAnimationFrame(positionSessionBallPanel);
  };
  panel.onclick = (e) => e.stopPropagation();
  document.addEventListener("pointerdown", (e) => {
    if (!sessionBallOpen) return;
    if (wrap.contains(e.target)) return;
    sessionBallOpen = false;
    panel.style.display = "none";
  });

  let drag = null;
  btn.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return;
    const p = sessionBallLayoutPos(wrap);
    drag = { sx: e.clientX, sy: e.clientY, x: p.x, y: p.y, moved: false };
    btn.dataset.dragged = "0";
    btn.setPointerCapture(e.pointerId);
  });
  btn.addEventListener("pointermove", (e) => {
    if (!drag) return;
    const dx = e.clientX - drag.sx, dy = e.clientY - drag.sy;
    if (!drag.moved && (Math.abs(dx) > 4 || Math.abs(dy) > 4)) drag.moved = true;
    if (!drag.moved) return;
    const pos = clampSessionBallPos({ x: drag.x + dx, y: drag.y + dy });
    applySessionBallPos(pos);
    drag.pos = pos;
  });
  btn.addEventListener("pointerup", (e) => {
    if (!drag) return;
    if (drag.moved && drag.pos) {
      localStorage.setItem("session-ball-pos", JSON.stringify(drag.pos));
      btn.dataset.dragged = "1";
      setTimeout(() => { btn.dataset.dragged = "0"; }, 30);
    }
    try { btn.releasePointerCapture(e.pointerId); } catch (err) {}
    drag = null;
  });
  window.addEventListener("resize", () => {
    const wrap2 = $("#sessionBallWrap");
    if (!wrap2 || wrap2.style.display === "none") return;
    applySessionBallPos(clampSessionBallPos(sessionBallLayoutPos(wrap2)));
  });
}

function positionSessionBallPanel() {
  const panel = $("#sessionBallPanel");
  if (!panel || panel.style.display === "none") return;
  panel.style.bottom = "0";
  panel.style.top = "auto";
  const r = panel.getBoundingClientRect();
  if (r.top < 8) {
    panel.style.bottom = "auto";
    panel.style.top = "0";
  }
}

function updateSessionBallPanel() {
  const panel = $("#sessionBallPanel");
  if (!panel) return;
  const list = sessionSnapshot.sessions || [];
  if (!list.length) { panel.innerHTML = ""; return; }
  panel.innerHTML = list.map((s) => {
    const done = s.status === "completed";
    const statusText = done ? t("已经完工") : t("正在进行");
    return `<div class="session-ball-row ${done ? "done" : "running"}" data-a="${esc(s.agent_id)}" data-t="${esc(s.thread_id)}">
      <span class="session-ball-row-name">@${esc(s.agent_name || s.agent_id)} - ${esc(s.display_name || threadDisplayName(s.agent_id, s.thread_id))}</span>
      <span class="session-ball-row-state">${statusText}</span>
    </div>`;
  }).join("");
  $$("#sessionBallPanel .session-ball-row").forEach((row) => {
    row.onclick = () => {
      sessionBallOpen = false;
      panel.style.display = "none";
      goChat(row.dataset.a, (list.find((x) => x.agent_id === row.dataset.a) || {}).agent_name || row.dataset.a, row.dataset.t);
    };
  });
}

function updateSessionBall() {
  ensureSessionBall();
  const wrap = $("#sessionBallWrap");
  const panel = $("#sessionBallPanel");
  const textEl = $("#sessionBallText");
  if (!wrap || !textEl) return;
  const running = Number(sessionSnapshot.counts && sessionSnapshot.counts.running) || 0;
  const completed = Number(sessionSnapshot.counts && sessionSnapshot.counts.completed) || 0;
  const list = sessionSnapshot.sessions || [];
  // 用户就在唯一的那个“正在进行”会话里：悬浮球按需求保持隐藏；点返回后 render()
  // 会立即重算并显示。若还有其它待验收/进行中的会话，则仍显示以便跳转。
  const onlyCurrent = list.length === 1
    && S.view === "chat"
    && S.agentId === list[0].agent_id
    && S.threadId === list[0].thread_id;
  if (!list.length || onlyCurrent) {
    wrap.style.display = "none";
    sessionBallOpen = false;
    if (panel) panel.style.display = "none";
    return;
  }
  wrap.style.display = "";
  const label = completed > 0
    ? t("当前有 {a} 个对话正在进行，{b} 个已经完工").replace("{a}", running).replace("{b}", completed)
    : t("当前有 {a} 个对话正在进行").replace("{a}", running);
  textEl.textContent = label;
  const btn = $("#sessionBallBtn");
  if (btn) {
    btn.title = label;
    btn.classList.toggle("has-done", completed > 0);
  }
  applySessionBallPos(clampSessionBallPos(sessionBallLayoutPos(wrap), sessionBallSize()));
  const onLeft = sessionBallLayoutPos(wrap).x < window.innerWidth / 2;
  panel.classList.toggle("panel-right", onLeft);
  panel.classList.toggle("panel-left", !onLeft);
  if (sessionBallOpen) {
    panel.style.display = "";
    updateSessionBallPanel();
    requestAnimationFrame(positionSessionBallPanel);
  }
}

function startSessionPolling() {
  if (sessionPollTimer) return;
  refreshSessions();
  sessionPollTimer = setInterval(refreshSessions, 2000);
}

/* ================= 顶栏 ================= */
function topbar(backLabel, backAction) {
  const back = backAction ? `<button class="btn small" id="backBtn">← ${t(backLabel || "返回")}</button>` : "";
  return `<div class="topbar">
    <div class="logo">Multi-Agent Studio</div>
    <div class="crumb">${S.agentName || ""}</div>
    <div class="spacer"></div>${back}
  </div>`;
}
function bindBack(cb) { const b = $("#backBtn"); if (b) b.onclick = cb; }

/* ================= 视图调度 ================= */
function render() {
  // 离开聊天视图/重建视图：清掉宽度调整控制器（在调整中会先保存当前窗口大小的比例）。
  if (chatWidthCtl) { try { chatWidthCtl.dispose(); } catch (e) { /* ignore */ } chatWidthCtl = null; }
  // 聊天页状态栏的宽度观察器随旧 DOM 一起回收，避免 observer 继续持有已脱离文档的节点。
  disconnectStatusResizeObservers();
  // ID138：视图重建时解绑浏览器事件监听，避免旧闭包继续更新已经脱离文档的 DOM。
  if (chatBrowserAbort) { try { chatBrowserAbort.abort(); } catch (e) { /* ignore */ } chatBrowserAbort = null; }
  if (threadsBrowserAbort) { try { threadsBrowserAbort.abort(); } catch (e) { /* ignore */ } threadsBrowserAbort = null; }
  flushCurrentDraft();
  findCloseAll();
  // 让尚未完成的 renderChatView（尤其是分屏双配置/历史请求）失效
  chatViewSeq++;
  flushChatScrollAnchors();
  // 切视图只解绑当前会话的 DOM；后台 SessionStream / 浏览器运行继续。
  // 分屏时一条视图里可能同时挂着主会话 + 参考会话两条流，逐条解绑。
  const streams = new Set(activeChatStreams);
  if (activeSessionStream) streams.add(activeSessionStream);
  streams.forEach((s) => {
    try { s.detachView(); } catch (e) { /* ignore */ }
    if (s._ownedByView) { try { s.dispose(); } catch (e) { /* ignore */ } }
  });
  activeChatStreams = [];
  activeSessionStream = null;
  chatSplitScopes = null;
  chatHoverSide = "main";
  modalGeomScope = "";
  if (S.view !== "chat") reportActiveView(null, null);
  app.innerHTML = "";
  // 消息目录在开启「消息列表可缩放」后挂在 body 上（fixed），切视图时要一并清理，
  // 否则会残留到其它页面（grips 也由 dispose 一并移除）。
  $$(".msg-drawer-panel").forEach((p) => closeMsgDrawer(p));
  // 附着参考会话选择器是挂 body 的独立浮层：切视图时一并关掉，避免残留在别的页面
  $$(".attach-picker-modal").forEach((m) => { const mask = m.closest(".modal-mask"); if (mask) mask.remove(); });
  $$(".edit-popup").forEach(p => p.remove());
  const errWrap = $(".edit-error-wrap");
  if (errWrap) {
    // 编辑写入失败的常驻报错条：同一会话/同一快照内保留（用户点 ✕ 才消失），
    // 离开该视图时清掉，避免陈旧报错条串台。
    const scope = errWrap.dataset.scope || "";
    const keep =
      (S.view === "chat" && scope === `chat:${S.threadId}`) ||
      (S.view === "snapshot" && scope === `snapshot:${S.agentId}:${S.snapshotId}`);
    if (!keep) errWrap.remove();
  }
  isRunning = false; ws = null; currentReplyEl = null; editorDirty = false; statusMode = "idle";
  if (S.view === "agents") renderAgents();
  else if (S.view === "editor") renderEditorView();
  else if (S.view === "threads") renderThreadsView();
  else if (S.view === "chat") renderChatView();
  else if (S.view === "snapshot") renderSnapshotView();
  ensureSessionBall();
  updateSessionBall();
  // 离开聊天视图时立刻补一次状态，避免等 2s 轮询才看到悬浮球/线程状态。
  if (S.view !== "chat") refreshSessions();
}
function goAgents() { S.view = "agents"; S.agentId = null; S.agentName = null; S.threadId = null; S.snapshotId = null; S.snapshotFromDeleted = false; render(); }
function goThreads(agentId, agentName) { S.view = "threads"; S.agentId = agentId; S.agentName = agentName; S.threadId = null; S.snapshotId = null; S.snapshotFromDeleted = false; render(); }
function goChat(agentId, agentName, threadId) { S.view = "chat"; S.agentId = agentId; S.agentName = agentName; S.threadId = threadId; S.snapshotId = null; S.snapshotFromDeleted = false; render(); }
function goSnapshot(agentId, agentName, snapshotId, fromDeleted = false) { S.view = "snapshot"; S.agentId = agentId; S.agentName = agentName; S.snapshotId = snapshotId; S.snapshotFromDeleted = !!fromDeleted; render(); }

/* ================= 视图1：Agent 列表 ================= */
async function renderAgents() {
  app.innerHTML = topbar();
  const view = document.createElement("div");
  view.className = "view";
  view.style.display = "flex";
  view.style.flexDirection = "column";
  app.appendChild(view);
  view.innerHTML = `
    <div style="display:flex;align-items:center;margin-bottom:20px;gap:12px;">
      <h2 class="section-title" style="margin:0;">${t("Multi-Agent 配置")}</h2>
      <div class="spacer" style="flex:1;"></div>
      <button class="btn small" id="langBtn" title="切换语言 / Switch language">${lang === "zh" ? "EN" : "中文"}</button>
      <button class="gear-btn" id="gearBtn" title="${t("系统设置")}">⚙️</button>
      <button class="btn small" id="importSessionBtn">${t("导入会话")}</button>
      <button class="btn small" id="editSensitiveBtn">${t("编辑敏感信息表单")}</button>
      <button class="btn small" id="editGlobalPromptBtn" style="display:none;">${t("编辑全局常用prompt")}</button>
      <button class="btn small" id="editDefaultBtn">${t("编辑默认配置")}</button>
      <button class="btn primary" id="newBtn">+ ${t("新建 multi-agent")}</button>
    </div>
    <div id="agentGridWrap" style="flex:1;overflow:auto;min-height:0;">
      <div id="agentGrid" class="card-grid"><div class="muted">${t("加载中…")}</div></div>
    </div>
    <div class="snapshot-drawer" id="agentsFooter">
      <button class="snapshot-handle" id="deletedAgentsHandle" type="button" style="display:none;">🗑️ ${t("查看已删除multi-agent的快照")}<span class="sw-label" id="deletedAgentsCount"></span></button>
      <button class="showhidden-zone" id="showHiddenAgentsZone" type="button" style="display:none;border-left:none;">
        <span class="sw-label" id="showHiddenAgentsLabel"></span>
        <span class="toggle"><input type="checkbox" id="showHiddenAgentsChk"><span class="track"></span></span>
      </button>
      <div class="snapshot-panel" id="deletedAgentsPanel" style="display:none;">
        <div class="snapshot-panel-head">
          <span class="snapshot-panel-title">🗑️ ${t("查看已删除multi-agent的快照")}</span>
          <button class="btn small" id="deletedAgentsClose">×</button>
        </div>
        <div class="snapshot-list" id="deletedAgentsList"><div class="muted">${t("加载中…")}</div></div>
      </div>
    </div>`;

  $("#newBtn").onclick = () => { S.editingDefault = false; S.agentId = null; S.view = "editor"; render(); };
  $("#editDefaultBtn").onclick = () => { S.editingDefault = true; S.agentId = null; S.view = "editor"; render(); };
  $("#editSensitiveBtn").onclick = () => openSensitiveForm();
  // 「导入会话」：与「导出会话」共用同一个总开关（关闭时隐藏按钮，后端也会拒绝）
  const importSessionBtn = $("#importSessionBtn");
  if (importSessionBtn) importSessionBtn.onclick = () => startImportSession();
  // 「编辑全局常用prompt」：显示与否由系统设置「开启常用prompt注入功能」决定（关闭时隐藏，数据保留）
  const globalPromptBtn = $("#editGlobalPromptBtn");
  if (globalPromptBtn) {
    globalPromptBtn.onclick = () => openGlobalPromptModal();
    try {
      const st = await getSettings();
      globalPromptBtn.style.display = st.common_prompt_enabled === false ? "none" : "";
      if (importSessionBtn) importSessionBtn.style.display = st.export_session_enabled === false ? "none" : "";
    } catch (e) {
      globalPromptBtn.style.display = "none";
      if (importSessionBtn) importSessionBtn.style.display = "none";
    }
  }
  $("#gearBtn").onclick = () => openSettings();
  $("#langBtn").onclick = () => setLang(lang === "zh" ? "en" : "zh");

  const hiddenKey = "hidden_agents";
  const showKey = "show_hidden_agents";
  const hiddenSet = new Set(JSON.parse(localStorage.getItem(hiddenKey) || "[]"));

  let agents;
  try { agents = await api("/api/agents"); }
  catch (e) { $("#agentGrid").innerHTML = `<div class="empty"><div class="big">⚠️</div>${esc(e.message)}</div>`; return; }

  // 复用已加载的 agents，仅原地重绘列表，避免整页 flash /「加载中」闪屏
  function drawAgentsBox() {
    const showNow = localStorage.getItem(showKey) === "1";
    const vis = showNow ? agents : agents.filter(a => !hiddenSet.has(a.agent_id));
    const hiddenCnt = agents.filter(a => hiddenSet.has(a.agent_id)).length;

    // 「显示隐藏multi-agent配置」仅在有隐藏项时才显示（与「显示隐藏对话」一致）
    if (hiddenCnt > 0) {
      $("#showHiddenAgentsChk").checked = showNow;
      $("#showHiddenAgentsLabel").textContent = t("显示隐藏multi-agent配置") + `（${hiddenCnt}）`;
      $("#showHiddenAgentsZone").style.display = "flex";
    } else {
      $("#showHiddenAgentsZone").style.display = "none";
    }
    updateAgentsFooter();

    if (!agents.length) {
      $("#agentGrid").innerHTML = `<div class="empty"><div class="big">📦</div>${t("还没有任何 multi-agent 配置")}<br/><br/><button class="btn primary" id="newBtn2">+ ${t("新建 multi-agent")}</button></div>`;
      const n = $("#newBtn2"); if (n) n.onclick = () => { S.editingDefault = false; S.agentId = null; S.view = "editor"; render(); };
      return;
    }

    if (!vis.length) {
      $("#agentGrid").innerHTML = `<div class="empty"><div class="big">📦</div>${t("所有 multi-agent 配置均已隐藏")}</div>`;
      return;
    }

    $("#agentGrid").innerHTML = vis.map(a => {
      const hidden = hiddenSet.has(a.agent_id);
      const state = agentSessionState(a.agent_id);
      const locked = !!state;
      const lockAttr = locked
        ? ` disabled title="${esc(t("该 multi-agent 还有进行中或待验收的会话，暂时不能编辑、隐藏或删除"))}"`
        : "";
      const subLine = a.sub_agents.length
        ? `${t("子 agent")}：${a.sub_agents.length} ${t("个")}（${a.sub_agents.map(s => esc(s.name)).join(t("、"))}）<br/>`
        : "";
      return `
      <div class="agent-card ${hidden ? "agent-hidden" : ""}" data-id="${esc(a.agent_id)}">
        ${agentRibbonsHTML()}
        <h3>${esc(a.name)}${hidden ? ` <span class="hidden-tag">${t("已隐藏")}</span>` : ""}</h3>
        <div class="agent-card-state">${runStateTagHtml(state, t("该 multi-agent 有会话正在进行"))}</div>
        <div class="meta">
          ${t("namespace")}：<code>${esc((a.postgres.store_namespace || []).join(",") || "—")}</code><br/>
          ${subLine}${t("主模型")}：<code>${esc(a.main_agent.llm_provider_name)}</code>
        </div>
        <div class="actions">
          <button class="btn card-btn card-btn-edit small" data-act="edit"${lockAttr}>${t("编辑")}</button>
          <button class="btn card-btn card-btn-default small" data-act="default">${t("设为默认")}</button>
          <button class="btn card-btn card-btn-hide small" data-act="hide"${lockAttr}>${hidden ? t("取消隐藏") : t("隐藏")}</button>
          <button class="btn card-btn card-btn-danger small" data-act="del"${lockAttr}>${t("删除")}</button>
        </div>
      </div>`;
    }).join("");

    $$(".agent-card").forEach(card => {
      const id = card.dataset.id;
      const name = agents.find(a => a.agent_id === id).name;
      card.addEventListener("click", e => { if (e.target.closest("button")) return; goThreads(id, name); });
      $$("button", card).forEach(btn => {
        btn.onclick = (e) => {
          e.stopPropagation();
          const act = btn.dataset.act;
          if (act === "edit") { S.editingDefault = false; S.agentId = id; S.view = "editor"; render(); }
          else if (act === "default") setDefault(id);
          else if (act === "hide") {
            if (hiddenSet.has(id)) hiddenSet.delete(id);
            else hiddenSet.add(id);
            localStorage.setItem(hiddenKey, JSON.stringify([...hiddenSet]));
            drawAgentsBox();
          }
          else if (act === "del") deleteAgent(id, name);
        };
      });
    });
  }
  drawAgentsBox();

  $("#showHiddenAgentsChk").onchange = (e) => { localStorage.setItem(showKey, e.target.checked ? "1" : "0"); drawAgentsBox(); };
  $("#showHiddenAgentsZone").onclick = (e) => {
    e.preventDefault();
    const chk = $("#showHiddenAgentsChk");
    chk.checked = !chk.checked;
    chk.dispatchEvent(new Event("change"));
  };

  // ── 已删除 multi-agent 的快照抽屉 ─────────
  // 配置已被删除（或无法从 app 访问）的 agent，其快照仍留在 snapshots/ 下。
  // 这里把它们列出来，可就地展开看快照、删单个、或删掉该 agent 的全部快照。
  const delHandle = $("#deletedAgentsHandle");
  const delPanel = $("#deletedAgentsPanel");
  const delListEl = $("#deletedAgentsList");
  let deletedAgents = [];
  const expandedDirs = new Set();

  // 底部栏可见性：两个按钮都不可见时整条底栏隐藏；分隔线只在两者都可见时出现
  function updateAgentsFooter() {
    const sh = $("#showHiddenAgentsZone");
    const dh = $("#deletedAgentsHandle");
    const shVisible = sh.style.display !== "none";
    const dhVisible = dh.style.display !== "none";
    sh.style.borderLeft = (shVisible && dhVisible) ? "" : "none";
    $("#agentsFooter").style.display = (shVisible || dhVisible) ? "" : "none";
  }

  function renderDeletedAgentSnaps(dir, aName, container) {
    container.innerHTML = `<div class="muted" style="padding:8px 12px;">${t("加载中…")}</div>`;
    api(`/api/agents/${encodeURIComponent(dir)}/snapshots`).then(snaps => {
      if (!snaps.length) {
        container.innerHTML = `<div class="muted" style="padding:8px 12px;">${t("暂无快照")}</div>`;
        return;
      }
      container.innerHTML = snaps.map(s => `
        <div class="snapshot-row" data-sid="${esc(s.id)}">
          <div class="snapshot-info">
            <span class="snapshot-name">${esc(s.name || s.thread_id)}</span>
            <span class="snapshot-meta">${esc(s.created_at)} · ${s.total_messages} ${t("条消息")}</span>
          </div>
          <button class="btn card-btn card-btn-hide small" data-snap-rename="${esc(s.id)}">${t("重命名")}</button>
          <button class="btn card-btn card-btn-danger small" data-snap-del="${esc(s.id)}">${t("删除")}</button>
        </div>`).join("");
      $$(".snapshot-row", container).forEach(row => {
        const sid = row.dataset.sid;
        const snap = snaps.find(x => x.id === sid) || { id: sid };
        row.onclick = (e) => { if (e.target.closest("button")) return; goSnapshot(dir, aName, sid, true); };
        row.querySelector("[data-snap-rename]").onclick = (e) => {
          e.stopPropagation();
          openSnapshotRenameModal(dir, snap, () => renderDeletedAgentSnaps(dir, aName, container));
        };
        row.querySelector("[data-snap-del]").onclick = async (e) => {
          e.stopPropagation();
          if (!confirm(`${t("确定删除快照")}「${sid}」？${t("此操作不可撤销。")}`)) return;
          try {
            await api(`/api/agents/${encodeURIComponent(dir)}/snapshots/${encodeURIComponent(sid)}`, { method: "DELETE" });
            toast(t("已删除"));
            await refreshDeletedAgents();
          } catch (err) { toast(err.message, true); }
        };
      });
    }).catch(e => { container.innerHTML = `<div class="empty">${esc(e.message)}</div>`; });
  }

  function renderDeletedAgentsList() {
    if (!deletedAgents.length) {
      delListEl.innerHTML = `<div class="muted" style="padding:12px;">${t("暂无已删除的multi-agent")}</div>`;
      return;
    }
    delListEl.innerHTML = deletedAgents.map(a => `
      <div class="deleted-agent-item" data-dir="${esc(a.dir)}" data-name="${esc(a.name)}">
        <div class="deleted-agent-head">
          <button class="deleted-agent-toggle" type="button">
            <span class="snapshot-name">${esc(a.name)}</span>
            <span class="snapshot-meta">${a.count} ${t("个快照")}</span>
          </button>
          <button class="btn card-btn card-btn-danger small" data-del-all="${esc(a.dir)}">${t("删除全部快照")}</button>
        </div>
        <div class="deleted-agent-snaps" style="display:none;"></div>
      </div>`).join("");

    $$(".deleted-agent-item", delListEl).forEach(item => {
      const dir = item.dataset.dir;
      const aName = item.dataset.name;
      const snapsEl = item.querySelector(".deleted-agent-snaps");
      item.querySelector(".deleted-agent-toggle").onclick = () => {
        const open = snapsEl.style.display !== "none";
        if (open) { snapsEl.style.display = "none"; expandedDirs.delete(dir); return; }
        snapsEl.style.display = "";
        expandedDirs.add(dir);
        renderDeletedAgentSnaps(dir, aName, snapsEl);
      };
      item.querySelector("[data-del-all]").onclick = async (e) => {
        e.stopPropagation();
        if (!confirm(`${t("确定删除该 multi-agent 的全部快照")}「${aName}」？${t("此操作不可撤销。")}`)) return;
        try {
          await api(`/api/deleted-agents/${encodeURIComponent(dir)}/snapshots`, { method: "DELETE" });
          toast(t("已删除"));
          await refreshDeletedAgents();
        } catch (err) { toast(err.message, true); }
      };
    });

    // 刷新后恢复仍在的展开项
    $$(".deleted-agent-item", delListEl).forEach(item => {
      const dir = item.dataset.dir;
      if (expandedDirs.has(dir)) {
        const snapsEl = item.querySelector(".deleted-agent-snaps");
        snapsEl.style.display = "";
        renderDeletedAgentSnaps(dir, item.dataset.name, snapsEl);
      }
    });
  }

  async function refreshDeletedAgents() {
    try { deletedAgents = await api("/api/deleted-agents"); }
    catch (e) { deletedAgents = []; }
    const dirs = new Set(deletedAgents.map(a => a.dir));
    [...expandedDirs].forEach(d => { if (!dirs.has(d)) expandedDirs.delete(d); });
    delHandle.style.display = deletedAgents.length ? "" : "none";
    $("#deletedAgentsCount").textContent = deletedAgents.length ? `（${deletedAgents.length}）` : "";
    updateAgentsFooter();
    renderDeletedAgentsList();
  }

  delHandle.onclick = () => {
    const open = delPanel.style.display !== "none";
    delPanel.style.display = open ? "none" : "";
    if (!open) refreshDeletedAgents();
  };
  $("#deletedAgentsClose").onclick = () => { delPanel.style.display = "none"; };

  refreshDeletedAgents();
}

async function openSettings() {
  let s;
  try { s = await getSettings(); } catch (e) { toast(e.message, true); return; }
  const mask = document.createElement("div");
  mask.className = "modal-mask";
  mask.innerHTML = `
    <div class="modal settings-modal" data-modal-key="settings">
      <h3>⚙️ ${t("系统设置")}</h3>
      <div class="settings-cols">
      <div class="switch-row">
        <span class="sw-label">${t("修改未保存时提醒")} <i class="info-icon">!<span class="tip">${t("编辑 multi-agent 配置时，若做了改动但未保存就离开，弹窗确认。")}</span></i></span>
        <label class="toggle"><input type="checkbox" id="set_warn" ${s.warn_unsaved_changes ? "checked" : ""}><span class="track"></span></label>
      </div>
      <div class="switch-row">
        <span class="sw-label">${t("显示输入示例（灰色占位字）")} <i class="info-icon">!<span class="tip">${t("新建 / 编辑 multi-agent 时，空输入框显示灰色示例文字，帮助快速上手。")}</span></i></span>
        <label class="toggle"><input type="checkbox" id="set_ph" ${s.show_placeholders ? "checked" : ""}><span class="track"></span></label>
      </div>
      <div class="settings-group">
        <div class="switch-row">
          <span class="sw-label">${t("记忆吸附")} <i class="info-icon">!<span class="tip">${t("开启后，主 agent 收到用户消息时会先从记忆库语义检索 N 条相关记忆，附在用户消息里一起传入。此设置影响图编译，进入某个 multi-agent 后不可改动，需退回主界面。")}</span></i></span>
          <label class="toggle"><input type="checkbox" id="set_mem" ${s.memory_attach ? "checked" : ""}><span class="track"></span></label>
        </div>
        <div class="switch-row">
          <span class="sw-label">${t("吸附记忆条数")}</span>
          <input type="number" id="set_memnum" value="${s.num_memories_attached}" min="1" max="20" ${s.memory_attach ? "" : "disabled"}>
        </div>
      </div>
      <div class="switch-row">
        <span class="sw-label">${t("回复完成提示音")} <i class="info-icon">!<span class="tip">${t("agent 回复完成时播放的提示音，切换即试听。")}</span></i></span>
        <select id="set_sound">
          <option value="none" ${s.notification_sound === "none" ? "selected" : ""}>${t("无")}</option>
          <option value="ber" ${s.notification_sound === "ber" ? "selected" : ""}>${t("ber（下滑音）")}</option>
          <option value="ding" ${s.notification_sound === "ding" ? "selected" : ""}>${t("ding（清脆单音）")}</option>
          <option value="chime" ${s.notification_sound === "chime" ? "selected" : ""}>${t("chime（双音上行）")}</option>
        </select>
      </div>
      <div class="switch-row">
        <span class="sw-label">${t("发送键")} <i class="info-icon">!<span class="tip">${t("聊天输入框里，按该键发送消息。")}</span></i></span>
        <select id="set_send">
          <option value="enter" ${s.send_key === "enter" ? "selected" : ""}>Enter</option>
          <option value="shift_enter" ${s.send_key === "shift_enter" ? "selected" : ""}>Shift + Enter</option>
          <option value="ctrl_enter" ${s.send_key === "ctrl_enter" ? "selected" : ""}>Ctrl + Enter</option>
          <option value="mouse_only" ${s.send_key === "mouse_only" ? "selected" : ""}>${t("仅鼠标（Enter 只换行）")}</option>
        </select>
      </div>
      <div class="switch-row">
        <span class="sw-label">${t("换行键")} <i class="info-icon">!<span class="tip">${t("除发送键外，其余 Enter 组合均换行。")}</span></i></span>
        <select id="set_newline">
          <option value="enter" ${s.newline_key === "enter" ? "selected" : ""}>Enter</option>
          <option value="shift_enter" ${s.newline_key === "shift_enter" ? "selected" : ""}>Shift + Enter</option>
          <option value="ctrl_enter" ${s.newline_key === "ctrl_enter" ? "selected" : ""}>Ctrl + Enter</option>
        </select>
      </div>
      <div class="switch-row">
        <span class="sw-label">${t("发送消息后自动跟随最新输出")} <i class="info-icon">!<span class="tip">${t("发送新消息后，聊天区自动下滑到最新消息并跟随流式输出；鼠标上滑即可停止跟随，方便回看历史，不会像图钉那样锁死。")}</span></i></span>
        <label class="toggle"><input type="checkbox" id="set_autoscroll" ${s.auto_scroll_on_send !== false ? "checked" : ""}><span class="track"></span></label>
      </div>
      <div class="switch-row">
        <span class="sw-label">${t("显示浏览器接管说明弹窗")} <i class="info-icon">!<span class="tip">${t("每次打开浏览器时，弹窗说明红色浮动按钮（停止/继续）的作用。关闭后不再弹出。")}</span></i></span>
        <label class="toggle"><input type="checkbox" id="set_browser_popup" ${s.browser_takeover_intro_popup !== false ? "checked" : ""}><span class="track"></span></label>
      </div>
      <div class="switch-row">
        <span class="sw-label">${t("显示浏览器暂停悬浮球")} <i class="info-icon">!<span class="tip">${t("开启后，浏览器接管期间屏幕上会显示一个始终置顶的「暂停 / 继续」悬浮球（默认在右上角，可拖动；用于随时叫停 Agent 的浏览器操作）；关闭后不再显示，避免遮挡视线或在前台操作时误点到暂停。悬浮球本质是一个刹车：关闭它等于选择继续，因此关闭时会自动把所有会话切换为「继续」状态。默认开启。")}</span></i></span>
        <label class="toggle"><input type="checkbox" id="set_stop_ball" ${s.show_browser_stop_ball !== false ? "checked" : ""}><span class="track"></span></label>
      </div>
      <div class="settings-group">
        <div class="switch-row">
          <span class="sw-label">${t("默认总结百分比")} <i class="info-icon">!<span class="tip">${t("全量总结时，提示模型把历史压缩到的目标比例（占历史 token 的百分比）。默认与推荐 20%（即五分之一），数值越小越省 token。")}</span></i></span>
          <span class="sw-inline"><input type="number" id="set_summary_pct" min="1" max="100" value="${s.summary_token_percent ?? 20}"><span class="pct-suffix">%</span></span>
        </div>
        <div class="switch-row">
          <span class="sw-label">${t("主动总结时手动设置总结百分比")} <i class="info-icon">!<span class="tip">${t("开启后，点击「主动全量总结」会先弹出百分比设置框，可为本次总结单独指定压缩比例；关闭时直接使用上面的默认总结百分比。")}</span></i></span>
          <label class="toggle"><input type="checkbox" id="set_summary_custom" ${s.proactive_summary_custom_percent ? "checked" : ""}><span class="track"></span></label>
        </div>
      </div>
      <div class="settings-group">
        <div class="switch-row">
          <span class="sw-label">${t("裸公式识别")} <i class="info-icon">!<span class="tip">${t("模型偶尔不带 $ 或 \\( 分隔符直接输出公式（如 s_{t+1}=f(s_t,a_t)）。开启后自动识别并渲染，适合科研 / 数理场景；日常场景建议关闭，以免误判普通文本。")}</span></i></span>
          <label class="toggle"><input type="checkbox" id="set_baremath" ${s.bare_math_detect ? "checked" : ""}><span class="track"></span></label>
        </div>
        <div class="switch-row">
          <span class="sw-label">${t("激进公式渲染")} <i class="info-icon">!<span class="tip">${t("在「裸公式识别」基础上更激进：支持单字符上下标（如 V_φ、V^π）、希腊字母与数学符号，并会把「看起来是公式」的代码块 / 行内代码也渲染成公式。适合数理场景，可能误判普通文本或代码，建议按需开启。")}</span></i></span>
          <label class="toggle"><input type="checkbox" id="set_aggressive_math" ${s.aggressive_math_detect ? "checked" : ""}><span class="track"></span></label>
        </div>
        <div class="switch-row">
          <span class="sw-label">${t("渲染用户消息中的公式")} <i class="info-icon">!<span class="tip">${t("开启后，你发送的消息（流式回显与历史浏览）里的公式也会按上面的「裸公式识别 / 激进公式渲染」设置渲染，「消息目录」里的用户消息同步显示渲染效果；消息发送框内始终不渲染。默认开启。")}</span></i></span>
          <label class="toggle"><input type="checkbox" id="set_user_msg_math" ${s.render_user_message_math !== false ? "checked" : ""}><span class="track"></span></label>
        </div>
      </div>
      <div class="settings-group">
        <div class="switch-row">
          <span class="sw-label">🖨 ${t("转换 HTML")} <i class="info-icon">!<span class="tip">${t("开启后，浏览历史时每条助手回复下方会出现「转换 HTML」按钮，可将该回复转成可打印的 HTML 文件。")}</span></i></span>
          <label class="toggle"><input type="checkbox" id="set_export_html" ${s.export_html ? "checked" : ""}><span class="track"></span></label>
        </div>
        <div id="exportHtmlFields" style="${(s.export_html || s.export_chain_html !== false) ? "" : "display:none;"}">
          <div class="switch-row">
            <span class="sw-label">${t("HTML 输出路径")} <i class="info-icon">!<span class="tip">${t("生成 HTML 文件的输出目录（绝对路径）。")}</span></i></span>
            <input type="text" id="set_export_html_path" value="${esc(s.export_html_path || "")}" placeholder="例如 C:\\Agent_WorkPlace\\html">
          </div>
        </div>
        <div class="switch-row">
          <span class="sw-label">📄 ${t("显示转换本地md按钮")} <i class="info-icon">!<span class="tip">${t("开启后，会话页「编辑会话常用prompt」左侧会出现「将本地md转换为HTML」按钮：点它可从本机选择一个 .md 文件，用上面的「HTML 转换配置表」把它转成可打印 HTML，并保存在该 md 文件同目录下（同名 .html；已存在时另存为带时间戳的文件）。")}</span></i></span>
          <label class="toggle"><input type="checkbox" id="set_local_md_convert" ${s.show_local_md_convert_button !== false ? "checked" : ""}><span class="track"></span></label>
        </div>
        <div class="switch-row">
          <span class="sw-label">📄 ${t("显示转换本地PDF按钮")} <i class="info-icon">!<span class="tip">${t("开启后，会话页「将本地md转换为HTML」左侧会出现「将本地PDF转换为md」按钮：点它可从本机选择一个 .pdf 文件，复用文件工具的 PDF→Markdown 转换（是否提取表格由「进阶设置 → 📄 PDF 表格提取」决定），并保存在该 PDF 文件同目录下（同名 .md；已存在时另存为带时间戳的文件）。")}</span></i></span>
          <label class="toggle"><input type="checkbox" id="set_local_pdf_convert" ${s.show_local_pdf_convert_button !== false ? "checked" : ""}><span class="track"></span></label>
        </div>
      </div>
      <div class="settings-group">
        <div class="switch-row">
          <span class="sw-label">📄 ${t("导出 md 文件")} <i class="info-icon">!<span class="tip">${t("开启后，浏览历史时每条助手回复下方会出现「导出 md 文件」按钮，可将该回复保存为 Markdown 文件。")}</span></i></span>
          <label class="toggle"><input type="checkbox" id="set_export_md" ${s.export_md ? "checked" : ""}><span class="track"></span></label>
        </div>
        <div id="exportMdFields" style="${s.export_md ? "" : "display:none;"}">
          <div class="switch-row">
            <span class="sw-label">${t("md 输出路径")} <i class="info-icon">!<span class="tip">${t("生成 md 文件的输出目录（绝对路径）。")}</span></i></span>
            <input type="text" id="set_export_md_path" value="${esc(s.export_md_path || "")}" placeholder="例如 C:\\Agent_WorkPlace\\md">
          </div>
        </div>
      </div>
      <div class="settings-group">
        <div class="switch-row">
          <span class="sw-label">📤 ${t("开启导出对话功能")} <i class="info-icon">!<span class="tip">${t("开启后，会话选择页底部会出现「导出会话」按钮，可把选中的会话连同所属 multi-agent 配置一起打包导出；主界面也会出现「导入会话」按钮。")}</span></i></span>
          <label class="toggle"><input type="checkbox" id="set_export_session" ${s.export_session_enabled !== false ? "checked" : ""}><span class="track"></span></label>
        </div>
        <div id="exportSessionFields" style="${s.export_session_enabled !== false ? "" : "display:none;"}">
          <div class="switch-row">
            <span class="sw-label">🔐 ${t("导出会话加密")} <i class="info-icon">!<span class="tip">${t("导出的会话会包含该 multi-agent 配置里的模型调用 API key（以及子 agent 的 key、MCP 鉴权头等敏感内容）。若导出文件会离开本机，建议开启加密；开启后导入时必须输入同一个密码。")}</span></i></span>
            <label class="toggle"><input type="checkbox" id="set_export_session_encrypt" ${s.export_session_encrypt ? "checked" : ""}><span class="track"></span></label>
          </div>
          <div id="exportSessionPwFields" style="${s.export_session_encrypt ? "" : "display:none;"}">
            <div class="switch-row">
              <span class="sw-label">${t("配置导出会话加密密码")} <i class="info-icon">!<span class="tip">${t("密码少于 10 个字符时，程序会自动在密码前面补上固定的长前缀再用于加密；导入时输入同样的原始密码即可，不需要自己加前缀。")}</span></i></span>
              <span class="sw-inline">
                <span class="muted" id="set_export_session_pw_state"></span>
                <button class="btn small" id="set_export_session_pw" type="button">${t("配置密码")}</button>
              </span>
            </div>
          </div>
        </div>
      </div>
      <div class="settings-group">
        <div class="switch-row">
          <span class="sw-label">✏️ ${t("开启编辑模式")} <i class="info-icon">!<span class="tip">${t("开启后，会话界面右上角会出现「进入编辑模式」按钮，可编辑历史消息。")}</span></i></span>
          <label class="toggle"><input type="checkbox" id="set_edit_enabled" ${s.edit_mode_enabled !== false ? "checked" : ""}><span class="track"></span></label>
        </div>
        <div id="editFields" style="${s.edit_mode_enabled !== false ? "" : "display:none;"}">
          <div class="switch-row">
            <span class="sw-label">🕰 ${t("历史消息任意时间可编辑")} <i class="info-icon">!<span class="tip">${t("开启后，无论多久远的历史消息都能进入编辑模式编辑；关闭时只编辑最近一轮对话。")}</span></i></span>
            <label class="toggle"><input type="checkbox" id="set_edit_any" ${s.edit_any_history ? "checked" : ""}><span class="track"></span></label>
          </div>
          <div class="switch-row">
            <span class="sw-label">🧩 ${t("历史消息所有类型可编辑")} <i class="info-icon">!<span class="tip">${t("开启后，用户消息、思考过程、工具调用、工具结果都能编辑；关闭时只编辑 AI 回复正文。")}</span></i></span>
            <label class="toggle"><input type="checkbox" id="set_edit_types" ${s.edit_all_message_types ? "checked" : ""}><span class="track"></span></label>
          </div>
        </div>
      </div>
      </div>
      <div class="modal-actions" style="justify-content:flex-start; flex-wrap:wrap;">
        <button class="btn small" id="setInputBox">${t("发送框设置")}</button>
        <button class="btn small" id="setGlobalConfig">${t("全局配置设置")}</button>
        <button class="btn small" id="setAdvanced">${t("进阶设置")}</button>
        <button class="btn small" id="setColorsMenu">🎨 ${t("各式颜色设置")}</button>
        <button class="btn small" id="setChatIdentity">${t("聊天图标及称谓自定义")}</button>
        <button class="btn small" id="setHtmlConfig" style="${(s.export_html || s.export_chain_html !== false || s.show_local_md_convert_button !== false) ? "" : "display:none;"}">${t("HTML 转换配置表")}</button>
        <button class="btn small" id="setChainExport">🧾 ${t("导出消息链为HTML文件")}</button>
        <button class="btn small" id="setToolResultDisplay">${t("工具调用结果显示设置")}</button>
      </div>
      <div class="modal-actions" style="margin-top:10px;">
        <div class="spacer" style="flex:1;"></div>
        <button class="btn" id="setCancel">${t("取消")}</button>
        <button class="btn primary" id="setSave">${t("保存")}</button>
      </div>
    </div>`;
  document.body.appendChild(mask);
  mask.querySelector("#set_mem").addEventListener("change", e => { mask.querySelector("#set_memnum").disabled = !e.target.checked; });
  mask.querySelector("#set_sound").addEventListener("change", e => playSound(e.target.value));
  // 「HTML 转换配置表」同时服务「转换 HTML」（历史消息按钮）、「将本地md转换为HTML」与
  // 「导出消息链为HTML文件」，任一开启即可见。
  const chainExportOn = s.export_chain_html !== false;
  const syncHtmlConfigBtn = () => {
    const on = mask.querySelector("#set_export_html").checked
      || mask.querySelector("#set_local_md_convert").checked
      || chainExportOn;
    mask.querySelector("#setHtmlConfig").style.display = on ? "" : "none";
  };
  // 「HTML 输出路径」同时服务「转换 HTML」与「导出消息链为HTML文件」，任一开启都要能填。
  const syncExportHtmlFields = () => {
    const on = mask.querySelector("#set_export_html").checked || chainExportOn;
    mask.querySelector("#exportHtmlFields").style.display = on ? "" : "none";
  };
  mask.querySelector("#set_export_html").addEventListener("change", e => {
    syncExportHtmlFields();
    syncHtmlConfigBtn();
  });
  mask.querySelector("#set_local_md_convert").addEventListener("change", syncHtmlConfigBtn);
  mask.querySelector("#setChainExport").onclick = () => { mask.remove(); openChainExportSettings(); };
  mask.querySelector("#set_export_md").addEventListener("change", e => {
    mask.querySelector("#exportMdFields").style.display = e.target.checked ? "" : "none";
  });
  mask.querySelector("#set_export_session").addEventListener("change", e => {
    mask.querySelector("#exportSessionFields").style.display = e.target.checked ? "" : "none";
  });
  mask.querySelector("#set_export_session_encrypt").addEventListener("change", e => {
    mask.querySelector("#exportSessionPwFields").style.display = e.target.checked ? "" : "none";
  });
  // 密码单独用一个浮层配置：设置面板里只放一个按钮 + 状态，避免窄窗口下输入框被挤成一条缝。
  let exportPassword = String(s.export_session_password || "");
  const renderExportPasswordState = () => {
    const el = mask.querySelector("#set_export_session_pw_state");
    if (!el) return;
    el.textContent = exportPassword
      ? t("已设置（{n} 个字符）").replace("{n}", String(exportPassword.length))
      : t("未设置");
  };
  renderExportPasswordState();
  mask.querySelector("#set_export_session_pw").onclick = () => {
    openExportPasswordModal(exportPassword, (value) => {
      exportPassword = value;
      renderExportPasswordState();
      toast(t("密码已记录，点「保存」后生效"));
    });
  };
  mask.querySelector("#set_edit_enabled").addEventListener("change", e => {
    mask.querySelector("#editFields").style.display = e.target.checked ? "" : "none";
  });

  const sendSel = mask.querySelector("#set_send");
  const newlineSel = mask.querySelector("#set_newline");
  const updateNewline = () => {
    const sk = sendSel.value;
    newlineSel.querySelectorAll("option").forEach(o => { o.disabled = (o.value === sk && sk !== "mouse_only"); });
    if (newlineSel.selectedOptions[0] && newlineSel.selectedOptions[0].disabled) {
      newlineSel.value = newlineSel.querySelector("option:not([disabled])").value;
    }
  };
  sendSel.addEventListener("change", updateNewline);
  updateNewline();

  mask.querySelector("#setCancel").onclick = () => mask.remove();
  mask.querySelector("#setInputBox").onclick = () => { mask.remove(); openInputBoxSettings(); };
  mask.querySelector("#setGlobalConfig").onclick = () => { mask.remove(); openGlobalConfigSettings(); };
  mask.querySelector("#setAdvanced").onclick = () => { mask.remove(); openAdvancedSettings(); };
  mask.querySelector("#setColorsMenu").onclick = () => { mask.remove(); openAllColorsSettings(); };
  mask.querySelector("#setChatIdentity").onclick = () => { mask.remove(); openChatIdentitySettings(); };
  mask.querySelector("#setHtmlConfig").onclick = () => { mask.remove(); openHtmlConfigSettings(); };
  mask.querySelector("#setToolResultDisplay").onclick = () => { mask.remove(); openToolResultDisplaySettings(); };
  mask.querySelector("#setSave").onclick = async () => {
    try {
      await saveSettings({
        ...s,
        warn_unsaved_changes: mask.querySelector("#set_warn").checked,
        memory_attach: mask.querySelector("#set_mem").checked,
        num_memories_attached: +mask.querySelector("#set_memnum").value || 3,
        notification_sound: mask.querySelector("#set_sound").value,
        send_key: sendSel.value,
        newline_key: newlineSel.value,
        show_placeholders: mask.querySelector("#set_ph").checked,
        bare_math_detect: mask.querySelector("#set_baremath").checked,
        aggressive_math_detect: mask.querySelector("#set_aggressive_math").checked,
        render_user_message_math: mask.querySelector("#set_user_msg_math").checked,
        export_html: mask.querySelector("#set_export_html").checked,
        export_html_path: mask.querySelector("#set_export_html_path").value,
        show_local_md_convert_button: mask.querySelector("#set_local_md_convert").checked,
        show_local_pdf_convert_button: mask.querySelector("#set_local_pdf_convert").checked,
        export_md: mask.querySelector("#set_export_md").checked,
        export_md_path: mask.querySelector("#set_export_md_path").value,
        export_session_enabled: mask.querySelector("#set_export_session").checked,
        export_session_encrypt: mask.querySelector("#set_export_session_encrypt").checked,
        export_session_password: exportPassword,
        edit_mode_enabled: mask.querySelector("#set_edit_enabled").checked,
        edit_any_history: mask.querySelector("#set_edit_any").checked,
        edit_all_message_types: mask.querySelector("#set_edit_types").checked,
        auto_scroll_on_send: mask.querySelector("#set_autoscroll").checked,
        browser_takeover_intro_popup: mask.querySelector("#set_browser_popup").checked,
        show_browser_stop_ball: mask.querySelector("#set_stop_ball").checked,
        summary_token_percent: Math.min(100, Math.max(1, +mask.querySelector("#set_summary_pct").value || 20)),
        proactive_summary_custom_percent: mask.querySelector("#set_summary_custom").checked,
      });
      mask.remove();
      toast(t("设置已保存"));
    } catch (e) { toast(e.message, true); }
  };
}

async function openInputBoxSettings() {
  let s;
  try { s = await getSettings(); } catch (e) { toast(e.message, true); return; }
  const mask = document.createElement("div");
  mask.className = "modal-mask";
  mask.innerHTML = `
    <div class="modal" style="width:520px;" data-modal-key="inputBox">
      <h3>💬 ${t("发送框设置")}</h3>
      <div class="muted" style="margin-bottom:10px;">${t("用于集中管理聊天输入框相关的显示与注入开关。")}</div>
      <div class="switch-row">
        <span class="sw-label">${t("显示「注入当前日期」按钮")} <i class="info-icon">!<span class="tip">${t("开启后，聊天输入框右侧会出现「注入当前日期」按钮；开启该按钮后，发送消息时会在用户消息前面拼接当前日期。")}</span></i></span>
        <label class="toggle"><input type="checkbox" id="set_date_inject" ${s.show_date_inject_button !== false ? "checked" : ""}><span class="track"></span></label>
      </div>
      <div class="switch-row">
        <span class="sw-label">${t("显示「注入当前时间」按钮")} <i class="info-icon">!<span class="tip">${t("开启后，聊天输入框右侧会出现「注入当前时间」按钮；开启该按钮后，发送消息时会在用户消息前面拼接当前时间。")}</span></i></span>
        <label class="toggle"><input type="checkbox" id="set_time_inject" ${s.show_time_inject_button !== false ? "checked" : ""}><span class="track"></span></label>
      </div>
      <div class="switch-row">
        <span class="sw-label">${t("显示「代码输入模式」按钮")} <i class="info-icon">!<span class="tip">${t("开启后，聊天输入框右侧会出现「代码输入模式」按钮；开启该按钮后，在输入框内按 Tab 会插入 4 个空格（而不是切换焦点）。")}</span></i></span>
        <label class="toggle"><input type="checkbox" id="set_code_input" ${s.show_code_input_button !== false ? "checked" : ""}><span class="track"></span></label>
      </div>
      <div class="switch-row">
        <span class="sw-label">${t("开启常用prompt注入功能")} <i class="info-icon">!<span class="tip">${t("开启后，会话页会出现「注入常用prompt」「编辑会话常用prompt」按钮，主界面会出现「编辑全局常用prompt」按钮；关闭后这三个按钮都不再显示，但已保存的全局常用 prompt 库与每个会话的设置都会一直保留。")}</span></i></span>
        <label class="toggle"><input type="checkbox" id="set_common_prompt" ${s.common_prompt_enabled !== false ? "checked" : ""}><span class="track"></span></label>
      </div>
      <div class="modal-actions">
        <button class="btn" id="ibCancel">${t("返回")}</button>
        <button class="btn primary" id="ibSave">${t("保存")}</button>
      </div>
    </div>`;
  document.body.appendChild(mask);
  mask.querySelector("#ibCancel").onclick = () => { mask.remove(); openSettings(); };
  mask.querySelector("#ibSave").onclick = async () => {
    try {
      await saveSettings({
        ...s,
        show_date_inject_button: mask.querySelector("#set_date_inject").checked,
        show_time_inject_button: mask.querySelector("#set_time_inject").checked,
        show_code_input_button: mask.querySelector("#set_code_input").checked,
        common_prompt_enabled: mask.querySelector("#set_common_prompt").checked,
      });
      mask.remove();
      toast(t("设置已保存"));
    } catch (e) { toast(e.message, true); }
  };
}

async function openGlobalConfigSettings() {
  let migration = null;
  try { migration = await api("/api/store-migrations?probe=0"); } catch (e) { /* 迁移状态拿不到不影响其它设置 */ }
  const migrationCount = migration && migration.sources ? migration.sources.length : 0;
  const currentStoreDb = (migration && migration.current_database) || "Long_Term_Memory";

  const mask = document.createElement("div");
  mask.className = "modal-mask";
  mask.innerHTML = `
    <div class="modal" style="width:560px;" data-modal-key="globalConfig">
      <h3>🌍 ${t("全局配置设置")}</h3>
      <div class="muted" style="margin-bottom:10px;line-height:1.65;">${t("用于集中管理全局 postgres、store 数据库、embedding 与自动（及主动）总结设置。")}</div>
      <div class="conn-example" style="margin-bottom:12px;">🧠 ${t("当前全局 store 数据库：")}<code>${esc(currentStoreDb)}</code></div>
      <div class="modal-actions" style="justify-content:flex-start; flex-wrap:wrap;">
        <button class="btn small" id="gcPg">${t("全局postgres连接设置")}</button>
        <button class="btn small" id="gcStoreDb">${t("全局store数据库名称")}</button>
        <button class="btn small" id="gcEmb">${t("全局embedding模型设置")}</button>
        <button class="btn small" id="gcSum">${t("全局自动（及主动）总结设置")}</button>
        ${migrationCount ? `<button class="btn small" id="gcMigrate">${t("迁移旧 store 数据库")}（${migrationCount}）</button>` : ""}
      </div>
      <div class="modal-actions">
        <button class="btn" id="gcCancel">${t("返回")}</button>
      </div>
    </div>`;
  document.body.appendChild(mask);
  mask.querySelector("#gcCancel").onclick = () => { mask.remove(); openSettings(); };
  mask.querySelector("#gcPg").onclick = () => { mask.remove(); openGlobalPostgresSettings(() => openGlobalConfigSettings()); };
  mask.querySelector("#gcStoreDb").onclick = () => { mask.remove(); openGlobalStoreDatabaseSettings(() => openGlobalConfigSettings()); };
  mask.querySelector("#gcEmb").onclick = () => { mask.remove(); openGlobalEmbeddingSettings(() => openGlobalConfigSettings()); };
  mask.querySelector("#gcSum").onclick = () => { mask.remove(); openGlobalSummarySettings(() => openGlobalConfigSettings()); };
  if (migrationCount) {
    mask.querySelector("#gcMigrate").onclick = () => { mask.remove(); openStoreMigrationModal(() => openGlobalConfigSettings()); };
  }
}

async function openGlobalStoreDatabaseSettings(back) {
  let s;
  try { s = await getSettings(); } catch (e) { toast(e.message, true); return; }
  const current = s.global_store_database || "Long_Term_Memory";

  const mask = document.createElement("div");
  mask.className = "modal-mask";
  mask.innerHTML = `
    <div class="modal" style="width:540px;" data-modal-key="globalStoreDatabase">
      <h3>🧠 ${t("全局store数据库名称")}</h3>
      <div class="muted" style="margin-bottom:10px;line-height:1.7;">
        <p style="margin:0 0 6px;">${t("所有 multi-agent 的长期记忆都统一存放在这个 PostgreSQL 数据库里；不同 multi-agent 是否共用记忆只由内部的命名空间决定。")}</p>
        <p style="margin:0;">${t("修改名称会直接把现有数据库改名（ALTER DATABASE RENAME），已有记忆会一并保留，不会新建再迁移。")}</p>
      </div>
      <div class="field full">
        <label>${t("store 数据库名称")} ${info("默认 Long_Term_Memory；只能包含字母、数字、下划线或连字符。")}</label>
        <input id="gsdb_name" value="${esc(current)}" placeholder="Long_Term_Memory">
        <span class="hint">${t("默认 Long_Term_Memory。改名后，所有 multi-agent 的长期记忆会继续使用改名后的数据库。")}</span>
      </div>
      <div class="modal-actions">
        <button class="btn" id="gsdbCancel">${t("返回")}</button>
        <button class="btn primary" id="gsdbSave">${t("保存")}</button>
      </div>
    </div>`;
  document.body.appendChild(mask);

  const close = () => mask.remove();
  mask.querySelector("#gsdbCancel").onclick = () => { close(); (back || openSettings)(); };
  mask.addEventListener("click", (e) => { if (e.target === mask) close(); });

  mask.querySelector("#gsdbSave").onclick = async () => {
    const name = (mask.querySelector("#gsdb_name").value || "").trim();
    if (!/^[A-Za-z0-9_][A-Za-z0-9_-]{0,62}$/.test(name)) {
      toast(t("store 数据库名称只能包含字母、数字、下划线或连字符，且必须以字母、数字或下划线开头"), true);
      return;
    }
    if (["postgres", "template0", "template1"].includes(name.toLowerCase())) {
      toast(t("「postgres」等系统库名称不能作为 store 数据库"), true);
      return;
    }
    if (name === current) { close(); (back || openSettings)(); return; }
    try {
      await saveSettings({ ...s, global_store_database: name });
      close();
      toast(t("全局 store 数据库已更新"));
      (back || openSettings)();
    } catch (e) { toast(e.message, true); }
  };
}

async function openStoreMigrationModal(back, auto = false) {
  let data;
  try { data = await api("/api/store-migrations"); } catch (e) { toast(e.message, true); return; }
  if (!data.sources || !data.sources.length) {
    if (!auto) {
      toast(t("没有需要迁移的旧 store 数据库"));
      (back || openSettings)();
    }
    return;
  }

  const mask = document.createElement("div");
  mask.className = "modal-mask";
  mask.innerHTML = `
    <div class="modal" style="width:640px;max-height:84vh;overflow:auto;" data-modal-key="storeMigration">
      <h3>📦 ${t("迁移旧 store 数据库")}</h3>
      <div class="muted" style="margin-bottom:10px;line-height:1.7;">
        <p style="margin:0 0 6px;">${t("旧版本允许每个 multi-agent 使用不同的 store 数据库。现在长期记忆统一存放到：")}<code>${esc(data.current_database)}</code>${t("。")}</p>
        <p style="margin:0 0 6px;">${t("迁移会把原数据库里的记忆复制到当前库，并允许修改「新数据库中的 namespace」。复制并校验成功后，程序会删除原数据库；系统库 postgres 永不删除。")}</p>
        <p style="margin:0;">${t("迁移前会先按连接前缀识别服务器（host:port）：同一 host:port 才是同一台 PostgreSQL；pgAdmin 里的「服务器」名字只是连接配置的显示名，不改变数据位置。")}</p>
      </div>
      <div id="migrationList">
        ${data.sources.map(src => {
          const nsRows = (src.namespaces || []).map(n => `
            <div class="migration-row" data-source-ns="${esc(n.source)}">
              <code>${esc(n.source)}</code>
              <span class="migration-arrow">→</span>
              <input data-migration-target value="${esc(n.target)}" placeholder="${esc(n.source)}">
            </div>`).join("");
          return `
            <div class="migration-source" data-source-id="${esc(src.id)}">
              <div class="migration-source-head">
                <b>${t("服务器：")}</b><code>${esc(src.server || t("（未知）"))}</code>
                <b>${t("原数据库：")}</b><code>${esc(src.database)}</code>
                ${src.is_system ? `<span class="migration-tag">${t("系统库，不删除")}</span>` : ""}
                ${src.agents && src.agents.length ? `<span class="muted">（${t("使用它的 multi-agent：")}${esc(src.agents.join("、"))}）</span>` : ""}
              </div>
              ${src.error ? `<div class="err-hint">⚠ ${esc(src.error)}</div>` : ""}
              ${nsRows ? `<div class="migration-rows">${nsRows}</div>` : (src.error ? "" : `<div class="muted">${t("没有可迁移的记忆条目。")}</div>`)}
              <div class="migration-source-actions">
                <button class="btn small" data-remove-source="${esc(src.id)}">${t("移除这条迁移记录")}</button>
              </div>
            </div>`;
        }).join("")}
      </div>
      <div class="modal-actions">
        <button class="btn" id="migrationCancel">${auto ? t("稍后再说") : t("返回")}</button>
        <button class="btn primary" id="migrationRun">${t("开始迁移")}</button>
      </div>
    </div>`;
  document.body.appendChild(mask);

  const close = () => mask.remove();
  const leave = () => { close(); if (back) back(); };
  mask.querySelector("#migrationCancel").onclick = leave;
  mask.addEventListener("click", (e) => { if (e.target === mask) close(); });

  mask.querySelectorAll("[data-remove-source]").forEach(btn => {
    btn.onclick = async () => {
      if ((await askConfirm(t("确定移除这条迁移记录吗？只会删除记录，不会删除数据库里的任何数据。"))) !== "yes") return;
      try {
        await api(`/api/store-migrations/${encodeURIComponent(btn.dataset.removeSource)}`, { method: "DELETE" });
        close();
        openStoreMigrationModal(back, auto);
      } catch (e) { toast(e.message, true); }
    };
  });

  mask.querySelector("#migrationRun").onclick = async () => {
    const sources = $$(".migration-source", mask).map(box => ({
      id: box.dataset.sourceId,
      namespaces: $$(".migration-row", box).map(row => ({
        source: row.dataset.sourceNs,
        target: (row.querySelector("[data-migration-target]").value || "").trim(),
      })),
    })).filter(s => s.namespaces.length);
    if (!sources.length) { toast(t("没有可迁移的记忆条目"), true); return; }
    for (const s of sources) {
      for (const n of s.namespaces) {
        if (!n.target) { toast(t("新的命名空间不能为空"), true); return; }
      }
    }
    if ((await askConfirm(t("即将把记忆复制到当前 store 数据库，并在校验成功后删除原数据库。确定开始迁移吗？"))) !== "yes") return;
    const btn = mask.querySelector("#migrationRun");
    btn.disabled = true;
    btn.textContent = t("迁移中…");
    try {
      const res = await api("/api/store-migrations/run", { method: "POST", body: JSON.stringify({ sources }) });
      const failed = (res.results || []).filter(r => r.status === "failed");
      if (failed.length) {
        toast(`${t("有迁移失败：")}${failed[0].message}`, true);
        close();
        openStoreMigrationModal(back, auto);
        return;
      }
      toast(t("迁移完成"));
      close();
      if (res.remaining > 0) openStoreMigrationModal(back, auto);
      else if (back) back();
    } catch (e) {
      btn.disabled = false;
      btn.textContent = t("开始迁移");
      toast(e.message, true);
    }
  };
}

async function maybePromptStoreMigration() {
  // 启动时最多探测 3 次：数据库服务/源库可能还在启动，避免一上来就弹「无法连接」。
  for (let i = 0; i < 3; i++) {
    try {
      const data = await api("/api/store-migrations");
      if (!data.sources || !data.sources.length || data.prompted) return;
      const reachable = data.sources.some(s => s.exists || (s.namespaces && s.namespaces.length));
      if (!reachable) {
        if (i < 2) { await sleep(2500); continue; }
        return;
      }
      await openStoreMigrationModal(null, true);
      await api("/api/store-migrations/prompted", { method: "POST" });
      return;
    } catch (e) {
      return;
    }
  }
}


async function importLocalPrefsFlow() {
  if (typeof window.__importLocalPrefs !== "function") { toast(t("导入失败：设置桥接未加载"), true); return; }
  if ((await askConfirm(t("将当前界面的本机设置（隐藏列表、卡片外观等）上传到后端保存，用于从旧浏览器迁移。确定继续？"))) !== "yes") return;
  try { await window.__importLocalPrefs(); toast(t("已导入本机设置")); } catch (e) { toast(e.message, true); }
}

async function openSensitiveForm() {
  let s;
  try { s = await getSettings(); } catch (e) { toast(e.message, true); return; }
  const mask = document.createElement("div");
  mask.className = "modal-mask";
  mask.innerHTML = `
    <div class="modal sensitive-modal" data-modal-key="sensitive">
      <h3>🔐 ${t("编辑敏感信息表单")}</h3>
      <div class="muted" style="margin-bottom:10px;">${esc(t("用于浏览器接管：Agent 遇到表单类「可填入元素」时填 <名称>，后台会替换成右侧的真实内容；左侧填「名称」，右侧填「真实内容」。表单里没有的名称会按 Agent 原文原样填入。"))}</div>
      <div class="sensitive-head"><span>${t("信息名称（表项）")}</span><span>${t("实际填入内容")}</span><span></span><span></span></div>
      <div id="sensitiveRows"></div>
      <div class="modal-actions">
        <button class="btn" id="sensCancel">${t("取消")}</button>
        <button class="btn primary" id="sensSave">${t("保存")}</button>
      </div>
    </div>`;
  document.body.appendChild(mask);

  const rowsEl = mask.querySelector("#sensitiveRows");

  function addRow(name = "", value = "", afterEl = null) {
    const row = document.createElement("div");
    row.className = "sensitive-row";
    row.innerHTML = `
      <input class="sens-name" placeholder="${t("例如 姓名")}" value="${esc(name)}">
      <input class="sens-value" placeholder="${t("例如 张三")}" value="${esc(value)}">
      <button class="btn small sens-minus" type="button" title="${t("删除本行")}">−</button>
      <button class="btn small sens-plus" type="button" title="${t("在下方新增一行")}">+</button>`;
    row.querySelector(".sens-minus").onclick = async () => {
      // 破坏性操作：删行也要再确认一次（确认后才从表单移除；点「保存」才真正落盘）
      const ans = await askConfirm(t("确定删除这一行敏感信息吗？"), {
        buttons: [{ v: "no", label: t("取消") }, { v: "yes", label: t("删除"), danger: true }],
      });
      if (ans !== "yes") return;
      row.remove();
    };
    row.querySelector(".sens-plus").onclick = () => addRow("", "", row);
    if (afterEl && afterEl.parentNode === rowsEl) afterEl.after(row);
    else rowsEl.appendChild(row);
    return row;
  }

  const initial = (s.sensitive_info || []);
  if (initial.length) initial.forEach(e => addRow(e.name || "", e.value || ""));
  else addRow();

  mask.querySelector("#sensCancel").onclick = () => mask.remove();
  mask.querySelector("#sensSave").onclick = async () => {
    try {
      const sensitive_info = $$(".sensitive-row", rowsEl)
        .map(r => ({
          name: r.querySelector(".sens-name").value.trim(),
          value: r.querySelector(".sens-value").value,
        }))
        .filter(e => e.name);
      await saveSettings({ ...s, sensitive_info });
      mask.remove();
      toast(t("设置已保存"));
    } catch (e) { toast(e.message, true); }
  };
}

/* ================= 常用 prompt 编辑弹窗（全局库 / 会话「直接输入」共用） =================
   独立浮层：自带「保存」按钮；尺寸/位置由通用浮层系统按 data-modal-key 单独记忆
   （左上/右下角把手改大小、拖标题移动，下次打开保持）。 */
function openCommonPromptEditor({ title, initialText, onSave }) {
  return new Promise((resolve) => {
    const mask = document.createElement("div");
    mask.className = "modal-mask";
    mask.innerHTML = `
      <div class="modal common-prompt-editor" data-modal-key="commonPromptEditor"
           style="width:min(640px, calc(100vw - 32px)); height:min(460px, calc(100vh - 32px));">
        <h3>${esc(title)}</h3>
        <textarea id="cpEditorText" spellcheck="false" placeholder="${t("例如：请用简体中文回答，先给结论再给理由。")}"></textarea>
        <div class="modal-actions">
          <button class="btn" id="cpEditorCancel">${t("取消")}</button>
          <button class="btn primary" id="cpEditorSave">${t("保存")}</button>
        </div>
      </div>`;
    document.body.appendChild(mask);

    const ta = mask.querySelector("#cpEditorText");
    const saveBtn = mask.querySelector("#cpEditorSave");
    ta.value = initialText || "";   // 用 value 赋值，避免多行文本被 HTML 解析吞掉首行
    let closed = false;
    const close = () => { if (closed) return; closed = true; mask.remove(); };
    mask.querySelector("#cpEditorCancel").onclick = () => { close(); resolve(null); };
    mask.addEventListener("click", (e) => { if (e.target === mask) { close(); resolve(null); } });
    saveBtn.onclick = async () => {
      const text = ta.value.trim();
      if (!text) { toast(t("常用 prompt 不能为空"), true); ta.focus(); return; }
      saveBtn.disabled = true;
      try {
        await onSave(text);
        close();
        resolve(text);
      } catch (e) {
        toast(e.message, true);
      } finally { saveBtn.disabled = false; }
    };
    ta.focus();
    try { ta.setSelectionRange(ta.value.length, ta.value.length); } catch (e) {}
  });
}

/* ================= 全局常用 prompt 库（每条一个预览框 + 独立编辑弹窗） ================= */

async function openGlobalPromptModal() {
  let s;
  try { s = await getSettings(); } catch (e) { toast(e.message, true); return; }
  const mask = document.createElement("div");
  mask.className = "modal-mask";
  mask.innerHTML = `
    <div class="modal common-prompt-modal" data-modal-key="globalPrompt">
      <h3>📝 ${t("编辑全局常用prompt")}</h3>
      <div class="muted" style="margin-bottom:10px;">${esc(t("每条常用 prompt 显示为一个预览框（最多三行，超出部分不显示）；点框内内容会打开一个独立的编辑窗口，在编辑窗口里点「保存」即生效。"))}</div>
      <div class="common-prompt-head"><span>${t("常用 prompt 内容")}</span><span></span></div>
      <div id="globalPromptRows"></div>
      <div class="modal-actions">
        <button class="btn small" id="gpAdd">+ ${t("新增一条")}</button>
        <div class="spacer" style="flex:1;"></div>
        <button class="btn" id="gpClose">${t("关闭")}</button>
      </div>
    </div>`;
  document.body.appendChild(mask);

  const rowsEl = mask.querySelector("#globalPromptRows");
  const list = () => (Array.isArray(s.common_prompts) ? s.common_prompts : []);

  // 预览框只读（最多三行）；点击框 -> 打开独立编辑弹窗改这一条
  function paint() {
    rowsEl.innerHTML = "";
    const items = list();
    if (!items.length) {
      rowsEl.innerHTML = `<div class="muted" style="padding:6px 2px;">${esc(t("全局常用prompt库为空：点下方「+ 新增一条」添加。"))}</div>`;
      return;
    }
    items.forEach((entry) => {
      const row = document.createElement("div");
      row.className = "common-prompt-row";

      const box = document.createElement("div");
      box.className = "cp-box";
      box.title = t("点击编辑");
      box.tabIndex = 0;
      box.setAttribute("role", "button");
      // 三行裁切放在内层（内层没有 padding，裁切边界正好=内容盒），否则 Chromium 会把
      // 第 4 行露进外层底部内边距里（看起来像半行被切断的残字）。
      const txt = document.createElement("span");
      txt.className = "cp-box-text";
      txt.textContent = String(entry.text || "");
      box.appendChild(txt);
      box.onclick = () => editEntry(entry);
      box.onkeydown = (e) => {
        if (e.key === "Enter" || e.key === " ") { e.preventDefault(); editEntry(entry); }
      };

      // 删除：文字按钮（不再用「−」图标）；新增统一走底部「+ 新增一条」。
      const del = document.createElement("button");
      del.className = "btn small danger cp-del";
      del.type = "button";
      del.textContent = t("删除");
      del.onclick = () => removeEntry(entry);

      row.append(box, del);
      rowsEl.appendChild(row);
    });
  }

  function editEntry(entry) {
    openCommonPromptEditor({
      title: t("编辑常用prompt"),
      initialText: entry.text,
      onSave: async (text) => {
        const next = list().map(p => (p.id === entry.id ? { ...p, text } : p));
        s = await saveSettings({ ...s, common_prompts: next });
        paint();
        toast(t("已保存常用 prompt"));
      },
    });
  }

  // 新增：打开空编辑框，保存时才真正插入（取消则什么也不写）
  function addEntry(pos) {
    openCommonPromptEditor({
      title: t("新增常用prompt"),
      initialText: "",
      onSave: async (text) => {
        const next = list().slice();
        const at = Math.min(Math.max(0, pos | 0), next.length);
        next.splice(at, 0, { id: "", text });   // id 由后端按内容生成稳定标识
        s = await saveSettings({ ...s, common_prompts: next });
        paint();
        toast(t("已保存常用 prompt"));
      },
    });
  }

  // 删除：多弹一次确认；删除后指向它的会话自动回到「未设置」（后端解析不到即空）
  async function removeEntry(entry) {
    const ans = await askConfirm(t("确定删除这条常用 prompt？删除后，指向它的会话会回到「未设置」。"), {
      buttons: [{ v: "no", label: t("取消") }, { v: "yes", label: t("删除"), danger: true }],
    });
    if (ans !== "yes") return;
    try {
      const next = list().filter(p => p.id !== entry.id);
      s = await saveSettings({ ...s, common_prompts: next });
      paint();
      toast(t("已删除该条常用 prompt"));
    } catch (e) { toast(e.message, true); }
  }

  const close = () => mask.remove();
  mask.querySelector("#gpClose").onclick = close;
  mask.querySelector("#gpAdd").onclick = () => addEntry(list().length);
  mask.addEventListener("click", (e) => { if (e.target === mask) close(); });
  paint();
}

/* ================= 会话常用 prompt（从全局库选取 / 行内编辑·删除 / 直接输入新建一条） ================= */

async function openSessionPromptModal(currentRef, onSaved) {
  if (!S.agentId || !S.threadId) return;
  let s;
  try { s = await getSettings(); } catch (e) { toast(e.message, true); return; }
  // 全局库每次都从 s 现算：行内「编辑」「删除」直接改全局库，会话侧只存「指向哪一条」的指针。
  const lib = () => (Array.isArray(s.common_prompts) ? s.common_prompts : [])
    .filter(p => p && String(p.text || "").trim());
  const curRef = String(currentRef || "");          // 打开时会话指向哪一条（只有点「保存」才改指针）
  let selectedId = lib().some(p => p.id === curRef) ? curRef : "";

  const mask = document.createElement("div");
  mask.className = "modal-mask";
  mask.innerHTML = `
    <div class="modal common-prompt-modal" data-modal-key="sessionPrompt">
      <h3>📝 ${t("编辑会话常用prompt")}</h3>
      <div class="muted" style="margin-bottom:8px;">${esc(t("从下方全局库中选取一条，作为当前会话的常用 prompt。保存的是「指向该条的指针」：以后在主界面改了这一条，本会话会跟着一起变（该条被删除则本会话回到「未设置」）。每条右侧的「编辑」「删除」会直接修改全局库，删除后所有指向它的会话都会回到「未设置」。"))}</div>
      <div class="common-prompt-list" id="cpList"></div>
      <div class="modal-actions">
        <button class="btn" id="cpDirect">✏️ ${t("直接输入")}</button>
        <button class="btn" id="cpClear">${t("清空（不设置）")}</button>
        <div class="spacer" style="flex:1;"></div>
        <button class="btn" id="cpCancel">${t("取消")}</button>
        <button class="btn primary" id="cpSave">${t("保存")}</button>
      </div>
    </div>`;
  document.body.appendChild(mask);

  const listEl = mask.querySelector("#cpList");
  // 每条常用 prompt 最多显示多少行（超出以省略号结尾）：取自进阶设置，纯展示用。
  // 通过 CSS 变量传给 .cp-item-text 的 -webkit-line-clamp，见 app.css。
  const rawPreviewLines = parseInt(s.common_prompt_preview_lines, 10);
  const previewLines = Number.isFinite(rawPreviewLines)
    ? Math.min(50, Math.max(1, rawPreviewLines))
    : 10;
  mask.querySelector(".modal.common-prompt-modal")
    .style.setProperty("--cp-preview-lines", String(previewLines));

  function paintList() {
    listEl.innerHTML = "";
    const items = lib();
    if (!items.length) {
      listEl.innerHTML = `<div class="muted">${esc(t("全局常用prompt库为空：可点「直接输入」新建一条，或先到主界面「编辑全局常用prompt」新增条目。"))}</div>`;
      return;
    }
    items.forEach((entry) => {
      const item = document.createElement("div");
      item.className = "common-prompt-item" + (entry.id === selectedId ? " sel" : "");

      // 点文本 = 选取（与原逻辑一致）；行内按钮 stopPropagation，不会误触选取
      const txt = document.createElement("div");
      txt.className = "cp-item-text";
      txt.textContent = String(entry.text || "");

      const edit = document.createElement("button");
      edit.className = "btn small cp-item-edit";
      edit.type = "button";
      edit.textContent = t("编辑");
      edit.onclick = (e) => { e.stopPropagation(); editEntry(entry); };

      const del = document.createElement("button");
      del.className = "btn small danger cp-item-del";
      del.type = "button";
      del.textContent = t("删除");
      del.onclick = (e) => { e.stopPropagation(); removeEntry(entry); };

      const acts = document.createElement("div");
      acts.className = "cp-item-actions";
      acts.append(edit, del);

      item.append(txt, acts);
      item.onclick = () => { selectedId = entry.id; paintList(); };
      listEl.appendChild(item);
    });
  }
  paintList();

  // 行内「编辑」：直接改全局库里的这一条（指针不变，所有指向它的会话一起变）
  function editEntry(entry) {
    openCommonPromptEditor({
      title: t("编辑常用prompt"),
      initialText: entry.text,
      onSave: async (text) => {
        const cur = await getSettings();     // 取最新整份设置，spread 全量保存（ID06/ID87）
        const all = Array.isArray(cur.common_prompts) ? cur.common_prompts.slice() : [];
        const idx = all.findIndex(p => p.id === entry.id);
        if (idx < 0) throw new Error(t("这条常用 prompt 已不存在，请关闭后重新打开"));
        all[idx] = { ...all[idx], text };
        s = await saveSettings({ ...cur, common_prompts: all });
        paintList();
        // 本会话正指向这一条：指针没变，只是内容变了 —— 同步聊天页的灰字提示
        if (entry.id === curRef && onSaved) onSaved(entry.id, text);
        toast(t("已保存常用 prompt"));
      },
    });
  }

  // 行内「删除」：从全局库删除（多弹一次确认）；当前会话若正指向它，回到「未设置」
  async function removeEntry(entry) {
    const isCur = entry.id === curRef;
    const ans = await askConfirm(
      isCur
        ? t("确定删除这条常用 prompt（当前会话正在使用）？删除后，本会话和所有指向它的会话都会回到「未设置」。")
        : t("确定删除这条常用 prompt？删除后，指向它的会话会回到「未设置」。"),
      { buttons: [{ v: "no", label: t("取消") }, { v: "yes", label: t("删除"), danger: true }] },
    );
    if (ans !== "yes") return;
    try {
      const cur = await getSettings();
      const all = Array.isArray(cur.common_prompts) ? cur.common_prompts : [];
      s = await saveSettings({ ...cur, common_prompts: all.filter(p => p.id !== entry.id) });
      if (selectedId === entry.id) selectedId = "";
      paintList();
      if (isCur && onSaved) onSaved("", "");   // 指针解析不到 = 未设置（不需要清理任何其它会话）
      toast(isCur ? t("已删除该条常用 prompt，当前会话已回到「未设置」") : t("已删除该条常用 prompt"));
    } catch (e) { toast(e.message, true); }
  }

  const close = () => mask.remove();
  mask.querySelector("#cpCancel").onclick = close;
  mask.addEventListener("click", (e) => { if (e.target === mask) close(); });

  // 写入「本会话指向哪一条」的指针（空串 = 清空/未设置）
  const putRef = (ref) => api(
    `/api/agents/${encodeURIComponent(S.agentId)}/threads/${encodeURIComponent(S.threadId)}/common-prompt`,
    { method: "PUT", body: JSON.stringify({ ref }) },
  );

  // 「清空（不设置）」：该会话回到「未设置」，注入按钮变灰不可点
  mask.querySelector("#cpClear").onclick = async () => {
    try {
      await putRef("");
      close();
      if (onSaved) onSaved("", "");
      toast(t("已清空当前会话的常用 prompt"));
    } catch (e) { toast(e.message, true); }
  };

  // 「直接输入」：按钮（不再是蓝点单选）→ 打开独立编辑弹窗；保存后这是**新建的一条全局
  // 常用 prompt**，并让当前会话指向它（指针语义：以后在全局库里改，这里一起变）。
  mask.querySelector("#cpDirect").onclick = () => {
    openCommonPromptEditor({
      title: t("直接输入常用prompt"),
      initialText: "",
      onSave: async (text) => {
        const curSettings = await getSettings();
        const next = (Array.isArray(curSettings.common_prompts) ? curSettings.common_prompts.slice() : []);
        next.push({ id: "", text });   // id 由后端按内容生成稳定标识
        const saved = await saveSettings({ ...curSettings, common_prompts: next });
        const all = Array.isArray(saved.common_prompts) ? saved.common_prompts : [];
        const added = all[all.length - 1];   // 新条目追加在末尾
        if (!added || !added.id) throw new Error(t("新增常用 prompt 失败"));
        await putRef(added.id);
        close();
        if (onSaved) onSaved(added.id, added.text);
        toast(t("已保存当前会话的常用 prompt"));
      },
    });
  };

  mask.querySelector("#cpSave").onclick = async () => {
    const entry = lib().find(p => p.id === selectedId);
    if (!entry) { toast(t("请先选取一条常用 prompt"), true); return; }
    try {
      await putRef(entry.id);
      close();
      if (onSaved) onSaved(entry.id, entry.text);
      toast(t("已保存当前会话的常用 prompt"));
    } catch (e) { toast(e.message, true); }
  };
}

async function openAdvancedSettings() {
  let s;
  try { s = await getSettings(); } catch (e) { toast(e.message, true); return; }
  // 「消息目录小标题居中显示」的默认值跟随「消息目录单条多行显示」：多行开 → 左对齐（不勾），
  // 多行关 → 居中（勾）。settings 里存 null / 缺失 = 仍然跟随；存布尔值 = 用户已显式指定。
  let msgDrawerSubCenterAuto = typeof s.msg_drawer_sub_center !== "boolean";
  const msgDrawerSubCenterInitial = msgDrawerSubCenterAuto
    ? s.msg_drawer_multiline === false
    : s.msg_drawer_sub_center;
  // 「左上角会话名称固定占比」的分数选项：默认 1/4；值存浮点，界面显示分数与百分比。
  const nameFracOptions = [
    [0.2, "1/5 (20%)"],
    [0.25, "1/4 (25%)"],
    [1 / 3, "1/3 (33%)"],
    [0.4, "2/5 (40%)"],
    [0.5, "1/2 (50%)"],
  ];
  const nameFracSaved = parseFloat(s.chat_fixed_name_width_fraction);
  const nameFracValue = Number.isFinite(nameFracSaved) ? nameFracSaved : 0.25;
  const nameFracSelect = nameFracOptions
    .map(([v, label]) => `<option value="${v}" ${Math.abs(v - nameFracValue) < 0.001 ? "selected" : ""}>${label}</option>`)
    .join("");
  const mask = document.createElement("div");
  mask.className = "modal-mask";
  // BID080：进阶设置新增「浏览器工具解析图片标签」开关（默认关闭）；模板字符串内不能写注释，故在此标注。
  // BID084：进阶设置新增「浏览器可交互元素整合」开关（默认开启）、整合分隔符、英文渲染开关。
  // BID088：进阶设置新增「浏览器工具返回内容携带url」开关（默认关闭）。
  mask.innerHTML = `
    <div class="modal" style="width:480px;" data-modal-key="advanced">
      <h3>🧩 ${t("进阶设置")}</h3>
      <div class="muted" style="margin-bottom:4px;">${t("历史浏览时各板块默认展开 / 折叠")}（${t("开启后默认展开")}）</div>
      <div class="switch-row">
        <span class="sw-label">🧠 ${t("思考过程")} <i class="info-icon">!<span class="tip">${t("历史浏览时，思考过程板块默认展开还是折叠。")}</span></i></span>
        <label class="toggle"><input type="checkbox" id="adv_reasoning" ${s.reasoning_expanded ? "checked" : ""}><span class="track"></span></label>
      </div>
      <div class="switch-row">
        <span class="sw-label">🔧 ${t("工具调用")} <i class="info-icon">!<span class="tip">${t("历史浏览时，工具调用板块默认展开还是折叠。")}</span></i></span>
        <label class="toggle"><input type="checkbox" id="adv_tool_call" ${s.tool_call_expanded ? "checked" : ""}><span class="track"></span></label>
      </div>
      <div class="switch-row">
        <span class="sw-label">✅ ${t("工具结果")} <i class="info-icon">!<span class="tip">${t("历史浏览时，工具结果板块默认展开还是折叠。")}</span></i></span>
        <label class="toggle"><input type="checkbox" id="adv_tool_result" ${s.tool_result_expanded ? "checked" : ""}><span class="track"></span></label>
      </div>
      <div class="muted" style="margin:10px 0 2px;">${t("流式输出时显示的内容")}</div>
      <div class="switch-row">
        <span class="sw-label">🧩 ${t("流式显示子 agent 工具")} <i class="info-icon">!<span class="tip">${t("开启后，流式输出时子 agent 的工具调用与工具结果会像主 agent 一样实时显示；关闭则只显示子 agent 的正文与思考。")}</span></i></span>
        <label class="toggle"><input type="checkbox" id="adv_sub_tools" ${s.show_sub_agent_tools !== false ? "checked" : ""}><span class="track"></span></label>
      </div>
      <div class="muted" style="margin:10px 0 2px;">${t("文件工具")}</div>
      <div class="switch-row">
        <span class="sw-label">📄 ${t("PDF 表格提取")} <i class="info-icon">!<span class="tip">${t("读取 PDF 时，用基于框线的检测把表格转成 Markdown 并嵌回正文；关闭后只返回正文文本。")}</span></i></span>
        <label class="toggle"><input type="checkbox" id="adv_pdf_tables" ${s.pdf_table_extraction !== false ? "checked" : ""}><span class="track"></span></label>
      </div>
      <div class="switch-row">
        <span class="sw-label">📁 ${t("简化 文件读写功能 配置选项")} <i class="info-icon">!<span class="tip">${t("开启后回到老版本方式：主 agent 恒拥有文件读写工具、子 agent 恒没有；配置页不再显示「开启文件读写功能」「使用主agent工作目录」「子Agent工作目录」，主Agent工作目录始终可编辑。关闭后，主 / 子 agent 各自都能单独开启文件读写功能并设置自己的工作目录。")}</span></i></span>
        <label class="toggle"><input type="checkbox" id="adv_simplified_file_tools" ${s.simplified_file_tools ? "checked" : ""}><span class="track"></span></label>
      </div>
      <div class="muted" style="margin:10px 0 2px;">${t("输入消息缓存")}</div>
      <div class="switch-row">
        <span class="sw-label">💾 ${t("已输入未发送消息跨multi-agent流转")} <i class="info-icon">!<span class="tip">${t("开启后，你在任意 multi-agent 输入框中输入的内容，会同步更新所有 multi-agent 的未发送消息缓存（等效于共用一个缓存）；关闭后各 multi-agent 独立保存。未发送的消息会持久化到本地，退出程序后下次打开仍会保留。")}</span></i></span>
        <label class="toggle"><input type="checkbox" id="adv_cross_draft" ${s.cross_agent_draft_flow !== false ? "checked" : ""}><span class="track"></span></label>
      </div>
      <div class="muted" style="margin:10px 0 2px;">${t("浏览器接管")}</div>
      <div class="switch-row">
        <span class="sw-label">🐞 ${t("浏览器工具debug模式")} <i class="info-icon">!<span class="tip">${t("开启后，LLM 每次调用浏览器工具都会在程序根目录的 browser_tools_DEBUG_logs 文件夹下，按小时记录一份日志（含整个 viewport 的原始 DOM、处理后的 DOM、LLM 输入、工具返回的 content），便于排查。")}</span></i></span>
        <label class="toggle"><input type="checkbox" id="adv_browser_debug" ${s.browser_takeover_debug ? "checked" : ""}><span class="track"></span></label>
      </div>
      <div class="switch-row">
        <span class="sw-label">🖼️ ${t("浏览器工具解析图片标签")} <i class="info-icon">!<span class="tip">${t("开启后，浏览器工具会把网页里的图片解析成 [图片] 标签（有 alt 时附带一行文本）返回给 LLM；关闭时（默认），[图片] 行以及因此变空的 [..] 结构标签父链会被整条删除，不输出任何图片信息。")}</span></i></span>
        <label class="toggle"><input type="checkbox" id="adv_browser_image_tags" ${s.browser_image_tags ? "checked" : ""}><span class="track"></span></label>
      </div>
      <div class="switch-row">
        <span class="sw-label">🔗 ${t("浏览器工具返回内容携带url")} <i class="info-icon">!<span class="tip">${t("开启后，浏览器工具的返回内容会带上当前页面地址（url）。关闭时（默认），除专门返回「tab 到 url 映射表」的工具外，其余工具的返回内容都不含 url：全量返回的 [document] 首行只保留标题，增量里的「页面地址已变化」也不再附地址本体。页面地址常带一长串没有语义的随机字符，关闭可节省上下文、减少干扰。")}</span></i></span>
        <label class="toggle"><input type="checkbox" id="adv_browser_url_in_content" ${s.browser_url_in_content ? "checked" : ""}><span class="track"></span></label>
      </div>
      <div class="switch-row">
        <span class="sw-label">🧩 ${t("浏览器可交互元素整合")} <i class="info-icon">!<span class="tip">${esc(t("开启后（默认），返回给 LLM 的可交互元素会从 `<可点击元素 eN>内容</可点击元素 eN>` 压缩成 `<可点击元素 eN : 内容>`，取消闭合标签，可显著节省上下文长度。可滚动元素不参与整合。"))}</span></i></span>
        <label class="toggle"><input type="checkbox" id="adv_browser_interactive_merge" ${s.browser_interactive_merge !== false ? "checked" : ""}><span class="track"></span></label>
      </div>
      <div class="switch-row">
        <span class="sw-label">🔗 ${t("整合分隔符")} <i class="info-icon">!<span class="tip">${esc(t("连接元素编号与内容的符号，默认英文冒号 `:`。例如设为 `|` 时输出 `<可点击元素 eN | 内容>`。"))}</span></i></span>
        <span class="sw-inline"><input type="text" id="adv_browser_interactive_sep" maxlength="8" value="${esc(s.browser_interactive_merge_separator || ":")}" style="width:70px;"></span>
      </div>
      <div class="switch-row">
        <span class="sw-label">🔤 ${t("浏览器交互元素使用英文渲染")} <i class="info-icon">!<span class="tip">${esc(t("开启后，可交互元素标签改用英文渲染（如 `<Click elem 23>`、`<Scroll elem 1>`），工具调用的元素编号直接传数字（如 23）。只替换标签与术语，提示语正文仍为中文。"))}</span></i></span>
        <label class="toggle"><input type="checkbox" id="adv_browser_interactive_english" ${s.browser_interactive_english ? "checked" : ""}><span class="track"></span></label>
      </div>
      <div class="muted" style="margin:10px 0 2px;">${t("记忆检索相似度门槛")}（${t("取值范围 0~1")}）</div>
      <div class="switch-row">
        <span class="sw-label">🔎 ${t("主动搜索记忆门槛")} <i class="info-icon">!<span class="tip">${t("主 agent 主动调用搜索记忆工具时的语义相似度门槛，取值范围 0~1。分数低于该门槛的记忆不会被返回；数值越大越严格、返回的记忆越少。")}</span></i></span>
        <span class="sw-inline"><input type="number" id="adv_search_threshold" min="0" max="1" step="0.05" value="${s.search_memory_threshold ?? 0.5}"></span>
      </div>
      <div class="switch-row">
        <span class="sw-label">📎 ${t("自动吸附记忆门槛")} <i class="info-icon">!<span class="tip">${t("收到用户消息时自动检索并吸附相关记忆的语义相似度门槛，取值范围 0~1。分数低于该门槛的记忆不会被吸附；数值越大越严格、吸附的记忆越少。")}</span></i></span>
        <span class="sw-inline"><input type="number" id="adv_attach_threshold" min="0" max="1" step="0.05" value="${s.attach_memory_threshold ?? 0.7}"></span>
      </div>
      <div class="muted" style="margin:10px 0 2px;">${t("聊天界面")}</div>
      <div class="switch-row">
        <span class="sw-label">🎨 ${t("会话界面体现浏览器字体主题色")} <i class="info-icon">!<span class="tip">${t("开启后，会话页顶栏的会话名右侧会显示一个实心小圆点，颜色取该会话浏览器的「字体主题色」（太亮时自动压暗）。关闭时（默认）只保留会话名整块的浅底色与同色细描边（浏览器边框主色），不显示圆点。")}</span></i></span>
        <label class="toggle"><input type="checkbox" id="adv_chat_browser_text_dot" ${s.chat_browser_text_color_dot ? "checked" : ""}><span class="track"></span></label>
      </div>
      <div class="switch-row">
        <span class="sw-label">📐 ${t("左上角会话名称固定占比")} <i class="info-icon">!<span class="tip">${t("开启后（默认），会话页左上角的会话名区域固定占顶栏水平宽度的一定比例，不随会话名称长短变化：右侧按钮的位置更稳定，浏览器底色块的面积也保持一致（不会因为名称短而很淡、名称长而抢眼）。名称太长时在区域内自动换行；🧵 图标始终单行并上下居中。")}</span></i></span>
        <label class="toggle"><input type="checkbox" id="adv_chat_fixed_name_width" ${s.chat_fixed_name_width !== false ? "checked" : ""}><span class="track"></span></label>
      </div>
      <div class="switch-row" id="adv_chat_name_fraction_row" style="${s.chat_fixed_name_width !== false ? "" : "display:none;"}">
        <span class="sw-label">📐 ${t("名称占比分数")} <i class="info-icon">!<span class="tip">${t("会话名区域占顶栏水平宽度的比例，默认四分之一。只在上面「左上角会话名称固定占比」开启时生效；比例越大，名称区域越宽、长名称越不容易换行。")}</span></i></span>
        <span class="sw-inline"><select id="adv_chat_name_fraction">${nameFracSelect}</select></span>
      </div>
      <div class="switch-row">
        <span class="sw-label">🅱️ ${t("渲染用户消息中的加粗记号")} <i class="info-icon">!<span class="tip">${t("开启后（默认），流式回显、历史浏览与消息目录里的用户消息会把 **加粗** 记号渲染成粗体；标题、列表、代码等其它 markdown 一律不渲染，避免破坏界面整齐。只支持 ** 写法，__ 写法保留原文（避免误伤 __init__ 这类标识符）。")}</span></i></span>
        <label class="toggle"><input type="checkbox" id="adv_user_msg_bold" ${s.render_user_message_bold !== false ? "checked" : ""}><span class="track"></span></label>
      </div>
      <div class="switch-row">
        <span class="sw-label">🗂️ ${t("消息列表可缩放")} <i class="info-icon">!<span class="tip">${t("开启后，会话页「消息目录」面板可拖动左边缘调整宽度（右边缘固定对齐「消息目录」按钮），消息超过三条时下边缘也可拖动调整高度；大小按窗口比例记忆，关闭后面板恢复固定宽度。")}</span></i></span>
        <label class="toggle"><input type="checkbox" id="adv_msg_drawer_resize" ${s.msg_drawer_resizable !== false ? "checked" : ""}><span class="track"></span></label>
      </div>
      <div class="switch-row">
        <span class="sw-label">🗂️ ${t("消息目录单条多行显示")} <i class="info-icon">!<span class="tip">${t("开启后（默认），「消息目录」里每条用户消息保留原有的分行结构，单行过长也会自动折行；最多显示的行数见下一项，超出的内容在最后一行末尾显示省略号（不会另起一行）。关闭后恢复成单行摘要：整条消息折成一行，按抽屉宽度用省略号截断。")}</span></i></span>
        <label class="toggle"><input type="checkbox" id="adv_msg_drawer_multiline" ${s.msg_drawer_multiline !== false ? "checked" : ""}><span class="track"></span></label>
      </div>
      <div class="switch-row" id="adv_msg_drawer_lines_row" style="${s.msg_drawer_multiline !== false ? "" : "display:none;"}">
        <span class="sw-label">📏 ${t("消息目录单条 最多显示行数")} <i class="info-icon">!<span class="tip">${t("「消息目录单条多行显示」开启时生效：每条用户消息在目录里最多显示几行（含长行自动折行后的行数），默认 3，取值范围 1~20。超出的内容在最后一行末尾显示省略号，不会另起一行。")}</span></i></span>
        <span class="sw-inline"><input type="number" id="adv_msg_drawer_lines" min="1" max="20" step="1" value="${Math.min(20, Math.max(1, parseInt(s.msg_drawer_max_lines, 10) || 3))}"></span>
      </div>
      <div class="switch-row">
        <span class="sw-label">🧭 ${t("消息目录小标题居中显示")} <i class="info-icon">!<span class="tip">${t("开启后，消息目录里展开的小标题（该条用户消息之后 AI 回复中的最高一级标题）在能完整显示时居中；关闭时左对齐。默认跟随「消息目录单条多行显示」：多行开启时左对齐（与多行条目风格一致），多行关闭时居中（与单行摘要的居中风格一致）。标题长到需要省略号时始终左对齐。")}</span></i></span>
        <label class="toggle"><input type="checkbox" id="adv_msg_drawer_sub_center" ${msgDrawerSubCenterInitial ? "checked" : ""}><span class="track"></span></label>
      </div>
      <div class="switch-row">
        <span class="sw-label">✏️ ${t("显示重命名按钮")} <i class="info-icon">!<span class="tip">${t("开启后，会话列表里每个会话的「隐藏」按钮左侧会显示「重命名」按钮，可修改该会话的显示名称；显示名称保存在该 multi-agent 的会话数据里，会随导出/导入会话一起迁移，不会改动后端 thread 名与历史数据。关闭后该按钮不再显示（已改好的显示名称仍然保留）。")}</span></i></span>
        <label class="toggle"><input type="checkbox" id="adv_thread_rename" ${s.show_thread_rename_button !== false ? "checked" : ""}><span class="track"></span></label>
      </div>
      <div class="muted" style="margin:10px 0 2px;">${t("常用 prompt")}</div>
      <div class="switch-row">
        <span class="sw-label">📝 ${t("会话常用prompt显示行数")} <i class="info-icon">!<span class="tip">${t("会话页「编辑会话常用prompt」弹窗里，每条常用 prompt 最多显示的行数（1~50，默认 10）。超出的行会被裁掉，并在最后一行末尾显示省略号；想看全文可点该条右侧的「编辑」，在独立编辑窗口里查看。")}</span></i></span>
        <span class="sw-inline"><input type="number" id="adv_common_prompt_lines" min="1" max="50" step="1" value="${Math.min(50, Math.max(1, parseInt(s.common_prompt_preview_lines, 10) || 10))}"></span>
      </div>
      <div class="muted" style="margin:10px 0 2px;">${t("其他")}</div>
      <div class="modal-actions" style="justify-content:flex-start; flex-wrap:wrap;">
        <button class="btn small" id="advBrowserDelay">${t("浏览器交互延迟设置")}</button>
        <button class="btn small" id="advImportPrefs">${t("导入本机设置")}</button>
      </div>
      <div class="modal-actions">
        <button class="btn" id="advCancel">${t("返回")}</button>
        <button class="btn primary" id="advSave">${t("保存")}</button>
      </div>
    </div>`;
  document.body.appendChild(mask);
  mask.querySelector("#advCancel").onclick = () => { mask.remove(); openSettings(); };
  mask.querySelector("#advBrowserDelay").onclick = () => { mask.remove(); openBrowserDelaySettings(() => openAdvancedSettings()); };
  mask.querySelector("#advImportPrefs").onclick = async () => { mask.remove(); await importLocalPrefsFlow(); openAdvancedSettings(); };
  // 「名称占比分数」只在「左上角会话名称固定占比」开启时出现。
  const syncNameFractionRow = () => {
    const on = mask.querySelector("#adv_chat_fixed_name_width").checked;
    const row = mask.querySelector("#adv_chat_name_fraction_row");
    if (row) row.style.display = on ? "" : "none";
  };
  mask.querySelector("#adv_chat_fixed_name_width").addEventListener("change", syncNameFractionRow);
  syncNameFractionRow();
  // 「消息目录小标题居中显示」：未显式设置过时，勾选状态跟随「多行显示」（多行开 → 左对齐，
  // 多行关 → 居中）；用户点了这个开关就变成显式值，保存时写 true/false 而不是 null。
  const subCenterBox = mask.querySelector("#adv_msg_drawer_sub_center");
  subCenterBox.addEventListener("change", () => { msgDrawerSubCenterAuto = false; });
  // 「消息目录单条 最多显示行数」只在「消息目录单条多行显示」开启时出现
  const syncMsgDrawerLinesRow = () => {
    const on = mask.querySelector("#adv_msg_drawer_multiline").checked;
    const row = mask.querySelector("#adv_msg_drawer_lines_row");
    if (row) row.style.display = on ? "" : "none";
    if (msgDrawerSubCenterAuto) subCenterBox.checked = !on;
  };
  mask.querySelector("#adv_msg_drawer_multiline").addEventListener("change", syncMsgDrawerLinesRow);
  syncMsgDrawerLinesRow();
  mask.querySelector("#advSave").onclick = async () => {
    try {
      const clamp01 = (v, def) => { const n = parseFloat(v); return Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : def; };
      const clampInt = (v, lo, hi, def) => {
        const n = parseInt(v, 10);
        return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : def;
      };
      await saveSettings({
        ...s,
        reasoning_expanded: mask.querySelector("#adv_reasoning").checked,
        tool_call_expanded: mask.querySelector("#adv_tool_call").checked,
        tool_result_expanded: mask.querySelector("#adv_tool_result").checked,
        show_sub_agent_tools: mask.querySelector("#adv_sub_tools").checked,
        pdf_table_extraction: mask.querySelector("#adv_pdf_tables").checked,
        simplified_file_tools: mask.querySelector("#adv_simplified_file_tools").checked,
        cross_agent_draft_flow: mask.querySelector("#adv_cross_draft").checked,
        browser_takeover_debug: mask.querySelector("#adv_browser_debug").checked,
        browser_image_tags: mask.querySelector("#adv_browser_image_tags").checked, // BID080
        browser_url_in_content: mask.querySelector("#adv_browser_url_in_content").checked, // BID088
        browser_interactive_merge: mask.querySelector("#adv_browser_interactive_merge").checked, // BID084
        browser_interactive_merge_separator: (mask.querySelector("#adv_browser_interactive_sep").value || ":").trim() || ":", // BID084
        browser_interactive_english: mask.querySelector("#adv_browser_interactive_english").checked, // BID084
        search_memory_threshold: clamp01(mask.querySelector("#adv_search_threshold").value, 0.5),
        attach_memory_threshold: clamp01(mask.querySelector("#adv_attach_threshold").value, 0.7),
        render_user_message_bold: mask.querySelector("#adv_user_msg_bold").checked,
        // 会话页顶栏是否显示浏览器字体主题色圆点（默认关闭，只保留浅底色/描边）
        chat_browser_text_color_dot: mask.querySelector("#adv_chat_browser_text_dot").checked,
        // 会话名区域固定占比（默认开启）与占比分数（默认 1/4）
        chat_fixed_name_width: mask.querySelector("#adv_chat_fixed_name_width").checked,
        chat_fixed_name_width_fraction: parseFloat(mask.querySelector("#adv_chat_name_fraction").value) || 0.25,
        msg_drawer_resizable: mask.querySelector("#adv_msg_drawer_resize").checked,
        msg_drawer_multiline: mask.querySelector("#adv_msg_drawer_multiline").checked,
        msg_drawer_max_lines: clampInt(mask.querySelector("#adv_msg_drawer_lines").value, 1, 20, 3),
        // null = 继续跟随「多行显示」的默认（多行开 → 左对齐，多行关 → 居中）
        msg_drawer_sub_center: msgDrawerSubCenterAuto ? null : subCenterBox.checked,
        show_thread_rename_button: mask.querySelector("#adv_thread_rename").checked,
        common_prompt_preview_lines: clampInt(mask.querySelector("#adv_common_prompt_lines").value, 1, 50, 10),
      });
      mask.remove();
      toast(t("设置已保存"));
    } catch (e) { toast(e.message, true); }
  };
}

async function openGlobalPostgresSettings(back) {
  let s;
  try { s = await getSettings(); } catch (e) { toast(e.message, true); return; }
  const gpPrefix = s.global_postgres_prefix || "";
  const gpSuffix = s.global_postgres_suffix || "";
  let suffixLocal = isLocalPrefix(gpPrefix);

  const mask = document.createElement("div");
  mask.className = "modal-mask";
  mask.innerHTML = `
    <div class="modal" style="width:580px;max-height:84vh;overflow:auto;" data-modal-key="globalPostgres">
      <h3>🌐 ${t("全局postgres连接设置")}</h3>
      <div class="muted" style="margin-bottom:10px;line-height:1.65;">
        <p style="margin:0 0 6px;">${t("用途：让所有 multi-agent 共用同一套数据库连接（主机、账号、密码、SSL）；checkpoint 数据库名由每个 multi-agent 的名称自动生成（保存时程序会自动建库），长期记忆统一使用全局 store 数据库。")}</p>
        <p style="margin:0 0 6px;">${t("什么是「完整连接串」（conn string）：数据库厂商提供的一整条连接地址，长这样：")}<code>postgresql://user:passwd@localhost:5432/mydb?sslmode=disable</code></p>
        <p style="margin:0 0 6px;">${t("我们自造的「连接前缀 / 连接后缀」是什么意思：把上面这条连接串从「数据库名」处切成两半——数据库名前面的一段（协议、账号密码、主机端口）叫连接前缀，数据库名后面的一段（? 开头的 SSL 等参数）叫连接后缀。")}</p>
        <p style="margin:0;">${t("所以这里只需填「前缀 + 后缀」即可，checkpoint 数据库名由每个 multi-agent 的名称自动生成；也可以直接粘贴整条连接串，程序会自动帮你切出前缀与后缀（其中的数据库名会被忽略）。")}</p>
      </div>
      <div class="field full">
        <label>${t("填写方式")}</label>
        <div class="radio-list" style="flex-direction:row;gap:22px;flex-wrap:wrap;">
          <label class="radio-item"><input type="radio" name="gp_conn_mode" value="split" checked> ${t("分步填写（连接前缀 / 连接后缀）")}</label>
          <label class="radio-item"><input type="radio" name="gp_conn_mode" value="full"> ${t("直接填写完整连接串")}</label>
        </div>
      </div>
      <div id="gpSplitBlock">
        <div class="field full"><label>${t("连接前缀")} prefix</label><input id="gp_prefix" value="${esc(gpPrefix)}" placeholder="postgresql://user:passwd@localhost:5432/"><span class="hint">${t("格式：postgresql://用户名:密码@主机:端口/（以斜杠 / 结尾）")}</span></div>
        <div class="field"><label>${t("连接后缀")} suffix</label><div id="gpSuffixWrap" style="display:flex;flex-direction:column;gap:5px;">${pgSuffixCtrlHTML(suffixLocal, gpSuffix, "gp_suffix")}</div></div>
      </div>
      <div id="gpFullBlock" style="display:none;">
        <div class="field full"><label>${t("完整连接串")}</label><textarea id="gp_conn_full" rows="3" placeholder="postgresql://user:passwd@localhost:5432/mydb?sslmode=disable"></textarea><span class="hint" id="gpFullHint"></span><span class="hint">${t("这里粘贴的完整串只用于提取「连接前缀 / 连接后缀」，其中的数据库名会被忽略（checkpoint 库名由每个 multi-agent 各自填写）。")}</span></div>
      </div>
      <div class="field full"><label>${t("预览（密码已脱敏）")}</label><div class="conn-example" id="gpExample"></div></div>
      <div class="modal-actions">
        <button class="btn" id="gpClear">${t("清除全局设置")}</button>
        <div class="spacer" style="flex:1;"></div>
        <button class="btn" id="gpCancel">${t("返回")}</button>
        <button class="btn primary" id="gpSave">${t("保存")}</button>
      </div>
    </div>`;
  document.body.appendChild(mask);

  const splitBlock = mask.querySelector("#gpSplitBlock");
  const fullBlock = mask.querySelector("#gpFullBlock");
  const prefixInput = mask.querySelector("#gp_prefix");
  const suffixWrap = mask.querySelector("#gpSuffixWrap");
  const fullInput = mask.querySelector("#gp_conn_full");
  const fullHint = mask.querySelector("#gpFullHint");
  const exampleEl = mask.querySelector("#gpExample");
  let gpMode = "split";

  const bindSuffix = () => {
    const el = mask.querySelector("#gp_suffix");
    if (el) el.addEventListener("input", refreshGpExample);
  };
  const setGpSuffix = (value) => {
    const el = mask.querySelector("#gp_suffix");
    if (!el) return;
    if (el.tagName === "SELECT") {
      if (!Array.from(el.options).some(o => o.value === value)) {
        const opt = document.createElement("option");
        opt.value = value;
        opt.textContent = value || t("（无）");
        el.appendChild(opt);
      }
      el.value = value;
    } else {
      el.value = value;
    }
  };
  const currentGp = () => {
    if (gpMode === "full") {
      const parsed = parseConnString(fullInput.value);
      if (parsed.ok) {
        let suffix = parsed.suffix;
        if (!suffix && isLocalPrefix(parsed.prefix)) suffix = "?sslmode=disable";
        return { ok: true, prefix: parsed.prefix, suffix };
      }
      return { ok: false, error: parsed.error };
    }
    const el = mask.querySelector("#gp_suffix");
    let suffix = el ? (el.value || "") : "";
    if (!suffix && isLocalPrefix(prefixInput.value)) suffix = "?sslmode=disable";
    return { ok: true, prefix: prefixInput.value, suffix };
  };
  const refreshGpExample = () => {
    const cur = currentGp();
    const p = cur.ok ? (cur.prefix || "") : "";
    const sfx = cur.ok ? (cur.suffix || "") : "";
    exampleEl.innerHTML = `<code>${esc(maskedPrefix(p))}${esc(p && !p.endsWith("/") ? "/" : "")}<span class="muted">${t("<数据库名>")}</span>${esc(sfx)}</code>`;
  };
  const updateGpFullHint = () => {
    const parsed = parseConnString(fullInput.value);
    if (parsed.empty) { fullHint.innerHTML = ""; return; }
    if (!parsed.ok) { fullHint.innerHTML = `<span class="err-hint">⚠ ${esc(parsed.error)}</span>`; return; }
    let suffix = parsed.suffix;
    if (!suffix && isLocalPrefix(parsed.prefix)) suffix = "?sslmode=disable";
    fullHint.innerHTML = `<span class="ok-hint">✓ ${t("已识别")}</span> ${t("连接前缀")} <code>${esc(maskedPrefix(parsed.prefix))}</code> · ${t("连接后缀")} <code>${esc(suffix || t("（无）"))}</code>`;
  };
  const setGpMode = (mode) => {
    gpMode = mode === "full" ? "full" : "split";
    splitBlock.style.display = gpMode === "split" ? "" : "none";
    fullBlock.style.display = gpMode === "full" ? "" : "none";
    if (gpMode === "full") {
      const el = mask.querySelector("#gp_suffix");
      const sfx = el ? (el.value || "") : "";
      if ((prefixInput.value || "").trim()) fullInput.value = composeConnString(prefixInput.value, "mydb", sfx);
      updateGpFullHint();
    } else {
      const parsed = parseConnString(fullInput.value);
      if (parsed.ok) {
        prefixInput.value = parsed.prefix;
        let suffix = parsed.suffix;
        if (!suffix && isLocalPrefix(parsed.prefix)) suffix = "?sslmode=disable";
        if (isLocalPrefix(parsed.prefix) !== suffixLocal) {
          suffixLocal = isLocalPrefix(parsed.prefix);
          suffixWrap.innerHTML = pgSuffixCtrlHTML(suffixLocal, suffix, "gp_suffix");
          bindSuffix();
        } else {
          setGpSuffix(suffix);
        }
      }
    }
    refreshGpExample();
  };

  mask.querySelectorAll('input[name="gp_conn_mode"]').forEach(r =>
    r.addEventListener("change", () => setGpMode(r.value)));
  prefixInput.addEventListener("input", refreshGpExample);
  const suffixEl0 = mask.querySelector("#gp_suffix");
  if (suffixEl0) suffixEl0.addEventListener("input", refreshGpExample);
  fullInput.addEventListener("input", () => { updateGpFullHint(); refreshGpExample(); });
  refreshGpExample();

  const close = () => mask.remove();
  mask.querySelector("#gpCancel").onclick = () => { mask.remove(); (back || openSettings)(); };
  mask.addEventListener("click", (e) => { if (e.target === mask) close(); });

  mask.querySelector("#gpClear").onclick = async () => {
    if ((await askConfirm(t("确定清除全局 postgres 连接设置吗？清除后各 multi-agent 将恢复为单独填写的界面。"))) !== "yes") return;
    try {
      await saveSettings({ ...s, global_postgres_prefix: "", global_postgres_suffix: "", global_postgres_configured: true });
      close();
      toast(t("已清除全局连接设置"));
    } catch (e) { toast(e.message, true); }
  };

  mask.querySelector("#gpSave").onclick = async () => {
    let prefix, suffix;
    if (gpMode === "full") {
      const parsed = parseConnString(fullInput.value);
      if (!parsed.ok) { toast(parsed.error || t("请粘贴完整连接串"), true); return; }
      prefix = parsed.prefix;
      suffix = parsed.suffix;
      if (!suffix && isLocalPrefix(prefix)) suffix = "?sslmode=disable";
    } else {
      const el = mask.querySelector("#gp_suffix");
      prefix = prefixInput.value;
      suffix = el ? (el.value || "") : "";
      if (!suffix && isLocalPrefix(prefix)) suffix = "?sslmode=disable";
    }
    if (!String(prefix || "").trim()) { toast(t("请填写连接前缀"), true); return; }
    try {
      await saveSettings({ ...s, global_postgres_prefix: prefix, global_postgres_suffix: suffix, global_postgres_configured: true });
      close();
      toast(t("全局连接设置已保存"));
    } catch (e) { toast(e.message, true); }
  };
}

async function openGlobalEmbeddingSettings(back) {
  let s;
  try { s = await getSettings(); } catch (e) { toast(e.message, true); return; }
  const g = s.global_embedding || {};
  const curModel = String(g.model_name || EMB_OPTIONS[0]);
  const curCache = String(g.cache_folder || "");
  const curDims = (g.dims != null && g.dims !== "") ? g.dims : 1024;
  const curHf = String(g.hf_endpoint != null ? g.hf_endpoint : "");
  const curOffline = !!g.local_files_only;
  const modelInOptions = EMB_OPTIONS.includes(curModel);
  const hfInOptions = HF_OPTIONS.some(o => o.v === curHf);

  const mask = document.createElement("div");
  mask.className = "modal-mask";
  mask.innerHTML = `
    <div class="modal" style="width:560px;max-height:84vh;overflow:auto;" data-modal-key="globalEmbedding">
      <h3>🧬 ${t("全局embedding模型设置")}</h3>
      <div class="muted" style="margin-bottom:10px;line-height:1.65;">
        <p style="margin:0 0 6px;">${t("用途：让所有 multi-agent 共用同一套 embedding（向量化）模型配置，multi-agent 配置页勾选「使用全局 embedding 模型设置」即可，无需每个都重复填写。")}</p>
        <p style="margin:0;">${t("embedding 模型用于把文字转成向量、做长期记忆的语义检索。换模型时必须同步修改「embedding 维度」，否则检索会出错；首次使用会自动下载模型。")}</p>
      </div>
      <div class="field full"><label>${t("embedding 模型")} <i class="info-icon">!<span class="tip">${t("无需提前下载，首次配置会自动下载（需连接 Hugging Face Hub，国内网络可能连不上）。若已离线缓存过，可在下方缓存目录直接使用。")}</span></i></label>
        <select id="gemb_model_sel" style="width:100%;">
          ${EMB_OPTIONS.map(m => `<option value="${esc(m)}" ${m === curModel ? "selected" : ""}>${esc(m)}</option>`).join("")}
          <option value="__custom__" ${!modelInOptions ? "selected" : ""}>${t("自定义…")}</option>
        </select>
        <input id="gemb_model_custom" placeholder="${t("自定义模型名")}" value="${modelInOptions ? "" : esc(curModel)}" style="${modelInOptions ? "display:none;" : ""} margin-top:6px;">
      </div>
      <div class="field"><label>${t("embedding 缓存目录")} ${info("本地模型缓存路径，留空用 Hugging Face 默认缓存。")}</label><input id="gemb_cache" value="${esc(curCache)}"></div>
      <div class="field"><label>${t("embedding 维度")} ${info("向量维度；bge-m3 为 1024，换模型需对应调整。")}</label><input id="gemb_dims" value="${esc(curDims)}" type="number"></div>
      <div class="field full"><label>${t("embedding 镜像")} ${info("下载 embedding 模型时使用的 HuggingFace 镜像源；国内推荐 hf-mirror。")}</label>
        <select id="gemb_hf_sel" style="width:100%;">
          ${HF_OPTIONS.map(o => `<option value="${esc(o.v)}" ${curHf === o.v ? "selected" : ""}>${esc(t(o.label))}</option>`).join("")}
          <option value="__custom__" ${!hfInOptions ? "selected" : ""}>${t("自定义…")}</option>
        </select>
        <input id="gemb_hf_custom" placeholder="${t("自定义镜像地址")}" value="${hfInOptions ? "" : esc(curHf)}" style="${hfInOptions ? "display:none;" : ""} margin-top:6px;">
      </div>
      <div class="field full">
        <label style="flex-direction:row;align-items:center;gap:8px;"><input type="checkbox" id="gemb_offline" ${curOffline ? "checked" : ""}> ${t("Embedding 模型离线模式")} ${info("离线模式 = 只从本地缓存加载 embedding 模型、不联网校验。没有缓存时请勿开启（会报错）；已有缓存时建议开启，跳过每次联网校验。")}</label>
        <span class="hint">${t("没有缓存时请勿开启；已有缓存时建议开启，跳过每次联网校验。")}</span>
      </div>
      <div class="modal-actions">
        <button class="btn" id="gembClear">${t("清除全局设置")}</button>
        <div class="spacer" style="flex:1;"></div>
        <button class="btn" id="gembCancel">${t("返回")}</button>
        <button class="btn primary" id="gembSave">${t("保存")}</button>
      </div>
    </div>`;
  document.body.appendChild(mask);

  const modelSel = mask.querySelector("#gemb_model_sel"), modelCustom = mask.querySelector("#gemb_model_custom");
  modelSel.onchange = () => { modelCustom.style.display = modelSel.value === "__custom__" ? "" : "none"; };
  const hfSel = mask.querySelector("#gemb_hf_sel"), hfCustom = mask.querySelector("#gemb_hf_custom");
  hfSel.onchange = () => { hfCustom.style.display = hfSel.value === "__custom__" ? "" : "none"; };

  const close = () => mask.remove();
  mask.querySelector("#gembCancel").onclick = () => { mask.remove(); (back || openSettings)(); };
  mask.addEventListener("click", (e) => { if (e.target === mask) close(); });

  const collect = () => {
    const model_name = modelSel.value === "__custom__" ? modelCustom.value.trim() : modelSel.value;
    const hf_endpoint = hfSel.value === "__custom__" ? hfCustom.value.trim() : hfSel.value;
    return {
      model_name,
      cache_folder: mask.querySelector("#gemb_cache").value.trim(),
      dims: +mask.querySelector("#gemb_dims").value || 1024,
      hf_endpoint,
      local_files_only: mask.querySelector("#gemb_offline").checked,
      device: (g.device != null ? g.device : "cpu"),
      encode_normalize: (g.encode_normalize != null ? g.encode_normalize : true),
    };
  };

  mask.querySelector("#gembClear").onclick = async () => {
    if ((await askConfirm(t("确定清除全局 embedding 模型设置吗？清除后各 multi-agent 将恢复为单独填写的界面。"))) !== "yes") return;
    try {
      await saveSettings({ ...s, global_embedding: {}, global_embedding_configured: true });
      close();
      toast(t("已清除全局 embedding 设置"));
    } catch (e) { toast(e.message, true); }
  };

  mask.querySelector("#gembSave").onclick = async () => {
    const emb = collect();
    if (!emb.model_name) { toast(t("请填写 embedding 模型名"), true); return; }
    try {
      await saveSettings({ ...s, global_embedding: emb, global_embedding_configured: true });
      close();
      toast(t("全局 embedding 设置已保存"));
    } catch (e) { toast(e.message, true); }
  };
}

async function openGlobalSummarySettings(back) {
  let s;
  try { s = await getSettings(); } catch (e) { toast(e.message, true); return; }
  const g = s.global_summary || {};
  const gs = s.global_sub_summary || {};

  const gapOn = !isAutoSummaryOff(g.summarize_gap_tokenwise);
  const gap = tokToUnit(autoSummaryDisplay(g.summarize_gap_tokenwise, 80000));
  const flushOn = !isAutoSummaryOff(g.flush_history_tokenwise);
  const flush = tokToUnit(autoSummaryDisplay(g.flush_history_tokenwise, 600000));
  const solidOn = isSolidSummaryOn(g.solid_summarize_tokenwise);
  const solid = solidOn ? tokToUnit(g.solid_summarize_tokenwise) : { v: "", u: "万" };
  const reserve = (g.reserve_message_round != null ? g.reserve_message_round : 0);

  const subFlushOn = !isAutoSummaryOff(gs.flush_history_tokenwise);
  const subFlush = tokToUnit(autoSummaryDisplay(gs.flush_history_tokenwise, 200000));
  const subSolidOn = isSolidSummaryOn(gs.solid_summarize_tokenwise);
  const subSolid = subSolidOn ? tokToUnit(gs.solid_summarize_tokenwise) : { v: "", u: "万" };
  const subReserve = (gs.reserve_message_round != null ? gs.reserve_message_round : 4);

  const mask = document.createElement("div");
  mask.className = "modal-mask";
  mask.innerHTML = `
    <div class="modal" style="width:560px;max-height:84vh;overflow:auto;" data-modal-key="globalSummary">
      <h3>📉 ${t("全局自动（及主动）总结设置")}</h3>
      <div class="muted" style="margin-bottom:10px;line-height:1.65;">
        <p style="margin:0 0 6px;">${t("用途：让所有 multi-agent 共用同一套「自动阶段性总结 / 自动全量总结 / 硬上下文总结」阈值，multi-agent 配置页勾选「使用全局自动（及主动）总结设置」即可，无需每个都重复填写。")}</p>
        <p style="margin:0;">${t("主 agent 与子 agent 各自保留一套：主 agent 用下面「主 agent」三个阈值，子 agent 用「子 agent」两个阈值。注意：这些阈值会影响图编译；修改后请保存对应的 multi-agent 才会真正生效。")}</p>
      </div>
      <div class="muted" style="margin:12px 0 2px;font-weight:700;">${t("主 agent")}</div>
      <div class="sum-grid">
        ${sumThresholdHTML({ kind: "gap", mode: "auto", label: t("自动阶段性总结阈值"), tip: "累计 token 达到该值时触发一次阶段性总结。关闭本开关后不再自动触发。", on: gapOn, value: gap.v, unit: gap.u })}
        ${sumThresholdHTML({ kind: "solid", mode: "solid", label: t("硬上下文总结"), tip: "仅建议在本地部署等「明确知道模型上下文硬上限」的场景下开启。建议填「硬上下文上限 − 5k~10k tokens」（给输出留余量）。开启后，每次要向模型发起下一次请求之前，程序都会用上一轮实测的上下文 token 数做校验：一旦达到该值，就先做一次被动全量总结再继续任务。设置得当可基本保证绝不超出硬上限，防止 OOM。关闭则不做这项保护。", on: solidOn, value: solid.v, unit: solid.u })}
        ${sumThresholdHTML({ kind: "flush", mode: "auto", label: t("自动全量总结阈值"), tip: "累计 token 达到该值时清空历史（只保留最近几轮）。关闭本开关后不再自动触发。", on: flushOn, value: flush.v, unit: flush.u })}
      </div>
      <div class="field" style="margin-top:12px;"><label>${t("自动以及主动全量总结后，需要保留的会话轮数")} ${info("清空历史时保留最近几轮对话。")}</label><input id="gsum_reserve" value="${esc(reserve)}" type="number"></div>
      <div class="muted" style="margin:14px 0 2px;font-weight:700;">${t("子 agent")}</div>
      <div class="sum-grid">
        ${sumThresholdHTML({ kind: "sub_flush", mode: "auto", label: t("自动全量总结阈值"), tip: "子 agent 累计 token 达到该值时清空历史（只保留最近几轮）。关闭本开关后不再自动触发。", on: subFlushOn, value: subFlush.v, unit: subFlush.u })}
        ${sumThresholdHTML({ kind: "sub_solid", mode: "solid", label: t("硬上下文总结"), tip: "仅建议在本地部署等「明确知道模型上下文硬上限」的场景下开启。建议填「硬上下文上限 − 5k~10k tokens」（给输出留余量）。开启后，每次要向模型发起下一次请求之前，程序都会用上一轮实测的上下文 token 数做校验：一旦达到该值，就先做一次被动全量总结再继续任务。设置得当可基本保证绝不超出硬上限，防止 OOM。关闭则不做这项保护。", on: subSolidOn, value: subSolid.v, unit: subSolid.u })}
      </div>
      <div class="field" style="margin-top:12px;"><label>${t("自动以及主动全量总结后，需要保留的会话轮数")} ${info("子 agent 清空历史时保留最近几轮对话。")}</label><input id="gsum_sub_reserve" value="${esc(subReserve)}" type="number"></div>
      <div class="modal-actions">
        <button class="btn" id="gsumClear">${t("清除全局设置")}</button>
        <div class="spacer" style="flex:1;"></div>
        <button class="btn" id="gsumCancel">${t("返回")}</button>
        <button class="btn primary" id="gsumSave">${t("保存")}</button>
      </div>
    </div>`;
  document.body.appendChild(mask);
  bindSumThresholds(mask);

  const close = () => mask.remove();
  mask.querySelector("#gsumCancel").onclick = () => { mask.remove(); (back || openSettings)(); };
  mask.addEventListener("click", (e) => { if (e.target === mask) close(); });

  mask.querySelector("#gsumClear").onclick = async () => {
    if ((await askConfirm(t("确定清除全局总结设置吗？清除后各 multi-agent 将恢复为单独填写的界面。"))) !== "yes") return;
    try {
      await saveSettings({
        ...s,
        global_summary: {}, global_summary_configured: true,
        global_sub_summary: {}, global_sub_summary_configured: true,
      });
      close();
      toast(t("已清除全局总结设置"));
    } catch (e) { toast(e.message, true); }
  };

  mask.querySelector("#gsumSave").onclick = async () => {
    try {
      const summary = {
        summarize_gap_tokenwise: readSumThreshold(mask, "gap", "auto", 80000),
        flush_history_tokenwise: readSumThreshold(mask, "flush", "auto", 600000),
        solid_summarize_tokenwise: readSumThreshold(mask, "solid", "solid"),
        reserve_message_round: +mask.querySelector("#gsum_reserve").value || 0,
      };
      const subSummary = {
        flush_history_tokenwise: readSumThreshold(mask, "sub_flush", "auto", 200000),
        solid_summarize_tokenwise: readSumThreshold(mask, "sub_solid", "solid"),
        reserve_message_round: +mask.querySelector("#gsum_sub_reserve").value || 0,
      };
      await saveSettings({
        ...s,
        global_summary: summary, global_summary_configured: true,
        global_sub_summary: subSummary, global_sub_summary_configured: true,
      });
      close();
      toast(t("全局总结设置已保存"));
    } catch (e) { toast(e.message, true); }
  };
}

/* ── 各式颜色设置（二级菜单）────────────────────────────────────
   原先散落在主设置（字体颜色 / 配对符号 / md 渲染 / 浏览器 / 卡片）与
   「进阶设置」（重命名按钮颜色 / 退出编辑模式按钮颜色 / 消息侧边线条）里的
   颜色与外观入口，统一收进这一个二级菜单。
   · 多值的复杂设置（颜色池 / 列表 / 多条配色）各自仍是独立弹窗，
     「返回」用 back 回调回到本菜单，别写死父级；
   · 只有一项的简单颜色（重命名按钮 / 退出编辑模式按钮）直接作为本弹窗里的
     一行颜色开关，不再套一层子菜单。 */
async function openAllColorsSettings() {
  // 这两行颜色存后端 Settings；保存后由 saveSettings 自动 apply 到 CSS 变量。
  let s;
  try { s = await getSettings(); } catch (e) { toast(e.message, true); return; }
  const mask = document.createElement("div");
  mask.className = "modal-mask";
  mask.innerHTML = `
    <div class="modal" style="width:560px;" data-modal-key="allColors">
      <h3>🎨 ${t("各式颜色设置")}</h3>
      <div class="muted" style="margin-bottom:8px;line-height:1.65;">${t("集中管理界面里的各类颜色与外观：文字、配对符号、Markdown 渲染、浏览器、卡片样式、会话列表按钮、顶部按钮栏、消息侧边线条。每一项点开后单独调整，改完点「保存」生效。")}</div>
      <div class="modal-actions" style="justify-content:flex-start; flex-wrap:wrap;">
        <button class="btn small" id="acFont">${t("字体颜色设置")}</button>
        <button class="btn small" id="acPair">${t("配对符号颜色设置")}</button>
        <button class="btn small" id="acMd">${t("md渲染颜色设置")}</button>
        <button class="btn small" id="acBrowser">${t("浏览器颜色自定义")}</button>
        <button class="btn small" id="acCard">${t("Multi-Agent卡片样式设置")}</button>
        <button class="btn small" id="acTopbar">${t("顶部按钮栏颜色设置")}</button>
        <button class="btn small" id="acMsgSide">${t("消息侧边线条设置")}</button>
      </div>
      <div class="muted" style="margin:14px 0 2px;">${t("会话按钮颜色")}</div>
      <div class="switch-row">
        <span class="sw-label">🎨 ${t("重命名按钮颜色")} <i class="info-icon">!<span class="tip">${t("会话列表里「重命名」按钮的边框与文字颜色（底色固定为白色），默认黑色。")}${t("该按钮的显示开关仍在「进阶设置 → 显示重命名按钮」；关闭开关只会隐藏按钮，这里设置的颜色会保留。")}</span></i></span>
        <span class="sw-inline">
          <input type="color" id="acRenameColor" value="${esc(normalizeThreadRenameColor(s.thread_rename_button_color))}">
          <button class="btn small" type="button" id="acRenameReset">${t("恢复默认")}</button>
        </span>
      </div>
      <div class="switch-row">
        <span class="sw-label">🎨 ${t("退出编辑模式按钮颜色")} <i class="info-icon">!<span class="tip">${t("进入编辑模式后，顶栏「退出编辑模式」按钮的边框与文字颜色（底色固定为白色），默认与编辑模式徽标一致的绿色。")}${t("「进入编辑模式」按钮本身的配色可在「顶部按钮栏颜色设置」里调整；两个状态是分开的。")}</span></i></span>
        <span class="sw-inline">
          <input type="color" id="acExitEditColor" value="${esc(normalizeHexColor(s.exit_edit_color))}">
          <button class="btn small" type="button" id="acExitEditReset">${t("恢复默认")}</button>
        </span>
      </div>
      <div class="modal-actions">
        <button class="btn" id="acBack">${t("返回")}</button>
        <button class="btn primary" id="acSave">${t("保存")}</button>
      </div>
    </div>`;
  document.body.appendChild(mask);
  const back = () => openAllColorsSettings();
  const goto = (fn) => { mask.remove(); fn(back); };
  mask.querySelector("#acBack").onclick = () => { mask.remove(); openSettings(); };
  mask.querySelector("#acFont").onclick = () => goto(openColorSettings);
  mask.querySelector("#acPair").onclick = () => goto(openPairColorSettings);
  mask.querySelector("#acMd").onclick = () => goto(openMdColorSettings);
  mask.querySelector("#acBrowser").onclick = () => goto(openBrowserColorSettings);
  mask.querySelector("#acCard").onclick = () => goto(openCardSettings);
  mask.querySelector("#acTopbar").onclick = () => goto(openHeadBtnColorSettings);
  mask.querySelector("#acMsgSide").onclick = () => goto(openMsgSideLineSettings);
  mask.querySelector("#acRenameReset").onclick = () => {
    mask.querySelector("#acRenameColor").value = THREAD_RENAME_DEFAULT_COLOR;
  };
  mask.querySelector("#acExitEditReset").onclick = () => {
    mask.querySelector("#acExitEditColor").value = EXIT_EDIT_DEFAULT_COLOR;
  };
  mask.querySelector("#acSave").onclick = async () => {
    try {
      await saveSettings({
        ...s,
        thread_rename_button_color: normalizeThreadRenameColor(mask.querySelector("#acRenameColor").value),
        exit_edit_color: normalizeHexColor(mask.querySelector("#acExitEditColor").value),
      });
      mask.remove();
      toast(t("设置已保存"));
    } catch (e) { toast(e.message, true); }
  };
}

/* ── 顶部按钮栏颜色设置（会话页 .chat-head 上的每个按钮）──────────
   与会话列表页的浏览器配色同一套思路：每个控件单独存「底色 + 字体颜色」。
   - 底色默认「无颜色」= 沿用现在的白底；自定义时自动调淡成一层浅色，
     否则整个按钮会变成一块重色、盖过文字。
   - 字体颜色默认 #1f2937（也就是现在的 --text），等于默认时不写变量、零行为变化。
   - 两个字号调整按钮（.zoom-controls）不在此列。
   DOM 侧只挂 --hb-bg / --hb-fg 两个自定义属性，由 app.css 的一条规则统一消费；
   纯 localStorage 显示偏好，经 ui_prefs_bridge 落盘。 */
const HEAD_BTN_FG_DEFAULT = "#1f2937";
const HEAD_BTN_BG_ALPHA = 0.12;
const HEAD_BTN_COLOR_FIELDS = [
  { key: "local-pdf-convert", icon: "📄", label: "将本地PDF转换为md" },
  { key: "local-md-convert", icon: "🖨", label: "将本地md转换为HTML" },
  { key: "edit-session-prompt", icon: "📝", label: "编辑会话常用prompt" },
  { key: "memory-store", icon: "🧠", label: "查看/编辑记忆库" },
  { key: "del-all-msg", icon: "🗑️", label: "删除全部历史消息" },
  { key: "edit-mode", icon: "✏️", label: "进入编辑模式" },
  { key: "proactive-summary", icon: "📝", label: "主动全量总结" },
  { key: "chain-export", icon: "🧾", label: "将消息链导出为连续HTML文件" },
  { key: "msg-dir", icon: "☰", label: "消息目录" },
  { key: "subgraph-sel", icon: "🔀", label: "主会话选择下拉" },
];
const headBtnBgKey = (key) => `head-btn-bg-${key}`;
const headBtnFgKey = (key) => `head-btn-fg-${key}`;

function applyHeadBtnColors() {
  $$("[data-head-btn]").forEach((el) => {
    const key = el.dataset.headBtn;
    if (!key) return;
    const bg = browserColorNorm(localStorage.getItem(headBtnBgKey(key)), null);
    const fg = browserColorNorm(localStorage.getItem(headBtnFgKey(key)), null);
    if (bg) el.style.setProperty("--hb-bg", browserColorTint(bg, HEAD_BTN_BG_ALPHA));
    else el.style.removeProperty("--hb-bg");
    if (fg && fg.toLowerCase() !== HEAD_BTN_FG_DEFAULT) el.style.setProperty("--hb-fg", fg);
    else el.style.removeProperty("--hb-fg");
  });
}

async function openHeadBtnColorSettings(back) {
  const state = {};
  HEAD_BTN_COLOR_FIELDS.forEach((f) => {
    state[f.key] = {
      bg: browserColorNorm(localStorage.getItem(headBtnBgKey(f.key)), null),
      fg: browserColorNorm(localStorage.getItem(headBtnFgKey(f.key)), null) || HEAD_BTN_FG_DEFAULT,
    };
  });
  const mask = document.createElement("div");
  mask.className = "modal-mask";
  const chipStyle = (st) => `background:${st.bg ? browserColorTint(st.bg, HEAD_BTN_BG_ALPHA) : "#ffffff"};color:${st.fg}`;
  const rowHtml = (f) => {
    const st = state[f.key];
    return `<div class="head-btn-color-row${st.bg ? "" : " no-bg"}" data-key="${f.key}">
      <span class="head-btn-color-chip" style="${chipStyle(st)}">Aa</span>
      <span class="head-btn-color-name">${f.icon} ${t(f.label)}</span>
      <span class="head-btn-color-fields">
        <label class="head-btn-color-field" title="${t("底色（会自动调淡成浅色）")}"><span>${t("底色")}</span><input type="color" data-field="bg" value="${st.bg || "#eef2ff"}"></label>
        <button type="button" class="btn small" data-act="bg-none" title="${t("无颜色（沿用现在的白底）")}" ${st.bg ? "" : "disabled"}>${t("无")}</button>
        <label class="head-btn-color-field" title="${t("字体颜色")}"><span>${t("字体颜色")}</span><input type="color" data-field="fg" value="${st.fg}"></label>
        <button type="button" class="btn small" data-act="reset">${t("恢复默认")}</button>
      </span>
    </div>`;
  };
  mask.innerHTML = `
    <div class="modal head-btn-color-modal" style="width:720px;max-height:84vh;overflow:auto;" data-modal-key="headBtnColors">
      <h3>🎨 ${t("顶部按钮栏颜色设置")}</h3>
      <div class="muted" style="margin-bottom:6px;line-height:1.65;">${t("会话页顶部按钮栏里每个按钮的底色与字体颜色，可分别单独设置。底色默认「无颜色」（沿用现在的白底），自定义的底色会自动调淡成一层浅色。")}</div>
      <div class="muted" style="margin-bottom:8px;line-height:1.65;">${t("两个字号调整按钮（普通字体、思考字体）不在此列。编辑模式按钮进入编辑模式后显示为「退出编辑模式」，那时的颜色由「退出编辑模式按钮颜色」接管。")}</div>
      <div class="head-btn-color-list">${HEAD_BTN_COLOR_FIELDS.map(rowHtml).join("")}</div>
      <div class="modal-actions">
        <div class="spacer" style="flex:1;"></div>
        <button class="btn" id="hbCancel">${t("返回")}</button>
        <button class="btn primary" id="hbSave">${t("保存")}</button>
      </div>
    </div>`;
  document.body.appendChild(mask);
  const syncRow = (row, key) => {
    const st = state[key];
    row.classList.toggle("no-bg", !st.bg);
    const noneBtn = row.querySelector('button[data-act="bg-none"]');
    if (noneBtn) noneBtn.disabled = !st.bg;
    const chip = row.querySelector(".head-btn-color-chip");
    if (chip) chip.setAttribute("style", chipStyle(st));
  };
  mask.addEventListener("input", (e) => {
    const input = e.target.closest("input[data-field]");
    if (!input) return;
    const row = input.closest(".head-btn-color-row");
    const key = row.dataset.key;
    const field = input.dataset.field;
    const val = browserColorNorm(input.value, field === "fg" ? HEAD_BTN_FG_DEFAULT : null);
    if (!val) return;
    state[key][field] = val;
    syncRow(row, key);
  });
  mask.addEventListener("click", (e) => {
    const btn = e.target.closest("button[data-act]");
    if (!btn) return;
    const row = btn.closest(".head-btn-color-row");
    const key = row.dataset.key;
    const act = btn.dataset.act;
    if (act === "bg-none") {
      state[key].bg = null;
    } else if (act === "reset") {
      state[key] = { bg: null, fg: HEAD_BTN_FG_DEFAULT };
      const bgInput = row.querySelector('input[data-field="bg"]');
      if (bgInput) bgInput.value = "#eef2ff";
      const fgInput = row.querySelector('input[data-field="fg"]');
      if (fgInput) fgInput.value = HEAD_BTN_FG_DEFAULT;
    } else {
      return;
    }
    syncRow(row, key);
  });
  mask.querySelector("#hbCancel").onclick = () => { mask.remove(); (back || openSettings)(); };
  mask.querySelector("#hbSave").onclick = () => {
    for (const f of HEAD_BTN_COLOR_FIELDS) {
      const st = state[f.key];
      if (st.bg) localStorage.setItem(headBtnBgKey(f.key), st.bg);
      else localStorage.removeItem(headBtnBgKey(f.key));
      if (st.fg && st.fg.toLowerCase() !== HEAD_BTN_FG_DEFAULT) localStorage.setItem(headBtnFgKey(f.key), st.fg);
      else localStorage.removeItem(headBtnFgKey(f.key));
    }
    applyHeadBtnColors();
    mask.remove();
    toast(t("设置已保存"));
  };
}

async function openColorSettings(back) {
  const mask = document.createElement("div");
  mask.className = "modal-mask";
  const row = (f, label) => `
    <div class="switch-row">
      <span class="sw-label">${label}</span>
      <input type="color" id="${f.key}" value="${getColor(f.key, f.def)}">
    </div>`;
  mask.innerHTML = `
    <div class="modal" style="width:480px;" data-modal-key="color">
      <h3>🎨 ${t("字体颜色设置")}</h3>
      <div class="muted" style="margin-bottom:4px;">${t("调整各板块文字颜色，仅本机生效。")}</div>
      ${row(COLOR_FIELDS[0], `🧠 ${t("思考过程")}`)}
      ${row(COLOR_FIELDS[1], `📝 ${t("正文")}`)}
      ${row(COLOR_FIELDS[2], `✅ ${t("工具结果")}`)}
      <div class="modal-actions">
        <button class="btn" id="colorReset">${t("恢复默认")}</button>
        <div class="spacer" style="flex:1;"></div>
        <button class="btn" id="colorCancel">${t("返回")}</button>
        <button class="btn primary" id="colorSave">${t("保存")}</button>
      </div>
    </div>`;
  document.body.appendChild(mask);

  mask.querySelector("#colorCancel").onclick = () => { mask.remove(); (back || openSettings)(); };
  mask.querySelector("#colorReset").onclick = () => {
    for (const f of COLOR_FIELDS) {
      localStorage.removeItem(f.key);
      const el = mask.querySelector("#" + f.key);
      if (el) el.value = f.def;
    }
    applyColors();
  };
  mask.querySelector("#colorSave").onclick = () => {
    for (const f of COLOR_FIELDS) {
      const el = mask.querySelector("#" + f.key);
      if (el) localStorage.setItem(f.key, el.value);
    }
    applyColors();
    mask.remove();
    toast(t("设置已保存"));
  };
}

/* ── 配对符号颜色设置（消息渲染池 / 输入栏编辑池，两套独立） ─────────────
   UI 参照「浏览器颜色自定义」：列表 + 原生取色器 + 新增/删除/清空；
   但没有优先级/上移下移——用户所有颜色地位平等，取色由 pairScan 的
   (顶层序号 + 嵌套深度) % 色板长度 决定。纯 localStorage 显示偏好。 */
function pairColorRowHtml(color, index) {
  return `<div class="pair-color-row" data-index="${index}">
    <span class="pair-color-chip" style="color:${color}" aria-hidden="true">()</span>
    <input type="color" class="pair-color-input" value="${color}" aria-label="${t("颜色")}">
    <button type="button" class="btn small danger pair-color-del" title="${t("删除")}">✕</button>
  </div>`;
}

async function openPairColorSettings(back) {
  let settings;
  try { settings = await getSettings(); } catch (e) { toast(e.message, true); return; }
  const pools = { render: pairPool("render"), input: pairPool("input") };
  const fullwidths = { render: pairFullwidth("render"), input: pairFullwidth("input") };
  const mask = document.createElement("div");
  mask.className = "modal-mask";
  const section = (scope, title, icon) => `
    <div class="pair-color-section" data-scope="${scope}">
      <div class="pair-color-title">${icon} ${title}</div>
      <div class="switch-row pair-color-fw-row">
        <span class="sw-label">${t("同时渲染全角括号（中文）")} <i class="info-icon">!<span class="tip">${t("开启后，本池还会给中文全角括号（）、【】、《》、「」等着色；默认关闭。")}</span></i></span>
        <label class="toggle"><input type="checkbox" class="pair-color-fw" ${fullwidths[scope] ? "checked" : ""}><span class="track"></span></label>
      </div>
      <div class="pair-color-list" id="pairList${scope === "render" ? "Render" : "Input"}"></div>
      <div class="pair-color-add-row">
        <button type="button" class="btn small pair-color-add" data-scope="${scope}">＋ ${t("新增颜色")}</button>
        <button type="button" class="btn small danger pair-color-clear" data-scope="${scope}">${t("清空本池")}</button>
      </div>
    </div>`;
  mask.innerHTML = `
    <div class="modal pair-color-modal" style="width:640px;max-height:84vh;overflow:auto;" data-modal-key="pairColors">
      <h3>🎨 ${t("配对符号颜色设置")}</h3>
      <div class="muted" style="margin-bottom:6px;line-height:1.65;">${t("为输入栏、编辑视窗与消息渲染中的配对符号（括号、公式定界符等）着色。同一父括号下的同级括号同色；父与子、同一条嵌套链上的任意两层自动取对比色。")}</div>
      <div class="muted" style="margin-bottom:8px;line-height:1.65;">${t("所有自定义颜色地位平等，按内容位置循环使用；数量不足时自动补充程序内置色板，保证嵌套层级对比鲜明。")}</div>
      <div class="switch-row pair-color-global-row" style="margin:2px 0 12px;">
        <span class="sw-label">🌈 ${t("显示配对符号多彩化")} <i class="info-icon">!<span class="tip">${t("开启后（默认），流式输出、历史浏览、快照与编辑模式里的配对符号（()[]{}、<>、/* */、LaTeX 定界符等）会按嵌套层级着色；关闭后消息渲染恢复纯色，输入栏与编辑弹窗仍保持彩色。")}</span></i></span>
        <label class="toggle"><input type="checkbox" id="pairColorGlobal" ${settings.render_pair_symbol_colors !== false ? "checked" : ""}><span class="track"></span></label>
      </div>
      <div class="switch-row pair-color-bold-row" style="margin:-6px 0 12px;">
        <span class="sw-label">${t("染色配对符号加粗显示")} <i class="info-icon">!<span class="tip">${t("开启后（默认），输入框与编辑弹窗里已经染色的配对符号会用描边加粗显示，颜色更容易辨认；不影响消息渲染。")}</span></i></span>
        <label class="toggle"><input type="checkbox" id="pairColorBold" ${pairBoldEnabled() ? "checked" : ""}><span class="track"></span></label>
      </div>
      ${section("render", t("消息渲染颜色池"), "🖥")}
      ${section("input", t("输入栏编辑颜色池"), "⌨")}
      <div class="modal-actions">
        <div class="spacer" style="flex:1;"></div>
        <button class="btn" id="pairColorCancel">${t("返回")}</button>
        <button class="btn primary" id="pairColorSave">${t("保存")}</button>
      </div>
    </div>`;
  document.body.appendChild(mask);

  const listEls = {
    render: mask.querySelector("#pairListRender"),
    input: mask.querySelector("#pairListInput"),
  };
  const emptyText = t("尚未自定义颜色，当前使用程序内置色板。");
  const renderPool = (scope) => {
    const list = listEls[scope];
    if (!list) return;
    if (!pools[scope].length) {
      list.innerHTML = `<div class="pair-color-empty">${emptyText}</div>`;
      return;
    }
    list.innerHTML = pools[scope].map((color, index) => pairColorRowHtml(color, index)).join("");
  };
  renderPool("render");
  renderPool("input");

  // 取色器 input 事件只更新数组与预览块，不整行重绘（否则原生取色器会关闭）。
  mask.addEventListener("input", (e) => {
    const input = e.target.closest(".pair-color-input");
    if (!input) return;
    const row = input.closest(".pair-color-row");
    const scope = input.closest(".pair-color-section").dataset.scope;
    const index = +row.dataset.index;
    if (!pools[scope] || !pools[scope][index]) return;
    const color = normalizePairColor(input.value, pools[scope][index]);
    pools[scope][index] = color;
    const chip = row.querySelector(".pair-color-chip");
    if (chip) chip.style.color = color;
  });
  mask.addEventListener("change", (e) => {
    const box = e.target.closest(".pair-color-fw");
    if (!box) return;
    const scope = box.closest(".pair-color-section").dataset.scope;
    fullwidths[scope] = box.checked;
  });
  mask.addEventListener("click", (e) => {
    const del = e.target.closest(".pair-color-del");
    if (del) {
      const row = del.closest(".pair-color-row");
      const scope = del.closest(".pair-color-section").dataset.scope;
      const index = +row.dataset.index;
      pools[scope].splice(index, 1);
      renderPool(scope);
      return;
    }
    const add = e.target.closest(".pair-color-add");
    if (add) {
      const scope = add.dataset.scope;
      if (pools[scope].length >= PAIR_POOL_MAX) return;
      pools[scope].push(pairRandomColor(pools[scope]));
      renderPool(scope);
      return;
    }
    const clear = e.target.closest(".pair-color-clear");
    if (clear) {
      pools[clear.dataset.scope] = [];
      renderPool(clear.dataset.scope);
    }
  });
  mask.querySelector("#pairColorCancel").onclick = () => { mask.remove(); (back || openSettings)(); };
  mask.querySelector("#pairColorSave").onclick = async () => {
    for (const scope of ["render", "input"]) {
      if (pools[scope].length) localStorage.setItem(PAIR_POOL_KEY[scope], JSON.stringify(pools[scope]));
      else localStorage.removeItem(PAIR_POOL_KEY[scope]);
      localStorage.setItem(PAIR_FULLWIDTH_KEY[scope], fullwidths[scope] ? "1" : "0");
    }
    applyPairPaletteVars();
    const globalOn = !!(mask.querySelector("#pairColorGlobal") || {}).checked;
    const boldOn = !!(mask.querySelector("#pairColorBold") || {}).checked;
    localStorage.setItem(PAIR_BOLD_KEY, boldOn ? "1" : "0");
    applyPairBold();
    try {
      await saveSettings({ ...settings, render_pair_symbol_colors: globalOn });
    } catch (e) { toast(e.message, true); return; }
    // 页面上已渲染的消息按新设置重着色（正常从主界面进入时没有聊天 DOM，这里兜底）。
    $$(".md-body.markdown-body").forEach(el => pairRepairDom(el, "render"));
    syncMsgHighlight();
    mask.remove();
    toast(t("设置已保存"));
  };
}

/* ── md 渲染颜色设置（标题 / 列表符号 / 加粗 / 引用 / 表格边框 / 公式） ─────
   纯 localStorage 显示偏好；未自定义时 CSS 回退到现有主题色，观感不变。 */
const MD_COLOR_LABELS = {
  "md-color-heading": "标题",
  "md-color-bullet": "无序列表符号",
  "md-color-bold": "加粗",
  "md-color-quote": "引用",
  "md-color-table-border": "表格边框",
  "md-color-inline-math": "行内公式",
  "md-color-display-math": "展示公式",
};

function openMdColorSettings(back) {
  const mask = document.createElement("div");
  mask.className = "modal-mask";
  const rowHtml = (field) => `
    <div class="switch-row">
      <span class="sw-label">${t(MD_COLOR_LABELS[field.key] || field.key)}</span>
      <span class="sw-inline">
        <input type="color" id="${field.key}" value="${normalizePairColor(localStorage.getItem(field.key), field.def)}">
        <button type="button" class="btn small" data-md-reset="${field.key}">${t("恢复默认")}</button>
      </span>
    </div>`;
  mask.innerHTML = `
    <div class="modal" style="width:520px;max-height:84vh;overflow:auto;" data-modal-key="mdColors">
      <h3>🎨 ${t("md渲染颜色设置")}</h3>
      <div class="muted" style="margin-bottom:6px;line-height:1.65;">${t("未自定义时保持现有主题颜色；仅影响会话里的消息渲染，不影响导出文件。")}</div>
      <div class="muted" style="margin-bottom:8px;line-height:1.65;">${t("若同时开启「显示配对符号多彩化」，公式里的配对符号优先按配对符号颜色渲染。")}</div>
      ${MD_COLOR_FIELDS.map(rowHtml).join("")}
      <div class="modal-actions">
        <button class="btn" id="mdColorResetAll">${t("恢复全部默认")}</button>
        <div class="spacer" style="flex:1;"></div>
        <button class="btn" id="mdColorCancel">${t("返回")}</button>
        <button class="btn primary" id="mdColorSave">${t("保存")}</button>
      </div>
    </div>`;
  document.body.appendChild(mask);

  const dirty = new Set();
  const inputFor = (key) => mask.querySelector("#" + key);
  const resetRow = (key) => {
    const field = MD_COLOR_FIELDS.find(f => f.key === key);
    const input = inputFor(key);
    if (field && input) input.value = field.def;
    dirty.add(key);
  };
  mask.addEventListener("input", (e) => {
    const input = e.target.closest("input[type=color]");
    if (!input || !input.id) return;
    dirty.add(input.id);
    const field = MD_COLOR_FIELDS.find(f => f.key === input.id);
    if (!field) return;
    // 即时预览：直接写当前变量；取消时由 applyMdColors() 按 localStorage 还原。
    const value = normalizePairColor(input.value, field.def);
    document.documentElement.style.setProperty(field.css, value);
  });
  mask.addEventListener("click", (e) => {
    const reset = e.target.closest("button[data-md-reset]");
    if (!reset) return;
    resetRow(reset.dataset.mdReset);
  });
  mask.querySelector("#mdColorResetAll").onclick = () => {
    // 只做「预览 + 标记 dirty」，不立刻写 localStorage：点「返回」时仍能按原设置还原。
    for (const field of MD_COLOR_FIELDS) {
      const input = inputFor(field.key);
      if (input) input.value = field.def;
      dirty.add(field.key);
      document.documentElement.style.setProperty(field.css, field.def);
    }
  };
  mask.querySelector("#mdColorCancel").onclick = () => { applyMdColors(); mask.remove(); (back || openSettings)(); };
  mask.querySelector("#mdColorSave").onclick = () => {
    for (const field of MD_COLOR_FIELDS) {
      if (!dirty.has(field.key)) continue;
      const input = inputFor(field.key);
      const value = input ? normalizePairColor(input.value, null) : null;
      if (value && value !== field.def) localStorage.setItem(field.key, value);
      else localStorage.removeItem(field.key);
    }
    applyMdColors();
    mask.remove();
    toast(t("设置已保存"));
  };
}


/* ── 聊天界面「图标及称谓」────────────────────────────────────────
   默认值：用户 / Assistant / 🧑 / 🤖 / 🧠；设置项留空即用默认（「用户」的默认值
   跟随界面语言）。历史浏览由服务端渲染，所以这些值存在全局 Settings
   （configs/settings.json）里，前端流式 / 编辑态渲染与后端历史 / 快照渲染共用同一份。 */
const CHAT_IDENTITY_DEFAULTS = {
  userName: "用户",
  userIcon: "🧑",
  assistantName: "Assistant",
  assistantIcon: "🤖",
  reasoningIcon: "🧠",
};

function chatIdentity() {
  const s = settingsCache || {};
  const pick = (v, d) => { const x = String(v == null ? "" : v).trim(); return x || d; };
  return {
    userName: pick(s.chat_user_name, t("用户")),
    userIcon: pick(s.chat_user_icon, CHAT_IDENTITY_DEFAULTS.userIcon),
    assistantName: pick(s.chat_assistant_name, CHAT_IDENTITY_DEFAULTS.assistantName),
    assistantIcon: pick(s.chat_assistant_icon, CHAT_IDENTITY_DEFAULTS.assistantIcon),
    reasoningIcon: pick(s.chat_reasoning_icon, CHAT_IDENTITY_DEFAULTS.reasoningIcon),
  };
}

/* 备选图标（约 160 个 emoji，含人物 / 物件 / 自然 / 符号几类）。
   用户也可以直接在输入框里填任意 emoji 或很短的文字。 */
const CHAT_ICON_CHOICES = (
  "🧑 👤 👨 👩 👦 👧 👴 👵 🧓 👶 🙋 🤵 👰 🧙 🧚 🧛 🧟 🦸 🦹 " +
  "🧑‍🎓 🧑‍🏫 🧑‍💻 🧑‍🔧 🧑‍🍳 🧑‍🚀 🧑‍⚕️ 🧑‍🌾 🧑‍🎤 🧑‍🎨 👮 🕵️ 💂 👷 🤴 👸 🧞 🧜 🧝 " +
  "🤖 👾 👽 🛸 👻 🧠 💡 💭 🔮 🪄 🔭 🧪 ⚗️ 🧬 🧫 🛠️ ⚙️ 🔧 🔩 📎 📌 📍 " +
  "📚 📖 📝 ✏️ 🖊️ 📄 📃 🗂️ 🗃️ 🗄️ 📁 📂 🗒️ 🗓️ 🔍 🔎 🧾 📊 📈 📉 🧮 " +
  "⭐ 🌟 ✨ 💫 🌈 ☀️ 🌤️ ⛅ 🌙 🔥 💧 🌊 🍀 🌸 🌻 🌹 🌲 🌴 🍁 🍄 " +
  "🦉 🦊 🐱 🐶 🐼 🐻 🐨 🐯 🦁 🐸 🐧 🦄 🐳 🐬 🦋 🐢 🐙 🦅 🕊️ 🐝 " +
  "🎯 🎨 🎭 🎬 🎵 🎶 🎧 🎮 🕹️ 🎲 🧩 🏆 🥇 🥈 🥉 🏅 ⚽ 🏀 🎾 🏓 " +
  "🚀 🛰️ 🧭 🗺️ 🧲 ⏰ ⏳ 🔔 📣 💬 🗯️ ❤️ 🧡 💛 💚 💙 💜 🖤 🤍"
).split(/\s+/).filter(Boolean);

/* ── 消息侧边线条设置（各式颜色设置 的子菜单） ───────────────
   纯前端显示偏好（localStorage），与「字体颜色设置」同一套做法：
   保存后立即 applyMsgSideLine()，历史 / 流式 / 快照 / 编辑态共用 CSS 变量。 */
async function openMsgSideLineSettings(back) {
  const mask = document.createElement("div");
  mask.className = "modal-mask";
  const on = msgSideLineGet(MSG_SIDE_KEYS.on, "0") === "1";
  const userOn = msgSideLineGet(MSG_SIDE_KEYS.user, "1") === "1";
  const toolOn = msgSideLineGet(MSG_SIDE_KEYS.tool, "1") === "1";
  const assistantOn = msgSideLineGet(MSG_SIDE_KEYS.assistant, "1") === "1";
  const colorVal = (key, def) => msgSideLineColor(msgSideLineGet(key, def), def);
  const subRow = (id, label, checked, colorId, color) => `
    <div class="switch-row">
      <span class="sw-label">${label}</span>
      <label class="toggle"><input type="checkbox" id="${id}" ${checked ? "checked" : ""}><span class="track"></span></label>
    </div>
    <div class="switch-row" id="${id}_color_row" style="${checked ? "" : "display:none;"}">
      <span class="sw-label">🎨 ${t("线条颜色")}</span>
      <span class="sw-inline"><input type="color" id="${colorId}" value="${color}"></span>
    </div>`;
  mask.innerHTML = `
    <div class="modal" style="width:520px;" data-modal-key="msgSideLine">
      <h3>📏 ${t("消息侧边线条设置")}</h3>
      <div class="muted" style="margin-bottom:4px;">${t("调整各类消息左侧线条的显示与颜色，仅本机生效。")}</div>
      <div class="switch-row">
        <span class="sw-label">📏 ${t("开启消息侧边线条")}</span>
        <label class="toggle"><input type="checkbox" id="msl_on" ${on ? "checked" : ""}><span class="track"></span></label>
      </div>
      <div id="msl_subs" style="${on ? "" : "display:none;"}">
        ${subRow("msl_user", `🧑 ${t("开启用户消息侧边线条")}`, userOn, "msl_user_color", colorVal(MSG_SIDE_KEYS.userColor, MSG_SIDE_DEFAULTS.userColor))}
        ${subRow("msl_tool", `✅ ${t("开启工具消息侧边线条")}`, toolOn, "msl_tool_color", colorVal(MSG_SIDE_KEYS.toolColor, MSG_SIDE_DEFAULTS.toolColor))}
        ${subRow("msl_assistant", `🤖 ${t("开启助手消息侧边线条")}`, assistantOn, "msl_assistant_color", colorVal(MSG_SIDE_KEYS.assistantColor, MSG_SIDE_DEFAULTS.assistantColor))}
      </div>
      <div class="modal-actions">
        <button class="btn" id="mslReset">${t("恢复默认")}</button>
        <div class="spacer" style="flex:1;"></div>
        <button class="btn" id="mslCancel">${t("返回")}</button>
        <button class="btn primary" id="mslSave">${t("保存")}</button>
      </div>
    </div>`;
  document.body.appendChild(mask);

  const close = () => mask.remove();
  const syncSubs = () => {
    mask.querySelector("#msl_subs").style.display = mask.querySelector("#msl_on").checked ? "" : "none";
  };
  const syncColors = (id) => {
    const rowEl = mask.querySelector("#" + id + "_color_row");
    if (rowEl) rowEl.style.display = mask.querySelector("#" + id).checked ? "" : "none";
  };
  mask.querySelector("#msl_on").addEventListener("change", syncSubs);
  ["msl_user", "msl_tool", "msl_assistant"].forEach((id) => {
    mask.querySelector("#" + id).addEventListener("change", () => syncColors(id));
  });
  mask.querySelector("#mslCancel").onclick = () => { close(); if (back) back(); };
  mask.addEventListener("click", (e) => { if (e.target === mask) close(); });

  const resetControls = () => {
    mask.querySelector("#msl_on").checked = false;
    mask.querySelector("#msl_user").checked = true;
    mask.querySelector("#msl_tool").checked = true;
    mask.querySelector("#msl_assistant").checked = true;
    mask.querySelector("#msl_user_color").value = MSG_SIDE_DEFAULTS.userColor;
    mask.querySelector("#msl_tool_color").value = MSG_SIDE_DEFAULTS.toolColor;
    mask.querySelector("#msl_assistant_color").value = MSG_SIDE_DEFAULTS.assistantColor;
    syncSubs();
    syncColors("msl_user");
    syncColors("msl_tool");
    syncColors("msl_assistant");
  };
  mask.querySelector("#mslReset").onclick = () => {
    Object.values(MSG_SIDE_KEYS).forEach((k) => { try { localStorage.removeItem(k); } catch (e) { /* ignore */ } });
    resetControls();
    applyMsgSideLine();
  };
  mask.querySelector("#mslSave").onclick = () => {
    const set = (k, v) => { try { localStorage.setItem(k, v); } catch (e) { /* ignore */ } };
    set(MSG_SIDE_KEYS.on, mask.querySelector("#msl_on").checked ? "1" : "0");
    set(MSG_SIDE_KEYS.user, mask.querySelector("#msl_user").checked ? "1" : "0");
    set(MSG_SIDE_KEYS.tool, mask.querySelector("#msl_tool").checked ? "1" : "0");
    set(MSG_SIDE_KEYS.assistant, mask.querySelector("#msl_assistant").checked ? "1" : "0");
    set(MSG_SIDE_KEYS.userColor, msgSideLineColor(mask.querySelector("#msl_user_color").value, MSG_SIDE_DEFAULTS.userColor));
    set(MSG_SIDE_KEYS.toolColor, msgSideLineColor(mask.querySelector("#msl_tool_color").value, MSG_SIDE_DEFAULTS.toolColor));
    set(MSG_SIDE_KEYS.assistantColor, msgSideLineColor(mask.querySelector("#msl_assistant_color").value, MSG_SIDE_DEFAULTS.assistantColor));
    applyMsgSideLine();
    close();
    toast(t("设置已保存"));
  };
}

async function openChatIdentitySettings() {
  let s;
  try { s = await getSettings(); } catch (e) { toast(e.message, true); return; }
  const def = CHAT_IDENTITY_DEFAULTS;
  const iconGrid = (key) => CHAT_ICON_CHOICES
    .map(e => `<button type="button" data-pick="${key}" data-icon="${esc(e)}">${e}</button>`).join("");
  const iconRow = (key, label, defIcon) => `
    <div class="switch-row ci-icon-row">
      <span class="sw-label">${label}</span>
      <span class="ci-ctl">
        <span class="ci-icon-preview" id="ci_prev_${key}">${esc(s["chat_" + key + "_icon"] || defIcon)}</span>
        <input type="text" id="ci_${key}_icon" class="ci-icon-input" maxlength="8" spellcheck="false"
               value="${esc(s["chat_" + key + "_icon"] || "")}" placeholder="${esc(defIcon)}">
        <button class="btn small" type="button" data-toggle-picker="${key}">${t("选择图标")}</button>
      </span>
    </div>
    <div class="ci-picker" id="ci_pick_${key}" style="display:none;">${iconGrid(key)}</div>`;

  const mask = document.createElement("div");
  mask.className = "modal-mask";
  mask.innerHTML = `
    <div class="modal chat-identity-modal" style="width:600px;max-height:86vh;overflow:auto;" data-modal-key="chatIdentity">
      <h3>💬 ${t("聊天图标及称谓自定义")}</h3>
      <div class="muted" style="margin-bottom:6px;line-height:1.7;">${t("自定义聊天界面里用户 / 助手 / 思考过程板块的图标与称谓。")}</div>
      <div class="muted" style="margin-bottom:6px;line-height:1.7;">${t("称谓与图标只影响聊天界面的显示，不会改变实际发送给模型的内容。")}</div>
      <div class="muted" style="margin-bottom:10px;line-height:1.7;">${t("留空则使用默认值。")}${t("自定义图标（可直接输入任意 emoji 或短文字）")}</div>

      <div class="settings-group">
        <div class="switch-row">
          <span class="sw-label">${t("用户称谓")}</span>
          <input type="text" id="ci_user_name" maxlength="40" value="${esc(s.chat_user_name || "")}" placeholder="${esc(t("用户"))}">
        </div>
        ${iconRow("user", t("用户图标"), def.userIcon)}
      </div>

      <div class="settings-group">
        <div class="switch-row">
          <span class="sw-label">${t("助手称谓")}</span>
          <input type="text" id="ci_assistant_name" maxlength="40" value="${esc(s.chat_assistant_name || "")}" placeholder="${esc(def.assistantName)}">
        </div>
        ${iconRow("assistant", t("助手图标"), def.assistantIcon)}
      </div>

      <div class="settings-group">
        ${iconRow("reasoning", t("思考图标"), def.reasoningIcon)}
      </div>

      <div class="muted" style="margin:4px 0 10px;line-height:1.7;">${t("图标与称谓保存后，重新进入会话（或刷新历史）即可看到新样式。")}</div>
      <div class="modal-actions">
        <button class="btn" id="ciReset">${t("恢复默认")}</button>
        <div class="spacer" style="flex:1;"></div>
        <button class="btn" id="ciCancel">${t("返回")}</button>
        <button class="btn primary" id="ciSave">${t("保存")}</button>
      </div>
    </div>`;
  document.body.appendChild(mask);

  const keys = ["user", "assistant", "reasoning"];
  const defIconOf = { user: def.userIcon, assistant: def.assistantIcon, reasoning: def.reasoningIcon };
  const inputOf = (k) => mask.querySelector(`#ci_${k}_icon`);
  const prevOf = (k) => mask.querySelector(`#ci_prev_${k}`);
  const pickerOf = (k) => mask.querySelector(`#ci_pick_${k}`);

  // 「选择图标」按钮：同一时间只展开一个备选面板
  $$("[data-toggle-picker]", mask).forEach(btn => {
    btn.onclick = () => {
      const k = btn.dataset.togglePicker;
      const open = pickerOf(k).style.display !== "none";
      keys.forEach(x => { const p = pickerOf(x); if (p) p.style.display = "none"; });
      if (pickerOf(k)) pickerOf(k).style.display = open ? "none" : "";
    };
  });
  // 点备选图标：写入输入框 + 更新预览 + 收起面板
  $$("[data-pick]", mask).forEach(btn => {
    btn.onclick = () => {
      const k = btn.dataset.pick;
      inputOf(k).value = btn.dataset.icon;
      prevOf(k).textContent = btn.dataset.icon;
      pickerOf(k).style.display = "none";
    };
  });
  // 手动输入时实时同步预览（清空则显示默认图标）
  keys.forEach(k => {
    const input = inputOf(k);
    input.oninput = () => { prevOf(k).textContent = (input.value || "").trim() || defIconOf[k]; };
  });

  mask.querySelector("#ciCancel").onclick = () => { mask.remove(); openSettings(); };
  mask.querySelector("#ciReset").onclick = () => {
    mask.querySelector("#ci_user_name").value = "";
    mask.querySelector("#ci_assistant_name").value = "";
    keys.forEach(k => { inputOf(k).value = ""; prevOf(k).textContent = defIconOf[k]; pickerOf(k).style.display = "none"; });
  };
  mask.querySelector("#ciSave").onclick = async () => {
    const val = (sel) => (mask.querySelector(sel).value || "").trim();
    try {
      await saveSettings({
        ...s,
        chat_user_name: val("#ci_user_name"),
        chat_user_icon: val("#ci_user_icon"),
        chat_assistant_name: val("#ci_assistant_name"),
        chat_assistant_icon: val("#ci_assistant_icon"),
        chat_reasoning_icon: val("#ci_reasoning_icon"),
      });
      mask.remove();
      toast(t("设置已保存"));
    } catch (e) { toast(e.message, true); }
  };
}

const BROWSER_COLOR_DEFAULT = { border_color: "#4f46e5", text_color: "#ffffff" };

function browserColorNorm(value, fallback) {
  let text = String(value || "").trim();
  if (!text) return fallback;
  if (!text.startsWith("#")) text = "#" + text;
  if (/^#[0-9a-f]{3}$/i.test(text)) {
    text = "#" + text.slice(1).split("").map(ch => ch + ch).join("");
  }
  return /^#[0-9a-f]{6}$/i.test(text) ? text.toLowerCase() : fallback;
}

function browserColorAutoText(border) {
  const digits = browserColorNorm(border, BROWSER_COLOR_DEFAULT.border_color).slice(1);
  const r = parseInt(digits.slice(0, 2), 16);
  const g = parseInt(digits.slice(2, 4), 16);
  const b = parseInt(digits.slice(4, 6), 16);
  return (0.299 * r + 0.587 * g + 0.114 * b) < 150 ? "#ffffff" : "#1f2937";
}

function browserColorTint(border, alpha) {
  const digits = browserColorNorm(border, BROWSER_COLOR_DEFAULT.border_color).slice(1);
  const r = parseInt(digits.slice(0, 2), 16);
  const g = parseInt(digits.slice(2, 4), 16);
  const b = parseInt(digits.slice(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

// 会话行是浅色底：第二色（text_color）如果是白/很亮的颜色，直接画左边条与圆点
// 几乎看不见。保持色相、按亮度等比压暗到可读范围；正常深浅的颜色原样返回。
function browserColorAccent(color) {
  const hex = browserColorNorm(color, BROWSER_COLOR_DEFAULT.text_color);
  const digits = hex.slice(1);
  const r = parseInt(digits.slice(0, 2), 16);
  const g = parseInt(digits.slice(2, 4), 16);
  const b = parseInt(digits.slice(4, 6), 16);
  const lum = 0.299 * r + 0.587 * g + 0.114 * b;
  if (lum <= 190) return hex;
  const scale = 150 / lum;
  const toHex = v => Math.max(0, Math.min(255, Math.round(v * scale))).toString(16).padStart(2, "0");
  return "#" + toHex(r) + toHex(g) + toHex(b);
}

function browserHslToHex(h, s, l) {
  const hue2rgb = (p, q, x) => {
    if (x < 0) x += 1;
    if (x > 1) x -= 1;
    if (x < 1 / 6) return p + (q - p) * 6 * x;
    if (x < 1 / 2) return q;
    if (x < 2 / 3) return p + (q - p) * (2 / 3 - x) * 6;
    return p;
  };
  let r, g, b;
  if (s === 0) {
    r = g = b = l;
  } else {
    const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
    const p = 2 * l - q;
    r = hue2rgb(p, q, h + 1 / 3);
    g = hue2rgb(p, q, h);
    b = hue2rgb(p, q, h - 1 / 3);
  }
  const toHex = v => Math.max(0, Math.min(255, Math.round(v * 255))).toString(16).padStart(2, "0");
  return "#" + toHex(r) + toHex(g) + toHex(b);
}

function browserRandomColor(usedBorders) {
  const used = new Set((usedBorders || []).map(v => browserColorNorm(v, "").toLowerCase()).filter(Boolean));
  for (let i = 0; i < 256; i++) {
    const color = browserHslToHex(Math.random(), 0.58 + Math.random() * 0.20, 0.36 + Math.random() * 0.20);
    if (!used.has(color)) return color;
  }
  return "#4f46e5";
}

async function openBrowserColorSettings(back) {
  let s;
  try { s = await getSettings(); } catch (e) { toast(e.message, true); return; }
  // 已开着浏览器的会话会占用颜色；在列表里标出来，避免误以为预设没生效。
  // 占用数据来自 /api/browser/occupied（一次请求）；弃养浏览器仍占色，也要算进来。
  let activeBorders = new Set();
  try {
    const live = await api("/api/browser/occupied");
    const colours = [
      ...((live.occupied_session || []).map(s => s.colour_theme || {})),
      ...(live.abandoned_colours || []),
    ];
    activeBorders = new Set(colours
      .map(c => browserColorNorm(c.border_color, "").toLowerCase())
      .filter(Boolean));
  } catch (e) { /* 状态接口失败不影响配色编辑 */ }
  let presets = Array.isArray(s.browser_color_presets)
    ? s.browser_color_presets.map(item => ({
        border_color: browserColorNorm(item && item.border_color, BROWSER_COLOR_DEFAULT.border_color),
        text_color: browserColorNorm(item && item.text_color, BROWSER_COLOR_DEFAULT.text_color),
      }))
    : [];

  const mask = document.createElement("div");
  mask.className = "modal-mask";
  mask.innerHTML = `
    <div class="modal browser-color-modal" style="width:620px;max-height:84vh;overflow:auto;" data-modal-key="browserColors">
      <h3>🎨 ${t("浏览器颜色自定义")}</h3>
      <div class="muted" style="margin-bottom:6px;line-height:1.65;">${t("为每个会话的浏览器指定边框色与字体主题色。按列表顺序依次分配；仍开着浏览器的会话会占用其颜色，已占用的会跳过；列表用完或全部被占用时自动生成不重复的随机颜色。")}</div>
      <div class="browser-color-list" id="browserColorList"></div>
      <div class="browser-color-add-row">
        <button class="btn small" id="browserColorAdd">＋ ${t("新增配色")}</button>
        <span class="muted">${t("颜色会在下一次打开浏览器时生效。")}</span>
      </div>
      <div class="muted browser-color-tip">${t("主色用于标签栏/边框和地址栏强调色；字体色用于标签文字与地址栏选中文字（不同浏览器内核表现略有差异）。")}</div>
      <div class="modal-actions">
        <button class="btn" id="browserColorClear">${t("清空全部")}</button>
        <div class="spacer" style="flex:1;"></div>
        <button class="btn" id="browserColorCancel">${t("返回")}</button>
        <button class="btn primary" id="browserColorSave">${t("保存")}</button>
      </div>
    </div>`;
  document.body.appendChild(mask);
  const listEl = mask.querySelector("#browserColorList");

  const rowHtml = (p, index) => `
    <div class="browser-color-row" data-index="${index}">
      <span class="browser-color-priority" title="${t("优先级")}">${index + 1}</span>
      <span class="browser-color-inuse" style="${activeBorders.has(p.border_color.toLowerCase()) ? "" : "display:none;"}">${t("使用中")}</span>
      <span class="browser-color-chip" style="background:${p.border_color};color:${p.text_color}">Aa</span>
      <div class="browser-color-fields">
        <label class="browser-color-field"><span>${t("浏览器边框颜色")}</span><input type="color" data-field="border_color" value="${p.border_color}"></label>
        <label class="browser-color-field"><span>${t("浏览器字体主题色")}</span><input type="color" data-field="text_color" value="${p.text_color}"></label>
      </div>
      <div class="browser-color-actions">
        <button class="btn small" type="button" data-act="up" title="${t("上移")}" ${index === 0 ? "disabled" : ""}>↑</button>
        <button class="btn small" type="button" data-act="down" title="${t("下移")}" ${index === presets.length - 1 ? "disabled" : ""}>↓</button>
        <button class="btn small danger" type="button" data-act="del" title="${t("删除")}">✕</button>
      </div>
    </div>`;

  const render = () => {
    if (!presets.length) {
      listEl.innerHTML = `<div class="browser-color-empty">${t("尚未设置配色。每打开一个浏览器会自动生成不重复的随机颜色。")}</div>`;
      return;
    }
    listEl.innerHTML = presets.map(rowHtml).join("");
  };
  render();

  listEl.addEventListener("input", e => {
    const input = e.target.closest("input[data-field]");
    if (!input) return;
    const row = input.closest(".browser-color-row");
    const index = +row.dataset.index;
    const field = input.dataset.field;
    if (!presets[index] || (field !== "border_color" && field !== "text_color")) return;
    presets[index][field] = browserColorNorm(input.value, BROWSER_COLOR_DEFAULT[field]);
    const chip = row.querySelector(".browser-color-chip");
    if (chip) {
      chip.style.background = presets[index].border_color;
      chip.style.color = presets[index].text_color;
    }
    const badge = row.querySelector(".browser-color-inuse");
    if (badge) {
      badge.style.display = activeBorders.has(presets[index].border_color.toLowerCase()) ? "" : "none";
    }
  });
  listEl.addEventListener("click", e => {
    const btn = e.target.closest("button[data-act]");
    if (!btn) return;
    const row = btn.closest(".browser-color-row");
    const index = +row.dataset.index;
    const act = btn.dataset.act;
    if (act === "del") presets.splice(index, 1);
    else if (act === "up" && index > 0) [presets[index - 1], presets[index]] = [presets[index], presets[index - 1]];
    else if (act === "down" && index < presets.length - 1) [presets[index + 1], presets[index]] = [presets[index], presets[index + 1]];
    else return;
    render();
  });
  mask.querySelector("#browserColorAdd").onclick = () => {
    const border = browserRandomColor(presets.map(p => p.border_color));
    presets.push({ border_color: border, text_color: browserColorAutoText(border) });
    render();
  };
  mask.querySelector("#browserColorClear").onclick = () => {
    if (!presets.length) return;
    presets = [];
    render();
  };
  mask.querySelector("#browserColorCancel").onclick = () => { mask.remove(); (back || openSettings)(); };
  mask.querySelector("#browserColorSave").onclick = async () => {
    const out = presets.map(p => ({
      border_color: browserColorNorm(p.border_color, BROWSER_COLOR_DEFAULT.border_color),
      text_color: browserColorNorm(p.text_color, BROWSER_COLOR_DEFAULT.text_color),
    }));
    try {
      await saveSettings({ ...s, browser_color_presets: out });
      mask.remove();
      toast(t("设置已保存"));
    } catch (e) { toast(e.message, true); }
  };
}

async function openCardSettings(back) {
  const mask = document.createElement("div");
  mask.className = "modal-mask";
  const colorRow = (f) => `
    <div class="switch-row">
      <span class="sw-label">${t(f.label)}</span>
      <span class="sw-inline">
        <input type="color" id="${f.key}" value="${cardGet(f.key, f.def)}">
        <button class="btn small" type="button" data-reset="${f.key}" data-def="${f.def}">${t("恢复默认")}</button>
      </span>
    </div>`;
  const styleRow = (f) => `
    <div class="switch-row">
      <span class="sw-label">${t(f.label)}</span>
      <label class="toggle"><input type="checkbox" id="${f.key}" ${cardGet(f.key, f.def) === "solid" ? "checked" : ""}><span class="track"></span></label>
    </div>`;
  mask.innerHTML = `
    <div class="modal card-set-modal" style="width:560px;max-height:82vh;overflow:auto;" data-modal-key="card">
      <h3>🃏 ${t("Multi-Agent卡片样式设置")}</h3>
      <div class="muted" style="margin-bottom:4px;">${t("调整主界面 multi-agent 卡片的按钮配色 / 样式、绶带与背景，仅本机生效。")}</div>
      <div class="card-set-section">
        <div class="card-set-title">${t("按钮颜色")}</div>
        <div class="card-set-body">${CARD_BTN_COLORS.map(colorRow).join("")}</div>
      </div>
      <div class="card-set-section">
        <div class="card-set-title">${t("按钮样式")}（${t("开启 = 颜色底白字，关闭 = 白底框线")}）</div>
        <div class="card-set-body">${CARD_BTN_STYLES.map(styleRow).join("")}</div>
      </div>
      <div class="card-set-section">
        <div class="card-set-title">${t("绶带")}</div>
        <div class="card-set-body">
          <div class="switch-row">
            <span class="sw-label">🎗 ${t("显示绶带")}</span>
            <label class="toggle"><input type="checkbox" id="card-ribbon-show" ${cardGet("card-ribbon-show", "1") !== "0" ? "checked" : ""}><span class="track"></span></label>
          </div>
          <div class="switch-row">
            <span class="sw-label">${t("颜色")}</span>
            <span class="sw-inline">
              <input type="color" id="card-ribbon-color" value="${cardGet("card-ribbon-color", CARD_THEME_BLUE)}">
              <button class="btn small" type="button" data-reset="card-ribbon-color" data-def="${CARD_THEME_BLUE}">${t("恢复默认")}</button>
            </span>
          </div>
          <div class="switch-row">
            <span class="sw-label">${t("条数")}</span>
            <input type="number" id="card-ribbon-count" min="1" max="5" value="${cardRibbonCount()}">
          </div>
        </div>
      </div>
      <div class="card-set-section">
        <div class="card-set-title">${t("卡片背景")}</div>
        <div class="card-set-body">
          <div class="switch-row">
            <span class="sw-label">${t("背景颜色")}</span>
            <span class="sw-inline">
              <input type="color" id="card-bg" value="${cardGet("card-bg", CARD_BG_DEF)}">
              <button class="btn small" type="button" data-reset="card-bg" data-def="${CARD_BG_DEF}">${t("恢复默认")}</button>
            </span>
          </div>
        </div>
      </div>
      <div class="modal-actions">
        <button class="btn" id="cardCancel">${t("返回")}</button>
        <button class="btn primary" id="cardSave">${t("保存")}</button>
      </div>
    </div>`;
  document.body.appendChild(mask);
  mask.querySelector("#cardCancel").onclick = () => { mask.remove(); (back || openSettings)(); };
  mask.querySelectorAll("[data-reset]").forEach(btn => {
    btn.onclick = () => {
      const el = mask.querySelector("#" + btn.dataset.reset);
      if (el) el.value = btn.dataset.def;
    };
  });
  mask.querySelector("#cardSave").onclick = () => {
    CARD_BTN_COLORS.forEach(f => cardSetOrClear(f.key, mask.querySelector("#" + f.key).value, f.def));
    CARD_BTN_STYLES.forEach(f => cardSetOrClear(f.key, mask.querySelector("#" + f.key).checked ? "solid" : "outline", f.def));
    cardSetOrClear("card-ribbon-color", mask.querySelector("#card-ribbon-color").value, CARD_THEME_BLUE);
    cardSetOrClear("card-bg", mask.querySelector("#card-bg").value, CARD_BG_DEF);
    const cnt = Math.min(5, Math.max(1, parseInt(mask.querySelector("#card-ribbon-count").value, 10) || 2));
    cardSetOrClear("card-ribbon-count", String(cnt), "2");
    if (mask.querySelector("#card-ribbon-show").checked) localStorage.removeItem("card-ribbon-show");
    else localStorage.setItem("card-ribbon-show", "0");
    applyCardSettings();
    mask.remove();
    toast(t("设置已保存"));
  };
}

async function openHtmlConfigSettings() {
  let cfg, defaults, s;
  try {
    const r = await api("/api/export-html-config");
    cfg = r.config; defaults = r.defaults;
  } catch (e) { toast(e.message, true); return; }
  try { s = await getSettings(); } catch (e) { s = {}; }
  const mask = document.createElement("div");
  mask.className = "modal-mask";

  const fid = (path) => "cfg-" + path.join("_");
  const rows = HTML_CFG_SCHEMA.map(sec => {
    const items = sec.items.map(it => {
      const id = fid(it.p);
      const val = cfgGet(cfg, it.p);
      const input = it.type === "color"
        ? `<input type="color" id="${id}" value="${esc(String(val))}">`
        : `<input type="text" id="${id}" value="${esc(String(val))}">`;
      return `<div class="switch-row"><span class="sw-label">${t(it.label)}</span>${input}</div>`;
    }).join("");
    return `<div class="muted" style="margin:10px 0 2px;">${t(sec.section)}</div>${items}`;
  }).join("");

  mask.innerHTML = `
    <div class="modal" style="width:520px;max-height:82vh;overflow:auto;" data-modal-key="htmlConfig">
      <h3>🖨 ${t("HTML 转换配置表")}</h3>
      <div class="muted" style="margin-bottom:4px;">${t("调整导出 HTML 的纸张、预览与配色。")}</div>
      ${rows}
      <div class="modal-actions">
        <button class="btn" id="cfgReset">${t("恢复默认")}</button>
        <div class="spacer" style="flex:1;"></div>
        <button class="btn" id="cfgCancel">${t("返回")}</button>
        <button class="btn primary" id="cfgSave">${t("保存")}</button>
      </div>
    </div>`;
  document.body.appendChild(mask);

  const collect = () => {
    const out = {};
    HTML_CFG_SCHEMA.forEach(sec => sec.items.forEach(it => {
      const el = mask.querySelector("#" + fid(it.p));
      if (el) cfgSet(out, it.p, el.value);
    }));
    return out;
  };

  mask.querySelector("#cfgCancel").onclick = () => { mask.remove(); openSettings(); };
  mask.querySelector("#cfgReset").onclick = () => {
    HTML_CFG_SCHEMA.forEach(sec => sec.items.forEach(it => {
      const el = mask.querySelector("#" + fid(it.p));
      if (el) el.value = cfgGet(defaults, it.p);
    }));
  };
  mask.querySelector("#cfgSave").onclick = async () => {
    try {
      await saveSettings({ ...s, export_html_config: collect() });
      mask.remove();
      toast(t("设置已保存"));
    } catch (e) { toast(e.message, true); }
  };
}

/* 「导出消息链为HTML文件」子菜单：顶部开关（默认开启）+ 浮层里两种 Message 的预览行数。
   导出本身复用系统设置里的「HTML 输出路径」与「HTML 转换配置表」，这里不重复设置。 */
async function openChainExportSettings() {
  let s;
  try { s = await getSettings(); } catch (e) { toast(e.message, true); return; }
  const clamp = (v, def) => {
    const n = parseInt(v, 10);
    return Number.isFinite(n) ? Math.min(50, Math.max(1, n)) : def;
  };
  const mask = document.createElement("div");
  mask.className = "modal-mask";
  mask.innerHTML = `
    <div class="modal" style="width:560px;" data-modal-key="chainExportSettings">
      <h3>🧾 ${t("导出消息链为HTML文件")}</h3>
      <div class="switch-row">
        <span class="sw-label">${t("启用「导出消息链为HTML文件」")} <i class="info-icon">!<span class="tip">${t("开启后（默认），会话页顶部按钮区会出现「将消息链导出为连续HTML文件」按钮；分屏模式下左右两列各一个。关闭后按钮不再显示，已保存的消息与设置不受影响。")}</span></i></span>
        <label class="toggle"><input type="checkbox" id="chainSetEnabled" ${s.export_chain_html !== false ? "checked" : ""}><span class="track"></span></label>
      </div>
      <div id="chainSetFields" style="${s.export_chain_html !== false ? "" : "display:none;"}">
        <div class="muted" style="margin:10px 0 2px;">${t("浮层预览行数")}</div>
        <div class="switch-row">
          <span class="sw-label">${t("HumanMessage 显示行数")} <i class="info-icon">!<span class="tip">${t("导出浮层里每条用户消息（HumanMessage）默认显示的行数（1~50，默认 3）。超出的内容在最后一行末尾显示省略号。")}</span></i></span>
          <span class="sw-inline"><input type="number" id="chainSetHumanLines" min="1" max="50" step="1" value="${clamp(s.chain_export_human_lines, 3)}"></span>
        </div>
        <div class="switch-row">
          <span class="sw-label">${t("AIMessage 显示行数")} <i class="info-icon">!<span class="tip">${t("导出浮层里每条 AI 回复正文（AIMessage 的 text 内容，不含思考与工具调用）默认显示的行数（1~50，默认 5）。超出的内容在最后一行末尾显示省略号。")}</span></i></span>
          <span class="sw-inline"><input type="number" id="chainSetAiLines" min="1" max="50" step="1" value="${clamp(s.chain_export_ai_lines, 5)}"></span>
        </div>
        <div class="muted" style="margin:10px 0 0;line-height:1.65;">${t("导出时使用系统设置里的「HTML 输出路径」与「HTML 转换配置表」：用户消息以引用块（含聊天称谓标题）融入 AI 回复之间，连续排版、不强制分页，尽量节约纸张。输出路径为空时无法导出。")}</div>
      </div>
      <div class="modal-actions">
        <button class="btn" id="chainSetCancel">${t("返回")}</button>
        <button class="btn primary" id="chainSetSave">${t("保存")}</button>
      </div>
    </div>`;
  document.body.appendChild(mask);
  const syncFields = () => {
    const on = mask.querySelector("#chainSetEnabled").checked;
    mask.querySelector("#chainSetFields").style.display = on ? "" : "none";
  };
  mask.querySelector("#chainSetEnabled").addEventListener("change", syncFields);
  syncFields();
  mask.querySelector("#chainSetCancel").onclick = () => { mask.remove(); openSettings(); };
  mask.querySelector("#chainSetSave").onclick = async () => {
    try {
      const enabled = mask.querySelector("#chainSetEnabled").checked;
      await saveSettings({
        ...s,
        export_chain_html: enabled,
        chain_export_human_lines: clamp(mask.querySelector("#chainSetHumanLines").value, 3),
        chain_export_ai_lines: clamp(mask.querySelector("#chainSetAiLines").value, 5),
      });
      // 设置面板可能是在对话页里打开的：不强制重新渲染整个会话，直接把当前页的
      // 按钮显隐同步过来，避免「关了开关按钮还在 / 开了开关要重进会话才出现」。
      $$("#chainExportBtn, #refChainExportBtn").forEach((el) => {
        el.style.display = enabled ? "" : "none";
      });
      mask.remove();
      toast(t("设置已保存"));
    } catch (e) { toast(e.message, true); }
  };
}

async function openBrowserDelaySettings(back) {
  let defaults = {}, s;
  try {
    defaults = (await api("/api/browser-timing")).defaults || {};
  } catch (e) { toast(e.message, true); return; }
  try { s = await getSettings(); } catch (e) { s = {}; }
  const cfg = s.browser_timing || {};
  const mask = document.createElement("div");
  mask.className = "modal-mask";

  const fid = (path) => "bt-" + path.join("_");
  const getVal = (p) => {
    const v = cfgGet(cfg, p);
    return (v === "" || v == null) ? cfgGet(defaults, p) : v;
  };
  const asPair = (v, fallback) => {
    if (Array.isArray(v)) return v;
    if (v !== "" && v != null) return [v, v];
    return Array.isArray(fallback) ? fallback : [0, 0];
  };

  const sections = BROWSER_DELAY_SCHEMA.map(sec => {
    const rows = sec.items.map(it => {
      const id = fid(it.p);
      const step = it.step || 0.01;
      let input;
      if (it.pair) {
        const arr = asPair(getVal(it.p), it.def);
        input = `<span class="sw-inline"><input type="number" id="${id}_min" min="0" step="${step}" value="${esc(String(arr[0]))}"><span class="muted">~</span><input type="number" id="${id}_max" min="0" step="${step}" value="${esc(String(arr[1]))}"></span>`;
      } else {
        input = `<input type="number" id="${id}" min="0" step="${step}" value="${esc(String(getVal(it.p)))}">`;
      }
      return `<div class="delay-item"><div class="switch-row"><span class="sw-label">${t(it.label)}</span>${input}</div><div class="muted delay-desc">${t(it.desc)}</div></div>`;
    }).join("");
    return `<div class="delay-section-title">${t(sec.section)}</div>${rows}`;
  }).join("");

  mask.innerHTML = `
    <div class="modal" style="width:640px;max-height:84vh;overflow:auto;" data-modal-key="browserDelay">
      <h3>⏱ ${t("浏览器交互延迟设置")}</h3>
      <div class="muted" style="margin-bottom:6px;">${t("调整 LLM 操作浏览器时各环节的等待时长，单位为秒。数值越小响应越快，但过小可能抓不到刚加载 / 刚跳转的页面；数值越大越稳妥但更慢。修改保存后，下一次浏览器工具调用即生效。")}</div>
      ${sections}
      <div class="modal-actions">
        <button class="btn" id="btReset">${t("恢复默认")}</button>
        <div class="spacer" style="flex:1;"></div>
        <button class="btn" id="btCancel">${t("返回")}</button>
        <button class="btn primary" id="btSave">${t("保存")}</button>
      </div>
    </div>`;
  document.body.appendChild(mask);

  const collect = () => {
    const out = {};
    BROWSER_DELAY_SCHEMA.forEach(sec => sec.items.forEach(it => {
      const id = fid(it.p);
      if (it.pair) {
        let mn = parseFloat(mask.querySelector("#" + id + "_min").value);
        let mx = parseFloat(mask.querySelector("#" + id + "_max").value);
        if (!Number.isFinite(mn)) mn = 0;
        if (!Number.isFinite(mx)) mx = 0;
        cfgSet(out, it.p, [mn, mx]);
      } else {
        let v = parseFloat(mask.querySelector("#" + id).value);
        if (!Number.isFinite(v)) v = 0;
        cfgSet(out, it.p, v);
      }
    }));
    return out;
  };

  mask.querySelector("#btCancel").onclick = () => { mask.remove(); (back || openSettings)(); };
  mask.querySelector("#btReset").onclick = () => {
    BROWSER_DELAY_SCHEMA.forEach(sec => sec.items.forEach(it => {
      const id = fid(it.p);
      if (it.pair) {
        const arr = asPair(cfgGet(defaults, it.p), it.def);
        mask.querySelector("#" + id + "_min").value = arr[0];
        mask.querySelector("#" + id + "_max").value = arr[1];
      } else {
        mask.querySelector("#" + id).value = cfgGet(defaults, it.p);
      }
    }));
  };
  mask.querySelector("#btSave").onclick = async () => {
    try {
      await saveSettings({ ...s, browser_timing: collect() });
      mask.remove();
      toast(t("设置已保存"));
    } catch (e) { toast(e.message, true); }
  };
}

async function openToolResultDisplaySettings() {
  let s;
  try { s = await getSettings(); } catch (e) { toast(e.message, true); return; }
  const mask = document.createElement("div");
  mask.className = "modal-mask";

  const section = (title, fullKey, linesKey, charsKey, defFull, defLines, defChars) => {
    const full = (s[fullKey] === undefined) ? defFull : !!s[fullKey];
    const lines = (s[linesKey] === undefined) ? defLines : s[linesKey];
    const chars = (s[charsKey] === undefined) ? defChars : s[charsKey];
    return `
      <div class="delay-section-title">${t(title)}</div>
      <div class="switch-row">
        <span class="sw-label">${t("展示完整工具调用结果")}</span>
        <label class="toggle"><input type="checkbox" id="${fullKey}" ${full ? "checked" : ""}><span class="track"></span></label>
      </div>
      <div id="${fullKey}_fields" style="${full ? "display:none;" : ""}">
        <div class="switch-row">
          <span class="sw-label">${t("最多展示多少行")} <i class="info-icon">!<span class="tip">${t("超过该行数即截断显示；填 0 表示不限。")}</span></i></span>
          <input type="number" min="0" step="1" id="${linesKey}" value="${esc(String(lines))}">
        </div>
        <div class="switch-row">
          <span class="sw-label">${t("最多展示多少字")} <i class="info-icon">!<span class="tip">${t("超过该字数即截断显示；填 0 表示不限。与行数上限同时填写时，触发任意一个就截断。")}</span></i></span>
          <input type="number" min="0" step="1" id="${charsKey}" value="${esc(String(chars))}">
        </div>
      </div>`;
  };

  mask.innerHTML = `
    <div class="modal" style="width:540px;" data-modal-key="toolResultDisplay">
      <h3>📄 ${t("工具调用结果显示设置")}</h3>
      <div class="muted" style="margin-bottom:6px;">${t("设置工具调用结果在「流式输出」和「查看历史消息」中的展示方式：可展示完整结果，或按「最多行数 / 最多字数」截断（0 表示不限；两个上限都填时，触发任意一个就截断）。工具结果若是单行 JSON，会先结构化再展示。")}</div>
      ${section("流式输出", "tool_result_stream_full", "tool_result_stream_max_lines", "tool_result_stream_max_chars", true, 0, 0)}
      ${section("查看历史消息", "tool_result_history_full", "tool_result_history_max_lines", "tool_result_history_max_chars", false, 50, 0)}
      <div class="modal-actions">
        <button class="btn" id="trCancel">${t("返回")}</button>
        <button class="btn primary" id="trSave">${t("保存")}</button>
      </div>
    </div>`;
  document.body.appendChild(mask);

  const bindToggle = (fullKey) => {
    const cb = mask.querySelector("#" + fullKey);
    const fields = mask.querySelector("#" + fullKey + "_fields");
    if (!cb || !fields) return;
    const upd = () => { fields.style.display = cb.checked ? "none" : ""; };
    cb.addEventListener("change", upd);
    upd();
  };
  bindToggle("tool_result_stream_full");
  bindToggle("tool_result_history_full");

  const readInt = (id) => {
    const n = parseInt(mask.querySelector("#" + id).value, 10);
    return Number.isFinite(n) && n > 0 ? n : 0;
  };

  mask.querySelector("#trCancel").onclick = () => { mask.remove(); openSettings(); };
  mask.querySelector("#trSave").onclick = async () => {
    try {
      await saveSettings({
        ...s,
        tool_result_stream_full: mask.querySelector("#tool_result_stream_full").checked,
        tool_result_stream_max_lines: readInt("tool_result_stream_max_lines"),
        tool_result_stream_max_chars: readInt("tool_result_stream_max_chars"),
        tool_result_history_full: mask.querySelector("#tool_result_history_full").checked,
        tool_result_history_max_lines: readInt("tool_result_history_max_lines"),
        tool_result_history_max_chars: readInt("tool_result_history_max_chars"),
      });
      mask.remove();
      toast(t("设置已保存"));
    } catch (e) { toast(e.message, true); }
  };
}

async function setDefault(id) {
  try { const cfg = await api("/api/agents/" + encodeURIComponent(id)); await api("/api/default", { method: "PUT", body: JSON.stringify(cfg) }); toast(t("已设为默认配置")); }
  catch (e) { toast(e.message, true); }
}
async function deleteAgent(id, name) {
  if (!confirm(`${t("确定删除配置")}「${name}」？\n（${t("不会删除数据库里的会话历史")}）`)) return;
  try { await api("/api/agents/" + encodeURIComponent(id), { method: "DELETE" }); toast(t("已删除")); renderAgents(); }
  catch (e) { toast(e.message, true); }
}

/* ================= 视图2：配置编辑器 ================= */
async function renderEditorView() {
  const leave = async () => { if (await confirmLeave()) goAgents(); };
  app.innerHTML = topbar("返回", () => leave());
  const view = document.createElement("div");
  view.className = "view";
  app.appendChild(view);
  bindBack(() => leave());

  const isNew = !S.agentId && !S.editingDefault;
  const isDefault = S.editingDefault;
  let cfg;
  if (S.editingDefault) cfg = await api("/api/default");
  else if (S.agentId) cfg = await api("/api/agents/" + encodeURIComponent(S.agentId));
  else cfg = await api("/api/default");

  const canEditSubs = isNew || isDefault;
  const title = isDefault ? t("编辑默认配置") : (isNew ? t("新建 multi-agent") : `${t("编辑")}「${cfg.name}」`);

  view.innerHTML = `
    <h2 class="section-title">${esc(title)}</h2>
    ${isNew ? `<div class="muted" style="margin-bottom:16px;">${t("表单已按默认配置预填，请修改差异项。创建后子 agent 不可增删改名。")}</div>` : ""}
    <div id="editorForm"></div>
    <div style="margin-top:20px;display:flex;gap:12px;justify-content:flex-end;">
      <button class="btn" id="cancelBtn">${t("取消")}</button>
      <button class="btn primary" id="saveBtn">${t("保存")}</button>
    </div>`;
  $("#cancelBtn").onclick = () => leave();
  $("#saveBtn").onclick = () => saveConfig(cfg, isNew, isDefault);
  await getSettings().catch(() => {});
  buildForm(cfg, canEditSubs);
  bindDirty(view);
}

const info = (tip) => `<i class="info-icon">!<span class="tip">${t(tip)}</span></i>`;

const PH = {
  name: "例如 研究助理",
  prefix: "例如 postgresql://user:passwd@localhost:5432/",
  main_system_prompt: "例如：你是一名研究助理，负责理解用户问题，将复杂任务拆解并委派给合适的子 agent，汇总后给出结构化、准确的回答。请使用中文。",
  main_api_key: "例如 sk-...",
  root_dir: "例如 C:\\Agent_WorkPlace",
  emb_cache: "留空则使用默认缓存目录",
  sub_name: "例如 web_search_agent",
  sub_description: "例如：负责联网搜索，将需要查询的内容与注意事项告知它，它会返回检索到的原文片段。",
  sub_system_prompt: "例如：你是一名联网搜索子 agent，负责为主 agent 检索网页信息，最终输出检索到的原文或相关片段。",
  sub_api_key: "例如 sk-...",
};
const ph = (key) => (settingsCache && settingsCache.show_placeholders !== false) ? ` placeholder="${esc(t(PH[key]))}"` : "";
const slugify = (s) => (s || "").trim().replace(/[^0-9a-zA-Z\u4e00-\u9fa5_-]+/g, "-").replace(/^-+|-+$/g, "").toLowerCase() || "agent";

// tooltip 智能定位：优先右侧，空间不足翻左侧，两侧都不足则收窄宽度自动换行；
// 水平/垂直均钳制在视口内，永不越界。用 position:fixed 避免被滚动容器裁切或撑出滚动条。
const TIP_GAP = 16, TIP_MARGIN = 8, TIP_MIN_W = 140;
document.addEventListener("mouseover", (e) => {
  const icon = e.target.closest && e.target.closest(".info-icon");
  if (!icon) return;
  const tip = icon.querySelector(".tip");
  if (!tip) return;
  tip.style.visibility = "hidden";
  tip.style.display = "block";
  tip.style.maxWidth = "";
  tip.style.left = "0px";
  tip.style.top = "0px";
  const vw = document.documentElement.clientWidth;
  const vh = document.documentElement.clientHeight;
  const rect = icon.getBoundingClientRect();
  let tw = tip.offsetWidth;
  let th = tip.offsetHeight;
  const spaceRight = vw - (rect.right + TIP_GAP) - TIP_MARGIN;
  const spaceLeft = rect.left - TIP_GAP - TIP_MARGIN;
  let left;
  if (tw <= spaceRight) {
    left = rect.right + TIP_GAP;
  } else if (tw <= spaceLeft) {
    left = rect.left - TIP_GAP - tw;
  } else {
    const useRight = spaceRight >= spaceLeft;
    tip.style.maxWidth = Math.min(Math.max(useRight ? spaceRight : spaceLeft, TIP_MIN_W), vw - TIP_MARGIN * 2) + "px";
    tw = tip.offsetWidth;
    th = tip.offsetHeight;
    left = useRight ? rect.right + TIP_GAP : rect.left - TIP_GAP - tw;
  }
  left = Math.min(Math.max(left, TIP_MARGIN), vw - TIP_MARGIN - tw);
  let top = rect.top + rect.height / 2 - th / 2;
  top = Math.min(Math.max(top, TIP_MARGIN), vh - TIP_MARGIN - th);
  tip.style.left = Math.round(left) + "px";
  tip.style.top = Math.round(top) + "px";
  tip.style.display = "";
  tip.style.visibility = "";
  icon.classList.add("show");
});
document.addEventListener("mouseout", (e) => {
  const icon = e.target.closest && e.target.closest(".info-icon");
  if (icon) icon.classList.remove("show");
});

// 记忆附着按钮：点击在当前视窗内弹出本条用户消息附着的记忆（事件委托，覆盖历史/流式动态创建的按钮）
document.addEventListener("click", (e) => {
  const btn = e.target && e.target.closest && e.target.closest(".mem-attach-btn");
  if (!btn) return;
  const block = btn.closest(".user-msg-block");
  const panel = block && block.querySelector(".mem-attach-panel");
  if (!panel) return;
  btn.classList.add("on");
  showContentModal(`🔖 ${t("记忆附着")}`, panel.innerHTML, () => btn.classList.remove("on"));
});

// 浏览器工具结果的「查看 content」按钮：点击弹窗展示去掉引号、\n/\t 已还原为真实换行/tab 的 content。
document.addEventListener("click", (e) => {
  const btn = e.target && e.target.closest && e.target.closest(".tool-content-btn");
  if (!btn) return;
  let text = "";
  try { text = b64ToUtf8(btn.getAttribute("data-tool-content-b64") || ""); } catch (err) { text = ""; }
  showContentModal(`📄 ${t("工具结果 content")}`, `<pre class="tool-content-pre">${esc(text)}</pre>`);
});

/* ================= 消息撤回（只出现在最后一条用户消息的右下角）=================
   图标由后端 history_render 画在「整段历史最后一条 HumanMessage」上（子图历史 / 快照 /
   会话导出都不画，参考列由 history 接口的 ?retractable=0 关掉），点击走事件委托：
   历史在切视图 / 运行结束 / 撤回后都会被重渲染，逐节点绑 onclick 会丢。
   确认后调 POST /retract：后端按 checkpoint 序列从新到旧找到「第一个不包含这条
   HumanMessage 的 checkpoint」，把它之后的所有 checkpoint（含子 agent 的 namespace）
   从数据库真删除，然后前端原地重拉 /history。 */
document.addEventListener("click", async (e) => {
  const btn = e.target && e.target.closest && e.target.closest(".retract-btn");
  if (!btn) return;
  e.preventDefault();
  await retractLastUserMessage(btn);
});

async function retractLastUserMessage(btn) {
  if (S.view !== "chat" || !S.agentId || !S.threadId) return;
  // 只认主会话列里的图标：参考列 / 别处万一残留了按钮，也绝不能拿主会话的 id 去撤回。
  if (!btn || !btn.closest || !btn.closest("#historyMd")) return;
  const stream = activeSessionStream;
  if (stream && stream.isBusy()) {
    toast(t("回复还在进行中，请等它结束再撤回。"), true);
    return;
  }
  const pane = $("#historyPane");
  const agentId = S.agentId, threadId = S.threadId;
  // 把「图标所在那条消息的下标」带上：后端会校验它仍然是最后一条用户消息，防止
  // 期间历史被别的窗口改过、结果撤掉了比用户预期更多的内容。
  const block = btn.closest(".user-msg-block");
  const rawIndice = block ? block.getAttribute("data-msg-indice") : null;
  const expect = rawIndice == null || rawIndice === "" ? null : Number(rawIndice);
  const expectQs =
    expect == null || !isFinite(expect)
      ? ""
      : `?expect_last_human_indice=${encodeURIComponent(expect)}`;

  // 先只读预览这次撤回的结果。是否要额外提示「会清掉当前的所有消息」，只看预览里
  // 「撤回后还剩几条消息」——见下面的判定。
  let preview = null;
  try {
    preview = await api(
      `/api/agents/${encodeURIComponent(agentId)}/threads/${encodeURIComponent(threadId)}/retract/preview${expectQs}`
    );
  } catch (err) {
    preview = null; // 预览失败不影响撤回本身，退回通用文案
  }

  let promptText = t(
    "撤回会删除这条用户消息及其之后的所有消息：AI 回复、子 agent 的回复与工具调用记录都会一并消失，子 agent 的对话上下文也会同步回退到这条消息之前。此操作不可恢复，是否确认撤回？"
  );
  // 判定标准只看「撤回后还剩几条消息」：剩 0 条就说明当前的所有消息都会没，
  // 必须明确告知。它一次覆盖三种成因：
  //   · 正常会话撤回第一条消息 → 退到初始的空快照，消息全没了；
  //   · cleared_to_empty → 边界与当前历史之间有过批量裁剪，落成一条空消息链；
  //   · deleted_all → 每个 checkpoint 都含这条消息，整个会话的 checkpoint 全删。
  if (preview && Number(preview.remaining_messages) === 0) {
    promptText +=
      "\n\n" +
      t("注意：这次撤回会清掉当前的所有消息（不只是这条之后的），无法恢复。");
  }
  const ans = await askConfirm(promptText, {
    // 分屏时这条图标在主列：确认框也限制在主列内，不越过中间分隔线。
    scopeEl: pane ? pane.closest(".split-pane-wrap") : null,
    side: "main",
    buttons: [
      { v: "no", label: t("否") },
      { v: "yes", label: t("确认撤回"), danger: true },
    ],
  });
  if (ans !== "yes") return;

  let result = null;
  try {
    result = await api(
      `/api/agents/${encodeURIComponent(agentId)}/threads/${encodeURIComponent(threadId)}/retract`,
      {
        method: "POST",
        body: JSON.stringify(
          expect == null || !isFinite(expect) ? {} : { expect_last_human_indice: expect }
        ),
      }
    );
  } catch (err) {
    toast(t("撤回失败") + "：" + ((err && err.message) || ""), true);
    return;
  }
  // 前端缓存的「本轮开始前基线 / 流式 DOM」都属于撤回前的内容，必须整份丢掉，
  // 否则切出视图再回来会从 baseHtml 把旧内容渲染回去。
  if (stream) {
    stream.baseHtml = null;
    stream.historyMarkdown = "";
    stream.releaseReply();
  }
  await reloadChatHistoryInPlace();
  refreshSessions();
  if (result && result.verified === false) {
    toast(t("已撤回，但后端校验未通过，请检查历史是否正常（详见 logs/server.log）。"), true);
  } else if (result && result.deleted_all) {
    // 整条线程的 checkpoint 全删了（最早那条用户消息 / v1 导入的薄会话）：
    // 会话历史已经一条不剩，不能再用「删除这条及其之后」的说法。
    toast(t("已撤回：这个会话的历史已全部清空（不可恢复）。"));
  } else if (result && result.cleared_to_empty) {
    // 落空判定生效：后端没有停在边界那份上，而是补了一份空 checkpoint，历史被彻底清空。
    toast(t("已撤回：当前的所有消息已被清空（不会恢复被裁掉的旧对话）。"));
  } else {
    toast(t("已撤回这条消息及其之后的所有消息"));
  }
}

/* 原地重拉主会话历史（不动整页 render()，避免闪屏）：撤回 / 其它破坏性操作后复用。 */
async function reloadChatHistoryInPlace() {
  const historyEl = $("#historyMd");
  if (!historyEl || !S.agentId || !S.threadId) return;
  const base = `/api/agents/${encodeURIComponent(S.agentId)}/threads/${encodeURIComponent(S.threadId)}`;
  try {
    const h = await api(`${base}/history`);
    setHistoryHtml(historyEl, h.markdown);
    injectExportButtons(historyEl);
  } catch (e) {
    historyEl.innerHTML = `<div class="muted">${t("（无历史）")}</div>`;
  }
  // 子会话下拉按最新数据重建（撤回会把这一轮的子 agent checkpoint 一起删掉）。
  const sel = $("#subgraphSel");
  if (sel) {
    sel.value = "";
    while (sel.options.length > 1) sel.remove(1);
    try {
      const subs = await api(`${base}/subgraphs`);
      subs.forEach(s => { const o = document.createElement("option"); o.value = s.node_name; o.textContent = s.node_name; sel.appendChild(o); });
    } catch (e) { /* 无子图 */ }
  }
  // 落点：最后一条用户消息（也就是下一次还能继续撤回的那一条）。
  const blocks = historyEl.querySelectorAll(".user-msg-block");
  if (blocks.length) blocks[blocks.length - 1].scrollIntoView({ block: "start" });
  else {
    const pane = $("#historyPane");
    if (pane) pane.scrollTop = pane.scrollHeight;
  }
}

function unitField(id, val, unit, extraLabel, tip) {
  return `<div class="field"><label>${esc(extraLabel || "")}${tip ? info(tip) : ""}</label>
    <div class="unit-row">
      <input id="${id}" value="${esc(val)}" type="number">
      <select id="${id}_unit"><option value="万" ${unit === "万" ? "selected" : ""}>${t("万")}</option><option value="千" ${unit === "千" ? "selected" : ""}>${t("千")}</option></select>
    </div></div>`;
}

/* ── 总结阈值控件：小绿灯开关 + 关闭时置灰收缩 ─────────────────────────
 * 「关闭」不存布尔字段，而是把阈值规范化成哨兵值（后端逻辑）：
 *   - 自动类（阶段性 / 全量）：关闭 = 10000k = 10,000,000 tokens（任何模型都达不到）；
 *   - 硬上下文：关闭 = null（不做硬上限保护）。
 * 前端不展示这两个哨兵值，只把数值框置灰收缩。开关状态 = 「阈值是否有效」，
 * 与 ID65「显示捷径、不存 per-agent 布尔字段」的取舍一致。 */
const AUTO_SUMMARY_OFF_TOKENS = 10000000;    // 10000k
const SOLID_SUMMARY_DEFAULT_TOKENS = 100000; // 打开硬上限开关时的起始建议值（10万）

function isAutoSummaryOff(tokens) {
  // 缺字段（旧配置 / 空 summary）视为「未关闭」，交给后端默认值兜底。
  if (tokens === null || tokens === undefined || tokens === "") return false;
  const n = Number(tokens);
  return !(n > 0) || n >= AUTO_SUMMARY_OFF_TOKENS;
}

/* 自动类阈值在界面上的显示值：关闭或缺失时回退到推荐默认值。 */
function autoSummaryDisplay(tokens, fallback) {
  if (tokens === null || tokens === undefined || tokens === "") return fallback;
  return isAutoSummaryOff(tokens) ? fallback : Number(tokens);
}

function isSolidSummaryOn(tokens) {
  return tokens !== null && tokens !== undefined && tokens !== "" && Number(tokens) > 0;
}

/* 两个总结值是否等价（null / undefined / "" 都视为「关闭」）。 */
function sameSummaryTokens(a, b) {
  const norm = v => (v === null || v === undefined || v === "" ? null : Number(v));
  return norm(a) === norm(b);
}

/* 一行总结阈值：label 前面一个小绿灯；关闭时数值行置灰收缩。
 * kind 必须在本作用域内唯一（主 agent: gap/flush/solid；子 agent: sub_flush/sub_solid）。 */
function sumThresholdHTML({ kind, mode, label, tip, on, value, unit }) {
  const u = unit || "万";
  return `<div class="field sum-field" data-sum-row="${kind}">
    <label>
      <span class="mini-sw" title="${esc(on ? t("已开启（点击关闭）") : t("已关闭（点击开启）"))}">
        <input type="checkbox" data-sum-sw="${kind}" ${on ? "checked" : ""}>
        <span class="mini-sw-dot"></span>
      </span>
      <span class="sum-label${on ? "" : " is-off"}">${esc(label)}</span>
      ${tip ? info(tip) : ""}
    </label>
    <div class="unit-row${on ? "" : " is-off"}" data-sum-body="${kind}">
      <input data-sum-val="${kind}" value="${esc(value)}" type="number"${on ? "" : " disabled"}>
      <select data-sum-unit="${kind}"${on ? "" : " disabled"}>
        <option value="万" ${u === "万" ? "selected" : ""}>${t("万")}</option>
        <option value="千" ${u === "千" ? "selected" : ""}>${t("千")}</option>
      </select>
    </div>
  </div>`;
}

/* 把小绿灯与数值行绑起来：关闭 → 置灰收缩；打开硬上下文时若为空，补一个建议值。 */
function bindSumThresholds(root) {
  root.querySelectorAll("[data-sum-sw]").forEach(sw => {
    const kind = sw.dataset.sumSw;
    const input = root.querySelector(`[data-sum-val="${kind}"]`);
    const unit = root.querySelector(`[data-sum-unit="${kind}"]`);
    const body = root.querySelector(`[data-sum-body="${kind}"]`);
    const label = sw.closest("label")?.querySelector(".sum-label");
    const apply = () => {
      const on = sw.checked;
      if (body) body.classList.toggle("is-off", !on);
      if (input) input.disabled = !on;
      if (unit) unit.disabled = !on;
      if (label) label.classList.toggle("is-off", !on);
      sw.parentElement.title = on ? t("已开启（点击关闭）") : t("已关闭（点击开启）");
      if (on && kind.endsWith("solid") && !String(input.value || "").trim()) {
        input.value = SOLID_SUMMARY_DEFAULT_TOKENS / 10000;
      }
    };
    sw.addEventListener("change", apply);
    apply();
  });
}

/* 读取一行总结阈值：关闭返回哨兵值（自动 = 10000k，硬上限 = null）。 */
function readSumThreshold(root, kind, mode, autoDefault) {
  const sw = root.querySelector(`[data-sum-sw="${kind}"]`);
  if (sw && !sw.checked) return mode === "solid" ? null : AUTO_SUMMARY_OFF_TOKENS;
  const input = root.querySelector(`[data-sum-val="${kind}"]`);
  const unit = root.querySelector(`[data-sum-unit="${kind}"]`);
  const tok = input ? unitToTok(input.value, unit ? unit.value : "万") : 0;
  if (mode === "solid") {
    if (!(tok > 0)) throw new Error(t("请填写硬上下文总结阈值"));
    return tok;
  }
  return tok > 0 ? tok : autoDefault;
}

/* 展示用：关闭显示「已关闭」，否则「x万 / x千」。 */
function sumTokensText(on, tokens) {
  if (!on) return t("已关闭");
  const x = tokToUnit(tokens);
  return `${x.v}${t(x.u)}`;
}

/* 把若干行总结阈值包成一个视觉分组（减少配置页拥挤感）。 */
function sumGroupHTML(rows, title) {
  return `<div class="field full sum-group">
    <div class="sum-group-head">🔁 ${esc(title || t("自动总结阈值"))}</div>
    <div class="sum-grid">${rows.join("")}</div>
  </div>`;
}

/* 模型配置块：模型供应商 + 模型名称 + API Key 同组；base_url 仅非内置供应商显示。
 * 不再让用户选择「内置 / 第三方」，由供应商名称自动判断。 */
function modelBlockHTML(llmName, mc, apiKey, apiKeyPlaceholderKey) {
  mc = mc || {};
  const parts = modelDisplayParts(llmName, mc);
  const provider = parts.provider;
  const modelName = parts.model;
  const official = isOfficialProvider(provider);
  const shownProvider = official ? provider.toLowerCase() : provider;
  const previewRef = shownProvider && modelName ? `${shownProvider}:${modelName}` : (shownProvider || modelName || "—");
  const v = (x) => esc(x == null ? "" : x);
  const optWarn = (label) => t("请确认你的模型 API 提供商支持 {param} 参数").replace("{param}", label);

  const optChecks = EXTRA_PARAMS.map(p =>
    `<label><input type="checkbox" data-opt="${p.key}" ${mc[p.key] != null ? "checked" : ""}> ${p.key}</label>`).join("");

  const optFields = EXTRA_PARAMS.map(p =>
    `<div class="field opt-field" data-optfield="${p.key}" style="${mc[p.key] != null ? "" : "display:none;"}">
      <label>${p.key} <span class="opt-warn">⚠ ${optWarn(p.key)}</span></label>
      <input data-mf="${p.key}" value="${v(mc[p.key])}" type="number" step="${p.step}" min="${p.min}">
      <span class="hint">${t(p.desc)}</span>
      <span class="hint">${t(p.range)}</span>
    </div>`).join("");

  return `
    <div class="model-block" data-model-block>
      <div class="model-source-card">
        <div class="model-source-title">${t("模型配置")}</div>
        <div class="model-config-grid">
          <div class="field">
            <label>${t("模型供应商")} <i class="info-icon">!<span class="tip">${t("内置支持：openai / anthropic / deepseek / google_genai。填入其他供应商时，程序会自动按 OpenAI 兼容协议接入，并显示 base_url 选项。")}</span></i></label>
            <input data-mf="provider_name" value="${v(provider)}" placeholder="deepseek">
          </div>
          <div class="field">
            <label>${t("模型名称")} <i class="info-icon">!<span class="tip">${t("填写该供应商提供的模型 ID，例如 deepseek-v4-pro、gpt-5、claude-sonnet-4-5。")}</span></i></label>
            <input data-mf="model_name" value="${v(modelName)}" placeholder="deepseek-v4-pro">
            <span class="hint">${t("例如：deepseek-v4-pro")}</span>
          </div>
          <div class="field">
            <label>API Key ${info("该模型供应商的 API 密钥（明文存本地配置）。")}</label>
            <input data-mf="api_key" value="${v(apiKey)}" type="password"${ph(apiKeyPlaceholderKey || "main_api_key")}>
          </div>
        </div>
        <div class="model-ref-preview"><span class="model-ref-label">${t("模型标识")}：</span><code data-model-preview>${v(previewRef)}</code></div>
        <div class="field" data-baseurl-field style="${official ? "display:none;" : ""}">
          <label>base_url <i class="info-icon">!<span class="tip">${t("应指向 /v1 根路径，LangChain 会自动拼接 /chat/completions。不要把 /chat/completions 写进 base_url，否则会 404。")}</span></i></label>
          <div class="baseurl-row">
            <input data-mf="base_url" value="${v(mc.base_url)}" placeholder="https://api.openai.com/v1">
            <label class="baseurl-noproxy"><input type="checkbox" data-mf="base_url_no_proxy" ${mc.base_url_no_proxy ? "checked" : ""}> ${t("base_url 不走全局代理")}</label>
          </div>
          <span class="hint">${t("非内置供应商需要填写；内置供应商会自动使用官方端点。")}</span>
          <span class="hint baseurl-noproxy-hint">${t("本地部署的模型（如 http://127.0.0.1:8000/v1）请勾选「base_url 不走全局代理」，否则请求会走全局代理，连不上本地 server。")}</span>
          <label class="baseurl-noproxy reasoning-replay"><input type="checkbox" data-mf="preserve_reasoning_content" ${mc.preserve_reasoning_content ? "checked" : ""}> ${t("回传思考内容（reasoning_content）")}</label>
          <span class="hint">${t("需要每轮收到历史思考内容的端点（如阿里云百炼 Qwen3.8 Thinking + 工具调用）请勾选。思考内容会原样放在 assistant 的 reasoning_content 字段回传，不拼进 content。")}</span>
        </div>
        <div class="field full">
          <details class="db-help">
            <summary>${t("额外选项")}</summary>
            <div class="opt-checks">${optChecks}</div>
            ${optFields}
          </details>
        </div>
      </div>
    </div>`;
}

function bindModelBlock(root) {
  const block = root.querySelector("[data-model-block]");
  if (!block) return;
  const providerInput = block.querySelector('[data-mf="provider_name"]');
  const modelInput = block.querySelector('[data-mf="model_name"]');
  const baseUrlField = block.querySelector("[data-baseurl-field]");
  const preview = block.querySelector("[data-model-preview]");

  // 供应商名称决定是否显示 base_url，并实时刷新灰字拼接结果。
  // 必须在 bind 末尾主动跑一次：事件回调只覆盖「之后的变化」，不覆盖初始状态。
  const updateModelBlock = () => {
    const provider = (providerInput.value || "").trim();
    const modelName = (modelInput.value || "").trim();
    const official = isOfficialProvider(provider);
    const shownProvider = official ? provider.toLowerCase() : provider;
    if (baseUrlField) baseUrlField.style.display = official ? "none" : "";
    if (preview) preview.textContent = shownProvider && modelName ? `${shownProvider}:${modelName}` : (shownProvider || modelName || "—");
  };

  providerInput.addEventListener("input", updateModelBlock);
  modelInput.addEventListener("input", updateModelBlock);
  block.querySelectorAll("[data-opt]").forEach(cb => cb.addEventListener("change", () => {
    const f = block.querySelector(`[data-optfield="${cb.dataset.opt}"]`);
    if (f) f.style.display = cb.checked ? "" : "none";
  }));

  updateModelBlock();
}

function collectModelBlock(root) {
  const block = root.querySelector("[data-model-block]");
  if (!block) {
    return {
      llm_provider_name: "",
      api_key: "",
      model: { provider_mode: "official", provider_name: "", base_url: "", base_url_no_proxy: false, preserve_reasoning_content: false },
    };
  }
  const provider = (block.querySelector('[data-mf="provider_name"]').value || "").trim();
  const modelName = (block.querySelector('[data-mf="model_name"]').value || "").trim();
  if (!provider) throw new Error(t("请填写模型供应商"));
  if (!modelName) throw new Error(t("请填写模型名称"));
  const official = isOfficialProvider(provider);
  const baseUrl = official ? "" : (block.querySelector('[data-mf="base_url"]').value || "").trim();
  if (!official && !baseUrl) throw new Error(t("非内置供应商需要填写 base_url。"));
  const noProxyEl = block.querySelector('[data-mf="base_url_no_proxy"]');
  const replayEl = block.querySelector('[data-mf="preserve_reasoning_content"]');

  const out = {
    provider_mode: official ? "official" : "openai_compatible",
    provider_name: official ? "" : provider,
    base_url: baseUrl,
    // 内置供应商没有 base_url，此开关也随 base_url 字段一起隐藏，统一存 false。
    base_url_no_proxy: official ? false : !!(noProxyEl && noProxyEl.checked),
    // 「回传思考内容」只对 openai_compatible 有意义；内置供应商（deepseek 除外）自动置 false，
    // 避免把 reasoning_content 发给官方 openai / anthropic 等严格端点。
    preserve_reasoning_content: official ? false : !!(replayEl && replayEl.checked),
  };
  for (const p of EXTRA_PARAMS) {
    const cb = block.querySelector(`[data-opt="${p.key}"]`);
    if (cb && cb.checked) {
      const raw = (block.querySelector(`[data-mf="${p.key}"]`).value || "").trim();
      const num = parseFloat(raw);
      if (raw !== "" && !Number.isNaN(num)) out[p.key] = p.int ? Math.round(num) : num;
    }
  }
  return {
    llm_provider_name: official ? `${provider.toLowerCase()}:${modelName}` : modelName,
    api_key: block.querySelector('[data-mf="api_key"]').value || "",
    model: out,
  };
}

/* ── 文件读写功能：主 / 子 agent 各自可开关，工作目录也可以各不相同 ───────────
 * 「简化 文件读写功能 配置选项」（进阶设置里的全局设置）开启后回到老版本方式：
 * 主 agent 恒开启文件读写工具、子 agent 恒关闭，配置页也不再显示这些开关。 */
const FILE_TOOLS_SWITCH_TIP = "开启后，会向该 agent 注入文件读写工具（read_file / write_file / edit_file / list_directory / file_search 等）。关闭后该 agent 不再拥有任何本地文件读写能力，下方的工作目录相关内容也会一起隐藏。此设置影响图编译。";

function simplifiedFileTools() {
  return !!(settingsCache && settingsCache.simplified_file_tools);
}

/* 主 agent 当前的文件读写状态（实时读主表单 DOM）。
 * 子 agent 的「使用主agent工作目录」只在「主 agent 已开启且已填目录」且「该子 agent
 * 自己也开启了文件读写」时才显示并生效。 */
function mainFileToolsState() {
  if (simplifiedFileTools()) return { enabled: true, ready: true };
  const chk = $("#f_file_tools");
  const dir = $("#f_rootdir");
  const enabled = chk ? !!chk.checked : true;
  return { enabled, ready: enabled && !!(dir && String(dir.value || "").trim()) };
}

function buildForm(cfg, canEditSubs) {
  const form = $("#editorForm");
  const pg = cfg.postgres || {};
  const main = cfg.main_agent || {};
  const emb = main.embedding || {};
  const sum = main.summary || {};
  const ft = main.file_tools || {};
  const isLocal = isLocalPrefix(pg.prefix);
  // 三个自动总结阈值：开关状态由「阈值是否有效」推导，不额外存布尔字段。
  // 关闭时输入框显示各自的推荐默认值（便于用户重新打开），真正的哨兵值只在保存时写入。
  const gapOn = !isAutoSummaryOff(sum.summarize_gap_tokenwise);
  const gap = tokToUnit(autoSummaryDisplay(sum.summarize_gap_tokenwise, 80000));
  const flushOn = !isAutoSummaryOff(sum.flush_history_tokenwise);
  const flush = tokToUnit(autoSummaryDisplay(sum.flush_history_tokenwise, 600000));
  const solidOn = isSolidSummaryOn(sum.solid_summarize_tokenwise);
  const solid = solidOn ? tokToUnit(sum.solid_summarize_tokenwise) : { v: "", u: "万" };

  const suffixCtrl = pgSuffixCtrlHTML(isLocal, pg.suffix);

  // 全局连接设置（只存前缀+后缀）：全局非空时，把「连接前缀/后缀」折叠成
  // 一个「使用全局设置」开关；是否默认勾选 = 本 agent 的连接是否与全局一致。
  const gpPrefix = (settingsCache && settingsCache.global_postgres_prefix) || "";
  const gpSuffix = (settingsCache && settingsCache.global_postgres_suffix) || "";
  const globalSet = !!String(gpPrefix).trim();
  const ns = (pg.store_namespace || []).join(",");
  const isNewCfg = !cfg.agent_id;
  // 只有「编辑已有 agent」才可能出现身份未统一（迁移失败）；新建 / 默认模板不算。
  const identityMismatch = !canEditSubs && (
    String(cfg.agent_id || "") !== String(cfg.name || "") ||
    String(pg.checkpoint_database || "") !== String(cfg.name || "")
  );
  const useGlobalInit = globalSet && (
    isNewCfg || (String(pg.prefix || "") === gpPrefix && String(pg.suffix || "") === gpSuffix)
  );

  // 全局 embedding 设置（与 postgres 同构：显示捷径；与全局一致则默认勾选）。
  const gEmb = (settingsCache && settingsCache.global_embedding) || {};
  const globalEmbSet = !!(settingsCache && settingsCache.global_embedding_configured) && Object.keys(gEmb).length > 0;
  const embEqual = globalEmbSet && (
    String(emb.model_name || "") === String(gEmb.model_name || "") &&
    String(emb.cache_folder || "") === String(gEmb.cache_folder || "") &&
    String(emb.hf_endpoint || "") === String(gEmb.hf_endpoint || "") &&
    (!!emb.local_files_only) === (!!gEmb.local_files_only) &&
    Number(emb.dims || 0) === Number(gEmb.dims || 0)
  );
  const useGlobalEmbInit = globalEmbSet && (isNewCfg || embEqual);

  // 全局自动（及主动）总结设置（与 postgres / embedding 同构：显示捷径；与全局一致则默认勾选）。
  const gSum = (settingsCache && settingsCache.global_summary) || {};
  const globalSumSet = !!(settingsCache && settingsCache.global_summary_configured) && Object.keys(gSum).length > 0;
  const sumEqual = globalSumSet && (
    Number(sum.summarize_gap_tokenwise || 0) === Number(gSum.summarize_gap_tokenwise || 0) &&
    Number(sum.flush_history_tokenwise || 0) === Number(gSum.flush_history_tokenwise || 0) &&
    sameSummaryTokens(sum.solid_summarize_tokenwise, gSum.solid_summarize_tokenwise) &&
    Number(sum.reserve_message_round || 0) === Number(gSum.reserve_message_round || 0)
  );
  const useGlobalSumInit = globalSumSet && (isNewCfg || sumEqual);
  const gGapOn = !isAutoSummaryOff(gSum.summarize_gap_tokenwise);
  const gFlushOn = !isAutoSummaryOff(gSum.flush_history_tokenwise);
  const gSolidOn = isSolidSummaryOn(gSum.solid_summarize_tokenwise);

  const pgMode = pgConnMode === "full" ? "full" : "split";
  // 数据库名不再手填：完整连接串里只借用「前缀 / 后缀」，库名由名称自动生成。
  const fullConnInit = (pg.prefix || "").trim()
    ? composeConnString(pg.prefix, "mydb", pg.suffix)
    : "";

  const embInOptions = EMB_OPTIONS.includes(emb.model_name);
  const embSelect = `
    <select id="f_emb_model_sel" style="width:100%;">
      ${EMB_OPTIONS.map(m => `<option value="${esc(m)}" ${m === emb.model_name ? "selected" : ""}>${esc(m)}</option>`).join("")}
      <option value="__custom__" ${!embInOptions ? "selected" : ""}>${t("自定义…")}</option>
    </select>
    <input id="f_emb_model_custom" placeholder="${t("自定义模型名")}" value="${embInOptions ? "" : esc(emb.model_name)}" style="${embInOptions ? "display:none;" : ""} margin-top:6px;">`;

  const hfEndpoint = emb.hf_endpoint || "";
  const hfInOptions = HF_OPTIONS.some(o => o.v === hfEndpoint);
  const hfSelect = `
    <select id="f_hf_endpoint_sel" style="width:100%;">
      ${HF_OPTIONS.map(o => `<option value="${esc(o.v)}" ${hfEndpoint === o.v ? "selected" : ""}>${esc(t(o.label))}</option>`).join("")}
      <option value="__custom__" ${!hfInOptions ? "selected" : ""}>${t("自定义…")}</option>
    </select>
    <input id="f_hf_endpoint_custom" placeholder="${t("自定义镜像地址")}" value="${hfInOptions ? "" : esc(hfEndpoint)}" style="${hfInOptions ? "display:none;" : ""} margin-top:6px;">`;

  const htmlReport = main.html_report;
  const htmlPrompt = main.html_report_prompt || DEFAULT_HTML_PROMPT;
  const reactPrompt = main.react_prompt !== false;
  const browserTakeover = !!main.browser_takeover;
  const browserTabMax = Math.min(50, Math.max(3, parseInt(main.browser_tab_max_number, 10) || 4));
  const memoryTools = main.memory_tools_enabled !== false;
  // 「简化 文件读写功能 配置选项」（进阶设置里的全局设置）为真时：不显示文件读写开关，
  // 主 agent 恒开启（老版本行为），工作目录始终可编辑。
  const fileToolsSimple = simplifiedFileTools();
  const fileToolsOn = ft.enabled !== false;
  const fileToolsEditable = fileToolsSimple || fileToolsOn;

  form.innerHTML = `
    <div class="form-card"><h4>${t("基本信息")}</h4><div class="form-grid">
      <div class="basic-grid">
      <div class="field"><label>${t("名称")} name ${info("唯一标识：同时用作 agent_id（配置文件名 configs/&lt;名称&gt;.json）与 checkpoint 数据库名。创建后不可更改；不能与其他 multi-agent 重名。")}</label><input id="f_name" value="${esc(cfg.name)}" ${canEditSubs ? "" : "readonly"}${ph("name")}><span class="lock-hint">${canEditSubs ? "&nbsp;" : t("创建后不可更改")}</span></div>
      <div class="field"><label>${t("长期记忆分组")} ${info("长期记忆（agent 用 write_memory 存下的知识、偏好、结论等）都放在同一个全局记忆库里，靠「分组」区分归属。<br/><br/>① 分组相同：这些 multi-agent 共用同一份长期记忆，能读到彼此写下的内容；<br/>② 分组不同：彼此完全隔离，互相检索不到对方的记忆；<br/>③ 写一层即可（例如 default）；需要更细的划分时，可写多层并用逗号分隔（例如 teamA,projectX）；<br/>④ 不能为空。修改本项后，本 multi-agent 会改用新分组读写记忆：旧分组里的记忆不会被删除，但本 multi-agent 不再读取它。<br/><br/>分组按字符串完全匹配：大小写不同、多一个空格都会被当作不同分组。想让几个 multi-agent 共享经验，就把这里写成完全相同的一串。")}</label><input id="f_ns" value="${esc(ns)}"><span class="lock-hint">${t("相同分组共用长期记忆，不同分组互相隔离")}</span></div>
      </div>
      ${identityMismatch ? `<div class="field full"><div class="err-hint">⚠ ${t("该 multi-agent 的内部标识（agent_id / checkpoint 数据库）仍与名称不一致：程序下次启动会自动改名；如果一直不变，请查看 logs/server.log 或 configs/identity_migration.json。")}</div></div>` : ""}
      ${globalSet ? `
      <div class="field full">
        <div class="global-toggle-row">
          <label style="display:flex;flex-direction:row;align-items:center;gap:8px;margin:0;"><input type="checkbox" id="f_pg_use_global" ${useGlobalInit ? "checked" : ""}> ${t("使用全局 postgres 连接设置")}</label>
          ${info("勾选后，本 multi-agent 直接使用主界面「系统设置 → 全局postgres连接设置」里的连接前缀与连接后缀（主机 / 账号 / 密码 / SSL）；checkpoint 数据库名仍由名称自动生成。取消勾选可为本 multi-agent 单独设置连接。")}
          <span class="exp-tri" id="pgExpTri" title="${t("展开 / 收起说明")}"></span>
        </div>
      </div>
      <div class="field full" id="pgGlobalBlock" style="display:none;">
        <div class="conn-example">
          <div>${t("当前使用的全局连接（密码已脱敏）：")}</div>
          <div style="margin-top:4px;"><code>${esc(maskedPrefix(gpPrefix))}${esc(gpPrefix.endsWith("/") ? "" : "/")}<span class="muted">${t("<数据库名>")}</span>${esc(gpSuffix || "")}</code></div>
          <div class="muted" style="margin-top:6px;font-size:11px;">${t("如需修改全局连接，请到主界面齿轮设置 →「全局postgres连接设置」。")}</div>
        </div>
      </div>` : ""}
      <div id="pgManualBlock" style="${globalSet && useGlobalInit ? "display:none;" : "display:contents;"}">
      <div class="field full">
        <label>${t("数据库连接填写方式")} ${info("两种方式二选一：不熟悉「连接前缀/连接后缀」时，可直接粘贴一条完整的连接串，程序会自动拆分。")}</label>
        <div class="radio-list" style="flex-direction:row;gap:22px;flex-wrap:wrap;">
          <label class="radio-item"><input type="radio" name="pg_conn_mode" value="split" ${pgMode === "split" ? "checked" : ""}> ${t("分步填写（连接前缀 / 连接后缀）")}</label>
          <label class="radio-item"><input type="radio" name="pg_conn_mode" value="full" ${pgMode === "full" ? "checked" : ""}> ${t("直接填写完整连接串")}</label>
        </div>
      </div>
      <div id="pgSplitBlock" style="${pgMode === "split" ? "display:contents;" : "display:none;"}">
        <div class="field full"><label>${t("连接前缀")} prefix <i class="info-icon">!<span class="tip">${t("连接前缀 = 连接串里「数据库名」前面的全部内容：协议://用户名:密码@主机:端口/。<br/><br/>例如 postgresql://user:passwd@localhost:5432/<br/><br/>它回答「连到哪台数据库服务器、用哪个账号」。注意结尾的斜杠 / 不能少；数据库名由名称自动生成，不需要在这里填。")}</span></i></label><input id="f_prefix" value="${esc(pg.prefix)}"${ph("prefix")}><span class="hint">${t("格式：postgresql://用户名:密码@主机:端口/（以斜杠 / 结尾）")}</span></div>
        <div class="field"><label>${t("连接后缀")} suffix <i class="info-icon">!<span class="tip">${t("连接后缀 = 连接串里「数据库名」后面的部分，通常是 ? 开头的参数，最主要的是 SSL 模式。<br/><br/>例如 ?sslmode=disable、?sslmode=require。<br/><br/>本地数据库用 sslmode=disable 即可；云端/企业数据库按服务商要求选择。")}</span></i></label><div id="suffixCtrlWrap" style="display:flex;flex-direction:column;gap:5px;">${suffixCtrl}</div></div>
      </div>
      <div class="field full" id="pgFullBlock" style="${pgMode === "full" ? "" : "display:none;"}">
        <label>${t("完整连接串")} <i class="info-icon">!<span class="tip">${t("直接粘贴数据库服务商提供的整条连接串（PostgreSQL 官方 URI 格式）。<br/><br/>例如 postgresql://user:passwd@localhost:5432/mydb?sslmode=disable<br/><br/>程序只从中拆出连接前缀、连接后缀；其中的数据库名会被忽略，实际库名由名称自动生成。")}</span></i></label>
        <textarea id="f_conn_full" rows="3" placeholder="postgresql://user:passwd@localhost:5432/mydb?sslmode=disable">${esc(fullConnInit)}</textarea>
        <span class="hint" id="connFullHint"></span>
      </div>
      <div class="field full"><label>${t("完整连接串示例")} ${info("按当前填写内容实时拼出的完整连接串（密码已脱敏）。数据库名一栏只是示例，实际由名称自动生成。")}</label><div class="conn-example" id="connExample"></div></div>
      </div>
    </div></div>

    <div class="form-card"><h4>${t("主 agent")}</h4><div class="form-grid">
      <div class="field full takeover-switch-field" id="mainBrowserTakeoverField">
        <label style="flex-direction:row;align-items:center;gap:8px;"><input type="checkbox" id="f_browser_takeover" ${browserTakeover ? "checked" : ""}> 🌐 ${t("开启浏览器接管功能")} ${info("开启后，会向主 agent 注入一组浏览器接管工具（占用上下文）。只有需要让 agent 操作浏览器时才开启。<br/><br/>⚠ 主 agent 与所有子 agent 中只能有一个开启浏览器接管（同一个会话里主 / 子 agent 共用同一个浏览器实例）：勾选这里之后，所有子 agent 的「开启浏览器接管功能」开关都会隐藏；想换成某个子 agent，先取消这里的勾选。<br/><br/>由主 agent 开启时，会话页有「打开浏览器」「提示Agent开始接管浏览器」「隐私遮蔽模式」「注入 敏感信息替换列表」四个常驻按钮；此外，当前会话有归属的存活浏览器时会在「注入 敏感信息替换列表」上方显示「放弃浏览器接管权」，没有归属浏览器但存在被放弃接管权的浏览器时显示「接管已有浏览器」。")}</label>
      </div>
      <div class="field full" id="browserTabMaxField" style="${browserTakeover ? "" : "display:none;"}">
        <label>${t("允许 Agent保留的最大标签页数")} ${info("Agent 主动关闭标签页要花掉上下文，实际上很少这么做；于是「目前打开的标签页有哪些」会越列越长、白烧 token。这里设一个上限，超出的标签页按 LRU（最久未使用的先关）自动关闭，并在返回给模型的内容里注明关了哪些。<br/><br/>计数按浏览器进程算：同一个浏览器里的所有标签页都算在内（包括你自己手动打开的），当前聚焦的标签页永不关闭。两个 multi-agent 共用同一个浏览器时，按最近一次配置的 multi-agent 的值为准。<br/><br/>默认 4，最小 3（聚焦页不能关，1~2 会逼出「新页和聚焦页只能留一个」的死结），最大 50。<br/><br/>这一项属于浏览器本身（本 multi-agent 共用一份值）：主 agent 或子 agent 谁开启「开启浏览器接管功能」，它就显示在谁的开关下面。")}</label>
        <input id="f_browser_tab_max" type="number" min="3" max="50" step="1" value="${esc(String(browserTabMax))}">
      </div>
      <div class="field full">
        <label style="flex-direction:row;align-items:center;gap:8px;"><input type="checkbox" id="f_memory_tools" ${memoryTools ? "checked" : ""}> 🧠 ${t("开启记忆读取/写入功能")} ${info("开启后，会向主 agent 注入记忆读写工具（write_memory / read_memory），让 agent 能长期存取与检索信息；关闭后主 agent 不再拥有记忆读写工具。此设置影响图编译；「记忆吸附」是另一项功能，不受本开关影响。")}</label>
      </div>
      ${modelBlockHTML(main.llm_provider_name, main.model, main.api_key, "main_api_key")}
      ${fileToolsSimple ? "" : `
      <div class="field full" id="f_file_tools_field">
        <label style="flex-direction:row;align-items:center;gap:8px;"><input type="checkbox" id="f_file_tools" ${fileToolsOn ? "checked" : ""}> 📁 ${t("开启文件读写功能")} ${info(FILE_TOOLS_SWITCH_TIP)}</label>
      </div>`}
      <div class="field full" id="mainRootDirField" style="${fileToolsEditable ? "" : "display:none;"}">
        <label>${t("主Agent工作目录")} ${info("主Agent读写本地文件的根目录；仅在「开启文件读写功能」打开时生效。")}</label>
        <input id="f_rootdir" value="${esc(ft.root_dir)}"${ph("root_dir")}>
      </div>
      ${globalEmbSet ? `
      <div class="field full">
        <div class="global-toggle-row">
          <label style="display:flex;flex-direction:row;align-items:center;gap:8px;margin:0;"><input type="checkbox" id="f_emb_use_global" ${useGlobalEmbInit ? "checked" : ""}> ${t("使用全局 embedding 模型设置")}</label>
          ${info("勾选后，本 multi-agent 直接使用主界面「系统设置 → 全局embedding模型设置」里的 embedding 模型、维度、镜像、缓存目录与离线模式；取消勾选可为本 multi-agent 单独设置。")}
          <span class="exp-tri" id="embExpTri" title="${t("展开 / 收起说明")}"></span>
        </div>
      </div>
      <div class="field full" id="embGlobalBlock" style="display:none;">
        <div class="conn-example">
          <div>${t("当前使用的全局 embedding 配置：")}</div>
          <div style="margin-top:4px;"><code>${esc(gEmb.model_name || "")}</code> · ${t("embedding 维度")} <code>${esc(String(gEmb.dims || ""))}</code> · ${t("embedding 镜像")} <code>${esc(gEmb.hf_endpoint || t("官方 huggingface.co"))}</code> · ${t("Embedding 模型离线模式")} <code>${gEmb.local_files_only ? t("是") : t("否")}</code></div>
          <div class="muted" style="margin-top:6px;font-size:11px;">${t("如需修改，请到主界面齿轮设置 →「全局embedding模型设置」。")}</div>
        </div>
      </div>` : ""}
      <div id="embManualBlock" style="${globalEmbSet && useGlobalEmbInit ? "display:none;" : "display:contents;"}">
      <div class="field"><label>${t("embedding 模型")} <i class="info-icon">!<span class="tip">${t("无需提前下载，首次配置会自动下载（需连接 Hugging Face Hub，国内网络可能连不上）。若已离线缓存过，可在下方缓存目录直接使用。")}</span></i></label>${embSelect}</div>
      <div class="field"><label>${t("embedding 缓存目录")} ${info("本地模型缓存路径，留空用 Hugging Face 默认缓存。")}</label><input id="f_emb_cache" value="${esc(emb.cache_folder)}"${ph("emb_cache")}></div>
      <div class="field"><label>${t("embedding 维度")} ${info("向量维度；bge-m3 为 1024，换模型需对应调整。")}</label><input id="f_emb_dims" value="${esc(emb.dims)}" type="number"></div>
      <div class="field"><label>${t("embedding 镜像")} ${info("下载 embedding 模型时使用的 HuggingFace 镜像源；国内推荐 hf-mirror。")}</label>${hfSelect}</div>
      <div class="field full">
        <label style="flex-direction:row;align-items:center;gap:8px;"><input type="checkbox" id="f_emb_offline" ${emb.local_files_only ? "checked" : ""}> ${t("Embedding 模型离线模式")} ${info("离线模式 = 只从本地缓存加载 embedding 模型、不联网校验。没有缓存时请勿开启（会报错）；已有缓存时建议开启，跳过每次联网校验。")}</label>
        <span class="hint">${t("没有缓存时请勿开启；已有缓存时建议开启，跳过每次联网校验。")}</span>
      </div>
      </div>
      ${globalSumSet ? `
      <div class="field full">
        <div class="global-toggle-row">
          <label style="display:flex;flex-direction:row;align-items:center;gap:8px;margin:0;"><input type="checkbox" id="f_sum_use_global" ${useGlobalSumInit ? "checked" : ""}> ${t("使用全局自动（及主动）总结设置")}</label>
          ${info("勾选后，本 multi-agent 直接使用主界面「系统设置 → 全局自动（及主动）总结设置」里的自动阶段性总结阈值、自动全量总结阈值与保留轮数；取消勾选可为本 multi-agent 单独设置。")}
          <span class="exp-tri" id="sumExpTri" title="${t("展开 / 收起说明")}"></span>
        </div>
      </div>
      <div class="field full" id="sumGlobalBlock" style="display:none;">
        <div class="conn-example">
          <div>${t("当前使用的全局总结配置：")}</div>
          <div style="margin-top:4px;">${t("自动阶段性总结阈值")} <code>${esc(sumTokensText(gGapOn, autoSummaryDisplay(gSum.summarize_gap_tokenwise, 80000)))}</code> · ${t("硬上下文总结")} <code>${esc(sumTokensText(gSolidOn, gSum.solid_summarize_tokenwise))}</code> · ${t("自动全量总结阈值")} <code>${esc(sumTokensText(gFlushOn, autoSummaryDisplay(gSum.flush_history_tokenwise, 600000)))}</code> · ${t("自动以及主动全量总结后，需要保留的会话轮数")} <code>${esc(String(gSum.reserve_message_round != null ? gSum.reserve_message_round : 0))}</code></div>
          <div class="muted" style="margin-top:6px;font-size:11px;">${t("如需修改，请到主界面齿轮设置 →「全局自动（及主动）总结设置」。")}</div>
        </div>
      </div>` : ""}
      <div id="sumManualBlock" style="${globalSumSet && useGlobalSumInit ? "display:none;" : "display:contents;"}">
      ${sumGroupHTML([
        sumThresholdHTML({ kind: "gap", mode: "auto", label: t("自动阶段性总结阈值"), tip: "累计 token 达到该值时触发一次阶段性总结。关闭本开关后不再自动触发。", on: gapOn, value: gap.v, unit: gap.u }),
        sumThresholdHTML({ kind: "solid", mode: "solid", label: t("硬上下文总结"), tip: "仅建议在本地部署等「明确知道模型上下文硬上限」的场景下开启。建议填「硬上下文上限 − 5k~10k tokens」（给输出留余量）。开启后，每次要向模型发起下一次请求之前，程序都会用上一轮实测的上下文 token 数做校验：一旦达到该值，就先做一次被动全量总结再继续任务。设置得当可基本保证绝不超出硬上限，防止 OOM。关闭则不做这项保护。", on: solidOn, value: solid.v, unit: solid.u }),
        sumThresholdHTML({ kind: "flush", mode: "auto", label: t("自动全量总结阈值"), tip: "累计 token 达到该值时清空历史（只保留最近几轮）。关闭本开关后不再自动触发。", on: flushOn, value: flush.v, unit: flush.u }),
      ])}
      <div class="field"><label>${t("自动以及主动全量总结后，需要保留的会话轮数")} ${info("清空历史时保留最近几轮对话。")}</label><input id="f_sum_reserve" value="${esc(sum.reserve_message_round)}" type="number"></div>
      </div>
      <div class="field full"><label>System Prompt ${info("主 agent 的系统提示词，定义其角色与行为。")}</label><textarea id="f_prompt" rows="8"${ph("main_system_prompt")}>${esc(main.system_prompt)}</textarea></div>
      <div class="field full">
        <label style="flex-direction:row;align-items:center;gap:8px;"><input type="checkbox" id="f_react_prompt" ${reactPrompt ? "checked" : ""}> ${t("开启 ReAct Prompt")} ${info("用于长程多工具调用的严肃任务处理场景；日常聊天可关闭以节省 token 并加快响应。")}</label>
      </div>
      <div class="field full" style="border-top:1px solid var(--border);padding-top:14px;">
        <label style="flex-direction:row;align-items:center;gap:8px;"><input type="checkbox" id="f_html_report" ${htmlReport ? "checked" : ""}> ${t("启用 HTML 报告")} ${info("主 agent 输出完后，询问是否将结果生成 HTML 报告。")}</label>
      </div>
      <div class="field full" id="htmlPromptField" style="${htmlReport ? "" : "display:none;"}"><label>${t("HTML 报告生成 prompt")} ${info("确认生成后注入给主 agent 的提示词（可恢复默认）。")} <button class="btn small" id="resetHtmlBtn" type="button">${t("恢复默认")}</button></label><textarea id="f_html_prompt" rows="3">${esc(htmlPrompt)}</textarea></div>
    </div></div>

    <div class="form-card"><h4>${t("子 agent")}（${canEditSubs ? t("可增删") : t("创建后不可增删改名")}）</h4>
      <div id="subs"></div>
      ${canEditSubs ? `<button class="btn small" id="addSubBtn" type="button">+ ${t("添加子 agent")}</button>` : ""}
    </div>`;

  // ── 数据库连接：分步填写 ⇄ 完整连接串 ──────────────────────
  const splitBlock = $("#pgSplitBlock");
  const fullBlock = $("#pgFullBlock");
  const fullInput = $("#f_conn_full");
  const fullHint = $("#connFullHint");
  const suffixWrap = $("#suffixCtrlWrap");
  const prefixInput = $("#f_prefix");
  const nameInput = $("#f_name");

  const bindSuffixEvents = () => {
    const el = $("#f_suffix");
    if (el) el.addEventListener("input", refreshExample);
  };
  const setSuffixValue = (value) => {
    const el = $("#f_suffix");
    if (!el) return;
    if (el.tagName === "SELECT") {
      if (!Array.from(el.options).some(o => o.value === value)) {
        const opt = document.createElement("option");
        opt.value = value;
        opt.textContent = value || t("（无）");
        el.appendChild(opt);
      }
      el.value = value;
    } else {
      el.value = value;
    }
  };

  const currentDbName = () => ((nameInput ? nameInput.value : "") || "").trim();

  const refreshExample = () => {
    let prefix, suffix;
    if (currentPgMode() === "full") {
      const parsed = parseConnString(fullInput.value);
      prefix = parsed.ok ? parsed.prefix : "";
      suffix = parsed.ok ? parsed.suffix : "";
    } else {
      prefix = prefixInput.value;
      const s = $("#f_suffix");
      suffix = s ? s.value || "" : "";
    }
    const db = currentDbName();
    const server = connServerLabel(prefix);
    $("#connExample").innerHTML =
      esc(maskedPrefix(prefix) + (db || t("<数据库名>")) + (suffix || "")) +
      `<div class="muted" style="margin-top:6px;font-size:11px;">🖥 ${t("服务器：")}<code>${esc(server || t("（未填写）"))}</code> · ${t("数据库：")}<code>${esc(db || t("（填写名称后自动生成）"))}</code></div>` +
      `<div class="muted" style="margin-top:4px;font-size:11px;">${t("服务器只由连接前缀里的 host:port 决定；同一 host:port 才是同一台 PostgreSQL。pgAdmin 里的「服务器」名字只是连接配置的显示名，不改变数据位置。")}</div>`;
  };

  const updateFullHint = () => {
    if (!fullHint) return;
    const parsed = parseConnString(fullInput.value);
    if (parsed.empty) { fullHint.innerHTML = ""; return; }
    if (!parsed.ok) { fullHint.innerHTML = `<span class="err-hint">⚠ ${esc(parsed.error)}</span>`; return; }
    let suffix = parsed.suffix;
    if (!suffix && isLocalPrefix(parsed.prefix)) suffix = "?sslmode=disable";
    fullHint.innerHTML = `<span class="ok-hint">✓ ${t("已识别")}</span> ` +
      `${t("连接前缀")} <code>${esc(maskedPrefix(parsed.prefix))}</code> · ` +
      `${t("连接后缀")} <code>${esc(suffix || t("（无）"))}</code>` +
      `<div class="muted" style="margin-top:4px;">${t("连接串里的数据库名")}<code>${esc(parsed.database)}</code>${t("会被忽略：实际库名由名称自动生成。")}</div>`;
  };

  const setPgMode = (mode) => {
    pgConnMode = mode === "full" ? "full" : "split";
    splitBlock.style.display = pgConnMode === "split" ? "contents" : "none";
    fullBlock.style.display = pgConnMode === "full" ? "" : "none";
    if (pgConnMode === "full") {
      if ((prefixInput.value || "").trim()) {
        const s = $("#f_suffix");
        fullInput.value = composeConnString(prefixInput.value, currentDbName() || "mydb", s ? s.value : "");
      }
      updateFullHint();
    } else {
      const parsed = parseConnString(fullInput.value);
      if (parsed.ok) {
        prefixInput.value = parsed.prefix;
        let suffix = parsed.suffix;
        if (!suffix && isLocalPrefix(parsed.prefix)) suffix = "?sslmode=disable";
        if (isLocalPrefix(parsed.prefix) !== isLocal) {
          suffixWrap.innerHTML = pgSuffixCtrlHTML(isLocalPrefix(parsed.prefix), suffix);
          bindSuffixEvents();
        } else {
          setSuffixValue(suffix);
        }
      }
    }
    refreshExample();
  };

  document.querySelectorAll('input[name="pg_conn_mode"]').forEach(r =>
    r.addEventListener("change", () => setPgMode(r.value)));
  ["f_prefix", "f_suffix"].forEach(id => { const el = $("#" + id); if (el) el.addEventListener("input", refreshExample); });
  if (nameInput) nameInput.addEventListener("input", refreshExample);
  fullInput.addEventListener("input", () => { updateFullHint(); refreshExample(); });
  updateFullHint();
  refreshExample();

  // 全局连接开关：勾选时隐藏手动填写区；全局摘要默认折叠，点小三角才展开。
  const pgUseGlobal = $("#f_pg_use_global");
  const pgManualBlock = $("#pgManualBlock");
  const pgGlobalBlock = $("#pgGlobalBlock");
  const pgExpTri = $("#pgExpTri");
  let pgExpanded = false;
  const applyPgUseGlobal = () => {
    if (!pgUseGlobal) return;
    const on = pgUseGlobal.checked;
    if (!on) pgExpanded = false;
    if (pgManualBlock) pgManualBlock.style.display = on ? "none" : "contents";
    if (pgGlobalBlock) pgGlobalBlock.style.display = (on && pgExpanded) ? "" : "none";
    if (pgExpTri) pgExpTri.classList.toggle("open", !!pgExpanded);
  };
  if (pgExpTri) pgExpTri.onclick = () => { pgExpanded = !pgExpanded; applyPgUseGlobal(); };
  if (pgUseGlobal) {
    pgUseGlobal.addEventListener("change", applyPgUseGlobal);
    applyPgUseGlobal();
  }

  // embedding 下拉 ↔ 自定义
  const embSel = $("#f_emb_model_sel"), embCustom = $("#f_emb_model_custom");
  embSel.onchange = () => { embCustom.style.display = embSel.value === "__custom__" ? "" : "none"; };

  // 镜像下拉 ↔ 自定义
  const hfSel = $("#f_hf_endpoint_sel"), hfCustom = $("#f_hf_endpoint_custom");
  hfSel.onchange = () => { hfCustom.style.display = hfSel.value === "__custom__" ? "" : "none"; };

  // 离线模式开关：关闭时提醒
  const embOffline = $("#f_emb_offline");
  embOffline.onchange = (e) => {
    if (!e.target.checked) {
      toast(t("已关闭 Embedding 模型离线模式：每次打开会联网校验。若已获取模型缓存，建议重新开启以跳过校验。"), true);
    }
  };

  // 全局 embedding 开关：勾选时隐藏手动填写区；全局摘要默认折叠，点小三角才展开。
  const embUseGlobal = $("#f_emb_use_global");
  const embManualBlock = $("#embManualBlock");
  const embGlobalBlock = $("#embGlobalBlock");
  const embExpTri = $("#embExpTri");
  let embExpanded = false;
  const applyEmbUseGlobal = () => {
    if (!embUseGlobal) return;
    const on = embUseGlobal.checked;
    if (!on) embExpanded = false;
    if (embManualBlock) embManualBlock.style.display = on ? "none" : "contents";
    if (embGlobalBlock) embGlobalBlock.style.display = (on && embExpanded) ? "" : "none";
    if (embExpTri) embExpTri.classList.toggle("open", !!embExpanded);
  };
  if (embExpTri) embExpTri.onclick = () => { embExpanded = !embExpanded; applyEmbUseGlobal(); };
  if (embUseGlobal) {
    embUseGlobal.addEventListener("change", applyEmbUseGlobal);
    applyEmbUseGlobal();
  }

  // 全局总结开关：勾选时隐藏手动填写区；全局摘要默认折叠，点小三角才展开。
  const sumUseGlobal = $("#f_sum_use_global");
  const sumManualBlock = $("#sumManualBlock");
  const sumGlobalBlock = $("#sumGlobalBlock");
  const sumExpTri = $("#sumExpTri");
  let sumExpanded = false;
  const applySumUseGlobal = () => {
    if (!sumUseGlobal) return;
    const on = sumUseGlobal.checked;
    if (!on) sumExpanded = false;
    if (sumManualBlock) sumManualBlock.style.display = on ? "none" : "contents";
    if (sumGlobalBlock) sumGlobalBlock.style.display = (on && sumExpanded) ? "" : "none";
    if (sumExpTri) sumExpTri.classList.toggle("open", !!sumExpanded);
  };
  if (sumExpTri) sumExpTri.onclick = () => { sumExpanded = !sumExpanded; applySumUseGlobal(); };
  if (sumUseGlobal) {
    sumUseGlobal.addEventListener("change", applySumUseGlobal);
    applySumUseGlobal();
  }

  $("#resetHtmlBtn").onclick = () => { $("#f_html_prompt").value = DEFAULT_HTML_PROMPT; };

  // 未启用 HTML 报告时，隐藏「HTML 报告生成 prompt」设置项。
  const htmlReportChk = $("#f_html_report");
  const htmlPromptField = $("#htmlPromptField");
  if (htmlReportChk && htmlPromptField) {
    htmlReportChk.addEventListener("change", () => {
      htmlPromptField.style.display = htmlReportChk.checked ? "" : "none";
    });
  }

  // 浏览器接管开关：主 agent 与所有子 agent 中只能开启一个——勾选任意一个后，其余
  // 「开启浏览器接管功能」开关直接隐藏；「允许 Agent保留的最大标签页数」跟着开启者走，
  // 显示在开启它那个开关的正下方（值本身是浏览器进程级的，本 multi-agent 共用）。
  const browserTakeoverChk = $("#f_browser_takeover");
  if (browserTakeoverChk) {
    browserTakeoverChk.addEventListener("change", () => onBrowserTakeoverToggle(browserTakeoverChk));
  }

  // 文件读写功能：开关未开启时「主Agent工作目录」整块不显示；开关变化时同步
  // 主目录显隐，以及各子 agent 的工作目录 / 「使用主agent工作目录」显隐。
  const fileToolsChk = $("#f_file_tools");
  const rootDirField = $("#mainRootDirField");
  const syncMainFileTools = () => {
    if (rootDirField) {
      rootDirField.style.display = (fileToolsSimple || (fileToolsChk ? fileToolsChk.checked : true)) ? "" : "none";
    }
    $$(".subagent-box").forEach(box => {
      if (typeof box.__syncFileTools === "function") box.__syncFileTools();
    });
  };
  if (fileToolsChk) fileToolsChk.addEventListener("change", syncMainFileTools);
  if ($("#f_rootdir")) $("#f_rootdir").addEventListener("input", syncMainFileTools);

  const subsBox = $("#subs");
  (cfg.sub_agents || []).forEach((s, i) => subsBox.appendChild(subAgentBox(s, i, canEditSubs)));
  const addBtn = $("#addSubBtn");
  if (addBtn) addBtn.onclick = () => {
    subsBox.appendChild(subAgentBox(null, Date.now(), true));
    // 新增子 agent 后重算一次：已勾选的那个开关若在别处，新开关应当是隐藏的。
    syncBrowserTakeoverUI();
  };
  syncMainFileTools();
  syncBrowserTakeoverUI();

  bindSumThresholds($("#sumManualBlock") || form);
  bindModelBlock(form);
}

/* ===== 浏览器接管开关的唯一性约束 =====
 * 主 agent 与所有子 agent 中只能有一个开启「开启浏览器接管功能」：同一个会话里主 / 子
 * agent 共用同一个浏览器实例（同一个 profile / CDP 端口 / 配色，见 ID91）。配置了口径：
 * 勾选任意一个后，其余「开启浏览器接管功能」开关**直接隐藏（不显示）**；被勾选的那个
 * 保持可见，取消勾选后其余开关恢复显示。
 */
function browserTakeoverCheckboxes() {
  const mainChk = $("#f_browser_takeover");
  const subChks = $$('.subagent-box [data-f="browser_takeover"]');
  return [mainChk, ...subChks].filter(Boolean);
}

// 重算所有「开启浏览器接管功能」开关的显隐，以及「最大标签页数」的显隐与位置。
function syncBrowserTakeoverUI() {
  const boxes = browserTakeoverCheckboxes();
  const owner = boxes.find(chk => chk.checked) || null;
  boxes.forEach(chk => {
    const field = chk.closest(".field");
    if (field) field.style.display = (!owner || owner === chk) ? "" : "none";
  });
  // 「允许 Agent保留的最大标签页数」跟着「开启浏览器接管功能」走：值本身属于浏览器
  // （进程级、本 multi-agent 共用），但显示位置贴在**开启者**的开关下面——谁开启就
  // 显示在谁的卡片里；都没开启时搬回主 agent 卡片并隐藏。
  const tabMaxField = $("#browserTabMaxField");
  const mainField = $("#mainBrowserTakeoverField");
  if (!tabMaxField) return;
  if (!owner) {
    tabMaxField.style.display = "none";
    if (mainField && tabMaxField.previousElementSibling !== mainField) {
      mainField.after(tabMaxField);
    }
    return;
  }
  const ownerField = owner.closest(".field");
  if (ownerField && tabMaxField.previousElementSibling !== ownerField) {
    ownerField.after(tabMaxField);
  }
  tabMaxField.style.display = "";
}

// 某个开关被切换：保证「同时只有一个 checked」，然后重算显隐。
function onBrowserTakeoverToggle(chk) {
  if (chk && chk.checked) {
    browserTakeoverCheckboxes().forEach(other => { if (other !== chk) other.checked = false; });
  }
  syncBrowserTakeoverUI();
}

function subAgentBox(s, key, canEdit) {
  const isNewSub = !s;
  s = s || { name: "", description: "", system_prompt: "", api_key: "", llm_provider_name: "deepseek:deepseek-v4-pro", mcp_servers: [], summary: { flush_history_tokenwise: 200000, solid_summarize_tokenwise: null, reserve_message_round: 4 }, react_prompt: true, browser_takeover: false };
  const subFlushOn = !isAutoSummaryOff((s.summary || {}).flush_history_tokenwise);
  const flush = tokToUnit(autoSummaryDisplay((s.summary || {}).flush_history_tokenwise, 200000));
  const subSolidOn = isSolidSummaryOn((s.summary || {}).solid_summarize_tokenwise);
  const subSolid = subSolidOn ? tokToUnit((s.summary || {}).solid_summarize_tokenwise) : { v: "", u: "万" };
  // 全局子 agent 总结设置（与主 agent 那套分开；同样是与全局一致则默认勾选）。
  const gSub = (settingsCache && settingsCache.global_sub_summary) || {};
  const globalSubSet = !!(settingsCache && settingsCache.global_sub_summary_configured) && Object.keys(gSub).length > 0;
  const subEqual = globalSubSet && (
    Number((s.summary || {}).flush_history_tokenwise || 0) === Number(gSub.flush_history_tokenwise || 0) &&
    sameSummaryTokens((s.summary || {}).solid_summarize_tokenwise, gSub.solid_summarize_tokenwise) &&
    Number((s.summary || {}).reserve_message_round || 0) === Number(gSub.reserve_message_round || 0)
  );
  const useGlobalSubInit = globalSubSet && (isNewSub || subEqual);
  const gSubFlushOn = !isAutoSummaryOff(gSub.flush_history_tokenwise);
  const gSubSolidOn = isSolidSummaryOn(gSub.solid_summarize_tokenwise);
  // 文件读写：子 agent 自己一份开关 + 工作目录（可以与主 agent、其它子 agent 都不同）。
  // 新增子 agent 时：主 agent 的文件读写功能已开启且已填目录 → 默认开启并「使用主agent工作目录」；
  // 已有子 agent：读它自己那份配置（老配置里没有该字段 → 默认关闭，保持老版本行为）。
  const subFtSimple = simplifiedFileTools();
  const mainFtState = mainFileToolsState();
  const subFt = isNewSub
    ? { enabled: !subFtSimple && mainFtState.ready, root_dir: "", use_main_root: !subFtSimple && mainFtState.ready }
    : {
        enabled: (s.file_tools || {}).enabled === true,
        root_dir: String((s.file_tools || {}).root_dir || ""),
        use_main_root: (s.file_tools || {}).use_main_root === true,
      };
  const div = document.createElement("div");
  div.className = "subagent-box";
  div.dataset.key = key;
  div.innerHTML = `
    <div class="sub-head"><span class="name">🧩 ${t("子 agent")}</span>${canEdit ? `<button class="btn danger small" data-act="remove" type="button">${t("移除")}</button>` : ""}</div>
    <div class="form-grid">
      <div class="field"><label>${t("名称")} name ${info("子 agent 标识，会作为工具名呈现给主 agent，创建后不可更改。")}</label><input data-f="name" value="${esc(s.name)}" ${canEdit ? "" : "readonly"}${ph("sub_name")}></div>
      <div class="field full takeover-switch-field" data-f="browser_takeover_field">
        <label style="flex-direction:row;align-items:center;gap:8px;"><input type="checkbox" data-f="browser_takeover" ${s.browser_takeover ? "checked" : ""}> 🌐 ${t("开启浏览器接管功能")} ${info("开启后，会向该子 agent 注入一组浏览器接管工具（占用上下文）。只有需要让这个子 agent 操作浏览器时才开启。<br/><br/>⚠ 主 agent 与所有子 agent 中只能有一个开启浏览器接管（同一个会话里主 / 子 agent 共用同一个浏览器实例）：主 agent 已开启时这里不会显示；多个子 agent 之间也只能开启一个，勾选后其余开关都会隐藏。<br/><br/>由子 agent 开启时，会话页只显示「打开浏览器」以及按状态出现的「放弃浏览器接管权 / 接管已有浏览器」按钮（「提示Agent开始接管浏览器」「隐私遮蔽模式」「注入 敏感信息替换列表」目前只在主 agent 开启时提供）。")}</label>
      </div>
      ${modelBlockHTML(s.llm_provider_name, s.model, s.api_key, "sub_api_key")}
      <div class="field full" data-f="ft_toggle_field">
        <label style="flex-direction:row;align-items:center;gap:8px;"><input type="checkbox" data-f="ft_enabled" ${subFt.enabled ? "checked" : ""}> 📁 ${t("开启文件读写功能")} ${info(FILE_TOOLS_SWITCH_TIP)}</label>
      </div>
      <div class="field full" data-f="ft_use_main_field">
        <label style="flex-direction:row;align-items:center;gap:8px;"><input type="checkbox" data-f="ft_use_main" ${subFt.use_main_root ? "checked" : ""}> 🗂️ ${t("使用主agent工作目录")} ${info("开启后，本子 agent 直接使用主 agent 的工作目录（主 agent 的目录改了，这里也跟着改）；下方「子Agent工作目录」填入项会隐藏。")}</label>
      </div>
      <div class="field full" data-f="ft_root_field">
        <label>${t("子Agent工作目录")} ${info("该子 agent 读写本地文件的根目录，可以与其他子 agent、主 agent 都不相同；仅在它自己的「开启文件读写功能」打开时生效。")}</label>
        <input data-f="rootdir" value="${esc(subFt.root_dir)}"${ph("root_dir")}>
      </div>
      ${globalSubSet ? `
      <div class="field full">
        <div class="global-toggle-row">
          <label style="display:flex;flex-direction:row;align-items:center;gap:8px;margin:0;"><input type="checkbox" data-f="sum_use_global" ${useGlobalSubInit ? "checked" : ""}> ${t("使用全局子 agent 总结设置")}</label>
          ${info("勾选后，本子 agent 直接使用主界面「系统设置 → 全局自动（及主动）总结设置 → 子 agent」里的清空历史阈值与保留轮数；取消勾选可为本子 agent 单独设置。")}
          <span class="exp-tri" data-f="sum_tri" title="${t("展开 / 收起说明")}"></span>
        </div>
      </div>
      <div class="field full" data-f="sum_global" style="display:none;">
        <div class="conn-example">
          <div>${t("当前使用的全局子 agent 总结配置：")}</div>
          <div style="margin-top:4px;">${t("自动全量总结阈值")} <code>${esc(sumTokensText(gSubFlushOn, autoSummaryDisplay(gSub.flush_history_tokenwise, 200000)))}</code> · ${t("硬上下文总结")} <code>${esc(sumTokensText(gSubSolidOn, gSub.solid_summarize_tokenwise))}</code> · ${t("自动以及主动全量总结后，需要保留的会话轮数")} <code>${esc(String(gSub.reserve_message_round != null ? gSub.reserve_message_round : 0))}</code></div>
          <div class="muted" style="margin-top:6px;font-size:11px;">${t("如需修改，请到主界面齿轮设置 →「全局自动（及主动）总结设置」。")}</div>
        </div>
      </div>` : ""}
      <div data-f="sum_manual" style="${globalSubSet && useGlobalSubInit ? "display:none;" : "display:contents;"}">
      ${sumGroupHTML([
        sumThresholdHTML({ kind: "sub_flush", mode: "auto", label: t("自动全量总结阈值"), tip: "该子 agent 累计 token 达到该值时清空历史（只保留最近几轮）。关闭本开关后不再自动触发。", on: subFlushOn, value: flush.v, unit: flush.u }),
        sumThresholdHTML({ kind: "sub_solid", mode: "solid", label: t("硬上下文总结"), tip: "仅建议在本地部署等「明确知道模型上下文硬上限」的场景下开启。建议填「硬上下文上限 − 5k~10k tokens」（给输出留余量）。开启后，每次要向模型发起下一次请求之前，程序都会用上一轮实测的上下文 token 数做校验：一旦达到该值，就先做一次被动全量总结再继续任务。设置得当可基本保证绝不超出硬上限，防止 OOM。关闭则不做这项保护。", on: subSolidOn, value: subSolid.v, unit: subSolid.u }),
      ])}
      <div class="field"><label>${t("自动以及主动全量总结后，需要保留的会话轮数")} ${info("清空历史时保留最近几轮对话。")}</label><input data-f="reserve" value="${esc((s.summary || {}).reserve_message_round)}" type="number"></div>
      </div>
      <div class="field full"><label>Description ${info("描述该子 agent 能力，作为工具描述呈现给主 agent。")}</label><textarea data-f="description" rows="3"${ph("sub_description")}>${esc(s.description)}</textarea></div>
      <div class="field full"><label>System Prompt ${info("该子 agent 的系统提示词。")}</label><textarea data-f="system_prompt" rows="6"${ph("sub_system_prompt")}>${esc(s.system_prompt)}</textarea></div>
      <div class="field full">
        <label style="flex-direction:row;align-items:center;gap:8px;"><input type="checkbox" data-f="react_prompt" ${s.react_prompt !== false ? "checked" : ""}> ${t("开启 ReAct Prompt")} ${info("用于长程多工具调用的严肃任务处理场景；日常聊天可关闭以节省 token 并加快响应。")}</label>
      </div>
      <div class="field full"><label>${t("MCP 服务器")} ${info("该子 agent 可用的工具来源；程序不负责启动，需外部自行启动。")}</label><div data-f="mcp"></div></div>
    </div>`;

  div.querySelector('[data-act="remove"]')?.addEventListener("click", () => {
    // 「最大标签页数」可能正被搬进这个子卡片（它属于浏览器，不随子 agent 删除）：
    // 先搬回主 agent 卡片，避免随卡片一起被删掉。
    const tabMaxField = $("#browserTabMaxField");
    const mainField = $("#mainBrowserTakeoverField");
    if (tabMaxField && mainField && div.contains(tabMaxField)) mainField.after(tabMaxField);
    div.remove();
    syncBrowserTakeoverUI();
  });

  const mcpBox = div.querySelector('[data-f="mcp"]');
  (s.mcp_servers || []).forEach((m, j) => mcpBox.appendChild(mcpRow(m, j)));
  const addM = document.createElement("button");
  addM.className = "btn small add-mcp"; addM.type = "button"; addM.textContent = "+ " + t("添加 MCP");
  addM.onclick = () => mcpBox.insertBefore(mcpRow(null, Date.now()), addM);
  mcpBox.appendChild(addM);

  // 全局子 agent 总结开关：勾选时隐藏手动填写区；摘要默认折叠，点小三角才展开。
  const subSumUseGlobal = div.querySelector('[data-f="sum_use_global"]');
  if (subSumUseGlobal) {
    const subSumManual = div.querySelector('[data-f="sum_manual"]');
    const subSumGlobal = div.querySelector('[data-f="sum_global"]');
    const subSumTri = div.querySelector('[data-f="sum_tri"]');
    let subSumExpanded = false;
    const applySubSum = () => {
      const on = subSumUseGlobal.checked;
      if (!on) subSumExpanded = false;
      if (subSumManual) subSumManual.style.display = on ? "none" : "contents";
      if (subSumGlobal) subSumGlobal.style.display = (on && subSumExpanded) ? "" : "none";
      if (subSumTri) subSumTri.classList.toggle("open", !!subSumExpanded);
    };
    if (subSumTri) subSumTri.onclick = () => { subSumExpanded = !subSumExpanded; applySubSum(); };
    subSumUseGlobal.addEventListener("change", applySubSum);
    applySubSum();
  }

  // ── 文件读写：开关未开启时工作目录相关内容不显示；「使用主agent工作目录」→ 隐藏自己的工作目录 ──
  const ftToggle = div.querySelector('[data-f="ft_enabled"]');
  const ftUseMain = div.querySelector('[data-f="ft_use_main"]');
  const ftToggleField = div.querySelector('[data-f="ft_toggle_field"]');
  const ftUseMainField = div.querySelector('[data-f="ft_use_main_field"]');
  const ftRootField = div.querySelector('[data-f="ft_root_field"]');
  const applyFileTools = () => {
    // 简化模式（老版本方式）：整块隐藏，子 agent 没有文件读写配置项。
    [ftToggleField, ftUseMainField, ftRootField].forEach(el => {
      if (el) el.style.display = subFtSimple ? "none" : "";
    });
    if (subFtSimple) return;
    // 子 agent 自己的文件读写没开启 → 工作目录相关内容（含「使用主agent工作目录」）都不显示。
    const subOn = !!(ftToggle && ftToggle.checked);
    const mainState = mainFileToolsState();
    if (ftUseMainField) ftUseMainField.style.display = mainState.ready && subOn ? "" : "none";
    const useMain = subOn && mainState.ready && !!(ftUseMain && ftUseMain.checked);
    if (ftRootField) ftRootField.style.display = subOn && !useMain ? "" : "none";
  };
  div.__syncFileTools = applyFileTools;
  if (ftToggle) ftToggle.addEventListener("change", applyFileTools);
  if (ftUseMain) ftUseMain.addEventListener("change", applyFileTools);
  applyFileTools();

  // 浏览器接管：切换时保证「主 / 子 agent 中只有一个开启」，并重算其余开关的显隐。
  const subBrowserTakeover = div.querySelector('[data-f="browser_takeover"]');
  if (subBrowserTakeover) {
    subBrowserTakeover.addEventListener("change", () => onBrowserTakeoverToggle(subBrowserTakeover));
  }

  bindSumThresholds(div);
  bindModelBlock(div);
  return div;
}

function mcpRow(m, key) {
  m = m || { name: "", transport: "http", url: "", command: "", args: [], headers: {} };
  const div = document.createElement("div");
  div.className = "mcp-row";
  div.innerHTML = `
    <span class="dot gray" data-dot title="${t("点击检测健康状态")}"></span>
    <input data-m="name" placeholder="${t("名称")}" value="${esc(m.name)}" style="flex:0.8">
    <select data-m="transport" style="flex:0.6">
      <option value="http" ${m.transport === "http" ? "selected" : ""}>http</option>
      <option value="stdio" ${m.transport === "stdio" ? "selected" : ""}>stdio</option>
    </select>
    <input data-m="url" placeholder="${t("URL（http）")}" value="${esc(m.url || "")}">
    <input data-m="headers" placeholder="${t("请求头（http），如 Authorization: Bearer xxx；按第一个冒号切成 dict，多个用 ; 分隔，勿加引号")}" title="${t("请求头（http），如 Authorization: Bearer xxx；按第一个冒号切成 dict，多个用 ; 分隔，勿加引号")}" value="${esc(headersToStr(m.headers))}">
    <input data-m="command" placeholder="${t("命令（stdio）")}" value="${esc(m.command || "")}">
    <input data-m="args" placeholder="${t("参数，逗号分隔（stdio）")}" value="${esc((m.args || []).join(","))}">
    <button class="btn small" data-act="json" type="button" title="${t("查看 JSON 格式示例")}">{ }</button>
    <button class="btn danger small" data-act="rm" type="button">×</button>`;
  div.querySelector('[data-act="rm"]').onclick = () => div.remove();
  div.querySelector('[data-act="json"]').onclick = () => {
    const nameV = div.querySelector('[data-m="name"]').value;
    const trV = div.querySelector('[data-m="transport"]').value;
    const urlV = div.querySelector('[data-m="url"]').value;
    const cmdV = div.querySelector('[data-m="command"]').value;
    const argsV = div.querySelector('[data-m="args"]').value;
    showMcpJsonExample({
      name: nameV,
      transport: trV,
      url: urlV || null,
      headers: parseHeaders(div.querySelector('[data-m="headers"]').value),
      command: cmdV || null,
      args: argsV ? argsV.split(",").map(x => x.trim()).filter(Boolean) : [],
      env: {},
    });
  };

  const dot = div.querySelector("[data-dot]");
  const refresh = async () => {
    dot.className = "dot gray";
    dot.title = t("点击检测健康状态");
    const tr = div.querySelector('[data-m="transport"]').value;
    const res = await checkMcp(tr, div.querySelector('[data-m="url"]').value, div.querySelector('[data-m="command"]').value, parseHeaders(div.querySelector('[data-m="headers"]').value));
    dot.className = "dot " + (res.ok ? "green" : "red");
    if (!res.ok && res.error) dot.title = res.error;
  };
  dot.onclick = refresh;
  refresh();
  return div;
}

function collectSubAgent(box) {
  const get = f => box.querySelector(`[data-f="${f}"]`).value;
  const modelBlock = collectModelBlock(box);
  const mcp = $$(".mcp-row", box).map(r => ({
    name: r.querySelector('[data-m="name"]').value,
    transport: r.querySelector('[data-m="transport"]').value,
    url: r.querySelector('[data-m="url"]').value || null,
    headers: parseHeaders(r.querySelector('[data-m="headers"]').value),
    command: r.querySelector('[data-m="command"]').value || null,
    args: r.querySelector('[data-m="args"]').value ? r.querySelector('[data-m="args"]').value.split(",").map(x => x.trim()).filter(Boolean) : [],
  }));
  const subUseGlobal = box.querySelector('[data-f="sum_use_global"]');
  let summary;
  if (subUseGlobal && subUseGlobal.checked) {
    // 使用全局子 agent 总结设置：把当前全局值写回本子 agent。
    const gs = (settingsCache && settingsCache.global_sub_summary) || {};
    summary = {
      flush_history_tokenwise: +(gs.flush_history_tokenwise != null ? gs.flush_history_tokenwise : readSumThreshold(box, "sub_flush", "auto", 200000)),
      solid_summarize_tokenwise: isSolidSummaryOn(gs.solid_summarize_tokenwise) ? +gs.solid_summarize_tokenwise : null,
      reserve_message_round: +(gs.reserve_message_round != null ? gs.reserve_message_round : +get("reserve")),
    };
  } else {
    summary = {
      flush_history_tokenwise: readSumThreshold(box, "sub_flush", "auto", 200000),
      solid_summarize_tokenwise: readSumThreshold(box, "sub_solid", "solid"),
      reserve_message_round: +get("reserve"),
    };
  }
  // 文件读写：隐藏（简化模式 / 开关未开启）不影响取值——控件仍在 DOM 里，读到的是原配置值。
  const ftEnabledEl = box.querySelector('[data-f="ft_enabled"]');
  const ftUseMainEl = box.querySelector('[data-f="ft_use_main"]');
  const ftRootEl = box.querySelector('[data-f="rootdir"]');
  const file_tools = {
    enabled: !!(ftEnabledEl && ftEnabledEl.checked),
    root_dir: ftRootEl ? ftRootEl.value : "",
    use_main_root: !!(ftUseMainEl && ftUseMainEl.checked),
  };
  // 浏览器接管：隐藏（因为别的 agent 已开启）不影响取值——控件仍在 DOM 里，
  // 是否真的保存为 true 由 buildPayload 统一收敛成「只有一个开启」。
  const btEl = box.querySelector('[data-f="browser_takeover"]');
  return {
    name: get("name"),
    description: get("description"),
    system_prompt: get("system_prompt"),
    api_key: modelBlock.api_key,
    llm_provider_name: modelBlock.llm_provider_name,
    model: modelBlock.model,
    mcp_servers: mcp,
    file_tools,
    summary,
    react_prompt: box.querySelector('[data-f="react_prompt"]').checked,
    browser_takeover: !!(btEl && btEl.checked),
  };
}

function embModelValue() {
  const sel = $("#f_emb_model_sel").value;
  return sel === "__custom__" ? $("#f_emb_model_custom").value : sel;
}

function hfEndpointValue() {
  const sel = $("#f_hf_endpoint_sel").value;
  return sel === "__custom__" ? $("#f_hf_endpoint_custom").value : sel;
}

function buildPayload(cfg) {
  const val = id => $(`#${id}`).value;
  const name = (val("f_name") || "").trim();
  const namespace = (val("f_ns") || "")
    .split(/[,，]/)
    .map(x => x.trim())
    .filter(Boolean);
  const pgUseGlobal = $("#f_pg_use_global");
  let conn;
  if (pgUseGlobal && pgUseGlobal.checked) {
    // 使用全局连接设置：把当前全局前缀/后缀写回本 agent（运行时后端仍只读 agent 自己这份）。
    const gp = settingsCache || {};
    const prefix = gp.global_postgres_prefix || "";
    let suffix = gp.global_postgres_suffix || "";
    if (!suffix && isLocalPrefix(prefix)) suffix = "?sslmode=disable";
    conn = { ok: true, prefix, suffix };
  } else {
    conn = collectPgConn();
  }
  if (!conn.ok) throw new Error(conn.error);
  const embUseGlobalEl = $("#f_emb_use_global");
  let embedding;
  if (embUseGlobalEl && embUseGlobalEl.checked) {
    // 使用全局 embedding 设置：把当前全局值写回本 agent（运行时后端仍只读 agent 自己这份）。
    const ge = (settingsCache && settingsCache.global_embedding) || {};
    const cfgEmb = cfg.main_agent.embedding || {};
    embedding = {
      model_name: ge.model_name || embModelValue(),
      cache_folder: ge.cache_folder || "",
      dims: +(ge.dims != null ? ge.dims : val("f_emb_dims")),
      device: ge.device != null ? ge.device : (cfgEmb.device || "cpu"),
      encode_normalize: ge.encode_normalize != null ? ge.encode_normalize : (cfgEmb.encode_normalize ?? true),
      local_files_only: !!ge.local_files_only,
      hf_endpoint: ge.hf_endpoint || "",
    };
  } else {
    embedding = {
      model_name: embModelValue(),
      cache_folder: val("f_emb_cache"),
      dims: +val("f_emb_dims"),
      device: (cfg.main_agent.embedding || {}).device || "cpu",
      encode_normalize: (cfg.main_agent.embedding || {}).encode_normalize ?? true,
      local_files_only: $("#f_emb_offline").checked,
      hf_endpoint: hfEndpointValue(),
    };
  }
  const sumUseGlobalEl = $("#f_sum_use_global");
  const sumForm = $("#editorForm");
  let summary;
  if (sumUseGlobalEl && sumUseGlobalEl.checked) {
    // 使用全局总结设置：把当前全局值写回本 agent（运行时后端仍只读 agent 自己这份）。
    // 全局值已按开关规范化过（自动 = 10000k、硬上限 = null），这里原样写回。
    const gs = (settingsCache && settingsCache.global_summary) || {};
    summary = {
      summarize_gap_tokenwise: +(gs.summarize_gap_tokenwise != null ? gs.summarize_gap_tokenwise : readSumThreshold(sumForm, "gap", "auto", 80000)),
      flush_history_tokenwise: +(gs.flush_history_tokenwise != null ? gs.flush_history_tokenwise : readSumThreshold(sumForm, "flush", "auto", 600000)),
      solid_summarize_tokenwise: isSolidSummaryOn(gs.solid_summarize_tokenwise) ? +gs.solid_summarize_tokenwise : null,
      reserve_message_round: +(gs.reserve_message_round != null ? gs.reserve_message_round : +val("f_sum_reserve")),
    };
  } else {
    summary = {
      summarize_gap_tokenwise: readSumThreshold(sumForm, "gap", "auto", 80000),
      flush_history_tokenwise: readSumThreshold(sumForm, "flush", "auto", 600000),
      solid_summarize_tokenwise: readSumThreshold(sumForm, "solid", "solid"),
      reserve_message_round: +val("f_sum_reserve"),
    };
  }
  const mainModel = collectModelBlock($("#editorForm"));
  // 简化模式（老版本方式）下表单里没有文件读写开关，此时主 agent 恒开启。
  const mainFileToolsEl = $("#f_file_tools");
  const payload = {
    // 名称是唯一身份输入：agent_id 与 checkpoint 数据库都取同一个值（后端会再校验一次）。
    agent_id: name,
    name,
    postgres: {
      prefix: conn.prefix,
      suffix: conn.suffix,
      checkpoint_database: name,
      store_namespace: namespace,
    },
    main_agent: {
      system_prompt: val("f_prompt"),
      api_key: mainModel.api_key,
      llm_provider_name: mainModel.llm_provider_name,
      model: mainModel.model,
      // 文件读写：简化模式（老版本方式）下主 agent 恒开启；否则按开关保存。
      // use_main_root 只对子 agent 有意义，主 agent 恒为 false。
      file_tools: {
        enabled: mainFileToolsEl ? !!mainFileToolsEl.checked : true,
        root_dir: val("f_rootdir"),
        use_main_root: false,
      },
      embedding,
      summary,
      html_report: $("#f_html_report").checked,
      html_report_prompt: val("f_html_prompt"),
      react_prompt: $("#f_react_prompt").checked,
      browser_takeover: $("#f_browser_takeover").checked,
      browser_tab_max_number: Math.min(50, Math.max(3, parseInt(val("f_browser_tab_max"), 10) || 4)),
      memory_tools_enabled: $("#f_memory_tools").checked,
    },
    sub_agents: $$(".subagent-box").map(collectSubAgent),
    output: cfg.output || { stream_output_dir: "" },
  };
  // 浏览器接管：主 agent 与所有子 agent 中只能有一个开启。UI 已经把其余开关隐藏，
  // 这里再收敛一次（主 agent 优先，其次第一个勾选的子 agent），保证提交的配置合法。
  let btOwner = payload.main_agent.browser_takeover ? "main" : null;
  payload.sub_agents = payload.sub_agents.map((sub, index) => {
    const on = !!sub.browser_takeover && (btOwner === null || btOwner === index);
    if (on && btOwner === null) btOwner = index;
    return { ...sub, browser_takeover: on };
  });
  return payload;
}

/* 名称同时是 agent_id（文件名）与 checkpoint 数据库名，前端先做同样的校验，
 * 后端仍会再校验一次（以前端为准的只是提示速度）。 */
function validateAgentName(raw) {
  const name = String(raw || "").trim();
  if (!name) return t("请填写名称");
  if (name === "." || name === "..") return t("名称不能是「.」或「..」");
  if (name.startsWith(".")) return t("名称不能以点开头（会变成隐藏文件）");
  if (/[. ]$/.test(name)) return t("名称不能以点或空格结尾（Windows 文件名限制）");
  if (["postgres", "template0", "template1"].includes(name.toLowerCase())) {
    return t("「postgres」等系统库名称不能作为 multi-agent 名称");
  }
  const reserved = ["default", "settings", "ui_prefs", "drafts", "common_prompts", "store_migrations", "identity_migration", "floating_stop_pos"];
  if (reserved.includes(name.toLowerCase())) {
    return t("「settings」等程序内部配置文件名不能作为 multi-agent 名称");
  }
  const bad = name.match(/[\\/:*?"<>|]/g);
  if (bad) return `${t("名称不能包含这些字符：")}${[...new Set(bad)].join(" ")}${t("（名称会同时用作文件名与数据库名）")}`;
  const bytes = window.TextEncoder ? new TextEncoder().encode(name).length : name.length;
  if (bytes > 63) return t("名称过长：最多 63 字节（约 21 个汉字或 63 个英文字符），因为名称会直接作为 checkpoint 数据库名。");
  return "";
}

async function saveConfig(cfg, isNew, isDefault) {
  try {
    const payload = buildPayload(cfg);
    // 默认配置模板允许不填名称（它只是新建时的预填内容）；真正的 multi-agent 必须填。
    if (!isDefault || payload.name) {
      const nameErr = validateAgentName(payload.name);
      if (nameErr) return toast(nameErr, true);
    }
    if (!payload.postgres.store_namespace.length) return toast(t("请填写长期记忆分组"), true);
    if (payload.postgres.store_namespace.some(x => x.includes("."))) {
      return toast(t("长期记忆分组的单个层级不能包含点号，请用逗号分隔层级（例如 teamA,projectX）"), true);
    }
    if (payload.sub_agents.some(s => !(s.name || "").trim())) return toast(t("子 agent 名称不能为空"), true);

    if (isDefault) { await api("/api/default", { method: "PUT", body: JSON.stringify(payload) }); toast(t("默认配置已保存")); goAgents(); }
    else if (isNew) {
      await api("/api/agents", { method: "POST", body: JSON.stringify(payload) });
      // 后端可能在首次创建 agent 时顺带初始化「全局 postgres 连接设置」，清掉前端缓存以便下次重新拉取。
      settingsCache = null;
      toast(t("已创建"));
      goAgents();
    }
    else { payload.agent_id = S.agentId; await api("/api/agents/" + encodeURIComponent(S.agentId), { method: "PUT", body: JSON.stringify(payload) }); toast(t("已保存")); goAgents(); }
  } catch (e) { toast(e.message, true); }
}

/* ================= 会话显示名称（ID145：以后端 thread_meta.display_name 为准） =================
   这里只维护一个页面内缓存：所有名字都由会话列表 / /api/sessions 后端返回，
   不再读写本机 thread_alias_ 字典（旧字典由后端惰性迁入 thread_meta）。
   仍然不碰 checkpoint 消息与 thread_id；有效显示名唯一，且允许等于另一个
   已改名会话的 thread_id（旧的 {A:B, B:D} 约束由后端统一校验）。 */
const threadDisplayNameCache = new Map();
function threadDisplayNameKey(agentId, threadId) {
  return String(agentId || "") + "\u0000" + String(threadId || "");
}
function rememberThreadDisplayName(agentId, threadId, displayName) {
  const tid = String(threadId || "");
  if (!tid) return;
  threadDisplayNameCache.set(threadDisplayNameKey(agentId, tid), String(displayName || tid));
}
function rememberThreadDisplayNames(agentId, threads) {
  (threads || []).forEach((th) => {
    if (th && th.thread_id) {
      rememberThreadDisplayName(agentId, th.thread_id, th.display_name || th.thread_id);
    }
  });
}
function forgetThreadDisplayName(agentId, threadId) {
  threadDisplayNameCache.delete(threadDisplayNameKey(agentId, threadId));
}
function threadDisplayName(agentId, threadId) {
  const tid = String(threadId || "");
  return threadDisplayNameCache.get(threadDisplayNameKey(agentId, tid)) || tid;
}

/** 标题等同步渲染位置先补齐缓存：只有拿不到名字的 agent 才请求一次会话列表。
    失败不抛错，调用方回退 thread_id（不为了显示名阻塞/弄坏聊天页）。 */
async function ensureThreadDisplayNames(pairs) {
  const missingAgents = new Set();
  (pairs || []).forEach((pair) => {
    const agentId = String((pair && pair[0]) || "");
    const threadId = String((pair && pair[1]) || "");
    if (!agentId || !threadId) return;
    if (!threadDisplayNameCache.has(threadDisplayNameKey(agentId, threadId))) {
      missingAgents.add(agentId);
    }
  });
  for (const agentId of missingAgents) {
    try {
      const rows = await api(`/api/agents/${encodeURIComponent(agentId)}/threads`);
      rememberThreadDisplayNames(agentId, rows);
    } catch (e) { /* 回退 thread_id */ }
  }
}

/** 新建会话的命名校验：可用返回 ""，否则返回人话原因（多行）。
    「名称」在新建时既是实际 thread 名也是初始显示名，因此两个维度都要查。
    前端只做即时预检，最终以后端 POST /threads 的校验为准。 */
function threadCreateConflict(agentId, name, threads) {
  const list = threads || [];
  const actual = list.find((th) => String(th.thread_id) === name) || null;
  const owner = list.find((th) =>
    String(th.thread_id) !== name && String(th.display_name || th.thread_id) === name
  ) || null;
  return threadCreateConflictDetail(name, {
    actual_taken: !!actual,
    actual_display_name: actual ? String(actual.display_name || actual.thread_id) : "",
    display_name_taken: !!owner,
    owner_thread_id: owner ? String(owner.thread_id) : "",
  });
}

/** 把「新建冲突」的结构（前端预检或后端 409 的 data）翻成人话。 */
function threadCreateConflictDetail(name, data) {
  const info = data || {};
  const reasons = [];
  if (info.actual_taken) {
    const shown = String(info.actual_display_name || name);
    reasons.push(shown === name
      ? t("名称「{name}」已经是一个已有会话的实际名称（后端 thread 名），那个会话现在也显示为「{name}」。").split("{name}").join(name)
      : t("名称「{name}」已经是一个已有会话的实际名称（后端 thread 名），那个会话现在显示为「{shown}」。").replace("{name}", name).replace("{shown}", shown));
  }
  if (info.display_name_taken) {
    reasons.push(t("名称「{name}」已经被另一个会话用作显示名称，它对应的实际名称是「{act}」。")
      .replace("{name}", name).replace("{act}", String(info.owner_thread_id || "")));
  }
  return reasons.map((r) => "· " + r).join("\n");
}

/* ================= 视图3：Thread 列表 ================= */
// 渲染序号：每次进入 / 重绘会话列表都 +1。
// 视图函数在 await 之后必须再用 alive() 确认一次——否则上一次（另一个 multi-agent）
// 的请求晚回来时，会把旧 agent 的 threads 画进新页面（异步竞态：表现为「点进 A 看到的
// 却是 B 的会话」，重新进一次又正常）。慢接口把这个窗口放大到了几秒，所以必须挡。
let threadsViewSeq = 0;
async function renderThreadsView() {
  const seq = ++threadsViewSeq;
  const agentId = S.agentId;
  const agentName = S.agentName;
  const alive = () =>
    seq === threadsViewSeq &&
    S.view === "threads" &&
    S.agentId === agentId &&
    !!$("#threadsBox");
  if (threadsStatusTimer) { clearInterval(threadsStatusTimer); threadsStatusTimer = null; }
  // ID138：进入列表页读一次占用快照，之后靠 SSE 事件重绘（不再轮询浏览器）。
  if (threadsBrowserAbort) { try { threadsBrowserAbort.abort(); } catch (e) { /* ignore */ } }
  const browserAbort = new AbortController();
  threadsBrowserAbort = browserAbort;
  ensureBrowserEvents();
  // 进入列表页读一次；快照回来后再重绘一次（首帧 SSE 可能早于监听注册）。
  refreshBrowserOccupied().then(() => {
    if (alive()) drawThreadsBox();
  }).catch(() => {});
  app.innerHTML = topbar("返回", () => goAgents());
  const view = document.createElement("div");
  view.className = "view";
  view.style.display = "flex";
  view.style.flexDirection = "column";
  app.appendChild(view);
  bindBack(() => goAgents());
  view.innerHTML = `
    <div style="display:flex;align-items:center;margin-bottom:20px;gap:12px;">
      <h2 class="section-title" style="margin:0;">${t("会话")} — ${esc(S.agentName)}</h2>
      <div class="spacer" style="flex:1;"></div>
      <button class="btn" id="cancelExportBtn" style="display:none;">${t("取消")}</button>
      <button class="btn primary" id="newThreadBtn">+ ${t("新建会话")}</button>
    </div>
    <div id="threadsBox" style="flex:1;overflow:auto;min-height:0;"><div class="muted">${t("加载中…")}</div></div>
    <div class="snapshot-drawer" id="snapshotDrawer">
      <button class="snapshot-handle" id="snapshotHandle" type="button">📸 <span id="snapshotLabel">${t("快照")}</span></button>
      <div class="export-zone-wrap" id="exportZoneWrap" style="display:none;">
        <button class="export-zone" id="exportZone" type="button">📤 <span id="exportZoneLabel">${t("导出会话")}</span></button>
        <div class="export-hint" id="exportHint" style="display:none;"></div>
      </div>
      <button class="showhidden-zone" id="showHiddenZone" type="button" style="display:none;">
        <span class="sw-label" id="showHiddenLabel"></span>
        <span class="toggle"><input type="checkbox" id="showHiddenChk"><span class="track"></span></span>
      </button>
      <div class="snapshot-panel" id="snapshotPanel" style="display:none;">
        <div class="snapshot-panel-head">
          <span class="snapshot-panel-title">📸 ${t("快照列表")}</span>
          <button class="btn small" id="snapshotClose">×</button>
        </div>
        <div class="snapshot-list" id="snapshotList"><div class="muted">${t("加载中…")}</div></div>
      </div>
    </div>`;
  $("#newThreadBtn").onclick = () => createNewThread(() => threads);

  // 加载会话列表。数据库服务可能还在启动（低配机器尤其慢），此时不要把一堆报错甩给用户，
  // 而是显示「正在启动，请稍候」并自动重试；就绪后无缝进入列表。
  let threads = null;
  const loadStartedAt = Date.now();
  const MAX_DB_WAIT_MS = 180000;
  while (threads === null) {
    try {
      threads = await api(`/api/agents/${encodeURIComponent(agentId)}/threads`);
      rememberThreadDisplayNames(agentId, threads);
    } catch (e) {
      if (!alive()) return; // 用户已离开本页（或已切到别的 multi-agent）
      const box = $("#threadsBox");
      const stillLoading = e.code === "db_unavailable" && e.retryable === true && (Date.now() - loadStartedAt) < MAX_DB_WAIT_MS;
      if (stillLoading) {
        const secs = Math.floor((Date.now() - loadStartedAt) / 1000);
        box.innerHTML = `<div class="empty" style="max-width:620px;margin:0 auto;">
          <div class="big">⏳</div>
          <div style="font-size:16px;">${t("数据库服务正在启动，请稍候…")}</div>
          <div class="muted" style="margin-top:10px;line-height:1.8;">${t("程序正在为你加载数据库服务，通常很快；电脑配置较低时可能需要 1～2 分钟。就绪后会自动进入，请不要关闭窗口。")}</div>
          <div class="muted" style="margin-top:8px;">${t("已等待 {sec} 秒").replace("{sec}", String(secs))}</div>
        </div>`;
        await sleep(2000);
        continue;
      }
      box.innerHTML = `<div class="empty" style="max-width:680px;margin:0 auto;text-align:left;">
        <div class="big" style="text-align:center;">⚠️</div>
        <div style="line-height:1.8;">${brk(e.message)}</div>
        <div style="text-align:center;margin-top:18px;"><button class="btn primary" id="threadsRetry">${t("重试")}</button></div>
      </div>`;
      const rb = $("#threadsRetry"); if (rb) rb.onclick = () => renderThreadsView();
      return;
    }
  }
  if (!alive()) return; // 列表回来时页面已经换人了：这份数据必须丢掉

  const hiddenKey = "hidden_threads_" + agentId;
  const showKey = "show_hidden_" + agentId;
  const hiddenSet = new Set(JSON.parse(localStorage.getItem(hiddenKey) || "[]"));
  // 会话运行状态属于「增量信息」，不能挡住列表渲染。
  // 旧实现先 await /api/sessions 再画列表，浏览器任务多时页面会长时间停在「加载中…」。
  // 这里改为：先用现有快照立即画出来，新快照到了再原地重绘；
  // 浏览器着色另由 /api/browser/occupied 快照 + 事件推送提供（ID138）。
  const sessionsReady = refreshSessions();

  // 快照列表：用于决定「快照」按钮是否显示（没有快照就不显示按钮）
  let snapshots = [];
  try { snapshots = await api(`/api/agents/${encodeURIComponent(agentId)}/snapshots`); }
  catch (e) { snapshots = []; }
  if (!alive()) return;

  // 导出会话：是否显示底部「导出会话」按钮由系统设置决定（默认开启）。
  // 选择态、已选会话都是**本视图的局部变量**：离开本页再进来自然回到普通界面（需求如此）。
  // 同时读「是否显示会话重命名按钮」（进阶设置，默认开启）——它决定每行「隐藏」左边那个按钮。
  let exportOn = false;
  let renameBtnOn = true;
  try {
    const st = await getSettings();
    exportOn = st.export_session_enabled !== false;
    renameBtnOn = st.show_thread_rename_button !== false;
  }
  catch (e) { exportOn = false; }
  if (!alive()) return;
  let exportSelecting = false;
  let exportBusy = false;
  const exportSelected = new Set();
  let exportHintTimer = null;
  const exportButtonLabel = () => {
    if (exportBusy) return t("正在导出，请稍候…");
    return exportSelected.size ? `${t("确定导出")}（${exportSelected.size}）` : t("确定导出");
  };
  const toggleExportPick = (tid) => {
    if (exportSelected.has(tid)) exportSelected.delete(tid);
    else exportSelected.add(tid);
    drawThreadsBox();
  };
  // 提示气泡：贴在「确定导出」按钮上方浮出（用 toast 会飘到右上角、挡住页头的
  // 「取消 / 新建会话」）。isError=true 时用红色警示样式。
  function showExportHint(text, isError = false) {
    const hint = $("#exportHint");
    if (!hint) return;
    hint.textContent = text;
    hint.classList.toggle("warn", !!isError);
    hint.style.display = "block";
    if (exportHintTimer) clearTimeout(exportHintTimer);
    exportHintTimer = setTimeout(() => {
      exportHintTimer = null;
      if (!alive()) return;
      const el = $("#exportHint");
      if (el) el.style.display = "none";
    }, 15000);
  }
  function hideExportHint() {
    if (exportHintTimer) { clearTimeout(exportHintTimer); exportHintTimer = null; }
    const hint = $("#exportHint");
    if (hint) hint.style.display = "none";
  }

  // 底部栏可见性（与主界面一致）：
  // - 没有快照 → 不显示「快照」按钮
  // - 没有隐藏会话 → 不显示「显示隐藏对话」
  // - 导出功能开启 → 「导出会话」按钮常驻
  // - 三者都没有 → 整条底栏都不显示
  function updateThreadsFooter() {
    const hiddenCnt = threads.filter(t => hiddenSet.has(t.thread_id)).length;
    const hasSnap = snapshots.length > 0;
    const zone = $("#showHiddenZone");
    if (hiddenCnt > 0) {
      $("#showHiddenChk").checked = localStorage.getItem(showKey) === "1";
      $("#showHiddenLabel").textContent = t("显示隐藏对话") + `（${hiddenCnt}）`;
      zone.style.display = "flex";
      zone.style.borderLeft = (hasSnap || exportOn) ? "" : "none";
    } else {
      zone.style.display = "none";
    }
    // 快照按钮上显示现有快照数量（与「显示隐藏对话」一致）
    $("#snapshotLabel").textContent = t("快照") + (snapshots.length ? `（${snapshots.length}）` : "");
    $("#snapshotHandle").style.display = hasSnap ? "" : "none";
    if (!hasSnap) $("#snapshotPanel").style.display = "none";
    const exportWrap = $("#exportZoneWrap");
    if (exportWrap) {
      exportWrap.style.display = exportOn ? "" : "none";
      exportWrap.style.borderLeft = hasSnap ? "" : "none";
    }
    const exportZone = $("#exportZone");
    if (exportZone) {
      exportZone.classList.toggle("on", exportSelecting);
      exportZone.disabled = exportBusy;
      $("#exportZoneLabel").textContent = exportSelecting ? exportButtonLabel() : t("导出会话");
    }
    const cancelBtn = $("#cancelExportBtn");
    if (cancelBtn) {
      cancelBtn.style.display = exportSelecting ? "" : "none";
      cancelBtn.disabled = exportBusy;
    }
    // 导出选择期间「新建会话」置灰：避免选到一半跳走 / 误建会话
    const newThreadBtn = $("#newThreadBtn");
    if (newThreadBtn) newThreadBtn.disabled = exportSelecting || exportBusy;
    $("#snapshotDrawer").style.display = (hasSnap || hiddenCnt > 0 || exportOn) ? "" : "none";
  }

  // 复用已加载的 threads，仅原地重绘列表，避免整页 flash /「加载中」闪屏
  function threadStateOf(tid) {
    return (sessionSnapshot.sessions || []).find(
      (s) => s.agent_id === agentId && s.thread_id === tid
    ) || null;
  }

  function threadStateHtml(info) {
    if (!info) return "";
    return runStateTagHtml(info.status === "completed" ? "done" : "running");
  }

  // 运行状态变化要原地重绘；浏览器颜色变化改由 browser-occupied 事件直接触发，
  // 不再把 browsers 塞进这个签名（否则又会依赖 2 秒轮询）。
  function threadStatusSignature() {
    const sessions = (sessionSnapshot.sessions || [])
      .filter(s => s.agent_id === agentId)
      .map(s => [s.thread_id, s.status, s.accepted])
      .sort((a, b) => String(a[0]).localeCompare(String(b[0])));
    return JSON.stringify(sessions);
  }

  function drawThreadsBox() {
    const showNow = localStorage.getItem(showKey) === "1";
    const vis = showNow ? threads : threads.filter(t => {
      const info = threadStateOf(t.thread_id);
      return !hiddenSet.has(t.thread_id) || isSessionPending(info);
    });
    const hiddenCnt = threads.filter(t => hiddenSet.has(t.thread_id)).length;
    updateThreadsFooter();
    if (!vis.length) {
      const msg = hiddenCnt ? t("所有会话均已隐藏") : t("暂无会话");
      $("#threadsBox").innerHTML = `<div class="empty"><div class="big">🧵</div>${msg}<br/><br/><button class="btn primary" id="nt2">+ ${t("新建会话")}</button></div>`;
      const n = $("#nt2"); if (n) n.onclick = () => createNewThread(() => threads);
    } else {
      $("#threadsBox").innerHTML = `
        <div style="background:var(--surface);border-radius:var(--radius);overflow:hidden;box-shadow:var(--shadow);">
          ${vis.map(th => {
            const hidden = hiddenSet.has(th.thread_id);
            const cpText = th.checkpoints ? `${th.checkpoints} checkpoints` : t("未发送消息");
            const info = threadStateOf(th.thread_id);
            const locked = !!info;
            const lockTitle = locked ? t("该会话正在运行或等待验收，暂时不能隐藏或删除") : "";
            const browserTheme = browserThemeOf(agentId, th.thread_id);
            const browserTitle = browserTheme ? t("该会话的浏览器已打开（每个会话使用独立浏览器实例）") : "";
            const browserBorder = browserTheme
              ? browserColorNorm(browserTheme.border_color, BROWSER_COLOR_DEFAULT.border_color)
              : "";
            // 左边条与圆点用第二种颜色（字体主题色），浅底仍用边框主色；
            // 太亮的第二色先自动压暗（否则浅底上几乎看不见）；
            // 极旧的 profile 没有 text_color 时回退主色（同样走一遍压暗）。
            const browserAccent = browserTheme
              ? browserColorAccent(browserTheme.text_color || browserBorder)
              : "";
            const browserStyle = browserTheme
              ? `--thread-browser-color:${browserBorder};--thread-browser-accent:${browserAccent};--thread-browser-tint:${browserColorTint(browserBorder, 0.07)};--thread-browser-tint-hover:${browserColorTint(browserBorder, 0.14)};`
              : "";
            // 导出选择模式：最左边出现选择框，点整行即勾选/取消；隐藏与删除按钮先收起，
            // 避免在「挑要导出的会话」时误删/误隐藏（本视图的状态，离开即复位）。
            const picked = exportSelecting && exportSelected.has(th.thread_id);
            const checkHtml = exportSelecting
              ? `<span class="export-check${picked ? " on" : ""}" role="checkbox" aria-checked="${picked ? "true" : "false"}">✓</span>`
              : "";
            // ID145：显示名由后端返回（display_name），实际名称（thread_id）只在悬停提示里出现。
            const dispName = String(th.display_name || th.thread_id);
            const actualTitle = dispName === th.thread_id
              ? ""
              : ` title="${esc(t("实际名称：{name}").replace("{name}", th.thread_id))}"`;
            // 重命名按钮：黑框黑字白底，位置在「隐藏」左边（进阶设置里可整体隐藏）。
            // 重命名只改显示名（后端会话元数据）、不碰 thread_id/历史，故运行中/待验收时也允许。
            const renameHtml = (!exportSelecting && renameBtnOn)
              ? `<button class="btn card-btn card-btn-rename small" data-rename="${esc(th.thread_id)}" title="${t("修改会话的显示名称（不会改动后端会话名与历史）")}">${t("重命名")}</button>`
              : "";
            const actionsHtml = exportSelecting ? "" : `
              ${renameHtml}
              <button class="btn card-btn card-btn-hide small" data-hide="${esc(th.thread_id)}" ${locked ? "disabled" : ""} title="${lockTitle}">${hidden ? t("取消隐藏") : t("隐藏")}</button>
              <button class="btn card-btn card-btn-danger small" data-del="${esc(th.thread_id)}" ${locked ? "disabled" : ""} title="${lockTitle}">${t("删除")}</button>`;
            return `
            <div class="thread-row ${hidden ? "thread-hidden" : ""}${browserTheme ? " thread-browser-open" : ""}${exportSelecting ? " export-selecting" : ""}${picked ? " export-picked" : ""}" data-tid="${esc(th.thread_id)}"${browserTheme ? ` data-browser-open="1" data-browser-border="${browserBorder}" data-browser-accent="${browserAccent}"` : ""}${browserStyle ? ` style="${browserStyle}"` : ""}>
              ${checkHtml}
              ${browserTheme ? `<span class="thread-browser-dot" role="img" title="${esc(browserTitle)}" aria-label="${esc(browserTitle)}"></span>` : ""}
              <span class="tid"${actualTitle}>${esc(dispName)}</span>
              ${threadStateHtml(info)}
              <span class="meta"><small>${esc(cpText)}</small><small>${esc(th.last_updated || "")}</small>${hidden ? `<small class="hidden-tag">${t("已隐藏")}</small>` : ""}</span>
              ${actionsHtml}
            </div>`;
          }).join("")}
        </div>`;

      $$("#threadsBox .thread-row").forEach(row => {
        const tid = row.dataset.tid;
        row.onclick = () => {
          if (exportSelecting) { toggleExportPick(tid); return; }
          goChat(agentId, agentName, tid);
        };
        const delBtn = row.querySelector("[data-del]");
        const hideBtn = row.querySelector("[data-hide]");
        const renameBtn = row.querySelector("[data-rename]");
        if (delBtn && !delBtn.disabled) delBtn.onclick = (e) => { e.stopPropagation(); deleteThread(tid); };
        if (renameBtn) renameBtn.onclick = (e) => {
          e.stopPropagation();
          const rowThread = threads.find((t) => t.thread_id === tid) || { thread_id: tid };
          openThreadRenameModal(agentId, tid, String(rowThread.display_name || tid), (savedName) => {
            rowThread.display_name = savedName;
            if (alive()) drawThreadsBox();
          });
        };
        if (hideBtn && !hideBtn.disabled) hideBtn.onclick = (e) => {
          e.stopPropagation();
          if (hiddenSet.has(tid)) hiddenSet.delete(tid);
          else hiddenSet.add(tid);
          localStorage.setItem(hiddenKey, JSON.stringify([...hiddenSet]));
          drawThreadsBox();
        };
      });
    }
  }
  if (!alive()) return;
  drawThreadsBox();
  // 浏览器占用变化（打开 / 关闭 / 弃养 / 领养）→ 只重绘列表；不参与 2 秒会话轮询。
  window.addEventListener("browser-occupied", () => {
    if (alive()) drawThreadsBox();
  }, { signal: browserAbort.signal });
  // 正在运行 / 完工状态来自后端会话中枢；只在状态签名变化时原地重绘，避免闪烁。
  let lastThreadStatusSig = threadStatusSignature();
  // 进入页面时那次 /api/sessions 回来后再补一次重绘（列表已经在上面画好了）。
  sessionsReady.then(() => {
    if (!alive()) return;
    const sig = threadStatusSignature();
    if (sig !== lastThreadStatusSig) {
      lastThreadStatusSig = sig;
      drawThreadsBox();
    }
  }).catch(() => {});
  const timerId = setInterval(async () => {
    if (!alive()) {
      clearInterval(timerId);
      if (threadsStatusTimer === timerId) threadsStatusTimer = null;
      return;
    }
    await refreshSessions();
    if (!alive()) return;
    const sig = threadStatusSignature();
    if (sig !== lastThreadStatusSig) {
      lastThreadStatusSig = sig;
      drawThreadsBox();
    }
  }, 2000);
  threadsStatusTimer = timerId;

  $("#showHiddenChk").onchange = (e) => { localStorage.setItem(showKey, e.target.checked ? "1" : "0"); drawThreadsBox(); };
  $("#showHiddenZone").onclick = (e) => {
    e.preventDefault();
    const chk = $("#showHiddenChk");
    chk.checked = !chk.checked;
    chk.dispatchEvent(new Event("change"));
  };

  // ── 导出会话（本页局部状态：离开本页再进来就回到普通界面）──────────────
  async function doExportSession() {
    const threadIds = [...exportSelected];
    if (!threadIds.length) {
      // 没选会话的提示也走同一个气泡（不再飘到右上角挡住页头按钮）
      showExportHint(t("请先选择要导出的会话"), true);
      return;
    }
    exportBusy = true;
    updateThreadsFooter();
    try {
      const res = await api("/api/session-export", {
        method: "POST",
        body: JSON.stringify({
          agent_id: agentId,
          thread_ids: threadIds,
          title: t("选择会话导出位置"),
        }),
      });
      if (res.canceled) { toast(t("已取消导出")); return; }
      let msg = t("已导出 {n} 个会话").replace("{n}", String((res.sessions || []).length));
      if (res.skipped && res.skipped.length) {
        msg += t("（{m} 个空会话已跳过）").replace("{m}", String(res.skipped.length));
      }
      toast(t("已导出到：{path}").replace("{path}", res.path));
      toast(msg);
      exportSelecting = false;
      exportSelected.clear();
      hideExportHint();
    } catch (e) {
      toast(e.message, true);
    } finally {
      exportBusy = false;
      if (alive()) drawThreadsBox();
    }
  }
  $("#exportZone").onclick = () => {
    if (exportBusy) return;
    if (!exportSelecting) {
      exportSelecting = true;
      exportSelected.clear();
      drawThreadsBox();
      // 需求：提示导出的会话含模型 API key，建议开启加密（只在未开启时提示一次）。
      // 提示贴在「确定导出」按钮上方，不占用页面右上角的提示通道。
      getSettings()
        .then((st) => {
          if (st.export_session_encrypt !== true && alive()) {
            showExportHint(t("导出的会话会包含模型 API key；若文件会离开本机，建议在系统设置里开启「导出会话加密」"));
          }
        })
        .catch(() => {});
      return;
    }
    doExportSession();
  };
  $("#cancelExportBtn").onclick = () => {
    if (exportBusy) return;
    exportSelecting = false;
    exportSelected.clear();
    hideExportHint();
    drawThreadsBox();
  };

  // ── 快照抽屉 ─────────────────────────────
  const snapPanel = $("#snapshotPanel");
  const snapListEl = $("#snapshotList");
  async function loadSnapshots() {
    snapListEl.innerHTML = `<div class="muted">${t("加载中…")}</div>`;
    let snaps;
    try { snaps = await api(`/api/agents/${encodeURIComponent(agentId)}/snapshots`); }
    catch (e) { snapListEl.innerHTML = `<div class="empty">${esc(e.message)}</div>`; return; }
    if (!alive()) return;
    snapshots = snaps;
    updateThreadsFooter();
    if (!snaps.length) {
      snapListEl.innerHTML = `<div class="muted" style="padding:12px;">${t("暂无快照")}</div>`;
      return;
    }
    snapListEl.innerHTML = snaps.map(s => `
      <div class="snapshot-row" data-sid="${esc(s.id)}">
        <div class="snapshot-info">
          <span class="snapshot-name">${esc(s.name || s.thread_id)}</span>
          <span class="snapshot-meta">${esc(s.created_at)} · ${s.total_messages} ${t("条消息")}</span>
        </div>
        <button class="btn card-btn card-btn-hide small" data-snap-rename="${esc(s.id)}">${t("重命名")}</button>
        <button class="btn card-btn card-btn-danger small" data-snap-del="${esc(s.id)}">${t("删除")}</button>
      </div>`).join("");

    $$("#snapshotList .snapshot-row").forEach(row => {
      const sid = row.dataset.sid;
      const snap = snaps.find(x => x.id === sid) || { id: sid };
      row.onclick = (e) => { if (e.target.closest("button")) return; goSnapshot(agentId, agentName, sid); };
      row.querySelector("[data-snap-rename]").onclick = (e) => {
        e.stopPropagation();
        openSnapshotRenameModal(agentId, snap, () => loadSnapshots());
      };
      row.querySelector("[data-snap-del]").onclick = async (e) => {
        e.stopPropagation();
        if (!confirm(`${t("确定删除快照")}「${sid}」？${t("此操作不可撤销。")}`)) return;
        try {
          await api(`/api/agents/${encodeURIComponent(agentId)}/snapshots/${encodeURIComponent(sid)}`, { method: "DELETE" });
          toast(t("已删除"));
          loadSnapshots();
        } catch (err) { toast(err.message, true); }
      };
    });
  }
  $("#snapshotHandle").onclick = () => {
    const open = snapPanel.style.display !== "none";
    snapPanel.style.display = open ? "none" : "";
    if (!open) loadSnapshots();
  };
  $("#snapshotClose").onclick = () => { snapPanel.style.display = "none"; };
}

/* ── 新建会话：名称输入浮层 + 命名冲突浮层 ─────────────────────────────
   需求：
   · 新建会话填的是「实际名称」（后端 thread 名），显示名称随后自动跟值一致；
   · 同一 multi-agent 下显示名称 / 实际名称都不可重复，冲突时只讲「为什么冲突」，不再附带通用规则；
   · 冲突浮层两个按钮：「取消」（白底黑字）回到会话列表、「重试」（蓝底白字）关掉冲突浮层、
     退回到名称输入浮层（名字留在输入框里）；
   · 全程不用浏览器原生 prompt（原生弹窗会带上「127.0.0.1:8000」这种来源前缀，很莫名其妙）。 */

/** 名称输入浮层：返回去除首尾空白的名称；用户取消返回 null。 */
function askThreadName(prefill) {
  return new Promise((resolve) => {
    const mask = document.createElement("div");
    mask.className = "modal-mask";
    mask.innerHTML = `
      <div class="modal" style="width:520px;" data-modal-key="threadCreate">
        <h3>➕ ${t("新建会话")}</h3>
        <div class="field full">
          <label>${t("会话实际名称")}</label>
          <input id="threadNameInput" type="text" maxlength="80" spellcheck="false" value="${esc(prefill || "")}">
          <span class="hint">${t("创建后会以同名显示在会话列表里；之后可用「重命名」修改显示名称，实际名称与历史数据不会被改动。")}</span>
        </div>
        <div class="modal-actions">
          <button class="btn" id="threadNameCancel">${t("取消")}</button>
          <button class="btn primary" id="threadNameOk">${t("创建")}</button>
        </div>
      </div>`;
    document.body.appendChild(mask);
    const input = mask.querySelector("#threadNameInput");
    let closed = false;
    const done = (value) => {
      if (closed) return;
      closed = true;
      mask.remove();
      resolve(value);
    };
    const submit = () => {
      const name = String(input.value || "").trim();
      if (!name) { toast(t("会话名称不能为空"), true); return; }
      done(name);
    };
    mask.querySelector("#threadNameCancel").onclick = () => done(null);
    mask.querySelector("#threadNameOk").onclick = submit;
    mask.addEventListener("click", (e) => { if (e.target === mask) done(null); });
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") { e.preventDefault(); submit(); }
      else if (e.key === "Escape") { e.preventDefault(); done(null); }
    });
    // 重试回来时把光标放到末尾（便于改一两个字符），首次打开则全选占位内容
    requestAnimationFrame(() => {
      try {
        input.focus();
        if (prefill) input.setSelectionRange(input.value.length, input.value.length);
        else input.select();
      } catch (e) { /* ignore */ }
    });
  });
}

/** 命名冲突浮层：只展示冲突原因。返回 "retry"（回到名称输入浮层）或 "cancel"（回到会话列表）。 */
function askThreadNameConflict(reasonText) {
  return new Promise((resolve) => {
    const mask = document.createElement("div");
    mask.className = "modal-mask";
    mask.innerHTML = `
      <div class="modal" style="width:520px;" data-modal-key="threadNameConflict">
        <h3>⚠️ ${t("命名冲突")}</h3>
        <div class="modal-body">${esc(reasonText)}</div>
        <div class="modal-actions">
          <button class="btn" id="threadConflictCancel">${t("取消")}</button>
          <button class="btn primary" id="threadConflictRetry">${t("重试")}</button>
        </div>
      </div>`;
    document.body.appendChild(mask);
    let closed = false;
    const done = (value) => {
      if (closed) return;
      closed = true;
      mask.remove();
      resolve(value);
    };
    mask.querySelector("#threadConflictCancel").onclick = () => done("cancel");
    mask.querySelector("#threadConflictRetry").onclick = () => done("retry");
    // 点浮层外的遮罩按「取消」处理（等价于回到会话列表）
    mask.addEventListener("click", (e) => { if (e.target === mask) done("cancel"); });
  });
}

/** 新建会话。
 *  填入的是「实际名称」（后端 thread 名），初始显示名就等于实际名（后端元数据）；
 *  冲突时弹「命名冲突」浮层：取消 → 回会话列表；重试 → 回到名称输入浮层。
 *  getThreads：可选的取线程列表函数（会话列表视图里传自己已加载的列表，省一次请求）。 */
async function createNewThread(getThreads) {
  let prefill = "";
  for (;;) {
    const tid = await askThreadName(prefill);
    if (!tid) return;               // 取消：留在会话列表界面
    let threads = (typeof getThreads === "function") ? getThreads() : null;
    if (!Array.isArray(threads)) {
      try {
        threads = await api(`/api/agents/${encodeURIComponent(S.agentId)}/threads`);
        rememberThreadDisplayNames(S.agentId, threads);
      }
      catch (e) { toast(e.message, true); return; }
    }
    const conflict = threadCreateConflict(S.agentId, tid, threads);
    if (conflict) {
      prefill = tid;                // 重试时把刚才的名字留在输入框里，便于改一两个字符
      const choice = await askThreadNameConflict(conflict);
      if (choice !== "retry") return;
      continue;                     // 重试：关掉冲突浮层，退回名称输入浮层
    }
    // 先在后端登记会话，确保即使不发消息，退出后也仍在会话列表中
    try {
      await api(`/api/agents/${encodeURIComponent(S.agentId)}/threads`, {
        method: "POST",
        body: JSON.stringify({ thread_id: tid }),
      });
    } catch (e) {
      const detail = e.code === "thread_name_conflict" ? threadCreateConflictDetail(tid, e.data) : "";
      toast(detail || e.message, true);
      return;
    }
    // 新建会话没有自定义显示名：初始显示名就是实际名（后端返回的 display_name 同理）。
    rememberThreadDisplayName(S.agentId, tid, tid);
    goChat(S.agentId, S.agentName, tid);
    return;
  }
}
async function deleteThread(tid) {
  const disp = threadDisplayName(S.agentId, tid);
  const label = disp === tid ? tid : `${disp}（${t("实际名称")}：${tid}）`;
  if (!confirm(`${t("确定删除会话")}「${label}」？${t("此操作不可撤销。")}`)) return;
  try {
    await api(`/api/agents/${encodeURIComponent(S.agentId)}/threads/${encodeURIComponent(tid)}`, { method: "DELETE" });
    // 后端删除 thread_meta 行就会释放它占用的显示名；这里只清页面缓存。
    forgetThreadDisplayName(S.agentId, tid);
    toast(t("已删除"));
    renderThreadsView();
  }
  catch (e) { toast(e.message, true); }
}

/* ── 会话重命名弹窗（ID145）─────────────────────────────────────
   只改显示名（后端 thread_meta.display_name），实际名称（thread_id）与历史数据一律不动。
   冲突判定以后端返回为准（409 带 code/data）；说明直接显示在输入框下方，避免 toast 一闪而过。
   保存后通过 after(savedName) 让调用方更新它持有的 threads 列表并原地重绘。 */
function openThreadRenameModal(agentId, threadId, currentDisplay, after) {
  const mask = document.createElement("div");
  mask.className = "modal-mask";
  mask.innerHTML = `
    <div class="modal" style="width:520px;" data-modal-key="threadRename">
      <h3>✏️ ${t("重命名会话")}</h3>
      <div class="field full">
        <label>${t("会话显示名称")}</label>
        <input id="threadRenameInput" type="text" maxlength="80" spellcheck="false" value="${esc(currentDisplay)}">
        <span class="hint">${t("实际名称（后端会话名）：")}<code>${esc(threadId)}</code></span>
        <span class="hint">${t("重命名只改显示名称，不会改动会话历史与后端 thread 名。")}</span>
        <div class="err-hint" id="threadRenameErr" style="display:none;"></div>
      </div>
      <div class="modal-actions">
        <button class="btn" id="threadRenameCancel">${t("取消")}</button>
        <button class="btn primary" id="threadRenameSave">${t("保存")}</button>
      </div>
    </div>`;
  document.body.appendChild(mask);

  const input = mask.querySelector("#threadRenameInput");
  const errEl = mask.querySelector("#threadRenameErr");
  const showErr = (text) => {
    errEl.textContent = text;
    errEl.style.display = text ? "" : "none";
  };
  let closed = false;
  const close = () => { if (closed) return; closed = true; mask.remove(); };

  mask.querySelector("#threadRenameCancel").onclick = close;
  mask.addEventListener("click", (e) => { if (e.target === mask) close(); });

  let saving = false;
  const save = async () => {
    if (saving) return;
    const name = (input.value || "").trim();
    if (!name) { showErr(t("会话显示名称不能为空")); return; }
    if (name === currentDisplay) { close(); return; }
    saving = true;
    const saveBtn = mask.querySelector("#threadRenameSave");
    if (saveBtn) saveBtn.disabled = true;
    try {
      const res = await api(
        `/api/agents/${encodeURIComponent(agentId)}/threads/${encodeURIComponent(threadId)}/rename`,
        { method: "POST", body: JSON.stringify({ display_name: name }) }
      );
      const finalName = String((res && res.display_name) || name);
      rememberThreadDisplayName(agentId, threadId, finalName);
      close();
      toast(t("已重命名"));
      if (after) after(finalName);
    } catch (e) {
      let msg = e.message;
      if (e.code === "display_name_conflict" && e.data) {
        msg = t("命名冲突：显示名称「{name}」已经被另一个会话占用（那个会话的实际名称是「{act}」）。")
          .replace("{name}", name)
          .replace("{act}", String(e.data.actual_name || ""));
      }
      showErr(msg);
    } finally {
      saving = false;
      if (saveBtn) saveBtn.disabled = false;
    }
  };
  mask.querySelector("#threadRenameSave").onclick = save;
  input.addEventListener("input", () => showErr(""));
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter") { e.preventDefault(); save(); }
    else if (e.key === "Escape") { e.preventDefault(); close(); }
  });
  requestAnimationFrame(() => { try { input.focus(); input.select(); } catch (e) { /* ignore */ } });
}

/* ================= 视图4：聊天 ================= */
const PHASE_TEMPLATES = {
  thinking: "{actor} 思考中",
  answering: "{actor} 回答中",
  tool_edit: "{actor} 编辑工具调取指令",
  delegate: "{actor} 给子 agent 发布任务",
  tool_wait: "{actor} 等待工具执行完毕",
};

/* 状态栏固定宽度基准：当前语言下「主 agent 五个阶段文案 + loading/waiting」里最宽的一条。
   宽度按真实 DOM 量测（含状态点与间距），中英文、主列/分屏字号变化后自动失效重算。
   固定宽度让右侧按钮栏不会因为播报文案长短变化而重新折行；空闲时也保留这段宽度。 */
const STATUS_BENCHMARK_MODES = [...Object.keys(PHASE_TEMPLATES), "loading", "waiting"];
const statusWidthCache = new Map();

function statusLabelText(mode, actor) {
  if (PHASE_TEMPLATES[mode]) {
    return t(PHASE_TEMPLATES[mode]).replace("{actor}", actor || t("主 agent"));
  }
  if (mode === "loading") return t("加载Embedding模型中");
  if (mode === "waiting") return t("等待确认…");
  return "";
}

function measureStatusLabel(ind, mode, label) {
  const parent = (ind && ind.parentElement) || document.body || document.documentElement;
  const measure = document.createElement("span");
  measure.className = "status-indicator " + mode;
  measure.setAttribute("aria-hidden", "true");
  measure.style.position = "fixed";
  measure.style.left = "-99999px";
  measure.style.top = "0";
  measure.style.visibility = "hidden";
  measure.style.pointerEvents = "none";
  measure.style.width = "auto";
  measure.style.maxWidth = "none";
  measure.style.whiteSpace = "nowrap";
  measure.style.zIndex = "-1";
  const dot = document.createElement("span");
  dot.className = "status-dot " + mode;
  const text = document.createElement("span");
  text.className = "status-label";
  text.textContent = label;
  measure.appendChild(dot);
  measure.appendChild(text);
  parent.appendChild(measure);
  const width = measure.getBoundingClientRect().width;
  measure.remove();
  return width;
}

function statusBenchmarkWidth(ind) {
  const cs = getComputedStyle(ind);
  const pcs = ind.parentElement ? getComputedStyle(ind.parentElement) : null;
  const key = [
    lang,
    cs.fontSize,
    cs.fontFamily,
    cs.fontStyle,
    cs.letterSpacing,
    pcs ? pcs.fontWeight : "",
  ].join("\u0001");
  const cached = statusWidthCache.get(key);
  if (cached != null) return cached;
  const mainActor = t("主 agent");
  let max = 0;
  STATUS_BENCHMARK_MODES.forEach((mode) => {
    max = Math.max(max, measureStatusLabel(ind, mode, statusLabelText(mode, mainActor)));
  });
  if (!(max > 0)) return 0;  // 不在布局中（隐藏/尚未挂载）时先不缓存
  const width = Math.ceil(max) + 2;  // 亚像素余量，避免主 agent 文案因取整触发滚动
  statusWidthCache.set(key, width);
  return width;
}

function ensureStatusResizeObserver(ind) {
  if (!ind || typeof ResizeObserver === "undefined" || ind._statusResizeObserver) return;
  const ro = new ResizeObserver(() => syncStatusIndicatorOverflow(ind));
  ro.observe(ind);
  ind._statusResizeObserver = ro;
}

function applyStatusIndicatorWidth(ind) {
  if (!ind) return;
  const width = statusBenchmarkWidth(ind);
  if (width > 0) ind.style.setProperty("--status-indicator-width", width + "px");
  ensureStatusResizeObserver(ind);
}

function clearStatusDuplicateLabels(track) {
  if (!track) return;
  track.querySelectorAll(".status-label").forEach((el, i) => { if (i > 0) el.remove(); });
}

/* 文本实际宽度超过固定视口时，复制一份文本并启用循环平移；否则保持静态。
   窗口/分栏宽度变化由 ResizeObserver 触发重算（例如极窄窗口下基准宽度被 max-width 夹小）。 */
function syncStatusIndicatorOverflow(ind) {
  if (!ind) return;
  const viewport = ind.querySelector(".status-text-viewport");
  const track = ind.querySelector(".status-text-track");
  const first = track && track.querySelector(".status-label");
  if (!viewport || !track || !first) {
    ind.classList.remove("is-scrolling");
    ind.removeAttribute("title");
    if (track) clearStatusDuplicateLabels(track);
    return;
  }
  const avail = viewport.clientWidth;
  if (!avail) return;  // 尚未参与布局，等首次有宽度时再由 ResizeObserver 同步
  const labelWidth = first.getBoundingClientRect().width;
  const overflow = labelWidth > avail + 0.5;
  clearStatusDuplicateLabels(track);
  if (!overflow) {
    ind.classList.remove("is-scrolling");
    ind.removeAttribute("title");
    track.style.removeProperty("--status-shift-ms");
    track.style.removeProperty("--status-scroll-x");
    return;
  }
  const gapRaw = getComputedStyle(track).columnGap || getComputedStyle(track).gap;
  const gap = parseFloat(gapRaw) || 0;
  const clone = first.cloneNode(true);
  clone.setAttribute("aria-hidden", "true");
  track.appendChild(clone);
  ind.title = first.textContent;
  track.style.setProperty("--status-shift-ms",
    Math.round(Math.max(2400, Math.min(14000, ((labelWidth + gap) / 40) * 1000))) + "ms");
  track.style.setProperty("--status-scroll-x", (-(labelWidth + gap)).toFixed(2) + "px");
  ind.classList.add("is-scrolling");
}

function disconnectStatusResizeObservers() {
  ["#statusInd", "#refStatusInd"].forEach((sel) => {
    const ind = $(sel);
    if (!ind) return;
    try { if (ind._statusResizeObserver) ind._statusResizeObserver.disconnect(); } catch (e) { /* ignore */ }
    ind._statusResizeObserver = null;
  });
}

function setStatusIndicatorEl(ind, mode, actor) {
  if (!ind) return;
  applyStatusIndicatorWidth(ind);
  const label = statusLabelText(mode, actor);
  if (ind._statusRenderedMode === mode && ind._statusRenderedLabel === label) {
    syncStatusIndicatorOverflow(ind);
    return;
  }
  ind._statusRenderedMode = mode;
  ind._statusRenderedLabel = label;
  if (!label) {
    ind.className = "status-indicator";
    ind.removeAttribute("title");
    ind.replaceChildren();
    ind.classList.remove("is-scrolling");
    return;
  }
  ind.className = "status-indicator " + mode;
  const dot = document.createElement("span");
  dot.className = "status-dot " + mode;
  const viewport = document.createElement("span");
  viewport.className = "status-text-viewport";
  const track = document.createElement("span");
  track.className = "status-text-track";
  const labelEl = document.createElement("span");
  labelEl.className = "status-label";
  labelEl.textContent = label;
  track.appendChild(labelEl);
  viewport.appendChild(track);
  ind.replaceChildren(dot, viewport);
  syncStatusIndicatorOverflow(ind);
}
function setStatusIndicator(mode, actor) {
  statusMode = mode;
  const ind = $("#statusInd");
  if (!ind) return;
  setStatusIndicatorEl(ind, mode, actor);
}

/* ================= 消息目录（可缩放抽屉） =================
   需求：目录面板从「消息目录」按钮下方弹出；开启「消息列表可缩放」后，
   可拖动左边缘调宽度（右缘固定对齐按钮），消息超过三条时可拖动下边缘调高度。
   宽度下限＝默认宽度（只允许拖大，拖大后再拖小也不会小于默认宽度）；
   高度下限＝完整三行，但实际内容不足时按内容高度显示、下方不留空白。
   尺寸以「占视口的比例」记忆（localStorage，经 ui_prefs_bridge 落盘），
   窗口缩放时按比例还原。拖动提示用贴在边缘的极细淡线，
   不复用浮层系统的角把手，尽量低调、不抢视觉。 */
const MSG_DRAWER_GEOM_KEY = "msg-drawer-geom";
const MSG_DRAWER_W = 300;          // 默认宽度，也是宽度下限
const MSG_DRAWER_H = 360;          // 未拖动过时的默认最大高度
const MSG_DRAWER_GAP = 8;          // 面板与按钮的垂直间距
const MSG_DRAWER_MARGIN = 8;       // 与视口边缘的最小距离
const MSG_DRAWER_MIN_ROWS = 3;     // 高度下限：至少完整显示三行

function loadMsgDrawerGeom(key, side) {
  const raw = loadJsonPref(key || MSG_DRAWER_GEOM_KEY, null);
  if (!raw || typeof raw !== "object") return null;
  if (!side) return (typeof raw.rw === "number" || typeof raw.rh === "number") ? raw : null;
  const v = raw[side];
  return (v && typeof v === "object") ? v : null;
}
function saveMsgDrawerGeom(geom, key, side) {
  if (!side) { saveJsonPref(key || MSG_DRAWER_GEOM_KEY, geom); return; }
  const map = loadJsonPref(key || MSG_DRAWER_GEOM_KEY, {});
  map[side] = geom;
  saveJsonPref(key || MSG_DRAWER_GEOM_KEY, map);
}
function msgDrawerResizableEnabled() {
  return !(settingsCache && settingsCache.msg_drawer_resizable === false);
}
/* 消息目录里每条用户消息是否多行显示（默认开启）。开启时保留原始分行 + 长行软换行，
   最多显示 msgDrawerMaxLines() 行，超出部分在最后一行末尾省略。 */
function msgDrawerMultilineEnabled() {
  return !(settingsCache && settingsCache.msg_drawer_multiline === false);
}
function msgDrawerMaxLines() {
  const n = parseInt(settingsCache && settingsCache.msg_drawer_max_lines, 10);
  return (Number.isFinite(n) && n >= 1) ? Math.min(20, n) : 3;
}
/* 「消息目录」里展开的小标题（该条用户消息之后 AI 回复中的最高一级标题）是否居中显示。
   默认跟随「消息目录单条多行显示」：多行开启 → 左对齐（与多行条目的左对齐风格一致），
   多行关闭 → 居中（与单行摘要的居中风格一致）。用户在进阶设置里显式勾选 / 取消后
   settingsCache.msg_drawer_sub_center 变成布尔值，不再跟随。 */
function msgDrawerSubCenterEnabled() {
  const v = settingsCache ? settingsCache.msg_drawer_sub_center : null;
  if (typeof v === "boolean") return v;
  return !msgDrawerMultilineEnabled();
}
function closeMsgDrawer(panel) {
  if (!panel) return;
  if (typeof panel._msgDrawerDispose === "function") panel._msgDrawerDispose();
  panel.remove();
}
/* 目录项对齐：能完整显示时沿用居中的观感；需要省略号时长项撑满（左对齐）。
   小标题（可展开的子项）的居中由「消息目录小标题居中显示」设置控制，默认跟随多行开关。
   宽度变化（拖动左缘 / 窗口缩放）或展开子项后都要重新判断。 */
function syncMsgDrawerLabelAlign(panel) {
  if (!panel) return;
  panel.querySelectorAll(".msg-drawer-item").forEach((item) => {
    // 多行显示时始终左对齐（行数由 -webkit-line-clamp 控制，不再做「单行能否放下」的居中判断）
    if (item.classList.contains("msg-drawer-item--multiline")) {
      item.classList.remove("msg-drawer-item-center");
      return;
    }
    const label = item.querySelector(".msg-drawer-label");
    if (!label) return;
    const overflow = label.scrollWidth > label.clientWidth + 1;
    item.classList.toggle("msg-drawer-item-center", !overflow);
  });
  const centerSubs = msgDrawerSubCenterEnabled();
  panel.querySelectorAll(".msg-drawer-sub-item").forEach((el) => {
    // 关闭居中时一律左对齐（不必量宽度，折叠中的子项也要清掉残留的居中类）
    if (!centerSubs) { el.classList.remove("msg-drawer-sub-item-center"); return; }
    // 折叠中的子项没有布局盒，量不到宽度，等展开时再判断
    if (el.offsetParent === null) return;
    el.classList.toggle("msg-drawer-sub-item-center", el.scrollWidth <= el.clientWidth + 1);
  });
}
function setupMsgDrawerResize(panel, btn, opts = {}) {
  const vw = () => document.documentElement.clientWidth;
  const vh = () => document.documentElement.clientHeight;
  const M = MSG_DRAWER_MARGIN;
  const clamp = (v, lo, hi) => Math.min(Math.max(v, lo), Math.max(lo, hi));
  // 分屏时：面板属于某一列，宽度按「占该列宽度比例」落盘，且左右都不许越出该列。
  const boundsEl = opts.boundsEl || null;
  const geomKey = opts.geomKey || MSG_DRAWER_GEOM_KEY;
  const sideName = opts.side || null;
  const boundsLeft = () => boundsEl ? boundsEl.getBoundingClientRect().left : 0;
  const baseW = () => boundsEl ? Math.max(1, boundsEl.clientWidth || 1) : vw();
  // 三行下限按真实条目高度计算（含条目内边距），再加上面板内边距与边框
  const itemH = (() => {
    const it = panel.querySelector(".msg-drawer-item");
    const h = it ? it.getBoundingClientRect().height : 0;
    return h > 0 ? h : 35;
  })();
  const MIN_H = Math.max(88, Math.round(itemH * MSG_DRAWER_MIN_ROWS + 14));
  // 右边缘始终对齐「消息目录」按钮右缘（窗口缩放时重新计算），只允许拖左边缘改宽度
  const anchorRight = () => {
    const br = btn.getBoundingClientRect();
    const lo = boundsLeft() + M + 1;
    return clamp(Math.round(br.right), lo, vw() - M);
  };
  const anchorTop = () => {
    const br = btn.getBoundingClientRect();
    return clamp(Math.round(br.bottom + MSG_DRAWER_GAP), M, vh() - MIN_H - M);
  };

  let cur = null;          // { left, top, w, logicalH }；logicalH 是拖动/落盘高度，可大于实际内容
  let naturalH = 1;        // 内容实际自然高度（含内边距/边框），视觉高度不超过它
  let baseVW = baseW(), baseVH = vh();
  const stored = loadMsgDrawerGeom(geomKey, sideName);
  // 只有消息条数超过三条（四条及以上）才启用下边缘拖拽与蓝线提示；
  // 三条及以下时高度就是内容高度，拖拽不会产生任何视觉变化，因此不显示相关提示。
  const itemCount = panel.querySelectorAll(".msg-drawer-item").length;
  const canResizeHeight = itemCount > MSG_DRAWER_MIN_ROWS;

  const maxWAtRight = (right) => Math.max(1, right - boundsLeft() - M);
  const minWAtRight = (right) => Math.min(MSG_DRAWER_W, maxWAtRight(right));
  const maxHAt = (top) => Math.max(1, vh() - top - M);

  // 临时把高度设为 auto 量出内容真实高度，再恢复原来的高度与滚动位置。
  // 内容少时必须按内容高度显示，浮层下方不留空白。
  function measureNatural() {
    const st = panel.scrollTop;
    const prevH = panel.style.height;
    const prevMax = panel.style.maxHeight;
    panel.style.maxHeight = "none";
    panel.style.height = "auto";
    const h = panel.getBoundingClientRect().height;
    panel.style.height = prevH;
    panel.style.maxHeight = prevMax;
    panel.scrollTop = st;
    return Math.max(1, Math.round(h));
  }
  const visualH = () => {
    // 不启用高度拖拽时（消息三条及以下），高度就是内容高度（受视口限制），
    // 不套用上一次落盘的高度，避免出现没有任何手段能消除的滚动条。
    const cap = canResizeHeight ? cur.logicalH : maxHAt(cur.top);
    return Math.max(1, Math.min(naturalH, cap, maxHAt(cur.top)));
  };

  let dragline = null;
  if (canResizeHeight) {
    dragline = document.createElement("div");
    dragline.className = "msg-drawer-dragline";
    dragline.style.display = "none";
    document.body.appendChild(dragline);
  }
  function updateDragline(y) {
    if (!dragline) return;
    const r = panel.getBoundingClientRect();
    dragline.style.display = "block";
    dragline.style.left = Math.round(r.left) + "px";
    dragline.style.width = Math.round(r.width) + "px";
    dragline.style.top = Math.round(clamp(y, 0, vh() - 2)) + "px";
  }
  function hideDragline() {
    if (dragline) dragline.style.display = "none";
  }

  const grips = {};
  function syncGrips() {
    const r = panel.getBoundingClientRect();
    if (!r.width) return;
    grips.left.style.left = Math.round(r.left - 4) + "px";
    grips.left.style.top = Math.round(r.top) + "px";
    grips.left.style.height = Math.round(r.height) + "px";
    if (grips.bottom) {
      grips.bottom.style.left = Math.round(r.left) + "px";
      grips.bottom.style.top = Math.round(r.bottom - 4) + "px";
      grips.bottom.style.width = Math.round(r.width) + "px";
    }
  }
  function apply() {
    panel.style.position = "fixed";
    panel.style.left = Math.round(cur.left) + "px";
    panel.style.top = Math.round(cur.top) + "px";
    panel.style.right = "auto";
    panel.style.width = Math.round(cur.w) + "px";
    panel.style.height = Math.round(visualH()) + "px";
    panel.style.maxHeight = "none";
    syncGrips();
    syncMsgDrawerLabelAlign(panel);
  }
  // 右缘固定：按按钮右缘重新钳制宽度与左边缘
  function fit() {
    const right = anchorRight();
    cur.w = clamp(Math.round(cur.w), minWAtRight(right), maxWAtRight(right));
    cur.left = right - cur.w;
    cur.top = Math.min(cur.top, Math.max(M, vh() - MIN_H - M));
    cur.logicalH = Math.max(MIN_H, Math.min(cur.logicalH, maxHAt(cur.top)));
  }
  const startDrag = (ev, side) => {
    if (ev.button != null && ev.button !== 0) return;
    ev.preventDefault();
    ev.stopPropagation();
    const start = { left: cur.left, top: cur.top, w: cur.w };
    const sx = ev.clientX, sy = ev.clientY;
    const onMove = (e2) => {
      if (side === "left") {
        const right = start.left + start.w;
        const left = clamp(start.left + (e2.clientX - sx), boundsLeft() + M, right - minWAtRight(right));
        cur.left = left;
        cur.w = right - left;
      } else {
        // 高度直接按「光标离面板顶部的距离」映射（最低三行）：
        // · 蓝线贴在光标上，不再从上次落盘高度开始，避免内容不足时甩到很下面；
        // · 内容只有一行时，光标可以从一行拖到三行这段平时到不了的区间，
        //   但落盘高度仍从三行起步（clamp 到 MIN_H）。
        const cursorY = clamp(e2.clientY, start.top, vh() - M);
        cur.top = start.top;
        cur.logicalH = clamp(cursorY - start.top, MIN_H, maxHAt(start.top));
        updateDragline(cursorY);
      }
      apply();
    };
    const onUp = () => {
      document.removeEventListener("pointermove", onMove);
      document.removeEventListener("pointerup", onUp);
      document.removeEventListener("pointercancel", onUp);
      document.body.classList.remove("msg-drawer-resizing", "msg-drawer-resizing-left", "msg-drawer-resizing-bottom");
      hideDragline();
      syncGrips();
      saveMsgDrawerGeom({
        rw: cur.w / baseW(),
        rh: cur.logicalH / vh(),
      }, geomKey, sideName);
    };
    document.addEventListener("pointermove", onMove);
    document.addEventListener("pointerup", onUp);
    document.addEventListener("pointercancel", onUp);
    document.body.classList.add("msg-drawer-resizing", `msg-drawer-resizing-${side}`);
    if (side === "bottom") updateDragline(clamp(sy, start.top, vh() - M));
  };
  const gripSides = canResizeHeight ? ["left", "bottom"] : ["left"];
  gripSides.forEach((side) => {
    const g = document.createElement("div");
    g.className = `msg-drawer-grip msg-drawer-grip-${side}`;
    g.title = side === "bottom" ? t("拖动调整高度") : t("拖动调整宽度");
    g.addEventListener("pointerdown", (ev) => startDrag(ev, side));
    document.body.appendChild(g);
    grips[side] = g;
  });

  // 先按「右缘对齐按钮」把宽度定下来，再量内容自然高度
  const top = anchorTop();
  const right0 = anchorRight();
  const width0 = (() => {
    const maxW = maxWAtRight(right0);
    if (stored && typeof stored.rw === "number" && stored.rw > 0) {
      return clamp(Math.round(stored.rw * baseW()), minWAtRight(right0), maxW);
    }
    return Math.min(MSG_DRAWER_W, maxW);
  })();
  panel.style.width = Math.round(width0) + "px";
  panel.style.height = "auto";
  panel.style.maxHeight = "none";
  naturalH = measureNatural();

  let logicalH;
  if (stored && typeof stored.rh === "number" && stored.rh > 0) {
    // 记忆的是「拖动落盘高度」，可以大于实际内容；显示时仍按内容高度收缩
    logicalH = clamp(Math.round(stored.rh * vh()), MIN_H, maxHAt(top));
  } else {
    // 未拖动过：沿用旧观感（内容自适应，最多 360px）；拖动下限仍是三行
    logicalH = clamp(Math.max(naturalH, MIN_H), MIN_H, Math.min(MSG_DRAWER_H, maxHAt(top)));
  }
  cur = { left: right0 - width0, top, w: width0, logicalH };
  fit();
  apply();

  // 展开/收起标题子项后内容高度会变：让面板跟着收缩/增高（最多到落盘高度，下方不留空白）
  panel._msgDrawerRefreshHeight = () => {
    naturalH = measureNatural();
    apply();
  };

  const onResize = () => {
    if (!panel.isConnected) return;
    const nvw = baseW(), nvh = vh();
    const rw = cur.w / baseVW;
    const rh = cur.logicalH / baseVH;
    cur.top = anchorTop();
    naturalH = measureNatural();
    cur.w = Math.round(rw * nvw);
    cur.logicalH = Math.round(rh * nvh);
    fit();
    apply();
    baseVW = nvw;
    baseVH = nvh;
  };
  // 面板挂 body 后不再随按钮移动：点面板/按钮/拖拽热区以外的地方（含其它按钮）就收起，
  // 避免顶栏折行或切换操作后面板停在旧位置。
  const onDocPointerDown = (ev) => {
    const tgt = ev.target;
    if (!tgt || panel.contains(tgt) || btn.contains(tgt)) return;
    if (tgt.closest && tgt.closest(".msg-drawer-grip")) return;
    closeMsgDrawer(panel);
  };
  window.addEventListener("resize", onResize);
  document.addEventListener("pointerdown", onDocPointerDown, true);
  panel._msgDrawerDispose = () => {
    window.removeEventListener("resize", onResize);
    document.removeEventListener("pointerdown", onDocPointerDown, true);
    Object.keys(grips).forEach((k) => grips[k].remove());
    if (dragline) dragline.remove();
    delete panel._msgDrawerRefreshHeight;
  };
}

function toggleMsgDrawer(e, opts = {}) {
  // 分屏下左右两列各有一个「消息目录」按钮，面板也按列区分：
  // 点本列的按钮只切换本列的面板，不能把另一列的面板当成自己的开关。
  const side = opts.side || "";
  const panels = $$(".msg-drawer-panel");
  const mine = panels.find((p) => (p.dataset.side || "") === side);
  if (mine) { closeMsgDrawer(mine); return; }
  // 同一时刻只保留一个消息目录面板（单会话原有行为），另一列已打开的先收起。
  panels.forEach((p) => closeMsgDrawer(p));
  const btn = e.currentTarget;
  // 分屏时：只读本列的历史 DOM / 只在本列范围内弹层；单会话保持原来的全局行为。
  const rootEl = opts.rootEl || document;
  const historyEl = opts.historyEl || $("#historyMd");
  const boundsEl = opts.boundsEl || null;
  const panel = document.createElement("div");
  panel.className = "msg-drawer-panel";
  panel.dataset.side = side;
  const blocks = historyEl ? $$(".user-msg-block", historyEl) : [];
  const aiBlocks = historyEl ? $$(".ai-msg-block", historyEl) : [];
  if (!blocks.length) {
    panel.innerHTML = `<div class="muted" style="padding:8px;">${t("暂无用户消息")}</div>`;
  } else {
    // 每个 AI 回复块归属到它前面的那个用户消息
    const aiOwner = new Array(aiBlocks.length).fill(-1);
    let ui = -1;
    aiBlocks.forEach((ai, k) => {
      while (ui + 1 < blocks.length && (blocks[ui + 1].compareDocumentPosition(ai) & Node.DOCUMENT_POSITION_FOLLOWING)) ui++;
      aiOwner[k] = ui;
    });

    const headingMap = {};
    const multi = msgDrawerMultilineEnabled();
    const maxLines = msgDrawerMaxLines();
    const items = blocks.map((b, i) => {
      // 单行模式读 data-summary（后端已把换行折成空格）；多行模式优先读
      // data-user-text（原文、保留换行；历史渲染写在 blockquote 上，流式写在块上）。
      // 都没有时（例如编辑模式块）回退到消息框文本，并排除记忆附着按钮/面板。
      const quoteEl = b.querySelector(".user-msg-quote");
      let raw = (multi && (b.dataset.userText || (quoteEl && quoteEl.dataset.userText)))
        || b.dataset.summary || "";
      if (!raw) {
        const q = quoteEl;
        if (q) {
          const clone = q.cloneNode(true);
          clone.querySelectorAll(".mem-attach-btn, .mem-attach-panel").forEach((n) => n.remove());
          // 流式回显用 <br> 表示换行；多行模式还原成换行，单行模式折成空格。
          clone.querySelectorAll("br").forEach((n) => n.replaceWith(multi ? "\n" : " "));
          raw = clone.textContent || "";
        }
      }
      // 单行模式：整段压成一行，交给 CSS 省略号（抽屉拖宽后自然显示更多）。
      // 多行模式：保留原有分行结构，但先去掉完全空行（连续 \n 合成一个），
      // 行数与省略号由 CSS -webkit-line-clamp 控制。
      // 只有空格的消息压缩后为空，但目录项必须保留（显示为空白条目）。
      const label = msgDirectoryItemLabel(raw, multi, t("（空消息）"));

      const headings = [];
      aiBlocks.forEach((ai, k) => {
        if (aiOwner[k] !== i) return;
        // 排除思考过程（.reasoning-body）里的标题：那只是 LLM 的规划，不应混进消息目录
        ai.querySelectorAll("h1, h2, h3, h4, h5, h6").forEach(h => { if (!h.closest(".reasoning-body")) headings.push(h); });
      });
      let topLevel = 0;
      headings.forEach(h => {
        const lv = parseInt(h.tagName.slice(1), 10);
        if (!topLevel || lv < topLevel) topLevel = lv;
      });
      const topHeadings = topLevel ? headings.filter(h => parseInt(h.tagName.slice(1), 10) === topLevel) : [];
      if (topHeadings.length) headingMap[i] = topHeadings;
      return { i, label, expandable: topHeadings.length > 0 };
    });

    panel.innerHTML = items.map(({ i, label, expandable }) => {
      const caret = expandable
        ? `<span class="msg-drawer-caret" data-caret="${i}">▸</span>`
        : `<span class="msg-drawer-caret msg-drawer-caret-empty"></span>`;
      // 多行模式：最多 N 行，超出部分由 -webkit-line-clamp 在最后一行末尾加省略号
      const labelCls = multi ? "msg-drawer-label msg-drawer-label--multiline" : "msg-drawer-label";
      const labelStyle = multi ? ` style="-webkit-line-clamp:${maxLines};"` : "";
      const labelHtml = `<span class="${labelCls}"${labelStyle}>${renderUserMsgText(label, true)}</span>`;
      const subHtml = expandable
        ? `<div class="msg-drawer-sub" data-sub="${i}" style="display:none;">${headingMap[i].map((h, j) => {
            const txt = (h.innerText || "").replace(/\s+/g, " ").trim();
            return `<div class="msg-drawer-sub-item" data-i="${i}" data-h="${j}">${esc(txt)}</div>`;
          }).join("")}</div>`
        : "";
      const itemCls = multi ? "msg-drawer-item msg-drawer-item--multiline" : "msg-drawer-item";
      return `<div class="${itemCls}" data-i="${i}">${caret}${labelHtml}</div>${subHtml}`;
    }).join("");

    panel.addEventListener("click", (ev) => {
      ev.stopPropagation();
      const caret = ev.target.closest(".msg-drawer-caret");
      if (caret && caret.dataset.caret != null) {
        const sub = panel.querySelector(`.msg-drawer-sub[data-sub="${caret.dataset.caret}"]`);
        if (sub) {
          const open = sub.style.display !== "none";
          sub.style.display = open ? "none" : "";
          caret.textContent = open ? "▸" : "▾";
          // 展开/收起会改变内容实际高度：让面板按内容收缩/增高（不超过落盘高度）
          if (typeof panel._msgDrawerRefreshHeight === "function") panel._msgDrawerRefreshHeight();
          syncMsgDrawerLabelAlign(panel);
        }
        return;
      }
      const subItem = ev.target.closest(".msg-drawer-sub-item");
      if (subItem) {
        const el = headingMap[+subItem.dataset.i]?.[+subItem.dataset.h];
        if (el) el.scrollIntoView({ behavior: "smooth", block: "start" });
        closeMsgDrawer(panel);
        return;
      }
      const item = ev.target.closest(".msg-drawer-item");
      if (item) {
        const el = blocks[+item.dataset.i];
        if (el) el.scrollIntoView({ behavior: "smooth", block: "start" });
        closeMsgDrawer(panel);
      }
    });
  }
  // 开关关闭：保持原行为（绝对定位挂在按钮内、固定 300px、内容自适应）。
  // 开关开启：改为 fixed 挂到 body，由专用几何逻辑支持左/下两边拖拽与记忆。
  if (!msgDrawerResizableEnabled()) {
    const margin = 8;
    // 分屏：分裂栏有 overflow:hidden，挂在按钮内部会被裁掉；改挂到本列容器上，
    // 用绝对定位贴在该按钮下方，并保证整块面板都夹在本列宽度/高度之内。
    if (boundsEl) {
      boundsEl.appendChild(panel);
      const col = boundsEl.getBoundingClientRect();
      const br = btn.getBoundingClientRect();
      const topInCol = Math.round(br.bottom + 4 - col.top);
      panel.style.position = "absolute";
      panel.style.left = "auto";
      panel.style.right = Math.round(col.right - br.right) + "px";
      panel.style.top = Math.max(0, topInCol) + "px";
      panel.style.maxWidth = Math.max(120, Math.round(col.width - margin * 2)) + "px";
      panel.style.maxHeight = Math.max(120, Math.round(col.height - Math.max(0, topInCol) - margin)) + "px";
      syncMsgDrawerLabelAlign(panel);
      return;
    }
    btn.appendChild(panel);
    const maxW = Math.max(120, Math.round(window.innerWidth - margin * 2));
    panel.style.maxWidth = Math.min(300, maxW) + "px";
    const br = btn.getBoundingClientRect();
    const pr = panel.getBoundingClientRect();
    if (pr.left < margin) {
      panel.style.right = "auto";
      panel.style.left = `${margin - br.left}px`;
    } else if (pr.right > window.innerWidth - margin) {
      panel.style.left = "auto";
      panel.style.right = `${br.right - (window.innerWidth - margin)}px`;
    }
    syncMsgDrawerLabelAlign(panel);
    return;
  }
  panel.classList.add("msg-drawer-floating");
  if (boundsEl) panel.style.maxWidth = Math.max(120, Math.round(boundsEl.clientWidth - MSG_DRAWER_MARGIN * 2)) + "px";
  document.body.appendChild(panel);
  setupMsgDrawerResize(panel, btn, {
    geomKey: opts.geomKey || MSG_DRAWER_GEOM_KEY,
    side: opts.side || null,
    boundsEl,
  });
  syncMsgDrawerLabelAlign(panel);
}

/* ================= 未发送消息缓存（draft） ================= */
// 每个 multi-agent 一条、后端落盘。输入时防抖保存；退出会话 / 关闭浏览器 / 退出托盘程序时兜底落盘。
const DRAFT_DEBOUNCE_MS = 400;
let draftFlushFn = null; // 当前聊天视图的「立即落盘」函数，供卸载 / 退出视图时调用
let draftMemCache = {};  // 会话内内存缓存，避免频繁请求、并规避「落盘后立即读取」的竞态

function draftSyncAll() {
  return !(settingsCache && settingsCache.cross_agent_draft_flow === false);
}
// 后端始终按 per-agent 落盘；这里只是会话内缓存：跨 agent 流转时清空其它条目，强制回后端取同步值
function draftCacheStore(agentId, text) {
  if (draftSyncAll()) draftMemCache = {};
  draftMemCache[agentId] = text;
}
async function saveDraft(agentId, text) {
  draftCacheStore(agentId, text);
  try {
    await api(`/api/drafts/${encodeURIComponent(agentId)}`, {
      method: "PUT",
      body: JSON.stringify({ text, sync_all: draftSyncAll() }),
    });
  } catch (e) { /* 缓存写入失败不应阻断交互 */ }
}
function saveDraftKeepalive(agentId, text) {
  draftCacheStore(agentId, text);
  try {
    fetch(`/api/drafts/${encodeURIComponent(agentId)}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text, sync_all: draftSyncAll() }),
      keepalive: true,
    });
  } catch (e) {}
}
function flushCurrentDraft() {
  try { if (draftFlushFn) draftFlushFn(); } catch (e) {}
}
function flushAllViewState() {
  flushCurrentDraft();
  flushChatScrollAnchors();
}
window.addEventListener("beforeunload", flushAllViewState);
window.addEventListener("pagehide", flushAllViewState);
window.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden") flushAllViewState(); });

/* ---------- 失败/中断「回填原发送信息」气泡的挂起项 ----------
   ID91 起一次运行会活过当前视图：`send()` 里 `await openChatWs()` 的续体可能在
   「另一个（新渲染出来的）视图」里执行。若把待回填文本放在 renderChatView 的闭包里，
   旧闭包 showFailBubble 显示的是新视图的气泡元素，而新视图按钮的 onclick 读的是
   新闭包里的 null —— 点 ✓ 会静默无效（真机故障：气泡弹出但回填不生效）。
   因此挂起项必须放模块级，并按「所属会话」绑定；取元素一律现查 DOM。 */
let pendingFailMsg = null; // { agentId, threadId, text, resendSafe }

function showFailBubble(msg, scope, opts) {
  const text = msg == null ? "" : String(msg);
  const agentId = scope ? scope.agentId : S.agentId;
  const threadId = scope ? scope.threadId : S.threadId;
  // resendSafe：后端只读确认过「checkpoint 尾部就是这条还没被回复的用户消息」。
  // 只有这时才显示「可以直接原样重发、程序会自动去重」的补充说明，避免给出错误保证。
  const resendSafe = !!(opts && opts.resendSafe);
  // 没有可回填的正文（例如只发了注入内容）：不要弹一个点了没反应的 ✓。
  if (!text.trim()) { hideFailBubble(); return; }
  pendingFailMsg = { agentId, threadId, text, resendSafe };
  const b = $("#failBubble");
  // 当前不在「出事的那条会话」里（切到了别的会话 / 别的视图）：先留着，
  // 等用户重新进入该会话时由 renderChatView 补显。
  if (!b || S.view !== "chat" || S.agentId !== agentId || S.threadId !== threadId) return;
  const note = $("#failBubbleNote");
  if (note) note.classList.toggle("show", resendSafe);
  const pane = $("#inputPane");
  b.style.bottom = (pane ? pane.offsetHeight + 10 : 160) + "px";
  b.style.display = "flex";
}

function hideFailBubble() {
  const b = $("#failBubble");
  if (b) b.style.display = "none";
  pendingFailMsg = null;
}

/* ═════════════════ 历史消息编辑模式（共享：会话 / 快照） ═════════════════
   会话页与快照页共用同一套编辑模式 UI 与交互（进入/退出、绿色行 hover、原始 md
   编辑窗口、确认/撤销、提交确认、写入中徽标、失败横幅、成功气泡 + 粒子、滚动锚点）。
   唯一差别由 createHistoryEditor 的 opts 提供：
     · fetchMessages：原始消息从哪来（会话走 /messages；快照读快照 JSON）
     · submitEdit：一条替换消息怎么写回（会话跑图；快照只改 JSON 文件）
     · reload：提交后如何重拉历史（会话拉 /history；快照重读快照 JSON）
   这样两侧行为严格同源，不会出现「改了一边忘另一边」的漂移。 */

function splitEditableSegments(rawText) {
  const lines = String(rawText == null ? "" : rawText).replace(/\r\n?/g, "\n").split("\n");
  const segs = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    const t = line.replace(/^\s+/, "");
    const fence = /^(`{3,}|~{3,})/.exec(line);
    if (fence) {
      const ch = fence[1][0];
      const len = fence[1].length;
      const closeRe = new RegExp("^\\s*" + (ch === "`" ? "`" : "~") + "{" + len + ",}\\s*$");
      let j = i + 1;
      while (j < lines.length && !closeRe.test(lines[j])) j++;
      const end = j < lines.length ? j + 1 : lines.length;
      segs.push(lines.slice(i, end).join("\n"));
      i = end;
      continue;
    }
    // 展示公式 $$...$$ / \[...\]（可能跨多行）
    const isDollar = t.startsWith("$$");
    const isBracket = t.length >= 2 && t.charCodeAt(0) === 92 && t[1] === "[";
    if (isDollar || isBracket) {
      const inlineClosed = isDollar ? t.indexOf("$$", 2) !== -1 : t.indexOf("\\]", 2) !== -1;
      if (inlineClosed) { segs.push(line); i++; continue; }
      let j = i + 1;
      while (j < lines.length) {
        const lj = lines[j];
        const hasClose = isDollar ? lj.indexOf("$$") !== -1 : lj.replace(/\s+$/, "").endsWith("\\]");
        j++;
        if (hasClose) break;
      }
      segs.push(lines.slice(i, j).join("\n"));
      i = j;
      continue;
    }
    // 表格：连续以 | 开头的行
    if (/^\s*\|/.test(line)) {
      let j = i;
      while (j < lines.length && /^\s*\|/.test(lines[j])) j++;
      segs.push(lines.slice(i, j).join("\n"));
      i = j;
      continue;
    }
    segs.push(line);
    i++;
  }
  return segs;
}

function editableLinesHTML(rawText, field, blockIndex, toolCallIndex, msgIndice) {
  const segs = splitEditableSegments(rawText);
  return segs.map((seg, pi) => {
    const b64 = utf8ToB64(seg);
    const inner = seg ? renderMd(seg) : "&nbsp;";
    return `<div class="edit-line" data-msg="${msgIndice}" data-field="${field}" data-block="${blockIndex == null ? "" : blockIndex}" data-toolcall="${toolCallIndex == null ? "" : toolCallIndex}" data-para="${pi}" data-raw-b64="${b64}">${inner}</div>`;
  }).join("");
}

function aiTokStr(msg) {
  // 只拼接确实存在的用量项；全都没有时返回空串（调用方不渲染 <sub>，
  // 避免历史消息显示成 "↑? ↓?" 这种像出错、用户又无从处理的占位）。
  const um = msg.usage_metadata || {};
  const cache = (um.input_token_details && um.input_token_details.cache_read) || 0;
  let s = "";
  if (um.input_tokens != null) s += `↑${um.input_tokens}`;
  if (um.output_tokens != null) s += `${s ? " " : ""}↓${um.output_tokens}`;
  if (cache) s += `  💾cache:${cache}`;
  return s;
}

function renderEditableMessage(msg, settings) {
  const allTypes = !!settings.edit_all_message_types;
  const idx = msg.msg_indice;
  const idn = chatIdentity();
  if (msg.type === "HumanMessage") {
    const raw = String(msg.content ?? "");
    const body = allTypes
      ? editableLinesHTML(raw, "human_content", null, null, idx)
      : esc(raw).replace(/\n/g, "<br>");
    return `<div class="user-msg-block" data-msg-indice="${idx}"><div class="user-msg-head">${esc(idn.userIcon)} <strong>${esc(idn.userName)}</strong></div><blockquote class="user-msg-quote">${body}</blockquote></div>`;
  }
  if (msg.type === "AIMessage") {
    let html = `<div class="ai-msg-block" data-msg-indice="${idx}">`;
    const tok = aiTokStr(msg);
    html += `<strong>${esc(idn.assistantIcon)} ${esc(idn.assistantName)}</strong>${tok ? `  <sub>${tok}</sub>` : ""}`;
    const content = msg.content;
    if (Array.isArray(content)) {
      content.forEach((blk, bi) => {
        if (!blk) return;
        if (blk.type === "reasoning") {
          const open = settings.reasoning_expanded !== false ? " open" : "";
          const r = String(blk.reasoning ?? "");
          // 思考过程始终渲染（公式/加粗/标题）；是否可点击编辑仍由「所有类型可编辑」开关决定。
          const inner = allTypes
            ? editableLinesHTML(r, "reasoning", bi, null, idx)
            : renderMd(r);
          html += `<details class="reasoning-block"${open}><summary>${esc(idn.reasoningIcon)} ${t("思考过程")}</summary><div class="reasoning-body reasoning-md">${inner}</div></details>`;
        } else if (blk.type === "text") {
          html += editableLinesHTML(String(blk.text ?? ""), "text", bi, null, idx);
        }
      });
    } else if (typeof content === "string") {
      html += editableLinesHTML(content, "text", null, null, idx);
    }
    if (msg.tool_calls && msg.tool_calls.length) {
      msg.tool_calls.forEach((tc, ti) => {
        const open = settings.tool_call_expanded ? " open" : "";
        const argsJson = JSON.stringify(tc.args || {}, null, 2);
        const body = allTypes
          ? editableLinesHTML(argsJson, "tool_call_args", null, ti, idx)
          : renderMd("```json\n" + argsJson + "\n```");
        html += `<details${open}><summary>🔧 \`${esc(tc.name || "?")}\`</summary>${body}</details>`;
      });
    }
    html += `</div>`;
    return html;
  }
  if (msg.type === "ToolMessage") {
    const name = msg.name || "unknown_tool";
    let c = msg.content;
    if (Array.isArray(c)) c = c.filter(b => b && b.type === "text").map(b => b.text).join("\n\n");
    const raw = String(c ?? "");
    const lineCount = raw.split("\n").length;
    const open = settings.tool_result_expanded ? " open" : "";
    const body = allTypes
      ? editableLinesHTML(raw, "tool_content", null, null, idx)
      : `<div class="tool-result-body">${esc(raw).replace(/\r\n/g, "\n").replace(/\n/g, "<br>")}</div>`;
    return `<details class="tool-msg-block"${open} data-msg-indice="${idx}"><summary>✅ ${t("工具结果")}: \`${esc(name)}\` (${lineCount} ${t("行")})</summary>${body}</details>`;
  }
  return "";
}

function computeEditableMessages(messages, settings) {
  const msgs = messages || [];
  const allTime = !!settings.edit_any_history;
  const allTypes = !!settings.edit_all_message_types;
  const editableIdx = new Set();
  if (allTime) {
    msgs.forEach((m, i) => editableIdx.add(i));
  } else {
    let h = -1;
    msgs.forEach((m, i) => { if (m.type === "HumanMessage") h = i; });
    for (let i = h + 1; i < msgs.length; i++) editableIdx.add(i);
  }
  const editable = new Set();
  msgs.forEach((m, i) => {
    if (!editableIdx.has(i)) return;
    if (m.type === "AIMessage") editable.add(i);
    else if (allTypes && (m.type === "HumanMessage" || m.type === "ToolMessage")) editable.add(i);
  });
  return editable;
}

function applyParaEditsToText(rawText, paraEdits) {
  const segs = splitEditableSegments(rawText);
  paraEdits.forEach(pe => { segs[pe.paraIndex] = pe.newText; });
  return segs.join("\n");
}

function buildSubstituteMessage(original, itemEdits) {
  const clone = JSON.parse(JSON.stringify(original));
  const byField = {};
  itemEdits.forEach(e => {
    const fk = `${e.field}|${e.blockIndex}|${e.toolCallIndex}`;
    (byField[fk] = byField[fk] || []).push(e);
  });
  for (const fk of Object.keys(byField)) {
    const parts = fk.split("|");
    const field = parts[0];
    const bi = parts[1] === "" ? null : parts[1];
    const ti = parts[2] === "" ? null : parts[2];
    const paraEdits = byField[fk];
    if (field === "text" || field === "reasoning") {
      const blocks = Array.isArray(clone.content) ? clone.content : null;
      if (bi != null && blocks && blocks[bi]) {
        blocks[bi][field] = applyParaEditsToText(blocks[bi][field], paraEdits);
      } else if (field === "text" && !blocks && typeof clone.content === "string") {
        clone.content = applyParaEditsToText(clone.content, paraEdits);
      }
    } else if (field === "tool_call_args") {
      const tc = clone.tool_calls && clone.tool_calls[ti];
      if (tc) {
        const jsonStr = JSON.stringify(tc.args || {}, null, 2);
        const newJson = applyParaEditsToText(jsonStr, paraEdits);
        try { tc.args = JSON.parse(newJson); } catch (err) { /* 无效 JSON：保留原值 */ }
      }
    } else if (field === "tool_content" || field === "human_content") {
      let raw = clone.content;
      if (Array.isArray(raw)) raw = raw.filter(b => b && b.type === "text").map(b => b.text).join("\n\n");
      clone.content = applyParaEditsToText(String(raw), paraEdits);
    }
  }
  return clone;
}

function applyLineEdit(line, newText, edits) {
  const oldRaw = b64ToUtf8(line.dataset.rawB64 || "");
  if (newText === oldRaw) return null;
  line.innerHTML = newText ? renderMd(newText) : "&nbsp;";
  line.dataset.rawB64 = utf8ToB64(newText);
  const msgIndice = +line.dataset.msg;
  const field = line.dataset.field;
  const blockIndex = line.dataset.block === "" ? null : +line.dataset.block;
  const toolCallIndex = line.dataset.toolcall === "" ? null : +line.dataset.toolcall;
  const paraIndex = +line.dataset.para;
  const existing = edits.find(e =>
    e.msgIndice === msgIndice && e.field === field &&
    e.blockIndex === blockIndex && e.toolCallIndex === toolCallIndex &&
    e.paraIndex === paraIndex);
  if (existing) existing.newText = newText;
  else edits.push({ msgIndice, field, blockIndex, toolCallIndex, paraIndex, newText });
  // 返回本次改动的定位信息：自附着（A 附着 A）时左右两列共用同一套编辑缓存，
  // 调用方据此把同一条改动同步渲染到另一列。
  return { msgIndice, field, blockIndex, toolCallIndex, paraIndex, newText };
}

/* 把一条编辑缓存按定位信息渲染到某个历史根节点里的对应 .edit-line。
   用于自附着时「一边改了、另一边也立刻显示改后的样子」；只改该行内容，
   不整段重渲染，避免另一列滚动位置/折叠状态被打断。 */
function applyEditDescToDom(root, desc) {
  if (!root || !desc) return;
  const q = `.edit-line[data-msg="${desc.msgIndice}"]` +
    `[data-field="${desc.field}"]` +
    `[data-block="${desc.blockIndex == null ? "" : desc.blockIndex}"]` +
    `[data-toolcall="${desc.toolCallIndex == null ? "" : desc.toolCallIndex}"]` +
    `[data-para="${desc.paraIndex}"]`;
  const line = root.querySelector(q);
  if (!line) return;
  line.innerHTML = desc.newText ? renderMd(desc.newText) : "&nbsp;";
  line.dataset.rawB64 = utf8ToB64(desc.newText);
}

/* ---- 编辑模式滚动锚点：结构化文本锚点（message + 模块 + 标题 + 顶部行文本） ----
   进入/退出编辑模式会改变块内行高（编辑态把段落拆成 .edit-line、去掉 margin），
   只保留旧的像素 scrollTop 会让视口里的文字整体错位。这里记录：
     视口顶部第一行文本 + 它归属的 message(data-msg-indice) / 模块(reason/text/tool_calls)
     / 标题(##)，重渲染后在同一作用域内按文本搜索匹配该行，把它拉回原来的视口纵向位置。 */
function normAnchorText(s) {
  return String(s == null ? "" : s).replace(/\s+/g, "");
}

// 跳过「对锚点不可见」的文本：
// ① KaTeX 隐藏的 MathML（position:absolute+clip，getBoundingClientRect 恒为 (0,0)）；
// ② 折叠 <details> 里的内容——Chrome 对折叠内容仍会报告布局矩形（甚至超大），但它并不显示，
//    绝不能当锚点/匹配目标；<summary> 本身仍可见，故不跳过（只跳过非 summary 的折叠内容）。
function isAnchorHidden(node) {
  const pe = node.parentElement;
  if (!pe) return false;
  if (pe.closest(".katex-mathml")) return true;
  // 注入型 UI（导出按钮 / 记忆附着按钮 / 工具 content 按钮等）在编辑态会消失，不能当锚点。
  if (pe.closest(".export-html-row, .mem-attach-btn, .tool-content-btn, .mem-attach-panel, .tool-result-trunc")) return true;
  const closed = pe.closest("details:not([open])");
  if (closed) {
    const sum = pe.closest("summary");
    if (!(sum && sum.closest("details") === closed)) return true;
  }
  return false;
}

// 取某文字节点第一段有高度的行矩形。
function firstLineRect(node) {
  const range = document.createRange();
  range.selectNodeContents(node);
  const rects = range.getClientRects();
  for (let i = 0; i < rects.length; i++) {
    if (rects[i].height >= 0.5) return rects[i];
  }
  return null;
}

// 取某文字节点里第 i 个字符的矩形（用于定位「可见行的起始字符」）。
function charRectAt(node, i) {
  const len = node.data.length;
  if (len === 0) return null;
  const k = Math.min(Math.max(0, i), len - 1);
  const range = document.createRange();
  range.setStart(node, k);
  range.setEnd(node, Math.min(k + 1, len));
  const rects = range.getClientRects();
  return rects.length ? rects[0] : null;
}

// 二分找出「落在 top≈targetTop 那一行」的起始字符索引。
// 关键：顶部可见行常常是某个长段落（单个文字节点、软换行折成多行）的中间一行，
// 必须从这一行的起始字符开始截取；否则会把「整段开头」当成锚点、对齐到错误位置。
function lineStartOffset(node, targetTop) {
  const len = node.data.length;
  let lo = 0, hi = len;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    const r = charRectAt(node, mid);
    if (r && (r.top + r.height / 2) < targetTop) lo = mid + 1;
    else hi = mid;
  }
  return Math.max(0, Math.min(lo, len));
}

// 取 root 内 node 之后的下一个文字节点（文档顺序）。
// 用 currentNode 定位后只走一步；旧实现每次都从 root 重扫，在长会话里被
// collectLineText 的累积循环反复调用会放大成 O(k×节点数)。
function nextTextNodeWithin(root, node) {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, null);
  walker.currentNode = node;
  return walker.nextNode();
}

// 找到「视口顶部第一条可见文字行」：扫描文字节点的行矩形，取 top 最小的可见行。
function findTopVisibleLine(pane) {
  const pr = pane.getBoundingClientRect();
  const paneTop = pr.top, paneBottom = pr.bottom;
  // 只从「与视口相交的第一个消息块」开始扫：整篇历史可能有 4 万+ 文本节点，
  // 从文档开头全量扫描在长会话里要 30ms+（CPU 紧张时更久），而顶部行一定在
  // 视口附近这几个块里。块按文档顺序，完全在视口上方的块直接跳过。
  const blocks = pane.querySelectorAll("[data-msg-indice]");
  let best = null, bestTop = Infinity;
  for (let bi = 0; bi < blocks.length; bi++) {
    const block = blocks[bi];
    const br = block.getBoundingClientRect();
    if (br.bottom <= paneTop + 0.5) continue;   // 整块在视口上方
    if (best && br.top >= paneBottom) break;    // 已找到顶部行：后续块只会更靠下
    const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT, null);
    let n;
    while ((n = walker.nextNode())) {
      if (!n.data || !/\S/.test(n.data)) continue;
      if (isAnchorHidden(n)) continue;
      const pe = n.parentElement;
      if (pe) {
        const er = pe.getBoundingClientRect();
        if (er.bottom <= paneTop + 0.5) continue;   // 该节点整体在视口上方
        if (er.top >= paneBottom) {                 // 该节点整体在视口下方
          if (best) return best;                    // 已找到顶部可见行：其后的只会更靠下
          continue;
        }
      }
      const range = document.createRange();
      range.selectNodeContents(n);
      const rects = range.getClientRects();
      for (let i = 0; i < rects.length; i++) {
        const r = rects[i];
        if (r.height < 0.5) continue;
        if (r.bottom <= paneTop + 0.5) continue;
        if (r.top >= paneBottom) continue;
        if (r.top < bestTop) {
          // 与旧版一致：记录「最近的消息块」（防止将来出现嵌套 data-msg-indice）。
          const nb = (n.parentElement && n.parentElement.closest("[data-msg-indice]")) || block;
          bestTop = r.top;
          best = { node: n, rect: r, block: nb };
        }
      }
    }
  }
  return best;
}

// 判断节点属于哪个模块（重渲染后在同一模块内搜索）。
function moduleOf(node, block) {
  const pe = node.parentElement;
  if (pe && pe.closest(".reasoning-body")) return "reasoning";
  if (pe && pe.closest(".tool-result-wrap")) return "tool_result";
  if (block && block.matches && block.matches("details[data-msg-indice]")) return "tool_result";
  if (pe && pe.closest("details")) return "tool_call";
  if (block && block.classList && block.classList.contains("user-msg-block")) return "human";
  return "text";
}

function moduleSummaryOf(node) {
  const pe = node.parentElement;
  const d = pe && pe.closest("details");
  if (!d) return "";
  const s = d.querySelector("summary");
  return s ? normAnchorText(s.textContent) : "";
}

// 模块容器（用于定位标题作用域）。
function moduleContainer(node, block, module) {
  const pe = node.parentElement;
  if (module === "reasoning") return pe ? pe.closest(".reasoning-body") : null;
  if (module === "tool_result") return (pe && pe.closest(".tool-result-wrap")) || block;
  if (module === "tool_call") return pe ? pe.closest("details") : null;
  if (module === "human") return (pe && pe.closest(".user-msg-quote")) || block;
  return block;
}

// 捕获「顶部那一行」的文本：从**可见行起始字符**开始向后累积，遇到新的一行即止。
// 至少累积一小段，便于唯一匹配。命中公式时由调用方改用整个公式文本。
function collectLineText(pane, startNode, startRect) {
  const block = startNode.parentElement && startNode.parentElement.closest("[data-msg-indice]");
  const lineH = startRect.height || 20;
  const startOff = lineStartOffset(startNode, startRect.top);
  let text = isAnchorHidden(startNode) ? "" : startNode.data.slice(startOff);
  let node = startNode;
  // 只在本消息块内找下一个文字节点：跨块拼出的串在「块内搜索」时找不到，
  // 而且从 pane 全量重扫在长会话里每次要多走数万节点。
  const scanRoot = block || pane;
  while (normAnchorText(text).length < 64) {
    node = nextTextNodeWithin(scanRoot, node);
    if (!node) break;
    const nb = node.parentElement && node.parentElement.closest("[data-msg-indice]");
    if (!nb || nb !== block) break;   // 只在本消息块内累积，避免跨块拼出匹配不到的串
    const r = firstLineRect(node);
    if (r && r.top > startRect.top + lineH * 0.7 && normAnchorText(text).length >= 20) break;
    if (!isAnchorHidden(node)) text += node.data;
  }
  return normAnchorText(text);
}

// 捕获锚点：顶部行文本 + message + 模块 + 标题（+ 视口纵向位置）。
function captureMsgAnchor(pane) {
  pane = pane || $("#historyPane");
  if (!pane) return null;
  const pr = pane.getBoundingClientRect();
  if (pr.height < 8) return null;
  const found = findTopVisibleLine(pane);
  if (!found) {
    // 回退：消息块级
    const blocks = pane.querySelectorAll("[data-msg-indice]");
    for (const b of blocks) {
      const r = b.getBoundingClientRect();
      if (r.bottom > pr.top + 8) return { msgIndice: b.getAttribute("data-msg-indice"), beforeTop: r.top, offsetRatio: 0 };
    }
    return { scrollTop: pane.scrollTop };
  }
  const block = found.block;
  const module = moduleOf(found.node, block);
  const container = moduleContainer(found.node, block, module);

  // 标题作用域：容器内、位于该行之前、文本非空的最近一个标题（##）。
  let headingText = null;
  if (container) {
    const heads = container.querySelectorAll("h1, h2, h3, h4, h5, h6");
    let chosen = null;
    for (const h of heads) {
      if (module === "text" && (h.closest(".reasoning-body") || h.closest("details"))) continue;
      if (h.compareDocumentPosition(found.node) & Node.DOCUMENT_POSITION_FOLLOWING) chosen = h;
    }
    if (chosen) headingText = normAnchorText(chosen.textContent);
  }

  // 顶部行文本：命中公式时按整个公式捕获（`\[...\]` 源文多行、渲染成一行）。
  let lineText, beforeTop;
  const katexEl = found.node.parentElement && found.node.parentElement.closest(".katex");
  if (katexEl) {
    const html = katexEl.querySelector(".katex-html") || katexEl;
    lineText = normAnchorText(html.textContent || "");
    beforeTop = katexEl.getBoundingClientRect().top;
  } else {
    lineText = collectLineText(pane, found.node, found.rect);
    beforeTop = found.rect.top;
  }

  const blockRect = block.getBoundingClientRect();
  return {
    msgIndice: block.getAttribute("data-msg-indice"),
    module,
    headingText,
    lineText,
    beforeTop,
    containerSummary: (module === "tool_call" || module === "tool_result") ? moduleSummaryOf(found.node) : "",
    offsetRatio: (beforeTop - blockRect.top) / (blockRect.height || 1),
  };
}

// 在 root 内按「忽略所有空白」查找 needle，返回所有出现处的 Range。
function findRangesByText(root, needle) {
  const nNeedle = normAnchorText(needle);
  const out = [];
  if (!nNeedle) return out;
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, null);
  const nodes = [];
  let full = "", n;
  while ((n = walker.nextNode())) {
    if (isAnchorHidden(n)) continue;
    nodes.push({ node: n, start: full.length });
    full += n.data;
  }
  let norm = "";
  const map = [];
  for (let i = 0; i < full.length; i++) {
    if (/\s/.test(full[i])) continue;
    norm += full[i];
    map.push(i);
  }
  const locate = (idx) => {
    for (let k = nodes.length - 1; k >= 0; k--) {
      if (idx >= nodes[k].start) return { node: nodes[k].node, offset: Math.min(idx - nodes[k].start, nodes[k].node.data.length) };
    }
    return nodes.length ? { node: nodes[0].node, offset: 0 } : null;
  };
  let from = 0;
  while (true) {
    const j = norm.indexOf(nNeedle, from);
    if (j < 0) break;
    const s = locate(map[j]);
    const e = locate(map[j + nNeedle.length - 1] + 1);
    if (s && e) {
      const r = document.createRange();
      r.setStart(s.node, s.offset);
      r.setEnd(e.node, e.offset);
      out.push(r);
    }
    from = j + 1;
  }
  return out;
}

// 匹配是否落在锚点所记录的模块作用域内。
function matchesModule(node, block, anchor) {
  const pe = node.parentElement;
  if (!pe) return false;
  if (anchor.module === "reasoning") return !!pe.closest(".reasoning-body");
  if (anchor.module === "tool_result") return !!pe.closest(".tool-result-wrap") || !block.querySelector(".tool-result-wrap");
  if (anchor.module === "tool_call") {
    const d = pe.closest("details");
    if (!d || d === block) return false;
    if (!anchor.containerSummary) return true;
    const s = d.querySelector("summary");
    return !!(s && normAnchorText(s.textContent) === anchor.containerSummary);
  }
  if (anchor.module === "human") return !!pe.closest(".user-msg-quote");
  // text：排除思考块与工具 details
  return !pe.closest(".reasoning-body") && !pe.closest("details");
}

// 匹配是否位于锚点所记录的标题之后。
function afterAnchorHeading(block, range, anchor) {
  if (!anchor.headingText) return true;
  const heads = block.querySelectorAll("h1, h2, h3, h4, h5, h6");
  for (const h of heads) {
    if (normAnchorText(h.textContent) !== anchor.headingText) continue;
    if (h.compareDocumentPosition(range.startContainer) & Node.DOCUMENT_POSITION_FOLLOWING) return true;
  }
  return false;
}

// 把「锚点行上方、但仍探入视口」的可见文字行推回视口之上，
// 保证锚点行是视口显示的第一行（上方块间距/行高变化时的残余修正）。
function pushLinesAbove(pane, anchorTopViewport) {
  const pr = pane.getBoundingClientRect();
  // 只扫「与视口相交」的消息块：目标行必须 bottom > 视口顶，所以不可能在
  // 完全位于视口上方的块里；整篇历史 4 万+ 文本节点全扫一次要 ~80ms。
  const blocks = pane.querySelectorAll("[data-msg-indice]");
  let maxBottom = -Infinity;
  for (let bi = 0; bi < blocks.length; bi++) {
    const block = blocks[bi];
    const br = block.getBoundingClientRect();
    if (br.bottom <= pr.top + 0.5) continue;   // 整块在视口上方
    if (br.top >= pr.bottom) break;            // 整块在视口下方（块按文档顺序）
    const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT, null);
    let n;
    while ((n = walker.nextNode())) {
      if (!n.data || !/\S/.test(n.data)) continue;
      if (isAnchorHidden(n)) continue;
      const pe = n.parentElement;
      if (!pe) continue;
      const er = pe.getBoundingClientRect();
      if (er.bottom <= pr.top + 0.5) continue;
      if (er.top >= pr.bottom) continue;
      const range = document.createRange();
      range.selectNodeContents(n);
      const rects = range.getClientRects();
      for (let i = 0; i < rects.length; i++) {
        const r = rects[i];
        if (r.height < 0.5) continue;
        if (r.bottom <= pr.top + 0.5) continue;
        if (r.top >= pr.bottom) continue;
        if (r.top >= anchorTopViewport - 0.5) continue;   // 不是锚点行上方的行
        if (r.bottom > maxBottom) maxBottom = r.bottom;
      }
    }
  }
  if (maxBottom > pr.top + 0.5) pane.scrollTop += (maxBottom - pr.top);
}

// 回滚锚点：在同一 message / 模块 / 标题作用域内找到该行文本，拉回原视口位置。
function restoreMsgAnchor(anchor, pane) {
  if (!anchor) return;
  pane = pane || $("#historyPane");
  if (!pane) return;
  if (anchor.msgIndice == null) {
    if (anchor.scrollTop != null) pane.scrollTop = anchor.scrollTop;
    return;
  }
  const block = pane.querySelector(`[data-msg-indice="${anchor.msgIndice}"]`);
  if (!block) {
    if (anchor.scrollTop != null) pane.scrollTop = anchor.scrollTop;
    return;
  }

  let target = null;
  if (anchor.lineText) {
    const cands = findRangesByText(block, anchor.lineText);
    let scoped = cands.filter(r => r.startContainer && matchesModule(r.startContainer, block, anchor) && afterAnchorHeading(block, r, anchor));
    if (!scoped.length) scoped = cands.filter(r => r.startContainer && matchesModule(r.startContainer, block, anchor));
    if (!scoped.length) scoped = cands;
    if (scoped.length) {
      const blockRect = block.getBoundingClientRect();
      const wantTop = blockRect.top + (anchor.offsetRatio || 0) * (blockRect.height || 1);
      let bestDiff = Infinity;
      for (const r of scoped) {
        const rr = r.getBoundingClientRect();
        if (!rr || !rr.height) continue;
        const diff = Math.abs(rr.top - wantTop);
        if (diff < bestDiff) { bestDiff = diff; target = rr; }
      }
    }
  }
  if (!target) {
    const blockRect = block.getBoundingClientRect();
    target = { top: blockRect.top + (anchor.offsetRatio || 0) * (blockRect.height || 1) };
  }
  pane.scrollTop += (target.top - anchor.beforeTop);
  pushLinesAbove(pane, anchor.beforeTop);
}

/* ---- 编辑弹窗 / 成功气泡 ---- */

function closeEditPopup(root) {
  const scope = root || document;
  $$(".edit-popup", scope).forEach(p => {
    if (p._hlObserver) { try { p._hlObserver.disconnect(); } catch (e) { /* ignore */ } p._hlObserver = null; }
    rememberEditPopupSize(p.offsetWidth, p.offsetHeight, p._sizeKey, p._sizeSide, p._sizeRatio, p._paneEl ? p._paneEl.clientWidth : 1);
    p.remove();
  });
}

// 编辑框尺寸记忆（本机偏好，localStorage 会被 ui_prefs_bridge 落盘到后端，
// 换渲染外壳 / 清缓存都不丢）。只存宽高，位置每次按被点行重新定位。
// 分屏模式下左右列各存一份（split-edit-popup-size），且宽度按「占该列宽度比例」存，
// 拖动分隔线改变列宽后仍保持相同观感，不与单会话的 edit-popup-size 冲突。
const EDIT_POPUP_SIZE_KEY = "edit-popup-size";
function readEditPopupSize(key, side) {
  const raw = loadJsonPref(key || EDIT_POPUP_SIZE_KEY, null);
  if (!raw || typeof raw !== "object") return null;
  if (!side) return (raw.w > 0 && raw.h > 0) ? raw : null;
  const v = raw[side];
  return (v && typeof v === "object" && (v.rw > 0 || v.w > 0) && v.h > 0) ? v : null;
}
function rememberEditPopupSize(w, h, key, side, ratio, paneWidth) {
  if (!(w > 0 && h > 0)) return;
  if (side) {
    const map = loadJsonPref(key || SPLIT_EDIT_POPUP_KEY, {});
    map[side] = ratio
      ? { rw: Math.min(1, Math.max(0.05, w / Math.max(1, paneWidth || w))), h: Math.round(h) }
      : { w: Math.round(w), h: Math.round(h) };
    saveJsonPref(key || SPLIT_EDIT_POPUP_KEY, map);
    return;
  }
  saveJsonPref(key || EDIT_POPUP_SIZE_KEY, { w: Math.round(w), h: Math.round(h) });
}

// 编辑框挂在某一列的滚动容器（.history-pane）内的滚动内容坐标系里，紧贴被编辑行、
// 随内容滚动。rect 是行的视口坐标；换算成「相对滚动内容」的坐标（加上 scrollLeft/scrollTop）。
function positionEditPopup(popup, rect, pane) {
  pane = pane || $("#historyPane");
  if (!pane) return;
  const pr = pane.getBoundingClientRect();
  const pad = 6;
  const pw = popup.offsetWidth, ph = popup.offsetHeight;
  let left = (rect.left - pr.left) + pane.scrollLeft;
  let top = (rect.bottom - pr.top) + pane.scrollTop + pad;
  // 下方放不下就翻到被编辑行的上方
  if (rect.bottom + pad + ph > pr.bottom) {
    top = (rect.top - pr.top) + pane.scrollTop - ph - pad;
  }
  // 水平方向不越出可视区，避免撑出横向滚动条
  const minLeft = pane.scrollLeft + 8;
  const maxLeft = pane.scrollLeft + pane.clientWidth - pw - 8;
  if (left > maxLeft) left = Math.max(minLeft, maxLeft);
  if (left < minLeft) left = minLeft;
  popup.style.left = Math.round(left) + "px";
  popup.style.top = Math.round(top) + "px";
}

function openEditPopup(line, historyEl, applyEdit, opts) {
  opts = opts || {};
  const pane = opts.paneEl || $("#historyPane") || document.body;
  closeEditPopup(pane);
  const raw = b64ToUtf8(line.dataset.rawB64 || "");
  const rect = line.getBoundingClientRect();
  const popup = document.createElement("div");
  popup.className = "edit-popup";
  popup.innerHTML = `
    <div class="edit-popup-toolbar">
      <button class="btn small primary" data-act="apply">${t("确认改动")}</button>
      <button class="btn small" data-act="cancel">${t("撤销改动")}</button>
    </div>
    <div class="edit-popup-editor">
      <div class="edit-highlight" aria-hidden="true"></div>
      <textarea></textarea>
    </div>`;
  const ta = popup.querySelector("textarea");
  ta.value = raw;
  popup._sizeKey = opts.sizeKey || EDIT_POPUP_SIZE_KEY;
  popup._sizeSide = opts.sizeSide || null;
  popup._sizeRatio = !!opts.sizeRatio;
  popup._paneEl = pane;
  pane.appendChild(popup);
  const stored = readEditPopupSize(popup._sizeKey, popup._sizeSide);
  const availW = (pane.clientWidth || window.innerWidth) - 16;
  const maxAllowed = Math.max(120, availW);
  if (stored) {
    // 记忆尺寸：宽度按当前列宽度夹取（避免撑出横向滚动条），高度按视口夹取
    const wantW = popup._sizeRatio ? (stored.rw * (pane.clientWidth || window.innerWidth)) : stored.w;
    popup.style.width = Math.min(wantW, maxAllowed) + "px";
    popup.style.height = Math.min(stored.h, window.innerHeight - 16) + "px";
  } else {
    // 首次：动态宽度 = 一行文本（正文渲染区）宽度的 0.75 倍（窄列时收紧到列宽内）
    const lineWidth = (historyEl && historyEl.clientWidth) || (window.innerWidth - 44);
    popup.style.width = Math.max(120, Math.min(Math.round(lineWidth * 0.75), maxAllowed)) + "px";
  }
  popup.style.maxWidth = maxAllowed + "px";
  // CSS 默认 min-width:240px；窄列（分屏 2:8）下必须一起压低，否则 min-width 会
  // 盖过 max-width，编辑框仍会跨过竖直分隔线。
  popup.style.minWidth = Math.min(240, maxAllowed) + "px";
  positionEditPopup(popup, rect, pane);
  setupEditPopupHighlight(popup, ta);
  popup.querySelector('[data-act="apply"]').onclick = () => { applyEdit(line, ta.value); closeEditPopup(pane); };
  popup.querySelector('[data-act="cancel"]').onclick = () => closeEditPopup(pane);
  ta.focus();
}

// centerEl 为空 → 屏幕正中；传入某一列根节点 → 显示在该列正中（分屏下只让主/参考
// 其中一边的改动生效时用，需求：只生效一边时只显示在那一边的中间）。
function showAppliedBubble(centerEl) {
  const el = document.createElement("div");
  el.className = "edit-applied-bubble";
  el.textContent = t("更改已生效");
  document.body.appendChild(el);
  if (centerEl && centerEl.isConnected) {
    const r = centerEl.getBoundingClientRect();
    el.style.left = Math.round(r.left + r.width / 2) + "px";
    el.style.top = Math.round(r.top + r.height / 2) + "px";
    el.style.transform = "translate(-50%, -50%)";
  }
  setTimeout(() => particleDissolve(el, () => el.remove()), 1300);
}

function roundRectPath(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function particleDissolve(el, done) {
  const rect = el.getBoundingClientRect();
  const w = Math.max(1, Math.round(rect.width));
  const h = Math.max(1, Math.round(rect.height));
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  canvas.style.cssText = `position:fixed;left:${rect.left}px;top:${rect.top}px;width:${w}px;height:${h}px;pointer-events:none;z-index:1101;`;
  const ctx = canvas.getContext("2d");
  document.body.appendChild(canvas);

  ctx.fillStyle = "#16a34a";
  roundRectPath(ctx, 0, 0, w, h, 12);
  ctx.fill();
  ctx.fillStyle = "#fff";
  ctx.font = "700 16px -apple-system, 'Segoe UI', sans-serif";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(el.textContent, w / 2, h / 2);

  const data = ctx.getImageData(0, 0, w, h).data;
  const particles = [];
  const step = 2;
  for (let y = 0; y < h; y += step) {
    for (let x = 0; x < w; x += step) {
      const a = data[(y * w + x) * 4 + 3];
      if (a > 128) {
        particles.push({
          x, y,
          color: `rgb(${data[(y * w + x) * 4]},${data[(y * w + x) * 4 + 1]},${data[(y * w + x) * 4 + 2]})`,
          vx: -Math.random() * 2 - 1.5,
          vy: (Math.random() - 0.5) * 1.5,
          life: 1,
          decay: 0.01 + Math.random() * 0.03,
        });
      }
    }
  }
  el.style.opacity = "0";

  const tick = () => {
    ctx.clearRect(0, 0, w, h);
    let alive = 0;
    for (const p of particles) {
      p.x += p.vx;
      p.y += p.vy;
      p.life -= p.decay;
      if (p.life <= 0) continue;
      alive++;
      ctx.globalAlpha = Math.max(0, p.life);
      ctx.fillStyle = p.color;
      ctx.fillRect(p.x, p.y, step, step);
    }
    ctx.globalAlpha = 1;
    if (alive > 0) requestAnimationFrame(tick);
    else { canvas.remove(); done(); }
  };
  requestAnimationFrame(tick);
}

/* ---- 控制器：由各视图提供「取数 / 写回 / 重拉」三件事 ---- */
function createHistoryEditor(opts) {
  const historyEl = opts.historyEl;
  const editBtn = opts.editBtn || null;
  const badgeEl = opts.badgeEl || null;
  const getSettings = opts.getSettings || (() => settingsCache || {});
  const scopeKey = opts.scopeKey || (() => "");
  // 可选：编辑弹窗挂在哪一列、尺寸记忆用哪个键（分屏左右各一份）
  const paneEl = opts.paneEl || null;
  const popupOpts = opts.popupOpts || {};
  const onModeChange = opts.onModeChange || null;
  // 自附着（A 附着 A）时主列/参考列是同一份会话：两列共用同一个 edits 缓存，
  // 任何一列应用改动后都通过 syncRoots 同步渲染到另一列（见 applyEditDescToDom）。
  const shared = opts.shared || null;
  function paneNow() { return (typeof paneEl === "function" ? paneEl() : paneEl) || $("#historyPane"); }
  let on = false;
  let mode = "off";
  let raw = [];
  let subName = null;
  let edits = shared ? shared.edits : [];
  // ── 编辑态懒渲染（性能）──────────────────────────────────────────────
  // 旧实现进入编辑模式时把「全部可编辑消息」逐条 outerHTML 重建成 .edit-line
  // （每条消息里的 markdown/公式还要重新 renderMd），随后 restoreMsgAnchor 的
  // 第一次布局要重排整篇 5MB 级历史：实测进入 1.2~1.7s、其中一次强制布局
  // 就占 0.5~0.7s（CPU 紧张时能到数秒），表现为鼠标一直保持按下、整栏不动。
  // 现在只重建「视口上下各一屏」内的消息，滚动到附近再就地补渲染；
  // 退出（未提交）时用进入前保存的正常态 HTML 原地还原，避免整篇重渲染。
  let editSettings = null;   // 本次编辑使用的设置快照
  let editableIdx = null;    // 本次可编辑的 raw 下标集合
  let renderedIdx = null;    // 已重建为编辑态的下标
  let baselineHtml = null;   // 下标 -> 进入编辑前的正常态 outerHTML
  let ensureTimer = null;    // 滚动补渲染节流句柄

  // 把第 i 条消息就地重建为编辑态。
  // saveBaseline：先记下正常态 HTML（退出时还原）；compensate：用重建前后该
  // 消息块的顶边差补偿 scrollTop（滚动补渲染上方消息时保持视口内容不跳）。
  function swapToEditable(i, saveBaseline, compensate) {
    const m = raw[i];
    if (!m) return false;
    const pane = paneNow();
    const el = historyEl.querySelector(`[data-msg-indice="${i}"]`);
    if (!el) return false;
    const beforeTop = compensate && pane ? el.getBoundingClientRect().top : 0;
    if (saveBaseline && baselineHtml) baselineHtml.set(i, el.outerHTML);
    el.outerHTML = renderEditableMessage(m, editSettings || getSettings());
    if (renderedIdx) renderedIdx.add(i);
    if (compensate && pane) {
      const next = historyEl.querySelector(`[data-msg-indice="${i}"]`);
      if (next) {
        const diff = next.getBoundingClientRect().top - beforeTop;
        if (diff) pane.scrollTop += diff;
      }
    }
    return true;
  }

  // 把「视口内 + 下方一屏」内尚未重建的可编辑消息补渲染成编辑态。
  // 不主动重建视口上方的消息：它们进入视口时再重建，配合 compensate 不会跳。
  function ensureEditVisible(compensate) {
    if (!on || !editableIdx || !renderedIdx) return;
    const pane = paneNow();
    if (!pane) return;
    const pr = pane.getBoundingClientRect();
    const margin = pr.height;
    const todo = [];
    raw.forEach((m, i) => {
      if (!editableIdx.has(i) || renderedIdx.has(i)) return;
      const el = historyEl.querySelector(`[data-msg-indice="${i}"]`);
      if (!el) return;
      const r = el.getBoundingClientRect();
      if (r.bottom > pr.top && r.top < pr.bottom + margin) todo.push(i);
    });
    todo.forEach((i) => swapToEditable(i, true, !!compensate));
  }

  // 未提交退出：把本次已重建的消息还原成进入前的正常态 HTML（未重建的本就没动）。
  function restoreBaseline() {
    if (!baselineHtml || !baselineHtml.size) return;
    baselineHtml.forEach((html, i) => {
      const el = historyEl.querySelector(`[data-msg-indice="${i}"]`);
      if (el) el.outerHTML = html;
    });
    baselineHtml.clear();
  }

  function setBadge(nextMode) {
    mode = nextMode;
    if (editBtn) {
      editBtn.textContent = (mode === "off") ? `✏️ ${t("进入编辑模式")}` : `✏️ ${t("退出编辑模式")}`;
      // 「退出编辑模式」是该模式唯一出口：改用主题蓝底白字提示（字号/字体/尺寸不变）
      editBtn.classList.toggle("btn-exit-edit", mode !== "off");
    }
    if (badgeEl) {
      if (mode === "off") {
        badgeEl.style.display = "none";
      } else {
        badgeEl.style.display = "";
        if (mode === "loading") {
          badgeEl.textContent = `⏳ ${t("加载模型中")}`;
          badgeEl.className = "edit-mode-badge loading";
        } else if (mode === "writing") {
          badgeEl.textContent = `✏️ ${t("写入中")}`;
          badgeEl.className = "edit-mode-badge writing";
        } else {
          badgeEl.textContent = `✏️ ${t("编辑模式")}`;
          badgeEl.className = "edit-mode-badge";
        }
      }
    }
    if (onModeChange) { try { onModeChange(mode); } catch (e) { /* ignore */ } }
  }

  /* 持久化报错：右上角常驻，用户点叉号才消失（区别于 4 秒自动消失的 toast）
     title 可覆盖前缀文案：编辑模式用「写入失败，失败原因：」，
     删除全部历史 / 归档快照各自用更贴切的标题（ID55 的错误 UI 复用）。 */
  function showError(reason, title) {
    let wrap = $(".edit-error-wrap");
    if (!wrap) {
      wrap = document.createElement("div");
      wrap.className = "edit-error-wrap";
      document.body.appendChild(wrap);
    }
    wrap.dataset.scope = String(scopeKey());
    wrap.innerHTML = "";  // 同一会话/快照重复失败只保留最新一条，避免堆叠
    const el = document.createElement("div");
    el.className = "edit-error-banner";
    const text = document.createElement("div");
    text.className = "edit-error-text";
    text.textContent = `${title || t("写入失败，失败原因：")}${reason}`;
    const btn = document.createElement("button");
    btn.className = "edit-error-close";
    btn.type = "button";
    btn.setAttribute("aria-label", t("关闭"));
    btn.textContent = "✕";
    btn.onclick = () => {
      el.remove();
      if (!wrap.children.length) wrap.remove();
    };
    el.appendChild(text);
    el.appendChild(btn);
    wrap.appendChild(el);
  }

  function renderEditMode() {
    if (!historyEl) return;
    const pane = paneNow();
    const anchor = captureMsgAnchor(pane);
    editSettings = getSettings();
    editableIdx = computeEditableMessages(raw, editSettings);
    renderedIdx = new Set();
    baselineHtml = new Map();
    // 只重建视口上下各一屏内的可编辑消息（其余保持正常态，滚动到附近再补）。
    if (pane) {
      const pr = pane.getBoundingClientRect();
      const margin = pr.height;
      const todo = [];
      raw.forEach((m, i) => {
        if (!editableIdx.has(i)) return;
        const el = historyEl.querySelector(`[data-msg-indice="${i}"]`);
        if (!el) return;
        const r = el.getBoundingClientRect();
        if (r.bottom > pr.top - margin && r.top < pr.bottom + margin) todo.push(i);
      });
      todo.forEach((i) => swapToEditable(i, true, false));
      // 上方块高度变化可能把视口内的块挤出预渲染范围，进入后再补一次。
      ensureEditVisible(false);
    }
    restoreMsgAnchor(anchor, pane);
  }

  function bind() {
    if (!historyEl) return;
    historyEl.addEventListener("mouseover", (e) => {
      if (!on) return;
      const line = e.target.closest(".edit-line");
      const prev = historyEl.querySelector(".edit-line.hover");
      if (prev && prev !== line) prev.classList.remove("hover");
      if (!line) return;
      if (line.closest("details:not([open])")) return;
      line.classList.add("hover");
    });
    historyEl.addEventListener("mouseleave", () => {
      historyEl.querySelectorAll(".edit-line.hover").forEach(el => el.classList.remove("hover"));
    });
    historyEl.addEventListener("click", (e) => {
      if (!on) return;
      const line = e.target.closest(".edit-line");
      if (!line) {
        // 懒渲染：滚动到附近但还没重建的普通消息，点一下先就地重建（再点一次进入编辑）。
        const block = e.target.closest("[data-msg-indice]");
        if (block && editableIdx && renderedIdx) {
          const i = +block.getAttribute("data-msg-indice");
          if (editableIdx.has(i) && !renderedIdx.has(i)) swapToEditable(i, true, true);
        }
        return;
      }
      if (line.closest("details:not([open])")) return;
      e.preventDefault();
      openEditPopup(line, historyEl, (lineEl, text) => {
        const desc = applyLineEdit(lineEl, text, edits);
        if (desc && shared) {
          shared.syncRoots.forEach((fn) => { try { fn(desc); } catch (err) { /* ignore */ } });
        }
      }, Object.assign({ paneEl: paneNow() }, popupOpts));
    });
    // 编辑态懒渲染：滚动到未重建的消息附近时补渲染。120ms 节流，
    // 避免滚动过程中反复强制布局；用 passive 不阻塞滚动。
    const paneElRef = paneNow();
    if (paneElRef) {
      paneElRef.addEventListener("scroll", () => {
        if (!on || ensureTimer) return;
        ensureTimer = setTimeout(() => {
          ensureTimer = null;
          if (on) ensureEditVisible(true);
        }, 120);
      }, { passive: true });
    }
  }

  // 注册本列的同步渲染函数：另一列应用改动时，本列立刻显示改后的样子。
  if (shared) {
    shared.syncRoots.push((desc) => {
      if (!on) return;
      // 懒渲染：改动落在本列还没重建的普通消息上时，先补渲染该消息再应用，
      // 否则 applyEditDescToDom 找不到 .edit-line，另一列的修改会「看不见」。
      if (desc && editableIdx && renderedIdx
        && editableIdx.has(desc.msgIndice) && !renderedIdx.has(desc.msgIndice)) {
        swapToEditable(desc.msgIndice, true, false);
      }
      applyEditDescToDom(historyEl, desc);
    });
  }

  async function submitEdits() {
    const groups = {};
    edits.forEach(e => { (groups[e.msgIndice] = groups[e.msgIndice] || []).push(e); });
    const groupKeys = Object.keys(groups);
    for (let i = 0; i < groupKeys.length; i++) {
      const msgIndice = +groupKeys[i];
      const original = raw[msgIndice];
      if (!original) continue;
      const substitute = buildSubstituteMessage(original, groups[groupKeys[i]]);
      const res = await opts.submitEdit({
        request_for_subagent: !!subName,
        subagent_name: subName || null,
        msg_indice: msgIndice,
        substitute_msg: substitute,
      }, (stage) => setBadge(stage));
      if (!res.ok) {
        const remaining = groupKeys.length - i - 1;
        let reason = res.reason || t("未知错误");
        if (remaining > 0) reason += t("（已停止提交剩余 {n} 处改动）").replace("{n}", remaining);
        return { ok: false, reason };
      }
    }
    return { ok: true };
  }

  function leave() {
    closeEditPopup(paneEl ? paneNow() : null);
    on = false;
    if (shared) shared.edits.length = 0;
    else edits = [];
    raw = [];
    subName = null;
    if (ensureTimer) { clearTimeout(ensureTimer); ensureTimer = null; }
    editSettings = null;
    editableIdx = null;
    renderedIdx = null;
    baselineHtml = null;
    setBadge("off");
  }

  async function enter() {
    on = true;
    edits = shared ? shared.edits : [];
    setBadge("edit");
    try {
      const res = await opts.fetchMessages();
      raw = (res && res.messages) || [];
      subName = (res && res.subName) || null;
      renderEditMode();
    } catch (e) {
      toast(e.message, true);
      leave();
    }
  }

  /* 退出编辑模式（不做「是否提交」二次确认，由调用方决定）：
     · submit=true 且确实有改动 → 提交；失败时沿用常驻报错条；
     · 有提交：提交后重拉历史（内容已变，必须整篇重渲染）；
     · 无提交：把已重建的消息还原成进入前的正常态 HTML（不再整篇重渲染），
       保留当前阅读位置。返回 { ok, hadEdits }。 */
  async function exitWith(submit) {
    const hadEdits = edits.length > 0;
    let ok = true;
    if (submit && hadEdits) {
      const res = await submitEdits();
      ok = !!res.ok;
      if (!ok) showError(res.reason);
      leave();
      await opts.reload();
      return { ok, hadEdits };
    }
    // 无提交（无改动 / 用户选择不提交）：原地还原，避免 5MB 级历史整篇重渲染。
    const pane = paneNow();
    const anchor = captureMsgAnchor(pane);
    restoreBaseline();
    leave();
    restoreMsgAnchor(anchor, pane);
    return { ok, hadEdits };
  }

  async function exit() {
    let shouldSubmit = false;
    if (edits.length) {
      const ans = await askConfirm(t("是否提交对历史消息的更改"));
      if (ans === "yes") shouldSubmit = true;
    }
    const res = await exitWith(shouldSubmit);
    if (shouldSubmit && res.hadEdits && res.ok) {
      if (opts.onApplied) opts.onApplied();
      else showAppliedBubble();
    }
  }

  async function refreshData() {
    try {
      const res = await opts.fetchMessages();
      raw = (res && res.messages) || [];
      subName = (res && res.subName) || null;
      renderEditMode();
    } catch (e) { toast(e.message, true); }
  }

  return {
    bind,
    enter,
    exit,
    exitWith,
    leave,
    refreshData,
    isOn: () => on,
    mode: () => mode,
    hasEdits: () => edits.length > 0,
    clearEdits: () => { if (shared) shared.edits.length = 0; else edits = []; },
    toggle: () => (on ? exit() : enter()),
    closePopups: () => closeEditPopup(paneEl ? paneNow() : null),
    showError,
    captureAnchor: captureMsgAnchor,
    restoreAnchor: restoreMsgAnchor,
  };
}

/* ================= 附着参考会话：两级选择器（multi-agent 卡片 → 会话列表） =================
   界面与主界面保持一致（同一套 .agent-card / .thread-row 样式）。两级各有一个
   「显示隐藏」开关，状态单独落盘（不与主界面的 show_hidden_* 冲突）。 */
function openAttachPicker() {
  if (S.view !== "chat") return;
  const mask = document.createElement("div");
  mask.className = "modal-mask";
  mask.innerHTML = `<div class="modal attach-picker-modal" data-modal-key="attachRefPicker">
    <div class="attach-picker-head">
      <button class="btn small" id="attachPickerBack" style="display:none;">← ${t("返回")}</button>
      <div class="attach-picker-title" id="attachPickerTitle">${t("附着参考会话")}</div>
      <div class="attach-picker-toggles">
        <label class="attach-picker-toggle">${t("显示隐藏的 multi-agent")}<span class="toggle"><input type="checkbox" id="attachShowHiddenAgents"><span class="track"></span></span></label>
        <label class="attach-picker-toggle">${t("显示隐藏的会话")}<span class="toggle"><input type="checkbox" id="attachShowHiddenThreads"><span class="track"></span></span></label>
      </div>
      <button class="btn small" id="attachPickerClose" title="${t("关闭")}">×</button>
    </div>
    <div class="attach-picker-body" id="attachPickerBody"><div class="muted">${t("加载中…")}</div></div>
  </div>`;
  document.body.appendChild(mask);

  const bodyEl = mask.querySelector("#attachPickerBody");
  const titleEl = mask.querySelector("#attachPickerTitle");
  const backBtn = mask.querySelector("#attachPickerBack");
  const agentsChk = mask.querySelector("#attachShowHiddenAgents");
  const threadsChk = mask.querySelector("#attachShowHiddenThreads");
  const close = () => mask.remove();
  mask.querySelector("#attachPickerClose").onclick = close;
  mask.addEventListener("click", (e) => { if (e.target === mask) close(); });
  backBtn.onclick = () => { currentAgent = null; drawAgents(); };

  let agents = [];
  let currentAgent = null;
  const showHiddenAgents = () => localStorage.getItem(ATTACH_PICKER_HIDDEN_AGENTS_KEY) === "1";
  const showHiddenThreads = () => localStorage.getItem(ATTACH_PICKER_HIDDEN_THREADS_KEY) === "1";
  const hiddenAgents = () => {
    try { return new Set(JSON.parse(localStorage.getItem("hidden_agents") || "[]")); } catch (e) { return new Set(); }
  };
  const hiddenThreads = (agentId) => {
    try { return new Set(JSON.parse(localStorage.getItem("hidden_threads_" + agentId) || "[]")); } catch (e) { return new Set(); }
  };
  agentsChk.checked = showHiddenAgents();
  threadsChk.checked = showHiddenThreads();
  agentsChk.onchange = () => {
    localStorage.setItem(ATTACH_PICKER_HIDDEN_AGENTS_KEY, agentsChk.checked ? "1" : "0");
    if (currentAgent) drawThreads(currentAgent); else drawAgents();
  };
  threadsChk.onchange = () => {
    localStorage.setItem(ATTACH_PICKER_HIDDEN_THREADS_KEY, threadsChk.checked ? "1" : "0");
    if (currentAgent) drawThreads(currentAgent);
  };

  function updateHead() {
    const onAgents = !currentAgent;
    backBtn.style.display = onAgents ? "none" : "";
    titleEl.textContent = onAgents
      ? t("附着参考会话")
      : `${t("选择会话")} — ${currentAgent.name}`;
    agentsChk.parentElement.style.display = onAgents ? "" : "none";
    threadsChk.parentElement.style.display = onAgents ? "none" : "";
  }

  async function drawAgents() {
    currentAgent = null;
    updateHead();
    if (!agents.length) {
      bodyEl.innerHTML = `<div class="muted">${t("加载中…")}</div>`;
      try {
        agents = await api("/api/agents");
      } catch (e) {
        bodyEl.innerHTML = `<div class="empty"><div class="big">⚠️</div>${esc(e.message)}</div>`;
        return;
      }
    }
    if (!mask.isConnected) return;
    const hidden = hiddenAgents();
    const vis = agents.filter((a) => showHiddenAgents() || !hidden.has(a.agent_id));
    if (!vis.length) {
      bodyEl.innerHTML = `<div class="empty"><div class="big">📦</div>${t("没有可选的 multi-agent")}</div>`;
      return;
    }
    bodyEl.innerHTML = `<div class="attach-picker-hint">${esc(t("点击一个 multi-agent，再选择它的一个会话。附着后右侧会显示该会话的历史与流式输出（只读参照，不参与发送）；也允许附着当前会话本身。"))}</div>
      <div class="card-grid">${vis.map((a) => {
        const isHidden = hidden.has(a.agent_id);
        const subs = (a.sub_agents || []).length;
        const ns = ((a.postgres && a.postgres.store_namespace) || []).join(",");
        return `<div class="agent-card ${isHidden ? "agent-hidden" : ""}" data-id="${esc(a.agent_id)}">
          ${agentRibbonsHTML()}
          <h3>${esc(a.name)}${isHidden ? ` <span class="hidden-tag">${t("已隐藏")}</span>` : ""}</h3>
          <div class="meta">${t("namespace")}：<code>${esc(ns || "—")}</code><br/>${t("子 agent")}：${subs} ${t("个")}</div>
        </div>`;
      }).join("")}</div>`;
    $$(".agent-card", bodyEl).forEach((card) => {
      card.onclick = () => {
        const a = agents.find((x) => x.agent_id === card.dataset.id);
        if (a) drawThreads(a);
      };
    });
  }

  async function drawThreads(agent) {
    currentAgent = agent;
    updateHead();
    threadsChk.checked = showHiddenThreads();
    bodyEl.innerHTML = `<div class="muted">${t("加载中…")}</div>`;
    let threads;
    try {
      threads = await api(`/api/agents/${encodeURIComponent(agent.agent_id)}/threads`);
      rememberThreadDisplayNames(agent.agent_id, threads);
    } catch (e) {
      bodyEl.innerHTML = `<div class="empty"><div class="big">⚠️</div>${esc(e.message)}</div>`;
      return;
    }
    if (!mask.isConnected || currentAgent !== agent) return;
    const hidden = hiddenThreads(agent.agent_id);
    const vis = threads.filter((th) => showHiddenThreads() || !hidden.has(th.thread_id));
    if (!vis.length) {
      bodyEl.innerHTML = `<div class="empty"><div class="big">🧵</div>${t("暂无会话")}</div>`;
      return;
    }
    bodyEl.innerHTML = `<div class="attach-picker-hint">${esc(t("选择要附着到右侧的参考会话："))}</div>
      <div class="attach-picker-thread-wrap">${vis.map((th) => {
        const isHidden = hidden.has(th.thread_id);
        const info = (sessionSnapshot.sessions || []).find((s) => s.agent_id === agent.agent_id && s.thread_id === th.thread_id);
        const stateHtml = info ? runStateTagHtml(info.status === "completed" ? "done" : "running") : "";
        const isCurrent = agent.agent_id === S.agentId && th.thread_id === S.threadId;
        const cpText = th.checkpoints ? `${th.checkpoints} checkpoints` : t("未发送消息");
        return `<div class="thread-row ${isHidden ? "thread-hidden" : ""}" data-tid="${esc(th.thread_id)}">
          <span class="tid">${esc(th.display_name || th.thread_id)}</span>
          ${isCurrent ? `<span class="hidden-tag">${t("当前会话")}</span>` : ""}
          ${stateHtml}
          <span class="meta"><small>${esc(cpText)}</small><small>${esc(th.last_updated || "")}</small>${isHidden ? `<small class="hidden-tag">${t("已隐藏")}</small>` : ""}</span>
        </div>`;
      }).join("")}</div>`;
    $$(".thread-row", bodyEl).forEach((row) => {
      row.onclick = () => {
        const threadId = row.dataset.tid;
        setAttachFor(S.agentId, S.threadId, {
          agentId: agent.agent_id,
          threadId,
          agentName: agent.name,
        });
        close();
        flushChatScrollAnchors();
        render();
      };
    });
  }

  drawAgents();
}

/* ================= 会话页顶栏：当前会话 ↔ 浏览器颜色标识 =================
   需求：多开浏览器（并行会话）时，会话选择页虽然已按浏览器颜色着色，但进入会话后
   看不出「当前会话」和「哪个浏览器」对应。这里在顶栏会话名右侧放一个实心小圆点，
   并给会话名整块加一层与「会话选择」页同源的浅底色和同色细描边：
     · 浅底 / 描边 = 浏览器边框主色（border_color）
     · 实心圆点 = 字体主题色（text_color，太亮时自动压暗）
   颜色数据来自 /api/browser/occupied（进入会话读一次）与 browser-occupied 事件推送，
   所以浏览器打开/关闭、颜色变化都会即时同步；浏览器没打开时整块保持原样。 */
function chatBrowserIndHTML(agentId, threadId) {
  return `<span class="chat-browser-ind" data-agent-id="${esc(agentId)}" data-thread-id="${esc(threadId)}" role="img" style="display:none;"></span>`;
}

function syncChatBrowserIndicators() {
  // 进阶设置「会话界面体现浏览器字体主题色」默认关闭：关闭时只保留会话名整块的
  // 浅底色 / 同色细描边（border_color），不画右侧实心圆点（text_color）。
  const showTextDot = !!(settingsCache && settingsCache.chat_browser_text_color_dot);
  $$(".chat-browser-ind").forEach((ind) => {
    const theme = browserThemeOf(ind.dataset.agentId || "", ind.dataset.threadId || "");
    const host = ind.closest(".chat-head-session");
    if (!theme) {
      ind.style.display = "none";
      ind.removeAttribute("title");
      ind.removeAttribute("aria-label");
      if (host) {
        host.classList.remove("has-browser");
        host.style.removeProperty("--cb-border");
        host.style.removeProperty("--cb-accent");
        host.style.removeProperty("--cb-tint");
        host.style.removeProperty("--cb-frame");
      }
      return;
    }
    const border = browserColorNorm(theme.border_color, BROWSER_COLOR_DEFAULT.border_color);
    // 与会话选择页完全同源：第二色太亮时先压暗，否则浅底上几乎看不见。
    const accent = browserColorAccent(theme.text_color || border);
    const label = t("该会话的浏览器已打开；圆点颜色与「会话选择」页的浏览器标记一致（浅底=边框色，圆点=字体主题色）");
    ind.style.display = showTextDot ? "" : "none";
    ind.style.setProperty("--cb-accent", accent);
    ind.title = label;
    ind.setAttribute("aria-label", label);
    if (host) {
      host.style.setProperty("--cb-border", border);
      host.style.setProperty("--cb-accent", accent);
      host.style.setProperty("--cb-tint", browserColorTint(border, 0.09));
      host.style.setProperty("--cb-frame", browserColorTint(border, 0.55));
      host.classList.add("has-browser");
    }
  });
}

function chatNameWidthFraction() {
  const n = parseFloat(settingsCache && settingsCache.chat_fixed_name_width_fraction);
  return Number.isFinite(n) ? Math.min(0.6, Math.max(0.1, n)) : 0.25;
}

// 进阶设置「左上角会话名称固定占比」：开启时给会话名整块加固定宽度（默认 1/4），
// 长名称自动换行；关闭时恢复「宽度跟随内容」。旧设置缺字段时按默认开启处理。
function applyChatNameWidthLayout() {
  const fixed = !(settingsCache && settingsCache.chat_fixed_name_width === false);
  const pct = (chatNameWidthFraction() * 100).toFixed(2) + "%";
  $$(".chat-head-session").forEach((el) => {
    el.classList.toggle("fixed-name", fixed);
    if (fixed) el.style.setProperty("--chat-name-frac", pct);
    else el.style.removeProperty("--chat-name-frac");
  });
}

async function renderChatView() {
  // 编辑模式控制器在本视图加载完成后创建；返回按钮可能在这些 await 期间被点到，
  // 所以先声明为 null，所有使用处都做 editor && 判空（避免 TDZ）。
  let editor = null;
  let refEditor = null;
  let refStream = null;
  let refColumnReady = false;
  // 主列常驻流（创建于历史加载前），供「导出消息链」按钮判断当前是否正在流式输出。
  let mainStreamRef = null;
  const viewToken = ++chatViewSeq;
  // 本视图可能被直接重渲染（如切换子会话），旧视图的宽度调整控制器在此之前清理。
  if (chatWidthCtl) { try { chatWidthCtl.dispose(); } catch (e) { /* ignore */ } chatWidthCtl = null; }
  // 旧输入栏的 mirror ResizeObserver 也要断开：DOM 会被整块替换，observer 继续持有旧节点会泄漏。
  const prevMsgInput = $("#msgInput");
  if (prevMsgInput && prevMsgInput._msgHighlightObserver) {
    try { prevMsgInput._msgHighlightObserver.disconnect(); } catch (e) { /* ignore */ }
    prevMsgInput._msgHighlightObserver = null;
  }
  // 直接重渲染（如切换子会话）也要回收旧状态栏的宽度观察器。
  disconnectStatusResizeObservers();
  // 直接重渲染（如切换子会话）也要先清掉列内查找栏/高亮，否则会残留在旧 DOM 的引用上。
  findCloseAll();
  modalGeomScope = "";

  // 直接重渲染（如切换子会话）也要先解绑旧视图，避免 SessionStream 仍指向已被替换的 DOM。
  flushChatScrollAnchors();
  if (activeSessionStream) { try { activeSessionStream.detachView(); } catch (e) { /* ignore */ } }
  activeChatStreams.forEach((s) => {
    try { s.detachView(); } catch (e) { /* ignore */ }
    if (s._ownedByView) { try { s.dispose(); } catch (e) { /* ignore */ } }
  });
  activeChatStreams = [];

  // ── 附着参考会话：先读附着关系（localStorage 同步），再取两边配置 ──
  // 需要配置里的「子 agent 列表」（决定主会话下拉是否显示）和「记忆命名空间」
  // （决定记忆库按钮是合并还是分裂到两列）。
  let attachEntry = getAttachFor(S.agentId, S.threadId);
  let mainCfg = null, refCfg = null;
  try { mainCfg = await api(`/api/agents/${encodeURIComponent(S.agentId)}`); } catch (e) { mainCfg = null; }
  if (attachEntry) {
    try { refCfg = await api(`/api/agents/${encodeURIComponent(attachEntry.agentId)}`); }
    catch (e) { refCfg = (e && e.status === 404) ? null : undefined; }
    if (refCfg === null) {
      clearAttachFor(S.agentId, S.threadId);
      attachEntry = null;
      toast(t("参考会话所属的 multi-agent 已不存在，已取消附着"), true);
    } else if (refCfg && refCfg.name) {
      attachEntry.agentName = attachEntry.agentName || refCfg.name;
    }
  }
  // ID145：标题使用的显示名来自后端；缓存里没有（例如刷新后恢复的参考会话）就先取一次。
  await ensureThreadDisplayNames([
    [S.agentId, S.threadId],
    ...(attachEntry ? [[attachEntry.agentId, attachEntry.threadId]] : []),
  ]);
  if (viewToken !== chatViewSeq || S.view !== "chat") return;
  const splitMode = !!attachEntry;
  const nsOf = (cfg) => {
    const ns = cfg && cfg.postgres && cfg.postgres.store_namespace;
    return Array.isArray(ns) ? ns.join("\u0000") : "";
  };
  // 命名空间相同 → 记忆是同一份，记忆库按钮保持合并；不同（或参考配置暂时取不到，
  // 无法确认相同）→ 各自一列一个，避免把参考会话的记忆库入口错指到主会话。
  const sameStoreNs = !splitMode || (!!refCfg && nsOf(mainCfg) === nsOf(refCfg));
  const mainHasSubs = !!((mainCfg && mainCfg.sub_agents) || []).length;
  const refHasSubs = !!((refCfg && refCfg.sub_agents) || []).length;
  // 自附着：参考列与主列是同一个 (agent_id, thread_id)。此时两列共用同一份编辑缓存，
  // 一边应用改动另一边立刻显示同样内容；退出时只提交一次，避免后提交覆盖先提交。
  const selfAttachMode = !!attachEntry &&
    attachEntry.agentId === S.agentId && attachEntry.threadId === S.threadId;
  const sharedEdit = (splitMode && selfAttachMode) ? { edits: [], syncRoots: [] } : null;

  app.innerHTML = topbar(t("返回会话"), () => leaveChatView());
  // 「返回会话」按钮左边：附着 / 取消附着参考会话（顶栏是合并的，不随分屏分列）
  const backBtnEl = $("#backBtn");
  if (backBtnEl && backBtnEl.parentElement) {
    const attachBtn = document.createElement("button");
    attachBtn.className = "btn small";
    attachBtn.id = splitMode ? "detachRefBtn" : "attachRefBtn";
    attachBtn.textContent = splitMode ? `🔗 ${t("取消参考会话附着")}` : `🔗 ${t("附着参考会话")}`;
    attachBtn.title = splitMode
      ? t("取消右侧参考会话，回到单会话界面（不会删除任何消息）")
      : t("选择一个 multi-agent 里的会话，在当前页面右侧附着为参考（不可发送消息，只用于参照）");
    attachBtn.onclick = async () => {
      // 编辑模式下的本地改动不应被一次「附着/取消附着」静默丢弃：先走统一的退出流程。
      const inEdit = (editor && editor.isOn()) || (refEditor && refEditor.isOn());
      if (inEdit) {
        const ans = await askConfirm(t("当前处于编辑模式，请先退出编辑模式后再切换参考会话。是否退出编辑模式？"));
        if (ans !== "yes") return;
        if (splitMode) await exitEditMode();
        else if (editor) await editor.exit();
      }
      if (splitMode) {
        flushChatScrollAnchors();
        clearAttachFor(S.agentId, S.threadId);
        render();
      } else {
        openAttachPicker();
      }
    };
    backBtnEl.parentElement.insertBefore(attachBtn, backBtnEl);
    // 「调整会话宽度」按钮在「附着参考会话」左边。只在单会话模式显示：
    // 附着参考会话（分屏）时不生效，也就不提供入口。
    if (!splitMode) {
      const widthBtn = document.createElement("button");
      widthBtn.className = "btn small";
      widthBtn.id = "chatWidthAdjustBtn";
      widthBtn.textContent = `↔️ ${t("调整会话宽度")}`;
      widthBtn.title = t("进入宽度调整模式：拖动左侧竖线调整会话渲染区与输入栏的左边界，拖动右侧竖线调整会话渲染区的右边界；只影响历史/流式渲染区与输入栏左侧，不影响顶部按钮栏。退出时按当前窗口大小保存宽度比例。");
      widthBtn.onclick = () => {
        if (!chatWidthCtl) return;
        if (editor && editor.isOn()) { toast(t("请先退出编辑模式后再调整宽度"), true); return; }
        if (chatWidthCtl.isAdjusting()) chatWidthCtl.exit(true);
        else chatWidthCtl.enter();
      };
      backBtnEl.parentElement.insertBefore(widthBtn, attachBtn);
    }
  }
  const view = document.createElement("div");
  view.className = "chat-view";
  app.appendChild(view);
  bindBack(() => leaveChatView());

  view.innerHTML = `
    <div class="chat-head">
      <div class="chat-head-left chat-head-session">
        <span class="thread-icon" aria-hidden="true">🧵</span>
        <span class="thread-title"><span class="thread-name">${esc(threadDisplayName(S.agentId, S.threadId))}</span> <span class="thread-agent"><span class="muted">（${esc(S.agentName)}）</span>${chatBrowserIndHTML(S.agentId, S.threadId)}</span></span>
      </div>
      <div class="chat-head-right">
      <span class="status-indicator" id="statusInd"></span>
      <span class="edit-mode-badge" id="editModeBadge" style="display:none;">✏️ ${t("编辑模式")}</span>
      <button class="btn small" id="localPdfConvertBtn" data-head-btn="local-pdf-convert" style="display:none;" title="${t("选择一个本地 .pdf 文件，复用文件工具的 PDF→Markdown 转换（是否提取表格由「进阶设置 → 📄 PDF 表格提取」决定），保存在该 PDF 文件所在目录（同名 .md；已存在时另存为带时间戳的文件）。")}">📄 ${t("将本地PDF转换为md")}</button>
      <button class="btn small" id="localMdConvertBtn" data-head-btn="local-md-convert" style="display:none;" title="${t("选择一个本地 .md 文件，用系统设置里的「HTML 转换配置表」把它转成可打印 HTML，保存在该 md 文件所在目录（同名 .html；已存在时另存为带时间戳的文件）。")}">🖨 ${t("将本地md转换为HTML")}</button>
      <button class="btn small" id="editSessionPromptBtn" data-head-btn="edit-session-prompt" style="display:none;">📝 ${t("编辑会话常用prompt")}</button>
      <button class="btn small" id="memoryStoreBtn" data-head-btn="memory-store" title="${t("查看/编辑记忆库")}">🧠 ${t("查看/编辑记忆库")}</button>
      <button class="btn small" id="delAllMsgBtn" data-head-btn="del-all-msg" title="${t("删除全部历史消息")}">🗑️ ${t("删除全部历史消息")}</button>
      <button class="btn small" id="editModeBtn" data-head-btn="edit-mode">✏️ ${t("进入编辑模式")}</button>
      <button class="btn small" id="proactiveSummaryBtn" data-head-btn="proactive-summary" title="${t("主动全量总结")}">📝 ${t("主动全量总结")}</button>
      <div class="zoom-controls">
        <span class="zoom-btn" id="rZoomOut" title="${t("思考字号减小")}">−</span>
        <span class="zoom-label" id="rZoomLabel" title="${t("思考字号（相对正文）")}">🧠</span>
        <span class="zoom-btn" id="rZoomIn" title="${t("思考字号增大")}">+</span>
        <span class="zoom-pct" id="rZoomPct"></span>
      </div>
      <div class="zoom-controls">
        <span class="zoom-btn" id="zoomOut" title="${t("正文字号减小")}">−</span>
        <span class="zoom-label" id="zoomLabel" title="${t("正文字号")}">Aa</span>
        <span class="zoom-btn" id="zoomIn" title="${t("正文字号增大")}">+</span>
        <span class="zoom-pct" id="zoomPct"></span>
      </div>
      <button class="btn small" id="chainExportBtn" data-head-btn="chain-export" style="display:none;" title="${t("把本次会话的消息链（用户消息 + AI 回复正文，不含思考与工具调用）导出成一个连续排版的 HTML 文件；点开后勾选要导出的消息块。")}">🧾 ${t("将消息链导出为连续HTML文件")}</button>
      <button class="btn small" id="msgDirBtn" data-head-btn="msg-dir" style="position:relative;">☰ ${t("消息目录")}</button>
      <select id="subgraphSel" data-head-btn="subgraph-sel" class="btn small" style="max-width:220px;${mainHasSubs ? "" : "display:none;"}"><option value="">${t("主会话")}</option></select>
      </div>
    </div>
    <div class="chat-body" id="chatBody">
      <div class="history-pane" id="historyPane"><div class="md-body markdown-body" id="historyMd"><div class="muted">${t("加载历史中…")}</div></div></div>
      <button id="pinBtn" class="pin-btn" title="${t("跟随最新输出 · 按住可拖动")}">📌</button>
      <div class="input-pane" id="inputPane">
        <div class="input-main">
          <div class="input-main-left">
            <div class="input-toolbar"><span class="muted" id="inputHint">${t("输入消息（Enter 发送，Shift+Enter 换行）")}</span><div class="spacer" style="flex:1;"></div></div>
            <div class="date-inject-hint" id="dateInjectHint" style="display:none;"></div>
            <div class="date-inject-hint" id="timeInjectHint" style="display:none;"></div>
            <div class="date-inject-hint common-prompt-hint" id="commonPromptHint" style="display:none;" title="${t("点击查看完整内容")}"></div>
            <div class="msg-editor" id="msgEditor">
              <div class="msg-highlight" id="msgInputHighlight" aria-hidden="true"></div>
              <textarea id="msgInput" placeholder="${t("输入消息…")}"></textarea>
            </div>
            <div class="inject-blocks">
              <div class="inject-block" id="sensitiveInjectBlock" style="display:none;"></div>
              <div class="inject-block" id="takeoverInjectBlock" style="display:none;"></div>
            </div>
          </div>
          <div class="input-actions-col">
            <div class="input-actions-top">
              <button class="btn small" id="stopBtn" style="display:none;">${t("停止")}</button>
              <button class="btn small" id="timeInjectBtn" style="display:none;" title="${t("开启后，发送消息时会在用户消息前面拼接当前时间。")}"><span class="date-dot"></span>${t("注入当前时间")}</button>
              <button class="btn small" id="dateInjectBtn" style="display:none;" title="${t("开启后，发送消息时会在用户消息前面拼接当前日期。")}"><span class="date-dot"></span>${t("注入当前日期")}</button>
              <button class="btn small" id="commonPromptInjectBtn" style="display:none;"><span class="date-dot"></span>${t("注入常用prompt")}</button>
              <button class="btn small" id="codeInputModeBtn" style="display:none;" title="${t("开启后，在输入框内按 Tab 会插入 4 个空格宽的缩进（可一次退格整块删除），而不是把焦点切换到下一个按钮。")}"><span class="date-dot"></span>${t("代码输入模式")}</button>
            </div>
            <button class="btn small primary" id="sendBtn">${t("发送")}</button>
          </div>
          <div class="browser-takeover-actions" id="browserTakeoverActions" style="display:none;">
            <button class="btn small" id="openBrowserBtn"><span class="tk-dot"></span>${t("打开浏览器")}</button>
            <button class="btn small" id="browserHintBtn"><span class="tk-dot"></span>${t("提示Agent开始接管浏览器")}</button>
            <button class="btn small" id="privacyMaskBtn"><span class="tk-dot"></span>${t("隐私遮蔽模式")}</button>
            <button class="btn small" id="sensitiveInjectBtn"><span class="tk-dot"></span>${t("注入 敏感信息替换列表")}</button>
            <!-- BID114：浏览器接管权转移。放弃时浏览器进程保留，可被其他会话接管。 -->
            <button class="btn small" id="browserOwnershipBtn" style="display:none;"><span class="tk-dot"></span><span id="browserOwnershipLabel">${t("放弃浏览器接管权")}</span></button>
          </div>
        </div>
      </div>
      <div id="doneBubble" class="done-bubble done-bubble-float" style="display:none;"></div>
      <div id="failBubble" class="fail-bubble fail-bubble-float" style="display:none;">
        <div class="fail-bubble-text">${t("本次Agent循环失败/被中断，是否将 原发送信息回填？")}</div>
        <div class="fail-bubble-note" id="failBubbleNote">${t("可以考虑在网络稳定之后，直接原样重发。\n程序会自动清除 助手 发到一半被截断的消息，以及你之前发送的 没有被完整回复的消息。")}</div>
        <div class="fail-bubble-actions">
          <button type="button" class="fail-bubble-btn fail-bubble-cancel" id="failCancelBtn" title="${t("丢弃")}">✗</button>
          <button type="button" class="fail-bubble-btn fail-bubble-restore" id="failRestoreBtn" title="${t("回填")}">✓</button>
        </div>
      </div>
      <div id="editSendWarnBubble" class="edit-send-warn" style="display:none;"></div>
    </div>`;

  const chatBody = $("#chatBody");
  const pinBtn = $("#pinBtn");
  const chatHeadLeftEl = $(".chat-head-left", view);
  // 首帧就用缓存的设置画一次；之后由 browser-occupied 事件推送同步浏览器配色。
  applyChatNameWidthLayout();
  syncChatBrowserIndicators();
  // 首帧先按当前语言量好状态栏固定宽度（空闲也保留），避免任务开始/结束时按钮跳一下。
  applyStatusIndicatorWidth($("#statusInd"));
  // 顶部按钮栏自定义配色（「各式颜色设置 → 顶部按钮栏颜色设置」，纯本机偏好）
  applyHeadBtnColors();

  // 分屏相关（单会话时保持 null，不改变原有行为）
  let splitEl = null;
  let mainPaneWrap = null;
  let refPaneWrap = null;
  let refPaneEl = null;
  let refHistoryEl = null;
  let refSubgraphSel = null;
  let refPinCtl = null;
  let repositionPins = () => {};
  let updateSplitEditBar = () => {};

  if (splitMode && chatBody) {
    // 分屏模式下所有浮层的几何单独存一份，不与非分屏模式互相影响。
    modalGeomScope = "split";
    /* ── 分屏结构 ───────────────────────────────────────────────
       顶栏（logo / 返回 / 附着按钮）与合并按钮栏保持不动；这里只重排 chat-body：
         #chatSplit (grid)
           row1: 主会话分裂按钮栏 | 分隔线 | 参考会话分裂按钮栏
           row2: 主会话历史消息   | 分隔线 | 参考会话历史消息
       输入栏仍在 grid 外（只属于主会话）。 */
    splitEl = document.createElement("div");
    splitEl.className = "chat-split split";
    splitEl.id = "chatSplit";
    const initialRatio = splitRatio();
    splitEl.style.gridTemplateColumns = `${initialRatio}fr 8px ${(1 - initialRatio)}fr`;
    chatBody.insertBefore(splitEl, $("#historyPane"));

    // 主列：把原来的历史区与图钉整体搬进主列包装（DOM 搬移保留所有已绑定的事件）
    mainPaneWrap = document.createElement("div");
    mainPaneWrap.className = "split-pane-wrap";
    mainPaneWrap.dataset.side = "main";
    mainPaneWrap.appendChild($("#historyPane"));
    mainPaneWrap.appendChild(pinBtn);
    mainPaneWrap.addEventListener("mouseover", () => { chatHoverSide = "main"; });
    mainPaneWrap.addEventListener("pointerdown", () => { chatHoverSide = "main"; }, true);
    splitEl.appendChild(mainPaneWrap);

    const divider = document.createElement("div");
    divider.className = "split-divider";
    divider.title = t("拖动调整左右宽度（2:8 ~ 8:2）");
    splitEl.appendChild(divider);

    // 参考列
    refPaneWrap = document.createElement("div");
    refPaneWrap.className = "split-pane-wrap";
    refPaneWrap.dataset.side = "ref";
    refPaneWrap.innerHTML = `<div class="history-pane" id="refHistoryPane"><div class="md-body markdown-body" id="refHistoryMd"><div class="muted">${t("加载历史中…")}</div></div></div>`;
    refPaneWrap.addEventListener("mouseover", () => { chatHoverSide = "ref"; });
    refPaneWrap.addEventListener("pointerdown", () => { chatHoverSide = "ref"; }, true);
    splitEl.appendChild(refPaneWrap);
    refPaneEl = $("#refHistoryPane");
    refHistoryEl = $("#refHistoryMd");

    // 主会话分裂按钮栏（会话名 + 只属于主会话的按钮）
    const mainHead = document.createElement("div");
    mainHead.className = "split-head";
    mainHead.dataset.side = "main";
    const mainHeadLeft = document.createElement("div");
    mainHeadLeft.className = "split-head-left";
    if (chatHeadLeftEl) mainHeadLeft.appendChild(chatHeadLeftEl);
    // 鼠标停在本列表头（含按钮/会话名）时也算「光标在这一列」：Ctrl+F 的查找范围
    // 与列内浮层都以此为准，避免鼠标明明在右列表头却被当成左列。
    mainHead.addEventListener("mouseover", () => { chatHoverSide = "main"; });
    mainHead.addEventListener("pointerdown", () => { chatHoverSide = "main"; }, true);
    const mainHeadRight = document.createElement("div");
    mainHeadRight.className = "split-head-right";
    // 按钮顺序：主会话下拉 →（必要时）记忆库 → 删除全部历史 → 主动全量总结 → 消息目录。
    // 「消息目录」必须留在按钮组最后：列被压窄、按钮换行后它仍落在最右边，
    // 而消息目录抽屉的右缘正是以该按钮的右缘为锚点的。
    const selHeadEl = document.getElementById("subgraphSel");
    if (selHeadEl) mainHeadRight.appendChild(selHeadEl);
    // 记忆命名空间相同：记忆库按钮保持合并（留在顶栏）；不同：各列一个。
    if (!sameStoreNs) {
      const memBtn = $("#memoryStoreBtn");
      if (memBtn) mainHeadRight.appendChild(memBtn);
    }
    ["delAllMsgBtn", "proactiveSummaryBtn"].forEach((id) => {
      const el = document.getElementById(id);
      if (el) mainHeadRight.appendChild(el);
    });
    const msgDirHeadEl = document.getElementById("msgDirBtn");
    if (msgDirHeadEl) mainHeadRight.appendChild(msgDirHeadEl);
    // 「导出消息链」按钮在窄列里也放在「消息目录」左边（消息目录必须留在最后，
    // 抽屉的右缘以它的右缘为锚点）。
    const chainHeadEl = document.getElementById("chainExportBtn");
    if (chainHeadEl && msgDirHeadEl) mainHeadRight.insertBefore(chainHeadEl, msgDirHeadEl);
    else if (chainHeadEl) mainHeadRight.appendChild(chainHeadEl);
    mainHead.appendChild(mainHeadLeft);
    mainHead.appendChild(mainHeadRight);
    splitEl.appendChild(mainHead);

    // 参考会话分裂按钮栏。注意：「✏️ 编辑模式」绿色徽标只在合并栏里出现一份
    // （由 updateSplitEditBar 统一刷新），这里不再重复显示，避免破坏左右对称。
    const refHead = document.createElement("div");
    refHead.className = "split-head";
    refHead.dataset.side = "ref";
    const refAgentLabel = (refCfg && refCfg.name) || attachEntry.agentName || attachEntry.agentId;
    refHead.innerHTML = `
      <div class="split-head-left chat-head-session">
        <span class="thread-icon" aria-hidden="true">🧵</span>
        <span class="thread-title"><span class="thread-name">${esc(threadDisplayName(attachEntry.agentId, attachEntry.threadId))}</span> <span class="thread-agent"><span class="muted">（${esc(refAgentLabel)}）</span>${chatBrowserIndHTML(attachEntry.agentId, attachEntry.threadId)}</span></span>
      </div>
      <div class="split-head-right">
        <span class="status-indicator" id="refStatusInd"></span>
        <select id="refSubgraphSel" data-head-btn="subgraph-sel" class="btn small" style="max-width:220px;${refHasSubs ? "" : "display:none;"}"><option value="">${t("主会话")}</option></select>
        ${!sameStoreNs ? `<button class="btn small" id="refMemoryStoreBtn" data-head-btn="memory-store" title="${t("查看/编辑记忆库")}">🧠 ${t("查看/编辑记忆库")}</button>` : ""}
        <button class="btn small" id="refChainExportBtn" data-head-btn="chain-export" style="display:none;" title="${t("把本次会话的消息链（用户消息 + AI 回复正文，不含思考与工具调用）导出成一个连续排版的 HTML 文件；点开后勾选要导出的消息块。")}">🧾 ${t("将消息链导出为连续HTML文件")}</button>
        <button class="btn small" id="refMsgDirBtn" data-head-btn="msg-dir" style="position:relative;">☰ ${t("消息目录")}</button>
      </div>`;
    refHead.addEventListener("mouseover", () => { chatHoverSide = "ref"; });
    refHead.addEventListener("pointerdown", () => { chatHoverSide = "ref"; }, true);
    splitEl.appendChild(refHead);
    // 参考列自己的浏览器颜色标识（与主列同源、各自按 (agent_id, thread_id) 取色）。
    applyChatNameWidthLayout();
    syncChatBrowserIndicators();
    // 参考列状态栏共用同一套固定宽度逻辑（按分屏字号 12px 量测）。
    applyStatusIndicatorWidth($("#refStatusInd"));
    refSubgraphSel = $("#refSubgraphSel");

    // 极窄列（2:8）下按钮组会横向溢出到会话名上：按实际列宽切换「上下两行」布局。
    const syncHeadNarrow = () => {
      if (!splitEl || !splitEl.isConnected) return;
      [mainHead, refHead].forEach((h) => {
        if (h) h.classList.toggle("narrow", h.clientWidth < 480);
      });
    };
    syncHeadNarrow();
    window.addEventListener("resize", syncHeadNarrow);

    // 参考列图钉（位置/跟随状态独立落盘）
    const refPin = document.createElement("button");
    refPin.id = "refPinBtn";
    refPin.className = "pin-btn";
    refPin.textContent = "📌";
    refPin.title = t("跟随最新输出 · 按住可拖动");
    refPaneWrap.appendChild(refPin);

    // 图钉绑定：分屏左右两份，位置按「所在列可移动范围的比例」落盘
    pinned = readSplitPinFollow("main");
    const mainPin = bindChatPin({
      pinBtn,
      boundsEl: mainPaneWrap,
      side: "main",
      initialPinned: readSplitPinFollow("main"),
      paneEl: () => $("#historyPane"),
      onToggle: (v) => { pinned = v; },
    });
    refPinCtl = bindChatPin({
      pinBtn: refPin,
      boundsEl: refPaneWrap,
      side: "ref",
      initialPinned: readSplitPinFollow("ref"),
      paneEl: () => refPaneEl,
      onToggle: () => { /* 参考列图钉状态由 refStream 的 view.isPinned 读取 */ },
    });
    repositionPins = () => { mainPin.reposition(); refPinCtl.reposition(); };

    // 分隔线拖动：左右比例落盘（2:8 ~ 8:2），两列按钮栏/消息区一起动
    chatSplitScopes = {
      main: { rootEl: mainPaneWrap, paneEl: $("#historyPane"), historyEl: $("#historyMd") },
      ref: { rootEl: refPaneWrap, paneEl: refPaneEl, historyEl: refHistoryEl },
    };
    let ratio = initialRatio;
    const clampRatio = (v) => Math.min(SPLIT_MAX_RATIO, Math.max(SPLIT_MIN_RATIO, v));
    const applyRatio = (v) => {
      ratio = clampRatio(v);
      splitEl.style.gridTemplateColumns = `${ratio}fr 8px ${(1 - ratio)}fr`;
      repositionPins();
    };
    const clampEditPopupsToPanes = () => {
      $$(".edit-popup").forEach((p) => {
        const pane = p.closest(".history-pane");
        if (!pane) return;
        const maxW = Math.max(120, pane.clientWidth - 16);
        p.style.maxWidth = maxW + "px";
        p.style.minWidth = Math.min(240, maxW) + "px";
        if (p.offsetWidth > maxW) p.style.width = maxW + "px";
        const maxLeft = pane.scrollLeft + pane.clientWidth - Math.min(p.offsetWidth, maxW) - 8;
        if (parseFloat(p.style.left || "0") > maxLeft) p.style.left = Math.max(pane.scrollLeft + 8, maxLeft) + "px";
      });
    };
    divider.addEventListener("pointerdown", (ev) => {
      if (ev.button != null && ev.button !== 0) return;
      ev.preventDefault();
      // 消息目录是挂在 body 上的 fixed 浮层：拖分隔线时先收起，避免它跨过中线。
      $$(".msg-drawer-panel").forEach((p) => closeMsgDrawer(p));
      const rect = splitEl.getBoundingClientRect();
      const gutter = 8;
      divider.classList.add("dragging");
      document.body.classList.add("split-resizing");
      const move = (e2) => {
        const usable = Math.max(1, rect.width - gutter);
        const local = Math.min(Math.max(0, e2.clientX - rect.left), usable);
        applyRatio(local / usable);
        syncHeadNarrow();
        repositionFloatingPanels();
        clampEditPopupsToPanes();
      };
      const up = () => {
        document.removeEventListener("pointermove", move);
        document.removeEventListener("pointerup", up);
        document.removeEventListener("pointercancel", up);
        divider.classList.remove("dragging");
        document.body.classList.remove("split-resizing");
        saveSplitRatio(ratio);
        repositionPins();
        repositionFloatingPanels();
      };
      document.addEventListener("pointermove", move);
      document.addEventListener("pointerup", up);
      document.addEventListener("pointercancel", up);
      move(ev);
    });
  } else {
    chatSplitScopes = null;
    pinned = localStorage.getItem("pin-follow") === "1";
  }

  // 单会话图钉：沿用原 chatBody 边界与 pin-pos；分屏已在上面绑好两份。
  // 宽度调整只动历史内容的左右边缘，不改 chatBody 边界 → 图钉位置不受影响。
  let mainPinCtl = null;
  if (!splitMode) {
    mainPinCtl = bindChatPin({
      pinBtn,
      boundsEl: chatBody,
      side: null,
      initialPinned: pinned,
      paneEl: () => $("#historyPane"),
      bottomInset: () => { const ip = $("#inputPane"); return ip ? ip.offsetHeight : 0; },
      onToggle: (v) => { pinned = v; },
    });
    repositionPins = () => mainPinCtl.reposition();
  }

  if (window.Split) {
    Split([splitMode ? "#chatSplit" : "#historyPane", "#inputPane"], {
      direction: "vertical", sizes: [72, 28], minSize: [100, 80], gutterSize: 8, cursor: "row-resize",
      onDragEnd: () => { repositionPins(); },
    });
    // Split 初始化会改写高度：等布局落定后按最终列高重新摆放图钉（否则初始位置会略偏下）。
    requestAnimationFrame(() => { try { repositionPins(); } catch (e) { /* ignore */ } });
  }

  // 单会话：初始化「调整会话宽度」（分屏时不生效，不创建）。控制器负责应用/落盘
  // 当前窗口大小对应的左右比例，并在调整模式下显示拖动线 / 突出把手。
  if (!splitMode) {
    chatWidthCtl = initChatWidthAdjust({
      chatBody,
      historyPane: chatBody.querySelector("#historyPane"),
      inputPane: $("#inputPane"),
    });
  }

  applyZoom();
  applyReasoningZoom();
  let settings = null;
  try { settings = await getSettings(); } catch (e) {}
  // 设置异步就绪后再同步一次：避免首帧时还不知道「圆点开关 / 名称固定占比」。
  applyChatNameWidthLayout();
  syncChatBrowserIndicators();
  // 分屏参考列的按钮是上面才创建的，这里再统一挂一次顶部按钮栏配色。
  applyHeadBtnColors();
  // 「将本地PDF转换为md」「将本地md转换为HTML」两个按钮（都在「编辑会话常用prompt」
  // 左侧，PDF 按钮在 md 按钮左边）是否显示由系统设置决定；这里尽早显隐，避免等历史
  // 加载完才「跳出来」。
  {
    const localPdfBtnEl = $("#localPdfConvertBtn");
    if (localPdfBtnEl) {
      const showLocalPdf = !(settings && settings.show_local_pdf_convert_button === false);
      localPdfBtnEl.style.display = showLocalPdf ? "" : "none";
    }
    const localMdBtnEl = $("#localMdConvertBtn");
    if (localMdBtnEl) {
      const showLocalMd = !(settings && settings.show_local_md_convert_button === false);
      localMdBtnEl.style.display = showLocalMd ? "" : "none";
    }
  }
  if (settings) {
    const keyLabel = k => ({ enter: "Enter", shift_enter: "Shift+Enter", ctrl_enter: "Ctrl+Enter" })[k] || k;
    const hint = $("#inputHint");
    if (hint) {
      hint.textContent = settings.send_key === "mouse_only"
        ? t("输入消息（点击发送，Enter 换行）")
        : `${t("输入消息（")}${keyLabel(settings.send_key)} ${t("发送，")}${keyLabel(settings.newline_key)} ${t("换行）")}`;
    }
    const editBtn = $("#editModeBtn");
    if (editBtn) editBtn.style.display = (settings.edit_mode_enabled !== false) ? "" : "none";
  }
  // 「将消息链导出为连续HTML文件」：开关默认开启（settings 取不到时也按开启处理）。
  // 单会话时留在合并顶栏；分屏时两列分裂栏各一个，点击分别导出本列会话的消息链。
  {
    const chainEnabled = !(settings && settings.export_chain_html === false);
    const loadChainFor = async (agentId, threadId, subAgent) => {
      const q = subAgent ? `?sub_agent=${encodeURIComponent(subAgent)}` : "";
      const r = await api(`/api/agents/${encodeURIComponent(agentId)}/threads/${encodeURIComponent(threadId)}/message-chain${q}`);
      return (r && r.blocks) || [];
    };
    const exportChainFor = async (agentId, threadId, blocks, title) => {
      const r = await api(`/api/agents/${encodeURIComponent(agentId)}/threads/${encodeURIComponent(threadId)}/export-chain-html`, {
        method: "POST",
        body: JSON.stringify({ title, blocks }),
      });
      return r.path;
    };
    const chainBtn = $("#chainExportBtn");
    if (chainBtn) {
      chainBtn.style.display = chainEnabled ? "" : "none";
      chainBtn.onclick = () => openChainExportPicker({
        title: threadDisplayName(S.agentId, S.threadId),
        busy: () => !!(mainStreamRef && mainStreamRef.isBusy()),
        loadBlocks: () => {
          const el = $("#subgraphSel");
          return loadChainFor(S.agentId, S.threadId, el ? el.value : "");
        },
        exportPayload: (blocks, title) => exportChainFor(S.agentId, S.threadId, blocks, title),
      });
    }
    const refChainBtn = $("#refChainExportBtn");
    if (refChainBtn) {
      refChainBtn.style.display = chainEnabled ? "" : "none";
      const refAgentId = attachEntry.agentId;
      const refThreadId = attachEntry.threadId;
      refChainBtn.onclick = () => openChainExportPicker({
        title: threadDisplayName(refAgentId, refThreadId),
        busy: () => !!(refStream && refStream.isBusy()),
        loadBlocks: () => loadChainFor(refAgentId, refThreadId, refSubgraphSel ? refSubgraphSel.value : ""),
        exportPayload: (blocks, title) => exportChainFor(refAgentId, refThreadId, blocks, title),
      });
    }
  }

  // 需求4：进入/切换会话即后台预热该 agent 的运行时（加载 embedding、建图），
  // 避免用户真正发送消息时才开始加载而白白等待。失败静默（发送时仍会走既有加载提示）。
  api(`/api/agents/${encodeURIComponent(S.agentId)}/warmup`, { method: "POST" }).catch(() => {});

  /* ================= 注入当前日期 ================= */
  const dateInjectAvailable = !(settings && settings.show_date_inject_button === false);
  let dateInjectOn = localStorage.getItem("date-inject-on") === "1";
  function datePromptText() {
    const now = new Date();
    const y = now.getFullYear(), m = now.getMonth(), d = now.getDate();
    if (lang === "zh") {
      return `今天是${y}年${String(m + 1).padStart(2, "0")}月${String(d).padStart(2, "0")}日。`;
    }
    const months = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
    return `Today's date is ${months[m]} ${d}, ${y}.`;
  }
  function refreshDateInjectUI() {
    const btn = $("#dateInjectBtn"), hint = $("#dateInjectHint");
    if (btn) btn.classList.toggle("on", dateInjectOn);
    if (hint) {
      if (dateInjectOn) { hint.textContent = datePromptText(); hint.style.display = ""; }
      else { hint.style.display = "none"; }
    }
  }
  const dateInjectBtn = $("#dateInjectBtn");
  if (dateInjectBtn) {
    dateInjectBtn.style.display = dateInjectAvailable ? "" : "none";
    dateInjectBtn.onclick = () => {
      dateInjectOn = !dateInjectOn;
      localStorage.setItem("date-inject-on", dateInjectOn ? "1" : "0");
      refreshDateInjectUI();
    };
  }
  refreshDateInjectUI();

  /* ================= 注入当前时间 ================= */
  const timeInjectAvailable = !(settings && settings.show_time_inject_button === false);
  let timeInjectOn = localStorage.getItem("time-inject-on") === "1";
  function timePromptText() {
    const now = new Date();
    const hours24 = now.getHours();
    const minutes = String(now.getMinutes()).padStart(2, "0");
    const hours24Text = String(hours24).padStart(2, "0");
    let hour12 = hours24 % 12;
    if (hour12 === 0) hour12 = 12;
    if (lang === "zh") {
      return `现在是${hours24 < 12 ? "上午" : "下午"}${hour12}点${minutes}分（${hours24Text}:${minutes}）`;
    }
    return `It is now ${hour12}:${minutes} ${hours24 < 12 ? "AM" : "PM"} (${hours24Text}:${minutes}).`;
  }
  function refreshTimeInjectUI() {
    const btn = $("#timeInjectBtn"), hint = $("#timeInjectHint");
    if (btn) btn.classList.toggle("on", timeInjectOn);
    if (hint) {
      if (timeInjectOn) { hint.textContent = timePromptText(); hint.style.display = ""; }
      else { hint.style.display = "none"; }
    }
  }
  const timeInjectBtn = $("#timeInjectBtn");
  if (timeInjectBtn) {
    timeInjectBtn.style.display = timeInjectAvailable ? "" : "none";
    timeInjectBtn.onclick = () => {
      timeInjectOn = !timeInjectOn;
      localStorage.setItem("time-inject-on", timeInjectOn ? "1" : "0");
      refreshTimeInjectUI();
    };
  }
  refreshTimeInjectUI();

  const codeInputAvailable = !(settings && settings.show_code_input_button === false);
  let codeInputOn = localStorage.getItem("code-input-mode-on") === "1";
  function refreshCodeInputUI() {
    const btn = $("#codeInputModeBtn");
    if (btn) btn.classList.toggle("on", codeInputOn);
  }
  const codeInputBtn = $("#codeInputModeBtn");
  if (codeInputBtn) {
    codeInputBtn.style.display = codeInputAvailable ? "" : "none";
    codeInputBtn.onclick = () => {
      codeInputOn = !codeInputOn;
      localStorage.setItem("code-input-mode-on", codeInputOn ? "1" : "0");
      refreshCodeInputUI();
    };
  }
  refreshCodeInputUI();

  /* ============ 注入常用 prompt（每个会话一条，存的是指向全局库的指针） ============ */
  // 与「注入当前日期」同款显示方式：开启后，在日期提示行的下一行显示本会话的常用 prompt
  // （灰色只读文本；多行时限定高度，点击可看全文）；发送时按「日期 → 常用prompt → 用户输入」
  // 的顺序拼进消息。语义与「注入敏感信息替换列表」一致：**一次性**，发送成功后自动关闭。
  // 后端返回的是 {ref, text}：ref 为指向全局库条目的指针，text 是**实时解析**出来的内容，
  // 所以在主界面改了那条常用 prompt 后，这里拿到的一定是新版本；条目被删除则 text 为空（未设置）。
  // 按钮显示与否由系统设置「开启常用prompt注入功能」控制；本会话尚未设置时按钮置灰不可点。
  const commonPromptEnabled = !(settings && settings.common_prompt_enabled === false);
  let commonPromptRef = "";
  let commonPromptText = "";
  let commonPromptOn = false;
  if (commonPromptEnabled) {
    try {
      const r = await api(`/api/agents/${encodeURIComponent(S.agentId)}/threads/${encodeURIComponent(S.threadId)}/common-prompt`);
      commonPromptRef = (r && r.ref) || "";
      commonPromptText = (r && r.text) || "";
    } catch (e) { commonPromptRef = ""; commonPromptText = ""; }
  }
  function refreshCommonPromptUI() {
    const btn = $("#commonPromptInjectBtn"), hint = $("#commonPromptHint"), editBtn = $("#editSessionPromptBtn");
    if (editBtn) editBtn.style.display = commonPromptEnabled ? "" : "none";
    if (btn) {
      btn.style.display = commonPromptEnabled ? "" : "none";
      btn.disabled = !commonPromptText;
      btn.classList.toggle("on", commonPromptOn && !!commonPromptText);
      btn.title = !commonPromptText
        ? t("当前会话还没有设置常用 prompt，请先点「编辑会话常用prompt」设置。")
        : commonPromptOn
          ? t("已开启：发送时会把当前会话的常用 prompt 拼接到消息中（日期行下方、你输入的内容上方；发送后自动关闭）")
          : t("点击开启：发送时把当前会话的常用 prompt 拼接到消息中（日期行下方、你输入的内容上方）");
    }
    if (hint) {
      if (commonPromptOn && commonPromptText) { hint.textContent = commonPromptText; hint.style.display = ""; }
      else { hint.textContent = ""; hint.style.display = "none"; }
    }
  }
  const commonPromptBtn = $("#commonPromptInjectBtn");
  if (commonPromptBtn) {
    commonPromptBtn.onclick = () => {
      if (!commonPromptText) { toast(t("当前会话还没有设置常用 prompt，请先点「编辑会话常用prompt」设置。")); return; }
      commonPromptOn = !commonPromptOn;
      refreshCommonPromptUI();
    };
  }
  const commonPromptHintEl = $("#commonPromptHint");
  if (commonPromptHintEl) {
    commonPromptHintEl.onclick = () => {
      if (!commonPromptText) return;
      showContentModal(`📝 ${t("会话常用prompt")}`,
        `<div class="muted" style="margin-bottom:8px;">${esc(t("用于当前会话：开启「注入常用prompt」后，发送消息时会把下方内容拼接到消息中（日期行下方、你输入的内容上方）。内容取自全局常用prompt库里本会话指向的那一条，改了会一起变。"))}</div>` +
        esc(commonPromptText).replace(/\n/g, "<br>"));
    };
  }
  function resetCommonPrompt() { commonPromptOn = false; refreshCommonPromptUI(); }
  refreshCommonPromptUI();

  /* ============ 浏览器接管：提示注入开关状态（供 send() 读取） ============ */
  // 「提示Agent开始接管浏览器」/「注入 敏感信息替换列表」= 开关式状态：
  // 开启后发送时把对应内容拼到用户消息之后（不写进 textarea）；发送成功后自动关闭。
  // 输入框里只显示一个灰色只读「注入块」，点击可在当前视窗弹窗查看全文。
  let takeoverHintOn = false;
  let takeoverPreviewText = "";
  let takeoverHintReset = null;
  let sensitiveInjectOn = false;
  let sensitiveInjectText = "";
  let sensitiveInjectReset = null;

  /* ================= 浏览器接管 ================= */
  (async () => {
    const actionsEl = $("#browserTakeoverActions");
    const openBtn = $("#openBrowserBtn");
    const hintBtn = $("#browserHintBtn");
    const sensitiveBtn = $("#sensitiveInjectBtn");
    const privacyBtn = $("#privacyMaskBtn");
    const ownershipBtn = $("#browserOwnershipBtn"); // BID114
    const ownershipLabel = $("#browserOwnershipLabel"); // BID114
    const sensitiveBlockEl = $("#sensitiveInjectBlock");
    const takeoverBlockEl = $("#takeoverInjectBlock");
    if (!actionsEl || !openBtn || !hintBtn || !sensitiveBtn || !privacyBtn || !ownershipBtn || !ownershipLabel || !sensitiveBlockEl || !takeoverBlockEl) return;

    let takeoverOn = false;
    // 由子 agent 开启（主 agent 未开启）时：只显示「打开浏览器」一个按钮。
    // 「提示Agent开始接管浏览器」「隐私遮蔽模式」「注入 敏感信息替换列表」需要额外的
    // 子 agent 消息注入路径，本轮不做，因此这几个按钮直接不显示。
    let takeoverBySubOnly = false;
    try {
      const cfg = await api(`/api/agents/${encodeURIComponent(S.agentId)}`);
      const mainTakeoverOn = !!(cfg.main_agent && cfg.main_agent.browser_takeover);
      const subTakeoverOn = (cfg.sub_agents || []).some(s => !!(s && s.browser_takeover));
      takeoverOn = mainTakeoverOn || subTakeoverOn;
      takeoverBySubOnly = !mainTakeoverOn && subTakeoverOn;
    } catch (e) { return; }
    if (!takeoverOn) return;
    // 视图可能已被重新渲染，元素已脱离文档：放弃绑定
    if (!actionsEl.isConnected) return;

    actionsEl.style.display = "flex";
    if (takeoverBySubOnly) {
      [hintBtn, privacyBtn, sensitiveBtn].forEach(btn => { btn.style.display = "none"; });
    }

    let paused = false;
    let lastConnected = false;
    let hasAbandoned = false; // BID114：是否存在可被接管的弃养浏览器
    let domTimer = null;
    let domFetching = false;

    // 隐私遮蔽模式：全局设置持久化，绿灯表示开启；开关即时生效（后端调用时读取）。
    let privacyOn = !!(settings && settings.privacy_mask_mode);

    function updatePrivacyUI() {
      privacyBtn.classList.toggle("on", privacyOn);
      privacyBtn.title = privacyOn
        ? t("已开启：浏览器工具返回给 LLM 的内容与预览块都会把真实敏感值替换为 <名称>；点击关闭")
        : t("点击开启隐私遮蔽模式：在网页内容返回给 LLM 前，把敏感信息真实值替换为 <名称>");
    }

    async function setPrivacyMode(on) {
      const prev = privacyOn;
      privacyOn = on;
      updatePrivacyUI();
      try {
        const cur = settingsCache || await getSettings();
        await saveSettings({ ...cur, privacy_mask_mode: on });
      } catch (e) {
        privacyOn = prev;
        updatePrivacyUI();
        toast(e.message, true);
      }
    }

    const wrapDom = dom => `<当前聚焦标签页的可见内容>\n${dom}\n</当前聚焦标签页的可见内容>`;

    function updateHintState() {
      // 正在获取页面内容（已开启但预览为空）时：橙灯提示 + 发送按钮置灰不可点，
      // 避免用户在内容就绪前发送出不含页面内容的消息。
      const fetching = takeoverHintOn && !takeoverPreviewText;
      hintBtn.classList.toggle("on", takeoverHintOn && !fetching);
      hintBtn.classList.toggle("fetching", fetching);
      hintBtn.classList.toggle("is-disabled", paused && !takeoverHintOn);
      hintBtn.title = fetching
        ? t("正在获取当前页面内容…")
        : takeoverHintOn
          ? t("已开启：发送时会把当前聚焦标签页内容追加到消息之后（发送后自动关闭）")
          : "";
      if (takeoverHintOn) {
        takeoverBlockEl.textContent = takeoverPreviewText
          ? t("📋 当前页面内容 注入块")
          : t("正在获取当前页面内容…");
        takeoverBlockEl.style.display = "";
      } else {
        takeoverBlockEl.textContent = "";
        takeoverBlockEl.style.display = "none";
      }
      // 同步发送按钮可用状态（函数在 renderChatView 作用域内声明，可安全调用）
      try { updateSendState(); } catch (e) {}
    }

    // 敏感信息替换列表：开关式状态（绿灯），发送时附加到消息之后，发送成功后自动关闭。
    // 输入框里只显示一个灰色只读块，点击弹窗看完整 JSON。
    function updateSensitiveUI() {
      sensitiveBtn.classList.toggle("on", sensitiveInjectOn);
      sensitiveBtn.title = sensitiveInjectOn
        ? t("已开启：发送时会把敏感信息替换列表附加到消息之后（发送后自动关闭）")
        : t("点击开启：发送时把敏感信息替换列表附加到消息之后，供后台把 <名称> 替换为真实值");
      if (sensitiveInjectOn) {
        sensitiveBlockEl.textContent = t("📋 敏感信息替换列表 注入块");
        sensitiveBlockEl.style.display = "";
      } else {
        sensitiveBlockEl.textContent = "";
        sensitiveBlockEl.style.display = "none";
      }
    }

    // 供 send() 在发送成功后自动关闭开关
    sensitiveInjectReset = () => {
      sensitiveInjectOn = false;
      sensitiveInjectText = "";
      updateSensitiveUI();
    };

    async function fetchPreview(allowOpen) {
      if (domFetching) return null;
      domFetching = true;
      try {
        const r = await api("/api/browser/viewport-dom", {
          method: "POST",
          body: JSON.stringify({ agent_id: S.agentId, thread_id: S.threadId, allow_open: !!allowOpen }),
        });
        if (takeoverHintOn && r && r.ok && r.content) {
          takeoverPreviewText = wrapDom(r.content);
          updateHintState();
        }
        return r;
      } catch (e) {
        return null;
      } finally {
        domFetching = false;
      }
    }

    function stopDomPolling() {
      if (domTimer) { clearInterval(domTimer); domTimer = null; }
    }

    function startDomPolling() {
      stopDomPolling();
      // 每 1 秒刷新一次预览，保证内容在「点击发送前一秒」仍是最新的。
      // 轮询用 allow_open=false：浏览器未连接时不触发自动启动，仅沿用最后一次内容。
      domTimer = setInterval(() => {
        if (!actionsEl.isConnected || !takeoverHintOn) { stopDomPolling(); return; }
        // agent 运行期间不轮询，避免与图内浏览器工具并发争用 CDP 连接
        if (paused || !lastConnected || isRunning) return;
        fetchPreview(false);
      }, 1000);
    }

    // 供 send() 在发送成功后自动关闭开关
    takeoverHintReset = () => {
      takeoverHintOn = false;
      takeoverPreviewText = "";
      stopDomPolling();
      updateHintState();
    };

    function showInfoModal(text) {
      const mask = document.createElement("div");
      mask.className = "modal-mask";
      mask.innerHTML = `<div class="modal" data-modal-key="browserTextInfo"><div class="modal-body">${esc(text)}</div><div class="modal-actions"><button class="btn primary" id="tkInfoOk">${t("知道了")}</button></div></div>`;
      document.body.appendChild(mask);
      mask.querySelector("#tkInfoOk").onclick = () => mask.remove();
    }

    function showIntroPopup() {
      // settingsCache 是最近一次加载 / 保存的设置（saveSettings 会原地更新它），
      // 比进会话时抓到的局部 settings 更新；两者都没有时按默认（弹出）处理。
      const prefs = settingsCache || settings;
      if (prefs && prefs.browser_takeover_intro_popup === false) return;
      // 悬浮球被主界面开关关掉时，弹窗介绍的红色「停止 / 继续」按钮并不存在，不再弹。
      if (prefs && prefs.show_browser_stop_ball === false) return;
      const mask = document.createElement("div");
      mask.className = "modal-mask";
      mask.innerHTML = `<div class="modal" data-modal-key="takeoverIntro"><h3>🌐 ${t("浏览器接管说明")}</h3><div class="modal-body">${esc(t("已在桌面显示一个始终置顶的「停止」悬浮按钮（无论切到哪个应用或页面都能看到）。红色表示 Agent 可以操作浏览器；点击它变成绿色「继续」，此时 Agent 的所有浏览器操作会被立即暂停，等待你的后续指示。可拖动它旁边的 ✥ 把手移动位置，再次点击可恢复。"))}</div><div class="modal-actions"><button class="btn primary" id="tkIntroOk">${t("知道了")}</button></div></div>`;
      document.body.appendChild(mask);
      mask.querySelector("#tkIntroOk").onclick = () => mask.remove();
    }

    // 用户注入敏感信息替换列表后：若隐私遮蔽模式未开启，弹窗提示并解释。
    function showPrivacyPrompt() {
      const mask = document.createElement("div");
      mask.className = "modal-mask";
      mask.innerHTML = `<div class="modal" data-modal-key="privacyMask"><h3>🕶️ ${t("建议开启隐私遮蔽模式")}</h3><div class="modal-body" style="white-space:pre-wrap;">${esc(t("隐私遮蔽模式开启后，所有从浏览器返回给 LLM 的网页内容（DOM、diff 等）以及下方「提示接管」预览块，都会在交给 LLM 之前，把其中出现的、与敏感信息表单「真实内容」相同的文字全部替换为对应的 <名称>，从而完全不向 LLM 暴露这些真实信息。\n\n⚠️ 请慎重填写：不要加入过于常见的信息。例如表单里填了「年龄 → 17」，那么网页里独立的 17 都会被替换成 <年龄>（纯数字/纯英文会做边界判断以减少误伤，例如 2017 不会被替换，但 17 岁会被替换）。请尽量只填写足够独特的内容。"))}</div><div class="modal-actions"><button class="btn" id="pmLater">${t("暂不开启")}</button><button class="btn primary" id="pmOn">${t("开启隐私遮蔽模式")}</button></div></div>`;
      document.body.appendChild(mask);
      mask.querySelector("#pmLater").onclick = () => mask.remove();
      mask.querySelector("#pmOn").onclick = async () => {
        mask.remove();
        await setPrivacyMode(true);
        if (privacyOn) toast(t("隐私遮蔽模式已开启"));
      };
    }

    privacyBtn.onclick = () => { setPrivacyMode(!privacyOn); };

    function showFloating() {
      return api("/api/browser/floating", {
        method: "POST",
        body: JSON.stringify({ agent_id: S.agentId, thread_id: S.threadId, show: true }),
      }).catch(() => {});
    }

    // BID114：浏览器接管权转移按钮的状态机。
    // 有归属的存活浏览器 → 「放弃浏览器接管权」；没有归属但存在弃养浏览器 →
    // 「接管已有浏览器」；两者都没有 → 隐藏。
    function updateOwnershipUI() {
      // Agent 运行期间禁止切换接管权（点击处还有一道 toast 兜底）。
      ownershipBtn.classList.toggle("is-disabled", !!isRunning);
      if (lastConnected) {
        ownershipBtn.style.display = "";
        ownershipLabel.textContent = t("放弃浏览器接管权");
        ownershipBtn.title = t("放弃对当前浏览器的接管权（浏览器窗口保留，可被其他会话接管）");
        ownershipBtn.classList.remove("on");
      } else if (hasAbandoned) {
        ownershipBtn.style.display = "";
        ownershipLabel.textContent = t("接管已有浏览器");
        ownershipBtn.title = t("自动接管优先级最高的、已被放弃接管权的浏览器");
        ownershipBtn.classList.remove("on");
      } else {
        ownershipBtn.style.display = "none";
        ownershipBtn.title = "";
      }
    }

    // ID138：所有浏览器按钮状态都收口到这里；HTTP 查询与事件推送共用一套渲染。
    function applyBrowserState(st) {
      lastConnected = !!st.connected;
      paused = !!st.paused;
      hasAbandoned = !!st.has_abandoned; // BID114
      if (st.connected) {
        openBtn.classList.add("on");
        openBtn.classList.add("is-disabled");
        openBtn.title = t("该会话的浏览器已打开（每个会话使用独立浏览器实例）");
      } else {
        openBtn.classList.remove("on");
        openBtn.classList.remove("is-disabled");
        openBtn.title = "";
      }
      updateOwnershipUI(); // BID114
      updateHintState();
    }

    // 浏览器占用快照（SSE / chat WS 推送）：本会话在 occupied_session 里即 connected。
    function onBrowserOccupied(ev) {
      const snap = (ev && ev.detail) || {};
      const mine = (snap.occupied_session || []).find(
        s => s.agent_id === S.agentId && s.thread_id === S.threadId
      );
      applyBrowserState({
        connected: !!mine,
        port: mine ? mine.port : null,
        paused: mine ? !!mine.paused : false,
        has_abandoned: !!snap.has_abandoned,
      });
    }

    async function refreshBrowserUI() {
      let st = { connected: false, port: null, paused: false, has_abandoned: false };
      try { st = await api(`/api/browser/status?agent_id=${encodeURIComponent(S.agentId)}&thread_id=${encodeURIComponent(S.threadId)}`); } catch (e) {}
      const wasConnected = lastConnected;
      applyBrowserState(st);
      return { connected: !!st.connected, wasConnected };
    }

    function buildSensitiveText(names) {
      const usage = t("请遇到如下需要填写的内容时，直接将下述列表中的名称原文加上<>包裹后填入。\n比如，若下述列表中有「姓名」，那么在遇到以「请输入你姓名」为提示的可输入元素时，直接填写为<姓名>即可。\nCDP 在后台实现时，会识别使用<>包裹的通义替换词，并将其替换为具体的真实值。");
      const jsonText = JSON.stringify({
        "使用方式": usage,
        "直接填名称原文列表": names,
      }, null, 2);
      return `${t("敏感信息替换列表：")}\n${jsonText}`;
    }

    sensitiveBtn.onclick = async () => {
      if (sensitiveInjectOn) { sensitiveInjectReset(); return; }
      let names = [];
      try {
        const st = await api("/api/settings");
        names = (st.sensitive_info || []).map(e => (e.name || "").trim()).filter(Boolean);
      } catch (e) {}
      if (!names.length) { toast(t("敏感信息表单为空，请先在主界面「编辑敏感信息表单」中添加"), true); return; }
      sensitiveInjectOn = true;
      sensitiveInjectText = buildSensitiveText(names);
      updateSensitiveUI();
      // 注入后提示用户开启隐私遮蔽模式（未开启时才弹）
      if (!privacyOn) showPrivacyPrompt();
    };

    // 灰色只读注入块：点击在当前视窗弹窗查看全文，避免在输入框里挤一个窄滚动块
    sensitiveBlockEl.onclick = () => {
      if (!sensitiveInjectText) return;
      showContentModal(t("敏感信息替换列表：") + t("（发送时会自动附加到消息）"), esc(sensitiveInjectText).replace(/\n/g, "<br>"));
    };
    takeoverBlockEl.onclick = () => {
      if (!takeoverPreviewText) return;
      showContentModal(t("提示Agent开始接管浏览器") + t("（发送时会自动附加到消息）"), esc(takeoverPreviewText).replace(/\n/g, "<br>"));
    };

    openBtn.onclick = async () => {
      if (openBtn.classList.contains("is-disabled")) return;
      try {
        const r = await api("/api/browser/open", { method: "POST", body: JSON.stringify({ agent_id: S.agentId, thread_id: S.threadId }) });
        if (!r.ok) { toast(r.error || t("打开浏览器失败"), true); return; }
        await refreshBrowserUI();
        await showFloating();
        showIntroPopup();
      } catch (e) { toast(e.message, true); }
    };

    hintBtn.onclick = async () => {
      if (takeoverHintOn) { takeoverHintReset(); return; }
      if (paused) { showInfoModal(t("请先点击「继续」按钮，再提示 Agent 接管浏览器。")); return; }
      takeoverHintOn = true;
      takeoverPreviewText = "";
      updateHintState();  // 先显示「正在获取…」
      try {
        // 首次抓取允许自动打开浏览器（沿用原「提示接管」行为）
        const r = await fetchPreview(true);
        const { connected, wasConnected } = await refreshBrowserUI();
        if (connected) await showFloating();
        if (connected && !wasConnected) showIntroPopup();  // 仅当本次提示自动打开了浏览器才弹
        if (!r || !r.ok || !takeoverPreviewText) {
          takeoverHintReset();
          toast((r && r.error) || t("获取当前页面内容失败"), true);
          return;
        }
        startDomPolling();
      } catch (e) { takeoverHintReset(); toast(e.message, true); }
    };

    // BID114：放弃 / 接管浏览器接管权。浏览器进程全程保留，只转移 CDP 控制权。
    ownershipBtn.onclick = async () => {
      if (isRunning) {
        toast(t("Agent 正在运行，请等本轮结束后再操作浏览器接管权"), true);
        return;
      }
      if (ownershipBtn.disabled) return;
      ownershipBtn.disabled = true;
      ownershipBtn.classList.add("is-disabled");
      try {
        if (lastConnected) {
          const r = await api("/api/browser/relinquish", {
            method: "POST",
            body: JSON.stringify({ agent_id: S.agentId, thread_id: S.threadId }),
          });
          if (!r || !r.ok) {
            toast((r && r.error) || t("放弃浏览器接管权失败"), true);
          } else {
            // 页面预览属于刚放弃的浏览器，不能继续注入到消息里。
            takeoverHintReset();
            toast(t("已放弃浏览器接管权"));
          }
        } else {
          // 点击前再同步一次状态：程序重启后本会话的普通归属浏览器可能刚被
          // status 恢复，而按钮还停留在「接管已有浏览器」。若这时直接发
          // takeover，后端会先 get() 接回那个浏览器，再报「已经有一个浏览器」。
          // 先刷新到绿灯就只更新按钮，不再发接管请求（BID115）。
          const fresh = await refreshBrowserUI();
          if (fresh.connected) return;
          const r = await api("/api/browser/takeover", {
            method: "POST",
            body: JSON.stringify({ agent_id: S.agentId, thread_id: S.threadId }),
          });
          if (!r || !r.ok) {
            toast((r && r.error) || t("接管已有浏览器失败"), true);
          } else {
            toast(t("已接管浏览器"));
            await showFloating();
          }
        }
      } catch (e) {
        toast(e.message, true);
      } finally {
        ownershipBtn.disabled = false;
        await refreshBrowserUI();
      }
    };

    updateHintState();
    updateSensitiveUI();
    updatePrivacyUI();
    // ID138：进入会话查一次；之后靠事件推送（打开 / 关闭 / 弃养 / 领养 / 暂停），
    // 不再用 setInterval 轮询浏览器状态。
    if (chatBrowserAbort) { try { chatBrowserAbort.abort(); } catch (e) { /* ignore */ } }
    const browserAbort = new AbortController();
    chatBrowserAbort = browserAbort;
    window.addEventListener("browser-occupied", onBrowserOccupied, { signal: browserAbort.signal });
    ensureBrowserEvents();
    refreshBrowserOccupied();
    await refreshBrowserUI();
    if (lastConnected) await showFloating();
  })();

  /* ================= 未发送消息缓存：恢复与保存 ================= */
  const draftInput = $("#msgInput");
  let draftTimer = null;
  if (draftInput) {
    draftInput.addEventListener("input", () => {
      clearTimeout(draftTimer);
      draftTimer = setTimeout(() => { draftTimer = null; saveDraft(S.agentId, draftInput.value); }, DRAFT_DEBOUNCE_MS);
    });
    // 退出会话 / 关闭浏览器 / 退出托盘程序时兜底落盘（同步 keepalive，不依赖防抖）
    draftFlushFn = () => {
      if (draftTimer) { clearTimeout(draftTimer); draftTimer = null; }
      saveDraftKeepalive(S.agentId, draftInput.value);
    };
    if (draftMemCache[S.agentId] !== undefined) {
      if (draftMemCache[S.agentId] && !draftInput.value) draftInput.value = draftMemCache[S.agentId];
    } else {
      try {
        const d = await api(`/api/drafts/${encodeURIComponent(S.agentId)}`);
        const txt = (d && d.text) || "";
        draftMemCache[S.agentId] = txt;
        if (txt && !draftInput.value) draftInput.value = txt;
      } catch (e) { /* 无缓存或读取失败，忽略 */ }
    }
  }
  // 彩色输入层要在草稿恢复之后挂载，否则首帧镜像拿不到已恢复的文本。
  setupMsgHighlight();

  const zoomPctEl = $("#zoomPct");
  const updateZoomLabel = () => { if (zoomPctEl) zoomPctEl.textContent = zoomPct + "%"; };
  updateZoomLabel();
  $("#zoomOut").onclick = () => { changeZoom(-10); updateZoomLabel(); };
  $("#zoomIn").onclick = () => { changeZoom(10); updateZoomLabel(); };
  const rZoomPctEl = $("#rZoomPct");
  const updateReasoningZoomLabel = () => { if (rZoomPctEl) rZoomPctEl.textContent = reasoningZoomPct + "%"; };
  updateReasoningZoomLabel();
  $("#rZoomOut").onclick = () => { changeReasoningZoom(-10); updateReasoningZoomLabel(); };
  $("#rZoomIn").onclick = () => { changeReasoningZoom(10); updateReasoningZoomLabel(); };
  $("#msgDirBtn").onclick = (e) => toggleMsgDrawer(e, splitMode
    ? { rootEl: mainPaneWrap, historyEl: $("#historyMd"), geomKey: SPLIT_MSG_DRAWER_KEY, side: "main", boundsEl: mainPaneWrap }
    : {});
  $("#proactiveSummaryBtn").onclick = () => openProactiveSummary();

  /* ================= 编辑模式（共享控制器接线） ================= */
  // 编辑模式本体的 UI/交互在模块级 createHistoryEditor 里（会话页与快照页共用同一份，
  // 避免两套行为漂移）；这里只提供「取数 / 写回 / 重拉」三件事，并在下方创建控制器。
  let editModeBtn = null;
  let editModeBadge = null;

  // 取原始消息：主图 / 子图（与快照视图的 fetchMessages 返回形态保持一致）
  async function fetchRawMessagesForEdit() {
    const base = `/api/agents/${encodeURIComponent(S.agentId)}/threads/${encodeURIComponent(S.threadId)}`;
    const isSub = !!sel.value;
    const url = isSub
      ? `${base}/subgraphs/${encodeURIComponent(sel.value)}/messages`
      : `${base}/messages`;
    const r = await api(url);
    return { messages: r.messages || [], subName: isSub ? sel.value : null };
  }

  function submitEditRequest(req, onStage, scope) {
    const scopeAgentId = (scope && scope.agentId) || S.agentId;
    const scopeThreadId = (scope && scope.threadId) || S.threadId;
    return new Promise((resolve) => {
      const proto = location.protocol === "https:" ? "wss" : "ws";
      const s = new WebSocket(`${proto}://${location.host}/api/agents/${encodeURIComponent(scopeAgentId)}/threads/${encodeURIComponent(scopeThreadId)}/chat`);
      let settled = false;
      let writeTimer = null;
      let editSent = false;
      const finish = (res) => {
        if (settled) return;
        settled = true;
        if (writeTimer) clearTimeout(writeTimer);
        try { s.close(); } catch (e) {}
        resolve(res);
      };
      // 超时只覆盖「写入」阶段：等后端发出 status:ready（运行时/模型就绪）后才开始计时。
      const startWriteTimer = () => {
        if (writeTimer) clearTimeout(writeTimer);
        writeTimer = setTimeout(
          () => finish({ ok: false, reason: t("写入超时（超过 30 秒未完成），请重试。") }),
          EDIT_WRITE_TIMEOUT_MS,
        );
      };
      s.onopen = () => s.send(JSON.stringify({ type: "attach", run_id: "", since: 0 }));
      s.onmessage = (ev) => {
        let m;
        try { m = JSON.parse(ev.data); } catch (e) { return; }
        // 编辑请求也走会话中枢：先 attach（拿到当前运行快照/回放），
        // replay_done 后再发 edit；若当前有运行，后端会返回「上一轮仍在运行」。
        if (m.type === "replay_done") {
          if (!editSent) {
            editSent = true;
            try { s.send(JSON.stringify({ type: "edit", request: req })); }
            catch (e) { finish({ ok: false, reason: t("连接已断开，写入未完成。") }); }
          }
          return;
        }
        if (m.type === "run_state" || m.type === "text" || m.type === "reasoning"
          || m.type === "phase" || m.type === "tool_call" || m.type === "tool_result"
          || m.type === "subgraph_start" || m.type === "subgraph_end"
          || m.type === "sub_agents" || m.type === "stopping" || m.type === "backfill") {
          return;
        }
        if (m.type === "status" && editSent && m.status === "loading") {
          if (onStage) onStage("loading");
        } else if (m.type === "status" && editSent && m.status === "ready") {
          if (onStage) onStage("writing");
          startWriteTimer();
        } else if (m.type === "done") {
          finish({ ok: true });
        } else if (m.type === "error") {
          finish({ ok: false, reason: m.message || t("未知错误") });
        }
      };
      s.onerror = () => finish({ ok: false, reason: t("无法连接到服务端，请确认程序仍在运行后重试。") });
      s.onclose = () => finish({ ok: false, reason: t("连接已断开，写入未完成。") });
    });
  }

  async function refreshHistory() {
    const pane = $("#historyPane");
    const anchor = captureMsgAnchor(pane);
    try {
      const base = `/api/agents/${encodeURIComponent(S.agentId)}/threads/${encodeURIComponent(S.threadId)}`;
      const h = sel.value
        ? await api(`${base}/subgraphs/${encodeURIComponent(sel.value)}/history`)
        : await api(`${base}/history`);
      setHistoryHtml(historyEl, h.markdown);
      injectExportButtons(historyEl);
      restoreMsgAnchor(anchor, pane);
    } catch (e) {
      historyEl.innerHTML = `<div class="muted">${t("（无历史）")}</div>`;
    }
  }

  async function leaveChatView() {
    // 调整宽度模式下点「返回会话」：按需求先退出该模式（按当前窗口大小保存一次）再离开。
    if (chatWidthCtl && chatWidthCtl.isAdjusting()) {
      try { chatWidthCtl.exit(true); } catch (e) { /* ignore */ }
    }
    if ((editor && editor.isOn()) || (refEditor && refEditor.isOn())) {
      const ans = await askConfirm(t("当前处于编辑模式，请先退出编辑模式后再离开。是否退出编辑模式？"));
      if (ans !== "yes") return;
      if (splitMode) await exitEditMode();
      else if (editor) await editor.exit();
    }
    flushCurrentDraft();
    flushChatScrollAnchors();
    draftFlushFn = null;
    goThreads(S.agentId, S.agentName);
  }

  const historyEl = $("#historyMd");
  // 本会话的持久流：切出视图时不销毁，回来时复用同一份 DOM / 缓冲。
  const stream = getSessionStream(S.agentId, S.agentName, S.threadId);
  mainStreamRef = stream;
  activeSessionStream = stream;
  activeChatStreams.push(stream);
  const scrollToLastUserMsg = () => {
    const blocks = historyEl.querySelectorAll(".user-msg-block");
    if (blocks.length) {
      blocks[blocks.length - 1].scrollIntoView({ block: "start" });
      return;
    }
    const pane = $("#historyPane");
    const stats = historyEl.querySelector("#stats-anchor");
    if (!stats || !pane) return;
    const pr = pane.getBoundingClientRect();
    const sr = stats.getBoundingClientRect();
    pane.scrollTop = Math.max(0, pane.scrollTop + (sr.top - pr.top) - pane.clientHeight);
  };
  try {
    if (stream.baseHtml != null) {
      // 同一页面内切走再回来：直接用离开时的静态基线 + 仍在持有的流式 DOM，
      // 避免把当前这一轮的流式内容再从 /history 渲染一遍。
      historyEl.innerHTML = stream.baseHtml;
      injectExportButtons(historyEl);
      // 快照可能是「配对符号开关 / 颜色池」变更前留下的：按当前设置重新着色，避免整段无颜色。
      pairRepairDom(historyEl, "render");
      if (stream.replyEl) historyEl.appendChild(stream.replyEl);
      stream.renderStream();
    } else {
      const h = await api(`/api/agents/${encodeURIComponent(S.agentId)}/threads/${encodeURIComponent(S.threadId)}/history`);
      setHistoryHtml(historyEl, h.markdown);
      injectExportButtons(historyEl);
      const pane = $("#historyPane");
      const saved = readChatScrollAnchor(S.agentId, S.threadId);
      if (saved && pane) restorePaneAnchor(pane, saved);
      else scrollToLastUserMsg();
    }
  } catch (e) { historyEl.innerHTML = `<div class="muted">${t("（无历史）")}</div>`; }
  // 视口位置持久化：离开会话 / 关闭窗口 / 退出托盘后再打开仍回到上次那一行。
  bindChatScrollPersistence($("#historyPane"), S.agentId, S.threadId);

  const sel = $("#subgraphSel");
  try {
    const subs = await api(`/api/agents/${encodeURIComponent(S.agentId)}/threads/${encodeURIComponent(S.threadId)}/subgraphs`);
    subs.forEach(s => { const o = document.createElement("option"); o.value = s.node_name; o.textContent = s.node_name; sel.appendChild(o); });
    // 配置读取失败时兜底：确实有子图数据就把下拉显示出来
    if (!mainHasSubs && subs.length && sel) sel.style.display = "";
  } catch (e) { /* 无子图 */ }

  const input = $("#msgInput"), sendBtn = $("#sendBtn"), stopBtn = $("#stopBtn");

  editModeBtn = $("#editModeBtn");
  editModeBadge = $("#editModeBadge");
  editor = createHistoryEditor({
    historyEl,
    editBtn: splitMode ? null : editModeBtn,
    badgeEl: splitMode ? null : editModeBadge,
    scopeKey: () => `chat:${S.threadId}`,
    getSettings: () => settingsCache || {},
    fetchMessages: fetchRawMessagesForEdit,
    submitEdit: submitEditRequest,
    reload: refreshHistory,
    paneEl: () => $("#historyPane"),
    shared: sharedEdit,
    popupOpts: splitMode
      ? { sizeKey: SPLIT_EDIT_POPUP_KEY, sizeSide: "main", sizeRatio: true }
      : null,
    onModeChange: splitMode ? () => updateSplitEditBar() : null,
  });
  editor.bind();
  const memoryBtn = $("#memoryStoreBtn");
  if (memoryBtn) {
    // 命名空间不同时按钮被搬进主列分裂栏，浮层也只盖主列；相同时保持合并，
    // 用全局居中弹窗（分屏模式下几何仍单独落盘，见 modalGeomScope）。
    memoryBtn.onclick = (!sameStoreNs && splitMode)
      ? () => openMemoryStoreModal({ agentId: S.agentId, side: "main", scopeEl: mainPaneWrap })
      : () => openMemoryStoreModal();
  }
  const sessionPromptBtn = $("#editSessionPromptBtn");
  if (sessionPromptBtn) {
    sessionPromptBtn.onclick = () => openSessionPromptModal(commonPromptRef, (ref, text) => {
      commonPromptRef = ref || "";
      commonPromptText = text || "";
      if (!commonPromptText) commonPromptOn = false;   // 清空/指向的条目被删：回到「未设置」，按钮变灰不可点
      refreshCommonPromptUI();
    });
  }
  // 「将本地PDF转换为md」「将本地md转换为HTML」按钮（位于「编辑会话常用prompt」左侧，
  // PDF 按钮在 md 按钮左边）；显隐已在上面按设置处理。
  const localPdfBtn = $("#localPdfConvertBtn");
  if (localPdfBtn) localPdfBtn.onclick = () => convertLocalPdf(localPdfBtn);
  const localMdBtn = $("#localMdConvertBtn");
  if (localMdBtn) localMdBtn.onclick = () => convertLocalMd(localMdBtn);
  const delAllMsgBtn = $("#delAllMsgBtn");
  if (delAllMsgBtn) delAllMsgBtn.onclick = () => triggerCleanAll();

  /* ================= 参考会话列（分屏；只读参照，不承载发送） ================= */
  if (splitMode && refPaneWrap) {
    const refAgentId = attachEntry.agentId;
    const refThreadId = attachEntry.threadId;
    const refAgentName = (refCfg && refCfg.name) || attachEntry.agentName || refAgentId;
    const refPane = refPaneEl;
    // 自附着（A 附着 A）时主列已占用全局 SessionStream，参考列另建一条独立流：
    // 两条 WebSocket 都 attach 到同一会话中枢，各自渲染，互不抢 DOM。
    refStream = selfAttachMode
      ? new SessionStream(S.agentId, S.agentName, S.threadId)
      : getSessionStream(refAgentId, refAgentName, refThreadId);
    if (selfAttachMode) refStream._ownedByView = true;
    activeChatStreams.push(refStream);
    let refStatusMode = "idle";

    async function refreshRefHistory() {
      const anchor = captureMsgAnchor(refPane);
      try {
        const base = `/api/agents/${encodeURIComponent(refAgentId)}/threads/${encodeURIComponent(refThreadId)}`;
        const sub = refSubgraphSel ? refSubgraphSel.value : "";
        const h = sub
          ? await api(`${base}/subgraphs/${encodeURIComponent(sub)}/history`)
          : await api(`${base}/history?retractable=0`);
        setHistoryHtml(refHistoryEl, h.markdown);
        injectExportButtons(refHistoryEl);
        restoreMsgAnchor(anchor, refPane);
      } catch (e) {
        refHistoryEl.innerHTML = `<div class="muted">${t("（无历史）")}</div>`;
      }
    }

    async function fetchRefRawMessagesForEdit() {
      const base = `/api/agents/${encodeURIComponent(refAgentId)}/threads/${encodeURIComponent(refThreadId)}`;
      const sub = refSubgraphSel ? refSubgraphSel.value : "";
      const url = sub
        ? `${base}/subgraphs/${encodeURIComponent(sub)}/messages`
        : `${base}/messages`;
      const r = await api(url);
      return { messages: r.messages || [], subName: sub || null };
    }

    refEditor = createHistoryEditor({
      historyEl: refHistoryEl,
      editBtn: null,
      // 编辑模式徽标只在合并栏出现一份（updateSplitEditBar 统一刷新），参考列不再自带。
      badgeEl: null,
      scopeKey: () => `chat:${refThreadId}`,
      getSettings: () => settingsCache || {},
      fetchMessages: fetchRefRawMessagesForEdit,
      submitEdit: (req, onStage) => submitEditRequest(req, onStage, { agentId: refAgentId, threadId: refThreadId }),
      reload: refreshRefHistory,
      paneEl: () => refPane,
      shared: sharedEdit,
      popupOpts: { sizeKey: SPLIT_EDIT_POPUP_KEY, sizeSide: "ref", sizeRatio: true },
      onModeChange: () => updateSplitEditBar(),
    });
    refEditor.bind();

    // 参考列的消息目录（只读本列历史，浮层限制在本列）
    const refMsgDirBtn = $("#refMsgDirBtn");
    if (refMsgDirBtn) {
      refMsgDirBtn.onclick = (e) => toggleMsgDrawer(e, {
        rootEl: refPaneWrap,
        historyEl: refHistoryEl,
        geomKey: SPLIT_MSG_DRAWER_KEY,
        side: "ref",
        boundsEl: refPaneWrap,
      });
    }
    // 记忆命名空间不同 → 参考列自己的记忆库入口（浮层限制在本列）
    const refMemBtn = $("#refMemoryStoreBtn");
    if (refMemBtn) {
      refMemBtn.onclick = () => openMemoryStoreModal({ agentId: refAgentId, side: "ref", scopeEl: refPaneWrap });
    }

    const setRefStatus = (mode, actor) => {
      refStatusMode = mode || "idle";
      setStatusIndicatorEl($("#refStatusInd"), mode, actor);
    };

    // 参考列的历史/子会话/常驻流都放在后台异步加载：即使参考会话的数据库很慢，
    // 也不会阻塞主会话的发送按钮、编辑按钮与其它交互绑定。
    (async () => {
      const initAlive = () => viewToken === chatViewSeq && S.view === "chat" && !!refPaneWrap && refPaneWrap.isConnected;
      // 初始历史：与主列同款（有常驻流基线就复用它，否则拉 /history）；
      // 有落盘的视口锚点就恢复，否则默认停在最新一条（参考用，通常关心末尾）。
      try {
        if (refStream.baseHtml != null) {
          refHistoryEl.innerHTML = refStream.baseHtml;
          injectExportButtons(refHistoryEl);
          pairRepairDom(refHistoryEl, "render");
          // 参考列只读：主列留下的撤回图标不显示。
          refHistoryEl.querySelectorAll(".retract-btn").forEach((n) => n.remove());
          if (refStream.replyEl) refHistoryEl.appendChild(refStream.replyEl);
          refStream.renderStream();
        } else {
          const h = await api(`/api/agents/${encodeURIComponent(refAgentId)}/threads/${encodeURIComponent(refThreadId)}/history?retractable=0`);
          if (!initAlive()) return;
          setHistoryHtml(refHistoryEl, h.markdown);
          injectExportButtons(refHistoryEl);
          const saved = readChatScrollAnchor(refAgentId, refThreadId);
          if (saved) restorePaneAnchor(refPane, saved);
          else refPane.scrollTop = refPane.scrollHeight;
        }
      } catch (e) {
        if (!initAlive()) return;
        // /history 在没有 checkpoint 的空会话上也会 404（并不代表会话不存在），
        // 因此这里只显示「无历史」，不据此取消附着。
        refHistoryEl.innerHTML = `<div class="muted">${t("（无历史）")}</div>`;
      }
      if (!initAlive()) return;
      bindChatScrollPersistence(refPane, refAgentId, refThreadId);

      // 参考列的子会话下拉（是否显示由该 multi-agent 是否配置了子 agent 决定）
      if (refSubgraphSel) {
        try {
          const subs = await api(`/api/agents/${encodeURIComponent(refAgentId)}/threads/${encodeURIComponent(refThreadId)}/subgraphs`);
          if (!initAlive()) return;
          subs.forEach((s) => {
            const o = document.createElement("option");
            o.value = s.node_name;
            o.textContent = s.node_name;
            refSubgraphSel.appendChild(o);
          });
          if (!refHasSubs && subs.length) refSubgraphSel.style.display = "";
        } catch (e) { /* 无子图 */ }
        refSubgraphSel.onchange = async () => {
          await refreshRefHistory();
          if (refEditor && refEditor.isOn()) { refEditor.clearEdits(); await refEditor.refreshData(); }
        };
      }

      // 参考列历史/子会话都就绪后，编辑模式才把参考列纳入（避免初始渲染与编辑态互相覆盖）。
      if (!initAlive()) return;
      refColumnReady = true;

      // 把参考列的持久流挂到本列 DOM。运行事件/回放/重连全部沿用 SessionStream，
      // 所以「附着时参考会话正在流式」「两边同时流式」都能正确显示。
      refStream.attachView({
        historyEl: refHistoryEl,
        paneEl: refPane,
        reportActive: false,
        setRunning: (r, status, actor) => {
          if (refSubgraphSel) refSubgraphSel.disabled = r;
          if (r) setRefStatus(status || "thinking", actor);
          else setRefStatus("idle");
        },
        markStopping: () => {},
        updateSendState: () => {},
        onDone: () => {},
        setStatus: (mode, actor) => setRefStatus(mode, actor),
        getStatusMode: () => refStatusMode,
        isPinned: () => (refPinCtl ? refPinCtl.isPinned() : false),
        // 参考列 = 只读参照列：拉 /history 时带 ?retractable=0，绝不显示「撤回」图标。
        refSide: true,
      }).catch(() => {});
    })().catch(() => { /* 参考列加载失败不影响主列 */ });
  }

  /* ================= 分屏编辑模式：一个按钮控制两列 =================
     · 正在流式输出的一列不允许进入编辑模式；两边都在跑则不进入；
     · 退出时只提交一次确认（两列一起），各自把改动交给后端；
     · 绿色粒子提示：两边都生效 → 屏幕正中；只有一边生效 → 该列正中。 */
  updateSplitEditBar = function () {
    if (!splitMode) return;
    const mainOn = !!(editor && editor.isOn());
    const refOn = !!(refEditor && refEditor.isOn());
    const on = mainOn || refOn;
    if (editModeBtn) {
      editModeBtn.textContent = on ? `✏️ ${t("退出编辑模式")}` : `✏️ ${t("进入编辑模式")}`;
      editModeBtn.classList.toggle("btn-exit-edit", on);
    }
    if (!editModeBadge) return;
    if (!on) { editModeBadge.style.display = "none"; return; }
    editModeBadge.style.display = "";
    const modes = [editor ? editor.mode() : "off", refEditor ? refEditor.mode() : "off"];
    if (modes.includes("loading")) {
      editModeBadge.textContent = `⏳ ${t("加载模型中")}`;
      editModeBadge.className = "edit-mode-badge loading";
    } else if (modes.includes("writing")) {
      editModeBadge.textContent = `✏️ ${t("写入中")}`;
      editModeBadge.className = "edit-mode-badge writing";
    } else {
      editModeBadge.textContent = `✏️ ${t("编辑模式")}`;
      editModeBadge.className = "edit-mode-badge";
    }
  };

  async function exitEditMode() {
    const mainOn = !!(editor && editor.isOn());
    const refOn = !!(refEditor && refEditor.isOn());
    if (!mainOn && !refOn) return;
    const mainHadEdits = mainOn && editor.hasEdits();
    const refHadEdits = refOn && refEditor.hasEdits();
    let submit = false;
    if (mainHadEdits || refHadEdits) {
      const prompt = (mainOn && refOn)
        ? t("是否提交对历史消息的更改（左右两列的改动会一起提交）")
        : t("是否提交对历史消息的更改");
      const ans = await askConfirm(prompt);
      submit = ans === "yes";
    }
    let mainOk = true, refOk = true;
    if (selfAttachMode && mainOn && refOn) {
      // 自附着：两列是同一份会话、共用同一份编辑缓存，只提交一次（主列），
      // 参考列只退出编辑态并重拉历史，避免同一批改动被提交两遍。
      const r = await editor.exitWith(submit);
      mainOk = !!r.ok;
      const rr = await refEditor.exitWith(false);
      refOk = !!rr.ok;
    } else {
      if (mainOn) { const r = await editor.exitWith(submit); mainOk = !!r.ok; }
      if (refOn) { const r = await refEditor.exitWith(submit); refOk = !!r.ok; }
    }
    updateSplitEditBar();
    if (submit) {
      if (selfAttachMode) {
        // 共用缓存：编辑模式进入过的那一列决定粒子位置；两列都进入过 → 屏幕正中。
        const applied = mainOn ? mainOk : refOk;
        if (applied) {
          const centerEl = (mainOn && refOn) ? null : (mainOn ? mainPaneWrap : refPaneWrap);
          showAppliedBubble(centerEl);
        }
      } else {
        const mainApplied = mainHadEdits && mainOk;
        const refApplied = refHadEdits && refOk;
        if (mainApplied || refApplied) {
          const bothApplied = mainOn && refOn && mainApplied && refApplied;
          const centerEl = bothApplied ? null : (mainApplied ? mainPaneWrap : refPaneWrap);
          showAppliedBubble(centerEl);
        }
      }
    }
  }

  async function toggleSplitEditMode() {
    const mainOn = !!(editor && editor.isOn());
    const refOn = !!(refEditor && refEditor.isOn());
    if (mainOn || refOn) { await exitEditMode(); return; }
    if (!refColumnReady) {
      toast(t("参考会话加载中，请稍候…"), true);
      return;
    }
    // 正在流式输出的会话不允许进入编辑模式。用 stream.isBusy() 而不是 isRunning，
    // 避免刚进视图、主列 attach 尚未完成时 isRunning 还是 false 的短窗口。
    const canMain = !(stream && stream.isBusy());
    const canRef = refColumnReady && !!refEditor && !(refStream && refStream.isBusy());
    if (!canMain && !canRef) {
      toast(t("两个会话都在流式输出中，暂不能进入编辑模式"), true);
      return;
    }
    // 自附着时两列共用 edits：新一轮编辑开始前先清空，避免上一轮残留。
    if (sharedEdit) sharedEdit.edits.length = 0;
    if (canMain) await editor.enter();
    if (canRef) await refEditor.enter();
    updateSplitEditBar();
  }

  if (editModeBtn) {
    editModeBtn.onclick = () => {
      if (!splitMode) { editor.toggle(); return; }
      toggleSplitEditMode();
    };
  }
  if (splitMode) updateSplitEditBar();

  function updateSendState() {
    // 浏览器接管提示正在获取页面内容时，禁止发送（否则消息会缺少页面内容）。
    const takeoverFetching = takeoverHintOn && !takeoverPreviewText;
    sendBtn.disabled = isRunning || !!sel.value || takeoverFetching;
  }

  sel.onchange = async () => {
    updateSendState();
    if (!sel.value) {
      closeEditPopup();
      if (!splitMode) { renderChatView(); return; }
      await refreshHistory();
      if (editor && editor.isOn()) { editor.clearEdits(); await editor.refreshData(); }
      return;
    }
    try {
      const h = await api(`/api/agents/${encodeURIComponent(S.agentId)}/threads/${encodeURIComponent(S.threadId)}/subgraphs/${encodeURIComponent(sel.value)}/history`);
      setHistoryHtml($("#historyMd"), h.markdown);
      injectExportButtons($("#historyMd"));
      if (editor && editor.isOn()) { editor.clearEdits(); await editor.refreshData(); }
    } catch (e) { toast(e.message, true); }
  };

  function setRunning(r, status = "thinking", actor = null) {
    isRunning = r;
    sel.disabled = r;
    updateSendState();
    if (r) setStatusIndicator(status, actor || t("主 agent")); else setStatusIndicator("idle");
    // 停止按钮：运行时显示；每次进入/退出都复位「停止」文案与可点状态，
    // 避免上一轮「停止中」的灰态残留到下一轮。
    stopBtn.style.display = r ? "" : "none";
    stopBtn.disabled = false;
    stopBtn.textContent = t("停止");
    stopBtn.classList.remove("stopping");
  }

  function showDoneBubble() {
    const b = $("#doneBubble");
    if (!b) return;
    const pane = $("#inputPane");
    b.textContent = t("✅ 回复已完成");
    b.style.bottom = (pane ? pane.offsetHeight + 10 : 160) + "px";
    b.style.display = "inline-flex";
    clearTimeout(b._t);
    b._t = setTimeout(() => { b.style.display = "none"; }, 4000);
    getSettings().then(s => playSound(s.notification_sound)).catch(() => playSound("ber"));
  }

  // 失败/中断回填气泡的挂起项与显隐逻辑在模块级（见 renderChatView 之前的
  // pendingFailMsg / showFailBubble / hideFailBubble）：运行可以活过本视图。

  // 编辑模式中有未保存改动时点「发送」：不发送，仅在发送按钮上方提示。
  let editSendWarnTimer = null;
  function showEditSendWarn() {
    const b = $("#editSendWarnBubble");
    if (!b) return;
    b.textContent = t("编辑模式中有未保存的修改，请先退出编辑模式并提交或撤销改动后再发送。");
    b.style.display = "block";
    clearTimeout(editSendWarnTimer);
    editSendWarnTimer = setTimeout(() => { b.style.display = "none"; }, 4000);
  }

  let sendBusy = false;
  async function send() {
    const raw = input.value;
    // 本次发送所属会话：await 之后 S 可能已被用户切走，回填气泡必须记住「出事的那条会话」。
    const sendScope = { agentId: S.agentId, threadId: S.threadId };
    if (sendBusy || isRunning) return;
    // 调整会话宽度模式下所有操作按钮都置灰：这里兜底 Enter 键路径，避免误发消息。
    if (chatWidthCtl && chatWidthCtl.isAdjusting()) return;
    // 浏览器接管提示已开启但页面内容仍在获取：暂不允许发送（按钮此时也是置灰的，
    // 这里兜底 Enter 键路径），避免发出不含页面内容的消息让 LLM 摸不着头脑。
    if (takeoverHintOn && !takeoverPreviewText) { toast(t("正在获取当前页面内容，请稍候…")); return; }
    // 代码输入模式下 Tab 插入的是真正的制表符：textarea 用 tab-size:4 显示成 4 空格宽，
    // 但退格/选区替换/撤销都由浏览器原生按「一个缩进」处理。发送时再统一展开成 4 个空格
    // （见下方 userText 口径），因此模型收到的仍是缩进敏感的 4 空格文本。
    const userTextRaw = raw.replace(/\s+$/, "");
    const userText = userTextRaw.replace(/\t/g, "    ");
    const injectDate = dateInjectAvailable && dateInjectOn;
    const injectTime = timeInjectAvailable && timeInjectOn;
    const injectCommon = commonPromptEnabled && commonPromptOn && !!commonPromptText;
    const injectTakeover = takeoverHintOn && !!takeoverPreviewText;
    const injectSensitive = sensitiveInjectOn && !!sensitiveInjectText;
    // 开启日期/时间注入 / 常用 prompt 注入 / 浏览器接管提示 / 敏感信息注入后，允许「空输入」发送
    if (!userTextRaw.trim() && !injectDate && !injectTime && !injectCommon && !injectTakeover && !injectSensitive) return;
    // 编辑模式：有未保存改动则提示、不发送；无改动则先自动退出编辑模式（与「退出编辑模式」
    // 按钮同一套逻辑），再走正常发送流程，避免在编辑态 DOM 上发送导致流式回复不显示。
    if (editor && editor.isOn()) {
      if (editor.hasEdits()) { showEditSendWarn(); return; }
      sendBusy = true;
      try { await editor.exit(); }
      catch (e) { sendBusy = false; toast(e.message, true); return; }
      finally { sendBusy = false; }
    }
    // 前缀按「日期 → 时间 → 常用prompt → 用户输入」拼接，与输入框上方灰色提示从上到下的顺序一致
    const parts = [];
    if (injectDate) parts.push(datePromptText());
    if (injectTime) parts.push(timePromptText());
    if (injectCommon) parts.push(commonPromptText);
    if (userText) parts.push(userText);
    let content = parts.join("\n");
    // 敏感信息替换列表：追加到用户消息之后（发送成功后自动关闭）
    if (injectSensitive) content = content ? content + "\n" + sensitiveInjectText : sensitiveInjectText;
    // 浏览器接管提示：把当前聚焦标签页内容（已包裹）追加到用户消息之后
    if (injectTakeover) content = content ? content + "\n" + takeoverPreviewText : takeoverPreviewText;
    // 发出后立即清空输入框与草稿：用户可在流式进行时输入下一条，两者互不影响
    input.value = "";
    syncMsgHighlight();
    if (draftTimer) { clearTimeout(draftTimer); draftTimer = null; }
    saveDraft(S.agentId, "");
    // 新一轮发送只收掉「本会话」上一轮遗留的失败气泡；别的会话的挂起项保留，
    // 等用户回到那里时再提示（否则会静默丢掉一条本该可回填的消息）。
    if (!pendingFailMsg || (pendingFailMsg.agentId === sendScope.agentId && pendingFailMsg.threadId === sendScope.threadId)) {
      hideFailBubble();
    }
    setRunning(true);
    stream.beginRun(historyEl);
    // 发送后自动下滑到最新消息并跟随流式输出；鼠标上滑后 atBottom 变 false，自动停止跟随
    if (!(settingsCache && settingsCache.auto_scroll_on_send === false)) {
      const pane = $("#historyPane");
      if (pane) pane.scrollTop = pane.scrollHeight;
    }
    const ok = await openChatWs(content);
    if (ok) {
      // 浏览器接管提示 / 敏感信息替换列表 / 常用 prompt 为「一次性状态」：发送成功后自动关闭
      if (takeoverHintOn && takeoverHintReset) takeoverHintReset();
      if (sensitiveInjectOn && sensitiveInjectReset) sensitiveInjectReset();
      if (injectCommon) resetCommonPrompt();
      // 软取消（停止中 → 本轮回 done）不播「回复已完成」气泡与提示音。
      // 正常完成的气泡由 SessionStream 的 done → view.onDone 统一触发（即使从别处触发也能提示）。
      // 停止后修复削掉了还没被消费的用户消息：提示是否回填（复用失败回填气泡）。
      if (ok.backfill) showFailBubble(userTextRaw, sendScope);
    } else {
      // 真正的失败（连接断开 / 后端 error）：气泡提示是否回填原发送信息。
      // 软取消不再走这里（会正常收到 done）。
      // resendSafe 来自后端 error 事件（只读确认 checkpoint 尾部就是这条还没被回复的
      // 用户消息）：为真时气泡里补一句「可以直接原样重发、程序会自动去重」，
      // 免得用户怕消息重复而不敢重发。
      showFailBubble(userTextRaw, sendScope, { resendSafe: stream.resendSafe });
    }
  }

  async function openProactiveSummary() {
    if ((editor && editor.isOn()) || (refEditor && refEditor.isOn())) {
      toast(t("请先退出编辑模式后再操作"), true);
      return;
    }
    const sub = sel.value;
    const custom = !!(settingsCache && settingsCache.proactive_summary_custom_percent);
    if (!custom) {
      if (sub) triggerSubAgentProactiveSummary(sub);
      else triggerProactiveSummary();
      return;
    }
    let total = 0;
    try {
      const q = sub ? `?sub_agent=${encodeURIComponent(sub)}` : "";
      const r = await api(`/api/agents/${encodeURIComponent(S.agentId)}/threads/${encodeURIComponent(S.threadId)}/token-usage${q}`);
      total = (r && r.total_tokens) || 0;
    } catch (e) { /* 取不到 token 数就按 0 估算，不阻断流程 */ }
    const pct = await askSummaryPercent((settingsCache && settingsCache.summary_token_percent) || 20, total, {
      // 主动全量总结按钮在分屏时属于主列分裂栏：百分比设置框也限制在主列内。
      scopeEl: splitMode ? mainPaneWrap : null,
      side: "main",
    });
    if (pct == null) return;
    if (sub) triggerSubAgentProactiveSummary(sub, pct);
    else triggerProactiveSummary(pct);
  }

  async function triggerProactiveSummary(summaryPercent = null) {
    if (isRunning) return;
    setRunning(true, "loading");
    stream.beginRun(historyEl);
    const ok = await openChatWs("", true, null, summaryPercent);
    if (ok) {
      // 原地刷新历史，避免整页 render() 造成闪屏
      stream.releaseReply();
      try {
        const h = await api(`/api/agents/${encodeURIComponent(S.agentId)}/threads/${encodeURIComponent(S.threadId)}/history`);
        setHistoryHtml(historyEl, h.markdown);
        injectExportButtons(historyEl);
        sel.value = "";
        while (sel.options.length > 1) sel.remove(1);
        const subs = await api(`/api/agents/${encodeURIComponent(S.agentId)}/threads/${encodeURIComponent(S.threadId)}/subgraphs`);
        subs.forEach(s => { const o = document.createElement("option"); o.value = s.node_name; o.textContent = s.node_name; sel.appendChild(o); });
        scrollToLastUserMsg();
      } catch (e) {
        historyEl.innerHTML = `<div class="muted">${t("（无历史）")}</div>`;
      }
      setRunning(false);
    } else {
      setRunning(false);
      toast(t("主动全量总结失败"), true);
    }
  }

  async function triggerSubAgentProactiveSummary(subAgent, summaryPercent = null) {
    if (isRunning) return;
    if (!subAgent) { toast(t("请先选择要总结的子 agent"), true); return; }
    setRunning(true, "loading");
    stream.beginRun(historyEl);
    const ok = await openChatWs("", false, subAgent, summaryPercent);
    if (ok) {
      stream.releaseReply();
      try {
        const h = await api(`/api/agents/${encodeURIComponent(S.agentId)}/threads/${encodeURIComponent(S.threadId)}/subgraphs/${encodeURIComponent(subAgent)}/history`);
        setHistoryHtml(historyEl, h.markdown);
        injectExportButtons(historyEl);
        scrollToLastUserMsg();
      } catch (e) {
        historyEl.innerHTML = `<div class="muted">${t("（无历史）")}</div>`;
      }
      setRunning(false);
    } else {
      setRunning(false);
      toast(t("主动全量总结失败"), true);
    }
  }

  async function triggerCleanAll() {
    if (isRunning) return;
    if ((editor && editor.isOn()) || (refEditor && refEditor.isOn())) {
      toast(t("请先退出编辑模式后再操作"), true);
      return;
    }
    // 三种选择（从左到右）：否 / 归档为快照后删除 / 直接删除。
    const ans = await askConfirm(
      t("删除全部历史消息后不可恢复。可先归档为快照再删除，或直接删除。"),
      {
        // 该按钮在分屏时属于主列分裂栏：确认框也限制在主列内，不越过中间分隔线。
        scopeEl: splitMode ? mainPaneWrap : null,
        side: "main",
        buttons: [
          { v: "no", label: t("否") },
          { v: "archive", label: t("归档为快照后删除"), soft: true },
          { v: "delete", label: t("直接删除"), primary: true },
        ],
      }
    );
    if (ans !== "archive" && ans !== "delete") return;
    const archive = ans === "archive";
    // 待删除的历史中包含编辑态正在编辑的消息，直接退出编辑模式（放弃未提交的改动）。
    if (editor && editor.isOn()) editor.leave();
    setRunning(true, "loading");
    stream.beginRun(historyEl);
    const ok = await openChatWs("", false, null, null, archive ? "archive" : true);
    if (ok) {
      // 原地刷新历史，避免整页 render() 造成闪屏
      stream.releaseReply();
      try {
        const h = await api(`/api/agents/${encodeURIComponent(S.agentId)}/threads/${encodeURIComponent(S.threadId)}/history`);
        setHistoryHtml(historyEl, h.markdown);
        injectExportButtons(historyEl);
        sel.value = "";
        while (sel.options.length > 1) sel.remove(1);
        const subs = await api(`/api/agents/${encodeURIComponent(S.agentId)}/threads/${encodeURIComponent(S.threadId)}/subgraphs`);
        subs.forEach(s => { const o = document.createElement("option"); o.value = s.node_name; o.textContent = s.node_name; sel.appendChild(o); });
        scrollToLastUserMsg();
      } catch (e) {
        historyEl.innerHTML = `<div class="muted">${t("（无历史）")}</div>`;
      }
      setRunning(false);
    } else {
      setRunning(false);
      // 失败原因不能只写在流式区：收尾时那段 DOM 会被换掉，用户只看到一句通用 toast。
      // 用右上角常驻报错条（与编辑模式共用，点 ✕ 才关）把真正的原因摆出来。
      const reason = (stream.lastCommandError || "").trim() || t("操作未完成，请重试。");
      toast(archive ? t("归档快照失败，已取消删除") : t("删除全部历史消息失败"), true);
      if (editor && editor.showError) {
        editor.showError(
          reason,
          archive ? t("归档快照失败，失败原因：") : t("删除全部历史消息失败，失败原因：")
        );
      }
    }
  }

  sendBtn.onclick = send;
  input.onkeydown = e => {
    if (e.key === "Tab") {
      if (!(codeInputAvailable && codeInputOn)) return;
      e.preventDefault();
      const start = input.selectionStart, end = input.selectionEnd;
      // 用 execCommand 插入制表符：它会进入浏览器原生 undo 栈，Ctrl+Z 能撤销这次缩进；
      // 不支持时退回手动拼接（行为一致，只是可能不在 undo 栈里）。
      let inserted = false;
      try { inserted = document.execCommand && document.execCommand("insertText", false, "\t"); } catch (err) { inserted = false; }
      if (!inserted) {
        input.value = input.value.slice(0, start) + "\t" + input.value.slice(end);
        input.selectionStart = input.selectionEnd = start + 1;
      }
      input.dispatchEvent(new Event("input", { bubbles: true }));
      return;
    }
    if (e.key !== "Enter") return;
    const combo = e.ctrlKey ? "ctrl_enter" : (e.shiftKey ? "shift_enter" : "enter");
    const sendKey = (settingsCache && settingsCache.send_key) || "enter";
    if (sendKey !== "mouse_only" && combo === sendKey) {
      e.preventDefault();
      send();
      return;
    }
    // 非发送键一律换行（手动插入，兼容 Ctrl+Enter）
    e.preventDefault();
    const start = input.selectionStart, end = input.selectionEnd;
    input.value = input.value.slice(0, start) + "\n" + input.value.slice(end);
    input.selectionStart = input.selectionEnd = start + 1;
    input.dispatchEvent(new Event("input", { bubbles: true }));
  };
  // 软取消：点一次后进入「停止中」（灰、不可点），等后端把当前节点跑完、
  // 图在 superstep 边界停下并回 done 后，再由 setRunning(false) 恢复「发送」。
  stopBtn.onclick = () => {
    if (stopBtn.disabled || !stream.isBusy()) return;
    stopBtn.disabled = true;
    stopBtn.textContent = t("停止中");
    stopBtn.classList.add("stopping");
    stream.stop();
  };
  const failRestoreBtn = $("#failRestoreBtn"), failCancelBtn = $("#failCancelBtn");
  if (failRestoreBtn) failRestoreBtn.onclick = () => {
    // 挂起项在模块级、按会话绑定；输入框现查 DOM（视图可能已被重新渲染过）。
    const pending = pendingFailMsg;
    hideFailBubble();
    if (!pending) return;
    // 只回填到它原本所属的会话，绝不把 A 会话的失败文本塞进 B 会话的输入框。
    if (S.view !== "chat" || S.agentId !== pending.agentId || S.threadId !== pending.threadId) return;
    const el = $("#msgInput");
    if (!el) return;
    const cur = el.value.replace(/\s+$/, "");
    el.value = cur ? cur + "\n" + pending.text : pending.text;
    if (draftTimer) { clearTimeout(draftTimer); draftTimer = null; }
    saveDraft(pending.agentId, el.value);
    syncMsgHighlight();
    el.focus();
  };
  if (failCancelBtn) failCancelBtn.onclick = () => hideFailBubble();
  // 失败发生在别的视图里（用户切走又切回）：回到出事的那条会话时把气泡补显出来，
  // 否则这条「可回填」的提示会随着旧视图一起消失。
  if (pendingFailMsg && pendingFailMsg.agentId === S.agentId && pendingFailMsg.threadId === S.threadId) {
    showFailBubble(pendingFailMsg.text, { agentId: S.agentId, threadId: S.threadId },
      { resendSafe: pendingFailMsg.resendSafe });
  }

  // 把本会话的持久流绑定到当前 DOM：若它仍在后台运行，会在这里接回当前内容；
  // 若是页面刷新后的新流，会向后端 attach 并按 run_id+seq 回放。
  await stream.attachView({
    historyEl,
    paneEl: $("#historyPane"),
    setRunning: (r, status, actor) => setRunning(r, status, actor),
    markStopping: () => {
      stopBtn.disabled = true;
      stopBtn.textContent = t("停止中");
      stopBtn.classList.add("stopping");
    },
    updateSendState,
    onDone: (result) => { if (!result.stopped) showDoneBubble(); },
    isPinned: () => pinned,
    setStatus: (mode, actor) => setStatusIndicator(mode, actor),
    getStatusMode: () => statusMode,
  });
  updateSendState();
}

/* ── 快照重命名弹窗 ───────────────────────────────────────────────
   · 只重命名快照的「会话名」这一段：后面的「日期_时间_微秒_消息条数」序列号
     由后端原样保留（文件名形如 <会话名>_20261031_112957_390810_36.json）；
   · 独立浮层（data-modal-key="snapshotRename"），尺寸 / 位置由通用浮层系统
     按弹窗分别记忆（见 enableFloatingResize + 自动接线 MutationObserver）。
   · agentId 可以是现存 agent_id，也可以是「已删除 multi-agent」的快照目录名。 */
function openSnapshotRenameModal(agentId, snap, after) {
  const snapId = String((snap && snap.id) || "");
  const currentName = String((snap && (snap.name || snap.thread_id)) || "");
  const mask = document.createElement("div");
  mask.className = "modal-mask";
  mask.innerHTML = `
    <div class="modal" style="width:520px;" data-modal-key="snapshotRename">
      <h3>✏️ ${t("重命名快照")}</h3>
      <div class="field full">
        <label>${t("会话名称")}</label>
        <input id="snapRenameInput" type="text" maxlength="80" spellcheck="false" value="${esc(currentName)}">
      </div>
      <div class="modal-actions">
        <button class="btn" id="snapRenameCancel">${t("取消")}</button>
        <button class="btn primary" id="snapRenameSave">${t("保存")}</button>
      </div>
    </div>`;
  document.body.appendChild(mask);

  const input = mask.querySelector("#snapRenameInput");
  const saveBtn = mask.querySelector("#snapRenameSave");
  let closed = false;
  const close = () => { if (closed) return; closed = true; mask.remove(); };

  mask.querySelector("#snapRenameCancel").onclick = close;
  mask.addEventListener("click", (e) => { if (e.target === mask) close(); });

  const save = async () => {
    const name = (input.value || "").trim();
    if (!name) { toast(t("快照名称不能为空"), true); return; }
    if (name === currentName) { close(); return; }
    saveBtn.disabled = true;
    try {
      await api(`/api/agents/${encodeURIComponent(agentId)}/snapshots/${encodeURIComponent(snapId)}/rename`, {
        method: "POST",
        body: JSON.stringify({ name }),
      });
      toast(t("已重命名"));
      close();
      if (after) after();
    } catch (e) {
      saveBtn.disabled = false;
      toast(e.message, true);
    }
  };
  saveBtn.onclick = save;
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter") { e.preventDefault(); save(); }
    else if (e.key === "Escape") { e.preventDefault(); close(); }
  });
  // 弹窗刚插入时布局还没算完，下一帧再聚焦，否则部分外壳会聚焦失败
  requestAnimationFrame(() => { try { input.focus(); input.select(); } catch (e) { /* ignore */ } });
}

/* ================= 视图5：快照浏览 ================= */
async function renderSnapshotView() {
  // 从「已删除 multi-agent 的快照」进入时，原 agent 已不存在，返回主界面；
  // 否则返回该 agent 的会话列表。
  const fromDeleted = !!S.snapshotFromDeleted;
  // 编辑模式控制器在视图加载完成后创建；返回按钮可能在这些 await 期间被点到，故先声明为 null。
  let editor = null;
  const goBack = () => (fromDeleted ? goAgents() : goThreads(S.agentId, S.agentName));
  const leaveSnapshotView = async () => {
    // 与聊天页完全一致：编辑模式中离开前先确认，并走同一套「退出编辑模式」（含提交）流程。
    if (editor && editor.isOn()) {
      const ans = await askConfirm(t("当前处于编辑模式，请先退出编辑模式后再离开。是否退出编辑模式？"));
      if (ans !== "yes") return;
      await editor.exit();
    }
    goBack();
  };
  const backFn = () => { leaveSnapshotView(); };
  app.innerHTML = topbar(fromDeleted ? t("返回") : t("返回会话"), backFn);
  const view = document.createElement("div");
  view.className = "chat-view";
  app.appendChild(view);
  bindBack(backFn);

  await getSettings().catch(() => {});

  let snap;
  try {
    snap = await api(`/api/agents/${encodeURIComponent(S.agentId)}/snapshots/${encodeURIComponent(S.snapshotId)}`);
  } catch (e) {
    view.innerHTML = `<div class="empty"><div class="big">⚠️</div>${esc(e.message)}</div>`;
    return;
  }

  let subMap = {};
  (snap.subgraphs || []).forEach(s => { subMap[s.name] = s.markdown; });
  const subNames = Object.keys(subMap);

  view.innerHTML = `
    <div class="chat-head">
      <div class="chat-head-left">
        <span class="thread-name">📸 ${esc(snap.name || snap.thread_id)}</span>
        <span class="muted">${esc(snap.created_at || "")}</span>
      </div>
      <div class="chat-head-right">
      <span class="edit-mode-badge" id="editModeBadge" style="display:none;">✏️ ${t("编辑模式")}</span>
      <button class="btn small" id="editModeBtn" data-head-btn="edit-mode" style="display:none;">✏️ ${t("进入编辑模式")}</button>
      <div class="zoom-controls">
        <span class="zoom-btn" id="rZoomOut" title="${t("思考字号减小")}">−</span>
        <span class="zoom-label" id="rZoomLabel" title="${t("思考字号（相对正文）")}">🧠</span>
        <span class="zoom-btn" id="rZoomIn" title="${t("思考字号增大")}">+</span>
        <span class="zoom-pct" id="rZoomPct"></span>
      </div>
      <div class="zoom-controls">
        <span class="zoom-btn" id="zoomOut" title="${t("正文字号减小")}">−</span>
        <span class="zoom-label" id="zoomLabel" title="${t("正文字号")}">Aa</span>
        <span class="zoom-btn" id="zoomIn" title="${t("正文字号增大")}">+</span>
        <span class="zoom-pct" id="zoomPct"></span>
      </div>
      <button class="btn small" id="chainExportBtn" data-head-btn="chain-export" style="${(settingsCache && settingsCache.export_chain_html === false) ? "display:none;" : ""}" title="${t("把本次快照的消息链（用户消息 + AI 回复正文，不含思考与工具调用）导出成一个连续排版的 HTML 文件；点开后勾选要导出的消息块。")}">🧾 ${t("将消息链导出为连续HTML文件")}</button>
      <button class="btn small" id="msgDirBtn" data-head-btn="msg-dir" style="position:relative;">☰ ${t("消息目录")}</button>
      <select id="subgraphSel" data-head-btn="subgraph-sel" class="btn small" style="max-width:220px;"><option value="">${t("主会话")}</option></select>
      </div>
    </div>
    <div class="chat-body" id="chatBody">
      <div class="history-pane" id="historyPane"><div class="md-body markdown-body" id="historyMd"><div class="muted">${t("加载历史中…")}</div></div></div>
    </div>`;

  applyZoom();
  applyReasoningZoom();
  applyHeadBtnColors();
  const zoomPctEl = $("#zoomPct");
  const updateZoomLabel = () => { if (zoomPctEl) zoomPctEl.textContent = zoomPct + "%"; };
  updateZoomLabel();
  $("#zoomOut").onclick = () => { changeZoom(-10); updateZoomLabel(); };
  $("#zoomIn").onclick = () => { changeZoom(10); updateZoomLabel(); };
  const rZoomPctEl = $("#rZoomPct");
  const updateReasoningZoomLabel = () => { if (rZoomPctEl) rZoomPctEl.textContent = reasoningZoomPct + "%"; };
  updateReasoningZoomLabel();
  $("#rZoomOut").onclick = () => { changeReasoningZoom(-10); updateReasoningZoomLabel(); };
  $("#rZoomIn").onclick = () => { changeReasoningZoom(10); updateReasoningZoomLabel(); };
  $("#msgDirBtn").onclick = (e) => toggleMsgDrawer(e);

  const sel = $("#subgraphSel");
  subNames.forEach(n => { const o = document.createElement("option"); o.value = n; o.textContent = n; sel.appendChild(o); });

  const historyEl = $("#historyMd");
  const renderCurrentChannel = () => {
    setHistoryHtml(historyEl, sel.value ? (subMap[sel.value] || "") : (snap.main || ""));
    injectExportButtons(historyEl);
  };
  setHistoryHtml(historyEl, snap.main || "");
  injectExportButtons(historyEl);

  // 「将消息链导出为连续HTML文件」：v2/v3 快照直接用保存的原始消息；
  // v1 旧快照没有原始消息，退回当前通道的历史 DOM（AI 原文取 data-md-b64，
  // 与现有的「导出 md 文件」按钮完全同一个数据源）。
  const snapshotChainBtn = $("#chainExportBtn");
  if (snapshotChainBtn) {
    snapshotChainBtn.onclick = () => openChainExportPicker({
      title: (snap && (snap.name || snap.thread_id)) || "",
      loadBlocks: async () => {
        const sub = sel.value;
        try {
          const q = sub ? `?subagent_name=${encodeURIComponent(sub)}` : "";
          const r = await api(`/api/agents/${encodeURIComponent(S.agentId)}/snapshots/${encodeURIComponent(S.snapshotId)}/message-chain${q}`);
          if (r && !r.legacy) return r.blocks || [];
        } catch (e) { /* 旧快照没有原始消息 → 退回 DOM */ }
        return chainBlocksFromSnapshotDom(historyEl);
      },
      emptyMessage: t("没有可导出的消息（该快照可能生成于旧版本，未保存 AI 正文原文）"),
      exportPayload: async (blocks, title) => {
        const r = await api(`/api/agents/${encodeURIComponent(S.agentId)}/snapshots/${encodeURIComponent(S.snapshotId)}/export-chain-html`, {
          method: "POST",
          body: JSON.stringify({ title, blocks }),
        });
        return r.path;
      },
    });
  }

  /* ── 快照内编辑模式：UI/交互与会话页共用 createHistoryEditor，
        只把「取数 / 写回 / 重拉」换成快照 JSON 的三件事：
          · /messages 读快照里保存的原始消息
          · /edit 只改快照 JSON（替换消息 + 重渲染 markdown），不跑图、不碰会话数据库
          · reload 重读快照 JSON 并原地重绘当前通道 */
  const editModeBtn = $("#editModeBtn");
  const editModeBadge = $("#editModeBadge");
  const editSettings = settingsCache || {};
  const canEdit = snap.editable !== false && editSettings.edit_mode_enabled !== false;
  if (editModeBtn) editModeBtn.style.display = canEdit ? "" : "none";

  async function fetchSnapshotMessages() {
    const sub = sel.value;
    const q = sub ? `?subagent_name=${encodeURIComponent(sub)}` : "";
    const r = await api(`/api/agents/${encodeURIComponent(S.agentId)}/snapshots/${encodeURIComponent(S.snapshotId)}/messages${q}`);
    return { messages: r.messages || [], subName: sub || null };
  }

  async function submitSnapshotEdit(req, onStage) {
    // 快照编辑是本地 JSON 读写（毫秒级），没有「加载模型」阶段，直接进入「写入中」。
    if (onStage) onStage("writing");
    try {
      await api(`/api/agents/${encodeURIComponent(S.agentId)}/snapshots/${encodeURIComponent(S.snapshotId)}/edit`, {
        method: "POST",
        body: JSON.stringify({
          subagent_name: req.subagent_name,
          msg_indice: req.msg_indice,
          substitute_msg: req.substitute_msg,
        }),
      });
      return { ok: true };
    } catch (e) {
      return { ok: false, reason: e.message || t("未知错误") };
    }
  }

  async function reloadSnapshot() {
    const anchor = captureMsgAnchor();
    try {
      const next = await api(`/api/agents/${encodeURIComponent(S.agentId)}/snapshots/${encodeURIComponent(S.snapshotId)}`);
      snap = next;
      subMap = {};
      (snap.subgraphs || []).forEach(s => { subMap[s.name] = s.markdown; });
      renderCurrentChannel();
      restoreMsgAnchor(anchor);
    } catch (e) {
      historyEl.innerHTML = `<div class="muted">${esc(e.message)}</div>`;
    }
  }

  if (canEdit) {
    editor = createHistoryEditor({
      historyEl,
      editBtn: editModeBtn,
      badgeEl: editModeBadge,
      scopeKey: () => `snapshot:${S.agentId}:${S.snapshotId}`,
      getSettings: () => settingsCache || {},
      fetchMessages: fetchSnapshotMessages,
      submitEdit: submitSnapshotEdit,
      reload: reloadSnapshot,
    });
    if (editModeBtn) editModeBtn.onclick = () => editor.toggle();
    editor.bind();
  }

  sel.onchange = async () => {
    renderCurrentChannel();
    const pane = $("#historyPane"); if (pane) pane.scrollTop = 0;
    // 与聊天页一致：编辑模式中切子 agent → 丢弃未提交改动、重新取该子 agent 的消息并重渲染编辑态
    if (editor && editor.isOn()) { editor.clearEdits(); await editor.refreshData(); }
  };
}

/* ── 「流式回复 → 历史渲染」切换时的阅读位置锚点 ─────────────────────
   同一轮回复在两条链路里的 DOM 结构不同（流式块没有 Checkpoint 信息块与导出按钮、
   子 agent 分区方式也不同），所以按像素 scrollTop 复原会把视口落到别的内容上；
   历史渲染更短时浏览器还会把 scrollTop 钳到最大值，表现为「一下被拽到整条消息
   的最后」。这里改用「视口顶部那一行文字」做语义锚点：
     1. 重渲染前记录顶部可见行的起始字符 + 它距面板顶部的偏移；
     2. 重渲染后在新的 DOM 里按「忽略空白」的文字匹配找回这一行；
     3. 把这一行重新对齐到原来的纵向偏移，用户看到的内容不动。
   找不到锚点（内容被改动/删掉）时，退回「按相对滚动比例落位」，也远好于直接贴底。 */

function anchorSkipNode(node) {
  const pe = node.parentElement;
  if (!pe) return false;
  if (pe.closest(".katex-mathml")) return true;        // KaTeX 隐藏 MathML：rect 恒为 (0,0)
  if (pe.closest(".export-html-row, .mem-attach-btn, .mem-attach-panel, .tool-content-btn")) return true;
  const closed = pe.closest("details:not([open])");
  if (closed) {
    const sum = pe.closest("summary");                 // 折叠块里的内容不可见；summary 本身可见
    if (!(sum && sum.closest("details") === closed)) return true;
  }
  return false;
}

function anchorCharRect(node, i) {
  const len = node.data.length;
  if (!len) return null;
  const k = Math.min(Math.max(0, i), len - 1);
  const range = document.createRange();
  range.setStart(node, k);
  range.setEnd(node, Math.min(k + 1, len));
  const rects = range.getClientRects();
  return rects.length ? rects[0] : null;
}

/* 取「该可见行起始字符」往后的一小段非空白文字（用作重渲染后的匹配串）。
   行宽只在视觉上折行、文字内容不变，所以这段文字在新旧 DOM 里都是连续的。 */
function anchorLineText(node, rect) {
  const data = node.data || "";
  let lo = 0, hi = data.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    const r = anchorCharRect(node, mid);
    if (r && (r.top + r.height / 2) < rect.top + 1) lo = mid + 1;
    else hi = mid;
  }
  const start = Math.min(lo, data.length);
  let out = "", count = 0;
  for (let i = start; i < data.length && count < 30; i++) {
    if (/\s/.test(data[i])) continue;
    out += data[i];
    count++;
  }
  return out;
}

function capturePaneAnchor(pane) {
  if (!pane) return null;
  const pr = pane.getBoundingClientRect();
  const anchor = {
    scrollTop: pane.scrollTop,
    scrollHeight: pane.scrollHeight,
    clientHeight: pane.clientHeight,
    atBottom: pane.scrollHeight - pane.scrollTop - pane.clientHeight < 48,
    offset: 0,
    text: "",
  };
  if (anchor.atBottom || pr.height < 8) return anchor;

  const paneTop = pr.top, paneBottom = pr.bottom;
  const walker = document.createTreeWalker(pane, NodeFilter.SHOW_TEXT, null);
  let n, hit = null, hitTop = Infinity;
  while ((n = walker.nextNode())) {
    if (!n.data || !/\S/.test(n.data)) continue;
    if (anchorSkipNode(n)) continue;
    const pe = n.parentElement;
    if (pe) {
      const er = pe.getBoundingClientRect();
      if (er.bottom <= paneTop + 0.5) continue;        // 整块已在视口上方
      if (er.top >= paneBottom) { if (hit) break; continue; }
    }
    const range = document.createRange();
    range.selectNodeContents(n);
    const rects = range.getClientRects();
    for (let i = 0; i < rects.length; i++) {
      const r = rects[i];
      if (r.height < 0.5) continue;
      if (r.bottom <= paneTop + 0.5) continue;
      if (r.top >= paneBottom) continue;
      if (r.top < hitTop) { hitTop = r.top; hit = { node: n, rect: r }; }
    }
  }
  if (!hit) return anchor;
  anchor.offset = Math.max(0, hit.rect.top - pr.top);
  anchor.text = anchorLineText(hit.node, hit.rect);
  return anchor;
}

/* 在 root 里按「忽略所有空白」查找 needle，返回命中的 Range 列表。 */
function findRangesByNormText(root, needle) {
  const norm = String(needle || "").replace(/\s+/g, "");
  if (!norm) return [];
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, null);
  const nodes = [];
  let full = "", n;
  while ((n = walker.nextNode())) {
    if (anchorSkipNode(n)) continue;
    nodes.push({ node: n, start: full.length });
    full += n.data;
  }
  let flat = "";
  const map = [];
  for (let i = 0; i < full.length; i++) {
    if (/\s/.test(full[i])) continue;
    flat += full[i];
    map.push(i);
  }
  const locate = (idx) => {
    for (let k = nodes.length - 1; k >= 0; k--) {
      if (idx >= nodes[k].start) {
        return { node: nodes[k].node, offset: Math.min(idx - nodes[k].start, nodes[k].node.data.length) };
      }
    }
    return nodes.length ? { node: nodes[0].node, offset: 0 } : null;
  };
  const out = [];
  let from = 0;
  while (true) {
    const j = flat.indexOf(norm, from);
    if (j < 0) break;
    const s = locate(map[j]);
    const e = locate(map[j + norm.length - 1] + 1);
    if (s && e) {
      const r = document.createRange();
      r.setStart(s.node, s.offset);
      r.setEnd(e.node, e.offset);
      out.push(r);
    }
    from = j + 1;
  }
  return out;
}

function restorePaneAnchor(pane, anchor) {
  if (!pane || !anchor || !pane.isConnected) return;
  if (anchor.atBottom) { pane.scrollTop = pane.scrollHeight; return; }
  const pr = pane.getBoundingClientRect();
  const maxScroll = Math.max(0, pane.scrollHeight - pane.clientHeight);
  // 老位置的「可滚动比例」：只在多个候选匹配时用于挑最可能的那个
  const oldMax = Math.max(1, anchor.scrollHeight - anchor.clientHeight);
  const ratio = Math.min(1, Math.max(0, anchor.scrollTop / oldMax));
  const expected = ratio * maxScroll;

  let best = null, bestDiff = Infinity;
  if (anchor.text) {
    for (const r of findRangesByNormText(pane, anchor.text)) {
      const rr = r.getBoundingClientRect();
      if (!rr || !rr.height) continue;
      // 该行内容在文档里的绝对位置 → 让它落到与原视口相同的纵向偏移所需的 scrollTop
      const want = rr.top - pr.top + pane.scrollTop - anchor.offset;
      const diff = Math.abs(want - expected);
      if (diff < bestDiff) { bestDiff = diff; best = want; }
    }
  }
  if (best == null) best = expected;
  pane.scrollTop = Math.max(0, Math.min(best, maxScroll));
}

class SessionStream {
  constructor(agentId, agentName, threadId) {
    this.agentId = agentId;
    this.agentName = agentName || agentId;
    this.threadId = threadId;
    this.ws = null;
    this.runId = "";
    this.lastSeq = 0;
    this.status = "idle";
    this.endReason = "";
    this.accepted = true;
    this.backfill = false;
    // 本轮 error 事件是否带 resend_safe（后端只读确认 checkpoint 尾部是未回复的用户消息）。
    // 供 send() 的失败分支决定要不要在回填气泡里补「可以直接重发」的说明。
    this.resendSafe = false;
    this.stopping = false;
    this.phase = "";
    this.historyMarkdown = "";
    this.baseHtml = null;
    this.replyEl = null;
    this.buffers = this._freshBuffers();
    this.view = null;
    this.viewState = { scrollTop: null, pinned: false };
    this.pendingInterrupt = null;
    this._interrupting = false;
    this._attachPromise = null;
    this._attachResolve = null;
    this._replayDone = false;
    this._commandPromise = null;
    this._commandResolve = null;
    this._startingCommand = false;
    // 最近一次命令失败的原因（error 事件里的 message）。命令返回 false 时，
    // 调用方用它把「到底为什么失败」显示出来，而不是只弹一句通用文案。
    this.lastCommandError = "";
    this._accepting = false;
    this._historyPending = false;
    this._disposed = false;
    this._reconnectTimer = null;
    this._reconnectAttempts = 0;
    // 流式渲染调度（见 _schedule）
    this._renderScheduled = false;
    this._rafId = 0;
    this._renderTimer = 0;
  }

  _freshBuffers() {
    return {
      main_user: "",
      segments: [],
      configuredSubs: [],
      featureEnabled: false,
      _domOwner: null,
    };
  }

  isBusy(status = this.status) {
    return ["starting", "running", "stopping", "waiting"].includes(status);
  }

  /* 分屏后一个视图里可能同时挂着两个 SessionStream；所有「当前滚动容器 / 图钉状态 /
     状态指示器」都必须走各自 view，不能再全局查 #historyPane / #statusInd。 */
  _paneEl() {
    if (this.view && this.view.paneEl) return this.view.paneEl;
    return $("#historyPane");
  }

  _isPinned() {
    if (this.view && typeof this.view.isPinned === "function") return !!this.view.isPinned();
    return pinned;
  }

  _setStatus(mode, actor) {
    if (this.view && typeof this.view.setStatus === "function") this.view.setStatus(mode, actor);
    else setStatusIndicator(mode, actor);
  }

  _statusMode() {
    if (this.view && typeof this.view.getStatusMode === "function") return this.view.getStatusMode();
    return statusMode;
  }

  beginRun(historyEl) {
    if (this.view && this.view.historyEl) historyEl = this.view.historyEl;
    this.baseHtml = historyEl ? historyEl.innerHTML : this.baseHtml;
    // 旧 replyEl 已经显示在页面上，作为历史的一部分保留；只把引用换成新的。
    this.replyEl = null;
    this.buffers = this._freshBuffers();
    this.runId = "";
    this.lastSeq = 0;
    this.status = "starting";
    this.endReason = "";
    this.accepted = false;
    this.backfill = false;
    this.resendSafe = false;
    this.stopping = false;
    this.phase = "";
    this.historyMarkdown = "";
    this.pendingInterrupt = null;
    this._interrupting = false;
    this._historyPending = false;
    this._startingCommand = true;
    this._ensureReplyEl();
  }

  releaseReply() {
    this.replyEl = null;
    this.buffers = this._freshBuffers();
    this.status = "idle";
    this.stopping = false;
    this.phase = "";
    this.pendingInterrupt = null;
    this._startingCommand = false;
    // 丢掉挂起的渲染调度，避免旧回复的定时器在新一轮里又触发一次渲染。
    this._renderScheduled = false;
    if (this._rafId) { cancelAnimationFrame(this._rafId); this._rafId = 0; }
    if (this._renderTimer) { clearTimeout(this._renderTimer); this._renderTimer = 0; }
  }

  _ensureReplyEl() {
    if (!this.replyEl) {
      this.replyEl = document.createElement("div");
      this.replyEl.className = "current-reply md-body markdown-body";
    }
    if (this.view && this.view.historyEl && this.replyEl.parentElement !== this.view.historyEl) {
      this.view.historyEl.appendChild(this.replyEl);
    }
    if (this.view) currentReplyEl = this.replyEl;
    return this.replyEl;
  }

  attachView(view) {
    this.view = view;
    if (view.historyEl) {
      if (this.baseHtml != null) {
        view.historyEl.innerHTML = this.baseHtml;
        injectExportButtons(view.historyEl);
        pairRepairDom(view.historyEl, "render");
        // 参考列永远是只读参照：即使复用的 baseHtml 来自主列（里面带撤回图标）也要摘掉。
        if (view.refSide) view.historyEl.querySelectorAll(".retract-btn").forEach((n) => n.remove());
      } else if (this.historyMarkdown) {
        setHistoryHtml(view.historyEl, this.historyMarkdown);
        injectExportButtons(view.historyEl);
      }
      if (!this.replyEl && this.isBusy()) this._ensureReplyEl();
      if (this.replyEl) view.historyEl.appendChild(this.replyEl);
      this.renderStream();
    }
    this.reportActive();
    const attach = this.connect();
    attach.finally(() => {
      this.syncView();
      const pane = this._paneEl();
      if (pane && this.viewState.scrollTop != null) pane.scrollTop = this.viewState.scrollTop;
      if (this.pendingInterrupt) this._showInterrupt();
      if (this.status === "completed" && !this.accepted) this.maybeAccept();
    });
    return attach;
  }

  detachView() {
    if (!this.view) return;
    const pane = this._paneEl();
    if (pane) {
      this.viewState.scrollTop = pane.scrollTop;
      this.viewState.pinned = pane.scrollHeight - pane.scrollTop - pane.clientHeight < 48;
    }
    if (!this.isBusy()) {
      // 已结束：**不要**把当前 DOM 缓存成静态基线。
      //   1) 本轮刚结束时历史可能还没接上，DOM 里是流式回复块（`.current-reply` 里的
      //      `.ai-msg-block` 没有 data-md-b64），缓存后重进会停在「流式输出界面」，
      //      而且没有「转换 HTML / 导出 md 文件」按钮；
      //   2) innerHTML 快照恢复的按钮不保留 onclick，点了也没反应。
      // 一律丢弃基线，下次进入重新用 /history 渲染（服务端权威、按钮可点）。
      this.baseHtml = null;
      this.historyMarkdown = "";
      this.replyEl = null;
    } else if (this.replyEl) {
      this.replyEl.remove();
    }
    this.view = null;
    if (currentReplyEl) currentReplyEl = null;
  }

  dispose() {
    this._disposed = true;
    if (this._reconnectTimer) { clearTimeout(this._reconnectTimer); this._reconnectTimer = null; }
    try { if (this.ws) this.ws.close(); } catch (e) {}
    this.ws = null;
  }

  reportActive() {
    if (this.view && this.view.reportActive === false) return;
    if (S.view === "chat" && S.agentId === this.agentId && S.threadId === this.threadId) {
      reportActiveView(this.agentId, this.threadId);
    }
  }

  connect() {
    if (this.ws && this.ws.readyState === WebSocket.OPEN && this._replayDone) {
      return Promise.resolve();
    }
    if (this._attachPromise) return this._attachPromise;
    this._disposed = false;
    this._attachPromise = new Promise((resolve) => { this._attachResolve = resolve; });
    const proto = location.protocol === "https:" ? "wss" : "ws";
    let sock;
    try {
      sock = new WebSocket(`${proto}://${location.host}/api/agents/${encodeURIComponent(this.agentId)}/threads/${encodeURIComponent(this.threadId)}/chat`);
    } catch (e) {
      this._resolveAttach();
      return Promise.resolve();
    }
    this.ws = sock;
    sock.onopen = () => {
      this._reconnectAttempts = 0;
      try {
        sock.send(JSON.stringify({ type: "attach", run_id: this.runId || "", since: this.lastSeq || 0 }));
      } catch (e) {
        this._resolveAttach();
      }
    };
    sock.onmessage = (ev) => {
      let msg;
      try { msg = JSON.parse(ev.data); } catch (e) { return; }
      this._handleMessage(msg).catch((err) => console.error(err));
    };
    sock.onerror = () => {};
    sock.onclose = () => {
      if (this.ws === sock) this.ws = null;
      this._replayDone = false;
      this._resolveAttach();
      if (this._disposed) return;
      if (this._reconnectTimer) return;
      this._reconnectAttempts += 1;
      const delay = Math.min(5000, 700 * this._reconnectAttempts);
      this._reconnectTimer = setTimeout(() => {
        this._reconnectTimer = null;
        if (!this._disposed) this.connect();
      }, delay);
    };
    return this._attachPromise;
  }

  _resolveAttach() {
    this._attachPromise = null;
    if (this._attachResolve) {
      const fn = this._attachResolve;
      this._attachResolve = null;
      fn();
    }
  }

  _resolveCommand(value) {
    if (this._commandResolve) {
      const fn = this._commandResolve;
      this._commandResolve = null;
      this._commandPromise = null;
      fn(value);
    }
    this._startingCommand = false;
    if (value === false) refreshSessions();
  }

  async sendCommand(command) {
    this.lastCommandError = "";
    // 上一轮的「可放心重发」标记不能漏到这一轮：等本轮 error 事件再重新置位。
    this.resendSafe = false;
    this._commandPromise = new Promise((resolve) => { this._commandResolve = resolve; });
    this._startingCommand = true;
    const attached = await this.connect();
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      this.lastCommandError = t("无法连接到服务端，请确认程序仍在运行后重试。");
      this._resolveCommand(false);
      return false;
    }
    try { this.ws.send(JSON.stringify(command)); }
    catch (e) {
      this.lastCommandError = t("连接已断开，操作未完成。");
      this._resolveCommand(false);
      return false;
    }
    return await this._commandPromise;
  }

  async sendRaw(command) {
    await this.connect();
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      try { this.ws.send(JSON.stringify(command)); } catch (e) {}
    }
  }

  async stop() {
    this.stopping = true;
    this.status = "stopping";
    this.syncView();
    await this.sendRaw({ type: "stop" });
  }

  async _loadFinalHistory(runId) {
    // 重渲染前先记住「用户正在看哪一行」：本轮结束会把页面的流式 DOM 换成
    // /history 的权威渲染，两条链路的块高 / 结构不同，只按像素 scrollTop 复原
    // 会跳到别处（历史更短时还会被钳到最底部），所以这里用语义锚点。
    const pane = this._paneEl();
    const anchor = capturePaneAnchor(pane);
    try {
      const h = await api(`/api/agents/${encodeURIComponent(this.agentId)}/threads/${encodeURIComponent(this.threadId)}/history${(this.view && this.view.refSide) ? "?retractable=0" : ""}`);
      if (this.runId === runId && this.status === "completed") {
        this.historyMarkdown = h.markdown || "";
        this.baseHtml = null;
        this.replyEl = null;
        if (this.view && this.view.historyEl) {
          setHistoryHtml(this.view.historyEl, this.historyMarkdown);
          injectExportButtons(this.view.historyEl);
          // 保持用户的阅读位置：原来在底部就跟到底，否则把锚点那一行拉回原处。
          if (pane && pane.isConnected) restorePaneAnchor(pane, anchor);
          this.syncView();
        }
      }
    } catch (e) { /* 历史拉取失败时保留当前 DOM，不影响验收 */ }
    finally {
      this._historyPending = false;
      this.maybeAccept();
    }
  }

  async maybeAccept() {
    if (this._historyPending) return;
    if (this.status !== "completed" || this.accepted || this._accepting) return;
    if (!(this.view && S.view === "chat" && S.agentId === this.agentId && S.threadId === this.threadId)) return;
    if (document.visibilityState !== "visible") return;
    this._accepting = true;
    const ok = await acceptSession(this.agentId, this.threadId);
    this._accepting = false;
    if (ok) {
      this.accepted = true;
      this.status = "idle";
      this.endReason = "";
      this.backfill = false;
      this.syncView();
    }
  }

  syncView() {
    if (!this.view) return;
    const busy = this.isBusy();
    const mode = this.status === "waiting" ? "waiting" : (this.phase || "thinking");
    this.view.setRunning(busy, mode);
    if (this.status === "stopping") this.view.markStopping();
    this.view.updateSendState();
  }

  async _handleMessage(msg) {
    if (msg.type === "browser_occupied") {
      // ID138：浏览器占用快照（由 chat_ws 从事件总线转发）。不带 run_id/seq，
      // 不参与回放与去重；直接更新全局快照并通知各视图。
      applyBrowserOccupiedSnapshot(msg);
      return;
    }
    if (msg.type === "run_state") {
      this._handleRunState(msg);
      return;
    }
    if (msg.type === "replay_done") {
      this.lastSeq = Math.max(this.lastSeq, Number(msg.seq) || 0);
      this._replayDone = true;
      this._resolveAttach();
      this.syncView();
      if (this.status === "completed" && this._commandPromise) {
        // 断线期间 run 已经完成：completed 快照不会再回放 done，必须在这里收尾，
        // 否则发送按钮会一直等一个永远不来的 done。
        const result = { stopped: this.endReason === "stopped", backfill: !!this.backfill };
        this._resolveCommand(result);
        if (this.view && !result.stopped && this.view.onDone) this.view.onDone(result);
        refreshSessions();
      } else if (!this.isBusy() && this.status === "idle" && this._commandPromise) {
        // 命令在断线时丢了：没有 run 可等，直接按失败处理（原因尽量说清楚）。
        this.lastCommandError = this.lastCommandError || t("连接已断开，操作未完成。");
        this._resolveCommand(false);
      }
      if (this.status === "completed" && !this.accepted) this.maybeAccept();
      return;
    }
    if (msg.run_id && typeof msg.seq === "number") {
      if (msg.run_id === this.runId && msg.seq <= this.lastSeq) return;
      if (msg.run_id === this.runId || !this.runId) {
        this.runId = this.runId || msg.run_id;
        this.lastSeq = Math.max(this.lastSeq, msg.seq);
      }
    }
    await this._handleEvent(msg);
  }

  _handleRunState(msg) {
    const wasStatus = this.status;
    const wasCompleted = wasStatus === "completed";
    if (msg.run_id && msg.run_id !== this.runId) {
      const ours = this._startingCommand;
      this.runId = msg.run_id;
      if (!ours) {
        if (this.view && this.view.historyEl) {
          this.baseHtml = this.view.historyEl.innerHTML;
          this.replyEl = null;
        }
        this.buffers = this._freshBuffers();
        this.lastSeq = 0;
        if (["starting", "running", "stopping", "waiting"].includes(msg.status)) {
          this._ensureReplyEl();
        }
      }
      this._startingCommand = false;
    }
    this.status = msg.status || this.status;
    this.endReason = msg.end_reason || "";
    this.accepted = !!msg.accepted;
    this.backfill = !!msg.backfill;
    this.stopping = this.status === "stopping";
    if (Array.isArray(msg.sub_agents) && msg.sub_agents.length) {
      this.buffers.configuredSubs = msg.sub_agents;
      this.buffers.featureEnabled = msg.sub_agents.length >= 2;
    }
    if (msg.snapshot) {
      this.lastSeq = 0;
      if (this.status === "completed") {
        this.lastSeq = Number(msg.seq) || 0;
        this.historyMarkdown = msg.history_markdown || "";
        this.baseHtml = null;
        if (this.view && this.view.historyEl && !wasCompleted) {
          if (this.historyMarkdown) {
            this.replyEl = null;
            // 同样是「流式 DOM → 历史渲染」：保持用户当前的阅读位置
            const pane = this._paneEl();
            const anchor = capturePaneAnchor(pane);
            setHistoryHtml(this.view.historyEl, this.historyMarkdown);
            injectExportButtons(this.view.historyEl);
            if (pane && pane.isConnected) restorePaneAnchor(pane, anchor);
          } else {
            // 断线期间完成、后端不回放事件：重新拉一次最终历史，否则只看到断线前
            // 的半截回复。拉完之前不要自动验收，避免把半截内容当成已读。
            this._historyPending = true;
            this._loadFinalHistory(msg.run_id);
          }
        }
      } else if (this.isBusy()) {
        this.historyMarkdown = msg.history_markdown || "";
        if (this.view && this.view.historyEl && this.historyMarkdown
          && (!this.replyEl || this.replyEl.childElementCount === 0)) {
          this.baseHtml = null;
          setHistoryHtml(this.view.historyEl, this.historyMarkdown);
          injectExportButtons(this.view.historyEl);
          this._ensureReplyEl();
          this.renderStream();
        } else if (this.view && this.view.historyEl && !this.replyEl) {
          // 运行时还在构建、基线尚未拿到：保留 renderChatView 已加载的 /history。
          this._ensureReplyEl();
        }
      } else {
        this.lastSeq = Number(msg.seq) || 0;
      }
      if (msg.interrupt_prompt) this.pendingInterrupt = msg.interrupt_prompt;
    }
    this.syncView();
    if (this.isBusy()) {
      // 让 2s 轮询之外也能立刻把“正在进行”写进悬浮球/线程列表的全局快照。
      refreshSessions();
    }
    if (
      !msg.snapshot
      && this.status === "completed"
      && this.endReason === "error"
      && !this.accepted
    ) {
      // 失败也属于“本轮结束”；用户正看着该会话且页面可见时按验收处理。
      this.maybeAccept();
    }
  }

  _handleEvent(msg) {
    switch (msg.type) {
      case "text":
        if (msg.source === "main" || msg.source.startsWith("sub:")) this._leaveLoading("answering", msg.source);
        if (msg.source === "main_user") this.buffers.main_user += msg.text;
        else if (msg.source === "main") this._pushMain("text", msg.text);
        else this._pushSub(msg.source.replace(/^sub:/, ""), "text", msg.text);
        this._schedule();
        break;
      case "reasoning":
        this._leaveLoading("thinking", msg.source);
        if (msg.source === "main") this._pushMain("reasoning", msg.text);
        else this._pushSub(msg.source.replace(/^sub:/, ""), "reasoning", msg.text);
        this._schedule();
        break;
      case "sub_agents":
        this.buffers.configuredSubs = msg.names || [];
        this.buffers.featureEnabled = this.buffers.configuredSubs.length >= 2;
        this._schedule();
        break;
      case "subgraph_start": {
        let seg = this._lastSeg();
        if (!seg || seg.kind !== "sub") {
          seg = { kind: "sub", subs: {}, order: [], marks: {}, selected: null };
          this.buffers.segments.push(seg);
        }
        if (!seg.subs[msg.name]) { seg.subs[msg.name] = []; seg.order.push(msg.name); }
        seg.marks[msg.name] = "running";
        if (!seg.selected) seg.selected = msg.name;
        this._schedule();
        break;
      }
      case "subgraph_end": {
        for (let i = this.buffers.segments.length - 1; i >= 0; i--) {
          const seg = this.buffers.segments[i];
          if (seg.kind === "sub" && seg.marks[msg.name] === "running") { seg.marks[msg.name] = "done"; break; }
        }
        this._schedule();
        break;
      }
      case "phase":
        this.phase = msg.phase || "";
        if (this.view) this._setStatus(msg.phase, this._actorOf(msg.source));
        break;
      case "tool_call": {
        const isSub = typeof msg.source === "string" && msg.source.startsWith("sub:");
        if (isSub && settingsCache && settingsCache.show_sub_agent_tools === false) break;
        this._leaveLoading("thinking", msg.source || "main");
        let tcHtml = `\n\n🔧 **${t("工具调用")}**: \`${esc(msg.name)}\`\n\n`;
        if (msg.args && Object.keys(msg.args).length) tcHtml += "```json\n" + JSON.stringify(msg.args, null, 2) + "\n```\n\n";
        if (isSub) this._pushSub(msg.source.replace(/^sub:/, ""), "tool", tcHtml);
        else this._pushMain("tool", tcHtml);
        this._schedule();
        break;
      }
      case "tool_result": {
        const isSub = typeof msg.source === "string" && msg.source.startsWith("sub:");
        if (isSub && settingsCache && settingsCache.show_sub_agent_tools === false) break;
        this._leaveLoading("thinking", msg.source || "main");
        const rHtmlRaw = buildToolResultHtml(msg.name, msg.content);
        // 流式工具结果是自己拼的 HTML（不走 renderMd），配对符号着色在这里补一次。
        const rHtml = pairRenderEnabled() ? colorizePairHtml(rHtmlRaw, "render") : rHtmlRaw;
        if (isSub) this._pushSub(msg.source.replace(/^sub:/, ""), "tool_result", rHtml);
        else this._pushMain("tool_result", rHtml);
        this._schedule();
        break;
      }
      case "interrupt":
        this.pendingInterrupt = msg.prompt || "";
        if (this.view) this._showInterrupt();
        break;
      case "status":
        if (msg.status === "loading" && this.view) this._setStatus("loading");
        else if (msg.status === "ready") this._leaveLoading("thinking", "main");
        break;
      case "snapshot_saved":
        toast(t("已归档为快照（{n} 条消息）").replace("{n}", String(msg.total_messages || 0)));
        break;
      case "stopping":
        this.status = "stopping";
        this.stopping = true;
        this.syncView();
        break;
      case "backfill":
        this.backfill = true;
        break;
      case "done": {
        this.status = "completed";
        this.endReason = msg.stopped ? "stopped" : "done";
        this.stopping = false;
        this.phase = "";
        this.syncView();
        const result = { stopped: !!msg.stopped, backfill: !!this.backfill };
        this._resolveCommand(result);
        if (this.view) {
          if (!result.stopped && this.view.onDone) this.view.onDone(result);
        }
        refreshSessions();
        // 本轮结束：把页面上这轮流式 DOM 换成 /history 的权威渲染 —— 历史界面的
        // Checkpoint 信息块、折叠思考/工具块，以及每条助手回复下方的
        // 「转换 HTML / 导出 md 文件」按钮都来自这条渲染路径；流式 DOM 里的回复块
        // 不带 data-md-b64，导不出任何文件。之前只有「断线/基线缺失」才走这里，
        // 于是正常跑完的会话重进会一直停在流式外观（用户没法导出 md/HTML）。
        // _loadFinalHistory 收尾时再触发验收，避免把半截内容当成已读。
        this._historyPending = true;
        this._loadFinalHistory(msg.run_id || this.runId);
        break;
      }
      case "error":
        // 记下原因：命令（发送 / 删除全部历史 / 主动总结）失败时调用方只拿到
        // false，光靠流式区那行 ⚠️ 用户经常看不到（尤其接完手就清 DOM），
        // 失败原因不能就这么丢掉。
        this.lastCommandError = msg.message || t("未知错误");
        // resend_safe：后端在运行失败时只读检查过 checkpoint，确认尾部就是那条还没
        // 被回复的用户消息（半截 AIMessage 从未落库）。只有这时才告诉用户「直接原样
        // 重发不会重复」——去重由主图入口自动完成，前端只负责按结果决定是否显示提示。
        this.resendSafe = !!msg.resend_safe;
        this._pushMain("tool", `\n\n> ⚠️ ${brk(msg.message)}\n\n`);
        this._schedule();
        this._resolveCommand(false);
        break;
    }
  }

  _actorOf(source) {
    return source === "main" ? t("主 agent") : String(source || "").replace(/^sub:/, "");
  }

  _leaveLoading(next, source) {
    if (this.view && this._statusMode() === "loading") this._setStatus(next, this._actorOf(source));
  }

  _lastSeg() { return this.buffers.segments[this.buffers.segments.length - 1]; }

  _pushMain(type, content) {
    let seg = this._lastSeg();
    if (!seg || seg.kind !== "main") { seg = { kind: "main", blocks: [] }; this.buffers.segments.push(seg); }
    const last = seg.blocks[seg.blocks.length - 1];
    if (last && last.type === type) last.content += content;
    else seg.blocks.push({ type, content });
  }

  _pushSub(name, type, content) {
    let seg = this._lastSeg();
    if (!seg || seg.kind !== "sub") {
      seg = { kind: "sub", subs: {}, order: [], marks: {}, selected: null };
      this.buffers.segments.push(seg);
    }
    if (!seg.subs[name]) { seg.subs[name] = []; seg.order.push(name); if (!(name in seg.marks)) seg.marks[name] = "running"; }
    const arr = seg.subs[name];
    const last = arr[arr.length - 1];
    if (last && last.type === type) last.content += content;
    else arr.push({ type, content });
  }

  _schedule() {
    if (this._renderScheduled) return;
    this._renderScheduled = true;
    const fire = () => {
      if (!this._renderScheduled) return;
      this._renderScheduled = false;
      if (this._rafId) { cancelAnimationFrame(this._rafId); this._rafId = 0; }
      if (this._renderTimer) { clearTimeout(this._renderTimer); this._renderTimer = 0; }
      // 单次渲染失败不能让整条流式链路停摆：记录后继续接受下一批事件。
      try {
        this.renderStream();
      } catch (e) {
        console.error(e);
      }
    };
    this._rafId = requestAnimationFrame(fire);
    // rAF 在窗口被遮挡 / 合成器暂停时可能长时间不触发，兜底定时器保证渲染继续推进。
    this._renderTimer = setTimeout(fire, 250);
  }

  _reasoningBlock(txt) {
    const idn = chatIdentity();
    return txt
      ? `<details class="reasoning-block" open><summary>${esc(idn.reasoningIcon)} ${t("思考过程")}</summary><div class="reasoning-body reasoning-md">${renderMd(txt)}</div></details>`
      : "";
  }

  _renderBlock(b) {
    if (b.type === "reasoning") return this._reasoningBlock(b.content);
    if (b.type === "tool_result") return b.content;
    return `<div class="ai-msg-block">${renderMd(b.content)}</div>`;
  }

  _renderBlocks(blocks) {
    return (blocks || []).map((b) => {
      try { return this._renderBlock(b); }
      catch (e) { console.error(e); return `<div class="ai-msg-block">${esc(b.content || "")}</div>`; }
    }).join("");
  }

  _subOptionLabel(seg, name) {
    return name + (seg.marks[name] === "running" ? " ●" : seg.marks[name] === "done" ? " ✓" : "");
  }

  _subContentHtml(seg, name) {
    if (!name) return "";
    if (!(name in seg.marks)) return `<div class="sub-placeholder">${t("未调用")}</div>`;
    const blocks = seg.subs[name];
    if (!blocks || !blocks.length) return `<div class="sub-placeholder">${t("等待输出…")}</div>`;
    return this._renderBlocks(blocks);
  }

  _buildSegmentEl(seg) {
    seg._el = document.createElement("div");
    if (seg.kind === "main") { seg._el.className = "seg-main"; return; }
    seg._el.className = "seg-sub";
    seg._el.innerHTML = `<div class="sub-stream-divider"><select class="sub-stream-select" title="${t("选择子 agent")}"></select></div><div class="sub-stream-content"></div>`;
    seg._dividerEl = seg._el.querySelector(".sub-stream-divider");
    seg._selectEl = seg._el.querySelector(".sub-stream-select");
    seg._contentEl = seg._el.querySelector(".sub-stream-content");
    seg._selectEl.onchange = () => { seg.selected = seg._selectEl.value; this.renderStream(); };
  }

  renderStream() {
    if (!this.view || !this.replyEl) return;
    const replyEl = this.replyEl;
    const pane = this._paneEl();
    const atBottom = pane && (pane.scrollHeight - pane.scrollTop - pane.clientHeight < 48);
    if (this.buffers._domOwner !== replyEl) {
      this.buffers._domOwner = replyEl;
      for (const seg of this.buffers.segments) { seg._el = null; seg._dividerEl = null; seg._selectEl = null; seg._contentEl = null; }
    }
    if (this.buffers.main_user) {
      if (!replyEl._userEl || replyEl._userEl.parentElement !== replyEl) {
        replyEl._userEl = document.createElement("div");
        replyEl._userEl.className = "user-msg-block";
        replyEl.insertBefore(replyEl._userEl, replyEl.firstChild);
      }
      const { text: userText, memory: userMem } = splitUserMemory(this.buffers.main_user);
      const idn = chatIdentity();
      const memBtn = userMem ? `<button type="button" class="mem-attach-btn" title="${t("查看本条消息自动附着的记忆")}">🔖 ${t("记忆附着")}</button>` : "";
      const memPanel = userMem ? `<div class="mem-attach-panel" hidden>${esc(userMem).replace(/\n/g, "<br>")}</div>` : "";
      // 流式用户消息也要渲染公式（与历史渲染同一套开关/规则）；同时把原文压成单行
      // 记到 data-summary，供「消息目录」读取——否则目录会去 textContent 里取到
      // KaTeX 的重复文本，公式渲染也就无法同步反映到目录。
      // 用户消息在整轮流式里不会变化，用签名避免每帧重跑 KaTeX。
      const userSig = [userText, userMem ? "1" : "0", idn.userIcon, idn.userName,
        userMsgMathEnabled() ? "1" : "0",
        bareMathEnabled() ? "1" : "0", aggressiveMathEnabled() ? "1" : "0"].join("\u0001");
      if (replyEl._userEl._userSig !== userSig) {
        replyEl._userEl._userSig = userSig;
        replyEl._userEl.dataset.summary = String(userText).replace(/\s+/g, " ").trim();
        // 原文（保留换行）：消息目录「单条多行显示」用；历史渲染的块由 renderMd 后处理写同名字段
        replyEl._userEl.dataset.userText = String(userText);
        const userTextHtml = renderUserMsgText(userText);
        // 流式用户消息不走 renderMd，配对符号着色在这里补一次（与历史渲染同一套开关/色板）。
        const userColoredHtml = pairRenderEnabled() ? colorizePairHtml(userTextHtml, "render") : userTextHtml;
        replyEl._userEl.innerHTML = `<div class="user-msg-head">${esc(idn.userIcon)} <strong>${esc(idn.userName)}</strong></div><blockquote class="user-msg-quote${userMem ? " has-mem" : ""}">${memBtn}${userColoredHtml}</blockquote>${memPanel}`;
      }
    }
    for (const seg of this.buffers.segments) {
      if (!seg._el || seg._el.parentElement !== replyEl) {
        this._buildSegmentEl(seg);
        replyEl.appendChild(seg._el);
      }
      if (seg.kind === "main") {
        seg._el.innerHTML = this._renderBlocks(seg.blocks);
        continue;
      }
      const showRegion = this.buffers.featureEnabled;
      seg._dividerEl.style.display = showRegion ? "" : "none";
      if (showRegion) {
        const opts = this.buffers.configuredSubs.length ? this.buffers.configuredSubs : seg.order;
        const sig = opts.join("\u0001");
        if (seg._selectEl._sig !== sig) {
          seg._selectEl._sig = sig;
          seg._selectEl.innerHTML = opts.map((n) => `<option value="${esc(n)}">${esc(this._subOptionLabel(seg, n))}</option>`).join("");
        }
        for (const o of Array.from(seg._selectEl.options)) {
          const label = this._subOptionLabel(seg, o.value);
          if (o.textContent !== label) o.textContent = label;
        }
        if (seg.selected == null) seg.selected = seg.order[0] || this.buffers.configuredSubs[0] || null;
        if (seg._selectEl.value !== (seg.selected || "")) seg._selectEl.value = seg.selected || "";
        seg._contentEl.innerHTML = this._subContentHtml(seg, seg.selected);
      } else {
        const tag = seg.order.length ? `<div class="sub-tag">🧩 ${t("子 agent")} · ${esc(seg.order.join("、"))}</div>` : "";
        seg._contentEl.innerHTML = tag + this._renderBlocks(seg.order.flatMap((n) => seg.subs[n] || []));
      }
    }
    if (pane && (this._isPinned() || atBottom)) pane.scrollTop = pane.scrollHeight;
  }

  /* 外部强制补画一次（窗口重新可见 / 重新聚焦）。
     WebView2 的窗口被完全遮挡或最小化时，Chromium 可能暂停 rAF；rAF 是流式渲染的
     唯一驱动，停摆期间事件照收、画面却停在旧内容上。回到前台先补画一帧。 */
  _forceRender() {
    this._renderScheduled = false;
    if (this._rafId) { cancelAnimationFrame(this._rafId); this._rafId = 0; }
    if (this._renderTimer) { clearTimeout(this._renderTimer); this._renderTimer = 0; }
    try { this.renderStream(); } catch (e) { console.error(e); }
  }

  async _showInterrupt() {
    if (this._interrupting || !this.pendingInterrupt) return;
    this._interrupting = true;
    const prompt = this.pendingInterrupt;
    this.pendingInterrupt = null;
    const ans = await askConfirm(prompt || t("请确认"), null);
    this._interrupting = false;
    if (ans === "yes" && this.view) this._setStatus("thinking", t("主 agent"));
    await this.sendRaw({ type: "resume", value: ans });
    this.pendingInterrupt = null;
  }
}

// 兼容旧调用点：直接使用当前聊天视图的流。
function openChatWs(content, proactive = false, subAgent = null, summaryPercent = null, cleanAll = false) {
  const stream = activeSessionStream;
  if (!stream) return Promise.resolve(false);
  const command = cleanAll
    ? { type: "clean_all", archive: cleanAll === "archive" }
    : subAgent
      ? { type: "proactive_summarize_sub", sub_agent: subAgent, percent: summaryPercent }
      : proactive
        ? { type: "proactive_summarize", percent: summaryPercent }
        : { type: "send", content };
  return stream.sendCommand(command);
}

/* ================= 模型下载进度横幅 ================= */
function formatSize(bytes) {
  if (!bytes || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let i = 0, n = bytes;
  while (n >= 1024 && i < units.length - 1) { n /= 1024; i++; }
  return n.toFixed(i === 0 ? 0 : 1) + " " + units[i];
}

function initDlBanner() {
  const banner = document.createElement("div");
  banner.id = "dlBanner";
  banner.className = "dl-banner";
  banner.style.display = "none";
  banner.innerHTML = `
    <div class="dl-text">⬇ ${t("正在下载 embedding 模型")}：<span id="dlModel"></span></div>
    <div class="dl-bar"><div class="dl-bar-fill" id="dlFill"></div></div>
    <div class="dl-info"><span id="dlSize"></span><span id="dlSpeed"></span></div>`;
  document.body.appendChild(banner);
}

async function pollDownload() {
  try {
    const r = await api("/api/download-status");
    const cur = r && r.current;
    const banner = $("#dlBanner");
    if (!banner) return;
    if (cur && (cur.status === "preparing" || cur.status === "downloading")) {
      $("#dlModel").textContent = cur.model || "";
      if (cur.status === "preparing") {
        $("#dlFill").style.width = "0%";
        $("#dlSize").textContent = cur.total ? `${t("共")} ${formatSize(cur.total)}` : "";
        $("#dlSpeed").textContent = t("正在准备 / 校验缓存…");
      } else {
        const pct = cur.total ? Math.round((cur.downloaded / cur.total) * 100) : 0;
        $("#dlFill").style.width = pct + "%";
        $("#dlSize").textContent = `${formatSize(cur.downloaded)} / ${formatSize(cur.total)}`;
        $("#dlSpeed").textContent = formatSize(cur.speed) + "/s";
      }
      banner.style.display = "block";
    } else {
      banner.style.display = "none";
    }
  } catch (e) {}
}

initDlBanner();
setInterval(pollDownload, 1000);

/* ================= 链接跳转：绝不在应用窗口内渲染网页 =================
   应用窗口（WebView2）没有浏览器通用功能（返回、地址栏等），一旦在窗口内导航到
   外部网页，用户就回不来了（只能重启）。所以拦截所有 <a href> 的点击：
   - 有受控的 CDP 浏览器进程（浏览器工具绑定的那个）→ 在其中新开标签页打开；
   - 否则 → 用系统默认浏览器打开。
   后端 /api/browser/open-url 负责这个判断。 */
async function openExternalLink(url) {
  try {
    await api("/api/browser/open-url", {
      method: "POST",
      body: JSON.stringify({
        url,
        agent_id: S.view === "chat" ? S.agentId : null,
        thread_id: S.view === "chat" ? S.threadId : null,
      }),
    });
  } catch (e) {
    toast(t("打开链接失败") + "：" + (e && e.message ? e.message : e), true);
  }
}

document.addEventListener("click", (e) => {
  if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
  const a = e.target && e.target.closest ? e.target.closest("a[href]") : null;
  if (!a) return;
  const href = a.getAttribute("href") || "";
  if (!href || href.startsWith("#") || /^javascript:/i.test(href)) return;
  e.preventDefault();
  openExternalLink(a.href || href);
}, true);

/* ================= Ctrl+F 页内查找（WebView2 无原生查找栏，自建） =================
   套进 WebView2 后浏览器自带的 Ctrl+F 查找栏没有了，这里用 CSS Custom Highlight
   API 实现页内查找：不修改 DOM（对 SPA/流式内容安全），只加高亮层。 */
/* 分屏下左右两列各自持有一条**独立**查找栏：在一列里开始查找不会关掉另一列的
   查找栏，两列可以同时保持不同的搜索词；关闭只由各自查找栏上的 ×（或 Esc /
   切视图）触发。单会话模式沿用原来的「整页查找」一条。 */
const FIND_STATE_KEYS = ["single", "main", "ref"];
function newFindState(key) {
  return { key, open: false, matches: [], idx: -1, input: null, count: null, bar: null, scopeEl: null };
}
const findStates = {
  single: newFindState("single"),
  main: newFindState("main"),
  ref: newFindState("ref"),
};
// 最近一次交互的查找栏：橙色「当前命中」只画在这一栏。
let findActiveKey = null;
function findStateByInput(el) {
  if (!el) return null;
  return FIND_STATE_KEYS.map((k) => findStates[k]).find((st) => st.open && st.input === el) || null;
}
function findStateByBar(el) {
  if (!el) return null;
  return FIND_STATE_KEYS.map((k) => findStates[k]).find((st) => st.open && st.bar && st.bar.contains(el)) || null;
}

function findEnsureBar(st, scopeEl) {
  // 分屏时查找栏必须挂在某一列内部（不越过中间分隔线）；单会话仍挂 body。
  const parent = scopeEl || document.body;
  if (st.bar && st.bar.parentElement === parent) return st;
  if (st.bar) {
    try { st.bar.remove(); } catch (e) { /* ignore */ }
    st.bar = null;
    st.input = null;
    st.count = null;
  }
  const bar = document.createElement("div");
  bar.id = st.key === "single" ? "findBar" : `findBar-${st.key}`;
  bar.className = "find-bar" + (scopeEl ? " find-bar-scoped" : "");
  bar.dataset.findScope = st.key;
  bar.style.display = "none";
  bar.innerHTML = `
    <input class="find-input" type="text" placeholder="${esc(t("查找"))}" />
    <span class="find-count"></span>
    <button type="button" class="find-btn find-prev" title="${esc(t("上一个"))}" aria-label="${esc(t("上一个"))}">↑</button>
    <button type="button" class="find-btn find-next" title="${esc(t("下一个"))}" aria-label="${esc(t("下一个"))}">↓</button>
    <button type="button" class="find-btn find-close" title="${esc(t("关闭"))}" aria-label="${esc(t("关闭"))}">×</button>`;
  parent.appendChild(bar);
  const input = bar.querySelector(".find-input");
  st.bar = bar;
  st.scopeEl = scopeEl || null;
  st.input = input;
  st.count = bar.querySelector(".find-count");
  if (st.key === "single") { input.id = "findInput"; st.count.id = "findCount"; }
  bar.querySelector(".find-prev").onclick = () => { findActiveKey = st.key; findMove(st, -1); };
  bar.querySelector(".find-next").onclick = () => { findActiveKey = st.key; findMove(st, 1); };
  // 关闭只作用于本查找栏：另一列的查找栏与搜索词保持不变。
  bar.querySelector(".find-close").onclick = () => findClose(st);
  input.oninput = () => { findActiveKey = st.key; findSearchReset(st); };
  input.onkeydown = (e) => {
    if (e.key === "Enter") { e.preventDefault(); findActiveKey = st.key; findMove(st, e.shiftKey ? -1 : 1); }
    else if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); findClose(st); }
  };
  return st;
}

function findCollect(query, root) {
  const ranges = [];
  if (!query) return ranges;
  const q = query.toLowerCase();
  const scope = root || document.body;
  const walker = document.createTreeWalker(scope, NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      const text = node.nodeValue;
      if (!text || !text.trim()) return NodeFilter.FILTER_REJECT;
      const p = node.parentElement;
      if (!p || p.closest(".find-bar") || p.closest("script,style,noscript")) return NodeFilter.FILTER_REJECT;
      // 排除"存在但不绘制"的文本，否则会成幽灵匹配——计数里有，却既不跳转也无高亮：
      //  - KaTeX 的 .katex-mathml 是 clip:rect(1px…)+绝对定位的隐藏注解（含原始 LaTeX）；
      //  - display:none 的文本没有布局盒（getClientRects 为空）；
      //  - visibility:hidden 有布局但不绘制。
      // 注意：折叠 <details> 的内容不能靠 getClientRects 判断（Chrome 仍会报告矩形），
      // 它们在导航时由 findScrollToCurrent 先展开再定位，故此处保留。
      if (p.closest(".katex-mathml")) return NodeFilter.FILTER_REJECT;
      if (p.getClientRects().length === 0) return NodeFilter.FILTER_REJECT;
      if (window.getComputedStyle(p).visibility === "hidden") return NodeFilter.FILTER_REJECT;
      return NodeFilter.FILTER_ACCEPT;
    },
  });
  let node;
  while ((node = walker.nextNode())) {
    const lower = node.nodeValue.toLowerCase();
    let from = 0, at;
    while ((at = lower.indexOf(q, from)) !== -1) {
      const r = document.createRange();
      r.setStart(node, at);
      r.setEnd(node, at + query.length);
      ranges.push(r);
      from = at + query.length;
    }
  }
  return ranges;
}

function findPaint() {
  if (typeof Highlight === "undefined" || !window.CSS || !CSS.highlights) return;
  // 所有打开着的查找栏命中都高亮（两列可同时高亮不同搜索词）；
  // 橙色「当前命中」只属于最近交互的那一栏。
  const all = new Highlight();
  FIND_STATE_KEYS.forEach((k) => {
    const st = findStates[k];
    if (!st.open) return;
    st.matches.forEach((r) => all.add(r));
  });
  CSS.highlights.set("studio-find-match", all);
  const curState = findActiveKey ? findStates[findActiveKey] : null;
  const curRange = curState && curState.open ? curState.matches[curState.idx] : null;
  if (curRange) {
    const cur = new Highlight();
    cur.add(curRange);
    CSS.highlights.set("studio-find-current", cur);
  } else if (CSS.highlights.has("studio-find-current")) {
    CSS.highlights.delete("studio-find-current");
  }
}

function findUpdateCount(st) {
  if (!st.count) return;
  st.count.textContent = st.matches.length
    ? (st.idx + 1) + "/" + st.matches.length
    : (st.input && st.input.value ? t("无结果") : "");
}

function findScrollToCurrent(st) {
  const r = st.matches[st.idx];
  if (!r) return;
  try {
    const n = r.startContainer;
    const el = n.nodeType === 1 ? n : n.parentElement;
    if (!el) return;
    // 命中可能落在折叠的 <details>（思考过程 / 工具调用 / 工具结果）里。Chrome 对折叠内容
    // 仍会报告布局矩形（甚至超大），所以必须先展开祖先 details，再取矩形——否则会滚到
    // 完全错误的位置（这正是"大量折叠时跳转错位"的根因）。命中在 <summary> 行本身时它
    // 本就可见，不必展开那个 details。
    let guard = 0;
    let closed = el.closest ? el.closest("details:not([open])") : null;
    const inSummaryOf = (details) => {
      const sum = el.closest("summary");
      return !!(sum && sum.parentElement === details);
    };
    while (closed && guard++ < 20) {
      if (!inSummaryOf(closed)) closed.open = true;
      const parent = closed.parentElement;
      closed = parent && parent.closest ? parent.closest("details:not([open])") : null;
    }
    // 用 Range 自身的矩形定位（滚动整个父块会让大 markdown 块"看起来没动"）。
    // 逐层上溯，把每一层可滚动祖先里的命中滚动到容器可视区中部。
    const chain = [];
    for (let p = el; p; p = p.parentElement) {
      if (p === document.body) break;
      const st = window.getComputedStyle(p);
      if (/(auto|scroll|overlay)/.test(st.overflowY) && p.scrollHeight > p.clientHeight + 1) {
        chain.push(p);
      }
    }
    const scroller = document.scrollingElement || document.documentElement;
    chain.push(scroller);
    chain.forEach((c) => {
      const rect = r.getBoundingClientRect();
      if (!rect || (rect.width === 0 && rect.height === 0)) return;
      const cRect = c.getBoundingClientRect();
      const delta = (rect.top + rect.height / 2) - (cRect.top + c.clientHeight / 2);
      if (Math.abs(delta) > 1) c.scrollTop += delta;
    });
  } catch (e) {}
}

function findSearchReset(st) {
  st.matches = findCollect(st.input ? st.input.value : "", st.scopeEl);
  st.idx = st.matches.length ? 0 : -1;
  findPaint();
  if (st.idx >= 0) findScrollToCurrent(st);
  findUpdateCount(st);
}

function findMove(st, step) {
  st.matches = findCollect(st.input ? st.input.value : "", st.scopeEl);
  if (!st.matches.length) {
    st.idx = -1;
    findPaint();
    findUpdateCount(st);
    return;
  }
  if (st.idx < 0 || st.idx >= st.matches.length) {
    st.idx = step > 0 ? 0 : st.matches.length - 1;
  } else {
    st.idx = (st.idx + step + st.matches.length) % st.matches.length;
  }
  findPaint();
  findScrollToCurrent(st);
  findUpdateCount(st);
}

function findOpen() {
  // 分屏时以「鼠标/光标当前停在哪一列」为查找范围（chatHoverSide 由列容器上的
  // pointerdown/mouseover 维护），每一列有自己的查找栏；单会话仍查找整个页面。
  let key = "single";
  let scopeEl = null;
  if (chatSplitScopes) {
    key = (chatHoverSide === "ref" && chatSplitScopes.ref) ? "ref" : "main";
    scopeEl = (chatSplitScopes[key] && chatSplitScopes[key].rootEl) || null;
  }
  const st = findEnsureBar(findStates[key], scopeEl);
  const bar = st.bar;
  if (!bar) return;
  bar.style.display = "flex";
  st.open = true;
  findActiveKey = key;
  // 用选中文字预填（只认本列内的选区，避免把另一列选中的文字带过来）。
  let selText = "";
  try {
    const selection = window.getSelection ? window.getSelection() : null;
    const text = selection ? (selection.toString() || "") : "";
    if (text && text.length <= 100) {
      if (!scopeEl) {
        selText = text.trim();
      } else {
        const node = selection.anchorNode;
        const el = node && (node.nodeType === 1 ? node : node.parentElement);
        if (el && scopeEl.contains(el)) selText = text.trim();
      }
    }
  } catch (e) { selText = ""; }
  if (selText) st.input.value = selText;
  st.input.focus();
  st.input.select();
  findSearchReset(st);
}

function findClose(st) {
  if (!st) return;
  st.open = false;
  if (st.bar) {
    st.bar.style.display = "none";
    // 作用域查找栏挂在列里，切视图/关列后必须真正移除并清引用，否则下次会操作已脱离文档的输入框。
    if (st.scopeEl) {
      try { st.bar.remove(); } catch (e) { /* ignore */ }
      st.bar = null;
      st.input = null;
      st.count = null;
    }
  }
  st.scopeEl = null;
  st.matches = [];
  st.idx = -1;
  if (findActiveKey === st.key) {
    // 橙色当前命中转交给另一条仍打开的查找栏（如果有）。
    findActiveKey = FIND_STATE_KEYS.find((k) => k !== st.key && findStates[k].open) || null;
  }
  findPaint();
}

// 切视图 / 重渲染时一次清掉所有列的查找栏与高亮（旧 DOM 里的 Range 已失效）。
function findCloseAll() {
  findActiveKey = null;
  FIND_STATE_KEYS.forEach((k) => {
    const st = findStates[k];
    st.open = false;
    if (st.bar) { try { st.bar.remove(); } catch (e) { /* ignore */ } }
    st.bar = null;
    st.input = null;
    st.count = null;
    st.scopeEl = null;
    st.matches = [];
    st.idx = -1;
  });
  if (window.CSS && CSS.highlights) {
    CSS.highlights.delete("studio-find-match");
    CSS.highlights.delete("studio-find-current");
  }
}

document.addEventListener("keydown", (e) => {
  const mod = e.ctrlKey || e.metaKey;
  if (mod && !e.altKey && (e.key === "f" || e.key === "F")) {
    e.preventDefault();
    findOpen();
    return;
  }
  if (e.key === "Escape") {
    // 先关掉「焦点所在」的那一条；焦点不在查找栏里时关掉最近交互的那一条。
    const target = findStateByBar(document.activeElement)
      || (findActiveKey ? findStates[findActiveKey] : null);
    if (target && target.open) {
      e.preventDefault();
      findClose(target);
    }
    return;
  }
  if (e.key === "F3") {
    const st = findStateByInput(document.activeElement);
    if (st) {
      e.preventDefault();
      findActiveKey = st.key;
      findMove(st, e.shiftKey ? -1 : 1);
    }
  }
});

/* ================= 启动 ================= */
applyColors();
applyPairPaletteVars();
applyPairBold();
applyMdColors();
applyMsgSideLine();
applyCardSettings();
applyHeadBtnColors();
render();
startSessionPolling();
document.addEventListener("visibilitychange", () => {
  if (S.view === "chat") {
    // 分屏时两列可能都在流式输出：窗口重新可见后两列都要补画一帧。
    if (document.visibilityState === "visible") {
      activeChatStreams.forEach((s) => { try { s._forceRender(); } catch (e) { /* ignore */ } });
    }
    if (activeSessionStream) {
      reportActiveView(S.agentId, S.threadId);
      if (document.visibilityState === "visible") activeSessionStream.maybeAccept();
    }
  }
});
window.addEventListener("focus", () => {
  if (S.view === "chat") {
    activeChatStreams.forEach((s) => { try { s._forceRender(); } catch (e) { /* ignore */ } });
  }
});
// 旧版 store 数据库迁移提示（只弹一次；数据库服务可能还在启动，函数内部会重试）
maybePromptStoreMigration();
