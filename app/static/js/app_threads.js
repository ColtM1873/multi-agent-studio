/* app_threads.js — ID147 P6b
 * 从 app/static/js/app.js（基线 41111a4）原样抽出：会话显示名称字典与 Thread 列表视图。
 * 原行范围：10238–11040
 */

"use strict";

/* ================= 会话显示名称（每 multi-agent 一份「显示名称 → 实际名称」字典） =================
   需求：给会话加重命名，但**不碰 checkpoint 数据库、也不动后端 thread 名**。
   做法：每个 multi-agent 维护一份字典映射，存 localStorage（经 ui_prefs_bridge 落盘到
   configs/ui_prefs.json，与「隐藏会话 / 卡片外观」同一条本机偏好通道）：
       { "显示名称": "实际名称(thread_id)", ... }
   约束（同一个 multi-agent 内）：
     · 所有键（显示名称）不可重复 —— 字典本身的要求；
     · 所有值（实际名称）不可重复 —— 后端 thread 名唯一；
     · 键与值之间允许重名 —— {A: A} 合法，{A: B, B: D} 也合法。
   没有登记过的会话（老会话 / 导入的会话）显示名称 = 实际名称（thread_id）。
   新建会话时用户填的是「实际名称」，键自动跟值一致；重命名只改键。
   任何冲突都用人话说明原因：用户只看得到显示名称，未必记得自己定义过的实际名称。 */
const THREAD_ALIAS_PREFIX = "thread_alias_";

function threadAliasKeyOf(agentId) { return THREAD_ALIAS_PREFIX + String(agentId || ""); }

/** 读该 multi-agent 的映射（脏数据规整：键值都转字符串，空键 / 空值丢弃）。 */
function threadAliasMap(agentId) {
  const raw = loadJsonPref(threadAliasKeyOf(agentId), {});
  const out = {};
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
  Object.keys(raw).forEach((disp) => {
    const name = String(disp || "");
    const act = String(raw[disp] == null ? "" : raw[disp]);
    if (!name || !act) return;
    out[name] = act;
  });
  return out;
}

/** 写该 multi-agent 的映射。属于关键状态，立即推一次后端（不等 250ms 防抖）。 */
function saveThreadAliasMap(agentId, map) {
  saveJsonPref(threadAliasKeyOf(agentId), map);
  syncUiPrefNow(threadAliasKeyOf(agentId));
}

/** 丢掉「实际名称对应的会话已不存在」的条目（会话删除后释放名称）、重复的值（脏数据），
    以及「显示名称与一个【未被改名】会话的实际名称撞车」的条目——后者只有一种来源：先改名
    占用了某个名字，之后又导入了实际名称就叫这个名字的会话；这时列表里会出现两条同名会话。
    注意不能一刀切：需求明确允许「键与值重名」，{A: B, B: D} 里键 B 就等于另一个条目的值 B，
    但它对应的会话早已被改名成 A，列表里并不会出现两条同名会话，必须保留。
    传 threads 全量列表（含隐藏会话）才清理；不传 = 只读取不清理。 */
function pruneThreadAliasMap(agentId, threads) {
  const map = threadAliasMap(agentId);
  if (!Array.isArray(threads)) return map;
  const ids = new Set(threads.map((th) => String(th.thread_id)));
  const aliased = new Set(Object.values(map));   // 已有显示名称登记的会话（列表里不会用 thread_id 显示）
  const seen = new Set();
  const next = {};
  let changed = false;
  Object.keys(map).forEach((disp) => {
    const act = map[disp];
    // disp !== act：{A: A} 这种「显示名称 = 自己的实际名称」合法，不能被误删
    const clashWithOtherActual = disp !== act && ids.has(disp) && !aliased.has(disp);
    if (!ids.has(act) || seen.has(act) || clashWithOtherActual) { changed = true; return; }
    seen.add(act);
    next[disp] = act;
  });
  if (changed) saveThreadAliasMap(agentId, next);
  return next;
}

/** 该会话的显示名称；没登记过就回退成实际名称（thread_id）本身。 */
function threadDisplayName(agentId, threadId) {
  const tid = String(threadId || "");
  const map = threadAliasMap(agentId);
  const hit = Object.keys(map).find((disp) => map[disp] === tid);
  return hit || tid;
}

/** 列表渲染用的反查表 { 实际名称: 显示名称 }（一次读完，避免每行都读 localStorage）。 */
function threadDisplayNameMap(agentId, threads) {
  const map = pruneThreadAliasMap(agentId, threads);
  const rev = {};
  (threads || []).forEach((th) => { rev[String(th.thread_id)] = String(th.thread_id); });
  Object.keys(map).forEach((disp) => { rev[map[disp]] = disp; });
  return rev;
}

/** 登记一条映射（一个实际名称只保留一个显示名称：先摘掉旧键再写）。 */
function threadAliasSet(agentId, display, actual) {
  const map = threadAliasMap(agentId);
  Object.keys(map).forEach((disp) => { if (map[disp] === actual) delete map[disp]; });
  map[display] = actual;
  saveThreadAliasMap(agentId, map);
}

/** 删除某会话的显示名称登记（会话被删除时调用，把名称释放出来）。 */
function threadAliasRemove(agentId, actual) {
  const map = threadAliasMap(agentId);
  let changed = false;
  Object.keys(map).forEach((disp) => {
    if (map[disp] === actual) { delete map[disp]; changed = true; }
  });
  if (changed) saveThreadAliasMap(agentId, map);
}

/** 新建会话的命名校验：可用返回 ""，冲突返回人话原因（多行、只讲原因，不再带通用规则尾巴）。
    新建时「键 = 值 = 用户输入」，所以输入既不能撞别人的显示名称，也不能撞别人的实际名称。 */
function threadCreateConflict(agentId, name, threads) {
  const map = pruneThreadAliasMap(agentId, threads);
  const ids = new Set((threads || []).map((th) => String(th.thread_id)));
  const actualTaken = ids.has(name);
  const keyOwner = Object.prototype.hasOwnProperty.call(map, name) ? map[name] : null;
  const shown = Object.keys(map).find((disp) => map[disp] === name) || name;

  const reasons = [];
  if (actualTaken) {
    // 注意：这个句子里 {name} 出现两次，String.replace 只换第一处，必须全量替换
    reasons.push(shown === name
      ? t("名称「{name}」已经是一个已有会话的实际名称（后端 thread 名），那个会话现在也显示为「{name}」。").split("{name}").join(name)
      : t("名称「{name}」已经是一个已有会话的实际名称（后端 thread 名），那个会话现在显示为「{shown}」。").replace("{name}", name).replace("{shown}", shown));
  }
  // 键冲突：这个字符串已经被别的会话用作显示名称（同一会话同时命中键与值时不重复说一遍）
  if (keyOwner && !(actualTaken && keyOwner === name)) {
    reasons.push(t("名称「{name}」已经被另一个会话用作显示名称，它对应的实际名称是「{act}」。").replace("{name}", name).replace("{act}", keyOwner));
  }
  return reasons.map((r) => "· " + r).join("\n");
}

/** 重命名的命名校验：只改显示名称（键），所以只检查「其它会话的显示名称」是否已占用。
    重命名允许与某个会话的实际名称重名（这是需求明确允许的）。 */
function threadRenameConflict(agentId, threadId, name, threads) {
  const map = pruneThreadAliasMap(agentId, threads);
  const tid = String(threadId || "");
  const aliased = new Set(Object.values(map));
  // 显示名称 → 实际名称：其它会话的显示名称（未登记的会话回退成自己的 thread_id）
  const takenBy = new Map();
  Object.keys(map).forEach((disp) => { if (map[disp] !== tid) takenBy.set(disp, map[disp]); });
  (threads || []).forEach((th) => {
    const id = String(th.thread_id);
    if (id === tid || aliased.has(id) || takenBy.has(id)) return;
    takenBy.set(id, id);
  });
  if (!takenBy.has(name)) return "";
  const act = takenBy.get(name);
  return t("命名冲突：显示名称「{name}」已经被另一个会话占用（那个会话的实际名称是「{act}」）。")
    .replace("{name}", name).replace("{act}", act);
}

/* ================= 视图3：Thread 列表 ================= */
// 渲染序号：每次进入 / 重绘会话列表都 +1。
// 视图函数在 await 之后必须再用 alive() 确认一次——否则上一次（另一个 multi-agent）
// 的请求晚回来时，会把旧 agent 的 threads 画进新页面（异步竞态：表现为「点进 A 看到的
// 却是 B 的会话」，重新进一次又正常）。慢接口把这个窗口放大到了几秒，所以必须挡。
let threadsViewSeq = 0;
async function renderThreadsView() {
  const seq = ++threadsViewSeq;
  const agentId = S.agentId;
  const agentName = S.agentName;
  const alive = () =>
    seq === threadsViewSeq &&
    S.view === "threads" &&
    S.agentId === agentId &&
    !!$("#threadsBox");
  if (threadsStatusTimer) { clearInterval(threadsStatusTimer); threadsStatusTimer = null; }
  // ID138：进入列表页读一次占用快照，之后靠 SSE 事件重绘（不再轮询浏览器）。
  if (threadsBrowserAbort) { try { threadsBrowserAbort.abort(); } catch (e) { /* ignore */ } }
  const browserAbort = new AbortController();
  threadsBrowserAbort = browserAbort;
  ensureBrowserEvents();
  // 进入列表页读一次；快照回来后再重绘一次（首帧 SSE 可能早于监听注册）。
  refreshBrowserOccupied().then(() => {
    if (alive()) drawThreadsBox();
  }).catch(() => {});
  app.innerHTML = topbar("返回", () => goAgents());
  const view = document.createElement("div");
  view.className = "view";
  view.style.display = "flex";
  view.style.flexDirection = "column";
  app.appendChild(view);
  bindBack(() => goAgents());
  view.innerHTML = `
    <div style="display:flex;align-items:center;margin-bottom:20px;gap:12px;">
      <h2 class="section-title" style="margin:0;">${t("会话")} — ${esc(S.agentName)}</h2>
      <div class="spacer" style="flex:1;"></div>
      <button class="btn" id="cancelExportBtn" style="display:none;">${t("取消")}</button>
      <button class="btn primary" id="newThreadBtn">+ ${t("新建会话")}</button>
    </div>
    <div id="threadsBox" style="flex:1;overflow:auto;min-height:0;"><div class="muted">${t("加载中…")}</div></div>
    <div class="snapshot-drawer" id="snapshotDrawer">
      <button class="snapshot-handle" id="snapshotHandle" type="button">📸 <span id="snapshotLabel">${t("快照")}</span></button>
      <div class="export-zone-wrap" id="exportZoneWrap" style="display:none;">
        <button class="export-zone" id="exportZone" type="button">📤 <span id="exportZoneLabel">${t("导出会话")}</span></button>
        <div class="export-hint" id="exportHint" style="display:none;"></div>
      </div>
      <button class="showhidden-zone" id="showHiddenZone" type="button" style="display:none;">
        <span class="sw-label" id="showHiddenLabel"></span>
        <span class="toggle"><input type="checkbox" id="showHiddenChk"><span class="track"></span></span>
      </button>
      <div class="snapshot-panel" id="snapshotPanel" style="display:none;">
        <div class="snapshot-panel-head">
          <span class="snapshot-panel-title">📸 ${t("快照列表")}</span>
          <button class="btn small" id="snapshotClose">×</button>
        </div>
        <div class="snapshot-list" id="snapshotList"><div class="muted">${t("加载中…")}</div></div>
      </div>
    </div>`;
  $("#newThreadBtn").onclick = () => createNewThread(() => threads);

  // 加载会话列表。数据库服务可能还在启动（低配机器尤其慢），此时不要把一堆报错甩给用户，
  // 而是显示「正在启动，请稍候」并自动重试；就绪后无缝进入列表。
  let threads = null;
  const loadStartedAt = Date.now();
  const MAX_DB_WAIT_MS = 180000;
  while (threads === null) {
    try {
      threads = await api(`/api/agents/${encodeURIComponent(agentId)}/threads`);
    } catch (e) {
      if (!alive()) return; // 用户已离开本页（或已切到别的 multi-agent）
      const box = $("#threadsBox");
      const stillLoading = e.code === "db_unavailable" && e.retryable === true && (Date.now() - loadStartedAt) < MAX_DB_WAIT_MS;
      if (stillLoading) {
        const secs = Math.floor((Date.now() - loadStartedAt) / 1000);
        box.innerHTML = `<div class="empty" style="max-width:620px;margin:0 auto;">
          <div class="big">⏳</div>
          <div style="font-size:16px;">${t("数据库服务正在启动，请稍候…")}</div>
          <div class="muted" style="margin-top:10px;line-height:1.8;">${t("程序正在为你加载数据库服务，通常很快；电脑配置较低时可能需要 1～2 分钟。就绪后会自动进入，请不要关闭窗口。")}</div>
          <div class="muted" style="margin-top:8px;">${t("已等待 {sec} 秒").replace("{sec}", String(secs))}</div>
        </div>`;
        await sleep(2000);
        continue;
      }
      box.innerHTML = `<div class="empty" style="max-width:680px;margin:0 auto;text-align:left;">
        <div class="big" style="text-align:center;">⚠️</div>
        <div style="line-height:1.8;">${brk(e.message)}</div>
        <div style="text-align:center;margin-top:18px;"><button class="btn primary" id="threadsRetry">${t("重试")}</button></div>
      </div>`;
      const rb = $("#threadsRetry"); if (rb) rb.onclick = () => renderThreadsView();
      return;
    }
  }
  if (!alive()) return; // 列表回来时页面已经换人了：这份数据必须丢掉

  const hiddenKey = "hidden_threads_" + agentId;
  const showKey = "show_hidden_" + agentId;
  const hiddenSet = new Set(JSON.parse(localStorage.getItem(hiddenKey) || "[]"));
  // 会话运行状态属于「增量信息」，不能挡住列表渲染。
  // 旧实现先 await /api/sessions 再画列表，浏览器任务多时页面会长时间停在「加载中…」。
  // 这里改为：先用现有快照立即画出来，新快照到了再原地重绘；
  // 浏览器着色另由 /api/browser/occupied 快照 + 事件推送提供（ID138）。
  const sessionsReady = refreshSessions();

  // 快照列表：用于决定「快照」按钮是否显示（没有快照就不显示按钮）
  let snapshots = [];
  try { snapshots = await api(`/api/agents/${encodeURIComponent(agentId)}/snapshots`); }
  catch (e) { snapshots = []; }
  if (!alive()) return;

  // 导出会话：是否显示底部「导出会话」按钮由系统设置决定（默认开启）。
  // 选择态、已选会话都是**本视图的局部变量**：离开本页再进来自然回到普通界面（需求如此）。
  // 同时读「是否显示会话重命名按钮」（进阶设置，默认开启）——它决定每行「隐藏」左边那个按钮。
  let exportOn = false;
  let renameBtnOn = true;
  try {
    const st = await getSettings();
    exportOn = st.export_session_enabled !== false;
    renameBtnOn = st.show_thread_rename_button !== false;
  }
  catch (e) { exportOn = false; }
  if (!alive()) return;
  let exportSelecting = false;
  let exportBusy = false;
  const exportSelected = new Set();
  let exportHintTimer = null;
  const exportButtonLabel = () => {
    if (exportBusy) return t("正在导出，请稍候…");
    return exportSelected.size ? `${t("确定导出")}（${exportSelected.size}）` : t("确定导出");
  };
  const toggleExportPick = (tid) => {
    if (exportSelected.has(tid)) exportSelected.delete(tid);
    else exportSelected.add(tid);
    drawThreadsBox();
  };
  // 提示气泡：贴在「确定导出」按钮上方浮出（用 toast 会飘到右上角、挡住页头的
  // 「取消 / 新建会话」）。isError=true 时用红色警示样式。
  function showExportHint(text, isError = false) {
    const hint = $("#exportHint");
    if (!hint) return;
    hint.textContent = text;
    hint.classList.toggle("warn", !!isError);
    hint.style.display = "block";
    if (exportHintTimer) clearTimeout(exportHintTimer);
    exportHintTimer = setTimeout(() => {
      exportHintTimer = null;
      if (!alive()) return;
      const el = $("#exportHint");
      if (el) el.style.display = "none";
    }, 15000);
  }
  function hideExportHint() {
    if (exportHintTimer) { clearTimeout(exportHintTimer); exportHintTimer = null; }
    const hint = $("#exportHint");
    if (hint) hint.style.display = "none";
  }

  // 底部栏可见性（与主界面一致）：
  // - 没有快照 → 不显示「快照」按钮
  // - 没有隐藏会话 → 不显示「显示隐藏对话」
  // - 导出功能开启 → 「导出会话」按钮常驻
  // - 三者都没有 → 整条底栏都不显示
  function updateThreadsFooter() {
    const hiddenCnt = threads.filter(t => hiddenSet.has(t.thread_id)).length;
    const hasSnap = snapshots.length > 0;
    const zone = $("#showHiddenZone");
    if (hiddenCnt > 0) {
      $("#showHiddenChk").checked = localStorage.getItem(showKey) === "1";
      $("#showHiddenLabel").textContent = t("显示隐藏对话") + `（${hiddenCnt}）`;
      zone.style.display = "flex";
      zone.style.borderLeft = (hasSnap || exportOn) ? "" : "none";
    } else {
      zone.style.display = "none";
    }
    // 快照按钮上显示现有快照数量（与「显示隐藏对话」一致）
    $("#snapshotLabel").textContent = t("快照") + (snapshots.length ? `（${snapshots.length}）` : "");
    $("#snapshotHandle").style.display = hasSnap ? "" : "none";
    if (!hasSnap) $("#snapshotPanel").style.display = "none";
    const exportWrap = $("#exportZoneWrap");
    if (exportWrap) {
      exportWrap.style.display = exportOn ? "" : "none";
      exportWrap.style.borderLeft = hasSnap ? "" : "none";
    }
    const exportZone = $("#exportZone");
    if (exportZone) {
      exportZone.classList.toggle("on", exportSelecting);
      exportZone.disabled = exportBusy;
      $("#exportZoneLabel").textContent = exportSelecting ? exportButtonLabel() : t("导出会话");
    }
    const cancelBtn = $("#cancelExportBtn");
    if (cancelBtn) {
      cancelBtn.style.display = exportSelecting ? "" : "none";
      cancelBtn.disabled = exportBusy;
    }
    // 导出选择期间「新建会话」置灰：避免选到一半跳走 / 误建会话
    const newThreadBtn = $("#newThreadBtn");
    if (newThreadBtn) newThreadBtn.disabled = exportSelecting || exportBusy;
    $("#snapshotDrawer").style.display = (hasSnap || hiddenCnt > 0 || exportOn) ? "" : "none";
  }

  // 复用已加载的 threads，仅原地重绘列表，避免整页 flash /「加载中」闪屏
  function threadStateOf(tid) {
    return (sessionSnapshot.sessions || []).find(
      (s) => s.agent_id === agentId && s.thread_id === tid
    ) || null;
  }

  function threadStateHtml(info) {
    if (!info) return "";
    return runStateTagHtml(info.status === "completed" ? "done" : "running");
  }

  // 运行状态变化要原地重绘；浏览器颜色变化改由 browser-occupied 事件直接触发，
  // 不再把 browsers 塞进这个签名（否则又会依赖 2 秒轮询）。
  function threadStatusSignature() {
    const sessions = (sessionSnapshot.sessions || [])
      .filter(s => s.agent_id === agentId)
      .map(s => [s.thread_id, s.status, s.accepted])
      .sort((a, b) => String(a[0]).localeCompare(String(b[0])));
    return JSON.stringify(sessions);
  }

  function drawThreadsBox() {
    const showNow = localStorage.getItem(showKey) === "1";
    const vis = showNow ? threads : threads.filter(t => {
      const info = threadStateOf(t.thread_id);
      return !hiddenSet.has(t.thread_id) || isSessionPending(info);
    });
    const hiddenCnt = threads.filter(t => hiddenSet.has(t.thread_id)).length;
    // 每次重绘都重新读一次显示名称映射：重命名后原地重绘即可看到新名字。
    const dispMap = threadDisplayNameMap(agentId, threads);
    updateThreadsFooter();
    if (!vis.length) {
      const msg = hiddenCnt ? t("所有会话均已隐藏") : t("暂无会话");
      $("#threadsBox").innerHTML = `<div class="empty"><div class="big">🧵</div>${msg}<br/><br/><button class="btn primary" id="nt2">+ ${t("新建会话")}</button></div>`;
      const n = $("#nt2"); if (n) n.onclick = () => createNewThread(() => threads);
    } else {
      $("#threadsBox").innerHTML = `
        <div style="background:var(--surface);border-radius:var(--radius);overflow:hidden;box-shadow:var(--shadow);">
          ${vis.map(th => {
            const hidden = hiddenSet.has(th.thread_id);
            const cpText = th.checkpoints ? `${th.checkpoints} checkpoints` : t("未发送消息");
            const info = threadStateOf(th.thread_id);
            const locked = !!info;
            const lockTitle = locked ? t("该会话正在运行或等待验收，暂时不能隐藏或删除") : "";
            const browserTheme = browserThemeOf(agentId, th.thread_id);
            const browserTitle = browserTheme ? t("该会话的浏览器已打开（每个会话使用独立浏览器实例）") : "";
            const browserBorder = browserTheme
              ? browserColorNorm(browserTheme.border_color, BROWSER_COLOR_DEFAULT.border_color)
              : "";
            // 左边条与圆点用第二种颜色（字体主题色），浅底仍用边框主色；
            // 太亮的第二色先自动压暗（否则浅底上几乎看不见）；
            // 极旧的 profile 没有 text_color 时回退主色（同样走一遍压暗）。
            const browserAccent = browserTheme
              ? browserColorAccent(browserTheme.text_color || browserBorder)
              : "";
            const browserStyle = browserTheme
              ? `--thread-browser-color:${browserBorder};--thread-browser-accent:${browserAccent};--thread-browser-tint:${browserColorTint(browserBorder, 0.07)};--thread-browser-tint-hover:${browserColorTint(browserBorder, 0.14)};`
              : "";
            // 导出选择模式：最左边出现选择框，点整行即勾选/取消；隐藏与删除按钮先收起，
            // 避免在「挑要导出的会话」时误删/误隐藏（本视图的状态，离开即复位）。
            const picked = exportSelecting && exportSelected.has(th.thread_id);
            const checkHtml = exportSelecting
              ? `<span class="export-check${picked ? " on" : ""}" role="checkbox" aria-checked="${picked ? "true" : "false"}">✓</span>`
              : "";
            // 列表里显示的永远是「显示名称」（键）；实际名称（后端 thread 名）只在悬停提示里出现。
            const dispName = dispMap[th.thread_id] || th.thread_id;
            const actualTitle = dispName === th.thread_id
              ? ""
              : ` title="${esc(t("实际名称：{name}").replace("{name}", th.thread_id))}"`;
            // 重命名按钮：黑框黑字白底，位置在「隐藏」左边（进阶设置里可整体隐藏）。
            // 重命名只改本机显示名称、不碰后端，故会话运行中/待验收时也允许（不像隐藏/删除要置灰）。
            const renameHtml = (!exportSelecting && renameBtnOn)
              ? `<button class="btn card-btn card-btn-rename small" data-rename="${esc(th.thread_id)}" title="${t("修改会话的显示名称（不会改动后端会话名与历史）")}">${t("重命名")}</button>`
              : "";
            const actionsHtml = exportSelecting ? "" : `
              ${renameHtml}
              <button class="btn card-btn card-btn-hide small" data-hide="${esc(th.thread_id)}" ${locked ? "disabled" : ""} title="${lockTitle}">${hidden ? t("取消隐藏") : t("隐藏")}</button>
              <button class="btn card-btn card-btn-danger small" data-del="${esc(th.thread_id)}" ${locked ? "disabled" : ""} title="${lockTitle}">${t("删除")}</button>`;
            return `
            <div class="thread-row ${hidden ? "thread-hidden" : ""}${browserTheme ? " thread-browser-open" : ""}${exportSelecting ? " export-selecting" : ""}${picked ? " export-picked" : ""}" data-tid="${esc(th.thread_id)}"${browserTheme ? ` data-browser-open="1" data-browser-border="${browserBorder}" data-browser-accent="${browserAccent}"` : ""}${browserStyle ? ` style="${browserStyle}"` : ""}>
              ${checkHtml}
              ${browserTheme ? `<span class="thread-browser-dot" role="img" title="${esc(browserTitle)}" aria-label="${esc(browserTitle)}"></span>` : ""}
              <span class="tid"${actualTitle}>${esc(dispName)}</span>
              ${threadStateHtml(info)}
              <span class="meta"><small>${esc(cpText)}</small><small>${esc(th.last_updated || "")}</small>${hidden ? `<small class="hidden-tag">${t("已隐藏")}</small>` : ""}</span>
              ${actionsHtml}
            </div>`;
          }).join("")}
        </div>`;

      $$("#threadsBox .thread-row").forEach(row => {
        const tid = row.dataset.tid;
        row.onclick = () => {
          if (exportSelecting) { toggleExportPick(tid); return; }
          goChat(agentId, agentName, tid);
        };
        const delBtn = row.querySelector("[data-del]");
        const hideBtn = row.querySelector("[data-hide]");
        const renameBtn = row.querySelector("[data-rename]");
        if (delBtn && !delBtn.disabled) delBtn.onclick = (e) => { e.stopPropagation(); deleteThread(tid); };
        if (renameBtn) renameBtn.onclick = (e) => {
          e.stopPropagation();
          openThreadRenameModal(agentId, tid, dispMap[tid] || tid, threads, () => {
            if (alive()) drawThreadsBox();
          });
        };
        if (hideBtn && !hideBtn.disabled) hideBtn.onclick = (e) => {
          e.stopPropagation();
          if (hiddenSet.has(tid)) hiddenSet.delete(tid);
          else hiddenSet.add(tid);
          localStorage.setItem(hiddenKey, JSON.stringify([...hiddenSet]));
          drawThreadsBox();
        };
      });
    }
  }
  if (!alive()) return;
  drawThreadsBox();
  // 浏览器占用变化（打开 / 关闭 / 弃养 / 领养）→ 只重绘列表；不参与 2 秒会话轮询。
  window.addEventListener("browser-occupied", () => {
    if (alive()) drawThreadsBox();
  }, { signal: browserAbort.signal });
  // 正在运行 / 完工状态来自后端会话中枢；只在状态签名变化时原地重绘，避免闪烁。
  let lastThreadStatusSig = threadStatusSignature();
  // 进入页面时那次 /api/sessions 回来后再补一次重绘（列表已经在上面画好了）。
  sessionsReady.then(() => {
    if (!alive()) return;
    const sig = threadStatusSignature();
    if (sig !== lastThreadStatusSig) {
      lastThreadStatusSig = sig;
      drawThreadsBox();
    }
  }).catch(() => {});
  const timerId = setInterval(async () => {
    if (!alive()) {
      clearInterval(timerId);
      if (threadsStatusTimer === timerId) threadsStatusTimer = null;
      return;
    }
    await refreshSessions();
    if (!alive()) return;
    const sig = threadStatusSignature();
    if (sig !== lastThreadStatusSig) {
      lastThreadStatusSig = sig;
      drawThreadsBox();
    }
  }, 2000);
  threadsStatusTimer = timerId;

  $("#showHiddenChk").onchange = (e) => { localStorage.setItem(showKey, e.target.checked ? "1" : "0"); drawThreadsBox(); };
  $("#showHiddenZone").onclick = (e) => {
    e.preventDefault();
    const chk = $("#showHiddenChk");
    chk.checked = !chk.checked;
    chk.dispatchEvent(new Event("change"));
  };

  // ── 导出会话（本页局部状态：离开本页再进来就回到普通界面）──────────────
  async function doExportSession() {
    const threadIds = [...exportSelected];
    if (!threadIds.length) {
      // 没选会话的提示也走同一个气泡（不再飘到右上角挡住页头按钮）
      showExportHint(t("请先选择要导出的会话"), true);
      return;
    }
    exportBusy = true;
    updateThreadsFooter();
    try {
      const res = await api("/api/session-export", {
        method: "POST",
        body: JSON.stringify({
          agent_id: agentId,
          thread_ids: threadIds,
          title: t("选择会话导出位置"),
        }),
      });
      if (res.canceled) { toast(t("已取消导出")); return; }
      let msg = t("已导出 {n} 个会话").replace("{n}", String((res.sessions || []).length));
      if (res.skipped && res.skipped.length) {
        msg += t("（{m} 个空会话已跳过）").replace("{m}", String(res.skipped.length));
      }
      toast(t("已导出到：{path}").replace("{path}", res.path));
      toast(msg);
      exportSelecting = false;
      exportSelected.clear();
      hideExportHint();
    } catch (e) {
      toast(e.message, true);
    } finally {
      exportBusy = false;
      if (alive()) drawThreadsBox();
    }
  }
  $("#exportZone").onclick = () => {
    if (exportBusy) return;
    if (!exportSelecting) {
      exportSelecting = true;
      exportSelected.clear();
      drawThreadsBox();
      // 需求：提示导出的会话含模型 API key，建议开启加密（只在未开启时提示一次）。
      // 提示贴在「确定导出」按钮上方，不占用页面右上角的提示通道。
      getSettings()
        .then((st) => {
          if (st.export_session_encrypt !== true && alive()) {
            showExportHint(t("导出的会话会包含模型 API key；若文件会离开本机，建议在系统设置里开启「导出会话加密」"));
          }
        })
        .catch(() => {});
      return;
    }
    doExportSession();
  };
  $("#cancelExportBtn").onclick = () => {
    if (exportBusy) return;
    exportSelecting = false;
    exportSelected.clear();
    hideExportHint();
    drawThreadsBox();
  };

  // ── 快照抽屉 ─────────────────────────────
  const snapPanel = $("#snapshotPanel");
  const snapListEl = $("#snapshotList");
  async function loadSnapshots() {
    snapListEl.innerHTML = `<div class="muted">${t("加载中…")}</div>`;
    let snaps;
    try { snaps = await api(`/api/agents/${encodeURIComponent(agentId)}/snapshots`); }
    catch (e) { snapListEl.innerHTML = `<div class="empty">${esc(e.message)}</div>`; return; }
    if (!alive()) return;
    snapshots = snaps;
    updateThreadsFooter();
    if (!snaps.length) {
      snapListEl.innerHTML = `<div class="muted" style="padding:12px;">${t("暂无快照")}</div>`;
      return;
    }
    snapListEl.innerHTML = snaps.map(s => `
      <div class="snapshot-row" data-sid="${esc(s.id)}">
        <div class="snapshot-info">
          <span class="snapshot-name">${esc(s.name || s.thread_id)}</span>
          <span class="snapshot-meta">${esc(s.created_at)} · ${s.total_messages} ${t("条消息")}</span>
        </div>
        <button class="btn card-btn card-btn-hide small" data-snap-rename="${esc(s.id)}">${t("重命名")}</button>
        <button class="btn card-btn card-btn-danger small" data-snap-del="${esc(s.id)}">${t("删除")}</button>
      </div>`).join("");

    $$("#snapshotList .snapshot-row").forEach(row => {
      const sid = row.dataset.sid;
      const snap = snaps.find(x => x.id === sid) || { id: sid };
      row.onclick = (e) => { if (e.target.closest("button")) return; goSnapshot(agentId, agentName, sid); };
      row.querySelector("[data-snap-rename]").onclick = (e) => {
        e.stopPropagation();
        openSnapshotRenameModal(agentId, snap, () => loadSnapshots());
      };
      row.querySelector("[data-snap-del]").onclick = async (e) => {
        e.stopPropagation();
        if (!confirm(`${t("确定删除快照")}「${sid}」？${t("此操作不可撤销。")}`)) return;
        try {
          await api(`/api/agents/${encodeURIComponent(agentId)}/snapshots/${encodeURIComponent(sid)}`, { method: "DELETE" });
          toast(t("已删除"));
          loadSnapshots();
        } catch (err) { toast(err.message, true); }
      };
    });
  }
  $("#snapshotHandle").onclick = () => {
    const open = snapPanel.style.display !== "none";
    snapPanel.style.display = open ? "none" : "";
    if (!open) loadSnapshots();
  };
  $("#snapshotClose").onclick = () => { snapPanel.style.display = "none"; };
}

/* ── 新建会话：名称输入浮层 + 命名冲突浮层 ─────────────────────────────
   需求：
   · 新建会话填的是「实际名称」（后端 thread 名），显示名称随后自动跟值一致；
   · 同一 multi-agent 下显示名称 / 实际名称都不可重复，冲突时只讲「为什么冲突」，不再附带通用规则；
   · 冲突浮层两个按钮：「取消」（白底黑字）回到会话列表、「重试」（蓝底白字）关掉冲突浮层、
     退回到名称输入浮层（名字留在输入框里）；
   · 全程不用浏览器原生 prompt（原生弹窗会带上「127.0.0.1:8000」这种来源前缀，很莫名其妙）。 */

/** 名称输入浮层：返回去除首尾空白的名称；用户取消返回 null。 */
function askThreadName(prefill) {
  return new Promise((resolve) => {
    const mask = document.createElement("div");
    mask.className = "modal-mask";
    mask.innerHTML = `
      <div class="modal" style="width:520px;" data-modal-key="threadCreate">
        <h3>➕ ${t("新建会话")}</h3>
        <div class="field full">
          <label>${t("会话实际名称")}</label>
          <input id="threadNameInput" type="text" maxlength="80" spellcheck="false" value="${esc(prefill || "")}">
          <span class="hint">${t("创建后会以同名显示在会话列表里；之后可用「重命名」修改显示名称，实际名称与历史数据不会被改动。")}</span>
        </div>
        <div class="modal-actions">
          <button class="btn" id="threadNameCancel">${t("取消")}</button>
          <button class="btn primary" id="threadNameOk">${t("创建")}</button>
        </div>
      </div>`;
    document.body.appendChild(mask);
    const input = mask.querySelector("#threadNameInput");
    let closed = false;
    const done = (value) => {
      if (closed) return;
      closed = true;
      mask.remove();
      resolve(value);
    };
    const submit = () => {
      const name = String(input.value || "").trim();
      if (!name) { toast(t("会话名称不能为空"), true); return; }
      done(name);
    };
    mask.querySelector("#threadNameCancel").onclick = () => done(null);
    mask.querySelector("#threadNameOk").onclick = submit;
    mask.addEventListener("click", (e) => { if (e.target === mask) done(null); });
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") { e.preventDefault(); submit(); }
      else if (e.key === "Escape") { e.preventDefault(); done(null); }
    });
    // 重试回来时把光标放到末尾（便于改一两个字符），首次打开则全选占位内容
    requestAnimationFrame(() => {
      try {
        input.focus();
        if (prefill) input.setSelectionRange(input.value.length, input.value.length);
        else input.select();
      } catch (e) { /* ignore */ }
    });
  });
}

/** 命名冲突浮层：只展示冲突原因。返回 "retry"（回到名称输入浮层）或 "cancel"（回到会话列表）。 */
function askThreadNameConflict(reasonText) {
  return new Promise((resolve) => {
    const mask = document.createElement("div");
    mask.className = "modal-mask";
    mask.innerHTML = `
      <div class="modal" style="width:520px;" data-modal-key="threadNameConflict">
        <h3>⚠️ ${t("命名冲突")}</h3>
        <div class="modal-body">${esc(reasonText)}</div>
        <div class="modal-actions">
          <button class="btn" id="threadConflictCancel">${t("取消")}</button>
          <button class="btn primary" id="threadConflictRetry">${t("重试")}</button>
        </div>
      </div>`;
    document.body.appendChild(mask);
    let closed = false;
    const done = (value) => {
      if (closed) return;
      closed = true;
      mask.remove();
      resolve(value);
    };
    mask.querySelector("#threadConflictCancel").onclick = () => done("cancel");
    mask.querySelector("#threadConflictRetry").onclick = () => done("retry");
    // 点浮层外的遮罩按「取消」处理（等价于回到会话列表）
    mask.addEventListener("click", (e) => { if (e.target === mask) done("cancel"); });
  });
}

/** 新建会话。
 *  填入的是「实际名称」（后端 thread 名），显示名称（键）自动跟值一致；
 *  冲突时弹「命名冲突」浮层：取消 → 回会话列表；重试 → 回到名称输入浮层。
 *  getThreads：可选的取线程列表函数（会话列表视图里传自己已加载的列表，省一次请求）。 */
async function createNewThread(getThreads) {
  let prefill = "";
  for (;;) {
    const tid = await askThreadName(prefill);
    if (!tid) return;               // 取消：留在会话列表界面
    let threads = (typeof getThreads === "function") ? getThreads() : null;
    if (!Array.isArray(threads)) {
      try { threads = await api(`/api/agents/${encodeURIComponent(S.agentId)}/threads`); }
      catch (e) { toast(e.message, true); return; }
    }
    const conflict = threadCreateConflict(S.agentId, tid, threads);
    if (conflict) {
      prefill = tid;                // 重试时把刚才的名字留在输入框里，便于改一两个字符
      const choice = await askThreadNameConflict(conflict);
      if (choice !== "retry") return;
      continue;                     // 重试：关掉冲突浮层，退回名称输入浮层
    }
    // 先在后端登记会话，确保即使不发消息，退出后也仍在会话列表中
    try {
      await api(`/api/agents/${encodeURIComponent(S.agentId)}/threads`, {
        method: "POST",
        body: JSON.stringify({ thread_id: tid }),
      });
    } catch (e) { toast(e.message, true); return; }
    // 键自动跟值一致：登记显示名称（新建会话一定满足 {值: 值}，不会和别的会话撞车）
    threadAliasSet(S.agentId, tid, tid);
    goChat(S.agentId, S.agentName, tid);
    return;
  }
}
async function deleteThread(tid) {
  const disp = threadDisplayName(S.agentId, tid);
  const label = disp === tid ? tid : `${disp}（${t("实际名称")}：${tid}）`;
  if (!confirm(`${t("确定删除会话")}「${label}」？${t("此操作不可撤销。")}`)) return;
  try {
    await api(`/api/agents/${encodeURIComponent(S.agentId)}/threads/${encodeURIComponent(tid)}`, { method: "DELETE" });
    // 会话已删 → 释放它占用的显示名称（否则这个名字会被一条不存在的会话永久占着）
    threadAliasRemove(S.agentId, tid);
    toast(t("已删除"));
    renderThreadsView();
  }
  catch (e) { toast(e.message, true); }
}

/* ── 会话重命名弹窗 ───────────────────────────────────────────────
   只改「显示名称」（本机映射的键），实际名称（后端 thread 名）与历史数据一律不动。
   冲突说明直接显示在输入框下方，避免 toast 一闪而过看不清；保存后由调用方原地重绘列表。
   threads 传会话列表（校验「显示名称是否已被别的会话占用」时用）。 */
function openThreadRenameModal(agentId, threadId, currentDisplay, threads, after) {
  const mask = document.createElement("div");
  mask.className = "modal-mask";
  mask.innerHTML = `
    <div class="modal" style="width:520px;" data-modal-key="threadRename">
      <h3>✏️ ${t("重命名会话")}</h3>
      <div class="field full">
        <label>${t("会话显示名称")}</label>
        <input id="threadRenameInput" type="text" maxlength="80" spellcheck="false" value="${esc(currentDisplay)}">
        <span class="hint">${t("实际名称（后端会话名）：")}<code>${esc(threadId)}</code></span>
        <span class="hint">${t("重命名只改显示名称，不会改动会话历史与后端 thread 名。")}</span>
        <div class="err-hint" id="threadRenameErr" style="display:none;"></div>
      </div>
      <div class="modal-actions">
        <button class="btn" id="threadRenameCancel">${t("取消")}</button>
        <button class="btn primary" id="threadRenameSave">${t("保存")}</button>
      </div>
    </div>`;
  document.body.appendChild(mask);

  const input = mask.querySelector("#threadRenameInput");
  const errEl = mask.querySelector("#threadRenameErr");
  const showErr = (text) => {
    errEl.textContent = text;
    errEl.style.display = text ? "" : "none";
  };
  let closed = false;
  const close = () => { if (closed) return; closed = true; mask.remove(); };

  mask.querySelector("#threadRenameCancel").onclick = close;
  mask.addEventListener("click", (e) => { if (e.target === mask) close(); });

  const save = () => {
    const name = (input.value || "").trim();
    if (!name) { showErr(t("会话显示名称不能为空")); return; }
    if (name === currentDisplay) { close(); return; }
    const conflict = threadRenameConflict(agentId, threadId, name, threads);
    if (conflict) { showErr(conflict); return; }
    threadAliasSet(agentId, name, threadId);
    close();
    toast(t("已重命名"));
    if (after) after();
  };
  mask.querySelector("#threadRenameSave").onclick = save;
  input.addEventListener("input", () => showErr(""));
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter") { e.preventDefault(); save(); }
    else if (e.key === "Escape") { e.preventDefault(); close(); }
  });
  requestAnimationFrame(() => { try { input.focus(); input.select(); } catch (e) { /* ignore */ } });
}

