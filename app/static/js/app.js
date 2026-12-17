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
