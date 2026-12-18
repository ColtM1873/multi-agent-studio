/* app_session_import.js — ID147 P6a
 * 从 app/static/js/app.js（基线 41111a4）原样抽出：主界面「导入会话」向导。
 * 原行范围：1775–2584
 */

"use strict";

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
  (res.results || []).filter(r => r.ok && r.display_name_renamed).forEach(r => {
    toast(t("会话「{a}」的显示名与已有会话冲突，已改为「{b}」")
      .replace("{a}", r.source_display_name || r.source_thread_id || r.thread_id)
      .replace("{b}", r.display_name || r.thread_id));
  });
  (res.results || []).filter(r => r.ok && r.display_name_error).forEach(r => {
    toast(t("会话「{a}」已导入，但显示名未恢复（{err}），可在会话列表里手动重命名。")
      .replace("{a}", r.display_name || r.thread_id)
      .replace("{err}", r.display_name_error), true);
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
