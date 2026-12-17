/* app_core.js — ID147 P2
 * 从 app/static/js/app.js（基线 41111a4 的 1128–1457 行）原样抽出通用工具与浮层几何；
 * 另随迁 modalGeomScope / modalGeomKey（原 4623–4631 行的注释 + 定义）。
 * 加载顺序：app_i18n.js 之后、其它 app 业务脚本之前。
 */

"use strict";

/* ================= 工具 ================= */
const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

async function api(path, opts = {}) {
  const res = await fetch(path, { headers: { "Content-Type": "application/json" }, ...opts });
  if (!res.ok) {
    let body = null;
    try { body = await res.json(); } catch (e) {}
    const err = new Error((body && body.detail) || res.statusText);
    err.status = res.status;
    if (body) { err.code = body.code; err.retryable = body.retryable; }
    throw err;
  }
  return res.json();
}

function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

function brk(s) { return esc(s).replace(/\n/g, "<br>"); }

function toast(msg, isError = false) {
  let wrap = $(".toast-wrap");
  if (!wrap) { wrap = document.createElement("div"); wrap.className = "toast-wrap"; document.body.appendChild(wrap); }
  const el = document.createElement("div");
  el.className = "toast" + (isError ? " error" : "");
  el.textContent = msg;
  wrap.appendChild(el);
  setTimeout(() => el.remove(), 4000);
}

function esc(s) { return String(s ?? "").replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c])); }

/* ================= 浮层（弹窗）可拖动调整大小 / 移动 / 位置尺寸落盘 =================
   需求：所有可弹出的浮层都能拖动边缘改变大小——左上角拖动处管“上 / 左”，
   右下角拖动处管“右 / 下”；也可拖动标题移动位置。尺寸与位置持久记忆
   （存 localStorage，由 ui_prefs_bridge 落盘到后端），下次打开保持。
   位置以“占可移动范围（视口尺寸 - 浮层尺寸）的比例”存储，因此整个窗口放大/缩小时，
   浮层上下左右边距的比例保持不变、位置稳定，且始终被钳制在视口内、不会显示不全。 */
const MODAL_GEOM_KEY = "modal-geom";
const MODAL_MIN_W = 220, MODAL_MIN_H = 120, MODAL_MARGIN = 8;

function loadModalGeomMap() {
  try {
    const v = JSON.parse(localStorage.getItem(MODAL_GEOM_KEY) || "{}");
    return (v && typeof v === "object") ? v : {};
  } catch (e) { return {}; }
}
function saveModalGeom(key, geom) {
  if (!key) return;
  try {
    const map = loadModalGeomMap();
    map[key] = geom;
    localStorage.setItem(MODAL_GEOM_KEY, JSON.stringify(map));
  } catch (e) { /* ignore */ }
}

const _floatingPanels = [];

function enableFloatingResize(el, key, opts) {
  if (!el || el.dataset.floatingResize === "1") return;
  el.dataset.floatingResize = "1";
  key = modalGeomKey(key);
  opts = opts || {};
  const minW = opts.minW || MODAL_MIN_W;
  const minH = opts.minH || MODAL_MIN_H;
  const margin = MODAL_MARGIN;
  const vw = () => document.documentElement.clientWidth;
  const vh = () => document.documentElement.clientHeight;
  // 可选：把浮层限制在某个列容器内（分屏时由分裂按钮栏打开的浮层不允许跨过中间分隔线）
  const boundsEl = opts.boundsEl || null;
  const boundsRect = () => boundsEl
    ? boundsEl.getBoundingClientRect()
    : { left: 0, top: 0, width: vw(), height: vh() };
  // 列内浮层：列极窄（分屏 2:8）时允许缩到比全局下限更小，否则 min-width 会盖过
  // max-width，弹窗仍会越过竖直中线。非列内浮层保持原来的 220×120 下限。
  const minSize = (B) => boundsEl
    ? { w: Math.max(120, Math.min(minW, B.width - 2 * margin)), h: Math.max(80, Math.min(minH, B.height - 2 * margin)) }
    : { w: minW, h: minH };

  const stored = loadModalGeomMap()[key];
  let geom = (stored && typeof stored === "object") ? Object.assign({}, stored) : null;
  let curW = 0, curH = 0, curLeft = 0, curTop = 0;
  let materialized = false;

  const tl = document.createElement("div");
  tl.className = "float-resize-handle float-resize-tl";
  tl.title = t("拖动调整大小");
  const br = document.createElement("div");
  br.className = "float-resize-handle float-resize-br";
  br.title = t("拖动调整大小");
  el.appendChild(tl);
  el.appendChild(br);

  const syncHandles = () => {
    let left, top, right, bottom;
    if (materialized) { left = curLeft; top = curTop; right = curLeft + curW; bottom = curTop + curH; }
    else {
      const r = el.getBoundingClientRect();
      left = r.left; top = r.top; right = r.right; bottom = r.bottom;
    }
    tl.style.left = Math.round(left) + "px";
    tl.style.top = Math.round(top) + "px";
    br.style.left = Math.round(right) + "px";
    br.style.top = Math.round(bottom) + "px";
  };

  const apply = () => {
    el.style.position = "fixed";
    el.style.margin = "0";
    el.style.maxWidth = "none";
    el.style.maxHeight = "none";
    el.style.right = "auto";
    el.style.bottom = "auto";
    el.style.width = Math.round(curW) + "px";
    el.style.height = Math.round(curH) + "px";
    el.style.left = Math.round(curLeft) + "px";
    el.style.top = Math.round(curTop) + "px";
    syncHandles();
  };

  const layoutFromGeom = () => {
    const B = boundsRect();
    const mn = minSize(B);
    const maxW = Math.max(mn.w, B.width - 2 * margin);
    const maxH = Math.max(mn.h, B.height - 2 * margin);
    curW = Math.max(mn.w, Math.min(geom.w || maxW, maxW));
    curH = Math.max(mn.h, Math.min(geom.h || maxH, maxH));
    const fx = typeof geom.fx === "number" ? geom.fx : 0.5;
    const fy = typeof geom.fy === "number" ? geom.fy : 0.5;
    if (boundsEl) {
      const freeX = Math.max(0, B.width - 2 * margin - curW);
      const freeY = Math.max(0, B.height - 2 * margin - curH);
      curLeft = B.left + margin + fx * freeX;
      curTop = B.top + margin + fy * freeY;
    } else {
      const freeX = Math.max(0, B.width - curW);
      const freeY = Math.max(0, B.height - curH);
      curLeft = fx * freeX;
      curTop = fy * freeY;
      curLeft = Math.max(margin, Math.min(curLeft, Math.max(margin, vw() - curW - margin)));
      curTop = Math.max(margin, Math.min(curTop, Math.max(margin, vh() - curH - margin)));
    }
    materialized = true;
    apply();
  };

  const capture = () => {
    const B = boundsRect();
    const freeX = Math.max(0, B.width - curW);
    const freeY = Math.max(0, B.height - curH);
    if (boundsEl) {
      const innerX = Math.max(0, B.width - 2 * margin - curW);
      const innerY = Math.max(0, B.height - 2 * margin - curH);
      geom = {
        w: Math.round(curW), h: Math.round(curH),
        fx: innerX ? Math.min(Math.max(0, (curLeft - B.left - margin) / innerX), 1) : 0,
        fy: innerY ? Math.min(Math.max(0, (curTop - B.top - margin) / innerY), 1) : 0,
      };
      return;
    }
    geom = {
      w: Math.round(curW), h: Math.round(curH),
      fx: freeX ? Math.min(Math.max(0, curLeft / freeX), 1) : 0,
      fy: freeY ? Math.min(Math.max(0, curTop / freeY), 1) : 0,
    };
  };

  const materialize = () => {
    if (materialized) return;
    const r = el.getBoundingClientRect();
    const B = boundsRect();
    const mn = minSize(B);
    const maxW = Math.max(mn.w, (boundsEl ? B.width : vw()) - 2 * margin);
    const maxH = Math.max(mn.h, (boundsEl ? B.height : vh()) - 2 * margin);
    curW = Math.max(mn.w, Math.min(r.width || mn.w, maxW));
    curH = Math.max(mn.h, Math.min(r.height || mn.h, maxH));
    if (boundsEl) {
      curLeft = Math.min(Math.max(B.left + margin, r.left), Math.max(B.left + margin, B.left + B.width - curW - margin));
      curTop = Math.min(Math.max(B.top + margin, r.top), Math.max(B.top + margin, B.top + B.height - curH - margin));
    } else {
      curLeft = Math.min(Math.max(margin, r.left), Math.max(margin, vw() - curW - margin));
      curTop = Math.min(Math.max(margin, r.top), Math.max(margin, vh() - curH - margin));
    }
    capture();
    materialized = true;
    apply();
  };

  const startDrag = (e, mode) => {
    if (e.button != null && e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    materialize();
    const sx = e.clientX, sy = e.clientY;
    const s = { left: curLeft, top: curTop, w: curW, h: curH };
    const onMove = (ev) => {
      const dx = ev.clientX - sx, dy = ev.clientY - sy;
      const B = boundsRect();
      const mn = minSize(B);
      if (mode === "move") {
        curW = s.w; curH = s.h;
        curLeft = Math.min(Math.max(B.left + margin, s.left + dx), Math.max(B.left + margin, B.left + B.width - s.w - margin));
        curTop = Math.min(Math.max(B.top + margin, s.top + dy), Math.max(B.top + margin, B.top + B.height - s.h - margin));
      } else if (mode === "tl") {
        const right = s.left + s.w, bottom = s.top + s.h;
        curLeft = Math.min(Math.max(B.left + margin, s.left + dx), Math.max(B.left + margin, right - mn.w));
        curTop = Math.min(Math.max(B.top + margin, s.top + dy), Math.max(B.top + margin, bottom - mn.h));
        curW = right - curLeft;
        curH = bottom - curTop;
      } else { // br
        curLeft = s.left; curTop = s.top;
        curW = Math.min(Math.max(mn.w, s.w + dx), Math.max(mn.w, B.left + B.width - margin - s.left));
        curH = Math.min(Math.max(mn.h, s.h + dy), Math.max(mn.h, B.top + B.height - margin - s.top));
      }
      apply();
    };
    const onUp = () => {
      document.removeEventListener("pointermove", onMove);
      document.removeEventListener("pointerup", onUp);
      document.removeEventListener("pointercancel", onUp);
      document.body.classList.remove("floating-dragging");
      capture();
      saveModalGeom(key, geom);
    };
    document.addEventListener("pointermove", onMove);
    document.addEventListener("pointerup", onUp);
    document.addEventListener("pointercancel", onUp);
    document.body.classList.add("floating-dragging");
  };

  tl.addEventListener("pointerdown", (e) => startDrag(e, "tl"));
  br.addEventListener("pointerdown", (e) => startDrag(e, "br"));

  const dragBy = opts.dragBy || "h3";
  const title = dragBy ? el.querySelector(dragBy) : null;
  if (title) {
    title.classList.add("float-drag-handle");
    if (!title.title) title.title = t("拖动移动");
    title.addEventListener("pointerdown", (e) => {
      if (e.target.closest("button, a, input, select, textarea, .info-icon")) return;
      startDrag(e, "move");
    });
  }

  const onWindowResize = () => {
    if (!el.isConnected) return;
    if (materialized && geom) layoutFromGeom();
    else syncHandles();
  };
  _floatingPanels.push({ el, onWindowResize });

  if (window.ResizeObserver) {
    try {
      new ResizeObserver(() => { if (!materialized && el.isConnected) syncHandles(); }).observe(el);
    } catch (e) { /* ignore */ }
  }

  if (geom && geom.w > 0 && geom.h > 0) {
    layoutFromGeom();
  } else if (opts.materialize) {
    materialize();
    saveModalGeom(key, geom);
  } else {
    syncHandles();
  }
}

function repositionFloatingPanels() {
  for (let i = _floatingPanels.length - 1; i >= 0; i--) {
    const p = _floatingPanels[i];
    if (!p.el.isConnected) { _floatingPanels.splice(i, 1); continue; }
    try { p.onWindowResize(); } catch (e) { /* ignore */ }
  }
}
window.addEventListener("resize", repositionFloatingPanels);

/* 把浮层挂进某一列（分屏时由分裂按钮栏打开的浮层）：
   · mask 走列内绝对定位，弹窗在该列内居中；
   · 几何用 split:<side>:<name> 单独落盘，并始终夹在本列范围内。 */
function mountScopedModal(mask, scopeEl, side, name) {
  if (!scopeEl) { document.body.appendChild(mask); return; }
  mask.classList.add("modal-mask-scoped");
  scopeEl.appendChild(mask);
  const modal = mask.querySelector(".modal");
  if (modal) {
    modal.style.width = "min(760px, calc(100% - 24px))";
    enableFloatingResize(modal, `split:${side || "x"}:${name}`, { boundsEl: scopeEl });
  }
}

/* 自动为任何插入到 body 的 .modal-mask > .modal 启用上述能力（无需在每个弹窗里手动接线）。
   每个弹窗用 .modal 上的 data-modal-key 区分，以便分别记忆尺寸与位置。 */
const _floatingModalObserver = new MutationObserver((muts) => {
  for (const mut of muts) {
    if (!mut.addedNodes) continue;
    mut.addedNodes.forEach((n) => {
      if (n.nodeType !== 1 || !n.classList || !n.classList.contains("modal-mask")) return;
      const el = n.querySelector(".modal");
      if (!el) return;
      const key = el.dataset.modalKey || ("modal:" + (el.className || "").trim());
      enableFloatingResize(el, key, {});
    });
  }
});
if (document.body) _floatingModalObserver.observe(document.body, { childList: true });

/* 通用只读内容查看弹窗：在当前视窗内弹出，展示消息注入块 / 记忆附着等全文。
   bodyHtml 需为已转义好的 HTML；onClose 用于复位触发按钮的高亮态。 */
function showContentModal(title, bodyHtml, onClose) {
  const mask = document.createElement("div");
  mask.className = "modal-mask";
  mask.innerHTML = `<div class="modal content-view-modal" data-modal-key="contentView">
    <h3>${title || ""}</h3>
    <div class="modal-body content-view-body">${bodyHtml || ""}</div>
    <div class="modal-actions"><button class="btn primary" data-close>${t("关闭")}</button></div>
  </div>`;
  document.body.appendChild(mask);
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    mask.remove();
    if (onClose) onClose();
  };
  mask.querySelector("[data-close]").onclick = close;
  mask.addEventListener("click", (e) => { if (e.target === mask) close(); });
  return mask;
}

// 分屏视图里新开的浮层使用独立的 modal-geom 命名空间（"split:<原key>"），
// 与非分屏模式的位置/尺寸互不影响；列内 scoped 浮层自己带 split: 前缀，不再二次加。
let modalGeomScope = "";
function modalGeomKey(key) {
  if (!modalGeomScope || !key) return key;
  const text = String(key);
  if (text.startsWith("split:")) return text;
  return `${modalGeomScope}:${text}`;
}
