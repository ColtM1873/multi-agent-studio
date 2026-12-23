/* app_chain_export.js — ID147 P6a
 * 从 app/static/js/app.js（基线 41111a4）原样抽出：消息链导出为连续 HTML（选块浮层）。
 * 原行范围：2585–2907
 */

"use strict";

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
  const pdfMode = exportPdfModeOn();
  const humanLines = chainExportClampLines(st.chain_export_human_lines, 3);
  const aiLines = chainExportClampLines(st.chain_export_ai_lines, 5);
  const labels = chatIdentity();

  const mask = document.createElement("div");
  mask.className = "modal-mask";
  mask.innerHTML = `
    <div class="modal chain-pick-modal" data-modal-key="chainExport">
      <h3>🧾 ${pdfMode ? t("将消息链导出为连续PDF文件") : t("将消息链导出为连续HTML文件")}</h3>
      <div class="muted chain-pick-sub">${t("勾选要导出的消息块：每条用户消息与其后的 AI 回复正文为一个消息块；只有一个 AI 回复时整块点击即可选中，有多个 AI 回复时外框/用户消息区域控制整块、内部各条 AI 可单独勾选（每块至少保留一条）。")}</div>
      <div class="chain-pick-list" id="chainPickList">${blocks.map((b, i) => chainExportBlockHTML(b, i, humanLines, aiLines, labels)).join("")}</div>
      <div class="modal-actions chain-pick-actions">
        <button class="btn small" id="chainPickAll" type="button">${t("全选")}</button>
        <button class="btn small" id="chainPickNone" type="button">${t("清空选择")}</button>
        <button class="btn" id="chainPickCancel" type="button">${t("取消")}</button>
        <button class="btn primary" id="chainPickExport" type="button">${pdfMode ? t("导出PDF") : t("导出HTML")}</button>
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
      toast(`${pdfMode ? t("已生成 PDF") : t("已生成 HTML")}：${path}`);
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
