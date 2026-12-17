/* app_snapshot.js — ID147 P6c
 * 从 app/static/js/app.js（基线 41111a4）原样抽出：快照重命名弹窗、快照浏览视图与快照锚点 helper。
 * 原行范围：15138–15558
 */

"use strict";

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

