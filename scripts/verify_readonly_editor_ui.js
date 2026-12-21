/* 离线 E2E：锁定卡片「编辑」可点进入只读编辑器（真实 app 静态脚本 + 真实 CSS + 无头 Chrome）。
 * 运行：node scripts/verify_readonly_editor_ui.js
 * 不启动真实后端、不读真实 configs、不连数据库；配置全部来自 build_default_config() / Settings()。
 * 覆盖主版与 Lite 入口：卡片锁定样式、只读控件、真实键盘/鼠标/复制、轮询不自动解锁、返回重进等。
 */
"use strict";

const fs = require("fs");
const http = require("http");
const os = require("os");
const path = require("path");
const net = require("net");
const { spawn, execFileSync } = require("child_process");

const ROOT = path.resolve(__dirname, "..");
const STATIC = path.join(ROOT, "app", "static");
const LITE_STATIC = path.join(ROOT, "lite", "static");
const CHROME = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
const PY = path.join(ROOT, "venv", "Scripts", "python.exe");

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function pyJson(code) {
  const raw = execFileSync(PY, ["-c", code], { cwd: ROOT, encoding: "utf8" });
  return JSON.parse(raw.trim().split(/\r?\n/).pop());
}

const base = pyJson("import json; from app.config.store import build_default_config; print(json.dumps(build_default_config().model_dump()))");
const settings = pyJson("import json; from app.config.settings import Settings; print(json.dumps(Settings().model_dump()))");

// 造一份有全局连接 / 全局 embedding / 全局总结的 settings：这样编辑器里会出现「使用全局…」开关与小三角。
settings.warn_unsaved_changes = true;
settings.global_postgres_prefix = "postgresql://globaluser:globalpass@db.example.com:5432/";
settings.global_postgres_suffix = "?sslmode=require";
settings.global_postgres_configured = true;
settings.global_embedding = {
  model_name: "BAAI/bge-large-zh-v1.5",
  cache_folder: "",
  hf_endpoint: "",
  local_files_only: false,
  dims: 1024,
  device: "cpu",
  encode_normalize: true,
};
settings.global_embedding_configured = true;
settings.global_summary = {
  summarize_gap_tokenwise: 123456,
  flush_history_tokenwise: 654321,
  solid_summarize_tokenwise: 200000,
  reserve_message_round: 6,
};
settings.global_summary_configured = true;
settings.global_sub_summary = {
  flush_history_tokenwise: 300000,
  solid_summarize_tokenwise: 250000,
  reserve_message_round: 5,
};
settings.global_sub_summary_configured = true;

function buildAgent(id, name) {
  const cfg = JSON.parse(JSON.stringify(base));
  cfg.agent_id = id;
  cfg.name = name;
  cfg.postgres.prefix = "postgresql://demo:demo@db.example.com:5432/";
  cfg.postgres.suffix = "?sslmode=require";
  cfg.postgres.checkpoint_database = id;
  cfg.postgres.store_namespace = ["teamA", "proj" + id.replace(/[^a-z]/gi, "")];
  cfg.main_agent.system_prompt = "你是「" + name + "」的主 Agent。\n请回答用户问题，并在需要时委派给子 Agent。";
  cfg.main_agent.api_key = "sk-test-main-secret-" + id;
  cfg.main_agent.model.temperature = 0.7;
  cfg.main_agent.model.max_tokens = 4096;
  cfg.main_agent.html_report = true;
  cfg.main_agent.html_report_prompt = "请将结果整理为 HTML 报告。";
  cfg.main_agent.browser_takeover = false;
  cfg.main_agent.file_tools = { enabled: true, root_dir: "C:\\Agent_WorkPlace\\" + id, use_main_root: false };
  const subModel = JSON.parse(JSON.stringify(cfg.main_agent.model));
  const subSummary = { flush_history_tokenwise: 200000, solid_summarize_tokenwise: null, reserve_message_round: 4 };
  cfg.sub_agents = [
    {
      name: "研究助手",
      call_name: "research_helper",
      description: "负责检索资料并给出摘要。",
      system_prompt: "你是研究助手，负责查阅资料并汇总。",
      api_key: "sk-test-sub-secret",
      llm_provider_name: "deepseek:deepseek-v4-pro",
      model: JSON.parse(JSON.stringify(subModel)),
      mcp_servers: [{
        name: "demo-mcp",
        transport: "http",
        url: "http://127.0.0.1:9/mcp",
        command: null,
        headers: {},
        args: [],
        env: {},
      }],
      file_tools: { enabled: true, root_dir: "C:\\Agent_WorkPlace\\sub-" + id, use_main_root: false },
      summary: subSummary,
      react_prompt: true,
      browser_takeover: false,
    },
    {
      name: "writer",
      description: "负责写作文本。",
      system_prompt: "你是 writer 子 Agent。",
      api_key: "sk-test-writer",
      llm_provider_name: "deepseek:deepseek-v4-pro",
      model: JSON.parse(JSON.stringify(subModel)),
      mcp_servers: [],
      file_tools: { enabled: false, root_dir: "", use_main_root: false },
      summary: subSummary,
      react_prompt: false,
      browser_takeover: false,
    },
  ];
  return cfg;
}

const agents = [
  buildAgent("run-agent", "run-agent"),
  buildAgent("done-agent", "done-agent"),
  buildAgent("idle-agent", "idle-agent"),
];

function sessionOf(agentId, status) {
  return {
    agent_id: agentId,
    agent_name: agentId,
    thread_id: "t-" + agentId + "-1",
    display_name: status === "completed" ? "等待验收的对话" : "运行中的对话",
    status,
    accepted: false,
  };
}

let sessions = [
  sessionOf("run-agent", "running"),
  sessionOf("done-agent", "completed"),
];

function sessionsPayload() {
  const completed = sessions.filter((s) => s.status === "completed").length;
  return {
    sessions,
    counts: { running: sessions.length - completed, completed },
  };
}

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".png": "image/png",
};

function readBody(req) {
  return new Promise((resolve) => {
    let raw = "";
    req.on("data", (chunk) => { raw += chunk; });
    req.on("end", () => {
      try { resolve(JSON.parse(raw || "{}")); } catch (e) { resolve({}); }
    });
  });
}

function createServer() {
  return http.createServer(async (req, res) => {
    const url = new URL(req.url, "http://127.0.0.1");
    const sendJson = (status, body) => {
      res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
      res.end(JSON.stringify(body));
    };
    const sendText = (status, body, type) => {
      res.writeHead(status, { "Content-Type": type || "text/plain; charset=utf-8", "Cache-Control": "no-store" });
      res.end(body);
    };
    try {
      if (url.pathname === "/") return sendText(200, fs.readFileSync(path.join(STATIC, "index.html"), "utf8"), MIME[".html"]);
      if (url.pathname === "/api/ui-prefs.js") return sendText(200, "window.__UI_PREFS = {};", MIME[".js"]);
      if (url.pathname === "/__test/sessions" && req.method === "POST") {
        const body = await readBody(req);
        sessions = Array.isArray(body.sessions) ? body.sessions : [];
        return sendJson(200, { ok: true });
      }
      if (url.pathname === "/api/agents") return sendJson(200, agents);
      if (url.pathname === "/api/default") return sendJson(200, base);
      if (url.pathname.startsWith("/api/agents/")) {
        const id = decodeURIComponent(url.pathname.slice("/api/agents/".length));
        const found = agents.find((a) => a.agent_id === id);
        return found ? sendJson(200, found) : sendJson(404, { detail: "not found" });
      }
      if (url.pathname === "/api/sessions") return sendJson(200, sessionsPayload());
      if (url.pathname === "/api/settings") {
        if (req.method === "PUT") {
          const body = await readBody(req);
          Object.assign(settings, body);
        }
        return sendJson(200, settings);
      }
      if (url.pathname === "/api/mcp-check") return sendJson(200, { ok: true });
      if (url.pathname === "/api/store-migrations") return sendJson(200, { sources: [], prompted: true });
      if (url.pathname === "/api/deleted-agents") return sendJson(200, []);
      if (url.pathname === "/api/download-status") return sendJson(200, { current: null });
      if (url.pathname === "/api/browser/occupied") {
        return sendJson(200, { has_abandoned: false, occupied_agent: {}, occupied_session: [], abandoned_colours: [] });
      }
      if (url.pathname === "/api/ui-prefs") return sendJson(200, req.method === "GET" ? { prefs: {} } : { ok: true });
      if (url.pathname.startsWith("/api/")) return sendJson(200, { ok: true });
      if (url.pathname.startsWith("/static/")) {
        let rel;
        try { rel = decodeURIComponent(url.pathname.slice("/static/".length)); }
        catch (e) { return sendText(400, "bad path"); }
        const file = path.resolve(STATIC, rel);
        if (!file.startsWith(STATIC + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
          return sendText(404, "not found");
        }
        return sendText(200, fs.readFileSync(file), MIME[path.extname(file).toLowerCase()] || "application/octet-stream");
      }
      if (url.pathname.startsWith("/lite/static/")) {
        let rel;
        try { rel = decodeURIComponent(url.pathname.slice("/lite/static/".length)); }
        catch (e) { return sendText(400, "bad path"); }
        const file = path.resolve(LITE_STATIC, rel);
        if (!file.startsWith(LITE_STATIC + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
          return sendText(404, "not found");
        }
        return sendText(200, fs.readFileSync(file), MIME[path.extname(file).toLowerCase()] || "application/octet-stream");
      }
      if (url.pathname === "/lite/index.html" || url.pathname === "/lite/") {
        return sendText(200, fs.readFileSync(path.join(LITE_STATIC, "index.html"), "utf8"), MIME[".html"]);
      }
      return sendText(404, "not found");
    } catch (e) {
      return sendJson(500, { detail: String(e && e.stack || e) });
    }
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

function getJson(url) {
  return new Promise((resolve, reject) => {
    const req = http.get(url, (res) => {
      let raw = "";
      res.on("data", (d) => { raw += d; });
      res.on("end", () => { try { resolve(JSON.parse(raw)); } catch (e) { reject(e); } });
    });
    req.on("error", reject);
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

(async () => {
  if (!fs.existsSync(CHROME)) throw new Error("找不到 Chrome：" + CHROME);
  const server = createServer();
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port;
  const baseUrl = "http://127.0.0.1:" + port;
  const cdpPort = await freePort();
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "mas-readonly-e2e-"));
  const chrome = spawn(CHROME, [
    "--headless=new", "--disable-gpu", "--no-sandbox", "--no-first-run", "--no-default-browser-check",
    "--disable-extensions", "--disable-background-networking", "--hide-scrollbars",
    "--window-size=1400,1100", "--remote-debugging-port=" + cdpPort,
    "--user-data-dir=" + profile, "about:blank",
  ], { stdio: ["ignore", "pipe", "pipe"] });
  let chromeErr = "";
  chrome.stderr.on("data", (d) => { chromeErr += d; });

  const pass = [];
  const fail = [];
  const check = (name, ok, extra) => {
    (ok ? pass : fail).push(name + (ok || extra === undefined ? "" : " | " + String(extra).slice(0, 1200)));
  };
  let page = null;
  let browser = null;

  try {
    let version = null;
    for (let i = 0; i < 80 && !version; i++) {
      await sleep(200);
      try { version = await getJson("http://127.0.0.1:" + cdpPort + "/json/version"); } catch (e) { /* wait */ }
    }
    if (!version) throw new Error("Chrome 调试端口未就绪");
    const list = await getJson("http://127.0.0.1:" + cdpPort + "/json/list");
    const target = list.find((x) => x.type === "page");
    if (!target) throw new Error("没有 page target");

    const exceptions = [];
    page = new Cdp(target.webSocketDebuggerUrl, (msg) => {
      if (msg.method === "Runtime.exceptionThrown") {
        exceptions.push(JSON.stringify(msg.params).slice(0, 1500));
      }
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
        try { if (await ev(expr)) return true; } catch (e) { /* navigation in progress */ }
        await sleep(80);
      }
      return false;
    };
    const clickAt = async (x, y) => {
      await page.send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
      await page.send("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", buttons: 1, clickCount: 1 });
      await page.send("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", buttons: 0, clickCount: 1 });
    };
    const setSessions = async (next) => {
      const r = await fetch(baseUrl + "/__test/sessions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sessions: next }),
      });
      if (!r.ok) throw new Error("set sessions failed: " + r.status);
    };
    const shot = async (name) => {
      const r = await page.send("Page.captureScreenshot", { format: "png" });
      fs.writeFileSync(path.join(os.tmpdir(), name), Buffer.from(r.data, "base64"));
    };

    await page.send("Page.navigate", { url: baseUrl + "/" });
    await waitFor("document.readyState === 'complete' && document.querySelectorAll('.agent-card').length === 3");
    await waitFor("!!document.querySelector('.agent-card[data-id=\"run-agent\"] .thread-run-state.running') && !!document.querySelector('.agent-card[data-id=\"done-agent\"] .thread-run-state.done')");

    /* ---------- 1. 卡片：锁定外观 + 编辑仍可点 ---------- */
    const cardInfo = await ev(`(() => {
      const get = (id) => {
        const c = document.querySelector('.agent-card[data-id="' + id + '"]');
        const e = c.querySelector('[data-act="edit"]');
        const cs = getComputedStyle(e);
        return {
          state: c.querySelector('.agent-card-state').textContent.trim(),
          disabled: e.disabled, isLocked: e.classList.contains('is-locked'),
          aria: e.getAttribute('aria-disabled'), title: e.title,
          opacity: cs.opacity, filter: cs.filter, cursor: cs.cursor,
          hideDisabled: c.querySelector('[data-act="hide"]').disabled,
          delDisabled: c.querySelector('[data-act="del"]').disabled,
          defaultDisabled: c.querySelector('[data-act="default"]').disabled,
        };
      };
      return { run: get('run-agent'), done: get('done-agent'), idle: get('idle-agent') };
    })()`);
    check("进行中卡片：编辑按钮不再 disabled", cardInfo.run.disabled === false, JSON.stringify(cardInfo.run));
    check("进行中卡片：编辑按钮保持置灰外观", cardInfo.run.isLocked && cardInfo.run.opacity === "0.45" && /grayscale/.test(cardInfo.run.filter), JSON.stringify(cardInfo.run));
    check("进行中卡片：编辑按钮可点击光标", cardInfo.run.cursor === "pointer", cardInfo.run.cursor);
    check("进行中卡片：隐藏/删除仍禁用，设为默认仍可用", cardInfo.run.hideDisabled && cardInfo.run.delDisabled && !cardInfo.run.defaultDisabled, JSON.stringify(cardInfo.run));
    check("进行中卡片：仍有运行状态标签", cardInfo.run.state.includes("正在进行"), cardInfo.run.state);
    check("未验收完工卡片：编辑同样可点并置灰", cardInfo.done.disabled === false && cardInfo.done.isLocked && cardInfo.done.opacity === "0.45", JSON.stringify(cardInfo.done));
    check("空闲卡片：编辑为普通按钮", cardInfo.idle.disabled === false && !cardInfo.idle.isLocked && cardInfo.idle.aria === null, JSON.stringify(cardInfo.idle));

    await shot("_readonly_agents_shot.png");

    /* ---------- 2. 真实鼠标点击置灰的「编辑」→ 只读编辑界面 ---------- */
    const editPos = await ev(`(() => {
      const b = document.querySelector('.agent-card[data-id="run-agent"] [data-act="edit"]');
      b.scrollIntoView({ block: 'center' });
      const r = b.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    })()`);
    await clickAt(editPos.x, editPos.y);
    check("点击卡片编辑后进入 editor 视图", await waitFor("S.view === 'editor'"));
    check("编辑器表单已构建", await waitFor("!!document.querySelector('#editorForm') && document.querySelectorAll('#editorForm input').length > 10"));
    await sleep(150);

    const ro = await ev(`(() => {
      const form = document.querySelector('#editorForm');
      const view = document.querySelector('.view');
      const inputs = [...form.querySelectorAll('input')];
      const textInputs = inputs.filter((i) => !['checkbox', 'radio'].includes(String(i.type).toLowerCase()));
      const title = document.querySelector('.section-title');
      const tag = title.querySelector('.readonly-mode-tag');
      return {
        viewName: S.view, agentId: S.agentId, flag: S.editorReadOnly,
        viewReadonly: view.classList.contains('editor-readonly'),
        titleText: title.textContent.trim(),
        tagText: tag ? tag.textContent : null,
        tagColor: tag ? getComputedStyle(tag).color : null,
        counts: {
          inputs: inputs.length, textInputs: textInputs.length,
          checkboxes: inputs.filter((i) => i.type === 'checkbox').length,
          radios: inputs.filter((i) => i.type === 'radio').length,
          textareas: form.querySelectorAll('textarea').length,
          selects: form.querySelectorAll('select').length,
          buttons: form.querySelectorAll('button').length,
          details: form.querySelectorAll('details').length,
          tris: form.querySelectorAll('.exp-tri').length,
          dots: form.querySelectorAll('.dot').length,
        },
        editableText: textInputs.filter((i) => !i.readOnly).map((i) => i.id || i.getAttribute('data-f') || i.getAttribute('data-mf')),
        enabledCheckboxes: inputs.filter((i) => ['checkbox', 'radio'].includes(String(i.type).toLowerCase()) && !i.disabled).length,
        enabledSelects: [...form.querySelectorAll('select')].filter((s) => !s.disabled).length,
        enabledButtons: [...form.querySelectorAll('button')].filter((b) => !b.disabled).length,
        editableTextareas: [...form.querySelectorAll('textarea')].filter((t) => !t.readOnly).length,
        closedDetails: [...form.querySelectorAll('details')].filter((d) => !d.open).length,
        liveTris: [...form.querySelectorAll('.exp-tri')].filter((e) => typeof e.onclick === 'function').length,
        liveDots: [...form.querySelectorAll('.dot')].filter((e) => typeof e.onclick === 'function').length,
        triPointerEvents: [...form.querySelectorAll('.exp-tri')].map((e) => getComputedStyle(e).pointerEvents),
        summaryPointerEvents: [...form.querySelectorAll('summary')].map((e) => getComputedStyle(e).pointerEvents),
        saveBtn: !!document.querySelector('#saveBtn'),
        cancelText: document.querySelector('#cancelBtn').textContent,
        nameReadonly: document.querySelector('#f_name').readOnly,
        promptReadonly: document.querySelector('#f_prompt').readOnly,
        promptValue: document.querySelector('#f_prompt').value,
        nsValue: document.querySelector('#f_ns').value,
        subCount: form.querySelectorAll('.subagent-box').length,
        callNameValue: (form.querySelector('[data-f="call_name"]') || {}).value,
        checkedAtStart: document.querySelector('#f_browser_takeover').checked,
      };
    })()`);
    check("只读标志与视图类别生效", ro.flag === true && ro.viewReadonly && ro.agentId === "run-agent" && ro.viewName === "editor", JSON.stringify({ flag: ro.flag, viewReadonly: ro.viewReadonly, viewName: ro.viewName }));
    check("标题为「编辑「run-agent」」且紧跟灰色「只读模式」", ro.titleText === "编辑「run-agent」 只读模式" && ro.tagText === "只读模式" && ro.tagColor === "rgb(107, 114, 128)", JSON.stringify({ title: ro.titleText, tag: ro.tagText, color: ro.tagColor }));
    check("表单含足够多控件（文本/复选/下拉/文本域）", ro.counts.inputs > 20 && ro.counts.textInputs > 10 && ro.counts.checkboxes > 0 && ro.counts.selects > 0 && ro.counts.textareas > 0, JSON.stringify(ro.counts));
    check("所有文本填写项 readOnly（可选中复制，不是 disabled）", ro.editableText.length === 0 && ro.promptReadonly && ro.nameReadonly, JSON.stringify(ro.editableText));
    check("所有文本域 readOnly", ro.editableTextareas === 0, ro.editableTextareas);
    check("所有复选/单选项 disabled", ro.enabledCheckboxes === 0 && ro.counts.checkboxes > 0, ro.enabledCheckboxes);
    check("所有下拉框 disabled", ro.enabledSelects === 0 && ro.counts.selects > 0, ro.enabledSelects);
    check("表单内所有按钮 disabled", ro.enabledButtons === 0 && ro.counts.buttons > 0, ro.enabledButtons);
    check("折叠内容全部展开", ro.counts.details > 0 && ro.closedDetails === 0, JSON.stringify(ro.counts));
    check("小三角与 MCP 状态点已摘掉点击处理", ro.liveTris === 0 && ro.liveDots === 0 && ro.triPointerEvents.every((v) => v === "none") && ro.summaryPointerEvents.every((v) => v === "none"), JSON.stringify({ liveTris: ro.liveTris, liveDots: ro.liveDots, tri: ro.triPointerEvents.slice(0, 3), summary: ro.summaryPointerEvents.slice(0, 3) }));
    check("只读模式没有保存按钮，底部改为「返回」", ro.saveBtn === false && ro.cancelText === "返回", JSON.stringify({ save: ro.saveBtn, cancel: ro.cancelText }));
    check("子 Agent / 调用名 / 提示词内容仍完整显示", ro.subCount === 2 && ro.callNameValue === "research_helper" && ro.promptValue.includes("主 Agent"), JSON.stringify({ subCount: ro.subCount, callName: ro.callNameValue }));

    await ev(`document.querySelector('.view').scrollTop = 0; document.querySelector('#app').scrollTop = 0;`);
    await sleep(100);
    await shot("_readonly_editor_shot.png");

    /* ---------- 3. 真的试着输入 / 点击 / 开合，都不能改变任何内容 ---------- */
    const nsBefore = ro.nsValue;
    await ev(`(() => { const el = document.querySelector('#f_ns'); el.focus(); el.select(); })()`);
    await page.send("Input.insertText", { text: "HACKED" });
    await sleep(120);
    const nsAfter = await ev(`document.querySelector('#f_ns').value`);
    check("在只读文本框里键入不会改变内容", nsAfter === nsBefore, JSON.stringify({ before: nsBefore, after: nsAfter }));

    const promptBefore = ro.promptValue;
    await ev(`(() => { const el = document.querySelector('#f_prompt'); el.focus(); el.select(); })()`);
    await page.send("Input.insertText", { text: "HACKED-PROMPT" });
    await sleep(120);
    const promptAfter = await ev(`document.querySelector('#f_prompt').value`);
    check("在只读提示词文本域里键入不会改变内容", promptAfter === promptBefore, JSON.stringify({ changed: promptAfter !== promptBefore }));

    let clipGrantErr = "";
    try {
      await page.send("Browser.grantPermissions", {
        origin: baseUrl,
        permissions: ["clipboardReadWrite", "clipboardSanitizedWrite"],
      });
    } catch (e) { clipGrantErr = String(e.message || e); }
    const copyRes = await ev(`(async () => {
      const el = document.querySelector('#f_prompt');
      let prior = null;
      try { prior = await navigator.clipboard.readText(); } catch (err) {}
      el.focus(); el.select();
      const before = el.value;
      let fired = false;
      try { fired = document.execCommand('copy'); } catch (err) {}
      let got = null, readErr = null;
      try { got = await navigator.clipboard.readText(); } catch (err) { readErr = String(err); }
      if (prior !== null) { try { await navigator.clipboard.writeText(prior); } catch (err) {} }
      return { value: before, got, fired, selected: el.selectionEnd - el.selectionStart, readErr };
    })()`);
    const normCopy = (s) => String(s == null ? "" : s).replace(/\r\n/g, "\n");
    check("只读提示词可选中并复制出完整内容", copyRes.selected === copyRes.value.length && normCopy(copyRes.got) === normCopy(copyRes.value), JSON.stringify({ selected: copyRes.selected, valueLen: copyRes.value.length, gotLen: copyRes.got == null ? null : copyRes.got.length, fired: copyRes.fired, readErr: copyRes.readErr, grantErr: clipGrantErr }));

    const chkBefore = await ev(`(() => { const el = document.querySelector('#f_browser_takeover'); el.scrollIntoView({ block: 'center' }); const r = el.getBoundingClientRect(); return { checked: el.checked, x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
    await sleep(100);
    await clickAt(chkBefore.x, chkBefore.y);
    await sleep(120);
    const chkAfterReal = await ev(`document.querySelector('#f_browser_takeover').checked`);
    check("真实鼠标点击复选框不会改变勾选状态", chkAfterReal === chkBefore.checked, JSON.stringify({ before: chkBefore.checked, after: chkAfterReal }));
    const chkAfterLabel = await ev(`(() => { const el = document.querySelector('#f_browser_takeover'); const before = el.checked; el.closest('label').click(); return el.checked === before; })()`);
    check("点击复选项的 label 也不会改变勾选状态", chkAfterLabel === true, chkAfterLabel);
    const radioRes = await ev(`(() => {
      const radios = [...document.querySelectorAll('input[name="pg_conn_mode"]')];
      const before = radios.map((r) => r.checked);
      radios.find((r) => !r.checked).click();
      return { same: radios.every((r, i) => r.checked === before[i]), disabled: radios.every((r) => r.disabled) };
    })()`);
    check("单选（连接方式）点击不会切换", radioRes.same && radioRes.disabled, JSON.stringify(radioRes));

    const detRes = await ev(`(() => {
      const d = document.querySelector('#editorForm details.db-help');
      window.__e2eDet = d;
      const s = d.querySelector('summary');
      s.scrollIntoView({ block: 'center' });
      const r = s.getBoundingClientRect();
      return { open: d.open, x: r.left + r.width / 2, y: r.top + r.height / 2 };
    })()`);
    await sleep(100);
    await clickAt(detRes.x, detRes.y);
    await sleep(120);
    const detAfterReal = await ev(`window.__e2eDet.open`);
    check("真实点击折叠标题后仍保持展开", detRes.open === true && detAfterReal === true, JSON.stringify({ before: detRes.open, after: detAfterReal }));
    const detAfterScript = await ev(`(() => { const d = window.__e2eDet; d.querySelector('summary').click(); return d.open; })()`);
    check("脚本触发折叠标题点击也不能收起", detAfterScript === true, detAfterScript);

    const triRes = await ev(`(() => {
      const tri = document.querySelector('#pgExpTri');
      const block = document.querySelector('#pgGlobalBlock');
      window.__e2eTri = { tri, block };
      const before = { display: block.style.display, open: tri.classList.contains('open') };
      tri.scrollIntoView({ block: 'center' });
      const r = tri.getBoundingClientRect();
      return { before, x: r.left + r.width / 2, y: r.top + r.height / 2 };
    })()`);
    await sleep(100);
    await clickAt(triRes.x, triRes.y);
    await sleep(120);
    const triAfter = await ev(`({ display: window.__e2eTri.block.style.display, open: window.__e2eTri.tri.classList.contains('open') })`);
    check("点击展开说明小三角不会展开/收起", triAfter.display === triRes.before.display && triAfter.open === triRes.before.open, JSON.stringify({ before: triRes.before, after: triAfter }));

    /* ---------- 4. 不做实时检测：会话跑完后只读界面保持只读 ---------- */
    await setSessions([]);
    const polled = await waitFor("sessionSnapshot.sessions.length === 0", 6000);
    check("等待期间全局会话轮询确实拿到了新快照（运行已结束）", polled);
    await sleep(150);
    const afterFinish = await ev(`({
      view: S.view, flag: S.editorReadOnly,
      tag: !!document.querySelector('.readonly-mode-tag'),
      tagText: document.querySelector('.readonly-mode-tag') ? document.querySelector('.readonly-mode-tag').textContent : null,
      saveBtn: !!document.querySelector('#saveBtn'),
      editableTextareas: [...document.querySelectorAll('#editorForm textarea')].filter((t) => !t.readOnly).length,
      editableText: [...document.querySelectorAll('#editorForm input')].filter((i) => !['checkbox','radio'].includes(String(i.type).toLowerCase()) && !i.readOnly).length,
      enabledCheckboxes: [...document.querySelectorAll('#editorForm input')].filter((i) => ['checkbox','radio'].includes(String(i.type).toLowerCase()) && !i.disabled).length,
    })`);
    check("MA 跑完后，已打开的只读界面不会自动变成普通编辑界面", afterFinish.view === "editor" && afterFinish.flag === true && afterFinish.tag && afterFinish.tagText === "只读模式" && afterFinish.saveBtn === false && afterFinish.editableTextareas === 0 && afterFinish.editableText === 0 && afterFinish.enabledCheckboxes === 0, JSON.stringify(afterFinish));

    await ev(`setLang('en')`);
    await waitFor("document.querySelector('.section-title') && document.querySelector('.section-title').textContent.includes('Read-only mode') && document.querySelectorAll('#editorForm input').length > 10");
    const afterFinishEn = await ev(`({
      flag: S.editorReadOnly,
      tag: document.querySelector('.readonly-mode-tag') ? document.querySelector('.readonly-mode-tag').textContent : null,
      saveBtn: !!document.querySelector('#saveBtn'),
      editableTextareas: [...document.querySelectorAll('#editorForm textarea')].filter((t) => !t.readOnly).length,
    })`);
    check("MA 跑完后即使切换语言触发重绘，只读界面仍保持只读", afterFinishEn.flag === true && afterFinishEn.tag === "Read-only mode" && afterFinishEn.saveBtn === false && afterFinishEn.editableTextareas === 0, JSON.stringify(afterFinishEn));
    await ev(`setLang('zh')`);
    await waitFor("document.querySelector('.section-title') && document.querySelector('.section-title').textContent.includes('只读模式') && document.querySelectorAll('#editorForm input').length > 10");

    /* ---------- 5. 回到主界面重新点：此时解锁成普通编辑 ---------- */
    await ev(`document.querySelector('#cancelBtn').click()`);
    check("只读界面「返回」可回到主界面", await waitFor("S.view === 'agents' && document.querySelectorAll('.agent-card').length === 3"));
    await waitFor("document.querySelector('.agent-card[data-id=\"run-agent\"] .agent-card-state').textContent.trim() === ''");
    const afterReturn = await ev(`(() => {
      const c = document.querySelector('.agent-card[data-id="run-agent"]');
      const e = c.querySelector('[data-act="edit"]');
      return { disabled: e.disabled, isLocked: e.classList.contains('is-locked'), aria: e.getAttribute('aria-disabled'), state: c.querySelector('.agent-card-state').textContent.trim(), hideDisabled: c.querySelector('[data-act="hide"]').disabled };
    })()`);
    check("回到主界面后卡片已解锁（编辑/隐藏/删除恢复可用）", afterReturn.disabled === false && !afterReturn.isLocked && afterReturn.aria === null && afterReturn.state === "" && !afterReturn.hideDisabled, JSON.stringify(afterReturn));

    await ev(`document.querySelector('.agent-card[data-id="run-agent"] [data-act="edit"]').click()`);
    await waitFor("S.view === 'editor' && !!document.querySelector('#editorForm') && document.querySelectorAll('#editorForm input').length > 10");
    await sleep(150);
    const normal = await ev(`(() => {
      const form = document.querySelector('#editorForm');
      const inputs = [...form.querySelectorAll('input')];
      const textInputs = inputs.filter((i) => !['checkbox','radio'].includes(String(i.type).toLowerCase()));
      return {
        flag: S.editorReadOnly,
        tag: !!document.querySelector('.readonly-mode-tag'),
        saveBtn: !!document.querySelector('#saveBtn'),
        cancelText: document.querySelector('#cancelBtn').textContent,
        editableText: textInputs.filter((i) => !i.readOnly && !i.disabled).length,
        editableTextareas: [...form.querySelectorAll('textarea')].filter((t) => !t.readOnly).length,
        enabledCheckboxes: inputs.filter((i) => ['checkbox','radio'].includes(String(i.type).toLowerCase()) && !i.disabled).length,
        enabledSelects: [...form.querySelectorAll('select')].filter((s) => !s.disabled).length,
        enabledButtons: [...form.querySelectorAll('button')].filter((b) => !b.disabled).length,
        detailsOpen: [...form.querySelectorAll('details')].filter((d) => d.open).length,
      };
    })()`);
    check("重新点击后进入的是普通编辑界面（无只读标记、可改、有保存）", normal.flag === false && normal.tag === false && normal.saveBtn && normal.cancelText === "取消" && normal.editableText > 0 && normal.editableTextareas > 0 && normal.enabledCheckboxes > 0 && normal.enabledSelects > 0 && normal.enabledButtons > 0, JSON.stringify(normal));

    /* ---------- 6. 主界面原地状态同步：锁 → 解锁 → 锁 都要同时更新编辑/隐藏/删除 ---------- */
    await ev(`document.querySelector('#cancelBtn').click()`);
    await waitFor("S.view === 'agents' && document.querySelectorAll('.agent-card').length === 3");
    await setSessions([sessionOf("run-agent", "running")]);
    await ev("refreshSessions()");
    await waitFor("document.querySelector('.agent-card[data-id=\"run-agent\"] [data-act=\"edit\"]').classList.contains('is-locked')");
    const lockedAgain = await ev(`(() => { const c = document.querySelector('.agent-card[data-id="run-agent"]'); const e = c.querySelector('[data-act="edit"]'); return { locked: e.classList.contains('is-locked'), disabled: e.disabled, hide: c.querySelector('[data-act="hide"]').disabled, del: c.querySelector('[data-act="del"]').disabled }; })()`);
    check("轮询原地同步：会话重新运行后编辑可点且置灰、隐藏/删除禁用", lockedAgain.locked && lockedAgain.disabled === false && lockedAgain.hide && lockedAgain.del, JSON.stringify(lockedAgain));
    await setSessions([]);
    await ev("refreshSessions()");
    await waitFor("!document.querySelector('.agent-card[data-id=\"run-agent\"] [data-act=\"edit\"]').classList.contains('is-locked')");
    const unlockedAgain = await ev(`(() => { const c = document.querySelector('.agent-card[data-id="run-agent"]'); const e = c.querySelector('[data-act="edit"]'); return { locked: e.classList.contains('is-locked'), disabled: e.disabled, hide: c.querySelector('[data-act="hide"]').disabled, title: e.getAttribute('title') }; })()`);
    check("轮询原地同步：见证后解锁并恢复普通编辑按钮", !unlockedAgain.locked && !unlockedAgain.disabled && !unlockedAgain.hide && unlockedAgain.title === null, JSON.stringify(unlockedAgain));

    /* ---------- 7. 英文与「任务完成」待验收卡片 ---------- */
    await setSessions([sessionOf("done-agent", "completed")]);
    await ev("refreshSessions()");
    await waitFor("document.querySelector('.agent-card[data-id=\"done-agent\"] [data-act=\"edit\"]').classList.contains('is-locked')");
    await ev(`document.querySelector('.agent-card[data-id="done-agent"] [data-act="edit"]').click()`);
    await waitFor("S.view === 'editor' && !!document.querySelector('#editorForm') && document.querySelectorAll('#editorForm input').length > 10");
    await sleep(120);
    const doneRo = await ev(`({ flag: S.editorReadOnly, tag: !!document.querySelector('.readonly-mode-tag'), agentId: S.agentId })`);
    check("任务完成但未验收卡片同样以只读方式可查看", doneRo.flag === true && doneRo.tag === true && doneRo.agentId === "done-agent", JSON.stringify(doneRo));

    await ev(`setLang('en')`);
    await waitFor("document.querySelector('.section-title') && document.querySelector('.section-title').textContent.includes('Read-only mode') && document.querySelectorAll('#editorForm input').length > 10");
    const en = await ev(`({ title: document.querySelector('.section-title').textContent.trim(), tag: document.querySelector('.readonly-mode-tag') ? document.querySelector('.readonly-mode-tag').textContent : null, flag: S.editorReadOnly, editable: [...document.querySelectorAll('#editorForm textarea')].filter((t) => !t.readOnly).length })`);
    check("英文界面下只读标签与锁定仍生效（切换语言重新渲染也不丢状态）", en.title.includes("Read-only mode") && en.tag === "Read-only mode" && en.flag === true && en.editable === 0, JSON.stringify(en));
    await ev(`setLang('zh')`);
    await waitFor("document.querySelector('.section-title') && document.querySelector('.section-title').textContent.includes('只读模式')");

    const errors = await ev("window.__e2eErrors || []");
    check("页面无未捕获错误", errors.length === 0 && exceptions.length === 0, JSON.stringify({ errors, exceptions: exceptions.slice(0, 3) }));

    /* ---------- 8. Lite 入口同一套脚本的冒烟 ---------- */
    await setSessions([sessionOf("run-agent", "running")]);
    await page.send("Page.navigate", { url: baseUrl + "/lite/index.html" });
    await waitFor("document.readyState === 'complete' && document.querySelectorAll('.agent-card').length === 3");
    await waitFor("!!document.querySelector('.agent-card[data-id=\"run-agent\"] .thread-run-state.running')");
    const liteCard = await ev(`(() => { const b = document.querySelector('.agent-card[data-id="run-agent"] [data-act="edit"]'); return { disabled: b.disabled, locked: b.classList.contains('is-locked') }; })()`);
    check("Lite：锁定卡片编辑同样可点", liteCard.disabled === false && liteCard.locked, JSON.stringify(liteCard));
    await ev(`document.querySelector('.agent-card[data-id="run-agent"] [data-act="edit"]').click()`);
    await waitFor("S.view === 'editor' && !!document.querySelector('#editorForm') && document.querySelectorAll('#editorForm input').length > 10");
    await sleep(150);
    const liteRo = await ev(`(() => {
      const form = document.querySelector('#editorForm');
      const inputs = [...form.querySelectorAll('input')];
      const textInputs = inputs.filter((i) => !['checkbox','radio'].includes(String(i.type).toLowerCase()));
      const nsField = document.querySelector('#f_ns').closest('.field');
      return {
        flag: S.editorReadOnly,
        title: document.querySelector('.section-title').textContent.trim(),
        editableText: textInputs.filter((i) => !i.readOnly).length,
        editableTextareas: [...form.querySelectorAll('textarea')].filter((t) => !t.readOnly).length,
        enabledCheckboxes: inputs.filter((i) => ['checkbox','radio'].includes(String(i.type).toLowerCase()) && !i.disabled).length,
        enabledSelects: [...form.querySelectorAll('select')].filter((s) => !s.disabled).length,
        saveBtn: !!document.querySelector('#saveBtn'),
        nsHiddenByLite: nsField ? nsField.style.display === "none" : false,
      };
    })()`);
    check("Lite：只读编辑器同样锁定全部控件且标题有只读模式", liteRo.flag === true && liteRo.title === "编辑「run-agent」 只读模式" && liteRo.editableText === 0 && liteRo.editableTextareas === 0 && liteRo.enabledCheckboxes === 0 && liteRo.enabledSelects === 0 && liteRo.saveBtn === false && liteRo.nsHiddenByLite === true, JSON.stringify(liteRo));
    const liteErrors = await ev("window.__e2eErrors || []");
    check("Lite：页面无未捕获错误", liteErrors.length === 0, JSON.stringify(liteErrors));

    console.log(`通过 ${pass.length} 项，失败 ${fail.length} 项`);
    pass.forEach((x) => console.log("  [PASS] " + x));
    fail.forEach((x) => console.log("  [FAIL] " + x));
    if (fail.length) process.exitCode = 1;
  } catch (e) {
    console.error("HARNESS FAILED:", e && e.stack || e);
    console.error("CHROME STDERR TAIL:", chromeErr.slice(-1500));
    process.exitCode = 1;
  } finally {
    try { page && page.close(); } catch (e) { /* ignore */ }
    try { chrome.kill(); } catch (e) { /* ignore */ }
    await sleep(300);
    try { execFileSync("taskkill", ["/PID", String(chrome.pid), "/T", "/F"], { stdio: "ignore" }); } catch (e) { /* already gone */ }
    try { server.close(); } catch (e) { /* ignore */ }
    await sleep(300);
    try { fs.rmSync(profile, { recursive: true, force: true, maxRetries: 8, retryDelay: 200 }); }
    catch (e) { console.error("清理临时 Chrome profile 失败（仅临时目录）:", profile, e.message); }
  }
})().catch((e) => { console.error(e && e.stack || e); process.exitCode = 1; });
