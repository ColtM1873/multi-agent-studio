/* app_markdown.js — ID147 P3
 * 从 app/static/js/app.js（基线 41111a4 的 2908–4581 行）原样抽出：
 * markdown-it/KaTeX 初始化、公式与用户消息渲染、配对符号着色、md 渲染颜色、renderMd。
 * 加载顺序：app_core.js 之后、其它 app 业务脚本之前；依赖 vendor 的 markdown-it/KaTeX 等已加载。
 */

"use strict";

/* ================= Markdown 渲染器 ================= */
const md = window.markdownit ? (() => {
  const inst = window.markdownit({
    html: true,
    linkify: true,
    breaks: true,
    highlight(code, lang) {
      if (lang && window.hljs && window.hljs.getLanguage(lang)) {
        try { return '<pre class="hljs"><code>' + window.hljs.highlight(code, { language: lang }).value + "</code></pre>"; } catch (e) {}
      }
      return '<pre class="hljs"><code>' + inst.utils.escapeHtml(code) + "</code></pre>";
    },
  });
  // CJK 强调补丁：CommonMark 的侧翼规则在中文里会误伤——
  // `这是**"引用"**` 中 `**` 左侧是汉字（非空白/标点）、右侧是引号（标点），
  // 会被判为「不能开启」，导致加粗失效。这里放宽：只要一侧是 CJK 字符、另一侧是标点，
  // 就允许该 `*`/`**`/`_` 开启或闭合（纯 ASCII 场景不受影响，仍按 CommonMark 处理）。
  if (inst.inline && inst.inline.State) {
    const isCjkChar = (cp) => cp > 0 && (
      (cp >= 0x2E80 && cp <= 0x303F) || (cp >= 0x3040 && cp <= 0x30FF) ||
      (cp >= 0x3400 && cp <= 0x4DBF) || (cp >= 0x4E00 && cp <= 0x9FFF) ||
      (cp >= 0xAC00 && cp <= 0xD7AF) || (cp >= 0xF900 && cp <= 0xFAFF) ||
      (cp >= 0xFE10 && cp <= 0xFE4F) || (cp >= 0xFF00 && cp <= 0xFFEF) ||
      (cp >= 0x20000 && cp <= 0x2FA1F) ||
      cp === 0x2018 || cp === 0x2019 || cp === 0x201C || cp === 0x201D ||
      cp === 0x2013 || cp === 0x2014 || cp === 0x2026 || cp === 0x00B7
    );
    const isPunctCp = (cp) => cp > 0 && /\p{P}/u.test(String.fromCodePoint(cp));
    const cpBefore = (s, i) => {
      if (i <= 0) return -1;
      const c = s.charCodeAt(i - 1);
      if (c >= 0xDC00 && c <= 0xDFFF && i >= 2) {
        const p = s.charCodeAt(i - 2);
        if (p >= 0xD800 && p <= 0xDBFF) return (p - 0xD800) * 0x400 + (c - 0xDC00) + 0x10000;
      }
      return c;
    };
    const cpAfter = (s, i) => {
      if (i >= s.length) return -1;
      const c = s.charCodeAt(i);
      if (c >= 0xD800 && c <= 0xDBFF && i + 1 < s.length) {
        const n = s.charCodeAt(i + 1);
        if (n >= 0xDC00 && n <= 0xDFFF) return (c - 0xD800) * 0x400 + (n - 0xDC00) + 0x10000;
      }
      return c;
    };
    const origScanDelims = inst.inline.State.prototype.scanDelims;
    inst.inline.State.prototype.scanDelims = function (start, canSplitWord) {
      const res = origScanDelims.call(this, start, canSplitWord);
      if (res.can_open && res.can_close) return res;
      const before = cpBefore(this.src, start);
      const after = cpAfter(this.src, start + res.length);
      let canOpen = res.can_open, canClose = res.can_close;
      if (!canOpen && isCjkChar(before) && isPunctCp(after)) canOpen = true;
      if (!canClose && isPunctCp(before) && isCjkChar(after)) canClose = true;
      if (canOpen !== res.can_open || canClose !== res.can_close) {
        return { can_open: canOpen, can_close: canClose, length: res.length };
      }
      return res;
    };
  }
  if (window.texmath && window.katex) {
    try {
      inst.use(window.texmath, {
        engine: window.katex,
        delimiters: ["dollars", "brackets"],
        katexOptions: { throwOnError: false },
      });
    } catch (e) {}
  }
  if (window.katex) {
    // 让独占一行的 \[...\] / $$...$$ 成为 paragraph 的终止符：
    // 否则 paragraph 会连行吞掉它们，texmath 的 block 规则没机会在行首生效。
    inst.block.ruler.before("paragraph", "math_block_line", function (state, startLine, endLine, silent) {
      const start = state.bMarks[startLine] + state.tShift[startLine];
      const max = state.eMarks[startLine];
      const line = state.src.slice(start, max);
      const isBracketStart = line.length >= 2 && line.charCodeAt(0) === 92 && line[1] === "[";
      const isDollarStart = line.startsWith("$$");
      if (!isBracketStart && !isDollarStart) return false;
      // 行首是公式开始（单行或多行）就终止 paragraph，交给 texmath 的 block 规则跨行匹配
      if (silent) return true;
      let content = null;
      if (isBracketStart && line.endsWith("\\]") && line.length >= 4) {
        content = line.slice(2, -2);
      } else if (isDollarStart && line.endsWith("$$") && line.length >= 4) {
        content = line.slice(2, -2);
      }
      if (content === null) return false;
      const token = state.push("math_block_line", "math", 0);
      token.content = content;
      token.block = true;
      token.map = [startLine, startLine + 1];
      state.line = startLine + 1;
      return true;
    }, { alt: ["paragraph", "reference", "blockquote", "list"] });
    inst.renderer.rules.math_block_line = function (tokens, idx) {
      try {
        return window.katex.renderToString(tokens[idx].content, { displayMode: true, throwOnError: false });
      } catch (e) {
        return esc(tokens[idx].content);
      }
    };
    // 行内 \[...\] 兜底：texmath 的 brackets 只有 \(...\) 行内规则，没有 \[...\] 行内规则，
    // 导致 \[...\] 出现在段落中间（非独占一行）时被 escape 规则吃掉反斜杠、按原文显示。
    inst.inline.ruler.before("escape", "math_inline_bracket", function (state, silent) {
      const pos = state.pos;
      const src = state.src;
      if (src.charCodeAt(pos) !== 92 || src[pos + 1] !== "[") return false;
      const close = src.indexOf("\\]", pos + 2);
      if (close === -1) return false;
      const nl = src.indexOf("\n", pos);
      if (nl !== -1 && close > nl) return false;
      const content = src.slice(pos + 2, close).trim();
      if (!silent) {
        const token = state.push("math_inline_bracket", "math", 0);
        token.content = content;
        token.markup = "\\[";
      }
      state.pos = close + 2;
      return true;
    });
    inst.renderer.rules.math_inline_bracket = function (tokens, idx) {
      try {
        return window.katex.renderToString(tokens[idx].content, { displayMode: false, throwOnError: false });
      } catch (e) {
        return esc(tokens[idx].content);
      }
    };
  }
  return inst;
})() : null;
/* 裸公式识别：模型偶尔不带 $/\( 分隔符直接输出 LaTeX（如 s_{t+1}=f(s_t,a_t)）。
   按启发式把「强信号」片段包裹成 \(...\) 交给 KaTeX；强信号 = \命令 或 花括号/数字上下标。
   激进模式（aggressive=true）：额外支持单字符上下标（V_φ、V^π）、希腊字母与 Unicode 数学符号，
   并把「看起来是公式」的代码块 / 行内代码去掉代码标记后一并识别。 */
function isBareMathChar(c, aggressive) {
  if (!c) return false;
  if (/[A-Za-z0-9_^{}().,=+\-*/<>|'~]/.test(c)) return true;
  if (aggressive && /[\u00c0-\u024f\u0370-\u03ff\u1f00-\u1fff\u2200-\u22ff≈≠≤≥±−×÷⋅∞∑∫√∂∇∈∉⊂⊃∪∩→←↔∅∀∃∝∼≃≅≡≪≫]/.test(c)) return true;
  return false;
}
function isBareMathOp(c, aggressive) {
  if (!c) return false;
  // 注意：不把表格分隔符 | 当作可跨空格的运算符，否则会吞掉 markdown 表格的竖线
  if (/[=+\-*/<>,^_]/.test(c)) return true;
  if (aggressive && /[−≈≠≤≥±×÷⋅Σ∑∫∏∐]/.test(c)) return true;
  return false;
}
/* 需要参数的 LaTeX 命令。`\mathcal D`、`\sqrt 2` 这类「命令 + 空格 + 参数」的写法如果在
   空格处截断，KaTeX 会因为缺参数把命令原样画出来（正文色，但用户看到的就是 `\mathcal`
   这串反斜杠），所以这些命令要跨过空格把参数一起纳入公式。 */
const LATEX_ARG_CMDS = "mathcal|mathbb|mathbf|mathrm|mathit|mathsf|mathtt|text|operatorname|sqrt|hat|bar|vec|tilde|dot|ddot|overline|underline|widehat|widetilde|left|right|big|Big|bigg|Bigg|pmod|bmod";
/* 二元运算符类的命令：`\cdot v_j(x)` 里命令后的空格不是断点，公式应当继续。 */
const LATEX_BINOP_CMDS = "cdot|times|div|pm|mp|ast|star|circ|bullet|cup|cap|setminus|oplus|otimes|odot|wedge|vee|land|lor|leq|geq|neq|approx|equiv|simeq|cong|propto|subset|supset|subseteq|supseteq|in|notin|ni|to|rightarrow|leftarrow|leftrightarrow|Rightarrow|Leftarrow|Leftrightarrow|mapsto|implies|iff|prec|succ|parallel|perp|mid";
const LATEX_CONT_CMD_RE = new RegExp("^\\\\(?:" + LATEX_ARG_CMDS + "|" + LATEX_BINOP_CMDS + ")$");
/* k 位置起是不是一个「英文单词」（≥2 个小写字母，且后面不是 _ ^ { ( [ 数字这类数学续接）：
   命令后空格续接时遇到普通单词就停下（`x \in support` 不该把 support 吃进公式）。 */
function isPlainWordAt(s, k) {
  let j = k;
  while (j < s.length && /[a-z]/.test(s[j])) j++;
  if (j - k < 2) return false;
  return !/[_\^{(\[0-9]/.test(s[j] || "");
}
function bareMathSeedEnd(s, i, aggressive) {
  const c = s[i];
  if (c === undefined) return -1;
  if (c === "\\") {
    const m = /\\[A-Za-z]+/.exec(s.slice(i));
    return m ? i + m[0].length : -1;
  }
  const seedStart = aggressive
    ? /[A-Za-z0-9\u00c0-\u024f\u0370-\u03ff)\]}]/
    : /[A-Za-z0-9)\]}]/;
  if (!seedStart.test(c)) return -1;
  const nxt = s[i + 1];
  if (nxt !== "_" && nxt !== "^") return -1;
  const after = s[i + 2];
  if (after === "{") {
    let j = i + 3, depth = 1;
    while (j < s.length && depth > 0) {
      if (s[j] === "{") depth++;
      else if (s[j] === "}") depth--;
      j++;
    }
    return depth === 0 ? j : -1;
  }
  if (/[0-9]/.test(after || "")) return i + 3;
  if (aggressive && after && !/\s/.test(after)) {
    // 单字符上下标（V_φ、s_t）；若下划线后是整词（user_name）则视为 snake_case，不当公式
    const afterAfter = s[i + 3];
    if (!/[A-Za-z0-9]/.test(after) || !/[A-Za-z0-9]/.test(afterAfter || "")) return i + 3;
  }
  return -1;
}
function matchOpenBraceLeft(s, closeIdx) {
  let depth = 0;
  for (let j = closeIdx; j >= 0; j--) {
    const c = s[j];
    if (c === "\n") return -1;
    if (c === "}") depth++;
    else if (c === "{") { depth--; if (depth === 0) return j; }
  }
  return -1;
}
function bareMathExpandLeft(s, start, aggressive) {
  while (start > 0) {
    const c = s[start - 1];
    if (c === "}") {
      // 左侧是花括号组：整组纳入，避免公式从组中间开始导致括号不配平
      const open = matchOpenBraceLeft(s, start - 1);
      if (open >= 0) { start = open; continue; }
    }
    if (isBareMathChar(c, aggressive)) { start--; continue; }
    if (c === " " || c === "\t") {
      let k = start - 1;
      while (k > 0 && (s[k] === " " || s[k] === "\t")) k--;
      const leftCh = s[k];
      if (!isBareMathChar(leftCh, aggressive)) break;
      if (isBareMathOp(leftCh, aggressive)) { start = k; continue; }
      if (s[start] === "\\") {
        // 段首是「命令 + 空格 + 操作数」时（如 `\mathcal D`），左侧若是一个英文单词
        // （≥2 个字母，如 `support of \mathcal D` 里的 `of`）就不要并进公式：否则单词会
        // 变成数学斜体、还丢掉词间空格。单个字母 / 数字（`a \cdot b`、`2 \sqrt x`）仍合并。
        let cs = start + 1;
        while (cs < s.length && /[A-Za-z]/.test(s[cs])) cs++;
        if (LATEX_CONT_CMD_RE.test(s.slice(start, cs))) {
          let ws = k;
          while (ws >= 0 && /[A-Za-z]/.test(s[ws])) ws--;
          if (k - ws >= 2) break;
        }
        start = k;
        continue;
      }
    }
    break;
  }
  return start;
}
function bareMathExpandRight(s, end, aggressive) {
  let depth = 0;
  while (end < s.length) {
    const c = s[end];
    if (depth > 0) {
      // 已在未闭合的 {} 内：一路吞到配对为止（允许中文/空格等任意非换行字符），保证花括号配平
      if (c === "\n") break;
      if (c === "{") depth++;
      else if (c === "}") depth--;
      end++;
      continue;
    }
    if (c === "{") { depth++; end++; continue; }
    if (isBareMathChar(c, aggressive)) { end++; continue; }
    if (c === "\\" && /[A-Za-z]/.test(s[end + 1] || "")) {
      end += 2;
      while (end < s.length && /[A-Za-z]/.test(s[end])) end++;
      continue;
    }
    if (c === " " || c === "\t") {
      let k = end;
      while (k < s.length && (s[k] === " " || s[k] === "\t")) k++;
      const prev = s[end - 1];
      const nxt = s[k];
      const prevOk = isBareMathOp(prev, aggressive);
      const nxtOk = isBareMathOp(nxt, aggressive) || (nxt === "\\" && /[A-Za-z]/.test(s[k + 1] || ""));
      if (prevOk || nxtOk) { end = k; continue; }
      // 「命令 + 空格 + 操作数」：`\mathcal D` / `\cdot v_j(x)` 不能被空格切开
      let cs = end - 1;
      while (cs >= 0 && /[A-Za-z]/.test(s[cs])) cs--;
      const cmdTail = cs >= 0 && s[cs] === "\\" ? s.slice(cs, end) : "";
      if (LATEX_CONT_CMD_RE.test(cmdTail) && nxt && /[A-Za-z0-9{[(\\]/.test(nxt) && !isPlainWordAt(s, k)) {
        end = k;
        continue;
      }
    }
    break;
  }
  while (end > 0 && (s[end - 1] === " " || s[end - 1] === "\t")) end--;
  return end;
}
/* 把公式片段里的中文/CJK 连续段包成 \text{...}，让 KaTeX 以正体排版（纯 CJK 段不含 LaTeX 特殊字符，无需转义） */
function cjkToLatexText(s) {
  return s.replace(/[\u3000-\u303f\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\uff00-\uffef]+/g, (m) => "\\text{" + m + "}");
}
/* 判断代码（代码块 / 行内代码）内容是否「像公式」：只有含明确数学信号才去掉代码标记，
   避免把普通代码当公式。仅激进模式使用。 */
const MATH_LIKE_RE = /\\(?:frac|sqrt|sum|prod|int|iint|oint|alpha|beta|gamma|delta|epsilon|varepsilon|zeta|eta|theta|vartheta|iota|kappa|lambda|mu|nu|xi|pi|rho|sigma|tau|upsilon|phi|varphi|chi|psi|omega|Gamma|Delta|Theta|Lambda|Xi|Pi|Sigma|Phi|Psi|Omega|mathbb|mathcal|mathbf|mathrm|text|cdot|times|div|pm|mp|leq|geq|neq|approx|equiv|in|notin|subset|supset|cup|cap|infty|partial|nabla|forall|exists|to|rightarrow|leftarrow|leftrightarrow|begin|end)\b/;
function isMathLikeText(t) {
  const core = String(t == null ? "" : t);
  if (!core.trim()) return false;
  if (/[\u0370-\u03ff\u1f00-\u1fff\u2200-\u22ff]/.test(core)) return true;
  if (/[≈≠≤≥±−×÷⋅∞∑∫√∂∇∈∉⊂⊃∪∩→←↔∅∀∃∝∼≃≅≡≪≫]/.test(core)) return true;
  if (/[\^_]\{/.test(core)) return true;
  if (MATH_LIKE_RE.test(core)) return true;
  return false;
}
/* 按 CommonMark 围栏规则把字符串切成「普通文本 / 围栏代码块」片段：
   开启围栏必须在行首（最多 3 个前导空格），闭合围栏必须是同种字符且不短于开启围栏。
   绝不能再用全局正则 ```` ```...``` ```` 盲配——正文 / HTML 块里偶然出现的单个 ```
   （例如工具结果里转义后仍保留的说明文字）会与真正的围栏错配，配对整体错位后
   激进模式会把「真围栏 + 假围栏」之间的普通文本误判为公式代码块并删掉标记，
   遗留一个孤立围栏；markdown-it 会把该孤立围栏当作代码块开头，把其后所有内容
   （含后续消息的 HTML）全部吞进代码块。 */
function splitFencedCode(s) {
  const lines = s.split("\n");
  const parts = [];
  let segStart = 0;
  let i = 0;
  while (i < lines.length) {
    const open = /^( {0,3})(`{3,}|~{3,})(.*)$/.exec(lines[i]);
    if (open && !(open[2][0] === "`" && open[3].indexOf("`") !== -1)) {
      const ch = open[2][0];
      const len = open[2].length;
      let j = i + 1;
      for (; j < lines.length; j++) {
        const close = /^( {0,3})(`{3,}|~{3,})[ \t]*$/.exec(lines[j]);
        if (close && close[2][0] === ch && close[2].length >= len) break;
      }
      if (j < lines.length) {
        if (i > segStart) parts.push({ type: "text", text: lines.slice(segStart, i).join("\n") });
        parts.push({ type: "code", raw: lines.slice(i, j + 1).join("\n"), inner: lines.slice(i + 1, j).join("\n") });
        i = j + 1;
        segStart = i;
        continue;
      }
    }
    i++;
  }
  if (segStart < lines.length) parts.push({ type: "text", text: lines.slice(segStart).join("\n") });
  return parts;
}
/* HTML 块 / 标签整体不进「裸公式识别」：markdown-it 对 HTML 块是原样透传（不做 inline
   解析），在块内插入 `\(...\)` 永远不会被渲染成公式，只会变成可见的坏文本；更严重的是
   标签里的 `>`、属性里的字符都是「数学字符」，会被 bareMathExpandLeft/Right 吞进公式，
   把标签与属性写坏。历史渲染里的用户消息就是 `<div … data-summary="…">` +
   `<blockquote class="user-msg-quote">` 组成的 HTML 块——一旦开标签被改写，
   `applyUserMathToHistoryHtml` 的 `(<blockquote class="user-msg-quote…">)` 就匹配不上，
   整条用户消息漏渲染公式，还会把 `\(`、`\)` 字面量漏到界面上。
   这里只做「等长遮罩」（把字符换成 \u0001），位置与原文一一对应，裸公式扫描跳过这些区间，
   最后仍从原始串重建输出，HTML 逐字节不变。 */
const HTML_BLOCK_TAGS = /^(?:address|article|aside|base|basefont|blockquote|body|caption|center|col|colgroup|dd|details|dialog|dir|div|dl|dt|fieldset|figcaption|figure|footer|form|frame|frameset|h[1-6]|head|header|hr|html|iframe|legend|li|link|main|menu|menuitem|nav|noframes|ol|optgroup|option|p|param|search|section|summary|table|tbody|td|tfoot|th|thead|title|tr|track|ul)$/i;
function maskHtmlForBareMath(s) {
  const chars = s.split("");
  const MASK = "\u0001";
  const maskLine = (start, len) => { for (let k = start; k < start + len; k++) chars[k] = MASK; };
  let pos = 0;
  let inBlock = false;
  let prevBlank = true;
  for (const line of s.split("\n")) {
    const trimmed = line.trim();
    if (inBlock) {
      if (trimmed) maskLine(pos, line.length);
      else inBlock = false;
    } else {
      const m = /^ {0,3}<(\/?)([A-Za-z][A-Za-z0-9-]*)/.exec(line);
      // 与 markdown-it 的 html_block 规则对齐：块级标签（type 6）与 script/pre/style/textarea
      // （type 1）可以打断段落；其它「整行只有一个标签」的写法（type 7）只在空行之后开启。
      const startsBlock =
        (m && HTML_BLOCK_TAGS.test(m[2])) ||
        /^ {0,3}<(?:script|pre|style|textarea)\b/i.test(line) ||
        (prevBlank && /^ {0,3}<(?:\/?[A-Za-z]|!|\?)/.test(line));
      if (startsBlock) {
        inBlock = true;
        maskLine(pos, line.length);
      }
    }
    prevBlank = !trimmed;
    pos += line.length + 1;
  }
  return chars.join("");
}
function autodetectMath(text, aggressive) {
  const stash = [];
  const P = "\u0001";
  const keep = (m) => { stash.push(m); return P + (stash.length - 1) + P; };
  let s = String(text == null ? "" : text).replace(/\r\n?/g, "\n");
  if (aggressive) {
    // 代码块 / 行内代码：内容像公式就去掉代码标记让公式参与识别，否则按原样保护
    s = splitFencedCode(s)
      .map((p) => (p.type === "code" ? (isMathLikeText(p.inner) ? p.inner : keep(p.raw)) : p.text))
      .join("\n");
    s = s.replace(/`([^`\n]*)`/g, (m, inner) => (isMathLikeText(inner) ? inner : keep(m)));
  } else {
    s = splitFencedCode(s)
      .map((p) => (p.type === "code" ? keep(p.raw) : p.text))
      .join("\n");
    s = s.replace(/`[^`\n]*`/g, keep);
  }
  s = s.replace(/\$\$[\s\S]*?\$\$/g, keep);
  s = s.replace(/\\\[[\s\S]*?\\\]/g, keep);
  s = s.replace(/\\\([^\n]*?\\\)/g, keep);
  s = s.replace(/\$[^$\n]*?\$/g, keep);
  // 保护 markdown 强调标记的连续运行（** / __ / ~~），避免被裸公式识别吞掉而破坏加粗/斜体；
  // 必须在代码块保护之后执行，否则代码块内的占位符无法被最终还原。单字符 * / _ 仍作数学字符。
  s = s.replace(/\*{2,}/g, keep);
  s = s.replace(/_{2,}/g, keep);
  s = s.replace(/~{2,}/g, keep);

  // 裸公式识别只在「非 HTML」区域里进行（scan 是等长遮罩副本，输出仍从 s 重建）。
  const scan = maskHtmlForBareMath(s);
  const spans = [];
  for (let i = 0; i < scan.length; i++) {
    const se = bareMathSeedEnd(scan, i, aggressive);
    if (se < 0) continue;
    const start = bareMathExpandLeft(scan, i, aggressive);
    const end = bareMathExpandRight(scan, se, aggressive);
    if (start >= end) { i = se - 1; continue; }
    if (scan.slice(start, end).indexOf(P) !== -1) { i = se - 1; continue; }
    spans.push({ start, end });
    i = end - 1;
  }
  spans.sort((a, b) => a.start - b.start);
  const merged = [];
  for (const sp of spans) {
    const last = merged[merged.length - 1];
    if (last && sp.start <= last.end) last.end = Math.max(last.end, sp.end);
    else merged.push({ start: sp.start, end: sp.end });
  }
  let out = "", pos = 0;
  for (const sp of merged) {
    const raw = s.slice(sp.start, sp.end);
    if (raw.trim() === "") continue;
    // 花括号配平校验：不平衡（被截断/未闭合）就不包裹，避免 KaTeX 红色错误框
    const bare = raw.replace(/\\[{}]/g, "");
    if ((bare.match(/\{/g) || []).length !== (bare.match(/\}/g) || []).length) continue;
    out += s.slice(pos, sp.start) + "\\(" + cjkToLatexText(raw) + "\\)";
    pos = sp.end;
  }
  out += s.slice(pos);
  return out.replace(new RegExp(P + "(\\d+)" + P, "g"), (m, idx) => stash[+idx]);
}
function bareMathEnabled() { return !!(settingsCache && settingsCache.bare_math_detect); }
function aggressiveMathEnabled() { return !!(settingsCache && settingsCache.aggressive_math_detect); }

/* ================= 用户消息（HumanMessage）公式渲染 =================
   需求：流式回显与历史渲染里的用户消息也要渲染公式，渲染方式由「裸公式识别 /
   激进公式渲染」设置决定；消息发送框（输入框）始终不渲染。
   - 开关：系统设置 → 公式识别 →「渲染用户消息中的公式」（默认开启）。
   - 用户消息其余部分保持纯文本：这里**不跑整个 markdown-it**（否则 `*`/`#`/列表/
     行首缩进都会被当语法，破坏 ID09 的空白保留），只把公式片段交给 KaTeX，
     其余字符照常 esc()，与原来的纯文本回显等价。
   - 显式分隔符（$$…$$、\[…\]、\(…\)、$…$）始终渲染（与 renderMd 里的 texmath 一致）；
     开「裸公式识别」后再识别无分隔符公式；「激进公式渲染」再放宽（含代码块去壳）。 */
function userMsgMathEnabled() {
  return !!(settingsCache && settingsCache.render_user_message_math);
}
/* 用户消息里的加粗记号（**xxx**）：只渲染这一种 markdown（标题 / 列表 / 代码等
   一律不渲染，避免破坏界面整齐）。开关默认开启。 */
function userMsgBoldEnabled() {
  return !!(settingsCache && settingsCache.render_user_message_bold);
}
/* 用户消息的「纯文本段」输出：整体 esc（HTML 安全）后把 **…** 换成 <strong>，
   最后把换行转成 <br>。加粗允许跨行（markdown 语义），也允许跨公式——公式在
   正文里先被替换成占位符，所以 `**a $x$ b**` 能整体加粗。__x__ 刻意不处理
   （与 Python 的 __init__ 这类标识符冲突）。 */
function formatUserPlainText(text) {
  let out = esc(text);
  if (userMsgBoldEnabled()) out = out.replace(/\*\*([^*]+?)\*\*/g, "<strong>$1</strong>");
  return out.replace(/\n/g, "<br>");
}
/* 扫描围栏代码块区间：行首（≤3 空格）开启、同字符且不短于开启才能闭合（与
   splitFencedCode 的 CommonMark 规则一致）。未闭合的围栏不返回区间（按普通文本处理）。
   额外给出围栏行的精确范围（openEnd / closeStart / closeEnd），供激进模式「去壳」时
   只删围栏行、保留换行。 */
function scanFencedRanges(raw) {
  const ranges = [];
  const lines = raw.split("\n");
  let pos = 0, open = null;
  for (const line of lines) {
    if (open) {
      const close = /^( {0,3})(`{3,}|~{3,})[ \t]*$/.exec(line);
      if (close && close[2][0] === open.ch && close[2].length >= open.len) {
        ranges.push({
          start: open.start,
          end: pos + line.length,
          innerStart: open.bodyStart,
          innerEnd: Math.max(open.bodyStart, pos - 1),
          openEnd: open.start + open.lineLen,
          closeStart: pos,
          closeEnd: pos + line.length,
        });
        open = null;
      }
    } else {
      const m = /^( {0,3})(`{3,}|~{3,})(.*)$/.exec(line);
      if (m && !(m[2][0] === "`" && m[3].indexOf("`") !== -1)) {
        open = { ch: m[2][0], len: m[2].length, start: pos, lineLen: line.length, bodyStart: pos + line.length + 1 };
      }
    }
    pos += line.length + 1;
  }
  return ranges;
}
/* 在用户消息原文里找出所有公式片段，返回 { segs, drops }：
   - segs：公式片段 [{start, end, tex, display}]（按 start 升序）；
   - drops：输出时要删掉的区间（激进模式下被「去壳」的围栏行 / 行内代码反引号）。
   用「等长遮罩」保证扫描位置与原文一一对应：代码块 / 已识别的公式被替换成 \u0001，
   后续扫描既不会重复识别，也不会跨过它们乱合并。 */
function findUserMathSegments(raw) {
  const aggressive = aggressiveMathEnabled();
  const bare = aggressive || bareMathEnabled();
  const n = raw.length;
  const chars = raw.split("");
  const drops = [];
  const mask = (a, b) => {
    const from = Math.max(0, a), to = Math.min(n, b);
    for (let k = from; k < to; k++) chars[k] = "\u0001";
  };
  const drop = (a, b) => {
    if (b > a) drops.push({ start: a, end: b });
    mask(a, b);
  };
  // 1) 围栏代码块：非激进模式整段跳过；激进模式「像公式」的代码块去壳（只删围栏行）
  for (const rg of scanFencedRanges(raw)) {
    const inner = raw.slice(rg.innerStart, rg.innerEnd);
    if (aggressive && isMathLikeText(inner)) {
      drop(rg.start, rg.openEnd);
      drop(rg.closeStart, rg.closeEnd);
    } else {
      mask(rg.start, rg.end);
    }
  }
  // 2) 行内代码：与围栏代码同样的策略
  chars.join("").replace(/`([^`\n]*)`/g, (m, inner, off) => {
    if (aggressive && isMathLikeText(inner)) {
      drop(off, off + 1);
      drop(off + m.length - 1, off + m.length);
    } else {
      mask(off, off + m.length);
    }
    return m;
  });
  const segs = [];
  const push = (start, end, tex, display) => {
    segs.push({ start, end, tex, display });
    mask(start, end);
  };
  // 3) 显式分隔符公式：长的先扫（$$ / \[ 之后才是 $ / \(），扫到即遮罩，避免嵌套重识别
  for (const spec of [
    { re: /\$\$([\s\S]*?)\$\$/g, display: true },
    { re: /\\\[([\s\S]*?)\\\]/g, display: true },
    { re: /\\\(([^\n]*?)\\\)/g, display: false },
    { re: /\$([^$\n]*?)\$/g, display: false },
  ]) {
    const src = chars.join("");
    src.replace(spec.re, (m, inner, off) => {
      if (!inner.trim()) return m;
      if (src.slice(off, off + m.length).indexOf("\u0001") !== -1) return m;
      push(off, off + m.length, inner, spec.display);
      return m;
    });
  }
  // 3.5) 保护连续的强调标记（** / __ / ~~）：用户消息按纯文本显示，这些符号本身
  // 没有 markdown 语义，但绝不能被裸公式识别吞进公式里（否则用户看到的符号会丢）。
  chars.join("").replace(/\*{2,}|_{2,}|~{2,}/g, (m, off) => {
    mask(off, off + m.length);
    return m;
  });
  // 4) 裸公式（无分隔符）：复用 autodetectMath 的种子 / 扩展函数，语义与 AI 消息一致
  if (bare) {
    const work = chars.join("");
    const spans = [];
    for (let i = 0; i < work.length; i++) {
      const se = bareMathSeedEnd(work, i, aggressive);
      if (se < 0) continue;
      const start = bareMathExpandLeft(work, i, aggressive);
      const end = bareMathExpandRight(work, se, aggressive);
      if (start >= end) { i = se - 1; continue; }
      if (work.slice(start, end).indexOf("\u0001") !== -1) { i = se - 1; continue; }
      spans.push({ start, end });
      i = end - 1;
    }
    spans.sort((a, b) => a.start - b.start);
    const merged = [];
    for (const sp of spans) {
      const last = merged[merged.length - 1];
      if (last && sp.start <= last.end) last.end = Math.max(last.end, sp.end);
      else merged.push({ start: sp.start, end: sp.end });
    }
    for (const sp of merged) {
      const seg = raw.slice(sp.start, sp.end);
      if (!seg.trim()) continue;
      // 花括号配平校验：不平衡（被截断/未闭合）就不渲染，避免 KaTeX 红色错误框
      const bareBraces = seg.replace(/\\[{}]/g, "");
      if ((bareBraces.match(/\{/g) || []).length !== (bareBraces.match(/\}/g) || []).length) continue;
      push(sp.start, sp.end, cjkToLatexText(seg), false);
    }
  }
  segs.sort((a, b) => a.start - b.start);
  drops.sort((a, b) => a.start - b.start);
  return { segs, drops };
}
function renderTexHtml(tex, display) {
  if (window.katex) {
    try {
      // 用户自己写的 LaTeX 往往不如模型规范，解析错误是常态：
      // - errorColor 设为 inherit，KaTeX 的错误渲染不再用红色（默认 #cc0000）；
      // - strict 设为 ignore，避免在控制台反复教育用户「这样写不合法」。
      // throwOnError:false 时 KaTeX 会把原始 LaTeX 原样显示出来，这正是期望行为。
      let html = window.katex.renderToString(tex, {
        displayMode: !!display,
        throwOnError: false,
        errorColor: "inherit",
        strict: "ignore",
      });
      // 错误渲染还会带 title="ParseError: ..." 的悬停提示（等于在教用户怎么写），
      // 用户消息只需要「允许错误」：去掉这个提示，保留原 LaTeX 文本。
      html = html.replace(/(<span class="katex-error"[^>]*?)\s+title="[^"]*"/, "$1");
      return html;
    } catch (e) {}
  }
  return esc(display ? "$$" + tex + "$$" : "$" + tex + "$");
}
/* 多行 LaTeX：\\ 换行、\newline / \cr、以及 aligned / array / cases 这类环境。
   它们在 KaTeX 里会排成多行，放进「消息目录」的单行摘要会把目录项撑高，所以
   目录场景回退为原文文本（历史区仍正常渲染多行公式）。 */
function isMultiLineTex(tex) {
  const s = String(tex || "");
  if (/\\\\/.test(s)) return true;
  if (/\\(?:newline|cr)\b/.test(s)) return true;
  if (/\\begin\s*\{/.test(s)) return true;
  return false;
}
/* 消息目录摘要只渲染前这么多个字符内的公式：目录项是单行 + 省略号，抽屉再宽
   也显示不了这么多（13px 字体下一行也就百来个字符）；超长用户消息（几千字 +
   几十个公式）全量 KaTeX 渲染会把目录打开变慢，其余部分保持原文文本即可。 */
const DIR_LABEL_MATH_CHARS = 800;
/* 消息目录多行摘要：先把「完全空行」去掉——用户写消息时常用连续回车分组，
   但目录每项能显示的行数有限，空行会白白占掉行数。
   · 统一换行符；
   · 去掉每行行尾空白（含行内只有空格 / 制表符 / 全角空格 / 不换行空格的行，
     这些行会变成真空行；`[^\S\n]` 排除换行，避免把换行本身吃掉）；
   · 连续两个及以上换行压成一个（即连续空行只留一个换行）。
   行首缩进不动，保留原有的结构感。 */
function compactMsgDirectoryLines(text) {
  return String(text == null ? "" : text)
    .replace(/\r\n?/g, "\n")
    .replace(/[^\S\n]+$/gm, "")
    .replace(/\u200b+$/gm, "")
    .replace(/\n{2,}/g, "\n");
}
/* 消息目录每一项的显示文字：
   - 消息原本有任何字符（哪怕只有空格 / 制表符 / 全角空格）→ 按上面的压缩结果显示；
     压缩后可能为空，此时目录项仍然保留（显示为空白条目、可点击跳转），
     不能因为「压成空」就把这一项丢掉；
   - 只有消息本身完全是空串时，才用「（空消息）」占位。 */
function msgDirectoryItemLabel(raw, multi, emptyText) {
  const text = String(raw == null ? "" : raw);
  if (!text.length) return emptyText || "";
  return multi ? compactMsgDirectoryLines(text).trim() : text.replace(/\s+/g, " ").trim();
}
/* 把一条用户消息的原文渲染成 HTML：公式 → KaTeX，其余 → 纯文本（换行仍是 <br>）。
   inlineOnly：消息目录那种「必须单行」的场景，把块级公式也按行内渲染，并把
   多行公式（\\ / aligned 等）回退为原文，避免撑破单行目录项。 */
function renderUserMsgText(text, inlineOnly) {
  const raw = String(text == null ? "" : text).replace(/\r\n?/g, "\n");
  if (!userMsgMathEnabled() || !md) return formatUserPlainText(raw);
  const { segs, drops } = findUserMathSegments(raw);
  if (!segs.length && !drops.length) return formatUserPlainText(raw);
  // 把「公式片段」和「要删掉的片段（激进去壳）」按原文位置合并成一条事件流
  const marks = [];
  for (const d of drops) marks.push({ start: d.start, end: d.end, drop: true });
  for (const sg of segs) marks.push({ start: sg.start, end: sg.end, seg: sg });
  marks.sort((a, b) => a.start - b.start);
  const renderLimit = inlineOnly ? DIR_LABEL_MATH_CHARS : Infinity;
  // 公式先渲染成 HTML、正文里先用占位符占位：这样加粗记号可以跨公式配对
  // （**a $x$ b** 整体加粗），最后再统一还原公式 HTML（与 autodetectMath 同一套路）。
  const formulas = [];
  let body = "", pos = 0;
  for (const mk of marks) {
    if (mk.start < pos) continue;
    body += esc(raw.slice(pos, mk.start));
    if (!mk.drop) {
      if (mk.start >= renderLimit || (inlineOnly && isMultiLineTex(mk.seg.tex))) {
        // 单行摘要里不排多行公式 / 不再渲染过长消息尾部的公式：保留原文，交给 CSS 省略号截断
        body += esc(raw.slice(mk.start, mk.end));
      } else {
        body += "\u0002" + formulas.length + "\u0002";
        formulas.push(renderTexHtml(mk.seg.tex, !inlineOnly && mk.seg.display));
      }
    }
    pos = mk.end;
  }
  body += esc(raw.slice(pos));
  if (userMsgBoldEnabled()) body = body.replace(/\*\*([^*]+?)\*\*/g, "<strong>$1</strong>");
  body = body.replace(/\u0002(\d+)\u0002/g, (m, i) => formulas[+i] || "");
  return body.replace(/\n/g, "<br>");
}
/* 后端历史渲染把用户消息输出成 <blockquote class="user-msg-quote">转义文本</blockquote>
   （换行是 <br>）。这里把它还原成原文，再按上面的规则重新渲染公式；其它结构一律不动。

   ⚠ blockquote 里除了用户正文，还可能夹着**后端注入的真按钮**（是 HTML 片段，不是
   用户输入）：记忆附着按钮在正文最前面（ID58），撤回按钮在正文最后面（ID133：`float:right`
   必须放正文之后才落右下角）。它们必须在「反转义 → 重新 esc」之前先剥出来原样保留，
   否则会和正文一起被 esc 成字面文本——界面上只剩一段 `<button …>↩</button>` 死文本、
   没有可点的按钮（这就是 ID133/ID134 撤回图标的实际故障形态）。 */
function unescapeUserQuoteHtml(html) {
  return String(html)
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&");
}
function applyUserMathToHistoryHtml(html) {
  if (html.indexOf("user-msg-quote") === -1) return html;
  const mathOn = userMsgMathEnabled();
  return html.replace(
    /(<blockquote class="user-msg-quote[^"]*">)([\s\S]*?)(<\/blockquote>)/g,
    (m, open, body, close) => {
      // 记忆附着的按钮在 blockquote 内部最前面，必须原样保留
      let btn = "";
      const bm = /^<button\b[\s\S]*?<\/button>/.exec(body);
      if (bm) { btn = bm[0]; body = body.slice(bm[0].length); }
      // 撤回按钮在 blockquote 内部最末尾，同样原样保留（只在真的有这个按钮时才剥，
      // 用 class 精确匹配，避免误吃正文里可能出现的其它 button 片段）
      let tail = "";
      const tm = /(<button\b[^>]*\bclass="retract-btn"[^>]*>[\s\S]*?<\/button>)\s*$/.exec(body);
      if (tm) { tail = tm[1]; body = body.slice(0, tm.index); }
      const raw = unescapeUserQuoteHtml(body);
      // 把原文挂到 blockquote 上：消息目录的「单条多行显示」要保留原始换行，
      // 而 data-summary 是为单行摘要折过行的，不能再还原。（换行写成 &#10;，
      // 属性值保持单行源码；浏览器 dataset 读出来仍是换行。）
      const openTag = open.slice(0, -1) + ` data-user-text="${esc(raw).replace(/\n/g, "&#10;")}">`;
      if (!raw.trim() || !mathOn) return openTag + btn + body + tail + close;
      return openTag + btn + renderUserMsgText(raw) + tail + close;
    }
  );
}
/* ===== 暂不启用：前端「$ 公式守卫」 =====
   背景：曾试图在这里把「明显不是公式」的 `$...$` 转义掉，避免 PDF 转换出的乱码
   （如 `1$#"$`）被 texmath 当公式渲染出 KaTeX ParseError。后经确认：
   - 该报错出现在 VSCode 的 Markdown 预览里，与本项目的会话渲染链路无关；
   - PDF 转换侧已在后端把表格单元格里的 `$` 转义成 `\$`，新转换结果不再含裸 `$`。
   因此**会话界面（历史/流式/快照）的渲染模式保持原样，不启用这段守卫**。
   若将来需要，在 renderMd 里对 autodetectMath 的结果套一层 sanitizeMathDollars 即可。
function isGarbageMathContent(inner) {
  if (!inner || !inner.trim()) return true;
  // 真正的 HTML 标签（如表格里的 <br>）——不是 `$x<y$` 这种正常不等式
  if (/<[a-zA-Z][a-zA-Z0-9]*(\s|\/|>)/.test(inner)) return true;
  // LaTeX 里裸出现的 # % &（`\%` 这种转义过的合法写法不算）
  if (/(?<!\\)[#%&]/.test(inner)) return true;
  if (/[\u0000-\u0008\u000b\u000c]/.test(inner)) return true;
  return false;
}
function sanitizeMathDollars(text) {
  const src = String(text == null ? "" : text);
  if (src.indexOf("$") === -1) return src;
  const displays = [];
  let s = src.replace(/\$\$[\s\S]*?\$\$/g, (m) => {
    displays.push(m);
    return "\u0002" + (displays.length - 1) + "\u0002";
  });
  s = s.replace(/(^|[^\\])\$([^$\n]*?)\$/g, (m, pre, inner) => {
    return isGarbageMathContent(inner) ? pre + "\\$" + inner + "\\$" : m;
  });
  return s.replace(/\u0002(\d+)\u0002/g, (m, idx) => displays[+idx]);
}
   ===== 暂不启用结束 ===== */
/* 模型在思考/正文里写出 `<title>`、`<script>`、`<style>`、`<textarea>` 这类字面量时，
   markdown-it（html:true）会把它当成真正的 HTML 透传；而这些是 raw-text 元素：一旦没有
   闭合标签，浏览器会把**它之后的所有内容**都当成该元素的文本吞掉、不再渲染——症状就是
   「流式或快照渲染到某句话突然停住，后面全都不出现」。在 renderMd 入口统一把它们降级成
   普通字符（`&lt;`，浏览器显示出来仍是 `<`）。
   只针对 raw-text 元素与 `<!--` 注释：服务端 history_render 生成的 div/details/summary
   等展示标签不受影响，数学比较写法（`a < b`）也不受影响。 */
const RAW_TEXT_TAG_RE = /<(?=\/?(?:title|textarea|script|style|xmp|iframe|noembed|noframes|plaintext|noscript)\b|!--)/gi;
function guardRawTextTags(s) {
  return String(s == null ? "" : s).replace(RAW_TEXT_TAG_RE, "&lt;");
}
/* ================= 配对符号着色（输入栏 / 编辑弹窗 / 渲染消息共用） =================
   需求：()[]{}<>、/* *\/、LaTeX 的 $ $$ \( \) \[ \] \| \Vert | 按嵌套层级多色显示；同一父括号下的
   同级同色、父与子（以及同一条嵌套链上的任意两层）颜色不同；用户可在设置里自定义
   颜色池（默认用程序内置色板，对用户不可见）。
   实现要点：
   · 扫描器只识别符号、绝不修改原文本；着色只包一层 inline span（只改 color），
     不改变字体、空白与布局；
   · 渲染消息走「HTML 层 DOM 文本节点」着色，必须在 md / KaTeX 渲染之后执行，
     此时 $$ 已被公式渲染吃掉、代码围栏已变成 <pre><code>，不会误判 markdown 语法；
   · 输入栏 / 编辑弹窗走「透明 textarea + 底层 mirror」，mirror 必须与 textarea 同字体、
     同内边距、同换行规则；
   · 颜色索引 = (顶层序号 + 嵌套深度) % 色板长度：同级同色；父子取色板相邻索引
     （色板已按感知距离排序，相邻 = 对比鲜明）；同一条链在色板长度内不重复。
   · 中文全角括号由两个颜色池各自的开关控制，默认关闭。 */
const PAIR_DEFAULT_PALETTE = ["#2563eb", "#4d7c0f", "#dc2626", "#0e7490", "#c026d3", "#059669", "#b45309", "#7c3aed"];
const PAIR_POOL_KEY = { render: "pair-colors-render", input: "pair-colors-input" };
const PAIR_FULLWIDTH_KEY = { render: "pair-colors-render-fullwidth", input: "pair-colors-input-fullwidth" };
// 输入侧「染色符号加粗显示」：默认开。只作用于输入框 / 编辑弹窗的彩色镜像，
// 用 text-stroke 描边加粗（不改变字形宽度，避免与 textarea 的光标错位）。
const PAIR_BOLD_KEY = "pair-bold-input";
const PAIR_POOL_MAX = 64;
const PAIR_MIRROR_TEXT_LIMIT = 200000; // 输入框 mirror 上限；超过后退化为纯文本镜像
// 注意：渲染侧不做任何「长度上限」跳过。历史/快照这类大容器走 pairLazyColorize：
// 先插入未着色的 HTML，再按「可见优先 + 空闲分批」着色，
// 所以整篇长度不再决定「有没有颜色」，只决定什么时候着色。
const PAIR_ASCII_OPEN = { "(": "round", "[": "square", "{": "curly" };
const PAIR_ASCII_CLOSE = { ")": "round", "]": "square", "}": "curly" };
// LaTeX 定界符尺寸命令：\left...\right 与 \bigl...\bigr 系列。这些命令连同紧跟的
// 定界符（( [ \{ | \| . 等）作为一个配对符号整体着色；命令后必须不是字母，
// 否则 \leftarrow / \rightarrow 这类命令会被误判。
const PAIR_TEX_LEFT_CMDS = ["\\biggl", "\\Biggl", "\\bigl", "\\Bigl", "\\left"];
const PAIR_TEX_RIGHT_CMDS = ["\\biggr", "\\Biggr", "\\bigr", "\\Bigr", "\\right"];
const PAIR_TEX_DELIM_CHARS = "([{|<)]}>";
function pairTexSizeCmdAt(src, i) {
  const matches = (cmd) => {
    if (!src.startsWith(cmd, i)) return false;
    const after = i + cmd.length;
    return !(after < src.length && /[A-Za-z]/.test(src[after]));
  };
  for (const cmd of PAIR_TEX_LEFT_CMDS) if (matches(cmd)) return { open: true, len: cmd.length };
  for (const cmd of PAIR_TEX_RIGHT_CMDS) if (matches(cmd)) return { open: false, len: cmd.length };
  return null;
}
function pairTexDelimiterLen(src, i) {
  if (i >= src.length) return 0;
  const ch = src[i];
  if (ch === "\\") {
    const nx = src[i + 1];
    return (nx === "{" || nx === "}" || nx === "|" || nx === ".") ? 2 : 0;
  }
  return PAIR_TEX_DELIM_CHARS.includes(ch) ? 1 : 0;
}
/* 范数 / 双竖线定界符：\| \Vert \lVert \rVert 是同一个可见符号（KaTeX 一律渲染成
   U+2225 ∥，并非 U+2223 ∣，后者是单竖线 |x| 的形态）。它们没有「固定的开/闭写法」，
   开闭由当前栈顶判定（与 $ 同一套规则）；整条命令（\lVert 是 6 个字符）作为一个
   配对符号整体着色，和 \{ 的「整对一起上色」保持一致。 */
const PAIR_TEX_NORM_CMDS = ["\\lVert", "\\rVert", "\\Vert"];
const PAIR_NORM_VISIBLE = "\u2225";
/* 单竖线（绝对值 / 取模 |x|）的可见形态：KaTeX 把 |、\left|、\lvert、\vert、\mid
   一律渲染成 U+2223 ∣（实测确认，\left| 也不是 ASCII 的 |），所以渲染侧只认这个字符。 */
const PAIR_BAR_VISIBLE = "\u2223";
function pairTexNormCmdLen(src, i) {
  if (src[i] !== "\\") return 0;
  if (src[i + 1] === "|") return 2; // \|
  for (const cmd of PAIR_TEX_NORM_CMDS) {
    if (!src.startsWith(cmd, i)) continue;
    // 命令后必须不是字母，否则 \Vertx / \lVertex 这类会被误判（同 \leftarrow 的防呆）。
    const after = i + cmd.length;
    if (after < src.length && /[A-Za-z]/.test(src[after])) continue;
    return cmd.length;
  }
  return 0;
}
const PAIR_FULLWIDTH_OPEN = { "（": "）", "【": "】", "《": "》", "〈": "〉", "「": "」", "『": "』", "〔": "〕" };
const PAIR_FULLWIDTH_CLOSE = {};
for (const _pairOpenCh of Object.keys(PAIR_FULLWIDTH_OPEN)) {
  PAIR_FULLWIDTH_CLOSE[PAIR_FULLWIDTH_OPEN[_pairOpenCh]] = _pairOpenCh;
}
const PAIR_BLOCK_TAGS = new Set([
  "P", "LI", "H1", "H2", "H3", "H4", "H5", "H6", "PRE", "BLOCKQUOTE",
  "TD", "TH", "DT", "DD", "CAPTION", "SUMMARY", "DIV", "SECTION", "ARTICLE",
  "TABLE", "UL", "OL", "DETAILS", "FIGURE", "FIGCAPTION", "ASIDE", "HEADER",
  "FOOTER", "NAV", "MAIN",
]);
const PAIR_DOM_SKIP_SELECTOR = ".katex-mathml, annotation, script, style, template, textarea, title, svg";
const PAIR_HINT_RE = /[()\[\]{}<>$\\\/（）【】《》〈〉「」『』〔〕|\u2223\u2225]/;

function normalizePairColor(value, fallback) {
  let text = String(value == null ? "" : value).trim();
  if (!text) return fallback;
  if (!text.startsWith("#")) text = "#" + text;
  if (/^#[0-9a-f]{3}$/i.test(text)) {
    text = "#" + text.slice(1).split("").map(ch => ch + ch).join("");
  }
  return /^#[0-9a-f]{6}$/i.test(text) ? text.toLowerCase() : fallback;
}

/* 读用户颜色池：归一、去重、限量。空数组 = 使用程序内置色板。 */
function pairPool(scope) {
  const key = PAIR_POOL_KEY[scope] || PAIR_POOL_KEY.render;
  let raw = [];
  try { raw = JSON.parse(localStorage.getItem(key) || "[]"); } catch (e) { raw = []; }
  if (!Array.isArray(raw)) return [];
  const out = [];
  const seen = new Set();
  for (const item of raw) {
    const color = normalizePairColor(item, null);
    if (!color || seen.has(color)) continue;
    seen.add(color);
    out.push(color);
    if (out.length >= PAIR_POOL_MAX) break;
  }
  return out;
}

function pairFullwidth(scope) {
  const key = PAIR_FULLWIDTH_KEY[scope] || PAIR_FULLWIDTH_KEY.render;
  return localStorage.getItem(key) === "1";
}

function pairBoldEnabled() {
  return localStorage.getItem(PAIR_BOLD_KEY) !== "0";
}

function applyPairBold() {
  document.documentElement.classList.toggle("pair-bold-input", pairBoldEnabled());
}

/* CIE Lab 感知距离：用于把色板排成「相邻索引对比最强」的顺序。
   输入输出都是 #rrggbb；距离越大越容易区分。 */
function pairHexToRgb(hex) {
  const text = normalizePairColor(hex, "#000000").slice(1);
  return [0, 2, 4].map(i => parseInt(text.slice(i, i + 2), 16) / 255);
}
function pairRgbToLab(rgb) {
  const lin = rgb.map(v => (v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4)));
  const r = lin[0], g = lin[1], b = lin[2];
  let x = (r * 0.4124 + g * 0.3576 + b * 0.1805) / 0.95047;
  let y = (r * 0.2126 + g * 0.7152 + b * 0.0722) / 1.0;
  let z = (r * 0.0193 + g * 0.1192 + b * 0.9505) / 1.08883;
  const f = v => (v > 0.008856 ? Math.cbrt(v) : 7.787 * v + 16 / 116);
  x = f(x); y = f(y); z = f(z);
  return [116 * y - 16, 500 * (x - y), 200 * (y - z)];
}
function pairLabDistance(a, b) {
  const la = pairRgbToLab(pairHexToRgb(a));
  const lb = pairRgbToLab(pairHexToRgb(b));
  return Math.hypot(la[0] - lb[0], la[1] - lb[1], la[2] - lb[2]);
}
/* 最远点遍历：每次都挑「与已选集合最小距离最大」的颜色。
   注意这只是排序、不是优先级——用户池里的每个颜色都会被循环使用。 */
function pairContrastOrder(colors) {
  const rest = colors.slice();
  if (rest.length <= 2) return rest;
  const out = [rest.shift()];
  while (rest.length) {
    let bestIndex = 0;
    let bestScore = -1;
    for (let i = 0; i < rest.length; i++) {
      let nearest = Infinity;
      for (const chosen of out) nearest = Math.min(nearest, pairLabDistance(rest[i], chosen));
      if (nearest > bestScore) { bestScore = nearest; bestIndex = i; }
    }
    out.push(rest.splice(bestIndex, 1)[0]);
  }
  return out;
}

/* 有效色板：用户池优先；不足 8 色时补程序内置色（仅用于保证对比度与层级不重复）。
   结果按 localStorage 原始串缓存：输入/渲染每帧都会取色板，避免重复做 Lab 排序。 */
const pairPaletteMemo = {
  render: { sig: null, palette: null },
  input: { sig: null, palette: null },
};
function buildPairPalette(scope) {
  const poolKey = PAIR_POOL_KEY[scope] || PAIR_POOL_KEY.render;
  const sig = (localStorage.getItem(poolKey) || "") + "\u0001";
  const memo = pairPaletteMemo[scope] || pairPaletteMemo.render;
  if (memo.sig === sig) return memo.palette;
  const user = pairPool(scope);
  let palette;
  if (!user.length) {
    palette = PAIR_DEFAULT_PALETTE.slice();
  } else {
    const base = user.slice();
    const seen = new Set(base);
    for (const color of PAIR_DEFAULT_PALETTE) {
      if (base.length >= 8) break;
      if (!seen.has(color)) { seen.add(color); base.push(color); }
    }
    palette = pairContrastOrder(base);
  }
  memo.sig = sig;
  memo.palette = palette;
  return palette;
}

/* 把两套色板写进根节点 CSS 变量（输入 / 渲染各自独立，互不影响）。 */
function applyPairPaletteVars() {
  const root = document.documentElement;
  for (let i = 0; i < PAIR_POOL_MAX; i++) {
    root.style.removeProperty("--pair-color-render-" + i);
    root.style.removeProperty("--pair-color-input-" + i);
  }
  for (const scope of ["render", "input"]) {
    const palette = buildPairPalette(scope);
    palette.forEach((color, index) => {
      root.style.setProperty("--pair-color-" + scope + "-" + index, color);
    });
  }
}

/* 配对扫描：返回 [{ open, openLen, close, closeLen, depth, topIndex }]。
   不修改文本；未闭合 / 无对应开括号的符号不产出 pair（保持默认颜色）。 */
function pairScan(text, opts) {
  const src = String(text == null ? "" : text);
  const fullwidth = !!(opts && opts.fullwidth);
  // 渲染消息的代码块里 $ 常是变量/货币、\( 常是字面反斜杠：由调用方关掉这两种公式
  // 定界符，避免它们把代码里的括号嵌套深度带偏。输入栏始终开启（用户会写 LaTeX）。
  const dollars = !(opts && opts.dollars === false);
  const tex = !(opts && opts.tex === false);
  // 单竖线（| 绝对值 / 取模）是冲突面最大的一类符号，必须按上下文收窄：
  //   · bars:"math"   —— 输入栏 / 编辑弹窗：只有栈里已存在公式定界符帧（$ $$ \( \[）时才认。
  //     纯文本里的 |（markdown 表格、shell 管道、逻辑或…）一律不参与，避免误配。
  //   · bars:"always" —— 渲染侧 KaTeX 组：公式已经被渲染成 ∣(U+2223)，此时组内每个 ∣
  //     都确定来自公式，可以放心配对。普通段落 / 表格 / 代码块都传 false。
  const barsMode = (opts && opts.bars) || "";
  const barsAlways = barsMode === "always";
  const barsMath = barsMode === "math";
  const barsEnabled = barsAlways || barsMath;
  // 渲染消息时，行内 <code> 的字符区间通过 formulaMask 标出来：这些位置上的 `$` / `\(`
  // 是字面量，不参与公式定界符识别（括号仍正常配对，不会切断外层括号）。
  const formulaMask = (opts && opts.formulaMask) || null;
  const formulaBlocked = (pos) => !!(formulaMask && formulaMask[pos]);
  const pairs = [];
  const stack = [];
  let topSeq = 0;
  const n = src.length;
  const openFrame = (type, pos, len) => {
    const parent = stack[stack.length - 1];
    const topIndex = parent ? parent.topIndex : topSeq++;
    stack.push({ type, pos, len, topIndex });
  };
  const closeFrame = (type, pos, len) => {
    for (let k = stack.length - 1; k >= 0; k--) {
      if (stack[k].type !== type) continue;
      const frame = stack[k];
      stack.length = k;
      pairs.push({
        type,
        open: frame.pos, openLen: frame.len,
        close: pos, closeLen: len,
        depth: k, topIndex: frame.topIndex,
      });
      return true;
    }
    return false;
  };
  // 不占栈的成对符号（<> 标签、代码注释）：同样继承当前顶层序号与深度
  const immediate = (type, openPos, openLen, closePos, closeLen) => {
    const parent = stack[stack.length - 1];
    pairs.push({
      type,
      open: openPos, openLen,
      close: closePos, closeLen,
      depth: stack.length,
      topIndex: parent ? parent.topIndex : topSeq++,
    });
  };
  const sameLine = (from, to) => {
    const nl = src.indexOf("\n", from);
    return nl === -1 || nl >= to;
  };
  // 单个 $ 的启发式：同行情景 + 非空 + 有数学信号 或 定界符内侧「左右对称、至多一个空格」。
  // · 推荐写法是 `$x$`（内侧不留空格）；但用户明确要求容忍 `$ xxx $`（两侧各空一格）这种
  //   手写习惯，此时要把两个 $ 也配对染色。texmath 的 dollars 规则要求首尾非空白，所以
  //   这种写法本来就不会被渲染成公式、$ 会原样显示在正文里，配对着色认它不会改变渲染结果。
  // · 货币 `$5 and $10` 的内侧留白不对称（左 0 格 / 右 1 格），仍然拒绝，避免误染色。
  // · 只容忍一个空格（含制表符按 1 计），`$  x  $` 这类多空格写法不配——它对货币的
  //   保护更弱，且不符合用户描述的「空一个空格」。
  const dollarCloseOk = (openPos, closePos) => {
    if (!sameLine(openPos, closePos)) return false;
    const inner = src.slice(openPos + 1, closePos);
    if (!inner.trim() || inner.length > 400) return false;
    if (inner.indexOf("$") !== -1) return false;
    if (/[\\^_{}=]/.test(inner)) return true;
    const leadPad = /^[ \t]*/.exec(inner)[0].length;
    const trailPad = /[ \t]*$/.exec(inner)[0].length;
    return leadPad === trailPad && leadPad <= 1;
  };
  // 「此刻是否在公式里」：栈里存在公式定界符帧（$ $$ \( \[）即为真。
  // 单竖线只在公式内启用，这是它和括号最大的区别——普通文本里的 | 太多、语义太杂。
  const inMathContext = () => {
    for (let k = stack.length - 1; k >= 0; k--) {
      const type = stack[k].type;
      if (type === "dollar" || type === "ddollar" || type === "texround" || type === "texsquare") return true;
    }
    return false;
  };

  let i = 0;
  while (i < n) {
    const ch = src[i];
    // 反斜杠序列：\( \) \[ \] 是公式定界符；\{ \} 也成对（两个字符一起着色）；
    // \left \right / \bigl \bigr 等命令连同紧随的定界符算一个配对符号；
    // 其余 \command 跳过命令名（不参与配对）。
    if (ch === "\\") {
      if (!tex || formulaBlocked(i)) { i++; continue; }
      const nx = src[i + 1];
      if (nx === "\\") { i += 2; continue; }
      if (nx === "(") { openFrame("texround", i, 2); i += 2; continue; }
      if (nx === "[") { openFrame("texsquare", i, 2); i += 2; continue; }
      if (nx === ")") { closeFrame("texround", i, 2); i += 2; continue; }
      if (nx === "]") { closeFrame("texsquare", i, 2); i += 2; continue; }
      if (nx === "{") { openFrame("texcurly", i, 2); i += 2; continue; }
      if (nx === "}") { closeFrame("texcurly", i, 2); i += 2; continue; }
      // 范数 / 双竖线：\| 、\Vert 、\lVert 、\rVert。它们没有固定开闭写法，
      // 按栈顶判定（栈顶是同类型就闭合，否则开启），与 $ 的规则一致。
      const normLen = pairTexNormCmdLen(src, i);
      if (normLen) {
        const topNorm = stack[stack.length - 1];
        if (topNorm && topNorm.type === "texnorm") closeFrame("texnorm", i, normLen);
        else openFrame("texnorm", i, normLen);
        i += normLen;
        continue;
      }
      const sizeCmd = pairTexSizeCmdAt(src, i);
      if (sizeCmd) {
        const total = sizeCmd.len + pairTexDelimiterLen(src, i + sizeCmd.len);
        if (sizeCmd.open) openFrame("texdelim", i, total);
        else closeFrame("texdelim", i, total);
        i += total;
        continue;
      }
      i += 2;
      continue;
    }
    // 代码块注释 /* ... */
    if (ch === "/" && src[i + 1] === "*") {
      const close = src.indexOf("*/", i + 2);
      if (close !== -1) { immediate("comment", i, 2, close, 2); i = close + 2; continue; }
    }
    // HTML 注释 <!-- ... -->
    if (ch === "<" && src.startsWith("<!--", i)) {
      const close = src.indexOf("-->", i + 4);
      if (close !== -1) { immediate("comment", i, 4, close, 3); i = close + 3; continue; }
    }
    // $ / $$ 公式定界符
    if (ch === "$" && dollars && !formulaBlocked(i)) {
      const isDouble = src[i + 1] === "$";
      const type = isDouble ? "ddollar" : "dollar";
      const len = isDouble ? 2 : 1;
      const top = stack[stack.length - 1];
      if (top && top.type === type) {
        if (type === "dollar" && !dollarCloseOk(top.pos, i)) {
          stack.pop();
        } else {
          closeFrame(type, i, len);
        }
      } else {
        openFrame(type, i, len);
      }
      i += len;
      continue;
    }
    // <>：像标签/类型参数才配对（"<" 后紧跟非空白、">" 前紧邻非空白、不跨行）
    if (ch === "<") {
      const nx = src[i + 1];
      if (nx && !/\s/.test(nx) && nx !== "=" && nx !== "<") {
        openFrame("angle", i, 1);
        i++;
        continue;
      }
    }
    if (ch === ">" && i > 0 && !/\s/.test(src[i - 1])) {
      const top = stack[stack.length - 1];
      if (top && top.type === "angle") { closeFrame("angle", i, 1); i++; continue; }
    }
    // 双竖线 ∥（U+2225）：KaTeX 把 \| / \Vert / \lVert / \rVert 都渲染成这个字符，
    // 所以渲染侧消息里能看到的只有它——不认它，公式里的范数就永远没有配对色。
    // 与 $ 一样按「栈顶同类型即闭合」判定开闭，单个落单的 ∥ 不产出 pair。
    if (ch === PAIR_NORM_VISIBLE) {
      const top = stack[stack.length - 1];
      if (top && top.type === "texnorm") closeFrame("texnorm", i, 1);
      else openFrame("texnorm", i, 1);
      i += 1;
      continue;
    }
    // 单竖线：绝对值 / 取模（|x|、|\alpha|）。输入侧是 ASCII 的 |，渲染侧（KaTeX 之后）
    // 只剩 ∣(U+2223)。两条硬约束防止误配：
    //   ① 只在明确上下文启用（bars:"math" 要求栈里有公式帧；bars:"always" 只给 KaTeX 组）；
    //   ② 相邻两个竖线（|| 逻辑或、||x|| 的非标准写法）不产出「空配对」：
    //      作废前一个开符号，当前这个重新当开符号，这样 |x||y| 仍能各自成对。
    if (barsEnabled && (ch === "|" || ch === PAIR_BAR_VISIBLE) && (barsAlways || inMathContext())) {
      const topBar = stack[stack.length - 1];
      if (topBar && topBar.type === "bar") {
        if (i === topBar.pos + topBar.len) {
          stack.pop(); // 相邻：前一个作废，下面重新开
        } else {
          closeFrame("bar", i, 1);
          i += 1;
          continue;
        }
      }
      openFrame("bar", i, 1);
      i += 1;
      continue;
    }
    if (PAIR_ASCII_OPEN[ch]) { openFrame(PAIR_ASCII_OPEN[ch], i, 1); i++; continue; }
    if (PAIR_ASCII_CLOSE[ch]) { closeFrame(PAIR_ASCII_CLOSE[ch], i, 1); i++; continue; }
    if (fullwidth) {
      if (PAIR_FULLWIDTH_OPEN[ch]) { openFrame("fw:" + ch, i, 1); i++; continue; }
      if (PAIR_FULLWIDTH_CLOSE[ch]) { closeFrame("fw:" + PAIR_FULLWIDTH_CLOSE[ch], i, 1); i++; continue; }
    }
    i++;
  }
  return pairs;
}

function pairColorIndex(pair, count) {
  if (!(count > 0)) return 0;
  return ((pair.topIndex + pair.depth) % count + count) % count;
}

/* 输入栏 / 编辑弹窗的 mirror HTML：不透明字符原样转义，配对符号包 span。
   文本里的换行与制表符原样保留（外层用 white-space: pre-wrap + tab-size: 4）。 */
function renderPairHtml(text, scope) {
  const src = String(text == null ? "" : text);
  if (!src) return "";
  const palette = buildPairPalette(scope);
  if (!palette.length) return esc(src);
  if (src.length > PAIR_MIRROR_TEXT_LIMIT) return esc(src);
  const pairs = pairScan(src, { fullwidth: pairFullwidth(scope), bars: "math" });
  if (!pairs.length) return esc(src);
  const colors = new Int16Array(src.length).fill(-1);
  for (const pair of pairs) {
    const index = pairColorIndex(pair, palette.length);
    for (let k = pair.open; k < pair.open + pair.openLen && k < src.length; k++) colors[k] = index;
    for (let k = pair.close; k < pair.close + pair.closeLen && k < src.length; k++) colors[k] = index;
  }
  let out = "";
  let i = 0;
  while (i < src.length) {
    const index = colors[i];
    let j = i + 1;
    while (j < src.length && colors[j] === index) j++;
    const chunk = esc(src.slice(i, j));
    if (index >= 0) out += `<span class="pair-sym" style="color:var(--pair-color-${scope}-${index})">${chunk}</span>`;
    else out += chunk;
    i = j;
  }
  return out;
}

/* 渲染消息：区分两种作用域——
   · 块级元素：块内文本（含行内 strong/code 等）连续配对；跨块不配对；
   · .katex：公式内部单独配对（KaTeX 的隐藏 MathML 副本会被跳过）。
   行内公式不会打断外层块的分组：公式前后的普通文本仍属于同一个块组，
   所以 "(见 $x$ 的结论)" 这类括号仍能配对。 */
function pairKatexElement(node, root) {
  let el = node.parentElement;
  while (el && el !== root) {
    if (el.classList && el.classList.contains("katex")) return el;
    el = el.parentElement;
  }
  return null;
}

function pairBlockElement(node, root) {
  let el = node.parentElement;
  while (el && el !== root) {
    if (PAIR_BLOCK_TAGS.has(el.tagName)) return el;
    el = el.parentElement;
  }
  return root;
}

function pairSegAt(segs, pos) {
  let lo = 0, hi = segs.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const seg = segs[mid];
    if (pos < seg.start) hi = mid - 1;
    else if (pos >= seg.end) lo = mid + 1;
    else return seg;
  }
  return null;
}

/* 把一个定界符区间按文本节点切开，记到 byNode（相对节点偏移）。
   $$、<!-- 这类跨字符定界符可能跨节点，故按位置逐段映射。 */
function pairAddRange(byNode, segs, start, len, colorIndex) {
  let pos = start;
  const end = start + len;
  while (pos < end) {
    const seg = pairSegAt(segs, pos);
    if (!seg) return;
    const stop = Math.min(end, seg.end);
    let list = byNode.get(seg.node);
    if (!list) { list = []; byNode.set(seg.node, list); }
    list.push({ start: pos - seg.start, end: stop - seg.start, color: colorIndex });
    pos = stop;
  }
}

/* 在同一个文本节点内按「从后往前」拆分并包 span，避免偏移漂移。 */
function pairWrapNodeRanges(node, ranges, scope) {
  ranges.sort((a, b) => (b.start - a.start) || (b.end - a.end));
  const host = node;
  for (const range of ranges) {
    if (range.end <= range.start) continue;
    if (range.start >= host.length) continue;
    const target = host.splitText(range.start);
    target.splitText(range.end - range.start);
    const span = document.createElement("span");
    span.className = "pair-sym";
    span.style.color = "var(--pair-color-" + scope + "-" + range.color + ")";
    target.parentNode.insertBefore(span, target);
    span.appendChild(target);
  }
}

function pairColorizeDom(root, scope) {
  const palette = buildPairPalette(scope);
  if (!palette.length) return;
  const fullwidth = pairFullwidth(scope);
  const groups = [];
  const blockGroups = new Map();
  let lastBlock = null;
  let lastKatex = null;
  let katexGroup = null;
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let node = null;
  while ((node = walker.nextNode())) {
    const value = node.nodeValue;
    if (!value) continue;
    const parent = node.parentElement;
    if (!parent) continue;
    if (parent.closest(PAIR_DOM_SKIP_SELECTOR)) continue;
    const katexEl = pairKatexElement(node, root);
    let group;
    if (katexEl) {
      if (katexEl !== lastKatex) {
        katexGroup = { text: "", segs: [], codeRanges: [], dollars: true, tex: true, bars: "always" };
        groups.push(katexGroup);
        lastKatex = katexEl;
      }
      group = katexGroup;
    } else {
      lastKatex = null;
      katexGroup = null;
      const blockEl = pairBlockElement(node, root);
      if (blockEl !== lastBlock) {
        const isCode = blockEl.tagName === "PRE" || blockEl.tagName === "CODE";
        const created = { text: "", segs: [], codeRanges: [], dollars: !isCode, tex: !isCode, bars: false };
        groups.push(created);
        blockGroups.set(blockEl, created);
        lastBlock = blockEl;
      }
      group = blockGroups.get(blockEl);
    }
    if (!group) continue;
    const start = group.text.length;
    group.text += value;
    group.segs.push({ node, start, end: start + value.length });
    // 行内 <code>（不是整段 <pre> 代码块）里的 $ / \( 是字面量：只屏蔽「公式定界符」
    // 识别，括号仍照常配对——所以 "见 `code` 的结论)" 这类外层括号不会被切断。
    if (!katexEl && parent.closest("code") && !parent.closest("pre")) {
      group.codeRanges.push([start, start + value.length]);
    }
  }
  for (const group of groups) {
    let formulaMask = null;
    if (group.codeRanges && group.codeRanges.length) {
      formulaMask = new Uint8Array(group.text.length);
      for (const [from, to] of group.codeRanges) formulaMask.fill(1, from, to);
    }
    const pairs = pairScan(group.text, {
      fullwidth, dollars: group.dollars, tex: group.tex, formulaMask, bars: group.bars,
    });
    if (!pairs.length) continue;
    const byNode = new Map();
    for (const pair of pairs) {
      const index = pairColorIndex(pair, palette.length);
      pairAddRange(byNode, group.segs, pair.open, pair.openLen, index);
      pairAddRange(byNode, group.segs, pair.close, pair.closeLen, index);
    }
    for (const [textNode, ranges] of byNode) pairWrapNodeRanges(textNode, ranges, scope);
  }
}

/* 复用「历史 HTML 快照」时（切视图回来 / 外层重新挂载）用：先剥掉上次着色的
   .pair-sym span（还原纯文本），再按当前设置重新着色。这样设置变更后不会残留旧颜色，
   也不会因为快照是旧版本而整段没有颜色。 */
function pairStripDom(root) {
  if (!root || typeof root.querySelectorAll !== "function") return;
  const spans = root.querySelectorAll(".pair-sym");
  if (!spans.length) return;
  const parents = new Set();
  spans.forEach(span => {
    const parent = span.parentNode;
    if (!parent) return;
    while (span.firstChild) parent.insertBefore(span.firstChild, span);
    parent.removeChild(span);
    parents.add(parent);
  });
  // 合并被拆开来的相邻文本节点，避免碎片影响后续扫描。
  parents.forEach(parent => { try { parent.normalize(); } catch (e) { /* ignore */ } });
}

/* 大容器（历史 / 快照）的懒着色：不做任何「长度上限」跳过。
   · 首屏：同步只给视口附近（含 1200px 预取）的顶层消息块着色，先出颜色；
   · 其余块：定时器分批（每批 ~8ms）补齐，不阻塞输入与滚动；
   · 滚动/缩放：优先补当前可见块。
   最终所有块都会着色，只是着色时机分散，长历史不会因为「整篇太大」而整段无色。 */
const pairLazyState = new WeakMap();
const PAIR_LAZY_MARGIN = 1200;
const PAIR_LAZY_BATCH_MS = 8;

function pairLazyColorize(container, scope) {
  if (!container) return;
  const previous = pairLazyState.get(container);
  if (previous) { try { previous.destroy(); } catch (e) { /* ignore */ } }
  if (scope === "render" && !pairRenderEnabled()) return;
  if (!buildPairPalette(scope).length) return;
  // 容器还没挂进文档（临时节点）：退化为一次性着色。
  if (!container.isConnected) { pairColorizeDom(container, scope); return; }

  const pane = container.closest("#historyPane, .history-pane") || null;
  const pending = Array.from(container.children).filter(el => el && el.nodeType === 1);
  let destroyed = false;
  let timer = 0;
  let scrollTimer = 0;

  const takeVisible = () => {
    const rootRect = pane ? pane.getBoundingClientRect() : { top: 0, bottom: window.innerHeight || 0 };
    const top = rootRect.top - PAIR_LAZY_MARGIN;
    const bottom = rootRect.bottom + PAIR_LAZY_MARGIN;
    const picked = [];
    for (let i = pending.length - 1; i >= 0; i--) {
      const el = pending[i];
      if (!el.isConnected) { pending.splice(i, 1); continue; }
      const r = el.getBoundingClientRect();
      if (r.bottom < top || r.top > bottom) continue;
      pending.splice(i, 1);
      picked.unshift(el);
    }
    return picked;
  };
  const colorizeList = (list) => {
    for (const el of list) { if (el.isConnected) pairColorizeDom(el, scope); }
  };
  const drainBatch = () => {
    timer = 0;
    if (destroyed || !pending.length) return;
    const started = (typeof performance !== "undefined" ? performance.now() : Date.now());
    while (pending.length) {
      const el = pending.shift();
      if (el.isConnected) pairColorizeDom(el, scope);
      const now = (typeof performance !== "undefined" ? performance.now() : Date.now());
      if (now - started > PAIR_LAZY_BATCH_MS) break;
    }
    if (pending.length) scheduleBatch();
  };
  const scheduleBatch = () => {
    if (destroyed || timer) return;
    timer = setTimeout(drainBatch, 16);
  };
  const onScroll = () => {
    if (destroyed || scrollTimer) return;
    scrollTimer = setTimeout(() => {
      scrollTimer = 0;
      if (destroyed) return;
      colorizeList(takeVisible());
      if (pending.length) scheduleBatch();
    }, 16);
  };
  const destroy = () => {
    if (destroyed) return;
    destroyed = true;
    if (pane) pane.removeEventListener("scroll", onScroll);
    document.removeEventListener("scroll", onScroll, true);
    window.removeEventListener("resize", onScroll);
    if (timer) { clearTimeout(timer); timer = 0; }
    if (scrollTimer) { clearTimeout(scrollTimer); scrollTimer = 0; }
  };
  pairLazyState.set(container, { destroy });
  if (pane) pane.addEventListener("scroll", onScroll, { passive: true });
  // 捕获阶段兜住所有滚动容器（快照 / 参考列不一定命中上面的 pane）。
  document.addEventListener("scroll", onScroll, true);
  window.addEventListener("resize", onScroll);
  // 首屏先同步处理可见块（立即有颜色），剩余块交给分批。
  colorizeList(takeVisible());
  if (pending.length) scheduleBatch();
}

/* 历史 / 快照的统一入口：先插入未着色的 HTML，再挂懒着色。 */
function setHistoryHtml(el, markdown) {
  if (!el) return;
  el.innerHTML = renderMd(markdown, { lazy: true });
  pairLazyColorize(el, "render");
}

function pairRepairDom(root, scope) {
  if (!root) return;
  pairStripDom(root);
  pairLazyColorize(root, scope);
}

function pairRenderEnabled() {
  return !(settingsCache && settingsCache.render_pair_symbol_colors === false);
}

/* 渲染消息的 HTML 后处理入口：解成 DOM → 文本节点着色 → 序列化回 HTML。
   必须在 md / KaTeX 渲染之后调用；只改 color，不动文本与结构。 */
function colorizePairHtml(html, scope) {
  const source = String(html == null ? "" : html);
  if (!source) return source;
  if (scope === "render" && !pairRenderEnabled()) return source;
  if (!PAIR_HINT_RE.test(source)) return source;
  // 离线 Node 验证脚本会用一个极简的 document 桩加载渲染函数；没有真实 DOM 树时
  // 直接返回原 HTML（不改变渲染结果，也不让离线测试报错）。
  if (typeof document === "undefined" || typeof document.createElement !== "function"
      || typeof document.createTreeWalker !== "function") return source;
  const box = document.createElement("div");
  if (!box || typeof box.innerHTML !== "string") return source;
  box.innerHTML = source;
  pairColorizeDom(box, scope);
  return box.innerHTML;
}

/* 新增颜色池条目时用的随机色（不与现有条目重复；仅 UI 用途，后端无分配逻辑）。 */
function pairRandomColor(used) {
  const seen = new Set((used || []).map(color => String(color).toLowerCase()));
  for (let i = 0; i < 120; i++) {
    const hue = Math.floor(Math.random() * 360);
    const sat = 58 + Math.floor(Math.random() * 22);
    const light = 36 + Math.floor(Math.random() * 16);
    const color = browserHslToHex(hue / 360, sat / 100, light / 100);
    if (!seen.has(color)) return color;
  }
  return PAIR_DEFAULT_PALETTE[0];
}

const PAIR_MIRROR_COMPARE_LIMIT = 60000; // 超过此长度不再逐次做「彩色/纯文本等高」量测，直接纯文本镜像

/* 真实滚动条槽宽（CSS px，带小数）。offsetWidth/clientWidth 都是取整值，高 DPI 缩放下
   两者之差可能是 14 或 15，不能直接当亚像素槽宽。用一个不显示的可滚动探针，把它的
   内容宽度量到小数；按 devicePixelRatio 缓存（缩放变化后重测）。 */
let pairGutterCache = null;
function pairScrollbarGutterWidth() {
  const dpr = window.devicePixelRatio || 1;
  if (pairGutterCache && pairGutterCache.dpr === dpr) return pairGutterCache.width;
  if (!document.body) return 0;
  let width = 0;
  try {
    const probe = document.createElement("div");
    probe.style.cssText = "position:fixed;left:-9999px;top:0;width:100px;height:100px;overflow-y:scroll;box-sizing:border-box;padding:0;border:0;visibility:hidden;pointer-events:none;";
    const inner = document.createElement("div");
    inner.style.cssText = "display:block;width:auto;height:1px;margin:0;padding:0;border:0;";
    probe.appendChild(inner);
    document.body.appendChild(probe);
    width = Math.max(0, probe.getBoundingClientRect().width - inner.getBoundingClientRect().width);
    probe.remove();
  } catch (e) { width = 0; }
  if (width > 0) pairGutterCache = { dpr, width };
  return width;
}

function pairHighlightSize(textarea) {
  let borderX = 0, borderY = 0, bothEdges = false, stableGutter = false, overflowY = "auto";
  try {
    const cs = getComputedStyle(textarea);
    borderX = (parseFloat(cs.borderLeftWidth) || 0) + (parseFloat(cs.borderRightWidth) || 0);
    borderY = (parseFloat(cs.borderTopWidth) || 0) + (parseFloat(cs.borderBottomWidth) || 0);
    bothEdges = /(^|\s)both-edges(\s|$)/.test(cs.scrollbarGutter || "");
    stableGutter = /(^|\s)stable(\s|$)/.test(cs.scrollbarGutter || "");
    overflowY = cs.overflowY || "auto";
  } catch (e) { /* ignore */ }
  // clientWidth 是取整后的整数且不含滚动条槽；flex 布局下 textarea 的真实宽度带小数。
  // 直接拿取整值会让镜像比 textarea 多出不足 1px 的文本宽，临界宽度下镜像能多容纳
  // 一个字——正常显示看不出来，但选区/光标按 textarea 的折行绘制，就会与镜像错位重影。
  // 改用 getBoundingClientRect() 的真实小数宽度，再扣掉真实槽宽（由探针量到小数）。
  // 是否预留槽不能拿 offsetWidth-clientWidth 判断：高 DPI 下边框取整也会混进这个差值。
  const rect = textarea.getBoundingClientRect();
  const hasScrollbar = overflowY === "scroll"
    || (overflowY === "auto" && textarea.scrollHeight > textarea.clientHeight);
  const gutterX = (stableGutter || hasScrollbar) ? pairScrollbarGutterWidth() * (bothEdges ? 2 : 1) : 0;
  return {
    width: Math.max(0, rect.width - gutterX),
    height: textarea.clientHeight + borderY
  };
}

/* 填充镜像内容。彩色 span 在极少数折行边界会让行数比 textarea 多一行（Chromium 对
   inline 元素边界的折行处理差异），所以这里用「彩色 / 纯文本等高」做校验：
   两者内容高度不一致时自动退化为纯文本镜像——宁可这一帧不着色，也绝不与光标错位。 */
function pairApplyMirrorContent(textarea, highlight, value, scope) {
  // 仅当内容以换行结尾时补一个零宽空格：pre-wrap 容器才会画出最后那一行，
  // 与 textarea 的光标行保持一致；普通文本末尾不补，避免零宽字符参与折行。
  const tail = value.endsWith("\n") ? "\u200b" : "";
  const plain = esc(value) + tail;
  let chosen = plain;
  if (value.length <= PAIR_MIRROR_COMPARE_LIMIT) {
    const colored = renderPairHtml(value, scope) + tail;
    if (colored !== plain) {
      const previousHeight = highlight.style.height;
      highlight.style.height = "auto";
      highlight.innerHTML = colored;
      const coloredHeight = highlight.offsetHeight;
      highlight.innerHTML = plain;
      const plainHeight = highlight.offsetHeight;
      highlight.style.height = previousHeight;
      if (Math.abs(coloredHeight - plainHeight) <= 1) chosen = colored;
    }
  }
  highlight.innerHTML = chosen;
  return chosen !== plain;
}

/* 输入栏 mirror 同步：彩色层贴在透明 textarea 下面，几何 / 滚动逐像素跟随。
   textarea 自己的文字设为透明、caret 保持可见；输入法组合期间由 .ime-composing
   回退到原生显示（见 setupMsgHighlight 与 app.css），否则中文组合串不可见。 */
function syncMsgHighlight() {
  const editor = $("#msgEditor");
  const input = $("#msgInput");
  const highlight = $("#msgInputHighlight");
  if (!editor || !input || !highlight) return;
  const size = pairHighlightSize(input);
  highlight.style.width = size.width + "px";
  highlight.style.left = input.offsetLeft + "px";
  highlight.style.top = input.offsetTop + "px";
  pairApplyMirrorContent(input, highlight, input.value, "input");
  highlight.style.height = size.height + "px";
  highlight.scrollTop = input.scrollTop;
  highlight.scrollLeft = input.scrollLeft;
  editor.classList.add("hl-ready");
}

function syncMsgHighlightScroll() {
  const input = $("#msgInput");
  const highlight = $("#msgInputHighlight");
  if (!input || !highlight) return;
  highlight.scrollTop = input.scrollTop;
  highlight.scrollLeft = input.scrollLeft;
}

function setupMsgHighlight() {
  const editor = $("#msgEditor");
  const input = $("#msgInput");
  if (!editor || !input || input._msgHighlightBound) return;
  input._msgHighlightBound = true;
  input.addEventListener("input", syncMsgHighlight);
  input.addEventListener("scroll", syncMsgHighlightScroll);
  input.addEventListener("compositionstart", () => editor.classList.add("ime-composing"));
  input.addEventListener("compositionend", () => {
    editor.classList.remove("ime-composing");
    syncMsgHighlight();
  });
  // 输入栏高度随窗口/布局变化；ResizeObserver 保证 mirror 的宽高与 textarea 一致。
  if (window.ResizeObserver) {
    const observer = new ResizeObserver(() => syncMsgHighlight());
    observer.observe(input);
    input._msgHighlightObserver = observer;
  }
  syncMsgHighlight();
}

/* 编辑弹窗的 mirror：与消息输入栏同一套思路，作用域是弹窗内的 textarea。 */
function setupEditPopupHighlight(popup, textarea) {
  const editor = popup.querySelector(".edit-popup-editor");
  const highlight = popup.querySelector(".edit-highlight");
  if (!editor || !highlight || !textarea) return;
  const sync = () => {
    const size = pairHighlightSize(textarea);
    highlight.style.width = size.width + "px";
    highlight.style.left = textarea.offsetLeft + "px";
    highlight.style.top = textarea.offsetTop + "px";
    pairApplyMirrorContent(textarea, highlight, textarea.value, "input");
    highlight.style.height = size.height + "px";
    highlight.scrollTop = textarea.scrollTop;
    highlight.scrollLeft = textarea.scrollLeft;
    editor.classList.add("hl-ready");
  };
  const syncScroll = () => {
    highlight.scrollTop = textarea.scrollTop;
    highlight.scrollLeft = textarea.scrollLeft;
  };
  textarea.addEventListener("input", sync);
  textarea.addEventListener("scroll", syncScroll);
  textarea.addEventListener("compositionstart", () => editor.classList.add("ime-composing"));
  textarea.addEventListener("compositionend", () => {
    editor.classList.remove("ime-composing");
    sync();
  });
  if (window.ResizeObserver) {
    const observer = new ResizeObserver(() => sync());
    observer.observe(textarea);
    popup._hlObserver = observer;
  }
  sync();
}

/* ===== md 渲染颜色（标题 / 列表符号 / 加粗 / 引用 / 表格边框 / 公式） =====
   与「字体颜色设置」同一套范式：纯 localStorage 显示偏好，有自定义才写 CSS 变量；
   未设置时 CSS 回退到现有主题色，观感与改动前完全一致。 */
const MD_COLOR_FIELDS = [
  { key: "md-color-heading", css: "--md-h-color", def: "#1f2328" },
  { key: "md-color-bullet", css: "--md-bullet-color", def: "#1f2328" },
  { key: "md-color-bold", css: "--md-bold-color", def: "#1f2328" },
  { key: "md-color-quote", css: "--md-quote-color", def: "#59636e" },
  { key: "md-color-table-border", css: "--md-table-border", def: "#d1d9e0" },
  { key: "md-color-inline-math", css: "--md-inline-math-color", def: "#1f2328" },
  { key: "md-color-display-math", css: "--md-display-math-color", def: "#1f2328" },
];
function applyMdColors() {
  const root = document.documentElement;
  for (const field of MD_COLOR_FIELDS) {
    const value = normalizePairColor(localStorage.getItem(field.key), null);
    if (value) root.style.setProperty(field.css, value);
    else root.style.removeProperty(field.css);
  }
}

function renderMd(text, opts) {
  const t = guardRawTextTags(text);
  if (!md) return esc(t);
  let html;
  if (aggressiveMathEnabled()) html = md.render(autodetectMath(t, true));
  else if (bareMathEnabled()) html = md.render(autodetectMath(t, false));
  else html = md.render(t);
  // 历史 / 快照 / 子图历史里的用户消息也要渲染公式（纯文本语义不变，只换公式片段）
  const rendered = applyUserMathToHistoryHtml(html);
  // 配对符号着色必须放在最后：公式与 markdown 都已渲染完成，不会把 $$ / 代码围栏误判成括号。
  // lazy：大容器由调用方（setHistoryHtml）插入 DOM 后再按可见块着色。
  if (opts && opts.lazy) return rendered;
  return colorizePairHtml(rendered, "render");
}

