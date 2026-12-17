/* app_prompts.js — ID147 P6b
 * 从 app/static/js/app.js（基线 41111a4）原样抽出：常用 prompt 编辑弹窗、全局库与会话 prompt 弹窗。
 * 原行范围：6583–6912
 */

"use strict";

/* ================= 常用 prompt 编辑弹窗（全局库 / 会话「直接输入」共用） =================
   独立浮层：自带「保存」按钮；尺寸/位置由通用浮层系统按 data-modal-key 单独记忆
   （左上/右下角把手改大小、拖标题移动，下次打开保持）。 */
function openCommonPromptEditor({ title, initialText, onSave }) {
  return new Promise((resolve) => {
    const mask = document.createElement("div");
    mask.className = "modal-mask";
    mask.innerHTML = `
      <div class="modal common-prompt-editor" data-modal-key="commonPromptEditor"
           style="width:min(640px, calc(100vw - 32px)); height:min(460px, calc(100vh - 32px));">
        <h3>${esc(title)}</h3>
        <textarea id="cpEditorText" spellcheck="false" placeholder="${t("例如：请用简体中文回答，先给结论再给理由。")}"></textarea>
        <div class="modal-actions">
          <button class="btn" id="cpEditorCancel">${t("取消")}</button>
          <button class="btn primary" id="cpEditorSave">${t("保存")}</button>
        </div>
      </div>`;
    document.body.appendChild(mask);

    const ta = mask.querySelector("#cpEditorText");
    const saveBtn = mask.querySelector("#cpEditorSave");
    ta.value = initialText || "";   // 用 value 赋值，避免多行文本被 HTML 解析吞掉首行
    let closed = false;
    const close = () => { if (closed) return; closed = true; mask.remove(); };
    mask.querySelector("#cpEditorCancel").onclick = () => { close(); resolve(null); };
    mask.addEventListener("click", (e) => { if (e.target === mask) { close(); resolve(null); } });
    saveBtn.onclick = async () => {
      const text = ta.value.trim();
      if (!text) { toast(t("常用 prompt 不能为空"), true); ta.focus(); return; }
      saveBtn.disabled = true;
      try {
        await onSave(text);
        close();
        resolve(text);
      } catch (e) {
        toast(e.message, true);
      } finally { saveBtn.disabled = false; }
    };
    ta.focus();
    try { ta.setSelectionRange(ta.value.length, ta.value.length); } catch (e) {}
  });
}

/* ================= 全局常用 prompt 库（每条一个预览框 + 独立编辑弹窗） ================= */

async function openGlobalPromptModal() {
  let s;
  try { s = await getSettings(); } catch (e) { toast(e.message, true); return; }
  const mask = document.createElement("div");
  mask.className = "modal-mask";
  mask.innerHTML = `
    <div class="modal common-prompt-modal" data-modal-key="globalPrompt">
      <h3>📝 ${t("编辑全局常用prompt")}</h3>
      <div class="muted" style="margin-bottom:10px;">${esc(t("每条常用 prompt 显示为一个预览框（最多三行，超出部分不显示）；点框内内容会打开一个独立的编辑窗口，在编辑窗口里点「保存」即生效。"))}</div>
      <div class="common-prompt-head"><span>${t("常用 prompt 内容")}</span><span></span></div>
      <div id="globalPromptRows"></div>
      <div class="modal-actions">
        <button class="btn small" id="gpAdd">+ ${t("新增一条")}</button>
        <div class="spacer" style="flex:1;"></div>
        <button class="btn" id="gpClose">${t("关闭")}</button>
      </div>
    </div>`;
  document.body.appendChild(mask);

  const rowsEl = mask.querySelector("#globalPromptRows");
  const list = () => (Array.isArray(s.common_prompts) ? s.common_prompts : []);

  // 预览框只读（最多三行）；点击框 -> 打开独立编辑弹窗改这一条
  function paint() {
    rowsEl.innerHTML = "";
    const items = list();
    if (!items.length) {
      rowsEl.innerHTML = `<div class="muted" style="padding:6px 2px;">${esc(t("全局常用prompt库为空：点下方「+ 新增一条」添加。"))}</div>`;
      return;
    }
    items.forEach((entry) => {
      const row = document.createElement("div");
      row.className = "common-prompt-row";

      const box = document.createElement("div");
      box.className = "cp-box";
      box.title = t("点击编辑");
      box.tabIndex = 0;
      box.setAttribute("role", "button");
      // 三行裁切放在内层（内层没有 padding，裁切边界正好=内容盒），否则 Chromium 会把
      // 第 4 行露进外层底部内边距里（看起来像半行被切断的残字）。
      const txt = document.createElement("span");
      txt.className = "cp-box-text";
      txt.textContent = String(entry.text || "");
      box.appendChild(txt);
      box.onclick = () => editEntry(entry);
      box.onkeydown = (e) => {
        if (e.key === "Enter" || e.key === " ") { e.preventDefault(); editEntry(entry); }
      };

      // 删除：文字按钮（不再用「−」图标）；新增统一走底部「+ 新增一条」。
      const del = document.createElement("button");
      del.className = "btn small danger cp-del";
      del.type = "button";
      del.textContent = t("删除");
      del.onclick = () => removeEntry(entry);

      row.append(box, del);
      rowsEl.appendChild(row);
    });
  }

  function editEntry(entry) {
    openCommonPromptEditor({
      title: t("编辑常用prompt"),
      initialText: entry.text,
      onSave: async (text) => {
        const next = list().map(p => (p.id === entry.id ? { ...p, text } : p));
        s = await saveSettings({ ...s, common_prompts: next });
        paint();
        toast(t("已保存常用 prompt"));
      },
    });
  }

  // 新增：打开空编辑框，保存时才真正插入（取消则什么也不写）
  function addEntry(pos) {
    openCommonPromptEditor({
      title: t("新增常用prompt"),
      initialText: "",
      onSave: async (text) => {
        const next = list().slice();
        const at = Math.min(Math.max(0, pos | 0), next.length);
        next.splice(at, 0, { id: "", text });   // id 由后端按内容生成稳定标识
        s = await saveSettings({ ...s, common_prompts: next });
        paint();
        toast(t("已保存常用 prompt"));
      },
    });
  }

  // 删除：多弹一次确认；删除后指向它的会话自动回到「未设置」（后端解析不到即空）
  async function removeEntry(entry) {
    const ans = await askConfirm(t("确定删除这条常用 prompt？删除后，指向它的会话会回到「未设置」。"), {
      buttons: [{ v: "no", label: t("取消") }, { v: "yes", label: t("删除"), danger: true }],
    });
    if (ans !== "yes") return;
    try {
      const next = list().filter(p => p.id !== entry.id);
      s = await saveSettings({ ...s, common_prompts: next });
      paint();
      toast(t("已删除该条常用 prompt"));
    } catch (e) { toast(e.message, true); }
  }

  const close = () => mask.remove();
  mask.querySelector("#gpClose").onclick = close;
  mask.querySelector("#gpAdd").onclick = () => addEntry(list().length);
  mask.addEventListener("click", (e) => { if (e.target === mask) close(); });
  paint();
}

/* ================= 会话常用 prompt（从全局库选取 / 行内编辑·删除 / 直接输入新建一条） ================= */

async function openSessionPromptModal(currentRef, onSaved) {
  if (!S.agentId || !S.threadId) return;
  let s;
  try { s = await getSettings(); } catch (e) { toast(e.message, true); return; }
  // 全局库每次都从 s 现算：行内「编辑」「删除」直接改全局库，会话侧只存「指向哪一条」的指针。
  const lib = () => (Array.isArray(s.common_prompts) ? s.common_prompts : [])
    .filter(p => p && String(p.text || "").trim());
  const curRef = String(currentRef || "");          // 打开时会话指向哪一条（只有点「保存」才改指针）
  let selectedId = lib().some(p => p.id === curRef) ? curRef : "";

  const mask = document.createElement("div");
  mask.className = "modal-mask";
  mask.innerHTML = `
    <div class="modal common-prompt-modal" data-modal-key="sessionPrompt">
      <h3>📝 ${t("编辑会话常用prompt")}</h3>
      <div class="muted" style="margin-bottom:8px;">${esc(t("从下方全局库中选取一条，作为当前会话的常用 prompt。保存的是「指向该条的指针」：以后在主界面改了这一条，本会话会跟着一起变（该条被删除则本会话回到「未设置」）。每条右侧的「编辑」「删除」会直接修改全局库，删除后所有指向它的会话都会回到「未设置」。"))}</div>
      <div class="common-prompt-list" id="cpList"></div>
      <div class="modal-actions">
        <button class="btn" id="cpDirect">✏️ ${t("直接输入")}</button>
        <button class="btn" id="cpClear">${t("清空（不设置）")}</button>
        <div class="spacer" style="flex:1;"></div>
        <button class="btn" id="cpCancel">${t("取消")}</button>
        <button class="btn primary" id="cpSave">${t("保存")}</button>
      </div>
    </div>`;
  document.body.appendChild(mask);

  const listEl = mask.querySelector("#cpList");
  // 每条常用 prompt 最多显示多少行（超出以省略号结尾）：取自进阶设置，纯展示用。
  // 通过 CSS 变量传给 .cp-item-text 的 -webkit-line-clamp，见 app.css。
  const rawPreviewLines = parseInt(s.common_prompt_preview_lines, 10);
  const previewLines = Number.isFinite(rawPreviewLines)
    ? Math.min(50, Math.max(1, rawPreviewLines))
    : 10;
  mask.querySelector(".modal.common-prompt-modal")
    .style.setProperty("--cp-preview-lines", String(previewLines));

  function paintList() {
    listEl.innerHTML = "";
    const items = lib();
    if (!items.length) {
      listEl.innerHTML = `<div class="muted">${esc(t("全局常用prompt库为空：可点「直接输入」新建一条，或先到主界面「编辑全局常用prompt」新增条目。"))}</div>`;
      return;
    }
    items.forEach((entry) => {
      const item = document.createElement("div");
      item.className = "common-prompt-item" + (entry.id === selectedId ? " sel" : "");

      // 点文本 = 选取（与原逻辑一致）；行内按钮 stopPropagation，不会误触选取
      const txt = document.createElement("div");
      txt.className = "cp-item-text";
      txt.textContent = String(entry.text || "");

      const edit = document.createElement("button");
      edit.className = "btn small cp-item-edit";
      edit.type = "button";
      edit.textContent = t("编辑");
      edit.onclick = (e) => { e.stopPropagation(); editEntry(entry); };

      const del = document.createElement("button");
      del.className = "btn small danger cp-item-del";
      del.type = "button";
      del.textContent = t("删除");
      del.onclick = (e) => { e.stopPropagation(); removeEntry(entry); };

      const acts = document.createElement("div");
      acts.className = "cp-item-actions";
      acts.append(edit, del);

      item.append(txt, acts);
      item.onclick = () => { selectedId = entry.id; paintList(); };
      listEl.appendChild(item);
    });
  }
  paintList();

  // 行内「编辑」：直接改全局库里的这一条（指针不变，所有指向它的会话一起变）
  function editEntry(entry) {
    openCommonPromptEditor({
      title: t("编辑常用prompt"),
      initialText: entry.text,
      onSave: async (text) => {
        const cur = await getSettings();     // 取最新整份设置，spread 全量保存（ID06/ID87）
        const all = Array.isArray(cur.common_prompts) ? cur.common_prompts.slice() : [];
        const idx = all.findIndex(p => p.id === entry.id);
        if (idx < 0) throw new Error(t("这条常用 prompt 已不存在，请关闭后重新打开"));
        all[idx] = { ...all[idx], text };
        s = await saveSettings({ ...cur, common_prompts: all });
        paintList();
        // 本会话正指向这一条：指针没变，只是内容变了 —— 同步聊天页的灰字提示
        if (entry.id === curRef && onSaved) onSaved(entry.id, text);
        toast(t("已保存常用 prompt"));
      },
    });
  }

  // 行内「删除」：从全局库删除（多弹一次确认）；当前会话若正指向它，回到「未设置」
  async function removeEntry(entry) {
    const isCur = entry.id === curRef;
    const ans = await askConfirm(
      isCur
        ? t("确定删除这条常用 prompt（当前会话正在使用）？删除后，本会话和所有指向它的会话都会回到「未设置」。")
        : t("确定删除这条常用 prompt？删除后，指向它的会话会回到「未设置」。"),
      { buttons: [{ v: "no", label: t("取消") }, { v: "yes", label: t("删除"), danger: true }] },
    );
    if (ans !== "yes") return;
    try {
      const cur = await getSettings();
      const all = Array.isArray(cur.common_prompts) ? cur.common_prompts : [];
      s = await saveSettings({ ...cur, common_prompts: all.filter(p => p.id !== entry.id) });
      if (selectedId === entry.id) selectedId = "";
      paintList();
      if (isCur && onSaved) onSaved("", "");   // 指针解析不到 = 未设置（不需要清理任何其它会话）
      toast(isCur ? t("已删除该条常用 prompt，当前会话已回到「未设置」") : t("已删除该条常用 prompt"));
    } catch (e) { toast(e.message, true); }
  }

  const close = () => mask.remove();
  mask.querySelector("#cpCancel").onclick = close;
  mask.addEventListener("click", (e) => { if (e.target === mask) close(); });

  // 写入「本会话指向哪一条」的指针（空串 = 清空/未设置）
  const putRef = (ref) => api(
    `/api/agents/${encodeURIComponent(S.agentId)}/threads/${encodeURIComponent(S.threadId)}/common-prompt`,
    { method: "PUT", body: JSON.stringify({ ref }) },
  );

  // 「清空（不设置）」：该会话回到「未设置」，注入按钮变灰不可点
  mask.querySelector("#cpClear").onclick = async () => {
    try {
      await putRef("");
      close();
      if (onSaved) onSaved("", "");
      toast(t("已清空当前会话的常用 prompt"));
    } catch (e) { toast(e.message, true); }
  };

  // 「直接输入」：按钮（不再是蓝点单选）→ 打开独立编辑弹窗；保存后这是**新建的一条全局
  // 常用 prompt**，并让当前会话指向它（指针语义：以后在全局库里改，这里一起变）。
  mask.querySelector("#cpDirect").onclick = () => {
    openCommonPromptEditor({
      title: t("直接输入常用prompt"),
      initialText: "",
      onSave: async (text) => {
        const curSettings = await getSettings();
        const next = (Array.isArray(curSettings.common_prompts) ? curSettings.common_prompts.slice() : []);
        next.push({ id: "", text });   // id 由后端按内容生成稳定标识
        const saved = await saveSettings({ ...curSettings, common_prompts: next });
        const all = Array.isArray(saved.common_prompts) ? saved.common_prompts : [];
        const added = all[all.length - 1];   // 新条目追加在末尾
        if (!added || !added.id) throw new Error(t("新增常用 prompt 失败"));
        await putRef(added.id);
        close();
        if (onSaved) onSaved(added.id, added.text);
        toast(t("已保存当前会话的常用 prompt"));
      },
    });
  };

  mask.querySelector("#cpSave").onclick = async () => {
    const entry = lib().find(p => p.id === selectedId);
    if (!entry) { toast(t("请先选取一条常用 prompt"), true); return; }
    try {
      await putRef(entry.id);
      close();
      if (onSaved) onSaved(entry.id, entry.text);
      toast(t("已保存当前会话的常用 prompt"));
    } catch (e) { toast(e.message, true); }
  };
}

