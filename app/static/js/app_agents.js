/* app_agents.js — ID147 P6b
 * 从 app/static/js/app.js（基线 41111a4）原样抽出：Agent 列表视图 renderAgents 与卡片动作（setDefault/deleteAgent）。
 * 原行范围：5688–5968、8775–8784
 */

"use strict";

/* ================= 视图1：Agent 列表 ================= */
async function renderAgents() {
  app.innerHTML = topbar();
  const view = document.createElement("div");
  view.className = "view";
  view.style.display = "flex";
  view.style.flexDirection = "column";
  app.appendChild(view);
  view.innerHTML = `
    <div style="display:flex;align-items:center;margin-bottom:20px;gap:12px;">
      <h2 class="section-title" style="margin:0;">${t("Multi-Agent 配置")}</h2>
      <div class="spacer" style="flex:1;"></div>
      <button class="btn small" id="langBtn" title="切换语言 / Switch language">${lang === "zh" ? "EN" : "中文"}</button>
      <button class="gear-btn" id="gearBtn" title="${t("系统设置")}">⚙️</button>
      <button class="btn small" id="importSessionBtn">${t("导入会话")}</button>
      <button class="btn small" id="editSensitiveBtn">${t("编辑敏感信息表单")}</button>
      <button class="btn small" id="editGlobalPromptBtn" style="display:none;">${t("编辑全局常用prompt")}</button>
      <button class="btn small" id="editDefaultBtn">${t("编辑默认配置")}</button>
      <button class="btn primary" id="newBtn">+ ${t("新建 multi-agent")}</button>
    </div>
    <div id="agentGridWrap" style="flex:1;overflow:auto;min-height:0;">
      <div id="agentGrid" class="card-grid"><div class="muted">${t("加载中…")}</div></div>
    </div>
    <div class="snapshot-drawer" id="agentsFooter">
      <button class="snapshot-handle" id="deletedAgentsHandle" type="button" style="display:none;">🗑️ ${t("查看已删除multi-agent的快照")}<span class="sw-label" id="deletedAgentsCount"></span></button>
      <button class="showhidden-zone" id="showHiddenAgentsZone" type="button" style="display:none;border-left:none;">
        <span class="sw-label" id="showHiddenAgentsLabel"></span>
        <span class="toggle"><input type="checkbox" id="showHiddenAgentsChk"><span class="track"></span></span>
      </button>
      <div class="snapshot-panel" id="deletedAgentsPanel" style="display:none;">
        <div class="snapshot-panel-head">
          <span class="snapshot-panel-title">🗑️ ${t("查看已删除multi-agent的快照")}</span>
          <button class="btn small" id="deletedAgentsClose">×</button>
        </div>
        <div class="snapshot-list" id="deletedAgentsList"><div class="muted">${t("加载中…")}</div></div>
      </div>
    </div>`;

  $("#newBtn").onclick = () => { S.editingDefault = false; S.agentId = null; S.editorReadOnly = false; S.view = "editor"; render(); };
  $("#editDefaultBtn").onclick = () => { S.editingDefault = true; S.agentId = null; S.editorReadOnly = false; S.view = "editor"; render(); };
  $("#editSensitiveBtn").onclick = () => openSensitiveForm();
  // 「导入会话」：与「导出会话」共用同一个总开关（关闭时隐藏按钮，后端也会拒绝）
  const importSessionBtn = $("#importSessionBtn");
  if (importSessionBtn) importSessionBtn.onclick = () => startImportSession();
  // 「编辑全局常用prompt」：显示与否由系统设置「开启常用prompt注入功能」决定（关闭时隐藏，数据保留）
  const globalPromptBtn = $("#editGlobalPromptBtn");
  if (globalPromptBtn) {
    globalPromptBtn.onclick = () => openGlobalPromptModal();
    try {
      const st = await getSettings();
      globalPromptBtn.style.display = st.common_prompt_enabled === false ? "none" : "";
      if (importSessionBtn) importSessionBtn.style.display = st.export_session_enabled === false ? "none" : "";
    } catch (e) {
      globalPromptBtn.style.display = "none";
      if (importSessionBtn) importSessionBtn.style.display = "none";
    }
  }
  $("#gearBtn").onclick = () => openSettings();
  $("#langBtn").onclick = () => setLang(lang === "zh" ? "en" : "zh");

  const hiddenKey = "hidden_agents";
  const showKey = "show_hidden_agents";
  const hiddenSet = new Set(JSON.parse(localStorage.getItem(hiddenKey) || "[]"));

  let agents;
  try { agents = await api("/api/agents"); }
  catch (e) { $("#agentGrid").innerHTML = `<div class="empty"><div class="big">⚠️</div>${esc(e.message)}</div>`; return; }

  // 复用已加载的 agents，仅原地重绘列表，避免整页 flash /「加载中」闪屏
  function drawAgentsBox() {
    const showNow = localStorage.getItem(showKey) === "1";
    const vis = showNow ? agents : agents.filter(a => !hiddenSet.has(a.agent_id));
    const hiddenCnt = agents.filter(a => hiddenSet.has(a.agent_id)).length;

    // 「显示隐藏multi-agent配置」仅在有隐藏项时才显示（与「显示隐藏对话」一致）
    if (hiddenCnt > 0) {
      $("#showHiddenAgentsChk").checked = showNow;
      $("#showHiddenAgentsLabel").textContent = t("显示隐藏multi-agent配置") + `（${hiddenCnt}）`;
      $("#showHiddenAgentsZone").style.display = "flex";
    } else {
      $("#showHiddenAgentsZone").style.display = "none";
    }
    updateAgentsFooter();

    if (!agents.length) {
      $("#agentGrid").innerHTML = `<div class="empty"><div class="big">📦</div>${t("还没有任何 multi-agent 配置")}<br/><br/><button class="btn primary" id="newBtn2">+ ${t("新建 multi-agent")}</button></div>`;
      const n = $("#newBtn2"); if (n) n.onclick = () => { S.editingDefault = false; S.agentId = null; S.editorReadOnly = false; S.view = "editor"; render(); };
      return;
    }

    if (!vis.length) {
      $("#agentGrid").innerHTML = `<div class="empty"><div class="big">📦</div>${t("所有 multi-agent 配置均已隐藏")}</div>`;
      return;
    }

    $("#agentGrid").innerHTML = vis.map(a => {
      const hidden = hiddenSet.has(a.agent_id);
      const state = agentSessionState(a.agent_id);
      const locked = !!state;
      const lockAttr = locked
        ? ` disabled title="${esc(t("该 multi-agent 还有进行中或待验收的会话，暂时不能隐藏或删除"))}"`
        : "";
      // 「编辑」在锁定时保持置灰外观，但依然可点：进入只读模式查看配置。
      const editLockAttr = locked
        ? ` aria-disabled="true" title="${esc(t("该 multi-agent 还有进行中或待验收的会话，点击以只读方式查看"))}"`
        : "";
      const subLine = a.sub_agents.length
        ? `${t("子 agent")}：${a.sub_agents.length} ${t("个")}（${a.sub_agents.map(s => esc(s.name)).join(t("、"))}）<br/>`
        : "";
      return `
      <div class="agent-card ${hidden ? "agent-hidden" : ""}" data-id="${esc(a.agent_id)}">
        ${agentRibbonsHTML()}
        <h3>${esc(a.name)}${hidden ? ` <span class="hidden-tag">${t("已隐藏")}</span>` : ""}</h3>
        <div class="agent-card-state">${runStateTagHtml(state, t("该 multi-agent 有会话正在进行"))}</div>
        <div class="meta">
          ${t("namespace")}：<code>${esc((a.postgres.store_namespace || []).join(",") || "—")}</code><br/>
          ${subLine}${t("主模型")}：<code>${esc(a.main_agent.llm_provider_name)}</code>
        </div>
        <div class="actions">
          <button class="btn card-btn card-btn-edit small${locked ? " is-locked" : ""}" data-act="edit"${editLockAttr}>${t("编辑")}</button>
          <button class="btn card-btn card-btn-default small" data-act="default">${t("设为默认")}</button>
          <button class="btn card-btn card-btn-hide small" data-act="hide"${lockAttr}>${hidden ? t("取消隐藏") : t("隐藏")}</button>
          <button class="btn card-btn card-btn-danger small" data-act="del"${lockAttr}>${t("删除")}</button>
        </div>
      </div>`;
    }).join("");

    $$(".agent-card").forEach(card => {
      const id = card.dataset.id;
      const name = agents.find(a => a.agent_id === id).name;
      card.addEventListener("click", e => { if (e.target.closest("button")) return; goThreads(id, name); });
      $$("button", card).forEach(btn => {
        btn.onclick = (e) => {
          e.stopPropagation();
          const act = btn.dataset.act;
          if (act === "edit") {
            S.editingDefault = false;
            S.agentId = id;
            S.editorReadOnly = !!agentSessionState(id);
            S.view = "editor";
            render();
          }
          else if (act === "default") setDefault(id);
          else if (act === "hide") {
            if (hiddenSet.has(id)) hiddenSet.delete(id);
            else hiddenSet.add(id);
            localStorage.setItem(hiddenKey, JSON.stringify([...hiddenSet]));
            drawAgentsBox();
          }
          else if (act === "del") deleteAgent(id, name);
        };
      });
    });
  }
  drawAgentsBox();

  $("#showHiddenAgentsChk").onchange = (e) => { localStorage.setItem(showKey, e.target.checked ? "1" : "0"); drawAgentsBox(); };
  $("#showHiddenAgentsZone").onclick = (e) => {
    e.preventDefault();
    const chk = $("#showHiddenAgentsChk");
    chk.checked = !chk.checked;
    chk.dispatchEvent(new Event("change"));
  };

  // ── 已删除 multi-agent 的快照抽屉 ─────────
  // 配置已被删除（或无法从 app 访问）的 agent，其快照仍留在 snapshots/ 下。
  // 这里把它们列出来，可就地展开看快照、删单个、或删掉该 agent 的全部快照。
  const delHandle = $("#deletedAgentsHandle");
  const delPanel = $("#deletedAgentsPanel");
  const delListEl = $("#deletedAgentsList");
  let deletedAgents = [];
  const expandedDirs = new Set();

  // 底部栏可见性：两个按钮都不可见时整条底栏隐藏；分隔线只在两者都可见时出现
  function updateAgentsFooter() {
    const sh = $("#showHiddenAgentsZone");
    const dh = $("#deletedAgentsHandle");
    const shVisible = sh.style.display !== "none";
    const dhVisible = dh.style.display !== "none";
    sh.style.borderLeft = (shVisible && dhVisible) ? "" : "none";
    $("#agentsFooter").style.display = (shVisible || dhVisible) ? "" : "none";
  }

  function renderDeletedAgentSnaps(dir, aName, container) {
    container.innerHTML = `<div class="muted" style="padding:8px 12px;">${t("加载中…")}</div>`;
    api(`/api/agents/${encodeURIComponent(dir)}/snapshots`).then(snaps => {
      if (!snaps.length) {
        container.innerHTML = `<div class="muted" style="padding:8px 12px;">${t("暂无快照")}</div>`;
        return;
      }
      container.innerHTML = snaps.map(s => `
        <div class="snapshot-row" data-sid="${esc(s.id)}">
          <div class="snapshot-info">
            <span class="snapshot-name">${esc(s.name || s.thread_id)}</span>
            <span class="snapshot-meta">${esc(s.created_at)} · ${s.total_messages} ${t("条消息")}</span>
          </div>
          <button class="btn card-btn card-btn-hide small" data-snap-rename="${esc(s.id)}">${t("重命名")}</button>
          <button class="btn card-btn card-btn-danger small" data-snap-del="${esc(s.id)}">${t("删除")}</button>
        </div>`).join("");
      $$(".snapshot-row", container).forEach(row => {
        const sid = row.dataset.sid;
        const snap = snaps.find(x => x.id === sid) || { id: sid };
        row.onclick = (e) => { if (e.target.closest("button")) return; goSnapshot(dir, aName, sid, true); };
        row.querySelector("[data-snap-rename]").onclick = (e) => {
          e.stopPropagation();
          openSnapshotRenameModal(dir, snap, () => renderDeletedAgentSnaps(dir, aName, container));
        };
        row.querySelector("[data-snap-del]").onclick = async (e) => {
          e.stopPropagation();
          if (!confirm(`${t("确定删除快照")}「${sid}」？${t("此操作不可撤销。")}`)) return;
          try {
            await api(`/api/agents/${encodeURIComponent(dir)}/snapshots/${encodeURIComponent(sid)}`, { method: "DELETE" });
            toast(t("已删除"));
            await refreshDeletedAgents();
          } catch (err) { toast(err.message, true); }
        };
      });
    }).catch(e => { container.innerHTML = `<div class="empty">${esc(e.message)}</div>`; });
  }

  function renderDeletedAgentsList() {
    if (!deletedAgents.length) {
      delListEl.innerHTML = `<div class="muted" style="padding:12px;">${t("暂无已删除的multi-agent")}</div>`;
      return;
    }
    delListEl.innerHTML = deletedAgents.map(a => `
      <div class="deleted-agent-item" data-dir="${esc(a.dir)}" data-name="${esc(a.name)}">
        <div class="deleted-agent-head">
          <button class="deleted-agent-toggle" type="button">
            <span class="snapshot-name">${esc(a.name)}</span>
            <span class="snapshot-meta">${a.count} ${t("个快照")}</span>
          </button>
          <button class="btn card-btn card-btn-danger small" data-del-all="${esc(a.dir)}">${t("删除全部快照")}</button>
        </div>
        <div class="deleted-agent-snaps" style="display:none;"></div>
      </div>`).join("");

    $$(".deleted-agent-item", delListEl).forEach(item => {
      const dir = item.dataset.dir;
      const aName = item.dataset.name;
      const snapsEl = item.querySelector(".deleted-agent-snaps");
      item.querySelector(".deleted-agent-toggle").onclick = () => {
        const open = snapsEl.style.display !== "none";
        if (open) { snapsEl.style.display = "none"; expandedDirs.delete(dir); return; }
        snapsEl.style.display = "";
        expandedDirs.add(dir);
        renderDeletedAgentSnaps(dir, aName, snapsEl);
      };
      item.querySelector("[data-del-all]").onclick = async (e) => {
        e.stopPropagation();
        if (!confirm(`${t("确定删除该 multi-agent 的全部快照")}「${aName}」？${t("此操作不可撤销。")}`)) return;
        try {
          await api(`/api/deleted-agents/${encodeURIComponent(dir)}/snapshots`, { method: "DELETE" });
          toast(t("已删除"));
          await refreshDeletedAgents();
        } catch (err) { toast(err.message, true); }
      };
    });

    // 刷新后恢复仍在的展开项
    $$(".deleted-agent-item", delListEl).forEach(item => {
      const dir = item.dataset.dir;
      if (expandedDirs.has(dir)) {
        const snapsEl = item.querySelector(".deleted-agent-snaps");
        snapsEl.style.display = "";
        renderDeletedAgentSnaps(dir, item.dataset.name, snapsEl);
      }
    });
  }

  async function refreshDeletedAgents() {
    try { deletedAgents = await api("/api/deleted-agents"); }
    catch (e) { deletedAgents = []; }
    const dirs = new Set(deletedAgents.map(a => a.dir));
    [...expandedDirs].forEach(d => { if (!dirs.has(d)) expandedDirs.delete(d); });
    delHandle.style.display = deletedAgents.length ? "" : "none";
    $("#deletedAgentsCount").textContent = deletedAgents.length ? `（${deletedAgents.length}）` : "";
    updateAgentsFooter();
    renderDeletedAgentsList();
  }

  delHandle.onclick = () => {
    const open = delPanel.style.display !== "none";
    delPanel.style.display = open ? "none" : "";
    if (!open) refreshDeletedAgents();
  };
  $("#deletedAgentsClose").onclick = () => { delPanel.style.display = "none"; };

  refreshDeletedAgents();
}

async function setDefault(id) {
  try { const cfg = await api("/api/agents/" + encodeURIComponent(id)); await api("/api/default", { method: "PUT", body: JSON.stringify(cfg) }); toast(t("已设为默认配置")); }
  catch (e) { toast(e.message, true); }
}
async function deleteAgent(id, name) {
  if (!confirm(`${t("确定删除配置")}「${name}」？\n（${t("不会删除数据库里的会话历史")}）`)) return;
  try { await api("/api/agents/" + encodeURIComponent(id), { method: "DELETE" }); toast(t("已删除")); renderAgents(); }
  catch (e) { toast(e.message, true); }
}

