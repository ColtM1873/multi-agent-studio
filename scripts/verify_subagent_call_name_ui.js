/* 离线 UI 验证：真实 app 静态脚本 + 真实 CSS + 无头 Chrome，不启动应用后端、不读真实配置。
 * 运行：node scripts/verify_subagent_call_name_ui.js
 */
"use strict";

const fs = require("fs");
const http = require("http");
const os = require("os");
const path = require("path");
const { execFileSync, spawn } = require("child_process");

const ROOT = path.resolve(__dirname, "..");
const STATIC = path.join(ROOT, "app", "static");
const CHROME = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
const PY = path.join(ROOT, "venv", "Scripts", "python.exe");

function defaultConfig() {
  const raw = execFileSync(
    PY,
    ["-c", "import json; from app.config.store import build_default_config; print(json.dumps(build_default_config().model_dump()))"],
    { cwd: ROOT, encoding: "utf8" }
  );
  return JSON.parse(raw.trim().split(/\r?\n/).pop());
}

const DEFAULT_CONFIG = JSON.stringify(defaultConfig());
const PAGE_TEST = fs.readFileSync(path.join(__dirname, "verify_subagent_call_name_ui_page.js"), "utf8");
const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
};

function serve(port) {
  return http.createServer((req, res) => {
    const url = new URL(req.url, `http://127.0.0.1:${port}`);
    const send = (status, body, type = "application/json; charset=utf-8") => {
      res.writeHead(status, { "Content-Type": type, "Cache-Control": "no-store" });
      res.end(body);
    };
    if (url.pathname === "/__ui_test.html") {
      const html = fs.readFileSync(path.join(STATIC, "index.html"), "utf8")
        .replace("</body>", '<script src="/__ui_test.js"></script></body>');
      return send(200, html, MIME[".html"]);
    }
    if (url.pathname === "/__ui_test.js") {
      return send(200, PAGE_TEST, MIME[".js"]);
    }
    if (url.pathname === "/api/ui-prefs.js") {
      return send(200, "window.__UI_PREFS = {};", MIME[".js"]);
    }
    if (url.pathname === "/api/default") {
      return send(200, req.method === "GET" ? DEFAULT_CONFIG : '{"ok":true}');
    }
    if (url.pathname.startsWith("/api/")) {
      let body = {};
      if (url.pathname === "/api/agents") body = [];
      else if (url.pathname === "/api/sessions") body = { sessions: [], counts: { running: 0, completed: 0 } };
      else if (url.pathname === "/api/settings") body = {};
      else if (url.pathname === "/api/download-status") body = { current: null };
      else if (url.pathname === "/api/store-migrations") body = { sources: [], prompted: true };
      else if (url.pathname === "/api/deleted-agents") body = [];
      else if (url.pathname === "/api/browser/occupied") {
        body = { has_abandoned: false, occupied_agent: {}, occupied_session: [], abandoned_colours: [] };
      } else if (url.pathname === "/api/ui-prefs") body = req.method === "GET" ? { prefs: {} } : { ok: true };
      res.writeHead(200, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
      return res.end(JSON.stringify(body));
    }
    if (url.pathname.startsWith("/static/")) {
      let rel;
      try { rel = decodeURIComponent(url.pathname.slice("/static/".length)); }
      catch { return send(400, "bad path", "text/plain"); }
      const file = path.resolve(STATIC, rel);
      if (!file.startsWith(STATIC + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
        return send(404, "not found", "text/plain");
      }
      return send(200, fs.readFileSync(file), MIME[path.extname(file).toLowerCase()] || "application/octet-stream");
    }
    return send(404, "not found", "text/plain");
  });
}

(async () => {
  if (!fs.existsSync(CHROME)) throw new Error("找不到 Chrome：" + CHROME);
  const server = serve(0);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port;
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "ma-subagent-ui-"));
  try {
    const args = [
      "--headless=new", "--disable-gpu", "--no-sandbox", "--no-first-run",
      "--no-default-browser-check", "--disable-background-networking",
      "--hide-scrollbars", "--window-size=1280,1000",
      "--virtual-time-budget=6000", `--user-data-dir=${profile}`,
      "--dump-dom", `http://127.0.0.1:${port}/__ui_test.html`,
    ];
    const child = spawn(CHROME, args, { stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => { stdout += chunk; });
    child.stderr.on("data", (chunk) => { stderr += chunk; });
    const status = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        try { child.kill(); } catch (e) { /* ignore */ }
        reject(new Error("无头 Chrome 超时（45s）"));
      }, 45000);
      child.once("error", (err) => { clearTimeout(timer); reject(err); });
      child.once("close", (code) => { clearTimeout(timer); resolve(code); });
    });
    const dom = stdout;
    const match = dom.match(/<pre id="subagent-ui-test-result">([\s\S]*?)<\/pre>/);
    if (!match) {
      console.error("未找到 UI 测试结果。Chrome 退出码:", status);
      console.error(stderr.slice(-2000));
      console.error(dom.slice(-1000));
      process.exitCode = 1;
      return;
    }
    const result = JSON.parse(match[1]);
    console.log(`UI 通过 ${result.pass.length} 项，失败 ${result.fail.length} 项`);
    result.fail.forEach((x) => console.log("  [FAIL] " + x));
    if (result.errors.length) {
      console.log("页面错误：");
      result.errors.forEach((x) => console.log("  " + x));
    }
    if (result.fail.length || result.errors.length) process.exitCode = 1;
    else console.log("[OK] " + result.pass.join("\n     "));
  } finally {
    server.close();
    try { fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); }
    catch (e) { console.error("清理临时 Chrome profile 失败（仅临时目录）:", profile, e.message); }
  }
})().catch((e) => { console.error(e && e.stack || e); process.exitCode = 1; });
