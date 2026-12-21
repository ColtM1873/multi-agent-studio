/* app_editor.js — ID147 P6b
 * 从 app/static/js/app.js（基线 41111a4）原样抽出：配置编辑器入口、表单帮助、buildForm/buildPayload 等。
 * 原行范围：8785–8901、9041–10237
 */

"use strict";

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
  // 只读模式由「主界面点击编辑那一刻」的卡片锁定状态决定（S.editorReadOnly）。
  // 打开之后不做实时检测：即使会话随后完工/被验收，这个页面也保持只读；
  // 想进普通编辑界面，需要返回主界面重新点击编辑。
  const readOnly = !isNew && !isDefault && !!S.editorReadOnly;
  let cfg;
  if (S.editingDefault) cfg = await api("/api/default");
  else if (S.agentId) cfg = await api("/api/agents/" + encodeURIComponent(S.agentId));
  else cfg = await api("/api/default");

  const canEditSubs = isNew || isDefault;
  const title = isDefault ? t("编辑默认配置") : (isNew ? t("新建 multi-agent") : `${t("编辑")}「${cfg.name}」`);
  const readonlyTag = readOnly ? ` <span class="readonly-mode-tag">${t("只读模式")}</span>` : "";

  view.innerHTML = `
    <h2 class="section-title">${esc(title)}${readonlyTag}</h2>
    ${isNew ? `<div class="muted" style="margin-bottom:16px;">${t("表单已按默认配置预填，请修改差异项。创建后子 agent 不可增删改名。")}</div>` : ""}
    <div id="editorForm"></div>
    <div style="margin-top:20px;display:flex;gap:12px;justify-content:flex-end;">
      <button class="btn" id="cancelBtn">${readOnly ? t("返回") : t("取消")}</button>
      ${readOnly ? "" : `<button class="btn primary" id="saveBtn">${t("保存")}</button>`}
    </div>`;
  $("#cancelBtn").onclick = () => leave();
  const saveBtn = $("#saveBtn");
  if (saveBtn) saveBtn.onclick = () => saveConfig(cfg, isNew, isDefault);
  await getSettings().catch(() => {});
  buildForm(cfg, canEditSubs);
  if (readOnly) {
    view.classList.add("editor-readonly");
    applyReadOnlyMode($("#editorForm"));
    editorDirty = false;
  } else {
    bindDirty(view);
  }
}

/* 只读模式：文本输入框用 readOnly（仍可聚焦、选中、复制），不能用 disabled，
 * 否则无法复制；复选/单选/下拉、按钮、折叠展开等点击项全部禁用。
 * 表单外（顶部返回、底部返回）仍可正常离开。 */
function applyReadOnlyMode(form) {
  if (!form) return;
  form.querySelectorAll("input").forEach((el) => {
    const type = String(el.getAttribute("type") || "text").toLowerCase();
    if (type === "checkbox" || type === "radio") el.disabled = true;
    else el.readOnly = true;
  });
  form.querySelectorAll("textarea").forEach((el) => { el.readOnly = true; });
  form.querySelectorAll("select").forEach((el) => { el.disabled = true; });
  form.querySelectorAll("button").forEach((el) => { el.disabled = true; });
  // 「额外选项」等折叠内容默认展开；折叠标题不允许再点击或用键盘开合。
  form.querySelectorAll("details").forEach((el) => {
    el.open = true;
    el.addEventListener("toggle", () => { if (!el.open) el.open = true; });
  });
  form.querySelectorAll("summary").forEach((el) => { el.setAttribute("aria-disabled", "true"); });
  // 展开说明的小三角、MCP 健康状态点是 span，没有原生 disabled，需要摘掉点击处理。
  form.querySelectorAll(".exp-tri, .dot").forEach((el) => {
    el.onclick = null;
    el.style.pointerEvents = "none";
    el.setAttribute("aria-disabled", "true");
  });
  // 捕获阶段兜底：内容区里任何点击 / 键盘激活都拦下来，不执行原来的处理函数。
  form.addEventListener("click", (ev) => {
    const hit = ev.target && ev.target.closest && ev.target.closest("button, summary, .exp-tri, .dot");
    if (!hit) return;
    ev.preventDefault();
    ev.stopPropagation();
  }, true);
  form.addEventListener("keydown", (ev) => {
    if (ev.key !== "Enter" && ev.key !== " ") return;
    const hit = ev.target && ev.target.closest && ev.target.closest("button, summary, .exp-tri, .dot");
    if (!hit) return;
    ev.preventDefault();
    ev.stopPropagation();
  }, true);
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
  sub_call_name: "例如 research_agent",
  sub_description: "例如：负责联网搜索，将需要查询的内容与注意事项告知它，它会返回检索到的原文片段。",
  sub_system_prompt: "例如：你是一名联网搜索子 agent，负责为主 agent 检索网页信息，最终输出检索到的原文或相关片段。",
  sub_api_key: "例如 sk-...",
};
const ph = (key) => (settingsCache && settingsCache.show_placeholders !== false) ? ` placeholder="${esc(t(PH[key]))}"` : "";

/* 子 Agent 的“调用名”与主 Agent 保留工具名列。
 * 与 app/config/subagent_names.py 保持一致；名称合规时直接用名称，不会生成 call_name。 */
const SUBAGENT_TOOL_NAME_RE = /^[A-Za-z_][A-Za-z0-9_-]{0,63}$/;
const MAIN_RESERVED_TOOL_NAMES = new Set([
  "read_memory", "write_memory",
  "read_file", "write_file", "edit_file", "list_directory",
  "copy_file", "move_file", "file_delete", "file_search",
  "tool_01_click", "tool_02_type_in_content", "tool_03_scroll", "tool_04_drag",
  "tool_05_type_in_select", "tool_06_interact_sequence", "tool_07_searchable_dropdown",
  "tool_08_click_dropdown", "tool_10_get_full_viewport", "tool_20_list_tabs",
  "tool_21_switch_tab", "tool_30_go_back", "tool_31_refresh", "tool_32_close_tab",
  "tool_33_navigate", "tool_40_return_urls_of_opened_tags",
]);
const subagentNorm = (v) => String(v == null ? "" : v).trim();
const subagentFold = (v) => subagentNorm(v).replace(/[A-Z]/g, (ch) => ch.toLowerCase());
const subagentNameIsDirect = (v) => SUBAGENT_TOOL_NAME_RE.test(subagentNorm(v));
const subagentToolNameIsReserved = (v) => MAIN_RESERVED_TOOL_NAMES.has(subagentFold(v));
const subagentNameNeedsCall = (v) => {
  const name = subagentNorm(v);
  return !!name && !subagentNameIsDirect(name);
};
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

/* ===== 子 Agent 名称 / 调用名校验 =====
 * 合规名称直接用作工具名，不生成调用名；不合规名称才显示右侧调用名输入框。
 * 所有名称与显式调用名共用同一个互斥池，另外排除主 Agent 的固定保留工具名。 */
function subagentNameError(name) {
  if (!name) return t("请填写子 Agent 名称");
  if (!subagentNameIsDirect(name)) return "";
  if (subagentToolNameIsReserved(name)) {
    return t("子 Agent 名称「{name}」是主 Agent 的保留工具名，请修改名称。").replace("{name}", name);
  }
  return "";
}

function subagentCallNameError(callName) {
  if (!callName) return t("请填写调用名");
  if (!subagentNameIsDirect(callName)) {
    return t("调用名不符合规范：必须以英文字母或下划线开头，只能包含英文字母、数字、下划线和短横线，最多 64 个字符。");
  }
  if (subagentToolNameIsReserved(callName)) {
    return t("调用名「{name}」是主 Agent 的保留工具名，不能使用。").replace("{name}", callName);
  }
  return "";
}

function validateSubagentForm(showAll = false) {
  const rows = $$(".subagent-box").map((box, index) => {
    const nameEl = box.querySelector('[data-f="name"]');
    const callEl = box.querySelector('[data-f="call_name"]');
    const callCol = box.querySelector('[data-f="call_name_col"]');
    const name = subagentNorm(nameEl && nameEl.value);
    const needsCall = subagentNameNeedsCall(name);
    if (callCol) callCol.hidden = !needsCall;
    const row = box.querySelector(".sub-name-row");
    if (row) row.classList.toggle("has-call", needsCall);
    if (!needsCall && callEl && callEl.value) callEl.value = "";
    const callName = needsCall && callEl ? subagentNorm(callEl.value) : "";
    return {
      index, box, nameEl, callEl,
      nameElError: box.querySelector('[data-f="name_error"]'),
      callElError: box.querySelector('[data-f="call_name_error"]'),
      name, callName, needsCall,
      nameErr: subagentNameError(name),
      callErr: needsCall ? subagentCallNameError(callName) : "",
      nameConflict: "", callConflict: "",
    };
  });

  // 互斥池：每个子 Agent 的 name 占一个值；只有不合规名称才再放入显式调用名。
  // 合规名称不会额外生成一条同名 call_name，因此不和自己冲突。
  const entries = [];
  rows.forEach((row) => {
    if (row.name) entries.push({ row, field: "name", value: row.name, folded: subagentFold(row.name) });
    if (row.needsCall && row.callName) entries.push({ row, field: "call_name", value: row.callName, folded: subagentFold(row.callName) });
  });
  const groups = new Map();
  entries.forEach((entry) => {
    if (!groups.has(entry.folded)) groups.set(entry.folded, []);
    groups.get(entry.folded).push(entry);
  });
  groups.forEach((items) => {
    if (new Set(items.map((item) => item.row.index)).size < 2) return;
    const involved = items.map((item) => {
      const kind = item.field === "name" ? t("名称") : t("调用名");
      return t("第 {n} 个子 Agent 的{kind}「{value}」")
        .replace("{n}", String(item.row.index + 1))
        .replace("{kind}", kind)
        .replace("{value}", item.value);
    }).join(lang === "zh" ? "、" : ", ");
    const message = t("同一 multi-agent 内所有子 Agent 的名称和调用名共用互斥池，不能重名（英文字母不区分大小写）：{items}")
      .replace("{items}", involved);
    items.forEach((item) => {
      if (item.field === "name") item.row.nameConflict = message;
      else item.row.callConflict = message;
    });
  });

  let firstInvalid = null;
  let firstMessage = "";
  rows.forEach((row) => {
    const nameMsg = [row.nameErr, row.nameConflict].filter(Boolean).join(" ");
    const callMsg = [row.callErr, row.callConflict].filter(Boolean).join(" ");
    const show = showAll || row.box.dataset.touched === "1" || !!row.nameConflict || !!row.callConflict;
    const renderError = (el, msg) => {
      if (!el) return;
      el.hidden = !(show && msg);
      el.textContent = show && msg ? msg : "";
    };
    renderError(row.nameElError, nameMsg);
    renderError(row.callElError, row.needsCall ? callMsg : "");
    if (row.nameEl) row.nameEl.setAttribute("aria-invalid", show && nameMsg ? "true" : "false");
    if (row.callEl) row.callEl.setAttribute("aria-invalid", show && row.needsCall && callMsg ? "true" : "false");
    if (!firstInvalid) {
      if (nameMsg) { firstInvalid = row.nameEl; firstMessage = nameMsg; }
      else if (row.needsCall && callMsg) { firstInvalid = row.callEl; firstMessage = callMsg; }
    }
  });
  return { ok: !firstInvalid, firstInvalid, firstMessage };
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
  const showSubCall = subagentNameNeedsCall(s.name);
  div.innerHTML = `
    <div class="sub-head"><span class="name">🧩 ${t("子 agent")}</span>${canEdit ? `<button class="btn danger small" data-act="remove" type="button">${t("移除")}</button>` : ""}</div>
    <div class="form-grid">
      <div class="field full sub-name-field">
        <div class="sub-name-row${showSubCall ? " has-call" : ""}">
          <div class="sub-name-col">
            <label>${t("名称")} name ${info("子 Agent 的显示名称；名称不能直接作为模型工具名时，需要在右侧填写调用名。创建后不可更改。")}</label>
            <input data-f="name" value="${esc(s.name)}" ${canEdit ? "" : "readonly"}${ph("sub_name")} aria-invalid="false">
            <span class="err-hint sub-name-error" data-f="name_error" hidden></span>
          </div>
          <div class="sub-name-col sub-call-col" data-f="call_name_col" ${showSubCall ? "" : "hidden"}>
            <label>${t("调用名")} ${info("“名称”是给你看的，可以写中文；“调用名”是交给模型服务商的工具名，所以必须以英文字母或下划线开头，只能包含英文字母、数字、下划线和短横线，最多 64 个字符。例如名称“研究助手”可以填调用名 research_agent。它不能和其它子 Agent 的名称或调用名重名，也不能使用主 Agent 的保留工具名。这只影响主 Agent 怎么调用它，不改变子 Agent 的名称和已有历史。")}</label>
            <input data-f="call_name" value="${showSubCall ? esc(s.call_name || "") : ""}" ${canEdit ? "" : "readonly"}${ph("sub_call_name")} aria-invalid="false">
            <span class="sub-call-hint">${t("主 Agent 调用它时使用的名字：以英文字母或下划线开头，可用英文字母、数字、下划线和短横线，最多 64 个字符")}</span>
            <span class="lock-hint">${canEdit ? t("保存后不可更改") : t("创建后不可更改")}</span>
            <span class="err-hint sub-name-error" data-f="call_name_error" hidden></span>
          </div>
        </div>
      </div>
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
  const subNameInput = div.querySelector('[data-f="name"]');
  const subCallInput = div.querySelector('[data-f="call_name"]');
  const validateTouchedSub = () => {
    div.dataset.touched = "1";
    validateSubagentForm(false);
  };
  if (subNameInput) subNameInput.addEventListener("blur", validateTouchedSub);
  if (subCallInput) subCallInput.addEventListener("blur", validateTouchedSub);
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
  const nameValue = subagentNorm(get("name"));
  const callNameValue = subagentNameNeedsCall(nameValue) ? subagentNorm(get("call_name")) : "";
  return {
    name: nameValue,
    ...(callNameValue ? { call_name: callNameValue } : {}),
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
    // 点击保存本身也算“输入完毕”：重新读取全部最新值，不能沿用旧校验结果。
    const subCheck = validateSubagentForm(true);
    if (!subCheck.ok) {
      if (subCheck.firstInvalid) {
        subCheck.firstInvalid.scrollIntoView({ block: "center" });
        subCheck.firstInvalid.focus();
      }
      return toast(subCheck.firstMessage || t("请检查子 agent 的名称和调用名"), true);
    }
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
