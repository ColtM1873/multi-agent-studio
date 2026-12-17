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
