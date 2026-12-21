/* app_session.js — ID147 P4
 * 从 app/static/js/app.js（基线 41111a4）原样抽出：
 *   5261–5615  多实例会话状态 / helper（含 startSessionPolling）
 *   15559–16359 SessionStream 类 + openChatWs 兼容包装（原在快照区之后）
 * 加载顺序：app_markdown.js 之后、其它 app 业务脚本之前。
 */

"use strict";

/* ================= 多实例会话（ID91） ================= */
// 每个 (agent_id, thread_id) 一个 SessionStream；切视图只解绑 DOM，不丢 WebSocket/
// 缓冲；页面刷新后靠后端 run_id+seq 回放重建。
const sessionStreams = new Map();
let activeSessionStream = null;
let sessionSnapshot = { sessions: [], counts: { running: 0, completed: 0 } };
// ID138：浏览器占用快照。进入列表/聊天页拉一次，之后由 SSE（列表页）
// 与 chat WS（browser_occupied 事件）推送更新；不再随 /api/sessions 每 2 秒轮询。
let browserOccupied = {
  hasAbandoned: false,
  agents: new Map(),
  sessions: new Map(),
  abandonedColours: [],
};
let browserEventsSource = null;
let sessionPollTimer = null;
let sessionBallOpen = false;
let threadsStatusTimer = null;
let threadsBrowserAbort = null;
let chatBrowserAbort = null;

function sessionKeyOf(agentId, threadId) { return String(agentId) + "\u0000" + String(threadId); }

function ensureBrowserEvents() {
  if (browserEventsSource) return;
  try {
    browserEventsSource = new EventSource("/api/browser/occupied/stream");
    browserEventsSource.onmessage = (ev) => {
      try { applyBrowserOccupiedSnapshot(JSON.parse(ev.data)); } catch (e) { /* 忽略坏帧 */ }
    };
    // EventSource 自带断线重连；重连后首帧就是完整快照，能自愈。
    browserEventsSource.onerror = () => {};
  } catch (e) {
    browserEventsSource = null;
  }
}

async function refreshBrowserOccupied() {
  try { applyBrowserOccupiedSnapshot(await api("/api/browser/occupied")); } catch (e) { /* 忽略 */ }
}

function applyBrowserOccupiedSnapshot(snap) {
  if (!snap || typeof snap !== "object") return;
  const sessions = new Map();
  for (const item of (snap.occupied_session || [])) {
    if (!item || !item.agent_id || !item.thread_id) continue;
    sessions.set(sessionKeyOf(item.agent_id, item.thread_id), item);
  }
  browserOccupied = {
    hasAbandoned: !!snap.has_abandoned,
    agents: new Map(Object.entries(snap.occupied_agent || {})),
    sessions,
    abandonedColours: Array.isArray(snap.abandoned_colours) ? snap.abandoned_colours : [],
  };
  try { syncChatBrowserIndicators(); } catch (e) { /* ignore */ }
  window.dispatchEvent(new CustomEvent("browser-occupied", { detail: snap }));
}

function getSessionStream(agentId, agentName, threadId) {
  const key = sessionKeyOf(agentId, threadId);
  let stream = sessionStreams.get(key);
  if (!stream) {
    stream = new SessionStream(agentId, agentName, threadId);
    sessionStreams.set(key, stream);
  } else if (agentName) {
    stream.agentName = agentName;
  }
  return stream;
}
function sessionInfoOf(agentId, threadId) {
  return (sessionSnapshot.sessions || []).find(
    (s) => s.agent_id === agentId && s.thread_id === threadId
  ) || null;
}
function browserThemeOf(agentId, threadId) {
  const item = browserOccupied.sessions.get(sessionKeyOf(agentId, threadId));
  return (item && item.colour_theme) ? item.colour_theme : null;
}
function isSessionPending(info) {
  if (!info) return false;
  return ["starting", "running", "stopping", "waiting"].includes(info.status)
    || (info.status === "completed" && !info.accepted);
}

// 卡片状态：只要该 multi-agent 还有任意一个未验收会话，就整体锁住卡片操作。
// 多个会话里只要有一个仍在跑，就优先显示「正在进行」；全部完工待验收才显示「任务完成」。
function agentSessionState(agentId) {
  const list = (sessionSnapshot.sessions || []).filter(
    (s) => s.agent_id === agentId && isSessionPending(s)
  );
  if (!list.length) return "";
  return list.some((s) => s.status !== "completed") ? "running" : "done";
}

function runStateTagHtml(state, title) {
  if (state === "done") return `<span class="thread-run-state done">${t("任务完成")}</span>`;
  if (state === "running") {
    return `<span class="thread-run-state running" title="${esc(title || t("该会话正在进行"))}">
      <span class="thread-run-viewport"><span class="thread-run-track"><span>${t("正在进行")}</span><span>${t("正在进行")}</span></span></span>
    </span>`;
  }
  return "";
}

function syncAgentCardStates() {
  if (S.view !== "agents") return;
  $$(".agent-card").forEach((card) => {
    const state = agentSessionState(card.dataset.id);
    const holder = $(".agent-card-state", card);
    if (holder) holder.innerHTML = runStateTagHtml(state, t("该 multi-agent 有会话正在进行"));
    const locked = !!state;
    $$("button[data-act]", card).forEach((btn) => {
      if (btn.dataset.act === "edit") {
        // 锁定只影响外观与行为：编辑按钮仍可点击（打开只读模式），因此不能设置 disabled。
        btn.classList.toggle("is-locked", locked);
        btn.disabled = false;
        if (locked) {
          btn.setAttribute("aria-disabled", "true");
          btn.title = t("该 multi-agent 还有进行中或待验收的会话，点击以只读方式查看");
        } else {
          btn.removeAttribute("aria-disabled");
          btn.removeAttribute("title");
        }
        return;
      }
      if (!["hide", "del"].includes(btn.dataset.act)) return;
      btn.disabled = locked;
      if (locked) btn.title = t("该 multi-agent 还有进行中或待验收的会话，暂时不能隐藏或删除");
      else btn.removeAttribute("title");
    });
  });
}

let sessionsInFlight = null;
async function refreshSessions() {
  // 同一时刻只发一个 /api/sessions：这个接口由全局 2 秒轮询、各视图进入、
  // 验收后刷新共同触发，重复请求只会互相拖慢（浏览器会话多时尤其明显）。
  if (sessionsInFlight) return sessionsInFlight;
  const task = (async () => {
    try {
      sessionSnapshot = await api("/api/sessions");
    } catch (e) {
      return sessionSnapshot;
    }
    // 后端在每项上带有效显示名；同步进缓存，供会话页标题、悬浮球等同步读取。
    (sessionSnapshot.sessions || []).forEach((s) => {
      if (s && s.display_name) rememberThreadName(s.agent_id, s.thread_id, s.display_name);
    });
    updateSessionBall();
    syncAgentCardStates();
    // 会话页顶栏的浏览器颜色标识跟着同一份快照刷新（浏览器开了/关了都会自动更新）。
    syncChatBrowserIndicators();
    return sessionSnapshot;
  })();
  sessionsInFlight = task;
  try {
    return await task;
  } finally {
    if (sessionsInFlight === task) sessionsInFlight = null;
  }
}

async function acceptSession(agentId, threadId) {
  try {
    const r = await api(`/api/sessions/${encodeURIComponent(agentId)}/threads/${encodeURIComponent(threadId)}/accept`, { method: "POST" });
    await refreshSessions();
    return !!r.ok;
  } catch (e) {
    return false;
  }
}

function reportActiveView(agentId, threadId) {
  api("/api/sessions/active", {
    method: "POST",
    body: JSON.stringify({
      agent_id: agentId || null,
      thread_id: threadId || null,
      visible: document.visibilityState === "visible",
    }),
  }).catch(() => {});
}

/* ---------- 应用内悬浮球（WebView2 DOM，非 OS 窗口） ---------- */
function sessionBallSize() {
  const wrap = $("#sessionBallWrap");
  if (wrap && wrap.style.display !== "none") {
    // offsetWidth/Height 不受入场缩放动画影响，避免刚显示时量到缩小后的尺寸而夹偏。
    if (wrap.offsetWidth > 0 && wrap.offsetHeight > 0) {
      return { w: wrap.offsetWidth, h: wrap.offsetHeight };
    }
  }
  return { w: 320, h: 40 };
}
function sessionBallLayoutPos(wrap) {
  const left = Number.parseFloat(wrap.style.left);
  const top = Number.parseFloat(wrap.style.top);
  if (Number.isFinite(left) && Number.isFinite(top)) return { x: left, y: top };
  const r = wrap.getBoundingClientRect();
  return { x: r.left, y: r.top };
}
function clampSessionBallPos(pos, size) {
  const dims = size || sessionBallSize();
  const w = dims.w || 320, h = dims.h || 40, m = 8;
  return {
    x: Math.min(Math.max(m, pos.x), Math.max(m, window.innerWidth - w - m)),
    y: Math.min(Math.max(m, pos.y), Math.max(m, window.innerHeight - h - m)),
  };
}
function loadSessionBallPos() {
  try {
    const p = JSON.parse(localStorage.getItem("session-ball-pos") || "null");
    if (p && typeof p.x === "number" && typeof p.y === "number") return p;
  } catch (e) {}
  // 先放在右边缘，等悬浮球真正显示、量到实际宽度后再夹紧（避免用猜测宽度留出空隙）。
  return { x: window.innerWidth - 8, y: Math.round(window.innerHeight * 0.55) };
}
function applySessionBallPos(pos) {
  const wrap = $("#sessionBallWrap");
  if (!wrap) return;
  wrap.style.left = pos.x + "px";
  wrap.style.top = pos.y + "px";
}
function ensureSessionBall() {
  if ($("#sessionBallWrap")) return;
  const wrap = document.createElement("div");
  wrap.id = "sessionBallWrap";
  wrap.className = "session-ball-wrap";
  wrap.style.display = "none";
  wrap.innerHTML = `
    <div class="session-ball-panel" id="sessionBallPanel" style="display:none;"></div>
    <button type="button" class="session-ball" id="sessionBallBtn" title="${t("查看正在进行的对话")}">
      <span class="session-ball-glow"></span>
      <span class="session-ball-text" id="sessionBallText"></span>
    </button>`;
  document.body.appendChild(wrap);
  applySessionBallPos(loadSessionBallPos());

  const btn = $("#sessionBallBtn");
  const panel = $("#sessionBallPanel");
  btn.onclick = (e) => {
    e.stopPropagation();
    if (btn.dataset.dragged === "1") { btn.dataset.dragged = "0"; return; }
    sessionBallOpen = !sessionBallOpen;
    panel.style.display = sessionBallOpen ? "" : "none";
    updateSessionBallPanel();
    if (sessionBallOpen) requestAnimationFrame(positionSessionBallPanel);
  };
  panel.onclick = (e) => e.stopPropagation();
  document.addEventListener("pointerdown", (e) => {
    if (!sessionBallOpen) return;
    if (wrap.contains(e.target)) return;
    sessionBallOpen = false;
    panel.style.display = "none";
  });

  let drag = null;
  btn.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return;
    const p = sessionBallLayoutPos(wrap);
    drag = { sx: e.clientX, sy: e.clientY, x: p.x, y: p.y, moved: false };
    btn.dataset.dragged = "0";
    btn.setPointerCapture(e.pointerId);
  });
  btn.addEventListener("pointermove", (e) => {
    if (!drag) return;
    const dx = e.clientX - drag.sx, dy = e.clientY - drag.sy;
    if (!drag.moved && (Math.abs(dx) > 4 || Math.abs(dy) > 4)) drag.moved = true;
    if (!drag.moved) return;
    const pos = clampSessionBallPos({ x: drag.x + dx, y: drag.y + dy });
    applySessionBallPos(pos);
    drag.pos = pos;
  });
  btn.addEventListener("pointerup", (e) => {
    if (!drag) return;
    if (drag.moved && drag.pos) {
      localStorage.setItem("session-ball-pos", JSON.stringify(drag.pos));
      btn.dataset.dragged = "1";
      setTimeout(() => { btn.dataset.dragged = "0"; }, 30);
    }
    try { btn.releasePointerCapture(e.pointerId); } catch (err) {}
    drag = null;
  });
  window.addEventListener("resize", () => {
    const wrap2 = $("#sessionBallWrap");
    if (!wrap2 || wrap2.style.display === "none") return;
    applySessionBallPos(clampSessionBallPos(sessionBallLayoutPos(wrap2)));
  });
}

function positionSessionBallPanel() {
  const panel = $("#sessionBallPanel");
  if (!panel || panel.style.display === "none") return;
  panel.style.bottom = "0";
  panel.style.top = "auto";
  const r = panel.getBoundingClientRect();
  if (r.top < 8) {
    panel.style.bottom = "auto";
    panel.style.top = "0";
  }
}

function updateSessionBallPanel() {
  const panel = $("#sessionBallPanel");
  if (!panel) return;
  const list = sessionSnapshot.sessions || [];
  if (!list.length) { panel.innerHTML = ""; return; }
  panel.innerHTML = list.map((s) => {
    const done = s.status === "completed";
    const statusText = done ? t("已经完工") : t("正在进行");
    return `<div class="session-ball-row ${done ? "done" : "running"}" data-a="${esc(s.agent_id)}" data-t="${esc(s.thread_id)}">
      <span class="session-ball-row-name">@${esc(s.agent_name || s.agent_id)} - ${esc(s.display_name || threadDisplayName(s.agent_id, s.thread_id))}</span>
      <span class="session-ball-row-state">${statusText}</span>
    </div>`;
  }).join("");
  $$("#sessionBallPanel .session-ball-row").forEach((row) => {
    row.onclick = () => {
      sessionBallOpen = false;
      panel.style.display = "none";
      goChat(row.dataset.a, (list.find((x) => x.agent_id === row.dataset.a) || {}).agent_name || row.dataset.a, row.dataset.t);
    };
  });
}

function updateSessionBall() {
  ensureSessionBall();
  const wrap = $("#sessionBallWrap");
  const panel = $("#sessionBallPanel");
  const textEl = $("#sessionBallText");
  if (!wrap || !textEl) return;
  const running = Number(sessionSnapshot.counts && sessionSnapshot.counts.running) || 0;
  const completed = Number(sessionSnapshot.counts && sessionSnapshot.counts.completed) || 0;
  const list = sessionSnapshot.sessions || [];
  // 用户就在唯一的那个“正在进行”会话里：悬浮球按需求保持隐藏；点返回后 render()
  // 会立即重算并显示。若还有其它待验收/进行中的会话，则仍显示以便跳转。
  const onlyCurrent = list.length === 1
    && S.view === "chat"
    && S.agentId === list[0].agent_id
    && S.threadId === list[0].thread_id;
  if (!list.length || onlyCurrent) {
    wrap.style.display = "none";
    sessionBallOpen = false;
    if (panel) panel.style.display = "none";
    return;
  }
  wrap.style.display = "";
  const label = completed > 0
    ? t("当前有 {a} 个对话正在进行，{b} 个已经完工").replace("{a}", running).replace("{b}", completed)
    : t("当前有 {a} 个对话正在进行").replace("{a}", running);
  textEl.textContent = label;
  const btn = $("#sessionBallBtn");
  if (btn) {
    btn.title = label;
    btn.classList.toggle("has-done", completed > 0);
  }
  applySessionBallPos(clampSessionBallPos(sessionBallLayoutPos(wrap), sessionBallSize()));
  const onLeft = sessionBallLayoutPos(wrap).x < window.innerWidth / 2;
  panel.classList.toggle("panel-right", onLeft);
  panel.classList.toggle("panel-left", !onLeft);
  if (sessionBallOpen) {
    panel.style.display = "";
    updateSessionBallPanel();
    requestAnimationFrame(positionSessionBallPanel);
  }
}

function startSessionPolling() {
  if (sessionPollTimer) return;
  refreshSessions();
  sessionPollTimer = setInterval(refreshSessions, 2000);
}

class SessionStream {
  constructor(agentId, agentName, threadId) {
    this.agentId = agentId;
    this.agentName = agentName || agentId;
    this.threadId = threadId;
    this.ws = null;
    this.runId = "";
    this.lastSeq = 0;
    this.status = "idle";
    this.endReason = "";
    this.accepted = true;
    this.backfill = false;
    // 本轮 error 事件是否带 resend_safe（后端只读确认 checkpoint 尾部是未回复的用户消息）。
    // 供 send() 的失败分支决定要不要在回填气泡里补「可以直接重发」的说明。
    this.resendSafe = false;
    this.stopping = false;
    this.phase = "";
    this.historyMarkdown = "";
    this.baseHtml = null;
    this.replyEl = null;
    this.buffers = this._freshBuffers();
    this.view = null;
    this.viewState = { scrollTop: null, pinned: false };
    this.pendingInterrupt = null;
    this._interrupting = false;
    this._attachPromise = null;
    this._attachResolve = null;
    this._replayDone = false;
    this._commandPromise = null;
    this._commandResolve = null;
    this._startingCommand = false;
    // 最近一次命令失败的原因（error 事件里的 message）。命令返回 false 时，
    // 调用方用它把「到底为什么失败」显示出来，而不是只弹一句通用文案。
    this.lastCommandError = "";
    this._accepting = false;
    this._historyPending = false;
    this._disposed = false;
    this._reconnectTimer = null;
    this._reconnectAttempts = 0;
    // 流式渲染调度（见 _schedule）
    this._renderScheduled = false;
    this._rafId = 0;
    this._renderTimer = 0;
  }

  _freshBuffers() {
    return {
      main_user: "",
      segments: [],
      configuredSubs: [],
      featureEnabled: false,
      _domOwner: null,
    };
  }

  isBusy(status = this.status) {
    return ["starting", "running", "stopping", "waiting"].includes(status);
  }

  /* 分屏后一个视图里可能同时挂着两个 SessionStream；所有「当前滚动容器 / 图钉状态 /
     状态指示器」都必须走各自 view，不能再全局查 #historyPane / #statusInd。 */
  _paneEl() {
    if (this.view && this.view.paneEl) return this.view.paneEl;
    return $("#historyPane");
  }

  _isPinned() {
    if (this.view && typeof this.view.isPinned === "function") return !!this.view.isPinned();
    return pinned;
  }

  _setStatus(mode, actor) {
    if (this.view && typeof this.view.setStatus === "function") this.view.setStatus(mode, actor);
    else setStatusIndicator(mode, actor);
  }

  _statusMode() {
    if (this.view && typeof this.view.getStatusMode === "function") return this.view.getStatusMode();
    return statusMode;
  }

  beginRun(historyEl) {
    if (this.view && this.view.historyEl) historyEl = this.view.historyEl;
    this.baseHtml = historyEl ? historyEl.innerHTML : this.baseHtml;
    // 旧 replyEl 已经显示在页面上，作为历史的一部分保留；只把引用换成新的。
    this.replyEl = null;
    this.buffers = this._freshBuffers();
    this.runId = "";
    this.lastSeq = 0;
    this.status = "starting";
    this.endReason = "";
    this.accepted = false;
    this.backfill = false;
    this.resendSafe = false;
    this.stopping = false;
    this.phase = "";
    this.historyMarkdown = "";
    this.pendingInterrupt = null;
    this._interrupting = false;
    this._historyPending = false;
    this._startingCommand = true;
    this._ensureReplyEl();
  }

  releaseReply() {
    this.replyEl = null;
    this.buffers = this._freshBuffers();
    this.status = "idle";
    this.stopping = false;
    this.phase = "";
    this.pendingInterrupt = null;
    this._startingCommand = false;
    // 丢掉挂起的渲染调度，避免旧回复的定时器在新一轮里又触发一次渲染。
    this._renderScheduled = false;
    if (this._rafId) { cancelAnimationFrame(this._rafId); this._rafId = 0; }
    if (this._renderTimer) { clearTimeout(this._renderTimer); this._renderTimer = 0; }
  }

  _ensureReplyEl() {
    if (!this.replyEl) {
      this.replyEl = document.createElement("div");
      this.replyEl.className = "current-reply md-body markdown-body";
    }
    if (this.view && this.view.historyEl && this.replyEl.parentElement !== this.view.historyEl) {
      this.view.historyEl.appendChild(this.replyEl);
    }
    if (this.view) currentReplyEl = this.replyEl;
    return this.replyEl;
  }

  attachView(view) {
    this.view = view;
    if (view.historyEl) {
      if (this.baseHtml != null) {
        view.historyEl.innerHTML = this.baseHtml;
        injectExportButtons(view.historyEl);
        pairRepairDom(view.historyEl, "render");
        // 参考列永远是只读参照：即使复用的 baseHtml 来自主列（里面带撤回图标）也要摘掉。
        if (view.refSide) view.historyEl.querySelectorAll(".retract-btn").forEach((n) => n.remove());
      } else if (this.historyMarkdown) {
        setHistoryHtml(view.historyEl, this.historyMarkdown);
        injectExportButtons(view.historyEl);
      }
      if (!this.replyEl && this.isBusy()) this._ensureReplyEl();
      if (this.replyEl) view.historyEl.appendChild(this.replyEl);
      this.renderStream();
    }
    this.reportActive();
    const attach = this.connect();
    attach.finally(() => {
      this.syncView();
      const pane = this._paneEl();
      if (pane && this.viewState.scrollTop != null) pane.scrollTop = this.viewState.scrollTop;
      if (this.pendingInterrupt) this._showInterrupt();
      if (this.status === "completed" && !this.accepted) this.maybeAccept();
    });
    return attach;
  }

  detachView() {
    if (!this.view) return;
    const pane = this._paneEl();
    if (pane) {
      this.viewState.scrollTop = pane.scrollTop;
      this.viewState.pinned = pane.scrollHeight - pane.scrollTop - pane.clientHeight < 48;
    }
    if (!this.isBusy()) {
      // 已结束：**不要**把当前 DOM 缓存成静态基线。
      //   1) 本轮刚结束时历史可能还没接上，DOM 里是流式回复块（`.current-reply` 里的
      //      `.ai-msg-block` 没有 data-md-b64），缓存后重进会停在「流式输出界面」，
      //      而且没有「转换 HTML / 导出 md 文件」按钮；
      //   2) innerHTML 快照恢复的按钮不保留 onclick，点了也没反应。
      // 一律丢弃基线，下次进入重新用 /history 渲染（服务端权威、按钮可点）。
      this.baseHtml = null;
      this.historyMarkdown = "";
      this.replyEl = null;
    } else if (this.replyEl) {
      this.replyEl.remove();
    }
    this.view = null;
    if (currentReplyEl) currentReplyEl = null;
  }

  dispose() {
    this._disposed = true;
    if (this._reconnectTimer) { clearTimeout(this._reconnectTimer); this._reconnectTimer = null; }
    try { if (this.ws) this.ws.close(); } catch (e) {}
    this.ws = null;
  }

  reportActive() {
    if (this.view && this.view.reportActive === false) return;
    if (S.view === "chat" && S.agentId === this.agentId && S.threadId === this.threadId) {
      reportActiveView(this.agentId, this.threadId);
    }
  }

  connect() {
    if (this.ws && this.ws.readyState === WebSocket.OPEN && this._replayDone) {
      return Promise.resolve();
    }
    if (this._attachPromise) return this._attachPromise;
    this._disposed = false;
    this._attachPromise = new Promise((resolve) => { this._attachResolve = resolve; });
    const proto = location.protocol === "https:" ? "wss" : "ws";
    let sock;
    try {
      sock = new WebSocket(`${proto}://${location.host}/api/agents/${encodeURIComponent(this.agentId)}/threads/${encodeURIComponent(this.threadId)}/chat`);
    } catch (e) {
      this._resolveAttach();
      return Promise.resolve();
    }
    this.ws = sock;
    sock.onopen = () => {
      this._reconnectAttempts = 0;
      try {
        sock.send(JSON.stringify({ type: "attach", run_id: this.runId || "", since: this.lastSeq || 0 }));
      } catch (e) {
        this._resolveAttach();
      }
    };
    sock.onmessage = (ev) => {
      let msg;
      try { msg = JSON.parse(ev.data); } catch (e) { return; }
      this._handleMessage(msg).catch((err) => console.error(err));
    };
    sock.onerror = () => {};
    sock.onclose = () => {
      if (this.ws === sock) this.ws = null;
      this._replayDone = false;
      this._resolveAttach();
      if (this._disposed) return;
      if (this._reconnectTimer) return;
      this._reconnectAttempts += 1;
      const delay = Math.min(5000, 700 * this._reconnectAttempts);
      this._reconnectTimer = setTimeout(() => {
        this._reconnectTimer = null;
        if (!this._disposed) this.connect();
      }, delay);
    };
    return this._attachPromise;
  }

  _resolveAttach() {
    this._attachPromise = null;
    if (this._attachResolve) {
      const fn = this._attachResolve;
      this._attachResolve = null;
      fn();
    }
  }

  _resolveCommand(value) {
    if (this._commandResolve) {
      const fn = this._commandResolve;
      this._commandResolve = null;
      this._commandPromise = null;
      fn(value);
    }
    this._startingCommand = false;
    if (value === false) refreshSessions();
  }

  async sendCommand(command) {
    this.lastCommandError = "";
    // 上一轮的「可放心重发」标记不能漏到这一轮：等本轮 error 事件再重新置位。
    this.resendSafe = false;
    this._commandPromise = new Promise((resolve) => { this._commandResolve = resolve; });
    this._startingCommand = true;
    const attached = await this.connect();
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      this.lastCommandError = t("无法连接到服务端，请确认程序仍在运行后重试。");
      this._resolveCommand(false);
      return false;
    }
    try { this.ws.send(JSON.stringify(command)); }
    catch (e) {
      this.lastCommandError = t("连接已断开，操作未完成。");
      this._resolveCommand(false);
      return false;
    }
    return await this._commandPromise;
  }

  async sendRaw(command) {
    await this.connect();
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      try { this.ws.send(JSON.stringify(command)); } catch (e) {}
    }
  }

  async stop() {
    this.stopping = true;
    this.status = "stopping";
    this.syncView();
    await this.sendRaw({ type: "stop" });
  }

  async _loadFinalHistory(runId) {
    // 重渲染前先记住「用户正在看哪一行」：本轮结束会把页面的流式 DOM 换成
    // /history 的权威渲染，两条链路的块高 / 结构不同，只按像素 scrollTop 复原
    // 会跳到别处（历史更短时还会被钳到最底部），所以这里用语义锚点。
    const pane = this._paneEl();
    const anchor = capturePaneAnchor(pane);
    try {
      const h = await api(`/api/agents/${encodeURIComponent(this.agentId)}/threads/${encodeURIComponent(this.threadId)}/history${(this.view && this.view.refSide) ? "?retractable=0" : ""}`);
      if (this.runId === runId && this.status === "completed") {
        this.historyMarkdown = h.markdown || "";
        this.baseHtml = null;
        this.replyEl = null;
        if (this.view && this.view.historyEl) {
          setHistoryHtml(this.view.historyEl, this.historyMarkdown);
          injectExportButtons(this.view.historyEl);
          // 保持用户的阅读位置：原来在底部就跟到底，否则把锚点那一行拉回原处。
          if (pane && pane.isConnected) restorePaneAnchor(pane, anchor);
          this.syncView();
        }
      }
    } catch (e) { /* 历史拉取失败时保留当前 DOM，不影响验收 */ }
    finally {
      this._historyPending = false;
      this.maybeAccept();
    }
  }

  async maybeAccept() {
    if (this._historyPending) return;
    if (this.status !== "completed" || this.accepted || this._accepting) return;
    if (!(this.view && S.view === "chat" && S.agentId === this.agentId && S.threadId === this.threadId)) return;
    if (document.visibilityState !== "visible") return;
    this._accepting = true;
    const ok = await acceptSession(this.agentId, this.threadId);
    this._accepting = false;
    if (ok) {
      this.accepted = true;
      this.status = "idle";
      this.endReason = "";
      this.backfill = false;
      this.syncView();
    }
  }

  syncView() {
    if (!this.view) return;
    const busy = this.isBusy();
    const mode = this.status === "waiting" ? "waiting" : (this.phase || "thinking");
    this.view.setRunning(busy, mode);
    if (this.status === "stopping") this.view.markStopping();
    this.view.updateSendState();
  }

  async _handleMessage(msg) {
    if (msg.type === "browser_occupied") {
      // ID138：浏览器占用快照（由 chat_ws 从事件总线转发）。不带 run_id/seq，
      // 不参与回放与去重；直接更新全局快照并通知各视图。
      applyBrowserOccupiedSnapshot(msg);
      return;
    }
    if (msg.type === "run_state") {
      this._handleRunState(msg);
      return;
    }
    if (msg.type === "replay_done") {
      this.lastSeq = Math.max(this.lastSeq, Number(msg.seq) || 0);
      this._replayDone = true;
      this._resolveAttach();
      this.syncView();
      if (this.status === "completed" && this._commandPromise) {
        // 断线期间 run 已经完成：completed 快照不会再回放 done，必须在这里收尾，
        // 否则发送按钮会一直等一个永远不来的 done。
        const result = { stopped: this.endReason === "stopped", backfill: !!this.backfill };
        this._resolveCommand(result);
        if (this.view && !result.stopped && this.view.onDone) this.view.onDone(result);
        refreshSessions();
      } else if (!this.isBusy() && this.status === "idle" && this._commandPromise) {
        // 命令在断线时丢了：没有 run 可等，直接按失败处理（原因尽量说清楚）。
        this.lastCommandError = this.lastCommandError || t("连接已断开，操作未完成。");
        this._resolveCommand(false);
      }
      if (this.status === "completed" && !this.accepted) this.maybeAccept();
      return;
    }
    if (msg.run_id && typeof msg.seq === "number") {
      if (msg.run_id === this.runId && msg.seq <= this.lastSeq) return;
      if (msg.run_id === this.runId || !this.runId) {
        this.runId = this.runId || msg.run_id;
        this.lastSeq = Math.max(this.lastSeq, msg.seq);
      }
    }
    await this._handleEvent(msg);
  }

  _handleRunState(msg) {
    const wasStatus = this.status;
    const wasCompleted = wasStatus === "completed";
    if (msg.run_id && msg.run_id !== this.runId) {
      const ours = this._startingCommand;
      this.runId = msg.run_id;
      if (!ours) {
        if (this.view && this.view.historyEl) {
          this.baseHtml = this.view.historyEl.innerHTML;
          this.replyEl = null;
        }
        this.buffers = this._freshBuffers();
        this.lastSeq = 0;
        if (["starting", "running", "stopping", "waiting"].includes(msg.status)) {
          this._ensureReplyEl();
        }
      }
      this._startingCommand = false;
    }
    this.status = msg.status || this.status;
    this.endReason = msg.end_reason || "";
    this.accepted = !!msg.accepted;
    this.backfill = !!msg.backfill;
    this.stopping = this.status === "stopping";
    if (Array.isArray(msg.sub_agents) && msg.sub_agents.length) {
      this.buffers.configuredSubs = msg.sub_agents;
      this.buffers.featureEnabled = msg.sub_agents.length >= 2;
    }
    if (msg.snapshot) {
      this.lastSeq = 0;
      if (this.status === "completed") {
        this.lastSeq = Number(msg.seq) || 0;
        this.historyMarkdown = msg.history_markdown || "";
        this.baseHtml = null;
        if (this.view && this.view.historyEl && !wasCompleted) {
          if (this.historyMarkdown) {
            this.replyEl = null;
            // 同样是「流式 DOM → 历史渲染」：保持用户当前的阅读位置
            const pane = this._paneEl();
            const anchor = capturePaneAnchor(pane);
            setHistoryHtml(this.view.historyEl, this.historyMarkdown);
            injectExportButtons(this.view.historyEl);
            if (pane && pane.isConnected) restorePaneAnchor(pane, anchor);
          } else {
            // 断线期间完成、后端不回放事件：重新拉一次最终历史，否则只看到断线前
            // 的半截回复。拉完之前不要自动验收，避免把半截内容当成已读。
            this._historyPending = true;
            this._loadFinalHistory(msg.run_id);
          }
        }
      } else if (this.isBusy()) {
        this.historyMarkdown = msg.history_markdown || "";
        if (this.view && this.view.historyEl && this.historyMarkdown
          && (!this.replyEl || this.replyEl.childElementCount === 0)) {
          this.baseHtml = null;
          setHistoryHtml(this.view.historyEl, this.historyMarkdown);
          injectExportButtons(this.view.historyEl);
          this._ensureReplyEl();
          this.renderStream();
        } else if (this.view && this.view.historyEl && !this.replyEl) {
          // 运行时还在构建、基线尚未拿到：保留 renderChatView 已加载的 /history。
          this._ensureReplyEl();
        }
      } else {
        this.lastSeq = Number(msg.seq) || 0;
      }
      if (msg.interrupt_prompt) this.pendingInterrupt = msg.interrupt_prompt;
    }
    this.syncView();
    if (this.isBusy()) {
      // 让 2s 轮询之外也能立刻把“正在进行”写进悬浮球/线程列表的全局快照。
      refreshSessions();
    }
    if (
      !msg.snapshot
      && this.status === "completed"
      && this.endReason === "error"
      && !this.accepted
    ) {
      // 失败也属于“本轮结束”；用户正看着该会话且页面可见时按验收处理。
      this.maybeAccept();
    }
  }

  _handleEvent(msg) {
    switch (msg.type) {
      case "text":
        if (msg.source === "main" || msg.source.startsWith("sub:")) this._leaveLoading("answering", msg.source);
        if (msg.source === "main_user") this.buffers.main_user += msg.text;
        else if (msg.source === "main") this._pushMain("text", msg.text);
        else this._pushSub(msg.source.replace(/^sub:/, ""), "text", msg.text);
        this._schedule();
        break;
      case "reasoning":
        this._leaveLoading("thinking", msg.source);
        if (msg.source === "main") this._pushMain("reasoning", msg.text);
        else this._pushSub(msg.source.replace(/^sub:/, ""), "reasoning", msg.text);
        this._schedule();
        break;
      case "sub_agents":
        this.buffers.configuredSubs = msg.names || [];
        this.buffers.featureEnabled = this.buffers.configuredSubs.length >= 2;
        this._schedule();
        break;
      case "subgraph_start": {
        let seg = this._lastSeg();
        if (!seg || seg.kind !== "sub") {
          seg = { kind: "sub", subs: {}, order: [], marks: {}, selected: null };
          this.buffers.segments.push(seg);
        }
        if (!seg.subs[msg.name]) { seg.subs[msg.name] = []; seg.order.push(msg.name); }
        seg.marks[msg.name] = "running";
        if (!seg.selected) seg.selected = msg.name;
        this._schedule();
        break;
      }
      case "subgraph_end": {
        for (let i = this.buffers.segments.length - 1; i >= 0; i--) {
          const seg = this.buffers.segments[i];
          if (seg.kind === "sub" && seg.marks[msg.name] === "running") { seg.marks[msg.name] = "done"; break; }
        }
        this._schedule();
        break;
      }
      case "phase":
        this.phase = msg.phase || "";
        if (this.view) this._setStatus(msg.phase, this._actorOf(msg.source));
        break;
      case "tool_call": {
        const isSub = typeof msg.source === "string" && msg.source.startsWith("sub:");
        if (isSub && settingsCache && settingsCache.show_sub_agent_tools === false) break;
        this._leaveLoading("thinking", msg.source || "main");
        let tcHtml = `\n\n🔧 **${t("工具调用")}**: \`${esc(msg.display_name || msg.name)}\`\n\n`;
        if (msg.args && Object.keys(msg.args).length) tcHtml += "```json\n" + JSON.stringify(msg.args, null, 2) + "\n```\n\n";
        if (isSub) this._pushSub(msg.source.replace(/^sub:/, ""), "tool", tcHtml);
        else this._pushMain("tool", tcHtml);
        this._schedule();
        break;
      }
      case "tool_result": {
        const isSub = typeof msg.source === "string" && msg.source.startsWith("sub:");
        if (isSub && settingsCache && settingsCache.show_sub_agent_tools === false) break;
        this._leaveLoading("thinking", msg.source || "main");
        const rHtmlRaw = buildToolResultHtml(msg.name, msg.content, msg.display_name);
        // 流式工具结果是自己拼的 HTML（不走 renderMd），配对符号着色在这里补一次。
        const rHtml = pairRenderEnabled() ? colorizePairHtml(rHtmlRaw, "render") : rHtmlRaw;
        if (isSub) this._pushSub(msg.source.replace(/^sub:/, ""), "tool_result", rHtml);
        else this._pushMain("tool_result", rHtml);
        this._schedule();
        break;
      }
      case "interrupt":
        this.pendingInterrupt = msg.prompt || "";
        if (this.view) this._showInterrupt();
        break;
      case "status":
        if (msg.status === "loading" && this.view) this._setStatus("loading");
        else if (msg.status === "ready") this._leaveLoading("thinking", "main");
        break;
      case "snapshot_saved":
        toast(t("已归档为快照（{n} 条消息）").replace("{n}", String(msg.total_messages || 0)));
        break;
      case "stopping":
        this.status = "stopping";
        this.stopping = true;
        this.syncView();
        break;
      case "backfill":
        this.backfill = true;
        break;
      case "done": {
        this.status = "completed";
        this.endReason = msg.stopped ? "stopped" : "done";
        this.stopping = false;
        this.phase = "";
        this.syncView();
        const result = { stopped: !!msg.stopped, backfill: !!this.backfill };
        this._resolveCommand(result);
        if (this.view) {
          if (!result.stopped && this.view.onDone) this.view.onDone(result);
        }
        refreshSessions();
        // 本轮结束：把页面上这轮流式 DOM 换成 /history 的权威渲染 —— 历史界面的
        // Checkpoint 信息块、折叠思考/工具块，以及每条助手回复下方的
        // 「转换 HTML / 导出 md 文件」按钮都来自这条渲染路径；流式 DOM 里的回复块
        // 不带 data-md-b64，导不出任何文件。之前只有「断线/基线缺失」才走这里，
        // 于是正常跑完的会话重进会一直停在流式外观（用户没法导出 md/HTML）。
        // _loadFinalHistory 收尾时再触发验收，避免把半截内容当成已读。
        this._historyPending = true;
        this._loadFinalHistory(msg.run_id || this.runId);
        break;
      }
      case "error":
        // 记下原因：命令（发送 / 删除全部历史 / 主动总结）失败时调用方只拿到
        // false，光靠流式区那行 ⚠️ 用户经常看不到（尤其接完手就清 DOM），
        // 失败原因不能就这么丢掉。
        this.lastCommandError = msg.message || t("未知错误");
        // resend_safe：后端在运行失败时只读检查过 checkpoint，确认尾部就是那条还没
        // 被回复的用户消息（半截 AIMessage 从未落库）。只有这时才告诉用户「直接原样
        // 重发不会重复」——去重由主图入口自动完成，前端只负责按结果决定是否显示提示。
        this.resendSafe = !!msg.resend_safe;
        this._pushMain("tool", `\n\n> ⚠️ ${brk(msg.message)}\n\n`);
        this._schedule();
        this._resolveCommand(false);
        break;
    }
  }

  _actorOf(source) {
    return source === "main" ? t("主 agent") : String(source || "").replace(/^sub:/, "");
  }

  _leaveLoading(next, source) {
    if (this.view && this._statusMode() === "loading") this._setStatus(next, this._actorOf(source));
  }

  _lastSeg() { return this.buffers.segments[this.buffers.segments.length - 1]; }

  _pushMain(type, content) {
    let seg = this._lastSeg();
    if (!seg || seg.kind !== "main") { seg = { kind: "main", blocks: [] }; this.buffers.segments.push(seg); }
    const last = seg.blocks[seg.blocks.length - 1];
    if (last && last.type === type) last.content += content;
    else seg.blocks.push({ type, content });
  }

  _pushSub(name, type, content) {
    let seg = this._lastSeg();
    if (!seg || seg.kind !== "sub") {
      seg = { kind: "sub", subs: {}, order: [], marks: {}, selected: null };
      this.buffers.segments.push(seg);
    }
    if (!seg.subs[name]) { seg.subs[name] = []; seg.order.push(name); if (!(name in seg.marks)) seg.marks[name] = "running"; }
    const arr = seg.subs[name];
    const last = arr[arr.length - 1];
    if (last && last.type === type) last.content += content;
    else arr.push({ type, content });
  }

  _schedule() {
    if (this._renderScheduled) return;
    this._renderScheduled = true;
    const fire = () => {
      if (!this._renderScheduled) return;
      this._renderScheduled = false;
      if (this._rafId) { cancelAnimationFrame(this._rafId); this._rafId = 0; }
      if (this._renderTimer) { clearTimeout(this._renderTimer); this._renderTimer = 0; }
      // 单次渲染失败不能让整条流式链路停摆：记录后继续接受下一批事件。
      try {
        this.renderStream();
      } catch (e) {
        console.error(e);
      }
    };
    this._rafId = requestAnimationFrame(fire);
    // rAF 在窗口被遮挡 / 合成器暂停时可能长时间不触发，兜底定时器保证渲染继续推进。
    this._renderTimer = setTimeout(fire, 250);
  }

  _reasoningBlock(txt) {
    const idn = chatIdentity();
    return txt
      ? `<details class="reasoning-block" open><summary>${esc(idn.reasoningIcon)} ${t("思考过程")}</summary><div class="reasoning-body reasoning-md">${renderMd(txt)}</div></details>`
      : "";
  }

  _renderBlock(b) {
    if (b.type === "reasoning") return this._reasoningBlock(b.content);
    if (b.type === "tool_result") return b.content;
    return `<div class="ai-msg-block">${renderMd(b.content)}</div>`;
  }

  _renderBlocks(blocks) {
    return (blocks || []).map((b) => {
      try { return this._renderBlock(b); }
      catch (e) { console.error(e); return `<div class="ai-msg-block">${esc(b.content || "")}</div>`; }
    }).join("");
  }

  _subOptionLabel(seg, name) {
    return name + (seg.marks[name] === "running" ? " ●" : seg.marks[name] === "done" ? " ✓" : "");
  }

  _subContentHtml(seg, name) {
    if (!name) return "";
    if (!(name in seg.marks)) return `<div class="sub-placeholder">${t("未调用")}</div>`;
    const blocks = seg.subs[name];
    if (!blocks || !blocks.length) return `<div class="sub-placeholder">${t("等待输出…")}</div>`;
    return this._renderBlocks(blocks);
  }

  _buildSegmentEl(seg) {
    seg._el = document.createElement("div");
    if (seg.kind === "main") { seg._el.className = "seg-main"; return; }
    seg._el.className = "seg-sub";
    seg._el.innerHTML = `<div class="sub-stream-divider"><select class="sub-stream-select" title="${t("选择子 agent")}"></select></div><div class="sub-stream-content"></div>`;
    seg._dividerEl = seg._el.querySelector(".sub-stream-divider");
    seg._selectEl = seg._el.querySelector(".sub-stream-select");
    seg._contentEl = seg._el.querySelector(".sub-stream-content");
    seg._selectEl.onchange = () => { seg.selected = seg._selectEl.value; this.renderStream(); };
  }

  renderStream() {
    if (!this.view || !this.replyEl) return;
    const replyEl = this.replyEl;
    const pane = this._paneEl();
    const atBottom = pane && (pane.scrollHeight - pane.scrollTop - pane.clientHeight < 48);
    if (this.buffers._domOwner !== replyEl) {
      this.buffers._domOwner = replyEl;
      for (const seg of this.buffers.segments) { seg._el = null; seg._dividerEl = null; seg._selectEl = null; seg._contentEl = null; }
    }
    if (this.buffers.main_user) {
      if (!replyEl._userEl || replyEl._userEl.parentElement !== replyEl) {
        replyEl._userEl = document.createElement("div");
        replyEl._userEl.className = "user-msg-block";
        replyEl.insertBefore(replyEl._userEl, replyEl.firstChild);
      }
      const { text: userText, memory: userMem } = splitUserMemory(this.buffers.main_user);
      const idn = chatIdentity();
      const memBtn = userMem ? `<button type="button" class="mem-attach-btn" title="${t("查看本条消息自动附着的记忆")}">🔖 ${t("记忆附着")}</button>` : "";
      const memPanel = userMem ? `<div class="mem-attach-panel" hidden>${esc(userMem).replace(/\n/g, "<br>")}</div>` : "";
      // 流式用户消息也要渲染公式（与历史渲染同一套开关/规则）；同时把原文压成单行
      // 记到 data-summary，供「消息目录」读取——否则目录会去 textContent 里取到
      // KaTeX 的重复文本，公式渲染也就无法同步反映到目录。
      // 用户消息在整轮流式里不会变化，用签名避免每帧重跑 KaTeX。
      const userSig = [userText, userMem ? "1" : "0", idn.userIcon, idn.userName,
        userMsgMathEnabled() ? "1" : "0",
        bareMathEnabled() ? "1" : "0", aggressiveMathEnabled() ? "1" : "0"].join("\u0001");
      if (replyEl._userEl._userSig !== userSig) {
        replyEl._userEl._userSig = userSig;
        replyEl._userEl.dataset.summary = String(userText).replace(/\s+/g, " ").trim();
        // 原文（保留换行）：消息目录「单条多行显示」用；历史渲染的块由 renderMd 后处理写同名字段
        replyEl._userEl.dataset.userText = String(userText);
        const userTextHtml = renderUserMsgText(userText);
        // 流式用户消息不走 renderMd，配对符号着色在这里补一次（与历史渲染同一套开关/色板）。
        const userColoredHtml = pairRenderEnabled() ? colorizePairHtml(userTextHtml, "render") : userTextHtml;
        replyEl._userEl.innerHTML = `<div class="user-msg-head">${esc(idn.userIcon)} <strong>${esc(idn.userName)}</strong></div><blockquote class="user-msg-quote${userMem ? " has-mem" : ""}">${memBtn}${userColoredHtml}</blockquote>${memPanel}`;
      }
    }
    for (const seg of this.buffers.segments) {
      if (!seg._el || seg._el.parentElement !== replyEl) {
        this._buildSegmentEl(seg);
        replyEl.appendChild(seg._el);
      }
      if (seg.kind === "main") {
        seg._el.innerHTML = this._renderBlocks(seg.blocks);
        continue;
      }
      const showRegion = this.buffers.featureEnabled;
      seg._dividerEl.style.display = showRegion ? "" : "none";
      if (showRegion) {
        const opts = this.buffers.configuredSubs.length ? this.buffers.configuredSubs : seg.order;
        const sig = opts.join("\u0001");
        if (seg._selectEl._sig !== sig) {
          seg._selectEl._sig = sig;
          seg._selectEl.innerHTML = opts.map((n) => `<option value="${esc(n)}">${esc(this._subOptionLabel(seg, n))}</option>`).join("");
        }
        for (const o of Array.from(seg._selectEl.options)) {
          const label = this._subOptionLabel(seg, o.value);
          if (o.textContent !== label) o.textContent = label;
        }
        if (seg.selected == null) seg.selected = seg.order[0] || this.buffers.configuredSubs[0] || null;
        if (seg._selectEl.value !== (seg.selected || "")) seg._selectEl.value = seg.selected || "";
        seg._contentEl.innerHTML = this._subContentHtml(seg, seg.selected);
      } else {
        const tag = seg.order.length ? `<div class="sub-tag">🧩 ${t("子 agent")} · ${esc(seg.order.join("、"))}</div>` : "";
        seg._contentEl.innerHTML = tag + this._renderBlocks(seg.order.flatMap((n) => seg.subs[n] || []));
      }
    }
    if (pane && (this._isPinned() || atBottom)) pane.scrollTop = pane.scrollHeight;
  }

  /* 外部强制补画一次（窗口重新可见 / 重新聚焦）。
     WebView2 的窗口被完全遮挡或最小化时，Chromium 可能暂停 rAF；rAF 是流式渲染的
     唯一驱动，停摆期间事件照收、画面却停在旧内容上。回到前台先补画一帧。 */
  _forceRender() {
    this._renderScheduled = false;
    if (this._rafId) { cancelAnimationFrame(this._rafId); this._rafId = 0; }
    if (this._renderTimer) { clearTimeout(this._renderTimer); this._renderTimer = 0; }
    try { this.renderStream(); } catch (e) { console.error(e); }
  }

  async _showInterrupt() {
    if (this._interrupting || !this.pendingInterrupt) return;
    this._interrupting = true;
    const prompt = this.pendingInterrupt;
    this.pendingInterrupt = null;
    const ans = await askConfirm(prompt || t("请确认"), null);
    this._interrupting = false;
    if (ans === "yes" && this.view) this._setStatus("thinking", t("主 agent"));
    await this.sendRaw({ type: "resume", value: ans });
    this.pendingInterrupt = null;
  }
}

// 兼容旧调用点：直接使用当前聊天视图的流。
function openChatWs(content, proactive = false, subAgent = null, summaryPercent = null, cleanAll = false) {
  const stream = activeSessionStream;
  if (!stream) return Promise.resolve(false);
  const command = cleanAll
    ? { type: "clean_all", archive: cleanAll === "archive" }
    : subAgent
      ? { type: "proactive_summarize_sub", sub_agent: subAgent, percent: summaryPercent }
      : proactive
        ? { type: "proactive_summarize", percent: summaryPercent }
        : { type: "send", content };
  return stream.sendCommand(command);
}
