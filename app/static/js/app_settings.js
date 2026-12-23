/* app_settings.js — ID147 P6b
 * 从 app/static/js/app.js（基线 41111a4）原样抽出：系统/全局/进阶/外观等设置弹窗。
 * 原行范围：5969–6582、6913–8774
 */

"use strict";

async function openSettings() {
  let s;
  try { s = await getSettings(); } catch (e) { toast(e.message, true); return; }
  const isPdfExport = s.export_pdf_instead_of_html === true;
  const mask = document.createElement("div");
  mask.className = "modal-mask";
  mask.innerHTML = `
    <div class="modal settings-modal" data-modal-key="settings">
      <h3>⚙️ ${t("系统设置")}</h3>
      <div class="settings-cols">
      <div class="switch-row">
        <span class="sw-label">${t("修改未保存时提醒")} <i class="info-icon">!<span class="tip">${t("编辑 multi-agent 配置时，若做了改动但未保存就离开，弹窗确认。")}</span></i></span>
        <label class="toggle"><input type="checkbox" id="set_warn" ${s.warn_unsaved_changes ? "checked" : ""}><span class="track"></span></label>
      </div>
      <div class="switch-row">
        <span class="sw-label">${t("显示输入示例（灰色占位字）")} <i class="info-icon">!<span class="tip">${t("新建 / 编辑 multi-agent 时，空输入框显示灰色示例文字，帮助快速上手。")}</span></i></span>
        <label class="toggle"><input type="checkbox" id="set_ph" ${s.show_placeholders ? "checked" : ""}><span class="track"></span></label>
      </div>
      <div class="settings-group">
        <div class="switch-row">
          <span class="sw-label">${t("记忆吸附")} <i class="info-icon">!<span class="tip">${t("开启后，主 agent 收到用户消息时会先从记忆库语义检索 N 条相关记忆，附在用户消息里一起传入。此设置影响图编译，进入某个 multi-agent 后不可改动，需退回主界面。")}</span></i></span>
          <label class="toggle"><input type="checkbox" id="set_mem" ${s.memory_attach ? "checked" : ""}><span class="track"></span></label>
        </div>
        <div class="switch-row">
          <span class="sw-label">${t("吸附记忆条数")}</span>
          <input type="number" id="set_memnum" value="${s.num_memories_attached}" min="1" max="20" ${s.memory_attach ? "" : "disabled"}>
        </div>
      </div>
      <div class="switch-row">
        <span class="sw-label">${t("回复完成提示音")} <i class="info-icon">!<span class="tip">${t("agent 回复完成时播放的提示音，切换即试听。")}</span></i></span>
        <select id="set_sound">
          <option value="none" ${s.notification_sound === "none" ? "selected" : ""}>${t("无")}</option>
          <option value="ber" ${s.notification_sound === "ber" ? "selected" : ""}>${t("ber（下滑音）")}</option>
          <option value="ding" ${s.notification_sound === "ding" ? "selected" : ""}>${t("ding（清脆单音）")}</option>
          <option value="chime" ${s.notification_sound === "chime" ? "selected" : ""}>${t("chime（双音上行）")}</option>
        </select>
      </div>
      <div class="switch-row">
        <span class="sw-label">${t("发送键")} <i class="info-icon">!<span class="tip">${t("聊天输入框里，按该键发送消息。")}</span></i></span>
        <select id="set_send">
          <option value="enter" ${s.send_key === "enter" ? "selected" : ""}>Enter</option>
          <option value="shift_enter" ${s.send_key === "shift_enter" ? "selected" : ""}>Shift + Enter</option>
          <option value="ctrl_enter" ${s.send_key === "ctrl_enter" ? "selected" : ""}>Ctrl + Enter</option>
          <option value="mouse_only" ${s.send_key === "mouse_only" ? "selected" : ""}>${t("仅鼠标（Enter 只换行）")}</option>
        </select>
      </div>
      <div class="switch-row">
        <span class="sw-label">${t("换行键")} <i class="info-icon">!<span class="tip">${t("除发送键外，其余 Enter 组合均换行。")}</span></i></span>
        <select id="set_newline">
          <option value="enter" ${s.newline_key === "enter" ? "selected" : ""}>Enter</option>
          <option value="shift_enter" ${s.newline_key === "shift_enter" ? "selected" : ""}>Shift + Enter</option>
          <option value="ctrl_enter" ${s.newline_key === "ctrl_enter" ? "selected" : ""}>Ctrl + Enter</option>
        </select>
      </div>
      <div class="switch-row">
        <span class="sw-label">${t("发送消息后自动跟随最新输出")} <i class="info-icon">!<span class="tip">${t("发送新消息后，聊天区自动下滑到最新消息并跟随流式输出；鼠标上滑即可停止跟随，方便回看历史，不会像图钉那样锁死。")}</span></i></span>
        <label class="toggle"><input type="checkbox" id="set_autoscroll" ${s.auto_scroll_on_send !== false ? "checked" : ""}><span class="track"></span></label>
      </div>
      <div class="switch-row">
        <span class="sw-label">${t("显示浏览器接管说明弹窗")} <i class="info-icon">!<span class="tip">${t("每次打开浏览器时，弹窗说明红色浮动按钮（停止/继续）的作用。关闭后不再弹出。")}</span></i></span>
        <label class="toggle"><input type="checkbox" id="set_browser_popup" ${s.browser_takeover_intro_popup !== false ? "checked" : ""}><span class="track"></span></label>
      </div>
      <div class="switch-row">
        <span class="sw-label">${t("显示浏览器暂停悬浮球")} <i class="info-icon">!<span class="tip">${t("开启后，浏览器接管期间屏幕上会显示一个始终置顶的「暂停 / 继续」悬浮球（默认在右上角，可拖动；用于随时叫停 Agent 的浏览器操作）；关闭后不再显示，避免遮挡视线或在前台操作时误点到暂停。悬浮球本质是一个刹车：关闭它等于选择继续，因此关闭时会自动把所有会话切换为「继续」状态。默认开启。")}</span></i></span>
        <label class="toggle"><input type="checkbox" id="set_stop_ball" ${s.show_browser_stop_ball !== false ? "checked" : ""}><span class="track"></span></label>
      </div>
      <div class="settings-group">
        <div class="switch-row">
          <span class="sw-label">${t("默认总结百分比")} <i class="info-icon">!<span class="tip">${t("全量总结时，提示模型把历史压缩到的目标比例（占历史 token 的百分比）。默认与推荐 20%（即五分之一），数值越小越省 token。")}</span></i></span>
          <span class="sw-inline"><input type="number" id="set_summary_pct" min="1" max="100" value="${s.summary_token_percent ?? 20}"><span class="pct-suffix">%</span></span>
        </div>
        <div class="switch-row">
          <span class="sw-label">${t("主动总结时手动设置总结百分比")} <i class="info-icon">!<span class="tip">${t("开启后，点击「主动全量总结」会先弹出百分比设置框，可为本次总结单独指定压缩比例；关闭时直接使用上面的默认总结百分比。")}</span></i></span>
          <label class="toggle"><input type="checkbox" id="set_summary_custom" ${s.proactive_summary_custom_percent ? "checked" : ""}><span class="track"></span></label>
        </div>
      </div>
      <div class="settings-group">
        <div class="switch-row">
          <span class="sw-label">${t("裸公式识别")} <i class="info-icon">!<span class="tip">${t("模型偶尔不带 $ 或 \\( 分隔符直接输出公式（如 s_{t+1}=f(s_t,a_t)）。开启后自动识别并渲染，适合科研 / 数理场景；日常场景建议关闭，以免误判普通文本。")}</span></i></span>
          <label class="toggle"><input type="checkbox" id="set_baremath" ${s.bare_math_detect ? "checked" : ""}><span class="track"></span></label>
        </div>
        <div class="switch-row">
          <span class="sw-label">${t("激进公式渲染")} <i class="info-icon">!<span class="tip">${t("在「裸公式识别」基础上更激进：支持单字符上下标（如 V_φ、V^π）、希腊字母与数学符号，并会把「看起来是公式」的代码块 / 行内代码也渲染成公式。适合数理场景，可能误判普通文本或代码，建议按需开启。")}</span></i></span>
          <label class="toggle"><input type="checkbox" id="set_aggressive_math" ${s.aggressive_math_detect ? "checked" : ""}><span class="track"></span></label>
        </div>
        <div class="switch-row">
          <span class="sw-label">${t("渲染用户消息中的公式")} <i class="info-icon">!<span class="tip">${t("开启后，你发送的消息（流式回显与历史浏览）里的公式也会按上面的「裸公式识别 / 激进公式渲染」设置渲染，「消息目录」里的用户消息同步显示渲染效果；消息发送框内始终不渲染。默认开启。")}</span></i></span>
          <label class="toggle"><input type="checkbox" id="set_user_msg_math" ${s.render_user_message_math !== false ? "checked" : ""}><span class="track"></span></label>
        </div>
      </div>
      <div class="settings-group">
        <div class="switch-row">
          <span class="sw-label"><span id="setExportHtmlTitle">🖨 ${isPdfExport ? t("转换 PDF") : t("转换 HTML")}</span> <i class="info-icon">!<span class="tip" id="setExportHtmlTip">${isPdfExport ? t("开启后，浏览历史时每条助手回复下方会出现「转换 PDF」按钮，可将该回复转成可打印的 PDF 文件。") : t("开启后，浏览历史时每条助手回复下方会出现「转换 HTML」按钮，可将该回复转成可打印的 HTML 文件。")}</span></i></span>
          <label class="toggle"><input type="checkbox" id="set_export_html" ${s.export_html ? "checked" : ""}><span class="track"></span></label>
        </div>
        <div id="exportHtmlFields" style="${(s.export_html || s.export_chain_html !== false) ? "" : "display:none;"}">
          <div class="switch-row">
            <span class="sw-label"><span id="setExportPathTitle">${isPdfExport ? t("PDF输出路径") : t("HTML 输出路径")}</span> <i class="info-icon">!<span class="tip" id="setExportPathTip">${isPdfExport ? t("生成 PDF 文件的输出目录（绝对路径）。") : t("生成 HTML 文件的输出目录（绝对路径）。")}</span></i></span>
            <input type="text" id="set_export_html_path" value="${esc(s.export_html_path || "")}" placeholder="例如 C:\\Agent_WorkPlace\\html">
          </div>
        </div>
        <div class="switch-row">
          <span class="sw-label">📄 ${t("显示转换本地md按钮")} <i class="info-icon">!<span class="tip" id="setLocalMdConvertTip">${isPdfExport ? t("开启后，会话页「编辑会话常用prompt」左侧会出现「将本地md转换为PDF」按钮：点它可从本机选择一个 .md 文件，用上面的「PDF转换配置表」把它转成可打印 PDF，并保存在该 md 文件同目录下（同名 .pdf；已存在时另存为带时间戳的文件）。") : t("开启后，会话页「编辑会话常用prompt」左侧会出现「将本地md转换为HTML」按钮：点它可从本机选择一个 .md 文件，用上面的「HTML 转换配置表」把它转成可打印 HTML，并保存在该 md 文件同目录下（同名 .html；已存在时另存为带时间戳的文件）。")}</span></i></span>
          <label class="toggle"><input type="checkbox" id="set_local_md_convert" ${s.show_local_md_convert_button !== false ? "checked" : ""}><span class="track"></span></label>
        </div>
        <div class="switch-row">
          <span class="sw-label">📄 ${t("导出PDF而非HTML")} <i class="info-icon">!<span class="tip">${t("开启后，三个导出/转换入口仍使用现有的输出路径与转换配置表（原 config 项与已存的值都不变），但实际改为生成 PDF，相关界面文案也同步显示为 PDF；关闭后恢复导出 HTML。切换开关不会改动已保存的路径与配置表。")}</span></i></span>
          <label class="toggle"><input type="checkbox" id="set_export_pdf_instead" ${isPdfExport ? "checked" : ""}><span class="track"></span></label>
        </div>
      </div>
      <div class="settings-group">
        <div class="switch-row">
          <span class="sw-label">📄 ${t("导出 md 文件")} <i class="info-icon">!<span class="tip">${t("开启后，浏览历史时每条助手回复下方会出现「导出 md 文件」按钮，可将该回复保存为 Markdown 文件。")}</span></i></span>
          <label class="toggle"><input type="checkbox" id="set_export_md" ${s.export_md ? "checked" : ""}><span class="track"></span></label>
        </div>
        <div id="exportMdFields" style="${s.export_md ? "" : "display:none;"}">
          <div class="switch-row">
            <span class="sw-label">${t("md 输出路径")} <i class="info-icon">!<span class="tip">${t("生成 md 文件的输出目录（绝对路径）。")}</span></i></span>
            <input type="text" id="set_export_md_path" value="${esc(s.export_md_path || "")}" placeholder="例如 C:\\Agent_WorkPlace\\md">
          </div>
        </div>
      </div>
      <div class="settings-group">
        <div class="switch-row">
          <span class="sw-label">📤 ${t("开启导出对话功能")} <i class="info-icon">!<span class="tip">${t("开启后，会话选择页底部会出现「导出会话」按钮，可把选中的会话连同所属 multi-agent 配置一起打包导出；主界面也会出现「导入会话」按钮。")}</span></i></span>
          <label class="toggle"><input type="checkbox" id="set_export_session" ${s.export_session_enabled !== false ? "checked" : ""}><span class="track"></span></label>
        </div>
        <div id="exportSessionFields" style="${s.export_session_enabled !== false ? "" : "display:none;"}">
          <div class="switch-row">
            <span class="sw-label">🔐 ${t("导出会话加密")} <i class="info-icon">!<span class="tip">${t("导出的会话会包含该 multi-agent 配置里的模型调用 API key（以及子 agent 的 key、MCP 鉴权头等敏感内容）。若导出文件会离开本机，建议开启加密；开启后导入时必须输入同一个密码。")}</span></i></span>
            <label class="toggle"><input type="checkbox" id="set_export_session_encrypt" ${s.export_session_encrypt ? "checked" : ""}><span class="track"></span></label>
          </div>
          <div id="exportSessionPwFields" style="${s.export_session_encrypt ? "" : "display:none;"}">
            <div class="switch-row">
              <span class="sw-label">${t("配置导出会话加密密码")} <i class="info-icon">!<span class="tip">${t("密码少于 10 个字符时，程序会自动在密码前面补上固定的长前缀再用于加密；导入时输入同样的原始密码即可，不需要自己加前缀。")}</span></i></span>
              <span class="sw-inline">
                <span class="muted" id="set_export_session_pw_state"></span>
                <button class="btn small" id="set_export_session_pw" type="button">${t("配置密码")}</button>
              </span>
            </div>
          </div>
        </div>
      </div>
      <div class="settings-group">
        <div class="switch-row">
          <span class="sw-label">✏️ ${t("开启编辑模式")} <i class="info-icon">!<span class="tip">${t("开启后，会话界面右上角会出现「进入编辑模式」按钮，可编辑历史消息。")}</span></i></span>
          <label class="toggle"><input type="checkbox" id="set_edit_enabled" ${s.edit_mode_enabled !== false ? "checked" : ""}><span class="track"></span></label>
        </div>
        <div id="editFields" style="${s.edit_mode_enabled !== false ? "" : "display:none;"}">
          <div class="switch-row">
            <span class="sw-label">🕰 ${t("历史消息任意时间可编辑")} <i class="info-icon">!<span class="tip">${t("开启后，无论多久远的历史消息都能进入编辑模式编辑；关闭时只编辑最近一轮对话。")}</span></i></span>
            <label class="toggle"><input type="checkbox" id="set_edit_any" ${s.edit_any_history ? "checked" : ""}><span class="track"></span></label>
          </div>
          <div class="switch-row">
            <span class="sw-label">🧩 ${t("历史消息所有类型可编辑")} <i class="info-icon">!<span class="tip">${t("开启后，用户消息、思考过程、工具调用、工具结果都能编辑；关闭时只编辑 AI 回复正文。")}</span></i></span>
            <label class="toggle"><input type="checkbox" id="set_edit_types" ${s.edit_all_message_types ? "checked" : ""}><span class="track"></span></label>
          </div>
        </div>
      </div>
      </div>
      <div class="modal-actions" style="justify-content:flex-start; flex-wrap:wrap;">
        <button class="btn small" id="setInputBox">${t("发送框设置")}</button>
        <button class="btn small" id="setGlobalConfig">${t("全局配置设置")}</button>
        <button class="btn small" id="setAdvanced">${t("进阶设置")}</button>
        <button class="btn small" id="setColorsMenu">🎨 ${t("各式颜色设置")}</button>
        <button class="btn small" id="setChatIdentity">${t("聊天图标及称谓自定义")}</button>
        <button class="btn small" id="setHtmlConfig" style="${(s.export_html || s.export_chain_html !== false || s.show_local_md_convert_button !== false) ? "" : "display:none;"}">${isPdfExport ? t("PDF转换配置表") : t("HTML 转换配置表")}</button>
        <button class="btn small" id="setChainExport">🧾 ${isPdfExport ? t("导出消息链为PDF文件") : t("导出消息链为HTML文件")}</button>
        <button class="btn small" id="setToolResultDisplay">${t("工具调用结果显示设置")}</button>
      </div>
      <div class="modal-actions" style="margin-top:10px;">
        <div class="spacer" style="flex:1;"></div>
        <button class="btn" id="setCancel">${t("取消")}</button>
        <button class="btn primary" id="setSave">${t("保存")}</button>
      </div>
    </div>`;
  document.body.appendChild(mask);
  // 「导出PDF而非HTML」只切换同组设置的标题/提示措辞（不碰路径、配置表的值）；
  // 勾选期间即时更新，点取消则什么都不保存。
  const syncExportModeSettingLabels = (pdf) => {
    const setText = (sel, text) => {
      const el = mask.querySelector(sel);
      if (el) el.textContent = text;
    };
    setText("#setExportHtmlTitle", pdf ? `🖨 ${t("转换 PDF")}` : `🖨 ${t("转换 HTML")}`);
    setText("#setExportHtmlTip", pdf
      ? t("开启后，浏览历史时每条助手回复下方会出现「转换 PDF」按钮，可将该回复转成可打印的 PDF 文件。")
      : t("开启后，浏览历史时每条助手回复下方会出现「转换 HTML」按钮，可将该回复转成可打印的 HTML 文件。"));
    setText("#setExportPathTitle", pdf ? t("PDF输出路径") : t("HTML 输出路径"));
    setText("#setExportPathTip", pdf ? t("生成 PDF 文件的输出目录（绝对路径）。") : t("生成 HTML 文件的输出目录（绝对路径）。"));
    setText("#setLocalMdConvertTip", pdf
      ? t("开启后，会话页「编辑会话常用prompt」左侧会出现「将本地md转换为PDF」按钮：点它可从本机选择一个 .md 文件，用上面的「PDF转换配置表」把它转成可打印 PDF，并保存在该 md 文件同目录下（同名 .pdf；已存在时另存为带时间戳的文件）。")
      : t("开启后，会话页「编辑会话常用prompt」左侧会出现「将本地md转换为HTML」按钮：点它可从本机选择一个 .md 文件，用上面的「HTML 转换配置表」把它转成可打印 HTML，并保存在该 md 文件同目录下（同名 .html；已存在时另存为带时间戳的文件）。"));
    setText("#setHtmlConfig", pdf ? t("PDF转换配置表") : t("HTML 转换配置表"));
    setText("#setChainExport", pdf ? `🧾 ${t("导出消息链为PDF文件")}` : `🧾 ${t("导出消息链为HTML文件")}`);
  };
  mask.querySelector("#set_export_pdf_instead").addEventListener("change", (e) => {
    syncExportModeSettingLabels(e.target.checked);
  });
  mask.querySelector("#set_mem").addEventListener("change", e => { mask.querySelector("#set_memnum").disabled = !e.target.checked; });
  mask.querySelector("#set_sound").addEventListener("change", e => playSound(e.target.value));
  // 「HTML 转换配置表」同时服务「转换 HTML」（历史消息按钮）、「将本地md转换为HTML」与
  // 「导出消息链为HTML文件」，任一开启即可见。
  const chainExportOn = s.export_chain_html !== false;
  const syncHtmlConfigBtn = () => {
    const on = mask.querySelector("#set_export_html").checked
      || mask.querySelector("#set_local_md_convert").checked
      || chainExportOn;
    mask.querySelector("#setHtmlConfig").style.display = on ? "" : "none";
  };
  // 「HTML 输出路径」同时服务「转换 HTML」与「导出消息链为HTML文件」，任一开启都要能填。
  const syncExportHtmlFields = () => {
    const on = mask.querySelector("#set_export_html").checked || chainExportOn;
    mask.querySelector("#exportHtmlFields").style.display = on ? "" : "none";
  };
  mask.querySelector("#set_export_html").addEventListener("change", e => {
    syncExportHtmlFields();
    syncHtmlConfigBtn();
  });
  mask.querySelector("#set_local_md_convert").addEventListener("change", syncHtmlConfigBtn);
  mask.querySelector("#setChainExport").onclick = () => { mask.remove(); openChainExportSettings(); };
  mask.querySelector("#set_export_md").addEventListener("change", e => {
    mask.querySelector("#exportMdFields").style.display = e.target.checked ? "" : "none";
  });
  mask.querySelector("#set_export_session").addEventListener("change", e => {
    mask.querySelector("#exportSessionFields").style.display = e.target.checked ? "" : "none";
  });
  mask.querySelector("#set_export_session_encrypt").addEventListener("change", e => {
    mask.querySelector("#exportSessionPwFields").style.display = e.target.checked ? "" : "none";
  });
  // 密码单独用一个浮层配置：设置面板里只放一个按钮 + 状态，避免窄窗口下输入框被挤成一条缝。
  let exportPassword = String(s.export_session_password || "");
  const renderExportPasswordState = () => {
    const el = mask.querySelector("#set_export_session_pw_state");
    if (!el) return;
    el.textContent = exportPassword
      ? t("已设置（{n} 个字符）").replace("{n}", String(exportPassword.length))
      : t("未设置");
  };
  renderExportPasswordState();
  mask.querySelector("#set_export_session_pw").onclick = () => {
    openExportPasswordModal(exportPassword, (value) => {
      exportPassword = value;
      renderExportPasswordState();
      toast(t("密码已记录，点「保存」后生效"));
    });
  };
  mask.querySelector("#set_edit_enabled").addEventListener("change", e => {
    mask.querySelector("#editFields").style.display = e.target.checked ? "" : "none";
  });

  const sendSel = mask.querySelector("#set_send");
  const newlineSel = mask.querySelector("#set_newline");
  const updateNewline = () => {
    const sk = sendSel.value;
    newlineSel.querySelectorAll("option").forEach(o => { o.disabled = (o.value === sk && sk !== "mouse_only"); });
    if (newlineSel.selectedOptions[0] && newlineSel.selectedOptions[0].disabled) {
      newlineSel.value = newlineSel.querySelector("option:not([disabled])").value;
    }
  };
  sendSel.addEventListener("change", updateNewline);
  updateNewline();

  mask.querySelector("#setCancel").onclick = () => mask.remove();
  mask.querySelector("#setInputBox").onclick = () => { mask.remove(); openInputBoxSettings(); };
  mask.querySelector("#setGlobalConfig").onclick = () => { mask.remove(); openGlobalConfigSettings(); };
  mask.querySelector("#setAdvanced").onclick = () => { mask.remove(); openAdvancedSettings(); };
  mask.querySelector("#setColorsMenu").onclick = () => { mask.remove(); openAllColorsSettings(); };
  mask.querySelector("#setChatIdentity").onclick = () => { mask.remove(); openChatIdentitySettings(); };
  mask.querySelector("#setHtmlConfig").onclick = () => { mask.remove(); openHtmlConfigSettings(); };
  mask.querySelector("#setToolResultDisplay").onclick = () => { mask.remove(); openToolResultDisplaySettings(); };
  mask.querySelector("#setSave").onclick = async () => {
    try {
      await saveSettings({
        ...s,
        warn_unsaved_changes: mask.querySelector("#set_warn").checked,
        memory_attach: mask.querySelector("#set_mem").checked,
        num_memories_attached: +mask.querySelector("#set_memnum").value || 3,
        notification_sound: mask.querySelector("#set_sound").value,
        send_key: sendSel.value,
        newline_key: newlineSel.value,
        show_placeholders: mask.querySelector("#set_ph").checked,
        bare_math_detect: mask.querySelector("#set_baremath").checked,
        aggressive_math_detect: mask.querySelector("#set_aggressive_math").checked,
        render_user_message_math: mask.querySelector("#set_user_msg_math").checked,
        export_html: mask.querySelector("#set_export_html").checked,
        export_html_path: mask.querySelector("#set_export_html_path").value,
        export_pdf_instead_of_html: mask.querySelector("#set_export_pdf_instead").checked,
        show_local_md_convert_button: mask.querySelector("#set_local_md_convert").checked,
        export_md: mask.querySelector("#set_export_md").checked,
        export_md_path: mask.querySelector("#set_export_md_path").value,
        export_session_enabled: mask.querySelector("#set_export_session").checked,
        export_session_encrypt: mask.querySelector("#set_export_session_encrypt").checked,
        export_session_password: exportPassword,
        edit_mode_enabled: mask.querySelector("#set_edit_enabled").checked,
        edit_any_history: mask.querySelector("#set_edit_any").checked,
        edit_all_message_types: mask.querySelector("#set_edit_types").checked,
        auto_scroll_on_send: mask.querySelector("#set_autoscroll").checked,
        browser_takeover_intro_popup: mask.querySelector("#set_browser_popup").checked,
        show_browser_stop_ball: mask.querySelector("#set_stop_ball").checked,
        summary_token_percent: Math.min(100, Math.max(1, +mask.querySelector("#set_summary_pct").value || 20)),
        proactive_summary_custom_percent: mask.querySelector("#set_summary_custom").checked,
      });
      mask.remove();
      // 当前若在会话/快照页：顶部按钮与每条 AI 的导出按钮文案立即跟随新开关。
      syncExportModeLabels();
      toast(t("设置已保存"));
    } catch (e) { toast(e.message, true); }
  };
}

async function openInputBoxSettings() {
  let s;
  try { s = await getSettings(); } catch (e) { toast(e.message, true); return; }
  const mask = document.createElement("div");
  mask.className = "modal-mask";
  mask.innerHTML = `
    <div class="modal" style="width:520px;" data-modal-key="inputBox">
      <h3>💬 ${t("发送框设置")}</h3>
      <div class="muted" style="margin-bottom:10px;">${t("用于集中管理聊天输入框相关的显示与注入开关。")}</div>
      <div class="switch-row">
        <span class="sw-label">${t("显示「注入当前日期」按钮")} <i class="info-icon">!<span class="tip">${t("开启后，聊天输入框右侧会出现「注入当前日期」按钮；开启该按钮后，发送消息时会在用户消息前面拼接当前日期。")}</span></i></span>
        <label class="toggle"><input type="checkbox" id="set_date_inject" ${s.show_date_inject_button !== false ? "checked" : ""}><span class="track"></span></label>
      </div>
      <div class="switch-row">
        <span class="sw-label">${t("显示「注入当前时间」按钮")} <i class="info-icon">!<span class="tip">${t("开启后，聊天输入框右侧会出现「注入当前时间」按钮；开启该按钮后，发送消息时会在用户消息前面拼接当前时间。")}</span></i></span>
        <label class="toggle"><input type="checkbox" id="set_time_inject" ${s.show_time_inject_button !== false ? "checked" : ""}><span class="track"></span></label>
      </div>
      <div class="switch-row">
        <span class="sw-label">${t("显示「代码输入模式」按钮")} <i class="info-icon">!<span class="tip">${t("开启后，聊天输入框右侧会出现「代码输入模式」按钮；开启该按钮后，在输入框内按 Tab 会插入 4 个空格（而不是切换焦点）。")}</span></i></span>
        <label class="toggle"><input type="checkbox" id="set_code_input" ${s.show_code_input_button !== false ? "checked" : ""}><span class="track"></span></label>
      </div>
      <div class="switch-row">
        <span class="sw-label">${t("开启常用prompt注入功能")} <i class="info-icon">!<span class="tip">${t("开启后，会话页会出现「注入常用prompt」「编辑会话常用prompt」按钮，主界面会出现「编辑全局常用prompt」按钮；关闭后这三个按钮都不再显示，但已保存的全局常用 prompt 库与每个会话的设置都会一直保留。")}</span></i></span>
        <label class="toggle"><input type="checkbox" id="set_common_prompt" ${s.common_prompt_enabled !== false ? "checked" : ""}><span class="track"></span></label>
      </div>
      <div class="modal-actions">
        <button class="btn" id="ibCancel">${t("返回")}</button>
        <button class="btn primary" id="ibSave">${t("保存")}</button>
      </div>
    </div>`;
  document.body.appendChild(mask);
  mask.querySelector("#ibCancel").onclick = () => { mask.remove(); openSettings(); };
  mask.querySelector("#ibSave").onclick = async () => {
    try {
      await saveSettings({
        ...s,
        show_date_inject_button: mask.querySelector("#set_date_inject").checked,
        show_time_inject_button: mask.querySelector("#set_time_inject").checked,
        show_code_input_button: mask.querySelector("#set_code_input").checked,
        common_prompt_enabled: mask.querySelector("#set_common_prompt").checked,
      });
      mask.remove();
      toast(t("设置已保存"));
    } catch (e) { toast(e.message, true); }
  };
}

async function openGlobalConfigSettings() {
  let migration = null;
  try { migration = await api("/api/store-migrations?probe=0"); } catch (e) { /* 迁移状态拿不到不影响其它设置 */ }
  const migrationCount = migration && migration.sources ? migration.sources.length : 0;
  const currentStoreDb = (migration && migration.current_database) || "Long_Term_Memory";

  const mask = document.createElement("div");
  mask.className = "modal-mask";
  mask.innerHTML = `
    <div class="modal" style="width:560px;" data-modal-key="globalConfig">
      <h3>🌍 ${t("全局配置设置")}</h3>
      <div class="muted" style="margin-bottom:10px;line-height:1.65;">${t("用于集中管理全局 postgres、store 数据库、embedding 与自动（及主动）总结设置。")}</div>
      <div class="conn-example" style="margin-bottom:12px;">🧠 ${t("当前全局 store 数据库：")}<code>${esc(currentStoreDb)}</code></div>
      <div class="modal-actions" style="justify-content:flex-start; flex-wrap:wrap;">
        <button class="btn small" id="gcPg">${t("全局postgres连接设置")}</button>
        <button class="btn small" id="gcStoreDb">${t("全局store数据库名称")}</button>
        <button class="btn small" id="gcEmb">${t("全局embedding模型设置")}</button>
        <button class="btn small" id="gcSum">${t("全局自动（及主动）总结设置")}</button>
        ${migrationCount ? `<button class="btn small" id="gcMigrate">${t("迁移旧 store 数据库")}（${migrationCount}）</button>` : ""}
      </div>
      <div class="modal-actions">
        <button class="btn" id="gcCancel">${t("返回")}</button>
      </div>
    </div>`;
  document.body.appendChild(mask);
  mask.querySelector("#gcCancel").onclick = () => { mask.remove(); openSettings(); };
  mask.querySelector("#gcPg").onclick = () => { mask.remove(); openGlobalPostgresSettings(() => openGlobalConfigSettings()); };
  mask.querySelector("#gcStoreDb").onclick = () => { mask.remove(); openGlobalStoreDatabaseSettings(() => openGlobalConfigSettings()); };
  mask.querySelector("#gcEmb").onclick = () => { mask.remove(); openGlobalEmbeddingSettings(() => openGlobalConfigSettings()); };
  mask.querySelector("#gcSum").onclick = () => { mask.remove(); openGlobalSummarySettings(() => openGlobalConfigSettings()); };
  if (migrationCount) {
    mask.querySelector("#gcMigrate").onclick = () => { mask.remove(); openStoreMigrationModal(() => openGlobalConfigSettings()); };
  }
}

async function openGlobalStoreDatabaseSettings(back) {
  let s;
  try { s = await getSettings(); } catch (e) { toast(e.message, true); return; }
  const current = s.global_store_database || "Long_Term_Memory";

  const mask = document.createElement("div");
  mask.className = "modal-mask";
  mask.innerHTML = `
    <div class="modal" style="width:540px;" data-modal-key="globalStoreDatabase">
      <h3>🧠 ${t("全局store数据库名称")}</h3>
      <div class="muted" style="margin-bottom:10px;line-height:1.7;">
        <p style="margin:0 0 6px;">${t("所有 multi-agent 的长期记忆都统一存放在这个 PostgreSQL 数据库里；不同 multi-agent 是否共用记忆只由内部的命名空间决定。")}</p>
        <p style="margin:0;">${t("修改名称会直接把现有数据库改名（ALTER DATABASE RENAME），已有记忆会一并保留，不会新建再迁移。")}</p>
      </div>
      <div class="field full">
        <label>${t("store 数据库名称")} ${info("默认 Long_Term_Memory；只能包含字母、数字、下划线或连字符。")}</label>
        <input id="gsdb_name" value="${esc(current)}" placeholder="Long_Term_Memory">
        <span class="hint">${t("默认 Long_Term_Memory。改名后，所有 multi-agent 的长期记忆会继续使用改名后的数据库。")}</span>
      </div>
      <div class="modal-actions">
        <button class="btn" id="gsdbCancel">${t("返回")}</button>
        <button class="btn primary" id="gsdbSave">${t("保存")}</button>
      </div>
    </div>`;
  document.body.appendChild(mask);

  const close = () => mask.remove();
  mask.querySelector("#gsdbCancel").onclick = () => { close(); (back || openSettings)(); };
  mask.addEventListener("click", (e) => { if (e.target === mask) close(); });

  mask.querySelector("#gsdbSave").onclick = async () => {
    const name = (mask.querySelector("#gsdb_name").value || "").trim();
    if (!/^[A-Za-z0-9_][A-Za-z0-9_-]{0,62}$/.test(name)) {
      toast(t("store 数据库名称只能包含字母、数字、下划线或连字符，且必须以字母、数字或下划线开头"), true);
      return;
    }
    if (["postgres", "template0", "template1"].includes(name.toLowerCase())) {
      toast(t("「postgres」等系统库名称不能作为 store 数据库"), true);
      return;
    }
    if (name === current) { close(); (back || openSettings)(); return; }
    try {
      await saveSettings({ ...s, global_store_database: name });
      close();
      toast(t("全局 store 数据库已更新"));
      (back || openSettings)();
    } catch (e) { toast(e.message, true); }
  };
}

async function openStoreMigrationModal(back, auto = false) {
  let data;
  try { data = await api("/api/store-migrations"); } catch (e) { toast(e.message, true); return; }
  if (!data.sources || !data.sources.length) {
    if (!auto) {
      toast(t("没有需要迁移的旧 store 数据库"));
      (back || openSettings)();
    }
    return;
  }

  const mask = document.createElement("div");
  mask.className = "modal-mask";
  mask.innerHTML = `
    <div class="modal" style="width:640px;max-height:84vh;overflow:auto;" data-modal-key="storeMigration">
      <h3>📦 ${t("迁移旧 store 数据库")}</h3>
      <div class="muted" style="margin-bottom:10px;line-height:1.7;">
        <p style="margin:0 0 6px;">${t("旧版本允许每个 multi-agent 使用不同的 store 数据库。现在长期记忆统一存放到：")}<code>${esc(data.current_database)}</code>${t("。")}</p>
        <p style="margin:0 0 6px;">${t("迁移会把原数据库里的记忆复制到当前库，并允许修改「新数据库中的 namespace」。复制并校验成功后，程序会删除原数据库；系统库 postgres 永不删除。")}</p>
        <p style="margin:0;">${t("迁移前会先按连接前缀识别服务器（host:port）：同一 host:port 才是同一台 PostgreSQL；pgAdmin 里的「服务器」名字只是连接配置的显示名，不改变数据位置。")}</p>
      </div>
      <div id="migrationList">
        ${data.sources.map(src => {
          const nsRows = (src.namespaces || []).map(n => `
            <div class="migration-row" data-source-ns="${esc(n.source)}">
              <code>${esc(n.source)}</code>
              <span class="migration-arrow">→</span>
              <input data-migration-target value="${esc(n.target)}" placeholder="${esc(n.source)}">
            </div>`).join("");
          return `
            <div class="migration-source" data-source-id="${esc(src.id)}">
              <div class="migration-source-head">
                <b>${t("服务器：")}</b><code>${esc(src.server || t("（未知）"))}</code>
                <b>${t("原数据库：")}</b><code>${esc(src.database)}</code>
                ${src.is_system ? `<span class="migration-tag">${t("系统库，不删除")}</span>` : ""}
                ${src.agents && src.agents.length ? `<span class="muted">（${t("使用它的 multi-agent：")}${esc(src.agents.join("、"))}）</span>` : ""}
              </div>
              ${src.error ? `<div class="err-hint">⚠ ${esc(src.error)}</div>` : ""}
              ${nsRows ? `<div class="migration-rows">${nsRows}</div>` : (src.error ? "" : `<div class="muted">${t("没有可迁移的记忆条目。")}</div>`)}
              <div class="migration-source-actions">
                <button class="btn small" data-remove-source="${esc(src.id)}">${t("移除这条迁移记录")}</button>
              </div>
            </div>`;
        }).join("")}
      </div>
      <div class="modal-actions">
        <button class="btn" id="migrationCancel">${auto ? t("稍后再说") : t("返回")}</button>
        <button class="btn primary" id="migrationRun">${t("开始迁移")}</button>
      </div>
    </div>`;
  document.body.appendChild(mask);

  const close = () => mask.remove();
  const leave = () => { close(); if (back) back(); };
  mask.querySelector("#migrationCancel").onclick = leave;
  mask.addEventListener("click", (e) => { if (e.target === mask) close(); });

  mask.querySelectorAll("[data-remove-source]").forEach(btn => {
    btn.onclick = async () => {
      if ((await askConfirm(t("确定移除这条迁移记录吗？只会删除记录，不会删除数据库里的任何数据。"))) !== "yes") return;
      try {
        await api(`/api/store-migrations/${encodeURIComponent(btn.dataset.removeSource)}`, { method: "DELETE" });
        close();
        openStoreMigrationModal(back, auto);
      } catch (e) { toast(e.message, true); }
    };
  });

  mask.querySelector("#migrationRun").onclick = async () => {
    const sources = $$(".migration-source", mask).map(box => ({
      id: box.dataset.sourceId,
      namespaces: $$(".migration-row", box).map(row => ({
        source: row.dataset.sourceNs,
        target: (row.querySelector("[data-migration-target]").value || "").trim(),
      })),
    })).filter(s => s.namespaces.length);
    if (!sources.length) { toast(t("没有可迁移的记忆条目"), true); return; }
    for (const s of sources) {
      for (const n of s.namespaces) {
        if (!n.target) { toast(t("新的命名空间不能为空"), true); return; }
      }
    }
    if ((await askConfirm(t("即将把记忆复制到当前 store 数据库，并在校验成功后删除原数据库。确定开始迁移吗？"))) !== "yes") return;
    const btn = mask.querySelector("#migrationRun");
    btn.disabled = true;
    btn.textContent = t("迁移中…");
    try {
      const res = await api("/api/store-migrations/run", { method: "POST", body: JSON.stringify({ sources }) });
      const failed = (res.results || []).filter(r => r.status === "failed");
      if (failed.length) {
        toast(`${t("有迁移失败：")}${failed[0].message}`, true);
        close();
        openStoreMigrationModal(back, auto);
        return;
      }
      toast(t("迁移完成"));
      close();
      if (res.remaining > 0) openStoreMigrationModal(back, auto);
      else if (back) back();
    } catch (e) {
      btn.disabled = false;
      btn.textContent = t("开始迁移");
      toast(e.message, true);
    }
  };
}

async function maybePromptStoreMigration() {
  // 启动时最多探测 3 次：数据库服务/源库可能还在启动，避免一上来就弹「无法连接」。
  for (let i = 0; i < 3; i++) {
    try {
      const data = await api("/api/store-migrations");
      if (!data.sources || !data.sources.length || data.prompted) return;
      const reachable = data.sources.some(s => s.exists || (s.namespaces && s.namespaces.length));
      if (!reachable) {
        if (i < 2) { await sleep(2500); continue; }
        return;
      }
      await openStoreMigrationModal(null, true);
      await api("/api/store-migrations/prompted", { method: "POST" });
      return;
    } catch (e) {
      return;
    }
  }
}


async function importLocalPrefsFlow() {
  if (typeof window.__importLocalPrefs !== "function") { toast(t("导入失败：设置桥接未加载"), true); return; }
  if ((await askConfirm(t("将当前界面的本机设置（隐藏列表、卡片外观等）上传到后端保存，用于从旧浏览器迁移。确定继续？"))) !== "yes") return;
  try { await window.__importLocalPrefs(); toast(t("已导入本机设置")); } catch (e) { toast(e.message, true); }
}

async function openSensitiveForm() {
  let s;
  try { s = await getSettings(); } catch (e) { toast(e.message, true); return; }
  const mask = document.createElement("div");
  mask.className = "modal-mask";
  mask.innerHTML = `
    <div class="modal sensitive-modal" data-modal-key="sensitive">
      <h3>🔐 ${t("编辑敏感信息表单")}</h3>
      <div class="muted" style="margin-bottom:10px;">${esc(t("用于浏览器接管：Agent 遇到表单类「可填入元素」时填 <名称>，后台会替换成右侧的真实内容；左侧填「名称」，右侧填「真实内容」。表单里没有的名称会按 Agent 原文原样填入。"))}</div>
      <div class="sensitive-head"><span>${t("信息名称（表项）")}</span><span>${t("实际填入内容")}</span><span></span><span></span></div>
      <div id="sensitiveRows"></div>
      <div class="modal-actions">
        <button class="btn" id="sensCancel">${t("取消")}</button>
        <button class="btn primary" id="sensSave">${t("保存")}</button>
      </div>
    </div>`;
  document.body.appendChild(mask);

  const rowsEl = mask.querySelector("#sensitiveRows");

  function addRow(name = "", value = "", afterEl = null) {
    const row = document.createElement("div");
    row.className = "sensitive-row";
    row.innerHTML = `
      <input class="sens-name" placeholder="${t("例如 姓名")}" value="${esc(name)}">
      <input class="sens-value" placeholder="${t("例如 张三")}" value="${esc(value)}">
      <button class="btn small sens-minus" type="button" title="${t("删除本行")}">−</button>
      <button class="btn small sens-plus" type="button" title="${t("在下方新增一行")}">+</button>`;
    row.querySelector(".sens-minus").onclick = async () => {
      // 破坏性操作：删行也要再确认一次（确认后才从表单移除；点「保存」才真正落盘）
      const ans = await askConfirm(t("确定删除这一行敏感信息吗？"), {
        buttons: [{ v: "no", label: t("取消") }, { v: "yes", label: t("删除"), danger: true }],
      });
      if (ans !== "yes") return;
      row.remove();
    };
    row.querySelector(".sens-plus").onclick = () => addRow("", "", row);
    if (afterEl && afterEl.parentNode === rowsEl) afterEl.after(row);
    else rowsEl.appendChild(row);
    return row;
  }

  const initial = (s.sensitive_info || []);
  if (initial.length) initial.forEach(e => addRow(e.name || "", e.value || ""));
  else addRow();

  mask.querySelector("#sensCancel").onclick = () => mask.remove();
  mask.querySelector("#sensSave").onclick = async () => {
    try {
      const sensitive_info = $$(".sensitive-row", rowsEl)
        .map(r => ({
          name: r.querySelector(".sens-name").value.trim(),
          value: r.querySelector(".sens-value").value,
        }))
        .filter(e => e.name);
      await saveSettings({ ...s, sensitive_info });
      mask.remove();
      toast(t("设置已保存"));
    } catch (e) { toast(e.message, true); }
  };
}

async function openAdvancedSettings() {
  let s;
  try {
    // 每次打开都从后端取最新设置：读取 .docx 时若 Word COM 不可用，后端会把
    // file_tools_page_info 自动置 false 并落盘；只看前端缓存仍会显示为开启。
    settingsCache = await api("/api/settings");
    s = settingsCache;
  } catch (e) { toast(e.message, true); return; }
  // 「消息目录小标题居中显示」的默认值跟随「消息目录单条多行显示」：多行开 → 左对齐（不勾），
  // 多行关 → 居中（勾）。settings 里存 null / 缺失 = 仍然跟随；存布尔值 = 用户已显式指定。
  let msgDrawerSubCenterAuto = typeof s.msg_drawer_sub_center !== "boolean";
  const msgDrawerSubCenterInitial = msgDrawerSubCenterAuto
    ? s.msg_drawer_multiline === false
    : s.msg_drawer_sub_center;
  // 「左上角会话名称固定占比」的分数选项：默认 1/4；值存浮点，界面显示分数与百分比。
  const nameFracOptions = [
    [0.2, "1/5 (20%)"],
    [0.25, "1/4 (25%)"],
    [1 / 3, "1/3 (33%)"],
    [0.4, "2/5 (40%)"],
    [0.5, "1/2 (50%)"],
  ];
  const nameFracSaved = parseFloat(s.chat_fixed_name_width_fraction);
  const nameFracValue = Number.isFinite(nameFracSaved) ? nameFracSaved : 0.25;
  const nameFracSelect = nameFracOptions
    .map(([v, label]) => `<option value="${v}" ${Math.abs(v - nameFracValue) < 0.001 ? "selected" : ""}>${label}</option>`)
    .join("");
  const mask = document.createElement("div");
  mask.className = "modal-mask";
  // BID080：进阶设置新增「浏览器工具解析图片标签」开关（默认关闭）；模板字符串内不能写注释，故在此标注。
  // BID084：进阶设置新增「浏览器可交互元素整合」开关（默认开启）、整合分隔符、英文渲染开关。
  // BID088：进阶设置新增「浏览器工具返回内容携带url」开关（默认关闭）。
  mask.innerHTML = `
    <div class="modal" style="width:480px;" data-modal-key="advanced">
      <h3>🧩 ${t("进阶设置")}</h3>
      <div class="muted" style="margin-bottom:4px;">${t("历史浏览时各板块默认展开 / 折叠")}（${t("开启后默认展开")}）</div>
      <div class="switch-row">
        <span class="sw-label">🧠 ${t("思考过程")} <i class="info-icon">!<span class="tip">${t("历史浏览时，思考过程板块默认展开还是折叠。")}</span></i></span>
        <label class="toggle"><input type="checkbox" id="adv_reasoning" ${s.reasoning_expanded ? "checked" : ""}><span class="track"></span></label>
      </div>
      <div class="switch-row">
        <span class="sw-label">🔧 ${t("工具调用")} <i class="info-icon">!<span class="tip">${t("历史浏览时，工具调用板块默认展开还是折叠。")}</span></i></span>
        <label class="toggle"><input type="checkbox" id="adv_tool_call" ${s.tool_call_expanded ? "checked" : ""}><span class="track"></span></label>
      </div>
      <div class="switch-row">
        <span class="sw-label">✅ ${t("工具结果")} <i class="info-icon">!<span class="tip">${t("历史浏览时，工具结果板块默认展开还是折叠。")}</span></i></span>
        <label class="toggle"><input type="checkbox" id="adv_tool_result" ${s.tool_result_expanded ? "checked" : ""}><span class="track"></span></label>
      </div>
      <div class="muted" style="margin:10px 0 2px;">${t("流式输出时显示的内容")}</div>
      <div class="switch-row">
        <span class="sw-label">🧩 ${t("流式显示子 agent 工具")} <i class="info-icon">!<span class="tip">${t("开启后，流式输出时子 agent 的工具调用与工具结果会像主 agent 一样实时显示；关闭则只显示子 agent 的正文与思考。")}</span></i></span>
        <label class="toggle"><input type="checkbox" id="adv_sub_tools" ${s.show_sub_agent_tools !== false ? "checked" : ""}><span class="track"></span></label>
      </div>
      <div class="muted" style="margin:10px 0 2px;">${t("文件工具")}</div>
      <div class="switch-row">
        <span class="sw-label">📄 ${t("PDF 表格提取")} <i class="info-icon">!<span class="tip">${t("读取 PDF 时，用基于框线的检测把表格转成 Markdown 并嵌回正文；关闭后只返回正文文本。")}</span></i></span>
        <label class="toggle"><input type="checkbox" id="adv_pdf_tables" ${s.pdf_table_extraction !== false ? "checked" : ""}><span class="track"></span></label>
      </div>
      <div class="switch-row">
        <span class="sw-label">📑 ${t("文件读写工具 带有页码信息")} <i class="info-icon">!<span class="tip">${t("开启后（默认），读取 .docx 时由 Microsoft Word 按真实排版分页，并在每页前输出一行「page N / 总页数」作为页码信息；生成的同名 .md 副本也会包含这些页头。仅支持 Microsoft Word（Office）且本机必须安装 Word；没有 Word COM 时该开关会自动关闭。关闭后按原方式转为 Markdown，不带页码。")}</span></i></span>
        <label class="toggle"><input type="checkbox" id="adv_file_page_info" ${s.file_tools_page_info !== false ? "checked" : ""}><span class="track"></span></label>
      </div>
      <div class="switch-row">
        <span class="sw-label">📁 ${t("简化 文件读写功能 配置选项")} <i class="info-icon">!<span class="tip">${t("开启后回到老版本方式：主 agent 恒拥有文件读写工具、子 agent 恒没有；配置页不再显示「开启文件读写功能」「使用主agent工作目录」「子Agent工作目录」，主Agent工作目录始终可编辑。关闭后，主 / 子 agent 各自都能单独开启文件读写功能并设置自己的工作目录。")}</span></i></span>
        <label class="toggle"><input type="checkbox" id="adv_simplified_file_tools" ${s.simplified_file_tools ? "checked" : ""}><span class="track"></span></label>
      </div>
      <div class="muted" style="margin:10px 0 2px;">${t("输入消息缓存")}</div>
      <div class="switch-row">
        <span class="sw-label">💾 ${t("已输入未发送消息跨multi-agent流转")} <i class="info-icon">!<span class="tip">${t("开启后，你在任意 multi-agent 输入框中输入的内容，会同步更新所有 multi-agent 的未发送消息缓存（等效于共用一个缓存）；关闭后各 multi-agent 独立保存。未发送的消息会持久化到本地，退出程序后下次打开仍会保留。")}</span></i></span>
        <label class="toggle"><input type="checkbox" id="adv_cross_draft" ${s.cross_agent_draft_flow !== false ? "checked" : ""}><span class="track"></span></label>
      </div>
      <div class="muted" style="margin:10px 0 2px;">${t("浏览器接管")}</div>
      <div class="switch-row">
        <span class="sw-label">🐞 ${t("浏览器工具debug模式")} <i class="info-icon">!<span class="tip">${t("开启后，LLM 每次调用浏览器工具都会在程序根目录的 browser_tools_DEBUG_logs 文件夹下，按小时记录一份日志（含整个 viewport 的原始 DOM、处理后的 DOM、LLM 输入、工具返回的 content），便于排查。")}</span></i></span>
        <label class="toggle"><input type="checkbox" id="adv_browser_debug" ${s.browser_takeover_debug ? "checked" : ""}><span class="track"></span></label>
      </div>
      <div class="switch-row">
        <span class="sw-label">🖼️ ${t("浏览器工具解析图片标签")} <i class="info-icon">!<span class="tip">${t("开启后，浏览器工具会把网页里的图片解析成 [图片] 标签（有 alt 时附带一行文本）返回给 LLM；关闭时（默认），[图片] 行以及因此变空的 [..] 结构标签父链会被整条删除，不输出任何图片信息。")}</span></i></span>
        <label class="toggle"><input type="checkbox" id="adv_browser_image_tags" ${s.browser_image_tags ? "checked" : ""}><span class="track"></span></label>
      </div>
      <div class="switch-row">
        <span class="sw-label">🔗 ${t("浏览器工具返回内容携带url")} <i class="info-icon">!<span class="tip">${t("开启后，浏览器工具的返回内容会带上当前页面地址（url）。关闭时（默认），除专门返回「tab 到 url 映射表」的工具外，其余工具的返回内容都不含 url：全量返回的 [document] 首行只保留标题，增量里的「页面地址已变化」也不再附地址本体。页面地址常带一长串没有语义的随机字符，关闭可节省上下文、减少干扰。")}</span></i></span>
        <label class="toggle"><input type="checkbox" id="adv_browser_url_in_content" ${s.browser_url_in_content ? "checked" : ""}><span class="track"></span></label>
      </div>
      <div class="switch-row">
        <span class="sw-label">🧩 ${t("浏览器可交互元素整合")} <i class="info-icon">!<span class="tip">${esc(t("开启后（默认），返回给 LLM 的可交互元素会从 `<可点击元素 eN>内容</可点击元素 eN>` 压缩成 `<可点击元素 eN : 内容>`，取消闭合标签，可显著节省上下文长度。可滚动元素不参与整合。"))}</span></i></span>
        <label class="toggle"><input type="checkbox" id="adv_browser_interactive_merge" ${s.browser_interactive_merge !== false ? "checked" : ""}><span class="track"></span></label>
      </div>
      <div class="switch-row">
        <span class="sw-label">🔗 ${t("整合分隔符")} <i class="info-icon">!<span class="tip">${esc(t("连接元素编号与内容的符号，默认英文冒号 `:`。例如设为 `|` 时输出 `<可点击元素 eN | 内容>`。"))}</span></i></span>
        <span class="sw-inline"><input type="text" id="adv_browser_interactive_sep" maxlength="8" value="${esc(s.browser_interactive_merge_separator || ":")}" style="width:70px;"></span>
      </div>
      <div class="switch-row">
        <span class="sw-label">🔤 ${t("浏览器交互元素使用英文渲染")} <i class="info-icon">!<span class="tip">${esc(t("开启后，可交互元素标签改用英文渲染（如 `<Click elem 23>`、`<Scroll elem 1>`），工具调用的元素编号直接传数字（如 23）。只替换标签与术语，提示语正文仍为中文。"))}</span></i></span>
        <label class="toggle"><input type="checkbox" id="adv_browser_interactive_english" ${s.browser_interactive_english ? "checked" : ""}><span class="track"></span></label>
      </div>
      <div class="muted" style="margin:10px 0 2px;">${t("记忆检索相似度门槛")}（${t("取值范围 0~1")}）</div>
      <div class="switch-row">
        <span class="sw-label">🔎 ${t("主动搜索记忆门槛")} <i class="info-icon">!<span class="tip">${t("主 agent 主动调用搜索记忆工具时的语义相似度门槛，取值范围 0~1。分数低于该门槛的记忆不会被返回；数值越大越严格、返回的记忆越少。")}</span></i></span>
        <span class="sw-inline"><input type="number" id="adv_search_threshold" min="0" max="1" step="0.05" value="${s.search_memory_threshold ?? 0.5}"></span>
      </div>
      <div class="switch-row">
        <span class="sw-label">📎 ${t("自动吸附记忆门槛")} <i class="info-icon">!<span class="tip">${t("收到用户消息时自动检索并吸附相关记忆的语义相似度门槛，取值范围 0~1。分数低于该门槛的记忆不会被吸附；数值越大越严格、吸附的记忆越少。")}</span></i></span>
        <span class="sw-inline"><input type="number" id="adv_attach_threshold" min="0" max="1" step="0.05" value="${s.attach_memory_threshold ?? 0.7}"></span>
      </div>
      <div class="muted" style="margin:10px 0 2px;">${t("聊天界面")}</div>
      <div class="switch-row">
        <span class="sw-label">🎨 ${t("会话界面体现浏览器字体主题色")} <i class="info-icon">!<span class="tip">${t("开启后，会话页顶栏的会话名右侧会显示一个实心小圆点，颜色取该会话浏览器的「字体主题色」（太亮时自动压暗）。关闭时（默认）只保留会话名整块的浅底色与同色细描边（浏览器边框主色），不显示圆点。")}</span></i></span>
        <label class="toggle"><input type="checkbox" id="adv_chat_browser_text_dot" ${s.chat_browser_text_color_dot ? "checked" : ""}><span class="track"></span></label>
      </div>
      <div class="switch-row">
        <span class="sw-label">📐 ${t("左上角会话名称固定占比")} <i class="info-icon">!<span class="tip">${t("开启后（默认），会话页左上角的会话名区域固定占顶栏水平宽度的一定比例，不随会话名称长短变化：右侧按钮的位置更稳定，浏览器底色块的面积也保持一致（不会因为名称短而很淡、名称长而抢眼）。名称太长时在区域内自动换行；🧵 图标始终单行并上下居中。")}</span></i></span>
        <label class="toggle"><input type="checkbox" id="adv_chat_fixed_name_width" ${s.chat_fixed_name_width !== false ? "checked" : ""}><span class="track"></span></label>
      </div>
      <div class="switch-row" id="adv_chat_name_fraction_row" style="${s.chat_fixed_name_width !== false ? "" : "display:none;"}">
        <span class="sw-label">📐 ${t("名称占比分数")} <i class="info-icon">!<span class="tip">${t("会话名区域占顶栏水平宽度的比例，默认四分之一。只在上面「左上角会话名称固定占比」开启时生效；比例越大，名称区域越宽、长名称越不容易换行。")}</span></i></span>
        <span class="sw-inline"><select id="adv_chat_name_fraction">${nameFracSelect}</select></span>
      </div>
      <div class="switch-row">
        <span class="sw-label">🅱️ ${t("渲染用户消息中的加粗记号")} <i class="info-icon">!<span class="tip">${t("开启后（默认），流式回显、历史浏览与消息目录里的用户消息会把 **加粗** 记号渲染成粗体；标题、列表、代码等其它 markdown 一律不渲染，避免破坏界面整齐。只支持 ** 写法，__ 写法保留原文（避免误伤 __init__ 这类标识符）。")}</span></i></span>
        <label class="toggle"><input type="checkbox" id="adv_user_msg_bold" ${s.render_user_message_bold !== false ? "checked" : ""}><span class="track"></span></label>
      </div>
      <div class="switch-row">
        <span class="sw-label">🗂️ ${t("消息列表可缩放")} <i class="info-icon">!<span class="tip">${t("开启后，会话页「消息目录」面板可拖动左边缘调整宽度（右边缘固定对齐「消息目录」按钮），消息超过三条时下边缘也可拖动调整高度；大小按窗口比例记忆，关闭后面板恢复固定宽度。")}</span></i></span>
        <label class="toggle"><input type="checkbox" id="adv_msg_drawer_resize" ${s.msg_drawer_resizable !== false ? "checked" : ""}><span class="track"></span></label>
      </div>
      <div class="switch-row">
        <span class="sw-label">🗂️ ${t("消息目录单条多行显示")} <i class="info-icon">!<span class="tip">${t("开启后（默认），「消息目录」里每条用户消息保留原有的分行结构，单行过长也会自动折行；最多显示的行数见下一项，超出的内容在最后一行末尾显示省略号（不会另起一行）。关闭后恢复成单行摘要：整条消息折成一行，按抽屉宽度用省略号截断。")}</span></i></span>
        <label class="toggle"><input type="checkbox" id="adv_msg_drawer_multiline" ${s.msg_drawer_multiline !== false ? "checked" : ""}><span class="track"></span></label>
      </div>
      <div class="switch-row" id="adv_msg_drawer_lines_row" style="${s.msg_drawer_multiline !== false ? "" : "display:none;"}">
        <span class="sw-label">📏 ${t("消息目录单条 最多显示行数")} <i class="info-icon">!<span class="tip">${t("「消息目录单条多行显示」开启时生效：每条用户消息在目录里最多显示几行（含长行自动折行后的行数），默认 3，取值范围 1~20。超出的内容在最后一行末尾显示省略号，不会另起一行。")}</span></i></span>
        <span class="sw-inline"><input type="number" id="adv_msg_drawer_lines" min="1" max="20" step="1" value="${Math.min(20, Math.max(1, parseInt(s.msg_drawer_max_lines, 10) || 3))}"></span>
      </div>
      <div class="switch-row">
        <span class="sw-label">🧭 ${t("消息目录小标题居中显示")} <i class="info-icon">!<span class="tip">${t("开启后，消息目录里展开的小标题（该条用户消息之后 AI 回复中的最高一级标题）在能完整显示时居中；关闭时左对齐。默认跟随「消息目录单条多行显示」：多行开启时左对齐（与多行条目风格一致），多行关闭时居中（与单行摘要的居中风格一致）。标题长到需要省略号时始终左对齐。")}</span></i></span>
        <label class="toggle"><input type="checkbox" id="adv_msg_drawer_sub_center" ${msgDrawerSubCenterInitial ? "checked" : ""}><span class="track"></span></label>
      </div>
      <div class="switch-row">
        <span class="sw-label">✏️ ${t("显示重命名按钮")} <i class="info-icon">!<span class="tip">${t("开启后，会话列表里每个会话的「隐藏」按钮左侧会显示「重命名」按钮，可修改该会话的显示名称；显示名称由后端单独保存，不会改动实际 thread 名与历史数据，导出/导入时会一并携带。关闭后该按钮不再显示（已改好的显示名称仍然保留）。")}</span></i></span>
        <label class="toggle"><input type="checkbox" id="adv_thread_rename" ${s.show_thread_rename_button !== false ? "checked" : ""}><span class="track"></span></label>
      </div>
      <div class="muted" style="margin:10px 0 2px;">${t("直接打印")}</div>
      <div class="switch-row">
        <span class="sw-label">🖨 ${t("自动调用系统对话框打印")} <i class="info-icon">!<span class="tip">${t("开启后，使用 Ctrl+P 直接打印、浏览器打印窗口出现时，会继续点击浏览器里的「使用系统对话框打印」入口；关闭时只打开浏览器打印窗口，由你自行操作。")}</span></i></span>
        <label class="toggle"><input type="checkbox" id="adv_direct_print_system_dialog" ${s.direct_print_auto_system_dialog ? "checked" : ""}><span class="track"></span></label>
      </div>
      <div class="muted" style="margin:10px 0 2px;">${t("常用 prompt")}</div>
      <div class="switch-row">
        <span class="sw-label">📝 ${t("会话常用prompt显示行数")} <i class="info-icon">!<span class="tip">${t("会话页「编辑会话常用prompt」弹窗里，每条常用 prompt 最多显示的行数（1~50，默认 10）。超出的行会被裁掉，并在最后一行末尾显示省略号；想看全文可点该条右侧的「编辑」，在独立编辑窗口里查看。")}</span></i></span>
        <span class="sw-inline"><input type="number" id="adv_common_prompt_lines" min="1" max="50" step="1" value="${Math.min(50, Math.max(1, parseInt(s.common_prompt_preview_lines, 10) || 10))}"></span>
      </div>
      <div class="muted" style="margin:10px 0 2px;">${t("其他")}</div>
      <div class="modal-actions" style="justify-content:flex-start; flex-wrap:wrap;">
        <button class="btn small" id="advBrowserDelay">${t("浏览器交互延迟设置")}</button>
        <button class="btn small" id="advImportPrefs">${t("导入本机设置")}</button>
      </div>
      <div class="modal-actions">
        <button class="btn" id="advCancel">${t("返回")}</button>
        <button class="btn primary" id="advSave">${t("保存")}</button>
      </div>
    </div>`;
  document.body.appendChild(mask);
  mask.querySelector("#advCancel").onclick = () => { mask.remove(); openSettings(); };
  mask.querySelector("#advBrowserDelay").onclick = () => { mask.remove(); openBrowserDelaySettings(() => openAdvancedSettings()); };
  mask.querySelector("#advImportPrefs").onclick = async () => { mask.remove(); await importLocalPrefsFlow(); openAdvancedSettings(); };
  // 「名称占比分数」只在「左上角会话名称固定占比」开启时出现。
  const syncNameFractionRow = () => {
    const on = mask.querySelector("#adv_chat_fixed_name_width").checked;
    const row = mask.querySelector("#adv_chat_name_fraction_row");
    if (row) row.style.display = on ? "" : "none";
  };
  mask.querySelector("#adv_chat_fixed_name_width").addEventListener("change", syncNameFractionRow);
  syncNameFractionRow();
  // 「消息目录小标题居中显示」：未显式设置过时，勾选状态跟随「多行显示」（多行开 → 左对齐，
  // 多行关 → 居中）；用户点了这个开关就变成显式值，保存时写 true/false 而不是 null。
  const subCenterBox = mask.querySelector("#adv_msg_drawer_sub_center");
  subCenterBox.addEventListener("change", () => { msgDrawerSubCenterAuto = false; });
  // 「消息目录单条 最多显示行数」只在「消息目录单条多行显示」开启时出现
  const syncMsgDrawerLinesRow = () => {
    const on = mask.querySelector("#adv_msg_drawer_multiline").checked;
    const row = mask.querySelector("#adv_msg_drawer_lines_row");
    if (row) row.style.display = on ? "" : "none";
    if (msgDrawerSubCenterAuto) subCenterBox.checked = !on;
  };
  mask.querySelector("#adv_msg_drawer_multiline").addEventListener("change", syncMsgDrawerLinesRow);
  syncMsgDrawerLinesRow();
  // 「文件读写工具 带有页码信息」依赖本机 Microsoft Word COM：只有用户手动勾上时
  // 才实时检查；没有 Word 就恢复未勾选并告知用户（启动不再探测，首次读 .docx 时才检测）。
  const pageInfoBox = mask.querySelector("#adv_file_page_info");
  let checkingPageInfo = false;
  pageInfoBox.addEventListener("change", async () => {
    if (!pageInfoBox.checked || checkingPageInfo) return;
    checkingPageInfo = true;
    pageInfoBox.disabled = true;
    try {
      const st = await api("/api/word-com/status", { cache: "no-store" });
      if (!st || !st.available) {
        pageInfoBox.checked = false;
        toast(t("未检测到 Microsoft Word（Office），需要安装 Word 后才能启用「文件读写工具 带有页码信息」。"), true);
      }
    } catch (e) {
      pageInfoBox.checked = false;
      toast(t("检查 Microsoft Word 失败，无法启用「文件读写工具 带有页码信息」。"), true);
    } finally {
      checkingPageInfo = false;
      pageInfoBox.disabled = false;
    }
  });
  mask.querySelector("#advSave").onclick = async () => {
    try {
      const clamp01 = (v, def) => { const n = parseFloat(v); return Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : def; };
      const clampInt = (v, lo, hi, def) => {
        const n = parseInt(v, 10);
        return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : def;
      };
      await saveSettings({
        ...s,
        reasoning_expanded: mask.querySelector("#adv_reasoning").checked,
        tool_call_expanded: mask.querySelector("#adv_tool_call").checked,
        tool_result_expanded: mask.querySelector("#adv_tool_result").checked,
        show_sub_agent_tools: mask.querySelector("#adv_sub_tools").checked,
        pdf_table_extraction: mask.querySelector("#adv_pdf_tables").checked,
        file_tools_page_info: mask.querySelector("#adv_file_page_info").checked,
        simplified_file_tools: mask.querySelector("#adv_simplified_file_tools").checked,
        cross_agent_draft_flow: mask.querySelector("#adv_cross_draft").checked,
        browser_takeover_debug: mask.querySelector("#adv_browser_debug").checked,
        browser_image_tags: mask.querySelector("#adv_browser_image_tags").checked, // BID080
        browser_url_in_content: mask.querySelector("#adv_browser_url_in_content").checked, // BID088
        browser_interactive_merge: mask.querySelector("#adv_browser_interactive_merge").checked, // BID084
        browser_interactive_merge_separator: (mask.querySelector("#adv_browser_interactive_sep").value || ":").trim() || ":", // BID084
        browser_interactive_english: mask.querySelector("#adv_browser_interactive_english").checked, // BID084
        search_memory_threshold: clamp01(mask.querySelector("#adv_search_threshold").value, 0.5),
        attach_memory_threshold: clamp01(mask.querySelector("#adv_attach_threshold").value, 0.7),
        render_user_message_bold: mask.querySelector("#adv_user_msg_bold").checked,
        // 会话页顶栏是否显示浏览器字体主题色圆点（默认关闭，只保留浅底色/描边）
        chat_browser_text_color_dot: mask.querySelector("#adv_chat_browser_text_dot").checked,
        // 会话名区域固定占比（默认开启）与占比分数（默认 1/4）
        chat_fixed_name_width: mask.querySelector("#adv_chat_fixed_name_width").checked,
        chat_fixed_name_width_fraction: parseFloat(mask.querySelector("#adv_chat_name_fraction").value) || 0.25,
        msg_drawer_resizable: mask.querySelector("#adv_msg_drawer_resize").checked,
        msg_drawer_multiline: mask.querySelector("#adv_msg_drawer_multiline").checked,
        msg_drawer_max_lines: clampInt(mask.querySelector("#adv_msg_drawer_lines").value, 1, 20, 3),
        // null = 继续跟随「多行显示」的默认（多行开 → 左对齐，多行关 → 居中）
        msg_drawer_sub_center: msgDrawerSubCenterAuto ? null : subCenterBox.checked,
        show_thread_rename_button: mask.querySelector("#adv_thread_rename").checked,
        common_prompt_preview_lines: clampInt(mask.querySelector("#adv_common_prompt_lines").value, 1, 50, 10),
        direct_print_auto_system_dialog: mask.querySelector("#adv_direct_print_system_dialog").checked,
      });
      mask.remove();
      toast(t("设置已保存"));
    } catch (e) { toast(e.message, true); }
  };
}

async function openGlobalPostgresSettings(back) {
  let s;
  try { s = await getSettings(); } catch (e) { toast(e.message, true); return; }
  const gpPrefix = s.global_postgres_prefix || "";
  const gpSuffix = s.global_postgres_suffix || "";
  let suffixLocal = isLocalPrefix(gpPrefix);

  const mask = document.createElement("div");
  mask.className = "modal-mask";
  mask.innerHTML = `
    <div class="modal" style="width:580px;max-height:84vh;overflow:auto;" data-modal-key="globalPostgres">
      <h3>🌐 ${t("全局postgres连接设置")}</h3>
      <div class="muted" style="margin-bottom:10px;line-height:1.65;">
        <p style="margin:0 0 6px;">${t("用途：让所有 multi-agent 共用同一套数据库连接（主机、账号、密码、SSL）；checkpoint 数据库名由每个 multi-agent 的名称自动生成（保存时程序会自动建库），长期记忆统一使用全局 store 数据库。")}</p>
        <p style="margin:0 0 6px;">${t("什么是「完整连接串」（conn string）：数据库厂商提供的一整条连接地址，长这样：")}<code>postgresql://user:passwd@localhost:5432/mydb?sslmode=disable</code></p>
        <p style="margin:0 0 6px;">${t("我们自造的「连接前缀 / 连接后缀」是什么意思：把上面这条连接串从「数据库名」处切成两半——数据库名前面的一段（协议、账号密码、主机端口）叫连接前缀，数据库名后面的一段（? 开头的 SSL 等参数）叫连接后缀。")}</p>
        <p style="margin:0;">${t("所以这里只需填「前缀 + 后缀」即可，checkpoint 数据库名由每个 multi-agent 的名称自动生成；也可以直接粘贴整条连接串，程序会自动帮你切出前缀与后缀（其中的数据库名会被忽略）。")}</p>
      </div>
      <div class="field full">
        <label>${t("填写方式")}</label>
        <div class="radio-list" style="flex-direction:row;gap:22px;flex-wrap:wrap;">
          <label class="radio-item"><input type="radio" name="gp_conn_mode" value="split" checked> ${t("分步填写（连接前缀 / 连接后缀）")}</label>
          <label class="radio-item"><input type="radio" name="gp_conn_mode" value="full"> ${t("直接填写完整连接串")}</label>
        </div>
      </div>
      <div id="gpSplitBlock">
        <div class="field full"><label>${t("连接前缀")} prefix</label><input id="gp_prefix" value="${esc(gpPrefix)}" placeholder="postgresql://user:passwd@localhost:5432/"><span class="hint">${t("格式：postgresql://用户名:密码@主机:端口/（以斜杠 / 结尾）")}</span></div>
        <div class="field"><label>${t("连接后缀")} suffix</label><div id="gpSuffixWrap" style="display:flex;flex-direction:column;gap:5px;">${pgSuffixCtrlHTML(suffixLocal, gpSuffix, "gp_suffix")}</div></div>
      </div>
      <div id="gpFullBlock" style="display:none;">
        <div class="field full"><label>${t("完整连接串")}</label><textarea id="gp_conn_full" rows="3" placeholder="postgresql://user:passwd@localhost:5432/mydb?sslmode=disable"></textarea><span class="hint" id="gpFullHint"></span><span class="hint">${t("这里粘贴的完整串只用于提取「连接前缀 / 连接后缀」，其中的数据库名会被忽略（checkpoint 库名由每个 multi-agent 各自填写）。")}</span></div>
      </div>
      <div class="field full"><label>${t("预览（密码已脱敏）")}</label><div class="conn-example" id="gpExample"></div></div>
      <div class="modal-actions">
        <button class="btn" id="gpClear">${t("清除全局设置")}</button>
        <div class="spacer" style="flex:1;"></div>
        <button class="btn" id="gpCancel">${t("返回")}</button>
        <button class="btn primary" id="gpSave">${t("保存")}</button>
      </div>
    </div>`;
  document.body.appendChild(mask);

  const splitBlock = mask.querySelector("#gpSplitBlock");
  const fullBlock = mask.querySelector("#gpFullBlock");
  const prefixInput = mask.querySelector("#gp_prefix");
  const suffixWrap = mask.querySelector("#gpSuffixWrap");
  const fullInput = mask.querySelector("#gp_conn_full");
  const fullHint = mask.querySelector("#gpFullHint");
  const exampleEl = mask.querySelector("#gpExample");
  let gpMode = "split";

  const bindSuffix = () => {
    const el = mask.querySelector("#gp_suffix");
    if (el) el.addEventListener("input", refreshGpExample);
  };
  const setGpSuffix = (value) => {
    const el = mask.querySelector("#gp_suffix");
    if (!el) return;
    if (el.tagName === "SELECT") {
      if (!Array.from(el.options).some(o => o.value === value)) {
        const opt = document.createElement("option");
        opt.value = value;
        opt.textContent = value || t("（无）");
        el.appendChild(opt);
      }
      el.value = value;
    } else {
      el.value = value;
    }
  };
  const currentGp = () => {
    if (gpMode === "full") {
      const parsed = parseConnString(fullInput.value);
      if (parsed.ok) {
        let suffix = parsed.suffix;
        if (!suffix && isLocalPrefix(parsed.prefix)) suffix = "?sslmode=disable";
        return { ok: true, prefix: parsed.prefix, suffix };
      }
      return { ok: false, error: parsed.error };
    }
    const el = mask.querySelector("#gp_suffix");
    let suffix = el ? (el.value || "") : "";
    if (!suffix && isLocalPrefix(prefixInput.value)) suffix = "?sslmode=disable";
    return { ok: true, prefix: prefixInput.value, suffix };
  };
  const refreshGpExample = () => {
    const cur = currentGp();
    const p = cur.ok ? (cur.prefix || "") : "";
    const sfx = cur.ok ? (cur.suffix || "") : "";
    exampleEl.innerHTML = `<code>${esc(maskedPrefix(p))}${esc(p && !p.endsWith("/") ? "/" : "")}<span class="muted">${t("<数据库名>")}</span>${esc(sfx)}</code>`;
  };
  const updateGpFullHint = () => {
    const parsed = parseConnString(fullInput.value);
    if (parsed.empty) { fullHint.innerHTML = ""; return; }
    if (!parsed.ok) { fullHint.innerHTML = `<span class="err-hint">⚠ ${esc(parsed.error)}</span>`; return; }
    let suffix = parsed.suffix;
    if (!suffix && isLocalPrefix(parsed.prefix)) suffix = "?sslmode=disable";
    fullHint.innerHTML = `<span class="ok-hint">✓ ${t("已识别")}</span> ${t("连接前缀")} <code>${esc(maskedPrefix(parsed.prefix))}</code> · ${t("连接后缀")} <code>${esc(suffix || t("（无）"))}</code>`;
  };
  const setGpMode = (mode) => {
    gpMode = mode === "full" ? "full" : "split";
    splitBlock.style.display = gpMode === "split" ? "" : "none";
    fullBlock.style.display = gpMode === "full" ? "" : "none";
    if (gpMode === "full") {
      const el = mask.querySelector("#gp_suffix");
      const sfx = el ? (el.value || "") : "";
      if ((prefixInput.value || "").trim()) fullInput.value = composeConnString(prefixInput.value, "mydb", sfx);
      updateGpFullHint();
    } else {
      const parsed = parseConnString(fullInput.value);
      if (parsed.ok) {
        prefixInput.value = parsed.prefix;
        let suffix = parsed.suffix;
        if (!suffix && isLocalPrefix(parsed.prefix)) suffix = "?sslmode=disable";
        if (isLocalPrefix(parsed.prefix) !== suffixLocal) {
          suffixLocal = isLocalPrefix(parsed.prefix);
          suffixWrap.innerHTML = pgSuffixCtrlHTML(suffixLocal, suffix, "gp_suffix");
          bindSuffix();
        } else {
          setGpSuffix(suffix);
        }
      }
    }
    refreshGpExample();
  };

  mask.querySelectorAll('input[name="gp_conn_mode"]').forEach(r =>
    r.addEventListener("change", () => setGpMode(r.value)));
  prefixInput.addEventListener("input", refreshGpExample);
  const suffixEl0 = mask.querySelector("#gp_suffix");
  if (suffixEl0) suffixEl0.addEventListener("input", refreshGpExample);
  fullInput.addEventListener("input", () => { updateGpFullHint(); refreshGpExample(); });
  refreshGpExample();

  const close = () => mask.remove();
  mask.querySelector("#gpCancel").onclick = () => { mask.remove(); (back || openSettings)(); };
  mask.addEventListener("click", (e) => { if (e.target === mask) close(); });

  mask.querySelector("#gpClear").onclick = async () => {
    if ((await askConfirm(t("确定清除全局 postgres 连接设置吗？清除后各 multi-agent 将恢复为单独填写的界面。"))) !== "yes") return;
    try {
      await saveSettings({ ...s, global_postgres_prefix: "", global_postgres_suffix: "", global_postgres_configured: true });
      close();
      toast(t("已清除全局连接设置"));
    } catch (e) { toast(e.message, true); }
  };

  mask.querySelector("#gpSave").onclick = async () => {
    let prefix, suffix;
    if (gpMode === "full") {
      const parsed = parseConnString(fullInput.value);
      if (!parsed.ok) { toast(parsed.error || t("请粘贴完整连接串"), true); return; }
      prefix = parsed.prefix;
      suffix = parsed.suffix;
      if (!suffix && isLocalPrefix(prefix)) suffix = "?sslmode=disable";
    } else {
      const el = mask.querySelector("#gp_suffix");
      prefix = prefixInput.value;
      suffix = el ? (el.value || "") : "";
      if (!suffix && isLocalPrefix(prefix)) suffix = "?sslmode=disable";
    }
    if (!String(prefix || "").trim()) { toast(t("请填写连接前缀"), true); return; }
    try {
      await saveSettings({ ...s, global_postgres_prefix: prefix, global_postgres_suffix: suffix, global_postgres_configured: true });
      close();
      toast(t("全局连接设置已保存"));
    } catch (e) { toast(e.message, true); }
  };
}

async function openGlobalEmbeddingSettings(back) {
  let s;
  try { s = await getSettings(); } catch (e) { toast(e.message, true); return; }
  const g = s.global_embedding || {};
  const curModel = String(g.model_name || EMB_OPTIONS[0]);
  const curCache = String(g.cache_folder || "");
  const curDims = (g.dims != null && g.dims !== "") ? g.dims : 1024;
  const curHf = String(g.hf_endpoint != null ? g.hf_endpoint : "");
  const curOffline = !!g.local_files_only;
  const modelInOptions = EMB_OPTIONS.includes(curModel);
  const hfInOptions = HF_OPTIONS.some(o => o.v === curHf);

  const mask = document.createElement("div");
  mask.className = "modal-mask";
  mask.innerHTML = `
    <div class="modal" style="width:560px;max-height:84vh;overflow:auto;" data-modal-key="globalEmbedding">
      <h3>🧬 ${t("全局embedding模型设置")}</h3>
      <div class="muted" style="margin-bottom:10px;line-height:1.65;">
        <p style="margin:0 0 6px;">${t("用途：让所有 multi-agent 共用同一套 embedding（向量化）模型配置，multi-agent 配置页勾选「使用全局 embedding 模型设置」即可，无需每个都重复填写。")}</p>
        <p style="margin:0;">${t("embedding 模型用于把文字转成向量、做长期记忆的语义检索。换模型时必须同步修改「embedding 维度」，否则检索会出错；首次使用会自动下载模型。")}</p>
      </div>
      <div class="field full"><label>${t("embedding 模型")} <i class="info-icon">!<span class="tip">${t("无需提前下载，首次配置会自动下载（需连接 Hugging Face Hub，国内网络可能连不上）。若已离线缓存过，可在下方缓存目录直接使用。")}</span></i></label>
        <select id="gemb_model_sel" style="width:100%;">
          ${EMB_OPTIONS.map(m => `<option value="${esc(m)}" ${m === curModel ? "selected" : ""}>${esc(m)}</option>`).join("")}
          <option value="__custom__" ${!modelInOptions ? "selected" : ""}>${t("自定义…")}</option>
        </select>
        <input id="gemb_model_custom" placeholder="${t("自定义模型名")}" value="${modelInOptions ? "" : esc(curModel)}" style="${modelInOptions ? "display:none;" : ""} margin-top:6px;">
      </div>
      <div class="field"><label>${t("embedding 缓存目录")} ${info("本地模型缓存路径，留空用 Hugging Face 默认缓存。")}</label><input id="gemb_cache" value="${esc(curCache)}"></div>
      <div class="field"><label>${t("embedding 维度")} ${info("向量维度；bge-m3 为 1024，换模型需对应调整。")}</label><input id="gemb_dims" value="${esc(curDims)}" type="number"></div>
      <div class="field full"><label>${t("embedding 镜像")} ${info("下载 embedding 模型时使用的 HuggingFace 镜像源；国内推荐 hf-mirror。")}</label>
        <select id="gemb_hf_sel" style="width:100%;">
          ${HF_OPTIONS.map(o => `<option value="${esc(o.v)}" ${curHf === o.v ? "selected" : ""}>${esc(t(o.label))}</option>`).join("")}
          <option value="__custom__" ${!hfInOptions ? "selected" : ""}>${t("自定义…")}</option>
        </select>
        <input id="gemb_hf_custom" placeholder="${t("自定义镜像地址")}" value="${hfInOptions ? "" : esc(curHf)}" style="${hfInOptions ? "display:none;" : ""} margin-top:6px;">
      </div>
      <div class="field full">
        <label style="flex-direction:row;align-items:center;gap:8px;"><input type="checkbox" id="gemb_offline" ${curOffline ? "checked" : ""}> ${t("Embedding 模型离线模式")} ${info("离线模式 = 只从本地缓存加载 embedding 模型、不联网校验。没有缓存时请勿开启（会报错）；已有缓存时建议开启，跳过每次联网校验。")}</label>
        <span class="hint">${t("没有缓存时请勿开启；已有缓存时建议开启，跳过每次联网校验。")}</span>
      </div>
      <div class="modal-actions">
        <button class="btn" id="gembClear">${t("清除全局设置")}</button>
        <div class="spacer" style="flex:1;"></div>
        <button class="btn" id="gembCancel">${t("返回")}</button>
        <button class="btn primary" id="gembSave">${t("保存")}</button>
      </div>
    </div>`;
  document.body.appendChild(mask);

  const modelSel = mask.querySelector("#gemb_model_sel"), modelCustom = mask.querySelector("#gemb_model_custom");
  modelSel.onchange = () => { modelCustom.style.display = modelSel.value === "__custom__" ? "" : "none"; };
  const hfSel = mask.querySelector("#gemb_hf_sel"), hfCustom = mask.querySelector("#gemb_hf_custom");
  hfSel.onchange = () => { hfCustom.style.display = hfSel.value === "__custom__" ? "" : "none"; };

  const close = () => mask.remove();
  mask.querySelector("#gembCancel").onclick = () => { mask.remove(); (back || openSettings)(); };
  mask.addEventListener("click", (e) => { if (e.target === mask) close(); });

  const collect = () => {
    const model_name = modelSel.value === "__custom__" ? modelCustom.value.trim() : modelSel.value;
    const hf_endpoint = hfSel.value === "__custom__" ? hfCustom.value.trim() : hfSel.value;
    return {
      model_name,
      cache_folder: mask.querySelector("#gemb_cache").value.trim(),
      dims: +mask.querySelector("#gemb_dims").value || 1024,
      hf_endpoint,
      local_files_only: mask.querySelector("#gemb_offline").checked,
      device: (g.device != null ? g.device : "cpu"),
      encode_normalize: (g.encode_normalize != null ? g.encode_normalize : true),
    };
  };

  mask.querySelector("#gembClear").onclick = async () => {
    if ((await askConfirm(t("确定清除全局 embedding 模型设置吗？清除后各 multi-agent 将恢复为单独填写的界面。"))) !== "yes") return;
    try {
      await saveSettings({ ...s, global_embedding: {}, global_embedding_configured: true });
      close();
      toast(t("已清除全局 embedding 设置"));
    } catch (e) { toast(e.message, true); }
  };

  mask.querySelector("#gembSave").onclick = async () => {
    const emb = collect();
    if (!emb.model_name) { toast(t("请填写 embedding 模型名"), true); return; }
    try {
      await saveSettings({ ...s, global_embedding: emb, global_embedding_configured: true });
      close();
      toast(t("全局 embedding 设置已保存"));
    } catch (e) { toast(e.message, true); }
  };
}

async function openGlobalSummarySettings(back) {
  let s;
  try { s = await getSettings(); } catch (e) { toast(e.message, true); return; }
  const g = s.global_summary || {};
  const gs = s.global_sub_summary || {};

  const gapOn = !isAutoSummaryOff(g.summarize_gap_tokenwise);
  const gap = tokToUnit(autoSummaryDisplay(g.summarize_gap_tokenwise, 80000));
  const flushOn = !isAutoSummaryOff(g.flush_history_tokenwise);
  const flush = tokToUnit(autoSummaryDisplay(g.flush_history_tokenwise, 600000));
  const solidOn = isSolidSummaryOn(g.solid_summarize_tokenwise);
  const solid = solidOn ? tokToUnit(g.solid_summarize_tokenwise) : { v: "", u: "万" };
  const reserve = (g.reserve_message_round != null ? g.reserve_message_round : 0);

  const subFlushOn = !isAutoSummaryOff(gs.flush_history_tokenwise);
  const subFlush = tokToUnit(autoSummaryDisplay(gs.flush_history_tokenwise, 200000));
  const subSolidOn = isSolidSummaryOn(gs.solid_summarize_tokenwise);
  const subSolid = subSolidOn ? tokToUnit(gs.solid_summarize_tokenwise) : { v: "", u: "万" };
  const subReserve = (gs.reserve_message_round != null ? gs.reserve_message_round : 4);

  const mask = document.createElement("div");
  mask.className = "modal-mask";
  mask.innerHTML = `
    <div class="modal" style="width:560px;max-height:84vh;overflow:auto;" data-modal-key="globalSummary">
      <h3>📉 ${t("全局自动（及主动）总结设置")}</h3>
      <div class="muted" style="margin-bottom:10px;line-height:1.65;">
        <p style="margin:0 0 6px;">${t("用途：让所有 multi-agent 共用同一套「自动阶段性总结 / 自动全量总结 / 硬上下文总结」阈值，multi-agent 配置页勾选「使用全局自动（及主动）总结设置」即可，无需每个都重复填写。")}</p>
        <p style="margin:0;">${t("主 agent 与子 agent 各自保留一套：主 agent 用下面「主 agent」三个阈值，子 agent 用「子 agent」两个阈值。注意：这些阈值会影响图编译；修改后请保存对应的 multi-agent 才会真正生效。")}</p>
      </div>
      <div class="muted" style="margin:12px 0 2px;font-weight:700;">${t("主 agent")}</div>
      <div class="sum-grid">
        ${sumThresholdHTML({ kind: "gap", mode: "auto", label: t("自动阶段性总结阈值"), tip: "累计 token 达到该值时触发一次阶段性总结。关闭本开关后不再自动触发。", on: gapOn, value: gap.v, unit: gap.u })}
        ${sumThresholdHTML({ kind: "solid", mode: "solid", label: t("硬上下文总结"), tip: "仅建议在本地部署等「明确知道模型上下文硬上限」的场景下开启。建议填「硬上下文上限 − 5k~10k tokens」（给输出留余量）。开启后，每次要向模型发起下一次请求之前，程序都会用上一轮实测的上下文 token 数做校验：一旦达到该值，就先做一次被动全量总结再继续任务。设置得当可基本保证绝不超出硬上限，防止 OOM。关闭则不做这项保护。", on: solidOn, value: solid.v, unit: solid.u })}
        ${sumThresholdHTML({ kind: "flush", mode: "auto", label: t("自动全量总结阈值"), tip: "累计 token 达到该值时清空历史（只保留最近几轮）。关闭本开关后不再自动触发。", on: flushOn, value: flush.v, unit: flush.u })}
      </div>
      <div class="field" style="margin-top:12px;"><label>${t("自动以及主动全量总结后，需要保留的会话轮数")} ${info("清空历史时保留最近几轮对话。")}</label><input id="gsum_reserve" value="${esc(reserve)}" type="number"></div>
      <div class="muted" style="margin:14px 0 2px;font-weight:700;">${t("子 agent")}</div>
      <div class="sum-grid">
        ${sumThresholdHTML({ kind: "sub_flush", mode: "auto", label: t("自动全量总结阈值"), tip: "子 agent 累计 token 达到该值时清空历史（只保留最近几轮）。关闭本开关后不再自动触发。", on: subFlushOn, value: subFlush.v, unit: subFlush.u })}
        ${sumThresholdHTML({ kind: "sub_solid", mode: "solid", label: t("硬上下文总结"), tip: "仅建议在本地部署等「明确知道模型上下文硬上限」的场景下开启。建议填「硬上下文上限 − 5k~10k tokens」（给输出留余量）。开启后，每次要向模型发起下一次请求之前，程序都会用上一轮实测的上下文 token 数做校验：一旦达到该值，就先做一次被动全量总结再继续任务。设置得当可基本保证绝不超出硬上限，防止 OOM。关闭则不做这项保护。", on: subSolidOn, value: subSolid.v, unit: subSolid.u })}
      </div>
      <div class="field" style="margin-top:12px;"><label>${t("自动以及主动全量总结后，需要保留的会话轮数")} ${info("子 agent 清空历史时保留最近几轮对话。")}</label><input id="gsum_sub_reserve" value="${esc(subReserve)}" type="number"></div>
      <div class="modal-actions">
        <button class="btn" id="gsumClear">${t("清除全局设置")}</button>
        <div class="spacer" style="flex:1;"></div>
        <button class="btn" id="gsumCancel">${t("返回")}</button>
        <button class="btn primary" id="gsumSave">${t("保存")}</button>
      </div>
    </div>`;
  document.body.appendChild(mask);
  bindSumThresholds(mask);

  const close = () => mask.remove();
  mask.querySelector("#gsumCancel").onclick = () => { mask.remove(); (back || openSettings)(); };
  mask.addEventListener("click", (e) => { if (e.target === mask) close(); });

  mask.querySelector("#gsumClear").onclick = async () => {
    if ((await askConfirm(t("确定清除全局总结设置吗？清除后各 multi-agent 将恢复为单独填写的界面。"))) !== "yes") return;
    try {
      await saveSettings({
        ...s,
        global_summary: {}, global_summary_configured: true,
        global_sub_summary: {}, global_sub_summary_configured: true,
      });
      close();
      toast(t("已清除全局总结设置"));
    } catch (e) { toast(e.message, true); }
  };

  mask.querySelector("#gsumSave").onclick = async () => {
    try {
      const summary = {
        summarize_gap_tokenwise: readSumThreshold(mask, "gap", "auto", 80000),
        flush_history_tokenwise: readSumThreshold(mask, "flush", "auto", 600000),
        solid_summarize_tokenwise: readSumThreshold(mask, "solid", "solid"),
        reserve_message_round: +mask.querySelector("#gsum_reserve").value || 0,
      };
      const subSummary = {
        flush_history_tokenwise: readSumThreshold(mask, "sub_flush", "auto", 200000),
        solid_summarize_tokenwise: readSumThreshold(mask, "sub_solid", "solid"),
        reserve_message_round: +mask.querySelector("#gsum_sub_reserve").value || 0,
      };
      await saveSettings({
        ...s,
        global_summary: summary, global_summary_configured: true,
        global_sub_summary: subSummary, global_sub_summary_configured: true,
      });
      close();
      toast(t("全局总结设置已保存"));
    } catch (e) { toast(e.message, true); }
  };
}

/* ── 各式颜色设置（二级菜单）────────────────────────────────────
   原先散落在主设置（字体颜色 / 配对符号 / md 渲染 / 浏览器 / 卡片）与
   「进阶设置」（重命名按钮颜色 / 退出编辑模式按钮颜色 / 消息侧边线条）里的
   颜色与外观入口，统一收进这一个二级菜单。
   · 多值的复杂设置（颜色池 / 列表 / 多条配色）各自仍是独立弹窗，
     「返回」用 back 回调回到本菜单，别写死父级；
   · 只有一项的简单颜色（重命名按钮 / 退出编辑模式按钮）直接作为本弹窗里的
     一行颜色开关，不再套一层子菜单。 */
async function openAllColorsSettings() {
  // 这两行颜色存后端 Settings；保存后由 saveSettings 自动 apply 到 CSS 变量。
  let s;
  try { s = await getSettings(); } catch (e) { toast(e.message, true); return; }
  const mask = document.createElement("div");
  mask.className = "modal-mask";
  mask.innerHTML = `
    <div class="modal" style="width:560px;" data-modal-key="allColors">
      <h3>🎨 ${t("各式颜色设置")}</h3>
      <div class="muted" style="margin-bottom:8px;line-height:1.65;">${t("集中管理界面里的各类颜色与外观：文字、配对符号、Markdown 渲染、浏览器、卡片样式、会话列表按钮、顶部按钮栏、消息侧边线条。每一项点开后单独调整，改完点「保存」生效。")}</div>
      <div class="modal-actions" style="justify-content:flex-start; flex-wrap:wrap;">
        <button class="btn small" id="acFont">${t("字体颜色设置")}</button>
        <button class="btn small" id="acPair">${t("配对符号颜色设置")}</button>
        <button class="btn small" id="acMd">${t("md渲染颜色设置")}</button>
        <button class="btn small" id="acBrowser">${t("浏览器颜色自定义")}</button>
        <button class="btn small" id="acCard">${t("Multi-Agent卡片样式设置")}</button>
        <button class="btn small" id="acTopbar">${t("顶部按钮栏颜色设置")}</button>
        <button class="btn small" id="acMsgSide">${t("消息侧边线条设置")}</button>
      </div>
      <div class="muted" style="margin:14px 0 2px;">${t("会话按钮颜色")}</div>
      <div class="switch-row">
        <span class="sw-label">🎨 ${t("重命名按钮颜色")} <i class="info-icon">!<span class="tip">${t("会话列表里「重命名」按钮的边框与文字颜色（底色固定为白色），默认黑色。")}${t("该按钮的显示开关仍在「进阶设置 → 显示重命名按钮」；关闭开关只会隐藏按钮，这里设置的颜色会保留。")}</span></i></span>
        <span class="sw-inline">
          <input type="color" id="acRenameColor" value="${esc(normalizeThreadRenameColor(s.thread_rename_button_color))}">
          <button class="btn small" type="button" id="acRenameReset">${t("恢复默认")}</button>
        </span>
      </div>
      <div class="switch-row">
        <span class="sw-label">🎨 ${t("退出编辑模式按钮颜色")} <i class="info-icon">!<span class="tip">${t("进入编辑模式后，顶栏「退出编辑模式」按钮的边框与文字颜色（底色固定为白色），默认与编辑模式徽标一致的绿色。")}${t("「进入编辑模式」按钮本身的配色可在「顶部按钮栏颜色设置」里调整；两个状态是分开的。")}</span></i></span>
        <span class="sw-inline">
          <input type="color" id="acExitEditColor" value="${esc(normalizeHexColor(s.exit_edit_color))}">
          <button class="btn small" type="button" id="acExitEditReset">${t("恢复默认")}</button>
        </span>
      </div>
      <div class="modal-actions">
        <button class="btn" id="acBack">${t("返回")}</button>
        <button class="btn primary" id="acSave">${t("保存")}</button>
      </div>
    </div>`;
  document.body.appendChild(mask);
  const back = () => openAllColorsSettings();
  const goto = (fn) => { mask.remove(); fn(back); };
  mask.querySelector("#acBack").onclick = () => { mask.remove(); openSettings(); };
  mask.querySelector("#acFont").onclick = () => goto(openColorSettings);
  mask.querySelector("#acPair").onclick = () => goto(openPairColorSettings);
  mask.querySelector("#acMd").onclick = () => goto(openMdColorSettings);
  mask.querySelector("#acBrowser").onclick = () => goto(openBrowserColorSettings);
  mask.querySelector("#acCard").onclick = () => goto(openCardSettings);
  mask.querySelector("#acTopbar").onclick = () => goto(openHeadBtnColorSettings);
  mask.querySelector("#acMsgSide").onclick = () => goto(openMsgSideLineSettings);
  mask.querySelector("#acRenameReset").onclick = () => {
    mask.querySelector("#acRenameColor").value = THREAD_RENAME_DEFAULT_COLOR;
  };
  mask.querySelector("#acExitEditReset").onclick = () => {
    mask.querySelector("#acExitEditColor").value = EXIT_EDIT_DEFAULT_COLOR;
  };
  mask.querySelector("#acSave").onclick = async () => {
    try {
      await saveSettings({
        ...s,
        thread_rename_button_color: normalizeThreadRenameColor(mask.querySelector("#acRenameColor").value),
        exit_edit_color: normalizeHexColor(mask.querySelector("#acExitEditColor").value),
      });
      mask.remove();
      toast(t("设置已保存"));
    } catch (e) { toast(e.message, true); }
  };
}

/* ── 顶部按钮栏颜色设置（会话页 .chat-head 上的每个按钮）──────────
   与会话列表页的浏览器配色同一套思路：每个控件单独存「底色 + 字体颜色」。
   - 底色默认「无颜色」= 沿用现在的白底；自定义时自动调淡成一层浅色，
     否则整个按钮会变成一块重色、盖过文字。
   - 字体颜色默认 #1f2937（也就是现在的 --text），等于默认时不写变量、零行为变化。
   - 两个字号调整按钮（.zoom-controls）不在此列。
   DOM 侧只挂 --hb-bg / --hb-fg 两个自定义属性，由 app.css 的一条规则统一消费；
   纯 localStorage 显示偏好，经 ui_prefs_bridge 落盘。 */
const HEAD_BTN_FG_DEFAULT = "#1f2937";
const HEAD_BTN_BG_ALPHA = 0.12;
const HEAD_BTN_COLOR_FIELDS = [
  { key: "local-md-convert", icon: "🖨", label: "将本地md转换为HTML", pdfLabel: "将本地md转换为PDF" },
  { key: "edit-session-prompt", icon: "📝", label: "编辑会话常用prompt" },
  { key: "memory-store", icon: "🧠", label: "查看/编辑记忆库" },
  { key: "del-all-msg", icon: "🗑️", label: "删除全部历史消息" },
  { key: "edit-mode", icon: "✏️", label: "进入编辑模式" },
  { key: "proactive-summary", icon: "📝", label: "主动全量总结" },
  { key: "chain-export", icon: "🧾", label: "将消息链导出为连续HTML文件", pdfLabel: "将消息链导出为连续PDF文件" },
  { key: "msg-dir", icon: "☰", label: "消息目录" },
  { key: "subgraph-sel", icon: "🔀", label: "主会话选择下拉" },
];
const headBtnBgKey = (key) => `head-btn-bg-${key}`;
const headBtnFgKey = (key) => `head-btn-fg-${key}`;

function applyHeadBtnColors() {
  $$("[data-head-btn]").forEach((el) => {
    const key = el.dataset.headBtn;
    if (!key) return;
    const bg = browserColorNorm(localStorage.getItem(headBtnBgKey(key)), null);
    const fg = browserColorNorm(localStorage.getItem(headBtnFgKey(key)), null);
    if (bg) el.style.setProperty("--hb-bg", browserColorTint(bg, HEAD_BTN_BG_ALPHA));
    else el.style.removeProperty("--hb-bg");
    if (fg && fg.toLowerCase() !== HEAD_BTN_FG_DEFAULT) el.style.setProperty("--hb-fg", fg);
    else el.style.removeProperty("--hb-fg");
  });
}

async function openHeadBtnColorSettings(back) {
  const state = {};
  HEAD_BTN_COLOR_FIELDS.forEach((f) => {
    state[f.key] = {
      bg: browserColorNorm(localStorage.getItem(headBtnBgKey(f.key)), null),
      fg: browserColorNorm(localStorage.getItem(headBtnFgKey(f.key)), null) || HEAD_BTN_FG_DEFAULT,
    };
  });
  const mask = document.createElement("div");
  mask.className = "modal-mask";
  const chipStyle = (st) => `background:${st.bg ? browserColorTint(st.bg, HEAD_BTN_BG_ALPHA) : "#ffffff"};color:${st.fg}`;
  const rowHtml = (f) => {
    const st = state[f.key];
    const label = exportPdfModeOn() && f.pdfLabel ? f.pdfLabel : f.label;
    return `<div class="head-btn-color-row${st.bg ? "" : " no-bg"}" data-key="${f.key}">
      <span class="head-btn-color-chip" style="${chipStyle(st)}">Aa</span>
      <span class="head-btn-color-name">${f.icon} ${t(label)}</span>
      <span class="head-btn-color-fields">
        <label class="head-btn-color-field" title="${t("底色（会自动调淡成浅色）")}"><span>${t("底色")}</span><input type="color" data-field="bg" value="${st.bg || "#eef2ff"}"></label>
        <button type="button" class="btn small" data-act="bg-none" title="${t("无颜色（沿用现在的白底）")}" ${st.bg ? "" : "disabled"}>${t("无")}</button>
        <label class="head-btn-color-field" title="${t("字体颜色")}"><span>${t("字体颜色")}</span><input type="color" data-field="fg" value="${st.fg}"></label>
        <button type="button" class="btn small" data-act="reset">${t("恢复默认")}</button>
      </span>
    </div>`;
  };
  mask.innerHTML = `
    <div class="modal head-btn-color-modal" style="width:720px;max-height:84vh;overflow:auto;" data-modal-key="headBtnColors">
      <h3>🎨 ${t("顶部按钮栏颜色设置")}</h3>
      <div class="muted" style="margin-bottom:6px;line-height:1.65;">${t("会话页顶部按钮栏里每个按钮的底色与字体颜色，可分别单独设置。底色默认「无颜色」（沿用现在的白底），自定义的底色会自动调淡成一层浅色。")}</div>
      <div class="muted" style="margin-bottom:8px;line-height:1.65;">${t("两个字号调整按钮（普通字体、思考字体）不在此列。编辑模式按钮进入编辑模式后显示为「退出编辑模式」，那时的颜色由「退出编辑模式按钮颜色」接管。")}</div>
      <div class="head-btn-color-list">${HEAD_BTN_COLOR_FIELDS.map(rowHtml).join("")}</div>
      <div class="modal-actions">
        <div class="spacer" style="flex:1;"></div>
        <button class="btn" id="hbCancel">${t("返回")}</button>
        <button class="btn primary" id="hbSave">${t("保存")}</button>
      </div>
    </div>`;
  document.body.appendChild(mask);
  const syncRow = (row, key) => {
    const st = state[key];
    row.classList.toggle("no-bg", !st.bg);
    const noneBtn = row.querySelector('button[data-act="bg-none"]');
    if (noneBtn) noneBtn.disabled = !st.bg;
    const chip = row.querySelector(".head-btn-color-chip");
    if (chip) chip.setAttribute("style", chipStyle(st));
  };
  mask.addEventListener("input", (e) => {
    const input = e.target.closest("input[data-field]");
    if (!input) return;
    const row = input.closest(".head-btn-color-row");
    const key = row.dataset.key;
    const field = input.dataset.field;
    const val = browserColorNorm(input.value, field === "fg" ? HEAD_BTN_FG_DEFAULT : null);
    if (!val) return;
    state[key][field] = val;
    syncRow(row, key);
  });
  mask.addEventListener("click", (e) => {
    const btn = e.target.closest("button[data-act]");
    if (!btn) return;
    const row = btn.closest(".head-btn-color-row");
    const key = row.dataset.key;
    const act = btn.dataset.act;
    if (act === "bg-none") {
      state[key].bg = null;
    } else if (act === "reset") {
      state[key] = { bg: null, fg: HEAD_BTN_FG_DEFAULT };
      const bgInput = row.querySelector('input[data-field="bg"]');
      if (bgInput) bgInput.value = "#eef2ff";
      const fgInput = row.querySelector('input[data-field="fg"]');
      if (fgInput) fgInput.value = HEAD_BTN_FG_DEFAULT;
    } else {
      return;
    }
    syncRow(row, key);
  });
  mask.querySelector("#hbCancel").onclick = () => { mask.remove(); (back || openSettings)(); };
  mask.querySelector("#hbSave").onclick = () => {
    for (const f of HEAD_BTN_COLOR_FIELDS) {
      const st = state[f.key];
      if (st.bg) localStorage.setItem(headBtnBgKey(f.key), st.bg);
      else localStorage.removeItem(headBtnBgKey(f.key));
      if (st.fg && st.fg.toLowerCase() !== HEAD_BTN_FG_DEFAULT) localStorage.setItem(headBtnFgKey(f.key), st.fg);
      else localStorage.removeItem(headBtnFgKey(f.key));
    }
    applyHeadBtnColors();
    mask.remove();
    toast(t("设置已保存"));
  };
}

async function openColorSettings(back) {
  const mask = document.createElement("div");
  mask.className = "modal-mask";
  const row = (f, label) => `
    <div class="switch-row">
      <span class="sw-label">${label}</span>
      <input type="color" id="${f.key}" value="${getColor(f.key, f.def)}">
    </div>`;
  mask.innerHTML = `
    <div class="modal" style="width:480px;" data-modal-key="color">
      <h3>🎨 ${t("字体颜色设置")}</h3>
      <div class="muted" style="margin-bottom:4px;">${t("调整各板块文字颜色，仅本机生效。")}</div>
      ${row(COLOR_FIELDS[0], `🧠 ${t("思考过程")}`)}
      ${row(COLOR_FIELDS[1], `📝 ${t("正文")}`)}
      ${row(COLOR_FIELDS[2], `✅ ${t("工具结果")}`)}
      <div class="modal-actions">
        <button class="btn" id="colorReset">${t("恢复默认")}</button>
        <div class="spacer" style="flex:1;"></div>
        <button class="btn" id="colorCancel">${t("返回")}</button>
        <button class="btn primary" id="colorSave">${t("保存")}</button>
      </div>
    </div>`;
  document.body.appendChild(mask);

  mask.querySelector("#colorCancel").onclick = () => { mask.remove(); (back || openSettings)(); };
  mask.querySelector("#colorReset").onclick = () => {
    for (const f of COLOR_FIELDS) {
      localStorage.removeItem(f.key);
      const el = mask.querySelector("#" + f.key);
      if (el) el.value = f.def;
    }
    applyColors();
  };
  mask.querySelector("#colorSave").onclick = () => {
    for (const f of COLOR_FIELDS) {
      const el = mask.querySelector("#" + f.key);
      if (el) localStorage.setItem(f.key, el.value);
    }
    applyColors();
    mask.remove();
    toast(t("设置已保存"));
  };
}

/* ── 配对符号颜色设置（消息渲染池 / 输入栏编辑池，两套独立） ─────────────
   UI 参照「浏览器颜色自定义」：列表 + 原生取色器 + 新增/删除/清空；
   但没有优先级/上移下移——用户所有颜色地位平等，取色由 pairScan 的
   (顶层序号 + 嵌套深度) % 色板长度 决定。纯 localStorage 显示偏好。 */
function pairColorRowHtml(color, index) {
  return `<div class="pair-color-row" data-index="${index}">
    <span class="pair-color-chip" style="color:${color}" aria-hidden="true">()</span>
    <input type="color" class="pair-color-input" value="${color}" aria-label="${t("颜色")}">
    <button type="button" class="btn small danger pair-color-del" title="${t("删除")}">✕</button>
  </div>`;
}

async function openPairColorSettings(back) {
  let settings;
  try { settings = await getSettings(); } catch (e) { toast(e.message, true); return; }
  const pools = { render: pairPool("render"), input: pairPool("input") };
  const fullwidths = { render: pairFullwidth("render"), input: pairFullwidth("input") };
  const mask = document.createElement("div");
  mask.className = "modal-mask";
  const section = (scope, title, icon) => `
    <div class="pair-color-section" data-scope="${scope}">
      <div class="pair-color-title">${icon} ${title}</div>
      <div class="switch-row pair-color-fw-row">
        <span class="sw-label">${t("同时渲染全角括号（中文）")} <i class="info-icon">!<span class="tip">${t("开启后，本池还会给中文全角括号（）、【】、《》、「」等着色；默认关闭。")}</span></i></span>
        <label class="toggle"><input type="checkbox" class="pair-color-fw" ${fullwidths[scope] ? "checked" : ""}><span class="track"></span></label>
      </div>
      <div class="pair-color-list" id="pairList${scope === "render" ? "Render" : "Input"}"></div>
      <div class="pair-color-add-row">
        <button type="button" class="btn small pair-color-add" data-scope="${scope}">＋ ${t("新增颜色")}</button>
        <button type="button" class="btn small danger pair-color-clear" data-scope="${scope}">${t("清空本池")}</button>
      </div>
    </div>`;
  mask.innerHTML = `
    <div class="modal pair-color-modal" style="width:640px;max-height:84vh;overflow:auto;" data-modal-key="pairColors">
      <h3>🎨 ${t("配对符号颜色设置")}</h3>
      <div class="muted" style="margin-bottom:6px;line-height:1.65;">${t("为输入栏、编辑视窗与消息渲染中的配对符号（括号、公式定界符等）着色。同一父括号下的同级括号同色；父与子、同一条嵌套链上的任意两层自动取对比色。")}</div>
      <div class="muted" style="margin-bottom:8px;line-height:1.65;">${t("所有自定义颜色地位平等，按内容位置循环使用；数量不足时自动补充程序内置色板，保证嵌套层级对比鲜明。")}</div>
      <div class="switch-row pair-color-global-row" style="margin:2px 0 12px;">
        <span class="sw-label">🌈 ${t("显示配对符号多彩化")} <i class="info-icon">!<span class="tip">${t("开启后（默认），流式输出、历史浏览、快照与编辑模式里的配对符号（()[]{}、<>、/* */、LaTeX 定界符等）会按嵌套层级着色；关闭后消息渲染恢复纯色，输入栏与编辑弹窗仍保持彩色。")}</span></i></span>
        <label class="toggle"><input type="checkbox" id="pairColorGlobal" ${settings.render_pair_symbol_colors !== false ? "checked" : ""}><span class="track"></span></label>
      </div>
      <div class="switch-row pair-color-bold-row" style="margin:-6px 0 12px;">
        <span class="sw-label">${t("染色配对符号加粗显示")} <i class="info-icon">!<span class="tip">${t("开启后（默认），输入框与编辑弹窗里已经染色的配对符号会用描边加粗显示，颜色更容易辨认；不影响消息渲染。")}</span></i></span>
        <label class="toggle"><input type="checkbox" id="pairColorBold" ${pairBoldEnabled() ? "checked" : ""}><span class="track"></span></label>
      </div>
      ${section("render", t("消息渲染颜色池"), "🖥")}
      ${section("input", t("输入栏编辑颜色池"), "⌨")}
      <div class="modal-actions">
        <div class="spacer" style="flex:1;"></div>
        <button class="btn" id="pairColorCancel">${t("返回")}</button>
        <button class="btn primary" id="pairColorSave">${t("保存")}</button>
      </div>
    </div>`;
  document.body.appendChild(mask);

  const listEls = {
    render: mask.querySelector("#pairListRender"),
    input: mask.querySelector("#pairListInput"),
  };
  const emptyText = t("尚未自定义颜色，当前使用程序内置色板。");
  const renderPool = (scope) => {
    const list = listEls[scope];
    if (!list) return;
    if (!pools[scope].length) {
      list.innerHTML = `<div class="pair-color-empty">${emptyText}</div>`;
      return;
    }
    list.innerHTML = pools[scope].map((color, index) => pairColorRowHtml(color, index)).join("");
  };
  renderPool("render");
  renderPool("input");

  // 取色器 input 事件只更新数组与预览块，不整行重绘（否则原生取色器会关闭）。
  mask.addEventListener("input", (e) => {
    const input = e.target.closest(".pair-color-input");
    if (!input) return;
    const row = input.closest(".pair-color-row");
    const scope = input.closest(".pair-color-section").dataset.scope;
    const index = +row.dataset.index;
    if (!pools[scope] || !pools[scope][index]) return;
    const color = normalizePairColor(input.value, pools[scope][index]);
    pools[scope][index] = color;
    const chip = row.querySelector(".pair-color-chip");
    if (chip) chip.style.color = color;
  });
  mask.addEventListener("change", (e) => {
    const box = e.target.closest(".pair-color-fw");
    if (!box) return;
    const scope = box.closest(".pair-color-section").dataset.scope;
    fullwidths[scope] = box.checked;
  });
  mask.addEventListener("click", (e) => {
    const del = e.target.closest(".pair-color-del");
    if (del) {
      const row = del.closest(".pair-color-row");
      const scope = del.closest(".pair-color-section").dataset.scope;
      const index = +row.dataset.index;
      pools[scope].splice(index, 1);
      renderPool(scope);
      return;
    }
    const add = e.target.closest(".pair-color-add");
    if (add) {
      const scope = add.dataset.scope;
      if (pools[scope].length >= PAIR_POOL_MAX) return;
      pools[scope].push(pairRandomColor(pools[scope]));
      renderPool(scope);
      return;
    }
    const clear = e.target.closest(".pair-color-clear");
    if (clear) {
      pools[clear.dataset.scope] = [];
      renderPool(clear.dataset.scope);
    }
  });
  mask.querySelector("#pairColorCancel").onclick = () => { mask.remove(); (back || openSettings)(); };
  mask.querySelector("#pairColorSave").onclick = async () => {
    for (const scope of ["render", "input"]) {
      if (pools[scope].length) localStorage.setItem(PAIR_POOL_KEY[scope], JSON.stringify(pools[scope]));
      else localStorage.removeItem(PAIR_POOL_KEY[scope]);
      localStorage.setItem(PAIR_FULLWIDTH_KEY[scope], fullwidths[scope] ? "1" : "0");
    }
    applyPairPaletteVars();
    const globalOn = !!(mask.querySelector("#pairColorGlobal") || {}).checked;
    const boldOn = !!(mask.querySelector("#pairColorBold") || {}).checked;
    localStorage.setItem(PAIR_BOLD_KEY, boldOn ? "1" : "0");
    applyPairBold();
    try {
      await saveSettings({ ...settings, render_pair_symbol_colors: globalOn });
    } catch (e) { toast(e.message, true); return; }
    // 页面上已渲染的消息按新设置重着色（正常从主界面进入时没有聊天 DOM，这里兜底）。
    $$(".md-body.markdown-body").forEach(el => pairRepairDom(el, "render"));
    syncMsgHighlight();
    mask.remove();
    toast(t("设置已保存"));
  };
}

/* ── md 渲染颜色设置（标题 / 列表符号 / 加粗 / 引用 / 表格边框 / 公式） ─────
   纯 localStorage 显示偏好；未自定义时 CSS 回退到现有主题色，观感不变。 */
const MD_COLOR_LABELS = {
  "md-color-heading": "标题",
  "md-color-bullet": "无序列表符号",
  "md-color-bold": "加粗",
  "md-color-quote": "引用",
  "md-color-table-border": "表格边框",
  "md-color-inline-math": "行内公式",
  "md-color-display-math": "展示公式",
};

function openMdColorSettings(back) {
  const mask = document.createElement("div");
  mask.className = "modal-mask";
  const rowHtml = (field) => `
    <div class="switch-row">
      <span class="sw-label">${t(MD_COLOR_LABELS[field.key] || field.key)}</span>
      <span class="sw-inline">
        <input type="color" id="${field.key}" value="${normalizePairColor(localStorage.getItem(field.key), field.def)}">
        <button type="button" class="btn small" data-md-reset="${field.key}">${t("恢复默认")}</button>
      </span>
    </div>`;
  mask.innerHTML = `
    <div class="modal" style="width:520px;max-height:84vh;overflow:auto;" data-modal-key="mdColors">
      <h3>🎨 ${t("md渲染颜色设置")}</h3>
      <div class="muted" style="margin-bottom:6px;line-height:1.65;">${t("未自定义时保持现有主题颜色；仅影响会话里的消息渲染，不影响导出文件。")}</div>
      <div class="muted" style="margin-bottom:8px;line-height:1.65;">${t("若同时开启「显示配对符号多彩化」，公式里的配对符号优先按配对符号颜色渲染。")}</div>
      ${MD_COLOR_FIELDS.map(rowHtml).join("")}
      <div class="modal-actions">
        <button class="btn" id="mdColorResetAll">${t("恢复全部默认")}</button>
        <div class="spacer" style="flex:1;"></div>
        <button class="btn" id="mdColorCancel">${t("返回")}</button>
        <button class="btn primary" id="mdColorSave">${t("保存")}</button>
      </div>
    </div>`;
  document.body.appendChild(mask);

  const dirty = new Set();
  const inputFor = (key) => mask.querySelector("#" + key);
  const resetRow = (key) => {
    const field = MD_COLOR_FIELDS.find(f => f.key === key);
    const input = inputFor(key);
    if (field && input) input.value = field.def;
    dirty.add(key);
  };
  mask.addEventListener("input", (e) => {
    const input = e.target.closest("input[type=color]");
    if (!input || !input.id) return;
    dirty.add(input.id);
    const field = MD_COLOR_FIELDS.find(f => f.key === input.id);
    if (!field) return;
    // 即时预览：直接写当前变量；取消时由 applyMdColors() 按 localStorage 还原。
    const value = normalizePairColor(input.value, field.def);
    document.documentElement.style.setProperty(field.css, value);
  });
  mask.addEventListener("click", (e) => {
    const reset = e.target.closest("button[data-md-reset]");
    if (!reset) return;
    resetRow(reset.dataset.mdReset);
  });
  mask.querySelector("#mdColorResetAll").onclick = () => {
    // 只做「预览 + 标记 dirty」，不立刻写 localStorage：点「返回」时仍能按原设置还原。
    for (const field of MD_COLOR_FIELDS) {
      const input = inputFor(field.key);
      if (input) input.value = field.def;
      dirty.add(field.key);
      document.documentElement.style.setProperty(field.css, field.def);
    }
  };
  mask.querySelector("#mdColorCancel").onclick = () => { applyMdColors(); mask.remove(); (back || openSettings)(); };
  mask.querySelector("#mdColorSave").onclick = () => {
    for (const field of MD_COLOR_FIELDS) {
      if (!dirty.has(field.key)) continue;
      const input = inputFor(field.key);
      const value = input ? normalizePairColor(input.value, null) : null;
      if (value && value !== field.def) localStorage.setItem(field.key, value);
      else localStorage.removeItem(field.key);
    }
    applyMdColors();
    mask.remove();
    toast(t("设置已保存"));
  };
}


/* ── 聊天界面「图标及称谓」────────────────────────────────────────
   默认值：用户 / Assistant / 🧑 / 🤖 / 🧠；设置项留空即用默认（「用户」的默认值
   跟随界面语言）。历史浏览由服务端渲染，所以这些值存在全局 Settings
   （configs/settings.json）里，前端流式 / 编辑态渲染与后端历史 / 快照渲染共用同一份。 */
const CHAT_IDENTITY_DEFAULTS = {
  userName: "用户",
  userIcon: "🧑",
  assistantName: "Assistant",
  assistantIcon: "🤖",
  reasoningIcon: "🧠",
};

function chatIdentity() {
  const s = settingsCache || {};
  const pick = (v, d) => { const x = String(v == null ? "" : v).trim(); return x || d; };
  return {
    userName: pick(s.chat_user_name, t("用户")),
    userIcon: pick(s.chat_user_icon, CHAT_IDENTITY_DEFAULTS.userIcon),
    assistantName: pick(s.chat_assistant_name, CHAT_IDENTITY_DEFAULTS.assistantName),
    assistantIcon: pick(s.chat_assistant_icon, CHAT_IDENTITY_DEFAULTS.assistantIcon),
    reasoningIcon: pick(s.chat_reasoning_icon, CHAT_IDENTITY_DEFAULTS.reasoningIcon),
  };
}

/* 备选图标（约 160 个 emoji，含人物 / 物件 / 自然 / 符号几类）。
   用户也可以直接在输入框里填任意 emoji 或很短的文字。 */
const CHAT_ICON_CHOICES = (
  "🧑 👤 👨 👩 👦 👧 👴 👵 🧓 👶 🙋 🤵 👰 🧙 🧚 🧛 🧟 🦸 🦹 " +
  "🧑‍🎓 🧑‍🏫 🧑‍💻 🧑‍🔧 🧑‍🍳 🧑‍🚀 🧑‍⚕️ 🧑‍🌾 🧑‍🎤 🧑‍🎨 👮 🕵️ 💂 👷 🤴 👸 🧞 🧜 🧝 " +
  "🤖 👾 👽 🛸 👻 🧠 💡 💭 🔮 🪄 🔭 🧪 ⚗️ 🧬 🧫 🛠️ ⚙️ 🔧 🔩 📎 📌 📍 " +
  "📚 📖 📝 ✏️ 🖊️ 📄 📃 🗂️ 🗃️ 🗄️ 📁 📂 🗒️ 🗓️ 🔍 🔎 🧾 📊 📈 📉 🧮 " +
  "⭐ 🌟 ✨ 💫 🌈 ☀️ 🌤️ ⛅ 🌙 🔥 💧 🌊 🍀 🌸 🌻 🌹 🌲 🌴 🍁 🍄 " +
  "🦉 🦊 🐱 🐶 🐼 🐻 🐨 🐯 🦁 🐸 🐧 🦄 🐳 🐬 🦋 🐢 🐙 🦅 🕊️ 🐝 " +
  "🎯 🎨 🎭 🎬 🎵 🎶 🎧 🎮 🕹️ 🎲 🧩 🏆 🥇 🥈 🥉 🏅 ⚽ 🏀 🎾 🏓 " +
  "🚀 🛰️ 🧭 🗺️ 🧲 ⏰ ⏳ 🔔 📣 💬 🗯️ ❤️ 🧡 💛 💚 💙 💜 🖤 🤍"
).split(/\s+/).filter(Boolean);

/* ── 消息侧边线条设置（各式颜色设置 的子菜单） ───────────────
   纯前端显示偏好（localStorage），与「字体颜色设置」同一套做法：
   保存后立即 applyMsgSideLine()，历史 / 流式 / 快照 / 编辑态共用 CSS 变量。 */
async function openMsgSideLineSettings(back) {
  const mask = document.createElement("div");
  mask.className = "modal-mask";
  const on = msgSideLineGet(MSG_SIDE_KEYS.on, "0") === "1";
  const userOn = msgSideLineGet(MSG_SIDE_KEYS.user, "1") === "1";
  const toolOn = msgSideLineGet(MSG_SIDE_KEYS.tool, "1") === "1";
  const assistantOn = msgSideLineGet(MSG_SIDE_KEYS.assistant, "1") === "1";
  const colorVal = (key, def) => msgSideLineColor(msgSideLineGet(key, def), def);
  const subRow = (id, label, checked, colorId, color) => `
    <div class="switch-row">
      <span class="sw-label">${label}</span>
      <label class="toggle"><input type="checkbox" id="${id}" ${checked ? "checked" : ""}><span class="track"></span></label>
    </div>
    <div class="switch-row" id="${id}_color_row" style="${checked ? "" : "display:none;"}">
      <span class="sw-label">🎨 ${t("线条颜色")}</span>
      <span class="sw-inline"><input type="color" id="${colorId}" value="${color}"></span>
    </div>`;
  mask.innerHTML = `
    <div class="modal" style="width:520px;" data-modal-key="msgSideLine">
      <h3>📏 ${t("消息侧边线条设置")}</h3>
      <div class="muted" style="margin-bottom:4px;">${t("调整各类消息左侧线条的显示与颜色，仅本机生效。")}</div>
      <div class="switch-row">
        <span class="sw-label">📏 ${t("开启消息侧边线条")}</span>
        <label class="toggle"><input type="checkbox" id="msl_on" ${on ? "checked" : ""}><span class="track"></span></label>
      </div>
      <div id="msl_subs" style="${on ? "" : "display:none;"}">
        ${subRow("msl_user", `🧑 ${t("开启用户消息侧边线条")}`, userOn, "msl_user_color", colorVal(MSG_SIDE_KEYS.userColor, MSG_SIDE_DEFAULTS.userColor))}
        ${subRow("msl_tool", `✅ ${t("开启工具消息侧边线条")}`, toolOn, "msl_tool_color", colorVal(MSG_SIDE_KEYS.toolColor, MSG_SIDE_DEFAULTS.toolColor))}
        ${subRow("msl_assistant", `🤖 ${t("开启助手消息侧边线条")}`, assistantOn, "msl_assistant_color", colorVal(MSG_SIDE_KEYS.assistantColor, MSG_SIDE_DEFAULTS.assistantColor))}
      </div>
      <div class="modal-actions">
        <button class="btn" id="mslReset">${t("恢复默认")}</button>
        <div class="spacer" style="flex:1;"></div>
        <button class="btn" id="mslCancel">${t("返回")}</button>
        <button class="btn primary" id="mslSave">${t("保存")}</button>
      </div>
    </div>`;
  document.body.appendChild(mask);

  const close = () => mask.remove();
  const syncSubs = () => {
    mask.querySelector("#msl_subs").style.display = mask.querySelector("#msl_on").checked ? "" : "none";
  };
  const syncColors = (id) => {
    const rowEl = mask.querySelector("#" + id + "_color_row");
    if (rowEl) rowEl.style.display = mask.querySelector("#" + id).checked ? "" : "none";
  };
  mask.querySelector("#msl_on").addEventListener("change", syncSubs);
  ["msl_user", "msl_tool", "msl_assistant"].forEach((id) => {
    mask.querySelector("#" + id).addEventListener("change", () => syncColors(id));
  });
  mask.querySelector("#mslCancel").onclick = () => { close(); if (back) back(); };
  mask.addEventListener("click", (e) => { if (e.target === mask) close(); });

  const resetControls = () => {
    mask.querySelector("#msl_on").checked = false;
    mask.querySelector("#msl_user").checked = true;
    mask.querySelector("#msl_tool").checked = true;
    mask.querySelector("#msl_assistant").checked = true;
    mask.querySelector("#msl_user_color").value = MSG_SIDE_DEFAULTS.userColor;
    mask.querySelector("#msl_tool_color").value = MSG_SIDE_DEFAULTS.toolColor;
    mask.querySelector("#msl_assistant_color").value = MSG_SIDE_DEFAULTS.assistantColor;
    syncSubs();
    syncColors("msl_user");
    syncColors("msl_tool");
    syncColors("msl_assistant");
  };
  mask.querySelector("#mslReset").onclick = () => {
    Object.values(MSG_SIDE_KEYS).forEach((k) => { try { localStorage.removeItem(k); } catch (e) { /* ignore */ } });
    resetControls();
    applyMsgSideLine();
  };
  mask.querySelector("#mslSave").onclick = () => {
    const set = (k, v) => { try { localStorage.setItem(k, v); } catch (e) { /* ignore */ } };
    set(MSG_SIDE_KEYS.on, mask.querySelector("#msl_on").checked ? "1" : "0");
    set(MSG_SIDE_KEYS.user, mask.querySelector("#msl_user").checked ? "1" : "0");
    set(MSG_SIDE_KEYS.tool, mask.querySelector("#msl_tool").checked ? "1" : "0");
    set(MSG_SIDE_KEYS.assistant, mask.querySelector("#msl_assistant").checked ? "1" : "0");
    set(MSG_SIDE_KEYS.userColor, msgSideLineColor(mask.querySelector("#msl_user_color").value, MSG_SIDE_DEFAULTS.userColor));
    set(MSG_SIDE_KEYS.toolColor, msgSideLineColor(mask.querySelector("#msl_tool_color").value, MSG_SIDE_DEFAULTS.toolColor));
    set(MSG_SIDE_KEYS.assistantColor, msgSideLineColor(mask.querySelector("#msl_assistant_color").value, MSG_SIDE_DEFAULTS.assistantColor));
    applyMsgSideLine();
    close();
    toast(t("设置已保存"));
  };
}

async function openChatIdentitySettings() {
  let s;
  try { s = await getSettings(); } catch (e) { toast(e.message, true); return; }
  const def = CHAT_IDENTITY_DEFAULTS;
  const iconGrid = (key) => CHAT_ICON_CHOICES
    .map(e => `<button type="button" data-pick="${key}" data-icon="${esc(e)}">${e}</button>`).join("");
  const iconRow = (key, label, defIcon) => `
    <div class="switch-row ci-icon-row">
      <span class="sw-label">${label}</span>
      <span class="ci-ctl">
        <span class="ci-icon-preview" id="ci_prev_${key}">${esc(s["chat_" + key + "_icon"] || defIcon)}</span>
        <input type="text" id="ci_${key}_icon" class="ci-icon-input" maxlength="8" spellcheck="false"
               value="${esc(s["chat_" + key + "_icon"] || "")}" placeholder="${esc(defIcon)}">
        <button class="btn small" type="button" data-toggle-picker="${key}">${t("选择图标")}</button>
      </span>
    </div>
    <div class="ci-picker" id="ci_pick_${key}" style="display:none;">${iconGrid(key)}</div>`;

  const mask = document.createElement("div");
  mask.className = "modal-mask";
  mask.innerHTML = `
    <div class="modal chat-identity-modal" style="width:600px;max-height:86vh;overflow:auto;" data-modal-key="chatIdentity">
      <h3>💬 ${t("聊天图标及称谓自定义")}</h3>
      <div class="muted" style="margin-bottom:6px;line-height:1.7;">${t("自定义聊天界面里用户 / 助手 / 思考过程板块的图标与称谓。")}</div>
      <div class="muted" style="margin-bottom:6px;line-height:1.7;">${t("称谓与图标只影响聊天界面的显示，不会改变实际发送给模型的内容。")}</div>
      <div class="muted" style="margin-bottom:10px;line-height:1.7;">${t("留空则使用默认值。")}${t("自定义图标（可直接输入任意 emoji 或短文字）")}</div>

      <div class="settings-group">
        <div class="switch-row">
          <span class="sw-label">${t("用户称谓")}</span>
          <input type="text" id="ci_user_name" maxlength="40" value="${esc(s.chat_user_name || "")}" placeholder="${esc(t("用户"))}">
        </div>
        ${iconRow("user", t("用户图标"), def.userIcon)}
      </div>

      <div class="settings-group">
        <div class="switch-row">
          <span class="sw-label">${t("助手称谓")}</span>
          <input type="text" id="ci_assistant_name" maxlength="40" value="${esc(s.chat_assistant_name || "")}" placeholder="${esc(def.assistantName)}">
        </div>
        ${iconRow("assistant", t("助手图标"), def.assistantIcon)}
      </div>

      <div class="settings-group">
        ${iconRow("reasoning", t("思考图标"), def.reasoningIcon)}
      </div>

      <div class="muted" style="margin:4px 0 10px;line-height:1.7;">${t("图标与称谓保存后，重新进入会话（或刷新历史）即可看到新样式。")}</div>
      <div class="modal-actions">
        <button class="btn" id="ciReset">${t("恢复默认")}</button>
        <div class="spacer" style="flex:1;"></div>
        <button class="btn" id="ciCancel">${t("返回")}</button>
        <button class="btn primary" id="ciSave">${t("保存")}</button>
      </div>
    </div>`;
  document.body.appendChild(mask);

  const keys = ["user", "assistant", "reasoning"];
  const defIconOf = { user: def.userIcon, assistant: def.assistantIcon, reasoning: def.reasoningIcon };
  const inputOf = (k) => mask.querySelector(`#ci_${k}_icon`);
  const prevOf = (k) => mask.querySelector(`#ci_prev_${k}`);
  const pickerOf = (k) => mask.querySelector(`#ci_pick_${k}`);

  // 「选择图标」按钮：同一时间只展开一个备选面板
  $$("[data-toggle-picker]", mask).forEach(btn => {
    btn.onclick = () => {
      const k = btn.dataset.togglePicker;
      const open = pickerOf(k).style.display !== "none";
      keys.forEach(x => { const p = pickerOf(x); if (p) p.style.display = "none"; });
      if (pickerOf(k)) pickerOf(k).style.display = open ? "none" : "";
    };
  });
  // 点备选图标：写入输入框 + 更新预览 + 收起面板
  $$("[data-pick]", mask).forEach(btn => {
    btn.onclick = () => {
      const k = btn.dataset.pick;
      inputOf(k).value = btn.dataset.icon;
      prevOf(k).textContent = btn.dataset.icon;
      pickerOf(k).style.display = "none";
    };
  });
  // 手动输入时实时同步预览（清空则显示默认图标）
  keys.forEach(k => {
    const input = inputOf(k);
    input.oninput = () => { prevOf(k).textContent = (input.value || "").trim() || defIconOf[k]; };
  });

  mask.querySelector("#ciCancel").onclick = () => { mask.remove(); openSettings(); };
  mask.querySelector("#ciReset").onclick = () => {
    mask.querySelector("#ci_user_name").value = "";
    mask.querySelector("#ci_assistant_name").value = "";
    keys.forEach(k => { inputOf(k).value = ""; prevOf(k).textContent = defIconOf[k]; pickerOf(k).style.display = "none"; });
  };
  mask.querySelector("#ciSave").onclick = async () => {
    const val = (sel) => (mask.querySelector(sel).value || "").trim();
    try {
      await saveSettings({
        ...s,
        chat_user_name: val("#ci_user_name"),
        chat_user_icon: val("#ci_user_icon"),
        chat_assistant_name: val("#ci_assistant_name"),
        chat_assistant_icon: val("#ci_assistant_icon"),
        chat_reasoning_icon: val("#ci_reasoning_icon"),
      });
      mask.remove();
      toast(t("设置已保存"));
    } catch (e) { toast(e.message, true); }
  };
}

const BROWSER_COLOR_DEFAULT = { border_color: "#4f46e5", text_color: "#ffffff" };

function browserColorNorm(value, fallback) {
  let text = String(value || "").trim();
  if (!text) return fallback;
  if (!text.startsWith("#")) text = "#" + text;
  if (/^#[0-9a-f]{3}$/i.test(text)) {
    text = "#" + text.slice(1).split("").map(ch => ch + ch).join("");
  }
  return /^#[0-9a-f]{6}$/i.test(text) ? text.toLowerCase() : fallback;
}

function browserColorAutoText(border) {
  const digits = browserColorNorm(border, BROWSER_COLOR_DEFAULT.border_color).slice(1);
  const r = parseInt(digits.slice(0, 2), 16);
  const g = parseInt(digits.slice(2, 4), 16);
  const b = parseInt(digits.slice(4, 6), 16);
  return (0.299 * r + 0.587 * g + 0.114 * b) < 150 ? "#ffffff" : "#1f2937";
}

function browserColorTint(border, alpha) {
  const digits = browserColorNorm(border, BROWSER_COLOR_DEFAULT.border_color).slice(1);
  const r = parseInt(digits.slice(0, 2), 16);
  const g = parseInt(digits.slice(2, 4), 16);
  const b = parseInt(digits.slice(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

// 会话行是浅色底：第二色（text_color）如果是白/很亮的颜色，直接画左边条与圆点
// 几乎看不见。保持色相、按亮度等比压暗到可读范围；正常深浅的颜色原样返回。
function browserColorAccent(color) {
  const hex = browserColorNorm(color, BROWSER_COLOR_DEFAULT.text_color);
  const digits = hex.slice(1);
  const r = parseInt(digits.slice(0, 2), 16);
  const g = parseInt(digits.slice(2, 4), 16);
  const b = parseInt(digits.slice(4, 6), 16);
  const lum = 0.299 * r + 0.587 * g + 0.114 * b;
  if (lum <= 190) return hex;
  const scale = 150 / lum;
  const toHex = v => Math.max(0, Math.min(255, Math.round(v * scale))).toString(16).padStart(2, "0");
  return "#" + toHex(r) + toHex(g) + toHex(b);
}

function browserHslToHex(h, s, l) {
  const hue2rgb = (p, q, x) => {
    if (x < 0) x += 1;
    if (x > 1) x -= 1;
    if (x < 1 / 6) return p + (q - p) * 6 * x;
    if (x < 1 / 2) return q;
    if (x < 2 / 3) return p + (q - p) * (2 / 3 - x) * 6;
    return p;
  };
  let r, g, b;
  if (s === 0) {
    r = g = b = l;
  } else {
    const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
    const p = 2 * l - q;
    r = hue2rgb(p, q, h + 1 / 3);
    g = hue2rgb(p, q, h);
    b = hue2rgb(p, q, h - 1 / 3);
  }
  const toHex = v => Math.max(0, Math.min(255, Math.round(v * 255))).toString(16).padStart(2, "0");
  return "#" + toHex(r) + toHex(g) + toHex(b);
}

function browserRandomColor(usedBorders) {
  const used = new Set((usedBorders || []).map(v => browserColorNorm(v, "").toLowerCase()).filter(Boolean));
  for (let i = 0; i < 256; i++) {
    const color = browserHslToHex(Math.random(), 0.58 + Math.random() * 0.20, 0.36 + Math.random() * 0.20);
    if (!used.has(color)) return color;
  }
  return "#4f46e5";
}

async function openBrowserColorSettings(back) {
  let s;
  try { s = await getSettings(); } catch (e) { toast(e.message, true); return; }
  // 已开着浏览器的会话会占用颜色；在列表里标出来，避免误以为预设没生效。
  // 占用数据来自 /api/browser/occupied（一次请求）；弃养浏览器仍占色，也要算进来。
  let activeBorders = new Set();
  try {
    const live = await api("/api/browser/occupied");
    const colours = [
      ...((live.occupied_session || []).map(s => s.colour_theme || {})),
      ...(live.abandoned_colours || []),
    ];
    activeBorders = new Set(colours
      .map(c => browserColorNorm(c.border_color, "").toLowerCase())
      .filter(Boolean));
  } catch (e) { /* 状态接口失败不影响配色编辑 */ }
  let presets = Array.isArray(s.browser_color_presets)
    ? s.browser_color_presets.map(item => ({
        border_color: browserColorNorm(item && item.border_color, BROWSER_COLOR_DEFAULT.border_color),
        text_color: browserColorNorm(item && item.text_color, BROWSER_COLOR_DEFAULT.text_color),
      }))
    : [];

  const mask = document.createElement("div");
  mask.className = "modal-mask";
  mask.innerHTML = `
    <div class="modal browser-color-modal" style="width:620px;max-height:84vh;overflow:auto;" data-modal-key="browserColors">
      <h3>🎨 ${t("浏览器颜色自定义")}</h3>
      <div class="muted" style="margin-bottom:6px;line-height:1.65;">${t("为每个会话的浏览器指定边框色与字体主题色。按列表顺序依次分配；仍开着浏览器的会话会占用其颜色，已占用的会跳过；列表用完或全部被占用时自动生成不重复的随机颜色。")}</div>
      <div class="browser-color-list" id="browserColorList"></div>
      <div class="browser-color-add-row">
        <button class="btn small" id="browserColorAdd">＋ ${t("新增配色")}</button>
        <span class="muted">${t("颜色会在下一次打开浏览器时生效。")}</span>
      </div>
      <div class="muted browser-color-tip">${t("主色用于标签栏/边框和地址栏强调色；字体色用于标签文字与地址栏选中文字（不同浏览器内核表现略有差异）。")}</div>
      <div class="modal-actions">
        <button class="btn" id="browserColorClear">${t("清空全部")}</button>
        <div class="spacer" style="flex:1;"></div>
        <button class="btn" id="browserColorCancel">${t("返回")}</button>
        <button class="btn primary" id="browserColorSave">${t("保存")}</button>
      </div>
    </div>`;
  document.body.appendChild(mask);
  const listEl = mask.querySelector("#browserColorList");

  const rowHtml = (p, index) => `
    <div class="browser-color-row" data-index="${index}">
      <span class="browser-color-priority" title="${t("优先级")}">${index + 1}</span>
      <span class="browser-color-inuse" style="${activeBorders.has(p.border_color.toLowerCase()) ? "" : "display:none;"}">${t("使用中")}</span>
      <span class="browser-color-chip" style="background:${p.border_color};color:${p.text_color}">Aa</span>
      <div class="browser-color-fields">
        <label class="browser-color-field"><span>${t("浏览器边框颜色")}</span><input type="color" data-field="border_color" value="${p.border_color}"></label>
        <label class="browser-color-field"><span>${t("浏览器字体主题色")}</span><input type="color" data-field="text_color" value="${p.text_color}"></label>
      </div>
      <div class="browser-color-actions">
        <button class="btn small" type="button" data-act="up" title="${t("上移")}" ${index === 0 ? "disabled" : ""}>↑</button>
        <button class="btn small" type="button" data-act="down" title="${t("下移")}" ${index === presets.length - 1 ? "disabled" : ""}>↓</button>
        <button class="btn small danger" type="button" data-act="del" title="${t("删除")}">✕</button>
      </div>
    </div>`;

  const render = () => {
    if (!presets.length) {
      listEl.innerHTML = `<div class="browser-color-empty">${t("尚未设置配色。每打开一个浏览器会自动生成不重复的随机颜色。")}</div>`;
      return;
    }
    listEl.innerHTML = presets.map(rowHtml).join("");
  };
  render();

  listEl.addEventListener("input", e => {
    const input = e.target.closest("input[data-field]");
    if (!input) return;
    const row = input.closest(".browser-color-row");
    const index = +row.dataset.index;
    const field = input.dataset.field;
    if (!presets[index] || (field !== "border_color" && field !== "text_color")) return;
    presets[index][field] = browserColorNorm(input.value, BROWSER_COLOR_DEFAULT[field]);
    const chip = row.querySelector(".browser-color-chip");
    if (chip) {
      chip.style.background = presets[index].border_color;
      chip.style.color = presets[index].text_color;
    }
    const badge = row.querySelector(".browser-color-inuse");
    if (badge) {
      badge.style.display = activeBorders.has(presets[index].border_color.toLowerCase()) ? "" : "none";
    }
  });
  listEl.addEventListener("click", e => {
    const btn = e.target.closest("button[data-act]");
    if (!btn) return;
    const row = btn.closest(".browser-color-row");
    const index = +row.dataset.index;
    const act = btn.dataset.act;
    if (act === "del") presets.splice(index, 1);
    else if (act === "up" && index > 0) [presets[index - 1], presets[index]] = [presets[index], presets[index - 1]];
    else if (act === "down" && index < presets.length - 1) [presets[index + 1], presets[index]] = [presets[index], presets[index + 1]];
    else return;
    render();
  });
  mask.querySelector("#browserColorAdd").onclick = () => {
    const border = browserRandomColor(presets.map(p => p.border_color));
    presets.push({ border_color: border, text_color: browserColorAutoText(border) });
    render();
  };
  mask.querySelector("#browserColorClear").onclick = () => {
    if (!presets.length) return;
    presets = [];
    render();
  };
  mask.querySelector("#browserColorCancel").onclick = () => { mask.remove(); (back || openSettings)(); };
  mask.querySelector("#browserColorSave").onclick = async () => {
    const out = presets.map(p => ({
      border_color: browserColorNorm(p.border_color, BROWSER_COLOR_DEFAULT.border_color),
      text_color: browserColorNorm(p.text_color, BROWSER_COLOR_DEFAULT.text_color),
    }));
    try {
      await saveSettings({ ...s, browser_color_presets: out });
      mask.remove();
      toast(t("设置已保存"));
    } catch (e) { toast(e.message, true); }
  };
}

async function openCardSettings(back) {
  const mask = document.createElement("div");
  mask.className = "modal-mask";
  const colorRow = (f) => `
    <div class="switch-row">
      <span class="sw-label">${t(f.label)}</span>
      <span class="sw-inline">
        <input type="color" id="${f.key}" value="${cardGet(f.key, f.def)}">
        <button class="btn small" type="button" data-reset="${f.key}" data-def="${f.def}">${t("恢复默认")}</button>
      </span>
    </div>`;
  const styleRow = (f) => `
    <div class="switch-row">
      <span class="sw-label">${t(f.label)}</span>
      <label class="toggle"><input type="checkbox" id="${f.key}" ${cardGet(f.key, f.def) === "solid" ? "checked" : ""}><span class="track"></span></label>
    </div>`;
  mask.innerHTML = `
    <div class="modal card-set-modal" style="width:560px;max-height:82vh;overflow:auto;" data-modal-key="card">
      <h3>🃏 ${t("Multi-Agent卡片样式设置")}</h3>
      <div class="muted" style="margin-bottom:4px;">${t("调整主界面 multi-agent 卡片的按钮配色 / 样式、绶带与背景，仅本机生效。")}</div>
      <div class="card-set-section">
        <div class="card-set-title">${t("按钮颜色")}</div>
        <div class="card-set-body">${CARD_BTN_COLORS.map(colorRow).join("")}</div>
      </div>
      <div class="card-set-section">
        <div class="card-set-title">${t("按钮样式")}（${t("开启 = 颜色底白字，关闭 = 白底框线")}）</div>
        <div class="card-set-body">${CARD_BTN_STYLES.map(styleRow).join("")}</div>
      </div>
      <div class="card-set-section">
        <div class="card-set-title">${t("绶带")}</div>
        <div class="card-set-body">
          <div class="switch-row">
            <span class="sw-label">🎗 ${t("显示绶带")}</span>
            <label class="toggle"><input type="checkbox" id="card-ribbon-show" ${cardGet("card-ribbon-show", "1") !== "0" ? "checked" : ""}><span class="track"></span></label>
          </div>
          <div class="switch-row">
            <span class="sw-label">${t("颜色")}</span>
            <span class="sw-inline">
              <input type="color" id="card-ribbon-color" value="${cardGet("card-ribbon-color", CARD_THEME_BLUE)}">
              <button class="btn small" type="button" data-reset="card-ribbon-color" data-def="${CARD_THEME_BLUE}">${t("恢复默认")}</button>
            </span>
          </div>
          <div class="switch-row">
            <span class="sw-label">${t("条数")}</span>
            <input type="number" id="card-ribbon-count" min="1" max="5" value="${cardRibbonCount()}">
          </div>
        </div>
      </div>
      <div class="card-set-section">
        <div class="card-set-title">${t("卡片背景")}</div>
        <div class="card-set-body">
          <div class="switch-row">
            <span class="sw-label">${t("背景颜色")}</span>
            <span class="sw-inline">
              <input type="color" id="card-bg" value="${cardGet("card-bg", CARD_BG_DEF)}">
              <button class="btn small" type="button" data-reset="card-bg" data-def="${CARD_BG_DEF}">${t("恢复默认")}</button>
            </span>
          </div>
        </div>
      </div>
      <div class="modal-actions">
        <button class="btn" id="cardCancel">${t("返回")}</button>
        <button class="btn primary" id="cardSave">${t("保存")}</button>
      </div>
    </div>`;
  document.body.appendChild(mask);
  mask.querySelector("#cardCancel").onclick = () => { mask.remove(); (back || openSettings)(); };
  mask.querySelectorAll("[data-reset]").forEach(btn => {
    btn.onclick = () => {
      const el = mask.querySelector("#" + btn.dataset.reset);
      if (el) el.value = btn.dataset.def;
    };
  });
  mask.querySelector("#cardSave").onclick = () => {
    CARD_BTN_COLORS.forEach(f => cardSetOrClear(f.key, mask.querySelector("#" + f.key).value, f.def));
    CARD_BTN_STYLES.forEach(f => cardSetOrClear(f.key, mask.querySelector("#" + f.key).checked ? "solid" : "outline", f.def));
    cardSetOrClear("card-ribbon-color", mask.querySelector("#card-ribbon-color").value, CARD_THEME_BLUE);
    cardSetOrClear("card-bg", mask.querySelector("#card-bg").value, CARD_BG_DEF);
    const cnt = Math.min(5, Math.max(1, parseInt(mask.querySelector("#card-ribbon-count").value, 10) || 2));
    cardSetOrClear("card-ribbon-count", String(cnt), "2");
    if (mask.querySelector("#card-ribbon-show").checked) localStorage.removeItem("card-ribbon-show");
    else localStorage.setItem("card-ribbon-show", "0");
    applyCardSettings();
    mask.remove();
    toast(t("设置已保存"));
  };
}

async function openHtmlConfigSettings() {
  let cfg, defaults, s;
  try {
    const r = await api("/api/export-html-config");
    cfg = r.config; defaults = r.defaults;
  } catch (e) { toast(e.message, true); return; }
  try { s = await getSettings(); } catch (e) { s = {}; }
  const isPdfExport = s.export_pdf_instead_of_html === true;
  const mask = document.createElement("div");
  mask.className = "modal-mask";

  const fid = (path) => "cfg-" + path.join("_");
  const rows = HTML_CFG_SCHEMA.map(sec => {
    const items = sec.items.map(it => {
      const id = fid(it.p);
      const val = cfgGet(cfg, it.p);
      const input = it.type === "color"
        ? `<input type="color" id="${id}" value="${esc(String(val))}">`
        : `<input type="text" id="${id}" value="${esc(String(val))}">`;
      return `<div class="switch-row"><span class="sw-label">${t(it.label)}</span>${input}</div>`;
    }).join("");
    return `<div class="muted" style="margin:10px 0 2px;">${t(sec.section)}</div>${items}`;
  }).join("");

  mask.innerHTML = `
    <div class="modal" style="width:520px;max-height:82vh;overflow:auto;" data-modal-key="htmlConfig">
      <h3>🖨 ${isPdfExport ? t("PDF转换配置表") : t("HTML 转换配置表")}</h3>
      <div class="muted" style="margin-bottom:4px;">${isPdfExport ? t("调整导出 PDF 的纸张、预览与配色。") : t("调整导出 HTML 的纸张、预览与配色。")}</div>
      ${rows}
      <div class="modal-actions">
        <button class="btn" id="cfgReset">${t("恢复默认")}</button>
        <div class="spacer" style="flex:1;"></div>
        <button class="btn" id="cfgCancel">${t("返回")}</button>
        <button class="btn primary" id="cfgSave">${t("保存")}</button>
      </div>
    </div>`;
  document.body.appendChild(mask);

  const collect = () => {
    const out = {};
    HTML_CFG_SCHEMA.forEach(sec => sec.items.forEach(it => {
      const el = mask.querySelector("#" + fid(it.p));
      if (el) cfgSet(out, it.p, el.value);
    }));
    return out;
  };

  mask.querySelector("#cfgCancel").onclick = () => { mask.remove(); openSettings(); };
  mask.querySelector("#cfgReset").onclick = () => {
    HTML_CFG_SCHEMA.forEach(sec => sec.items.forEach(it => {
      const el = mask.querySelector("#" + fid(it.p));
      if (el) el.value = cfgGet(defaults, it.p);
    }));
  };
  mask.querySelector("#cfgSave").onclick = async () => {
    try {
      await saveSettings({ ...s, export_html_config: collect() });
      mask.remove();
      toast(t("设置已保存"));
    } catch (e) { toast(e.message, true); }
  };
}

/* 「导出消息链为HTML文件」子菜单：顶部开关（默认开启）+ 浮层里两种 Message 的预览行数。
   导出本身复用系统设置里的「HTML 输出路径」与「HTML 转换配置表」，这里不重复设置。 */
async function openChainExportSettings() {
  let s;
  try { s = await getSettings(); } catch (e) { toast(e.message, true); return; }
  const isPdfExport = s.export_pdf_instead_of_html === true;
  const clamp = (v, def) => {
    const n = parseInt(v, 10);
    return Number.isFinite(n) ? Math.min(50, Math.max(1, n)) : def;
  };
  const mask = document.createElement("div");
  mask.className = "modal-mask";
  mask.innerHTML = `
    <div class="modal" style="width:560px;" data-modal-key="chainExportSettings">
      <h3>🧾 ${isPdfExport ? t("导出消息链为PDF文件") : t("导出消息链为HTML文件")}</h3>
      <div class="switch-row">
        <span class="sw-label">${isPdfExport ? t("启用「导出消息链为PDF文件」") : t("启用「导出消息链为HTML文件」")} <i class="info-icon">!<span class="tip">${isPdfExport ? t("开启后（默认），会话页顶部按钮区会出现「将消息链导出为连续PDF文件」按钮；分屏模式下左右两列各一个。关闭后按钮不再显示，已保存的消息与设置不受影响。") : t("开启后（默认），会话页顶部按钮区会出现「将消息链导出为连续HTML文件」按钮；分屏模式下左右两列各一个。关闭后按钮不再显示，已保存的消息与设置不受影响。")}</span></i></span>
        <label class="toggle"><input type="checkbox" id="chainSetEnabled" ${s.export_chain_html !== false ? "checked" : ""}><span class="track"></span></label>
      </div>
      <div id="chainSetFields" style="${s.export_chain_html !== false ? "" : "display:none;"}">
        <div class="muted" style="margin:10px 0 2px;">${t("浮层预览行数")}</div>
        <div class="switch-row">
          <span class="sw-label">${t("HumanMessage 显示行数")} <i class="info-icon">!<span class="tip">${t("导出浮层里每条用户消息（HumanMessage）默认显示的行数（1~50，默认 3）。超出的内容在最后一行末尾显示省略号。")}</span></i></span>
          <span class="sw-inline"><input type="number" id="chainSetHumanLines" min="1" max="50" step="1" value="${clamp(s.chain_export_human_lines, 3)}"></span>
        </div>
        <div class="switch-row">
          <span class="sw-label">${t("AIMessage 显示行数")} <i class="info-icon">!<span class="tip">${t("导出浮层里每条 AI 回复正文（AIMessage 的 text 内容，不含思考与工具调用）默认显示的行数（1~50，默认 5）。超出的内容在最后一行末尾显示省略号。")}</span></i></span>
          <span class="sw-inline"><input type="number" id="chainSetAiLines" min="1" max="50" step="1" value="${clamp(s.chain_export_ai_lines, 5)}"></span>
        </div>
        <div class="muted" style="margin:10px 0 0;line-height:1.65;">${isPdfExport ? t("导出时使用系统设置里的「PDF输出路径」与「PDF转换配置表」：用户消息以引用块（含聊天称谓标题）融入 AI 回复之间，连续排版、不强制分页，尽量节约纸张。输出路径为空时无法导出。") : t("导出时使用系统设置里的「HTML 输出路径」与「HTML 转换配置表」：用户消息以引用块（含聊天称谓标题）融入 AI 回复之间，连续排版、不强制分页，尽量节约纸张。输出路径为空时无法导出。")}</div>
      </div>
      <div class="modal-actions">
        <button class="btn" id="chainSetCancel">${t("返回")}</button>
        <button class="btn primary" id="chainSetSave">${t("保存")}</button>
      </div>
    </div>`;
  document.body.appendChild(mask);
  const syncFields = () => {
    const on = mask.querySelector("#chainSetEnabled").checked;
    mask.querySelector("#chainSetFields").style.display = on ? "" : "none";
  };
  mask.querySelector("#chainSetEnabled").addEventListener("change", syncFields);
  syncFields();
  mask.querySelector("#chainSetCancel").onclick = () => { mask.remove(); openSettings(); };
  mask.querySelector("#chainSetSave").onclick = async () => {
    try {
      const enabled = mask.querySelector("#chainSetEnabled").checked;
      await saveSettings({
        ...s,
        export_chain_html: enabled,
        chain_export_human_lines: clamp(mask.querySelector("#chainSetHumanLines").value, 3),
        chain_export_ai_lines: clamp(mask.querySelector("#chainSetAiLines").value, 5),
      });
      // 设置面板可能是在对话页里打开的：不强制重新渲染整个会话，直接把当前页的
      // 按钮显隐同步过来，避免「关了开关按钮还在 / 开了开关要重进会话才出现」。
      $$("#chainExportBtn, #refChainExportBtn").forEach((el) => {
        el.style.display = enabled ? "" : "none";
      });
      mask.remove();
      toast(t("设置已保存"));
    } catch (e) { toast(e.message, true); }
  };
}

async function openBrowserDelaySettings(back) {
  let defaults = {}, s;
  try {
    defaults = (await api("/api/browser-timing")).defaults || {};
  } catch (e) { toast(e.message, true); return; }
  try { s = await getSettings(); } catch (e) { s = {}; }
  const cfg = s.browser_timing || {};
  const mask = document.createElement("div");
  mask.className = "modal-mask";

  const fid = (path) => "bt-" + path.join("_");
  const getVal = (p) => {
    const v = cfgGet(cfg, p);
    return (v === "" || v == null) ? cfgGet(defaults, p) : v;
  };
  const asPair = (v, fallback) => {
    if (Array.isArray(v)) return v;
    if (v !== "" && v != null) return [v, v];
    return Array.isArray(fallback) ? fallback : [0, 0];
  };

  const sections = BROWSER_DELAY_SCHEMA.map(sec => {
    const rows = sec.items.map(it => {
      const id = fid(it.p);
      const step = it.step || 0.01;
      let input;
      if (it.pair) {
        const arr = asPair(getVal(it.p), it.def);
        input = `<span class="sw-inline"><input type="number" id="${id}_min" min="0" step="${step}" value="${esc(String(arr[0]))}"><span class="muted">~</span><input type="number" id="${id}_max" min="0" step="${step}" value="${esc(String(arr[1]))}"></span>`;
      } else {
        input = `<input type="number" id="${id}" min="0" step="${step}" value="${esc(String(getVal(it.p)))}">`;
      }
      return `<div class="delay-item"><div class="switch-row"><span class="sw-label">${t(it.label)}</span>${input}</div><div class="muted delay-desc">${t(it.desc)}</div></div>`;
    }).join("");
    return `<div class="delay-section-title">${t(sec.section)}</div>${rows}`;
  }).join("");

  mask.innerHTML = `
    <div class="modal" style="width:640px;max-height:84vh;overflow:auto;" data-modal-key="browserDelay">
      <h3>⏱ ${t("浏览器交互延迟设置")}</h3>
      <div class="muted" style="margin-bottom:6px;">${t("调整 LLM 操作浏览器时各环节的等待时长，单位为秒。数值越小响应越快，但过小可能抓不到刚加载 / 刚跳转的页面；数值越大越稳妥但更慢。修改保存后，下一次浏览器工具调用即生效。")}</div>
      ${sections}
      <div class="modal-actions">
        <button class="btn" id="btReset">${t("恢复默认")}</button>
        <div class="spacer" style="flex:1;"></div>
        <button class="btn" id="btCancel">${t("返回")}</button>
        <button class="btn primary" id="btSave">${t("保存")}</button>
      </div>
    </div>`;
  document.body.appendChild(mask);

  const collect = () => {
    const out = {};
    BROWSER_DELAY_SCHEMA.forEach(sec => sec.items.forEach(it => {
      const id = fid(it.p);
      if (it.pair) {
        let mn = parseFloat(mask.querySelector("#" + id + "_min").value);
        let mx = parseFloat(mask.querySelector("#" + id + "_max").value);
        if (!Number.isFinite(mn)) mn = 0;
        if (!Number.isFinite(mx)) mx = 0;
        cfgSet(out, it.p, [mn, mx]);
      } else {
        let v = parseFloat(mask.querySelector("#" + id).value);
        if (!Number.isFinite(v)) v = 0;
        cfgSet(out, it.p, v);
      }
    }));
    return out;
  };

  mask.querySelector("#btCancel").onclick = () => { mask.remove(); (back || openSettings)(); };
  mask.querySelector("#btReset").onclick = () => {
    BROWSER_DELAY_SCHEMA.forEach(sec => sec.items.forEach(it => {
      const id = fid(it.p);
      if (it.pair) {
        const arr = asPair(cfgGet(defaults, it.p), it.def);
        mask.querySelector("#" + id + "_min").value = arr[0];
        mask.querySelector("#" + id + "_max").value = arr[1];
      } else {
        mask.querySelector("#" + id).value = cfgGet(defaults, it.p);
      }
    }));
  };
  mask.querySelector("#btSave").onclick = async () => {
    try {
      await saveSettings({ ...s, browser_timing: collect() });
      mask.remove();
      toast(t("设置已保存"));
    } catch (e) { toast(e.message, true); }
  };
}

async function openToolResultDisplaySettings() {
  let s;
  try { s = await getSettings(); } catch (e) { toast(e.message, true); return; }
  const mask = document.createElement("div");
  mask.className = "modal-mask";

  const section = (title, fullKey, linesKey, charsKey, defFull, defLines, defChars) => {
    const full = (s[fullKey] === undefined) ? defFull : !!s[fullKey];
    const lines = (s[linesKey] === undefined) ? defLines : s[linesKey];
    const chars = (s[charsKey] === undefined) ? defChars : s[charsKey];
    return `
      <div class="delay-section-title">${t(title)}</div>
      <div class="switch-row">
        <span class="sw-label">${t("展示完整工具调用结果")}</span>
        <label class="toggle"><input type="checkbox" id="${fullKey}" ${full ? "checked" : ""}><span class="track"></span></label>
      </div>
      <div id="${fullKey}_fields" style="${full ? "display:none;" : ""}">
        <div class="switch-row">
          <span class="sw-label">${t("最多展示多少行")} <i class="info-icon">!<span class="tip">${t("超过该行数即截断显示；填 0 表示不限。")}</span></i></span>
          <input type="number" min="0" step="1" id="${linesKey}" value="${esc(String(lines))}">
        </div>
        <div class="switch-row">
          <span class="sw-label">${t("最多展示多少字")} <i class="info-icon">!<span class="tip">${t("超过该字数即截断显示；填 0 表示不限。与行数上限同时填写时，触发任意一个就截断。")}</span></i></span>
          <input type="number" min="0" step="1" id="${charsKey}" value="${esc(String(chars))}">
        </div>
      </div>`;
  };

  mask.innerHTML = `
    <div class="modal" style="width:540px;" data-modal-key="toolResultDisplay">
      <h3>📄 ${t("工具调用结果显示设置")}</h3>
      <div class="muted" style="margin-bottom:6px;">${t("设置工具调用结果在「流式输出」和「查看历史消息」中的展示方式：可展示完整结果，或按「最多行数 / 最多字数」截断（0 表示不限；两个上限都填时，触发任意一个就截断）。工具结果若是单行 JSON，会先结构化再展示。")}</div>
      ${section("流式输出", "tool_result_stream_full", "tool_result_stream_max_lines", "tool_result_stream_max_chars", true, 0, 0)}
      ${section("查看历史消息", "tool_result_history_full", "tool_result_history_max_lines", "tool_result_history_max_chars", false, 50, 0)}
      <div class="modal-actions">
        <button class="btn" id="trCancel">${t("返回")}</button>
        <button class="btn primary" id="trSave">${t("保存")}</button>
      </div>
    </div>`;
  document.body.appendChild(mask);

  const bindToggle = (fullKey) => {
    const cb = mask.querySelector("#" + fullKey);
    const fields = mask.querySelector("#" + fullKey + "_fields");
    if (!cb || !fields) return;
    const upd = () => { fields.style.display = cb.checked ? "none" : ""; };
    cb.addEventListener("change", upd);
    upd();
  };
  bindToggle("tool_result_stream_full");
  bindToggle("tool_result_history_full");

  const readInt = (id) => {
    const n = parseInt(mask.querySelector("#" + id).value, 10);
    return Number.isFinite(n) && n > 0 ? n : 0;
  };

  mask.querySelector("#trCancel").onclick = () => { mask.remove(); openSettings(); };
  mask.querySelector("#trSave").onclick = async () => {
    try {
      await saveSettings({
        ...s,
        tool_result_stream_full: mask.querySelector("#tool_result_stream_full").checked,
        tool_result_stream_max_lines: readInt("tool_result_stream_max_lines"),
        tool_result_stream_max_chars: readInt("tool_result_stream_max_chars"),
        tool_result_history_full: mask.querySelector("#tool_result_history_full").checked,
        tool_result_history_max_lines: readInt("tool_result_history_max_lines"),
        tool_result_history_max_chars: readInt("tool_result_history_max_chars"),
      });
      mask.remove();
      toast(t("设置已保存"));
    } catch (e) { toast(e.message, true); }
  };
}
