/* app_shell.js — ID147 P6c
 * 从 app/static/js/app.js（基线 41111a4）原样抽出：顶栏 / 视图调度 render / 导航；模型下载横幅、外链跳转、Ctrl+F 页内查找。
 * 原行范围：5616–5687、16360–16748
 */

"use strict";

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
  // Ctrl+P 的打印候选模式挂在会话视图上；任何视图重建都先清掉它。
  exitDirectPrintCandidateMode();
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
  if (mod && !e.altKey && !e.shiftKey && (e.key === "p" || e.key === "P")) {
    // 只在会话视图接管 Ctrl+P：进入候选模式，或（候选模式中）再按一次退出。
    // preventDefault 同时挡掉 WebView2/浏览器的默认整页打印。
    if (S.view === "chat") {
      e.preventDefault();
      if (!e.repeat) toggleDirectPrintCandidateMode();
    }
    return;
  }
  if (mod && !e.altKey && (e.key === "f" || e.key === "F")) {
    e.preventDefault();
    findOpen();
    return;
  }
  if (e.key === "Escape") {
    // 用户确认：打印候选模式下按 Esc 退出。优先于查找栏的 Esc。
    if (directPrintPickState.active) {
      e.preventDefault();
      exitDirectPrintCandidateMode();
      return;
    }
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
