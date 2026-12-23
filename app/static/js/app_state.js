/* app_state.js — ID147 P6a
 * 从 app/static/js/app.js（基线 41111a4）原样抽出：全局状态、分屏/附着参考会话偏好、会话宽度调整。
 * 原行范围：4582–4622、4632–5260
 */

"use strict";

/* ================= 状态 ================= */
const S = { view: "agents", agentId: null, agentName: null, threadId: null, snapshotId: null, snapshotFromDeleted: false, editingDefault: false, editorReadOnly: false };
const app = $("#app");
let ws = null;
let isRunning = false;
let statusMode = "idle";
let currentReplyEl = null;
let editorDirty = false;
let settingsCache = null;

/* ===== 导出 PDF 模式 =====
   同一个开关决定导出/转换入口产出 HTML 还是 PDF；配置仍是 export_html_* 那一套，
   字段名与值都不变，这里只负责切换界面文案。 */
function exportPdfModeOn() {
  return !!(settingsCache && settingsCache.export_pdf_instead_of_html === true);
}
function exportLocalMdButtonLabel() {
  return exportPdfModeOn() ? `🖨 ${t("将本地md转换为PDF")}` : `🖨 ${t("将本地md转换为HTML")}`;
}
function exportLocalMdButtonTitle() {
  return exportPdfModeOn()
    ? t("选择一个本地 .md 文件，用系统设置里的「PDF转换配置表」把它转成可打印 PDF，保存在该 md 文件所在目录（同名 .pdf；已存在时另存为带时间戳的文件）。")
    : t("选择一个本地 .md 文件，用系统设置里的「HTML 转换配置表」把它转成可打印 HTML，保存在该 md 文件所在目录（同名 .html；已存在时另存为带时间戳的文件）。");
}
function exportChainButtonLabel() {
  return exportPdfModeOn() ? `🧾 ${t("将消息链导出为连续PDF文件")}` : `🧾 ${t("将消息链导出为连续HTML文件")}`;
}
function exportChainButtonTitle(scope) {
  const isSnapshot = scope === "snapshot";
  if (exportPdfModeOn()) {
    return isSnapshot
      ? t("把本次快照的消息链（用户消息 + AI 回复正文，不含思考与工具调用）导出成一个连续排版的 PDF 文件；点开后勾选要导出的消息块。")
      : t("把本次会话的消息链（用户消息 + AI 回复正文，不含思考与工具调用）导出成一个连续排版的 PDF 文件；点开后勾选要导出的消息块。");
  }
  return isSnapshot
    ? t("把本次快照的消息链（用户消息 + AI 回复正文，不含思考与工具调用）导出成一个连续排版的 HTML 文件；点开后勾选要导出的消息块。")
    : t("把本次会话的消息链（用户消息 + AI 回复正文，不含思考与工具调用）导出成一个连续排版的 HTML 文件；点开后勾选要导出的消息块。");
}
function exportAiButtonLabel() {
  return exportPdfModeOn() ? `🖨 ${t("转换 PDF")}` : `🖨 ${t("转换 HTML")}`;
}
/* 设置保存后让当前界面的顶部按钮 / 每条 AI 回复的按钮即时换成对应文案。 */
function syncExportModeLabels() {
  const localBtn = $("#localMdConvertBtn");
  if (localBtn) {
    localBtn.textContent = exportLocalMdButtonLabel();
    localBtn.title = exportLocalMdButtonTitle();
  }
  $$("#chainExportBtn, #refChainExportBtn").forEach((btn) => {
    btn.textContent = exportChainButtonLabel();
    btn.title = exportChainButtonTitle(btn.dataset.exportTitleScope === "snapshot" ? "snapshot" : "chat");
  });
  $$(".export-html-btn").forEach((btn) => { btn.textContent = exportAiButtonLabel(); });
}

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

