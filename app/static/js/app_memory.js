/* app_memory.js — ID147 P6a
 * 从 app/static/js/app.js（基线 41111a4）原样抽出：记忆库（查看 / 编辑）弹窗与列表。
 * 原行范围：1458–1774
 */

"use strict";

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
function buildToolResultHtml(name, raw, displayName) {
  const cfg = toolResultDisplayCfg("stream");
  const { display, truncated, obj } = formatToolResultText(raw, cfg);
  let btn = "";
  if (obj && typeof obj === "object" && BROWSER_TOOL_NAME_RE.test(String(name)) && typeof obj.content === "string") {
    const human = obj.content.replace(/\\r\\n/g, "\n").replace(/\\n/g, "\n").replace(/\\t/g, "\t");
    btn = `<button type="button" class="tool-content-btn" data-tool-content-b64="${utf8ToB64(human)}" title="${t("查看本条工具结果 content 字段的完整内容")}">📄 ${t("查看 content")}</button>`;
  }
  const body = esc(display).replace(/\r\n/g, "\n").replace(/\n/g, "<br>");
  const truncNote = truncated ? `<div class="tool-result-trunc">${t("…（已按设置截断显示）")}</div>` : "";
  const head = `✅ ${t("工具结果")} (<code>${esc(displayName || name)}</code>)`;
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
