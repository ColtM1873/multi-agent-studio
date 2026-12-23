/* 离线验证 Ctrl+P 直接打印的前端交互（真实 app 静态脚本 + 真实 CSS + 无头 Chrome）。
 *
 * 不启动真实后端、不读真实 configs、不连数据库；这里加载除 app.js 启动块以外的
 * 全部 app 脚本（避免自动 render 列表页），再手工搭一个最小会话 DOM，真实地
 * 触发 keydown/mouse 事件，断言：
 *   - Ctrl+P 进入候选模式 / 再按退出；Esc 退出；返回/重建会清状态；
 *   - 只有鼠标所在的那一条 AIMessage 有绿色虚线 + 浅绿底色，鼠标光标为 pointer；
 *   - 点击候选后立即退出候选模式，只发一次直接打印请求；
 *   - 块内链接/折叠标题不会先被应用的外链拦截或原生行为抢走；
 *   - 分屏参考列用参考列自己的 agent/thread；
 *   - 编辑模式/模态浮层中不进入；进阶设置里能保存“自动调用系统对话框打印”。
 *
 * 运行：node scripts/verify_direct_print_ui.js
 */
"use strict";

const fs = require("fs");
const http = require("http");
const os = require("os");
const path = require("path");
const net = require("net");
const { spawn } = require("child_process");

const ROOT = path.resolve(__dirname, "..");
const STATIC = path.join(ROOT, "app", "static");
const CHROME = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function getJson(url) {
  return new Promise((resolve, reject) => {
    const req = http.get(url, (res) => {
      let raw = "";
      res.on("data", (d) => { raw += d; });
      res.on("end", () => {
        try { resolve(JSON.parse(raw)); } catch (e) { reject(e); }
      });
    });
    req.on("error", reject);
  });
}

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.on("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const p = srv.address().port;
      srv.close(() => resolve(p));
    });
  });
}

class Cdp {
  constructor(wsUrl, onEvent) {
    this.ws = new WebSocket(wsUrl);
    this.id = 0;
    this.pending = new Map();
    this.onEvent = onEvent || (() => {});
    this.ws.onmessage = (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.id && this.pending.has(msg.id)) {
        const p = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) p.reject(new Error(JSON.stringify(msg.error)));
        else p.resolve(msg.result);
      } else if (msg.method) {
        this.onEvent(msg);
      }
    };
  }
  ready() {
    return new Promise((resolve, reject) => {
      this.ws.onopen = resolve;
      this.ws.onerror = () => reject(new Error("CDP websocket open failed"));
    });
  }
  send(method, params = {}) {
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  async evaluate(expression) {
    const r = await this.send("Runtime.evaluate", {
      expression,
      awaitPromise: true,
      returnByValue: true,
      userGesture: true,
    });
    if (r.exceptionDetails) {
      throw new Error("evaluate failed: " + JSON.stringify(r.exceptionDetails).slice(0, 2500));
    }
    return r.result ? r.result.value : undefined;
  }
  close() { try { this.ws.close(); } catch (e) { /* ignore */ } }
}

function createServer() {
  const index = fs.readFileSync(path.join(STATIC, "index.html"), "utf8")
    .replace('<script src="/static/js/app.js"></script>', "");
  return http.createServer((req, res) => {
    const u = new URL(req.url, "http://127.0.0.1");
    const send = (code, body, type) => {
      res.writeHead(code, {
        "Content-Type": type || "text/plain; charset=utf-8",
        "Cache-Control": "no-store",
      });
      res.end(body);
    };
    const json = (code, body) => send(code, JSON.stringify(body), "application/json; charset=utf-8");
    const p = u.pathname;
    if (p === "/") return send(200, index, "text/html; charset=utf-8");
    if (p === "/api/ui-prefs.js") return send(200, "window.__UI_PREFS = {};", "application/javascript; charset=utf-8");
    if (p.startsWith("/static/")) {
      let rel;
      try { rel = decodeURIComponent(p.slice("/static/".length)); } catch (e) { return send(400, "bad path"); }
      const file = path.resolve(STATIC, rel);
      if (!file.startsWith(STATIC + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) return send(404, "not found");
      const ext = path.extname(file).toLowerCase();
      const mime = {
        ".html": "text/html; charset=utf-8",
        ".js": "application/javascript; charset=utf-8",
        ".css": "text/css; charset=utf-8",
        ".json": "application/json; charset=utf-8",
        ".woff": "font/woff",
        ".woff2": "font/woff2",
        ".ttf": "font/ttf",
        ".svg": "image/svg+xml",
        ".png": "image/png",
      }[ext] || "application/octet-stream";
      return send(200, fs.readFileSync(file), mime);
    }
    if (p === "/api/ui-prefs") return json(200, { ok: true, prefs: {} });
    if (p.startsWith("/api/")) return json(200, { ok: true });
    return send(404, "not found");
  });
}

(async () => {
  if (!fs.existsSync(CHROME)) throw new Error("找不到 Chrome：" + CHROME);
  const server = createServer();
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const baseUrl = "http://127.0.0.1:" + server.address().port;
  const cdpPort = await freePort();
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "mas-direct-print-ui-"));
  const chrome = spawn(CHROME, [
    "--headless=new", "--disable-gpu", "--no-sandbox", "--no-first-run", "--no-default-browser-check",
    "--disable-extensions", "--disable-background-networking", "--hide-scrollbars",
    "--window-size=1400,1100", "--remote-debugging-port=" + cdpPort,
    "--user-data-dir=" + profile, "about:blank",
  ], { stdio: ["ignore", "pipe", "pipe"] });
  let page = null;
  const pass = [];
  const fail = [];
  const check = (name, ok, extra) => {
    (ok ? pass : fail).push(name + (ok || extra === undefined ? "" : " | " + String(extra).slice(0, 1600)));
  };

  try {
    let version = null;
    for (let i = 0; i < 100 && !version; i++) {
      await sleep(150);
      try { version = await getJson("http://127.0.0.1:" + cdpPort + "/json/version"); } catch (e) { /* wait */ }
    }
    if (!version) throw new Error("Chrome 调试端口未就绪");
    const list = await getJson("http://127.0.0.1:" + cdpPort + "/json/list");
    const target = list.find((x) => x.type === "page");
    const exceptions = [];
    page = new Cdp(target.webSocketDebuggerUrl, (msg) => {
      if (msg.method === "Runtime.exceptionThrown") exceptions.push(JSON.stringify(msg.params).slice(0, 1200));
    });
    await page.ready();
    await page.send("Page.enable");
    await page.send("Runtime.enable");
    await page.send("Page.addScriptToEvaluateOnNewDocument", {
      source: [
        "window.__e2eErrors = [];",
        "window.addEventListener('error', (e) => window.__e2eErrors.push('error: ' + String(e.message || e.error)));",
        "window.addEventListener('unhandledrejection', (e) => window.__e2eErrors.push('rejection: ' + String(e.reason)));",
      ].join("\n"),
    });
    const ev = (expr) => page.evaluate(expr);
    const waitFor = async (expr, timeout = 8000) => {
      const end = Date.now() + timeout;
      while (Date.now() < end) {
        try { if (await ev(expr)) return true; } catch (e) { /* in flight */ }
        await sleep(80);
      }
      return false;
    };
    const moveTo = async (x, y) => {
      await page.send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
      await sleep(240);
    };
    const clickAt = async (x, y) => {
      await page.send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
      await sleep(40);
      await page.send("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", buttons: 1, clickCount: 1 });
      await page.send("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", buttons: 0, clickCount: 1 });
      await sleep(240);
    };

    await page.send("Page.navigate", { url: baseUrl + "/" });
    const loaded = await waitFor("document.readyState === 'complete' && typeof toggleDirectPrintCandidateMode === 'function' && typeof renderChatView === 'function'", 12000);
    check("app 静态脚本加载（不含自动启动的 app.js）", loaded, JSON.stringify(await ev("window.__e2eErrors || []")));
    await sleep(250);

    // ---- 构造最小会话 DOM + 桩 api/toast ----
    const fixture = await ev(`(() => {
      window.__apiCalls = [];
      window.__toasts = [];
      window.toast = (msg, isError = false) => { window.__toasts.push({ msg: String(msg), isError: !!isError }); };
      window.api = async (path, opts = {}) => {
        window.__apiCalls.push({
          path: String(path),
          method: opts.method || "GET",
          body: opts.body ? JSON.parse(opts.body) : null,
        });
        if (String(path).includes("/direct-print")) {
          const b = opts.body ? JSON.parse(opts.body) : {};
          return {
            path: "C:/out/" + String(b.markdown || "").slice(0, 8).replace(/\\s+/g, "_") + ".pdf",
            format: "pdf", print_window: true,
            system_dialog_requested: false, system_dialog: false, error: "",
          };
        }
        if (String(path) === "/api/settings") {
          if (opts.method === "PUT") return JSON.parse(opts.body);
          return window.__settingsStub || {};
        }
        return { ok: true };
      };
      const b64 = (s) => utf8ToB64(s);
      const md0 = "# 第一条 AI 回复\\n\\n用于悬停绿色虚线框。";
      const md1 = "# 第二条 AI 回复\\n\\n用于点击打印。";
      const mdRef = "# 参考列回复\\n\\n应发到参考会话。";
      const ai = (idx, md, extra = "") =>
        '<div class="ai-msg-block" data-msg-indice="' + idx + '" data-md-b64="' + b64(md) + '" style="margin:24px 0; padding-top:8px; padding-bottom:8px;">'
        + extra + '</div>';
      document.getElementById("app").innerHTML =
        '<div class="topbar"><div class="logo">Multi-Agent Studio</div><button id="backBtn" class="btn small">← 返回会话</button></div>'
        + '<div class="chat-view">'
        + '<div class="chat-head"><span class="edit-mode-badge" id="editModeBadge" style="display:none;">✏️ 编辑模式</span><button class="btn small" id="editModeBtn" data-head-btn="edit-mode">✏️ 进入编辑模式</button></div>'
        + '<div class="direct-print-hint" id="directPrintHint" role="status"><span class="direct-print-hint-text">🖨 打印候选模式</span><span class="direct-print-hint-keys">Esc / Ctrl+P 退出</span></div>'
        + '<div class="chat-body" id="chatBody"><div class="history-pane" id="historyPane"><div class="md-body markdown-body" id="historyMd">'
        + ai(0, md0, '<p>第一条 AI 回复正文，用于悬停绿色虚线框。</p><a id="blockLink" href="https://example.com/evil">外链</a><details id="blockDetails"><summary id="blockSummary">折叠详情</summary><div>隐藏内容</div></details>')
        + ai(1, md1, '<p>第二条 AI 回复，用于点击打印。</p>')
        + '<div class="split-pane-wrap" data-side="ref"><div class="history-pane"><div class="md-body markdown-body">'
        + ai("ref", mdRef, '<p>参考列 AIMessage。</p>')
        + '</div></div></div>'
        + '</div></div></div></div>';
      const v = document.querySelector(".chat-view");
      v._directPrintContext = {
        agentId: "agent-a", threadId: "thread-a",
        refAgentId: "agent-r", refThreadId: "thread-r",
      };
      S.view = "chat"; S.agentId = "agent-a"; S.agentName = "Agent A"; S.threadId = "thread-a";
      chatWidthCtl = null;
      window.__pressKey = (key, mods = {}) => {
        const e = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...mods });
        (document.activeElement || document.body).dispatchEvent(e);
        return { prevented: e.defaultPrevented, active: directPrintPickState.active };
      };
      return {
        active: directPrintPickState.active,
        hintDisplay: getComputedStyle(document.getElementById("directPrintHint")).display,
        blockCount: document.querySelectorAll("#historyMd > .ai-msg-block").length,
      };
    })()`);
    check("测试页初始：未进入候选模式，提示条隐藏", fixture.active === false && fixture.hintDisplay === "none" && fixture.blockCount === 2, JSON.stringify(fixture));

    // ---- 1. Ctrl+P 进入；再按退出 ----
    let st = await ev("window.__pressKey('p', { ctrlKey: true })");
    check("Ctrl+P 进入候选模式、阻止默认打印", st.active === true && st.prevented === true, JSON.stringify(st));
    check("候选模式给 .chat-view 加 class、提示条显示", await ev("document.querySelector('.chat-view').classList.contains('print-candidate') && getComputedStyle(document.getElementById('directPrintHint')).display === 'flex'"));
    let st2 = await ev("window.__pressKey('p', { ctrlKey: true })");
    check("候选模式中再按 Ctrl+P 退出", st2.active === false && st2.prevented === true && !(await ev("document.querySelector('.chat-view').classList.contains('print-candidate')")), JSON.stringify(st2));

    // ---- 2. 只有鼠标所在的那条 AI 块出现绿色虚线/浅绿底/手型 ----
    await ev("window.__pressKey('p', { ctrlKey: true })");
    const rects = await ev(`(() => Array.from(document.querySelectorAll('#historyMd > .ai-msg-block')).map((b) => { const r = b.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; }))()`);
    await moveTo(rects[0].x, rects[0].y);
    const style0 = await ev(`(() => Array.from(document.querySelectorAll('#historyMd > .ai-msg-block')).map((b) => { const c = getComputedStyle(b); return { outlineStyle: c.outlineStyle, outlineWidth: c.outlineWidth, outlineColor: c.outlineColor, outlineOffset: c.outlineOffset, background: c.backgroundColor, cursor: c.cursor }; }))()`);
    const alphaOf = (c) => Number((/^rgba?\([^,]+,[^,]+,[^,]+,\s*([0-9.]+)\)$/.exec(c) || [])[1] || 0);
    check("悬停第 1 条：绿色虚线 2px + 浅绿底 + pointer", style0[0].outlineStyle === "dashed" && style0[0].outlineWidth === "2px" && style0[0].outlineColor === "rgb(22, 163, 74)" && style0[0].outlineOffset === "5px" && style0[0].background.startsWith("rgba(22, 163, 74, ") && alphaOf(style0[0].background) > 0.05 && alphaOf(style0[0].background) < 0.12 && style0[0].cursor === "pointer", JSON.stringify(style0));
    check("悬停第 1 条时第 2 条没有高亮", style0[1].outlineStyle === "none" && style0[1].background === "rgba(0, 0, 0, 0)", JSON.stringify(style0[1]));
    check("块内子元素也是 pointer", await ev("getComputedStyle(document.querySelector('#historyMd > .ai-msg-block p')).cursor === 'pointer'"));
    await moveTo(rects[1].x, rects[1].y);
    const style1 = await ev(`(() => Array.from(document.querySelectorAll('#historyMd > .ai-msg-block')).map((b) => { const c = getComputedStyle(b); return { outlineStyle: c.outlineStyle, background: c.backgroundColor }; }))()`);
    check("鼠标移到第 2 条：只高亮第 2 条，第 1 条恢复", style1[1].outlineStyle === "dashed" && style1[1].background.startsWith("rgba(22, 163, 74, ") && alphaOf(style1[1].background) > 0.05 && style1[0].outlineStyle === "none" && alphaOf(style1[0].background) === 0, JSON.stringify(style1));
    await moveTo(10, 10);
    check("鼠标移出 AI 回复后没有高亮", await ev(`Array.from(document.querySelectorAll('#historyMd > .ai-msg-block')).every((b) => getComputedStyle(b).outlineStyle === 'none')`));

    // ---- 3. Esc 退出 + 再按 Ctrl+P 退出 ----
    st = await ev("window.__pressKey('Escape')");
    check("Esc 退出候选模式并阻止后续查找栏响应", st.active === false && st.prevented === true, JSON.stringify(st));
    await ev("window.__pressKey('p', { ctrlKey: true })");
    st = await ev("window.__pressKey('p', { ctrlKey: true })");
    check("再次 Ctrl+P 切换退出", st.active === false && st.prevented === true, JSON.stringify(st));

    // ---- 4. 点击普通候选块：立即退出 + 只发一次直接打印 ----
    await ev("window.__pressKey('p', { ctrlKey: true })");
    await ev("window.__apiCalls = []");
    const beforeCalls = await ev("window.__apiCalls.length");
    await moveTo(rects[1].x, rects[1].y);
    const center1 = await ev(`(() => { const b = document.querySelectorAll('#historyMd > .ai-msg-block')[1]; const r = b.getBoundingClientRect(); return {x:r.left+r.width/2,y:r.top+r.height/2}; })()`);
    await clickAt(center1.x, center1.y);
    const afterClick = await ev("({active: directPrintPickState.active, hasClass: document.querySelector('.chat-view').classList.contains('print-candidate'), calls: window.__apiCalls, toasts: window.__toasts})");
    const printCallsAfterClick = (afterClick.calls || []).filter((c) => c.path.includes("/direct-print"));
    const printCall = printCallsAfterClick[0];
    check("点击候选后立即退出候选模式", afterClick.active === false && afterClick.hasClass === false);
    check("点击只发一次 direct-print，路径是主会话 agent/thread", printCallsAfterClick.length === 1 && printCall && printCall.path === "/api/agents/agent-a/threads/thread-a/direct-print", JSON.stringify(afterClick.calls));
    check("提交的是该 AUTO 消息的原始 Markdown（不含其它块）", printCall && printCall.body && printCall.body.markdown.startsWith("# 第二条 AI 回复") && !printCall.body.markdown.includes("第一条"), printCall && JSON.stringify(printCall.body));
    check("成功后 toast 给出 PDF 路径", afterClick.toasts.some((x) => x.msg.includes("C:/out/") && x.msg.includes(".pdf")), JSON.stringify(afterClick.toasts));
    await clickAt(center1.x, center1.y);
    check("候选模式已退出后再次点击不再发直接打印请求", (await ev("window.__apiCalls.filter((c) => c.path.includes('/direct-print')).length")) === printCallsAfterClick.length);

    // ---- 5. 点块内链接/折叠标题：不导航、不乱开外链、只打印本条，点击即退 ----
    await ev("window.__pressKey('p', { ctrlKey: true })");
    await ev("window.__apiCalls = []");
    const linkPos = await ev(`(() => { const a = document.querySelector('#blockLink'); const r = a.getBoundingClientRect(); return {x:r.left+r.width/2,y:r.top+r.height/2}; })()`);
    await clickAt(linkPos.x, linkPos.y);
    const linkResult = await ev("({url: location.href, calls: window.__apiCalls.map((c) => c.path), detailsOpen: document.getElementById('blockDetails').open, active: directPrintPickState.active})");
    const linkPrint = linkResult.calls.filter((p) => p.endsWith("/direct-print"));
    check("点击块内链接：应用不导航、不调用外链接口", linkResult.url.startsWith(baseUrl) && !linkResult.calls.includes("/api/browser/open-url"), JSON.stringify(linkResult));
    check("点击块内链接：仍然只打印这一条 AI 回复并退出候选模式", linkPrint.length === 1 && linkPrint[0].endsWith("/direct-print") && linkResult.active === false, JSON.stringify(linkResult));
    await ev("window.__pressKey('p', { ctrlKey: true })");
    await ev("window.__apiCalls = []");
    const summaryPos = await ev(`(() => { const a = document.querySelector('#blockSummary'); const r = a.getBoundingClientRect(); return {x:r.left+r.width/2,y:r.top+r.height/2}; })()`);
    await clickAt(summaryPos.x, summaryPos.y);
    const summaryResult = await ev("({open: document.getElementById('blockDetails').open, calls: window.__apiCalls.map((c) => c.path), active: directPrintPickState.active})");
    const summaryPrint = summaryResult.calls.filter((p) => p.endsWith("/direct-print"));
    check("点击折叠标题：不会切换 details，而是选中这一条打印并退出", summaryResult.open === false && summaryPrint.length === 1 && summaryResult.active === false, JSON.stringify(summaryResult));

    // ---- 6. 分屏参考列用它自己的 agent/thread ----
    await ev("window.__pressKey('p', { ctrlKey: true })");
    await ev("window.__apiCalls = []");
    const refPos = await ev(`(() => { const b = document.querySelector('.split-pane-wrap[data-side="ref"] .ai-msg-block'); const r = b.getBoundingClientRect(); return {x:r.left+r.width/2,y:r.top+r.height/2}; })()`);
    await moveTo(refPos.x, refPos.y);
    await clickAt(refPos.x, refPos.y);
    const refCall = await ev("window.__apiCalls.find((c) => c.path.includes('/direct-print')) || null");
    check("分屏参考列的 AIMessage 发往参考会话的 agent/thread", refCall && refCall.path === "/api/agents/agent-r/threads/thread-r/direct-print", JSON.stringify(refCall));

    // ---- 7. 编辑模式/模态浮层/非会话视图不进入 ----
    await ev("document.getElementById('editModeBtn').classList.add('btn-exit-edit'); window.__toasts = []");
    st = await ev("window.__pressKey('p', { ctrlKey: true })");
    const editToast = await ev("window.__toasts.map((x) => x.msg).join('|')");
    check("编辑模式下不进入候选模式并提示先退出编辑", st.active === false && /编辑模式/.test(editToast), JSON.stringify({ st, editToast }));
    await ev("document.getElementById('editModeBtn').classList.remove('btn-exit-edit')");
    await ev("document.body.insertAdjacentHTML('beforeend', '<div class=\"modal-mask\" id=\"testModal\"></div>')");
    st = await ev("window.__pressKey('p', { ctrlKey: true })");
    check("模态浮层打开时不进入候选模式", st.active === false, JSON.stringify(st));
    await ev("document.getElementById('testModal').remove()");
    await ev("S.view = 'agents'");
    st = await ev("window.__pressKey('p', { ctrlKey: true })");
    check("非会话视图不进入打印候选模式", st.active === false && st.prevented === false, JSON.stringify(st));
    await ev("S.view = 'chat'");

    // ---- 8. 进阶设置里新增开关并保存 ----
    await ev("window.__settingsStub = { direct_print_auto_system_dialog: false, msg_drawer_multiline: true }");
    await ev("openAdvancedSettings()");
    await waitFor("!!document.querySelector('#adv_direct_print_system_dialog')", 5000);
    const adv = await ev("({exists: !!document.querySelector('#adv_direct_print_system_dialog'), checked: document.getElementById('adv_direct_print_system_dialog')?.checked, label: document.body.innerText.includes('自动调用系统对话框打印')})");
    check("进阶设置新增“自动调用系统对话框打印”，默认关闭", adv.exists && adv.checked === false && adv.label, JSON.stringify(adv));
    await ev("window.__apiCalls = []");
    await ev("document.getElementById('adv_direct_print_system_dialog').checked = true; document.getElementById('advSave').click()");
    await sleep(200);
    const put = await ev("window.__apiCalls.find((c) => c.method === 'PUT' && c.path === '/api/settings') || null");
    check("进阶设置保存会把 direct_print_auto_system_dialog 写入设置", put && put.body && put.body.direct_print_auto_system_dialog === true, JSON.stringify(put));

    check("页面运行期间无 JS 异常", exceptions.length === 0, JSON.stringify(exceptions));
    check("页面错误监听无记录", (await ev("window.__e2eErrors || []")).length === 0, JSON.stringify(await ev("window.__e2eErrors || []")));

    const chatSrc = fs.readFileSync(path.join(STATIC, "js", "app_chat.js"), "utf8");
    const shellSrc = fs.readFileSync(path.join(STATIC, "js", "app_shell.js"), "utf8");
    check("离开会话的 leaveChatView 会退出打印候选模式", /async function leaveChatView\(\)\s*\{\s*\/\/[^\n]*\n\s*exitDirectPrintCandidateMode\(\)/.test(chatSrc));
    check("视图重建 render() 会清理打印候选模式", /function render\(\)\s*\{[\s\S]{0,1200}exitDirectPrintCandidateMode\(\)/.test(shellSrc));
    check("会话 DOM 会记录分屏两列各自的 agent/thread 上下文", /view\._directPrintContext\s*=\s*\{[\s\S]{0,250}refAgentId/.test(chatSrc));
  } catch (e) {
    fail.push("TEST_THROW: " + String((e && e.stack) || e));
  } finally {
    if (page) page.close();
    try { chrome.kill(); } catch (e) { /* ignore */ }
    try { server.close(); } catch (e) { /* ignore */ }
    try { fs.rmSync(profile, { recursive: true, force: true }); } catch (e) { /* ignore */ }
  }

  console.log(pass.map((x) => "PASS " + x).join("\n"));
  console.log(fail.length ? "\n" + fail.map((x) => "FAIL " + x).join("\n") : "");
  console.log(`\nUI 直接打印验证：${pass.length} 通过，${fail.length} 失败`);
  process.exitCode = fail.length ? 1 : 0;
})().catch((e) => {
  console.error("FATAL", e);
  process.exit(1);
});
