/* app_chat.js — ID147 P5
 * 从 app/static/js/app.js（基线 41111a4 的 11041–15137 行）原样抽出：
 * 聊天视图 renderChatView 与聊天域顶层辅助（状态栏、消息目录、draft、编辑、分屏等）。
 * 按用户确认：不因行数拆 renderChatView 的内层函数；这里只搬文件归属。
 * 加载顺序：app_session.js 之后、app.js 启动之前。
 */

"use strict";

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
    } catch (e) {
      bodyEl.innerHTML = `<div class="empty"><div class="big">⚠️</div>${esc(e.message)}</div>`;
      return;
    }
    if (!mask.isConnected || currentAgent !== agent) return;
    rememberThreadNames(agent.agent_id, threads);
    const hidden = hiddenThreads(agent.agent_id);
    const vis = threads.filter((th) => showHiddenThreads() || !hidden.has(th.thread_id));
    // 会话名一律显示「显示名称」（重命名只改它；没登记过就是 thread_id 本身）
    const dispMap = threadDisplayNameMap(agent.agent_id, threads);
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
          <span class="tid">${esc(dispMap[th.thread_id] || th.thread_id)}</span>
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

// 进阶设置「左上角会话名称固定占比」：开启时给单会话的会话名整块加固定宽度（默认 1/4），
// 长名称自动换行；关闭时恢复「宽度跟随内容」。旧设置缺字段时按默认开启处理。
// 分屏模式不使用这个占比，名称按内容自然宽/整行自适应。
function applyChatNameWidthLayout() {
  const fixed = !(settingsCache && settingsCache.chat_fixed_name_width === false);
  const pct = (chatNameWidthFraction() * 100).toFixed(2) + "%";
  $$(".chat-head-session").forEach((el) => {
    if (el.closest(".split-head")) {
      el.classList.remove("fixed-name");
      el.style.removeProperty("--chat-name-frac");
      return;
    }
    el.classList.toggle("fixed-name", fixed);
    if (fixed) el.style.setProperty("--chat-name-frac", pct);
    else el.style.removeProperty("--chat-name-frac");
  });
}

/* ===== 直接打印：会话页 Ctrl+P 进入打印候选模式 =====
   候选模式只做“选中哪条 AIMessage”的交互；PDF 转换、落盘、打开浏览器并
   执行 Ctrl+P 都由后端直接打印端点完成。绿色高亮完全交给 :hover，
   不遍历给所有消息加样式，保证同一时刻只有鼠标所在的那一条出现框线。 */
const directPrintPickState = { active: false, view: null };

function exitDirectPrintCandidateMode() {
  const wasActive = directPrintPickState.active;
  const view = directPrintPickState.view;
  if (view && view.isConnected) view.classList.remove("print-candidate");
  directPrintPickState.active = false;
  directPrintPickState.view = null;
  return wasActive;
}

function toggleDirectPrintCandidateMode() {
  if (S.view !== "chat") return false;
  if (directPrintPickState.active) {
    exitDirectPrintCandidateMode();
    return true;
  }
  const view = document.querySelector(".chat-view");
  if (!view) return false;
  // 设置弹窗等模态浮层打开时不抢 Ctrl+P；编辑模式下也不进入（避免把未
  // 提交的草稿或编辑态 DOM 当成正式消息转换）。
  if (document.querySelector(".modal-mask")) return false;
  if (view.querySelector("#editModeBtn.btn-exit-edit")) {
    toast(t("请先退出编辑模式后再进入打印候选模式"), true);
    return true;
  }
  if (chatWidthCtl && typeof chatWidthCtl.isAdjusting === "function" && chatWidthCtl.isAdjusting()) {
    toast(t("请先退出宽度调整模式后再进入打印候选模式"), true);
    return true;
  }
  findCloseAll();
  directPrintPickState.active = true;
  directPrintPickState.view = view;
  view.classList.add("print-candidate");
  return true;
}

async function runDirectPrintCandidate(markdown, agentId, threadId) {
  toast(t("正在转换 PDF 并打开打印窗口…"));
  try {
    const r = await api(
      `/api/agents/${encodeURIComponent(agentId)}/threads/${encodeURIComponent(threadId)}/direct-print`,
      { method: "POST", body: JSON.stringify({ markdown }) },
    );
    const path = (r && r.path) || "";
    if (!r || !r.print_window) {
      toast(
        t("已生成 PDF：{path}；未能自动打开打印窗口：{error}")
          .replace("{path}", path)
          .replace("{error}", (r && r.error) || t("未知错误")),
        true,
      );
      return;
    }
    if (r.system_dialog_requested && !r.system_dialog) {
      toast(
        `${t("已生成 PDF，并已打开打印窗口；未能自动打开系统打印对话框，请在窗口里手动点击“使用系统对话框打印”")}：${path}`,
        true,
      );
      return;
    }
    toast(`${t(r.system_dialog ? "已生成 PDF，并已打开系统打印对话框" : "已生成 PDF，并已打开打印窗口")}：${path}`);
  } catch (e) {
    toast((e && e.message) ? e.message : String(e), true);
  }
}

/* 候选点击必须挂在 window 捕获阶段：文档级外链拦截、块内链接、<summary>
   等都比视图捕获更早；在这里停止传播，整块 AIMessage 才会真的变成一个
   “打印这一条”的点击目标。 */
function onDirectPrintCandidateClick(e) {
  if (!directPrintPickState.active) return;
  const view = directPrintPickState.view;
  if (!view || !view.isConnected) {
    exitDirectPrintCandidateMode();
    return;
  }
  if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
  const block = e.target && e.target.closest
    ? e.target.closest(".history-pane .ai-msg-block[data-md-b64]")
    : null;
  if (!block || !view.contains(block)) return;

  e.preventDefault();
  e.stopPropagation();
  if (typeof e.stopImmediatePropagation === "function") e.stopImmediatePropagation();

  const side = (block.closest(".split-pane-wrap") || {}).dataset?.side || "main";
  const ctx = view._directPrintContext || {};
  const agentId = side === "ref" ? ctx.refAgentId : ctx.agentId;
  const threadId = side === "ref" ? ctx.refThreadId : ctx.threadId;
  let markdown = "";
  try { markdown = b64ToUtf8(block.dataset.mdB64 || ""); } catch (err) { markdown = ""; }

  // 用户确认：点击候选后立即退出候选模式（而不是转换完成后才退出）。
  exitDirectPrintCandidateMode();
  if (!markdown.trim()) {
    toast(t("这条 AI 回复没有可打印的正文"), true);
    return;
  }
  if (!agentId || !threadId) {
    toast(t("无法确定这条 AI 回复所属的会话"), true);
    return;
  }
  runDirectPrintCandidate(markdown, agentId, threadId);
}

window.addEventListener("click", onDirectPrintCandidateClick, true);

async function renderChatView() {
  // 任何一次重建会话视图都退出旧的打印候选状态，避免把已脱离文档的
  // view 引用留在全局状态里。
  exitDirectPrintCandidateMode();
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
  // 显示名由后端返回并缓存在前端；页面刚打开时缓存可能还没有这两个会话，
  // 先补取一次名称（取不到就回退 thread_id，不挡渲染）。
  try {
    await ensureThreadDisplayName(S.agentId, S.threadId);
    if (attachEntry) await ensureThreadDisplayName(attachEntry.agentId, attachEntry.threadId);
  } catch (e) { /* ignore */ }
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
  // 候选模式的全局点击处理从 window 捕获阶段执行；这里保留此视图两列
  // 各自的 agent/thread 上下文，避免参考列的 AIMessage 被误发到主会话。
  view._directPrintContext = {
    agentId: S.agentId,
    threadId: S.threadId,
    refAgentId: attachEntry ? attachEntry.agentId : "",
    refThreadId: attachEntry ? attachEntry.threadId : "",
  };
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
      <button class="btn small" id="localMdConvertBtn" data-head-btn="local-md-convert" style="display:none;" title="${exportLocalMdButtonTitle()}">${exportLocalMdButtonLabel()}</button>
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
      <button class="btn small" id="chainExportBtn" data-head-btn="chain-export" data-export-title-scope="chat" style="display:none;" title="${exportChainButtonTitle("chat")}">${exportChainButtonLabel()}</button>
      <button class="btn small" id="msgDirBtn" data-head-btn="msg-dir" style="position:relative;">☰ ${t("消息目录")}</button>
      <select id="subgraphSel" data-head-btn="subgraph-sel" class="btn small" style="max-width:220px;${mainHasSubs ? "" : "display:none;"}"><option value="">${t("主会话")}</option></select>
      </div>
    </div>
    <div class="direct-print-hint" id="directPrintHint" role="status" aria-live="polite">
      <span class="direct-print-hint-text">🖨 ${t("打印候选模式：点击一条 AI 回复，将它转换为 PDF 并打开打印窗口")}</span>
      <span class="direct-print-hint-keys">${t("Esc / Ctrl+P 退出")}</span>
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
  if (!splitMode) applyChatNameWidthLayout();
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
  let syncSplitHeadLayout = () => {};

  if (splitMode && chatBody) {
    // 分屏模式下所有浮层的几何单独存一份，不与非分屏模式互相影响。
    modalGeomScope = "split";
    /* ── 分屏结构 ───────────────────────────────────────────────
       顶栏（logo / 返回 / 附着按钮）与合并按钮栏保持不动；这里只重排 chat-body：
         #chatSplit (grid)
           row1: 主会话分裂按钮栏 | 分隔线 | 参考会话分裂按钮栏（能一行放下则左右排，否则上下排）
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
        <span class="status-indicator" id="refStatusInd" style="display:none;"></span>
        <select id="refSubgraphSel" data-head-btn="subgraph-sel" class="btn small" style="max-width:220px;${refHasSubs ? "" : "display:none;"}"><option value="">${t("主会话")}</option></select>
        ${!sameStoreNs ? `<button class="btn small" id="refMemoryStoreBtn" data-head-btn="memory-store" title="${t("查看/编辑记忆库")}">🧠 ${t("查看/编辑记忆库")}</button>` : ""}
        <button class="btn small" id="refChainExportBtn" data-head-btn="chain-export" data-export-title-scope="chat" style="display:none;" title="${exportChainButtonTitle("chat")}">${exportChainButtonLabel()}</button>
        <button class="btn small" id="refMsgDirBtn" data-head-btn="msg-dir" style="position:relative;">☰ ${t("消息目录")}</button>
      </div>`;
    refHead.addEventListener("mouseover", () => { chatHoverSide = "ref"; });
    refHead.addEventListener("pointerdown", () => { chatHoverSide = "ref"; }, true);
    splitEl.appendChild(refHead);
    // 参考列自己的浏览器颜色标识（与主列同源、各自按 (agent_id, thread_id) 取色）。
    syncChatBrowserIndicators();
    // 参考列状态栏共用同一套固定宽度逻辑（按分屏字号 12px 量测）。
    applyStatusIndicatorWidth($("#refStatusInd"));
    refSubgraphSel = $("#refSubgraphSel");

    // 「一行模式」能放下时保持名称与按钮左右排；任一列放不下，两列一起改成上下排。
    const splitHeadFitsOneRow = (head) => {
      const right = head && head.querySelector(":scope > .split-head-right");
      if (!right) return true;
      const rightRect = right.getBoundingClientRect();
      const items = Array.from(right.children).filter((el) => {
        const cs = getComputedStyle(el);
        return cs.display !== "none" && cs.visibility !== "hidden" && el.getClientRects().length > 0;
      });
      let minCenter = Infinity, maxCenter = -Infinity;
      for (const el of items) {
        const r = el.getBoundingClientRect();
        const center = r.top + r.height / 2;
        minCenter = Math.min(minCenter, center);
        maxCenter = Math.max(maxCenter, center);
        // 连单个控件都比右侧区域宽时也算放不下。
        if (r.left < rightRect.left - 1 || r.right > rightRect.right + 1) return false;
      }
      if (items.length && maxCenter - minCenter > 4) return false;
      if (right.scrollWidth > right.clientWidth + 1) return false;
      return head.scrollWidth <= head.clientWidth + 1;
    };
    const splitHeadNameFitsOneLine = (head) => {
      const title = head && head.querySelector(".chat-head-session .thread-title");
      if (!title) return true;
      const range = document.createRange();
      range.selectNodeContents(title);
      const rects = Array.from(range.getClientRects())
        .filter((r) => r.width > 0.5 && r.height > 0.5)
        .sort((a, b) => a.top - b.top);
      let lines = 0;
      let bottom = -Infinity;
      for (const r of rects) {
        if (r.top >= bottom - 1) {
          lines += 1;
          bottom = r.bottom;
        } else {
          bottom = Math.max(bottom, r.bottom);
        }
      }
      return lines <= 1;
    };
    let splitHeadsStacked = false;
    syncSplitHeadLayout = () => {
      if (!splitEl || !splitEl.isConnected) return;
      // 先剥掉 .stacked 在“一行模式”下量；参考列空闲时状态栏已被隐藏，不占位置、不参与判定。
      mainHead.classList.remove("stacked");
      refHead.classList.remove("stacked");
      const stack = !(
        splitHeadNameFitsOneLine(mainHead) && splitHeadFitsOneRow(mainHead) &&
        splitHeadNameFitsOneLine(refHead) && splitHeadFitsOneRow(refHead)
      );
      mainHead.classList.toggle("stacked", stack);
      refHead.classList.toggle("stacked", stack);
      if (stack !== splitHeadsStacked) {
        splitHeadsStacked = stack;
        try { repositionPins(); } catch (e) { /* pins 尚未绑定 */ }
        try { repositionFloatingPanels(); } catch (e) { /* ignore */ }
      }
    };
    syncSplitHeadLayout();
    window.addEventListener("resize", syncSplitHeadLayout);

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
      syncSplitHeadLayout();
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
  if (!splitMode) applyChatNameWidthLayout();
  syncChatBrowserIndicators();
  // 分屏参考列的按钮是上面才创建的，这里再统一挂一次顶部按钮栏配色。
  applyHeadBtnColors();
  // 「将本地md转换为HTML/PDF」按钮（在「编辑会话常用prompt」左侧）是否显示由系统设置
  // 决定；这里尽早显隐并同步文案，避免等历史加载完才「跳出来」。
  {
    const localMdBtnEl = $("#localMdConvertBtn");
    if (localMdBtnEl) {
      const showLocalMd = !(settings && settings.show_local_md_convert_button === false);
      localMdBtnEl.style.display = showLocalMd ? "" : "none";
    }
    syncExportModeLabels();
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
  // 设置异步就绪后链条导出等按钮的显隐可能变化，重新判断两列是一行还是上下排。
  if (splitMode) syncSplitHeadLayout();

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
    // 用户确认的退出方式之一：点击右上角「返回会话」时先退出打印候选模式。
    exitDirectPrintCandidateMode();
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
  if (splitMode) syncSplitHeadLayout();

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
  // 「将本地md转换为HTML/PDF」按钮（位于「编辑会话常用prompt」左侧）；
  // 显隐已在上面按设置处理。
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
      const ind = $("#refStatusInd");
      const active = !!mode && mode !== "idle";
      const wasShown = !!ind && ind.style.display !== "none";
      if (ind) ind.style.display = active ? "" : "none";
      setStatusIndicatorEl(ind, mode, actor);
      // 分屏参考列只在非空闲状态显示状态栏；显隐变化会让一行/上下排的判定也变化。
      if (wasShown !== active) syncSplitHeadLayout();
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
      syncSplitHeadLayout();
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
      // 进入编辑模式会替换消息 DOM；先退出打印候选模式，避免悬停样式失效
      // 后仍留下一个“看不见的候选人”状态。
      exitDirectPrintCandidateMode();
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
