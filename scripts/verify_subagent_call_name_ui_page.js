/* 由 verify_subagent_call_name_ui.js 注入到离线静态入口页，用真实 CSS/真实脚本验证表单。 */
(async () => {
  const out = { pass: [], fail: [], errors: [] };
  const check = (name, ok, extra) => {
    (ok ? out.pass : out.fail).push(name + (ok || extra == null ? "" : " | " + String(extra).slice(0, 600)));
  };
  window.addEventListener("error", (e) => out.errors.push(String(e.message || e.error || "error")));
  window.addEventListener("unhandledrejection", (e) => out.errors.push(String(e.reason || "rejection")));
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  try {
    await sleep(900);
    if (typeof subAgentBox !== "function" || typeof validateSubagentForm !== "function") {
      throw new Error("页面脚本或编辑器表单未加载");
    }
    let form = document.getElementById("editorForm");
    if (!form) {
      form = document.createElement("div");
      form.id = "editorForm";
      document.getElementById("app").appendChild(form);
    }
    const boxes = () => Array.from(form.querySelectorAll(".subagent-box"));
    const field = (box, name) => box.querySelector(`[data-f="${name}"]`);
    const addBox = (s, canEdit = true) => {
      const box = subAgentBox(s, Date.now() + Math.random(), canEdit);
      form.appendChild(box);
      return box;
    };
    const blur = (el) => { el.focus(); el.blur(); };

    form.innerHTML = "";
    const b1 = addBox(null);
    const n1 = field(b1, "name");
    const c1 = field(b1, "call_name");
    const col1 = field(b1, "call_name_col");
    check("空名称初始不显示调用名", col1.hidden === true);

    n1.value = "研究助手";
    n1.dispatchEvent(new Event("input", { bubbles: true }));
    check("输入过程中不提前显示调用名", col1.hidden === true);
    blur(n1);
    check("名称失焦后出现调用名", col1.hidden === false && b1.querySelector(".sub-name-row").classList.contains("has-call"));
    check("调用名紧跟在名称右侧的布局列", col1.previousElementSibling && col1.previousElementSibling.contains(n1));
    const nameRect = b1.querySelector(".sub-name-col").getBoundingClientRect();
    const callRect = col1.getBoundingClientRect();
    check("真实 CSS 下调用名与名称左右并排且顶部对齐", callRect.left >= nameRect.right - 1 && Math.abs(callRect.top - nameRect.top) < 2, JSON.stringify({ nameRight: nameRect.right, callLeft: callRect.left, nameTop: nameRect.top, callTop: callRect.top }));
    const missingCallError = field(b1, "call_name_error");
    check("名称失焦后提示必填调用名", missingCallError.hidden === false && missingCallError.textContent.includes("请填写调用名"), missingCallError.textContent);
    const hint = b1.querySelector(".sub-call-col .sub-call-hint");
    check("灰色提示解释字符与首字符、64 上限", !!hint && hint.textContent.includes("英文字母") && hint.textContent.includes("下划线") && hint.textContent.includes("64"), hint && hint.textContent);
    const tip = b1.querySelector(".sub-call-col .info-icon .tip");
    check("tooltip 用人话解释名称与调用名并给例子", !!tip && tip.textContent.includes("可以写中文") && tip.textContent.includes("research_agent") && tip.textContent.includes("最多 64"), tip && tip.textContent);

    c1.value = "research_agent";
    blur(c1);
    check("合法调用名通过", validateSubagentForm(true).ok === true, validateSubagentForm(true).firstMessage);

    const b2 = addBox(null);
    const n2 = field(b2, "name");
    n2.value = "research_agent";
    blur(n2);
    let result = validateSubagentForm(true);
    const nameErr2 = field(b2, "name_error");
    const callErr1 = field(b1, "call_name_error");
    check("合规名称与别人的调用名重名被拦截", result.ok === false);
    check("冲突的名称旁显示互斥池错误且不展开调用名", nameErr2.hidden === false && nameErr2.textContent.includes("互斥池") && field(b2, "call_name_col").hidden === true, nameErr2.textContent);
    check("冲突的调用名旁也标错", callErr1.hidden === false && callErr1.textContent.includes("互斥池"), callErr1.textContent);

    n2.value = "writer";
    blur(n2);
    check("改名后冲突消失", validateSubagentForm(true).ok === true, validateSubagentForm(true).firstMessage);
    check("合法名称不保留调用名输入值", field(b2, "call_name").value === "");

    n1.value = "read_file";
    blur(n1);
    const reservedErr = field(b1, "name_error");
    check("合规格式的保留字不能做子 Agent 名称", validateSubagentForm(true).ok === false && reservedErr.hidden === false && reservedErr.textContent.includes("保留工具名"), reservedErr.textContent);
    check("保留字名称不显示调用名救场", col1.hidden === true && c1.value === "");

    n1.value = "研究助手";
    blur(n1);
    check("名称改成不合规后重新要求调用名", col1.hidden === false && c1.value === "" && validateSubagentForm(true).ok === false);
    c1.value = "1bad";
    blur(c1);
    const badCallErr = field(b1, "call_name_error");
    check("不合规调用名被拦截并给出规范", validateSubagentForm(true).ok === false && badCallErr.hidden === false && badCallErr.textContent.includes("开头") && badCallErr.textContent.includes("64"), badCallErr.textContent);

    window.__subagentApiCalls = [];
    window.__subagentToasts = [];
    const oldApi = window.api;
    const oldToast = window.toast;
    window.api = (...args) => { window.__subagentApiCalls.push(args); return oldApi(...args); };
    window.toast = (msg, err) => { window.__subagentToasts.push({ msg, err }); };
    await saveConfig({}, true, false);
    check("有未通过项时点击保存不发保存请求", window.__subagentApiCalls.length === 0, JSON.stringify(window.__subagentApiCalls));
    check("保存拦截给出第一条可读错误", window.__subagentToasts.some((item) => item.err && /调用名/.test(item.msg)), JSON.stringify(window.__subagentToasts));

    c1.value = "research_agent";
    blur(c1);
    check("修正调用名后全部通过", validateSubagentForm(true).ok === true, validateSubagentForm(true).firstMessage);
    const collectedInvalid = collectSubAgent(b1);
    const collectedValid = collectSubAgent(b2);
    check("需别名时提交 call_name", collectedInvalid.call_name === "research_agent" && collectedInvalid.name === "研究助手", JSON.stringify(collectedInvalid));
    check("合规名称不提交 call_name", Object.prototype.hasOwnProperty.call(collectedValid, "call_name") === false && collectedValid.name === "writer", JSON.stringify(collectedValid));

    // 已保存配置：调用名沿用与名称相同的只读锁定。
    form.innerHTML = "";
    const existingB1 = addBox(collectedInvalid, false);
    const existingB2 = addBox(collectedValid, false);
    check("已有中文名配置仍显示只读调用名", field(existingB1, "call_name_col").hidden === false && field(existingB1, "call_name").readOnly === true && field(existingB1, "call_name").value === "research_agent");
    check("已有名称和调用名都锁定", field(existingB1, "name").readOnly === true && field(existingB1, "call_name").readOnly === true);
    check("已有合规名称不显示调用名", field(existingB2, "call_name_col").hidden === true);
    check("载入已保存配置可通过校验", validateSubagentForm(true).ok === true, validateSubagentForm(true).firstMessage);
  } catch (e) {
    out.errors.push("TEST_THROW: " + String(e && e.stack || e));
  }
  const pre = document.createElement("pre");
  pre.id = "subagent-ui-test-result";
  pre.textContent = JSON.stringify(out);
  document.body.appendChild(pre);
})();
