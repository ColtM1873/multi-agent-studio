/* app_chat_actions.js — ID147 P6b
 * 从 app/static/js/app.js（基线 41111a4）原样抽出：消息撤回与主会话历史原地重载。
 * 原行范围：8902–9040
 */

"use strict";

/* ================= 消息撤回（只出现在最后一条用户消息的右下角）=================
   图标由后端 history_render 画在「整段历史最后一条 HumanMessage」上（子图历史 / 快照 /
   会话导出都不画，参考列由 history 接口的 ?retractable=0 关掉），点击走事件委托：
   历史在切视图 / 运行结束 / 撤回后都会被重渲染，逐节点绑 onclick 会丢。
   确认后调 POST /retract：后端按 checkpoint 序列从新到旧找到「第一个不包含这条
   HumanMessage 的 checkpoint」，把它之后的所有 checkpoint（含子 agent 的 namespace）
   从数据库真删除，然后前端原地重拉 /history。 */
document.addEventListener("click", async (e) => {
  const btn = e.target && e.target.closest && e.target.closest(".retract-btn");
  if (!btn) return;
  e.preventDefault();
  await retractLastUserMessage(btn);
});

async function retractLastUserMessage(btn) {
  if (S.view !== "chat" || !S.agentId || !S.threadId) return;
  // 只认主会话列里的图标：参考列 / 别处万一残留了按钮，也绝不能拿主会话的 id 去撤回。
  if (!btn || !btn.closest || !btn.closest("#historyMd")) return;
  const stream = activeSessionStream;
  if (stream && stream.isBusy()) {
    toast(t("回复还在进行中，请等它结束再撤回。"), true);
    return;
  }
  const pane = $("#historyPane");
  const agentId = S.agentId, threadId = S.threadId;
  // 把「图标所在那条消息的下标」带上：后端会校验它仍然是最后一条用户消息，防止
  // 期间历史被别的窗口改过、结果撤掉了比用户预期更多的内容。
  const block = btn.closest(".user-msg-block");
  const rawIndice = block ? block.getAttribute("data-msg-indice") : null;
  const expect = rawIndice == null || rawIndice === "" ? null : Number(rawIndice);
  const expectQs =
    expect == null || !isFinite(expect)
      ? ""
      : `?expect_last_human_indice=${encodeURIComponent(expect)}`;

  // 先只读预览这次撤回的结果。是否要额外提示「会清掉当前的所有消息」，只看预览里
  // 「撤回后还剩几条消息」——见下面的判定。
  let preview = null;
  try {
    preview = await api(
      `/api/agents/${encodeURIComponent(agentId)}/threads/${encodeURIComponent(threadId)}/retract/preview${expectQs}`
    );
  } catch (err) {
    preview = null; // 预览失败不影响撤回本身，退回通用文案
  }

  let promptText = t(
    "撤回会删除这条用户消息及其之后的所有消息：AI 回复、子 agent 的回复与工具调用记录都会一并消失，子 agent 的对话上下文也会同步回退到这条消息之前。此操作不可恢复，是否确认撤回？"
  );
  // 判定标准只看「撤回后还剩几条消息」：剩 0 条就说明当前的所有消息都会没，
  // 必须明确告知。它一次覆盖三种成因：
  //   · 正常会话撤回第一条消息 → 退到初始的空快照，消息全没了；
  //   · cleared_to_empty → 边界与当前历史之间有过批量裁剪，落成一条空消息链；
  //   · deleted_all → 每个 checkpoint 都含这条消息，整个会话的 checkpoint 全删。
  if (preview && Number(preview.remaining_messages) === 0) {
    promptText +=
      "\n\n" +
      t("注意：这次撤回会清掉当前的所有消息（不只是这条之后的），无法恢复。");
  }
  const ans = await askConfirm(promptText, {
    // 分屏时这条图标在主列：确认框也限制在主列内，不越过中间分隔线。
    scopeEl: pane ? pane.closest(".split-pane-wrap") : null,
    side: "main",
    buttons: [
      { v: "no", label: t("否") },
      { v: "yes", label: t("确认撤回"), danger: true },
    ],
  });
  if (ans !== "yes") return;

  let result = null;
  try {
    result = await api(
      `/api/agents/${encodeURIComponent(agentId)}/threads/${encodeURIComponent(threadId)}/retract`,
      {
        method: "POST",
        body: JSON.stringify(
          expect == null || !isFinite(expect) ? {} : { expect_last_human_indice: expect }
        ),
      }
    );
  } catch (err) {
    toast(t("撤回失败") + "：" + ((err && err.message) || ""), true);
    return;
  }
  // 前端缓存的「本轮开始前基线 / 流式 DOM」都属于撤回前的内容，必须整份丢掉，
  // 否则切出视图再回来会从 baseHtml 把旧内容渲染回去。
  if (stream) {
    stream.baseHtml = null;
    stream.historyMarkdown = "";
    stream.releaseReply();
  }
  await reloadChatHistoryInPlace();
  refreshSessions();
  if (result && result.verified === false) {
    toast(t("已撤回，但后端校验未通过，请检查历史是否正常（详见 logs/server.log）。"), true);
  } else if (result && result.deleted_all) {
    // 整条线程的 checkpoint 全删了（最早那条用户消息 / v1 导入的薄会话）：
    // 会话历史已经一条不剩，不能再用「删除这条及其之后」的说法。
    toast(t("已撤回：这个会话的历史已全部清空（不可恢复）。"));
  } else if (result && result.cleared_to_empty) {
    // 落空判定生效：后端没有停在边界那份上，而是补了一份空 checkpoint，历史被彻底清空。
    toast(t("已撤回：当前的所有消息已被清空（不会恢复被裁掉的旧对话）。"));
  } else {
    toast(t("已撤回这条消息及其之后的所有消息"));
  }
}

/* 原地重拉主会话历史（不动整页 render()，避免闪屏）：撤回 / 其它破坏性操作后复用。 */
async function reloadChatHistoryInPlace() {
  const historyEl = $("#historyMd");
  if (!historyEl || !S.agentId || !S.threadId) return;
  const base = `/api/agents/${encodeURIComponent(S.agentId)}/threads/${encodeURIComponent(S.threadId)}`;
  try {
    const h = await api(`${base}/history`);
    setHistoryHtml(historyEl, h.markdown);
    injectExportButtons(historyEl);
  } catch (e) {
    historyEl.innerHTML = `<div class="muted">${t("（无历史）")}</div>`;
  }
  // 子会话下拉按最新数据重建（撤回会把这一轮的子 agent checkpoint 一起删掉）。
  const sel = $("#subgraphSel");
  if (sel) {
    sel.value = "";
    while (sel.options.length > 1) sel.remove(1);
    try {
      const subs = await api(`${base}/subgraphs`);
      subs.forEach(s => { const o = document.createElement("option"); o.value = s.node_name; o.textContent = s.node_name; sel.appendChild(o); });
    } catch (e) { /* 无子图 */ }
  }
  // 落点：最后一条用户消息（也就是下一次还能继续撤回的那一条）。
  const blocks = historyEl.querySelectorAll(".user-msg-block");
  if (blocks.length) blocks[blocks.length - 1].scrollIntoView({ block: "start" });
  else {
    const pane = $("#historyPane");
    if (pane) pane.scrollTop = pane.scrollHeight;
  }
}

