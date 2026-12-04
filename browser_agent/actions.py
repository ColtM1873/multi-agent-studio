"""Human-like interaction primitives over real CDP Input events.

Anti-bot principle: never call an element's JS API to "activate" it. Move a
real mouse along a jittered path, press/release real buttons, type real key
events. JS fallbacks exist only as a last resort and are flagged ``degraded``.
"""

from __future__ import annotations

import random
import time
from typing import Optional

from .cdp import CDPClient, CDPError
from . import panel as panel_evidence  # BID109
from . import timing


# Selector for a *visible interactive popup* (custom dropdown / menu / calendar).
# Shared by the controller's "did a popup open?" probe and the executor's "is
# this click target inside an already-open popup?" check, so the two never drift
# apart. Closed Ant Design dropdowns stay mounted but parked off-screen, so the
# per-element visibility / size / viewport checks exclude them.
#
# NOTE: a class-substring match is only a *candidate* — the ``_OVERLAY_VISIBLE_JS``
# predicate below additionally rejects elements that are themselves interactive
# controls. Ant Design renders the trigger of every ``ant-select``/``ant-dropdown``
# with a class that also contains "dropdown" (``.ant-dropdown-trigger``,
# ``Header_..._dropdown_text``); treating those as "an open popup" made the
# controller's before/after differential permanently true, so the just-opened
# dropdown was blurred shut before capture (see ``is_popup_trigger``).
OVERLAY_ELEMENT_SELECTOR = (
    '[role="listbox"],[role="menu"],[role="dialog"],[role="alertdialog"],'
    '[role="tree"],[role="grid"],'
    '[class*="dropdown"]:not([class*="hidden"]),'
    '[class*="popup"]:not([class*="hidden"]),'
    '[class*="popper"]:not([class*="hidden"]),'
    '[class*="picker-panel"],[class*="cascader"],[class*="select-dropdown"],'
    '[class*="tooltip"]:not([class*="hidden"])'
)

# Interactive popup *triggers*: clicking one (a combobox / aria-haspopup control,
# or a wrapper that owns one) opens a self-drawn dropdown whose popup the page
# closes on ``blur``. The controller must not neutralise (blur / park) such a
# click, or the popup it just opened is dismissed before the capture.
_POPUP_TRIGGER_SELECTOR = '[aria-haspopup],[role="combobox"]'

# JS predicate (as source) answering: is ``el`` a *visible interactive popup
# container* right now? Visible (display/visibility/opacity), sized, intersecting
# the viewport, and **not itself an interactive control** (a trigger/button that
# merely has "dropdown" in its class is ``cursor:pointer`` and must not count).
_OVERLAY_VISIBLE_JS = (
    "function(el){try{"
    "var cs=getComputedStyle(el);"
    "if(cs.display==='none'||cs.visibility==='hidden') return false;"
    "if(parseFloat(cs.opacity||'1')<=0.01) return false;"
    "var r=el.getBoundingClientRect();"
    "if(r.width<2||r.height<2) return false;"
    "if(r.bottom<=0||r.top>=innerHeight||r.right<=0||r.left>=innerWidth) return false;"
    "var role=(el.getAttribute('role')||'');"
    "var overlayRole=(role==='listbox'||role==='menu'||role==='dialog'"
    "||role==='alertdialog'||role==='tree'||role==='grid');"
    "if(!overlayRole&&cs.cursor==='pointer') return false;"
    "return true;}catch(e){return false;}}"
)

# 结构性「可见浮层」判据（不看 class 名）：出文档流（absolute/fixed）、可见、有尺寸、
# 与视口相交，且具备浮层形态（overlay role，或至少两行候选；刻意不单独认输入框）。
# 页面不可见（rAF 冻结、入场过渡停在 0 尺寸/透明首帧）时放宽「有尺寸/不透明/在视口」，
# 只保留「出文档流 + display 未 none + 浮层形态」，见下方 BID072 注释。
# 组件库的自绘浮层常挂着本工具不认识的 class（实测 Beisen ``common-unmodeled-layer``
# 面板既无 overlay role、class 也不含 dropdown/popup，``OVERLAY_ELEMENT_SELECTOR``
# 完全命中不到），只靠 class 清单会漏判「面板已打开」，进而触发有界重试把这种
# **toggle 型**触发器又点一次、把刚打开的面板关掉（BID067）。
_FLOATING_PANEL_JS = (  # BID067
    "function(el){try{"  # BID067
    "var cs=getComputedStyle(el);"  # BID067
    "var pos=cs.position;"  # BID067
    "if(pos!=='absolute'&&pos!=='fixed') return false;"  # BID067
    "if(cs.display==='none'||cs.visibility==='hidden') return false;"  # BID067
    # 页面不可见时（标签页被切走/窗口被遮挡/最小化）rAF 冻结，组件库基于 <transition> 的
    # 入场过渡永远停在首帧：浮层 box 塌成 0 尺寸且 opacity=0（实测 Element UI
    # el-select-dropdown 卡在 el-zoom-in-top-enter-active）。此时若仍要求「有尺寸 + 不透明」，
    # 面板内候选项就会被判「不在浮层内」，点击前先 blur 把刚打开的面板关掉（BID072）。
    # 故仅在页面可见时保留尺寸/透明/视口判据；不可见时只认「出文档流 + 未隐藏 + 浮层形态」，
    # 候选行判据（下面 rows/overlayRole）不受可见性影响，照常兜底（BID072）。
    "if(!document.hidden){"  # BID072
    "if(parseFloat(cs.opacity||'1')<=0.01) return false;"  # BID067
    "var r=el.getBoundingClientRect();"  # BID067
    "if(r.width<40||r.height<24) return false;"  # BID067
    "if(r.bottom<=0||r.top>=innerHeight||r.right<=0||r.left>=innerWidth) return false;"  # BID067
    "}"  # BID072
    "var role=(el.getAttribute('role')||'').toLowerCase();"  # BID067
    "var overlayRole=(role==='listbox'||role==='menu'||role==='tree'||role==='grid'"  # BID067
    "||role==='dialog'||role==='alertdialog'||role==='tooltip');"  # BID067
    "var rows=el.querySelectorAll('li,[role=\"option\"],[role=\"menuitem\"],"  # BID067
    "[role=\"treeitem\"],[role=\"row\"],[role=\"gridcell\"],td,"  # BID068
    # 候选行不应以「tag/role 白名单」定义：组件库普遍把候选项渲染成带语义类名的
    # <div>/<span>（Beisen 民族选择器：div.list-item-container）。旧白名单漏掉它们后，
    # 「面板已打开」被误判为「没打开」，进而对 toggle 触发器做补偿性重试、把刚打开的
    # 面板又点关（BID068 实测）。补上跨库通用类名族，使其与「浮层形态」判据同样脱离
    # 具体组件库（BID068）。刻意只收「候选/列表项」语义的类名，**不**用裸 ``item``/
    # ``row``（顶栏的 ``nav-item``、栅格的 ``.row`` 会误判成浮层，使普通点击被当成
    # 「浮层内互动」而跳过 blur/park 中和）（BID068）。
    "[class*=\"list-item\"],[class*=\"listitem\"],[class*=\"option\"],"  # BID068
    "[class*=\"candidate\"],[class*=\"choice\"],[class*=\"node\"]');"  # BID068
    # 只认「浮层形态」：overlay role，或至少两行候选。刻意**不**以「含输入框」
    # 单独作为依据——页面常驻的固定顶栏（如本站带搜索框的 header）也有输入框，
    # 却绝不该被当成浮层（否则 element_inside_overlay 会把顶栏内的普通点击误判为
    # 「浮层内互动」，跳过 blur/park 中和）（BID067）。
    "if(!overlayRole&&rows.length<2) return false;"  # BID067
    "return true;}catch(e){return false;}}"  # BID067
)

# 本常量于BID092引入
# 「候选面板」判据：与 _FLOATING_PANEL_JS 的区别只有 overlayRole 一项——只认
# listbox/menu/tree/grid 这几种**装候选项**的语义，**不认** tooltip/dialog/
# alertdialog。理由：`panel_state.anchored` 的用途是「这个控件旁是不是贴着它已展开
# 的候选面板」（BID089/BID090），而校验提示（role=tooltip）、遮罩/弹窗
# （dialog/alertdialog）紧贴字段时同样满足「出文档流 + 可见 + 有尺寸 + 水平覆盖」，
# 于是被当成「已展开」→ tool_08 一次都不点、面板永远打不开（BID092 真机复现：
# 字段下方一条常驻校验提示就足以喂死循环）。`_FLOATING_PANEL_JS` 保持原样：
# 它另有用途（`element_inside_overlay` 判「点击是否落在浮层内」，tooltip/dialog
# 里的点击同样不该被 blur 打断，BID067），二者语义不同，不能合并。
# 候选行选择器与 _FLOATING_PANEL_JS 逐字一致（含 BID068 的跨库类名族）。
# BID102：判据本身不变，只是**参数化**了「没有候选 role 时至少几行」——``anchored``
# 仍用 ≥2（本常量），``near`` 的差分计数用 1（见 :func:`panel_state_probe_expression`）。
# 本函数于BID102引入
def _candidate_panel_js(min_rows: int) -> str:  # BID102
    """候选面板判据；``min_rows`` = 「没有候选 role 时至少要几行候选」。  # BID102

    ``min_rows=2`` 给 ``anchored``（「此刻是否已展开」的**最终断言**，产出的正是  # BID102
    :data:`_CANDIDATE_PANEL_JS`）；``min_rows=1`` 给 ``near``（只做点击前/后的**差分  # BID102
    计数**）。  # BID102

    为什么同一个概念要两档（BID102 §2）：``near`` 回答的是「贴着本控件的候选面板  # BID102
    盒子有几个」，一次筛选把候选从 3 行筛到 1 行并**没有**让这个盒子变成「别的  # BID102
    东西」——它仍然是这个控件的候选面板，只是候选少了；严格门槛会让 ``near`` 掉成 0，  # BID102
    ``_panel_closed_since`` 于是把「筛掉了两行」当成「面板被自己关掉」，补点一次  # BID102
    并按 toggle 语义把它真正关掉（BID102 §1 CASE-AN 真机复现）。而 ``anchored`` 要  # BID102
    断言「已展开」，必须继续排除「一条提示/说明也紧贴字段」的几何假阳性，所以仍要求  # BID102
    ≥2 行（BID092 的原始理由不变）。这与 BID093 对**重叠宽度**的处理同构——两个量  # BID102
    的门槛本来就不该共用（``near`` 用 ``min(60%,120)``、``anchored`` 要求 ≥60%）。  # BID102
    """  # BID102
    return (  # BID102
        "function(el){try{"  # BID102
        "var cs=getComputedStyle(el);"  # BID102
        "var pos=cs.position;"  # BID102
        "if(pos!=='absolute'&&pos!=='fixed') return false;"  # BID102
        "if(cs.display==='none'||cs.visibility==='hidden') return false;"  # BID102
        "if(!document.hidden){"  # BID102
        "if(parseFloat(cs.opacity||'1')<=0.01) return false;"  # BID102
        "var r=el.getBoundingClientRect();"  # BID102
        "if(r.width<40||r.height<24) return false;"  # BID102
        "if(r.bottom<=0||r.top>=innerHeight||r.right<=0||r.left>=innerWidth) return false;"  # BID102
        "}"  # BID102
        "var role=(el.getAttribute('role')||'').toLowerCase();"  # BID102
        "var candidateRole=(role==='listbox'||role==='menu'||role==='tree'"  # BID102
        "||role==='grid');"  # BID102
        "var rows=el.querySelectorAll('li,[role=\"option\"],[role=\"menuitem\"],"  # BID102
        "[role=\"treeitem\"],[role=\"row\"],[role=\"gridcell\"],td,"  # BID102
        "[class*=\"list-item\"],[class*=\"listitem\"],[class*=\"option\"],"  # BID102
        "[class*=\"candidate\"],[class*=\"choice\"],[class*=\"node\"]');"  # BID102
        "if(!candidateRole&&rows.length<" + str(min_rows) + ") return false;"  # BID102
        "return true;}catch(e){return false;}}"  # BID102
    )  # BID102


# 本常量于BID092引入（BID102 改为由 :func:`_candidate_panel_js` 生成，判据逐字不变）
_CANDIDATE_PANEL_JS = _candidate_panel_js(2)  # BID102

# 本常量于BID068引入
# 结构性「浮层盒子」判据：只要求「出文档流(absolute/fixed) + 可见 + 有尺寸 + 与视口相交」，
# **不要求能识别出候选行**。它只用于「点击前/后浮层集合差分」：
#   * 差分对常驻盒子（固定顶栏/侧栏）天然免疫——点前点后都在集合里；
#   * 只要本次点击**新出现任意浮动盒子**，就说明点击产生了可观察效果，
#     绝不能对它做补偿性重试点击（toggle 型触发器会被第二次点击关掉）。
# 页面不可见时放宽「有尺寸/不透明/在视口」要求（rAF 冻结下新浮层停在 0 尺寸首帧），
# 见下方 BID072 注释；只要 display 由 none 变非 none 即视为「有打开证据」。
# 为什么不能沿用 ``_FLOATING_PANEL_JS``（带行数门槛）做差分：那是**成员判定**用的精确
# 判据（要区分「普通顶栏」与「真面板」）；差分不需要精确，需要**覆盖所有形态**。二者
# 混用会导致「行数判不出来 ⇒ 认为没打开 ⇒ 破坏性重试」——BID068 实测 Beisen 民族
# 选择器的候选是 ``div.list-item-container``，且面板里可能只有搜索框/单选点，任何
# tag/role/类名白名单都会漏。放宽到「盒子形态」后，这类面板一出现指纹就变。
_FLOATING_BOX_JS = (  # BID068
    "function(el){try{"  # BID068
    "var cs=getComputedStyle(el);"  # BID068
    "var pos=cs.position;"  # BID068
    "if(pos!=='absolute'&&pos!=='fixed') return false;"  # BID068
    "if(cs.display==='none'||cs.visibility==='hidden') return false;"  # BID068
    # 页面不可见时 rAF 冻结，新挂载的浮层停在入场首帧（0 尺寸 + opacity 0），若仍要求
    # 「有尺寸 + 不透明」，差分看不到它 ⇒ 误判「没打开」⇒ 有界重试把刚打开的面板点关。
    # 故不可见时只认「出文档流 + display 未 none」（display none→block 的切换即已打开证据），
    # 可见时保留原有尺寸/透明/视口判据（BID072）。
    "if(!document.hidden){"  # BID072
    "if(parseFloat(cs.opacity||'1')<=0.01) return false;"  # BID068
    "var r=el.getBoundingClientRect();"  # BID068
    "if(r.width<40||r.height<24) return false;"  # BID068
    "if(r.bottom<=0||r.top>=innerHeight||r.right<=0||r.left>=innerWidth) return false;"  # BID068
    "}"  # BID072
    "return true;}catch(e){return false;}}"  # BID068
)  # BID068


def overlay_probe_expression() -> str:
    """Self-contained in-page expression: is a visible interactive popup open?

    Iterates every candidate matching :data:`OVERLAY_ELEMENT_SELECTOR` and accepts
    the first that satisfies the :data:`_OVERLAY_VISIBLE_JS` predicate. Kept here
    so controller and executor share one definition.
    """
    import json as _json

    return (
        "(() => { try {"
        "const sel=" + _json.dumps(OVERLAY_ELEMENT_SELECTOR) + ";"
        "const ok=" + _OVERLAY_VISIBLE_JS + ";"
        "for (const el of document.querySelectorAll(sel)) { if (ok(el)) return true; }"
        "return false; } catch (e) { return false; } })()"
    )


def floating_panel_probe_expression() -> str:  # BID067
    """自包含表达式：返回「当前可见浮层盒子」的指纹（数量 + class@rect 列表）。

    与 :func:`overlay_probe_expression` 不同，这里不看 class 名，纯按形态找浮层，
    因此能看见组件库自定义 class 的面板（如 Beisen ``common-unmodeled-layer``）。
    控制器在点击触发器**前后各取一次**：指纹变化即「面板真的开了」，据此避免对
    toggle 型触发器做破坏性的重试点击（BID067）。

    注意：这里用 :data:`_FLOATING_BOX_JS`（不看候选行）而非 :data:`_FLOATING_PANEL_JS`
    （带行数门槛）——差分要的是「有没有新盒子出现」，行识别是成员判定才需要的精确度；
    带行门槛会漏掉候选项不是 li/td 的自绘面板并触发破坏性重试（BID068）。"""
    return (  # BID067
        "(() => { try {"  # BID067
        "const ok=" + _FLOATING_BOX_JS + ";"  # BID068
        "const out=[];"  # BID067
        "const all=document.body?document.body.getElementsByTagName('*'):[];"  # BID067
        "for(let i=0;i<all.length;i++){"  # BID067
        "const el=all[i];"  # BID067
        "if(el.children.length===0) continue;"  # BID067
        "if(!ok(el)) continue;"  # BID067
        "const r=el.getBoundingClientRect();"  # BID067
        "const cn=(typeof el.className==='string')?el.className:((el.className&&el.className.baseVal)||'');"  # BID067
        "out.push(cn.slice(0,40)+'@'+Math.round(r.left)+','+Math.round(r.top)+','+Math.round(r.width)+','+Math.round(r.height));"  # BID067
        "}"  # BID067
        "return out.length+'|'+out.sort().join(';');"  # BID067
        "} catch (e) { return ''; } })()"  # BID067
    )  # BID067


# 本函数于BID089引入
def panel_state_probe_expression() -> str:
    """自包含表达式：一次扫描同时返回「可见浮层盒子指纹」与「是否紧贴本控件」。

    ``this`` 是被测控件，返回值 ``[数量, 是否紧贴(0/1), 指纹, 贴着的候选面板数]``：

    * 数量/指纹沿用 :data:`_FLOATING_BOX_JS`（出文档流 + 可见 + 有尺寸 + 在视口，
      不看 class 名）；但它**排除自身与「包含控件的祖先盒子」**，因此与
      :func:`floating_panel_probe_expression` 的计数不是同一口径，二者不可直接比较
      （BID090 澄清：拿 ``panel_state.count`` 去和浮层指纹里的数量比，会凭空产生
      「变少/变多」的假差分）；
    * 「紧贴」= 存在一个**不是自身、也不包含自身**的浮层盒子，水平覆盖控件宽度 ≥60%，
      且与控件相交 / 紧贴其上方或下方（≤400px），**并且它本身是候选面板**
      （:data:`_CANDIDATE_PANEL_JS`：listbox/menu/tree/grid role，或 ≥2 行候选/列表项）
      ——只看几何会把贴着字段渲染的校验提示/悬浮提示也算进去；只看 overlay role 而
      不排除 tooltip/dialog 同样会把**常驻校验提示**当成「已展开的候选面板」，让
      tool_08 一次都不点（BID092 真机复现）。
    * BID102：第 4 个返回值（``near``）用的是同一判据的**宽松一档**（没有候选 role 时
      1 行候选即算），``anchored`` 仍要求 ≥2 行。``near`` 只做点击前/后的差分计数，
      ``anchored`` 是「已展开」的最终断言，两者门槛不该共用——同 BID093 对重叠宽度的
      处理；否则「筛到只剩一行候选」会让 ``near`` 掉成 0，被误判成面板被关掉。

    为什么要多一个「紧贴」：判「这个下拉此刻是不是已经展开」若只看「页面里有没有浮层」，
    常驻的固定顶栏、页面正中的对话框/提示层都会被算进去（BID044 的触发器误判是同一个坑）。
    面板几乎总是贴着它的触发器渲染，而无关浮层不会；同时**排除包含控件的盒子**——控件
    常嵌在固定头部/常驻容器里，那些容器自身也满足盒形判据，不排除就会让「页面有固定
    头部」被当成「这个下拉已展开」（BID089 实测：假阳性会让工具跳过点击、面板永远打不开）。
    """
    return (  # BID089
        # 用 ``Runtime.callFunctionOn`` 调用（``this`` = 被测控件），所以这里必须是
        # **函数声明**本身，不能是 ``(function(){…})()`` 这种「调用表达式」
        # （CDP 会报 Given expression does not evaluate to a function，BID089 实测）。
        "function(){try{"  # BID089
        "var okBox=" + _FLOATING_BOX_JS + ";"  # BID089
        # BID092：这里要的是「候选面板」，不是任意 overlay。tooltip/dialog 紧贴字段时
        # 同样满足几何判据，若沿用 _FLOATING_PANEL_JS 就会被当成「已展开」。
        "var okPanel=" + _CANDIDATE_PANEL_JS + ";"  # BID092
        # BID102：``near`` 用**宽松一档**的同一判据（没有候选 role 时 1 行候选即算）。
        # 一次筛选把候选从 3 行筛到 1 行并不会让那个盒子变成「别的东西」——它仍是
        # 本控件的候选面板，只是候选少了；严格门槛会让 ``near`` 掉成 0，被
        # ``_panel_closed_since`` 误判成「面板被自己关掉」并补点（§1 CASE-AN）。
        "var okPanelLoose=" + _candidate_panel_js(1) + ";"  # BID102
        "var out=[];"  # BID089
        "var r=null;var el=this;"  # BID089
        # 控件自身可能是零尺寸的隐藏筛选框：向上找有面积的一层当锚定基准（≤4 层）。
        "for(var k=0;k<5&&el;k++){"  # BID089
        "var b=el.getBoundingClientRect();"  # BID089
        "if(b.width>=2&&b.height>=2){r=b;break;}"  # BID089
        "el=el.parentElement;}"  # BID089
        "var all=document.body?document.body.getElementsByTagName('*'):[];"  # BID089
        "var anchored=false;"  # BID089
        # BID092：除布尔 anchored 外再数「贴着本控件的候选面板盒子」个数。BID089/BID090
        # 用「全页浮层盒子总数」判「这一击把面板关掉了」，但总数会被同一击插入的
        # 无关浮层（保存提示/loading 遮罩）抵消——「先减一再加一」看不出变少，
        # 于是面板关了也报「已打开」（BID092 真机复现）。near 只数贴着本控件、
        # 且有候选语义的盒子，同一击的无关浮层不会进来。
        "var near=0;"  # BID092
        "for(var i=0;i<all.length;i++){"  # BID089
        "var e=all[i];"  # BID089
        "if(e.children.length===0)continue;"  # BID089
        "if(e===this)continue;"  # BID089
        "if(e.contains&&e.contains(this))continue;"  # BID089
        "if(!okBox(e))continue;"  # BID089
        "var p=e.getBoundingClientRect();"  # BID089
        "var cn=(typeof e.className==='string')?e.className:((e.className&&e.className.baseVal)||'');"  # BID089
        "out.push(cn.slice(0,40)+'@'+Math.round(p.left)+','+Math.round(p.top)+','"
        "+Math.round(p.width)+','+Math.round(p.height));"  # BID089
        "if(r&&p.width>=2&&p.height>=2&&okPanelLoose(e)){"  # BID089 / BID102
        "var overlap=Math.min(r.right,p.right)-Math.max(r.left,p.left);"  # BID089
        "var ho=overlap/Math.max(1,r.width);"  # BID089
        "var inter=!(p.bottom<r.top||p.top>r.bottom||p.right<r.left||p.left>r.right);"  # BID089
        "var below=p.top-r.bottom;var above=r.top-p.bottom;"  # BID089
        # BID093：``near`` 与 ``anchored`` 的门槛**不能共用**。``anchored`` 是「此刻是否
        # 已展开」的最终断言，要求面板基本覆盖控件（重叠 ≥60% 控件宽）；``near`` 只用于
        # 「数量变多/变少」的差分，门槛只需「水平有实质重叠」——宽控件配窄面板
        # （600 vs 280，重叠 47%）时若沿用 60%，``near`` 整个看不见这个面板，BID092
        # 的「候选面板变少」证据在最需要它的场景里失效（BID093 §1 CASE-F 真机复现）。
        "var adjacent=inter||(below>=-2&&below<=400)||(above>=-2&&above<=400);"  # BID093
        "if(overlap>=Math.min(r.width*0.6,120)&&adjacent)near++;"  # BID093
        # BID102：``anchored`` 仍要**严格**判据（≥2 行候选），否则「字段下方一条
        # 只有一行内容的提示/说明」会被当成「已展开」，回到 BID092 的假阳性死循环。
        # ``near`` 才用宽松档——它只回答「候选面板盒子还在不在」，不回答「已展开」。
        "if(ho>=0.6&&adjacent&&okPanel(e))anchored=true;}}"  # BID089 / BID102
        # BID109：``aria-expanded`` 与 ``document.hidden`` 一同回传。前者**只进诊断字段**
        # （panel.hints.aria），不参与任何 open/closed 判定——它可能挂在包装层、可能被
        # 受控组件在 blur 时先置 false 而面板还在画、也可能只是 a11y 镜像。历史实现
        # 没有拿它当判据是对的（见 browser_agent/panel.py 的模块说明）。
        "var aria=-1;var ae=this;"  # BID109
        "for(var k2=0;k2<4&&ae;k2++){"  # BID109
        "var av=(ae.getAttribute&&ae.getAttribute('aria-expanded'))||'';"  # BID109
        "if(av==='true'||av==='false'){aria=(av==='true')?1:0;break;}"  # BID109
        "ae=ae.parentElement;}"  # BID109
        "return [out.length,anchored?1:0,out.length+'|'+out.sort().join(';'),near,"  # BID109
        "aria,document.hidden?1:0];"  # BID109
        "}catch(e){return [0,0,'',-1,-1,0];}}"  # BID109
    )  # BID089


# 本函数于BID109引入
def panel_anchor_expression(index: int = 0) -> str:
    """返回**锚定在控件旁的第 ``index`` 个候选面板元素**（DOM 节点本身，不是值）。

    用途：给面板一个**身份**。CDP 的 ``Runtime.callFunctionOn`` 在
    ``returnByValue=False`` 时会把「返回一个 DOM 节点」换成 ``objectId``；
    之后所有「这个面板还在不在」都只问这几个节点（O(1)、不受页面其它浮层影响），
    不必再拿全页浮层计数去反推——BID089–BID108 二十轮的假阳性/假阴性都源于那个反推。

    **为什么要按 index 取多个**：一个控件旁可能同时有多个「长得像候选面板」的盒子
    （BID091 的常驻 ``sticky-hint``、BID101 的校验提示、真面板）。只认第一个会让
    「常驻提示」顶替真面板：提示永远可见 ⇒ 面板明明被点关了却判「还在」（BID109
    审计回归 CASE-AA/AD/AL/AO 就是这么炸的）。这里把候选**全部**认领下来，判据改成
    「被认领的节点里还有几个活着」——数量变化是身份级证据，不受候选行数/无关浮层影响。

    判据与 :func:`panel_state_probe_expression` 的 ``anchored`` **逐字一致**
    （同一组 ``_FLOATING_BOX_JS`` + ``_CANDIDATE_PANEL_JS`` + BID093 的 0.6 重叠门槛
    + BID102 的严格 2 行档）。两处若不一致，「谁算这个控件的面板」就会出现两套口径。

    **离场中的候选不认领**（BID055/BID110）：动作前带 leave 钩子类的盒子正在关闭，
    把它认领成「面板」会让基线虚高（``tracked_n`` 多算一个），之后它被移除时
    ``alive_n`` 下降会被误读成「面板关闭」。BID055 已用真实案例证明「节点可见 ≠
    面板开着」，所以这里用与 ``_PANEL_HANDLE_STATE_JS`` 同一套 ``_LEAVE_CLASS_JS``
    把它排除在身份之外；一个都不剩时 ``panel_track`` 返回 0，调用方按既有约定退回
    旧口径。

    拿不到第 ``index`` 个候选时返回 ``null``（调用方据此停止认领）。
    """
    return (  # BID109
        "function(i){try{"  # BID109
        "var okBox=" + _FLOATING_BOX_JS + ";"  # BID109
        "var okPanel=" + _CANDIDATE_PANEL_JS + ";"  # BID109
        "var leaveFn=" + _LEAVE_CLASS_JS + ";"  # BID110
        "var r=null;var el=this;"  # BID109
        "for(var k=0;k<5&&el;k++){"  # BID109
        "var b=el.getBoundingClientRect();"  # BID109
        "if(b.width>=2&&b.height>=2){r=b;break;}"  # BID109
        "el=el.parentElement;}"  # BID109
        "if(!r)return null;"  # BID109
        "var all=document.body?document.body.getElementsByTagName('*'):[];"  # BID109
        "var seen=0;"  # BID109
        "for(var j=0;j<all.length;j++){"  # BID109
        "var e=all[j];"  # BID109
        "if(e.children.length===0)continue;"  # BID109
        "if(e===this)continue;"  # BID109
        "if(e.contains&&e.contains(this))continue;"  # BID109
        "if(!okBox(e))continue;"  # BID109
        "var p=e.getBoundingClientRect();"  # BID109
        "if(p.width<2||p.height<2)continue;"  # BID109
        "if(!okPanel(e))continue;"  # BID109
        "var overlap=Math.min(r.right,p.right)-Math.max(r.left,p.left);"  # BID109
        "var ho=overlap/Math.max(1,r.width);"  # BID109
        "var inter=!(p.bottom<r.top||p.top>r.bottom||p.right<r.left||p.left>r.right);"  # BID109
        "var below=p.top-r.bottom;var above=r.top-p.bottom;"  # BID109
        "var adjacent=inter||(below>=-2&&below<=400)||(above>=-2&&above<=400);"  # BID109
        "if(!(ho>=0.6&&adjacent))continue;"  # BID109
        "if(leaveFn(e))continue;"  # BID110
        "if(seen==i)return e;"  # BID109
        "seen++;}"  # BID109
        "return null;}catch(err){return null;}}"  # BID109
    )  # BID109


# 本常量于BID110引入
# 离场钩子类判定：对齐 ``browser_agent/dom/build.py::_class_marks_leaving`` 的结论
# （BID055，有真实案例支撑）。
#
# BID055 的教训：组件库关闭浮层时先挂一个 **leave 钩子类** 播放退场动画，动画结束/组件
# 卸载前节点仍 ``display:block``、``opacity`` 可能未归零；标签页非活跃或动画事件被节流时
# leave 类可长期滞留。所以 **「节点可见」≠「面板开着」——只认 display/visibility/opacity
# 必漏**。BID109 的句柄活性判据恰好只认这一组字段，本轮把它接回 BID055 的结论。
#
# 判定规则（逐条对齐 BID055 的护栏）：
#   * leave 必须是**后缀**（``foo-leave`` / ``foo-leave-active``）；纯子串
#     ``leave-request``、``overflow-hidden`` 永不命中（后者以 ``-hidden`` 结尾）；
#   * 只认**离场**（leave/leaving/closing/exit/exiting），不认进场（``*-enter``）；
#   * 形态前提由调用方保证：本函数只查 class，不查 role/class hints——两个调用点
#     （``panel_anchor_expression`` / ``_PANEL_HANDLE_STATE_JS``）拿到的都已经是
#     ``anchored`` 候选面板，BID055 要求的「overlay 形态」在认领时已经成立；
#   * 祖先链只查 ≤4 层：组件库通常把 leave 类加在面板根或紧邻 wrapper 上，再远会误伤
#     页面级容器。
_LEAVE_CLASS_JS = (  # BID110
    "function(el){try{"  # BID110
    "var lv=el;"  # BID110
    "for(var li=0;li<5&&lv;li++){"  # BID110
    "var lc=(lv.getAttribute&&lv.getAttribute('class'))||'';"  # BID110
    "lc=lc.toLowerCase();"  # BID110
    "var ts=lc.split(/\\s+/);"  # BID110
    "for(var ti=0;ti<ts.length;ti++){"  # BID110
    "var t=ts[ti];if(!t)continue;"  # BID110
    "var b=t;"  # BID110
    "var tails=['-active','-to','-from','-start','-end'];"  # BID110
    "for(var xi=0;xi<tails.length;xi++){"  # BID110
    "if(b.length>tails[xi].length&&b.slice(-tails[xi].length)===tails[xi]){"  # BID110
    "b=b.slice(0,-tails[xi].length);break;}}"  # BID110
    "if(b==='leave'||b==='leaving'||b==='closing'||b==='exit'||b==='exiting')return 1;"  # BID110
    "if(b.length>6&&b.slice(-6)==='-leave')return 1;"  # BID110
    "if(b.length>8&&b.slice(-8)==='-leaving')return 1;"  # BID110
    "if(b.length>8&&b.slice(-8)==='-closing')return 1;"  # BID110
    "if(b.length>5&&b.slice(-5)==='-exit')return 1;"  # BID110
    "if(b.length>8&&b.slice(-8)==='-exiting')return 1;}"  # BID110
    "lv=lv.parentElement;}"  # BID110
    "return 0;}catch(err){return 0;}}"  # BID110
)  # BID110


# 本常量于BID109引入
# 被跟踪面板句柄的「还在不在」查询：只问这一个节点，不扫全页。
# 返回值 ``[connected, cssHidden, faint, ariaHidden, width, height, leaving]``：
#   * ``connected=0``   → 节点已从文档移除（关闭 / 重新挂载成新节点）；
#   * ``cssHidden=1``   → display:none 或 visibility:hidden；
#   * ``faint=1``       → opacity≈0（入场首帧；页面不可见时 rAF 冻结，此项不可信，
#                          由 Python 侧按 ``page_hidden`` 决定是否采信，BID072）；
#   * ``ariaHidden=1``  → 面板自身 aria-hidden=true（部分组件库用它代替 display:none）；
#   * ``leaving=1``     → 自身或 ≤4 层祖先带离场钩子类（BID055/BID110）。离场中的
#                          节点**不算活着**：它正在关闭，节点却仍可能 display:block、
#                          opacity 未归零。但它也**不是「已关闭」的强证据**——按
#                          BID096/BID098，必须走确认窗口等它自己挂回来。
_PANEL_HANDLE_STATE_JS = (  # BID109
    "function(){try{"  # BID109
    "var el=this;"  # BID109
    "if(!el)return [-1,0,0,0,0,0,0];"  # BID109 / BID110
    "var connected=(typeof el.isConnected==='boolean')"  # BID109
    "?el.isConnected:(document.contains?document.contains(el):true);"  # BID109
    "if(!connected)return [0,0,0,0,0,0,0];"  # BID109 / BID110
    "var cs=getComputedStyle(el);"  # BID109
    "var hid=(cs.display==='none'||cs.visibility==='hidden')?1:0;"  # BID109
    "var faint=(parseFloat(cs.opacity||'1')<=0.01)?1:0;"  # BID109
    "var ah=(el.getAttribute&&el.getAttribute('aria-hidden')==='true')?1:0;"  # BID109
    "var r=el.getBoundingClientRect();"  # BID109
    "var leaving=(" + _LEAVE_CLASS_JS + ")(el);"  # BID110
    "return [1,hid,faint,ah,Math.round(r.width),Math.round(r.height),leaving];"  # BID109 / BID110
    "}catch(err){return [-1,0,0,0,0,0,0];}}"  # BID109 / BID110
)  # BID109


class ActionError(RuntimeError):
    pass


def _sleep(a: float, b: float) -> None:
    time.sleep(random.uniform(a, b))


# 本组常量于BID112引入
_UNSHIFTED_PUNCT = {
    " ": ("Space", 32),
    "-": ("Minus", 189),
    "=": ("Equal", 187),
    "[": ("BracketLeft", 219),
    "]": ("BracketRight", 221),
    "\\": ("Backslash", 220),
    ";": ("Semicolon", 186),
    "'": ("Quote", 222),
    ",": ("Comma", 188),
    ".": ("Period", 190),
    "/": ("Slash", 191),
    "`": ("Backquote", 192),
}
_SHIFTED_PUNCT = {
    "!": ("Digit1", 49),
    "@": ("Digit2", 50),
    "#": ("Digit3", 51),
    "$": ("Digit4", 52),
    "%": ("Digit5", 53),
    "^": ("Digit6", 54),
    "&": ("Digit7", 55),
    "*": ("Digit8", 56),
    "(": ("Digit9", 57),
    ")": ("Digit0", 48),
    "_": ("Minus", 189),
    "+": ("Equal", 187),
    "{": ("BracketLeft", 219),
    "}": ("BracketRight", 221),
    "|": ("Backslash", 220),
    ":": ("Semicolon", 186),
    '"': ("Quote", 222),
    "<": ("Comma", 188),
    ">": ("Period", 190),
    "?": ("Slash", 191),
    "~": ("Backquote", 192),
}


# 本函数于BID112引入
def _char_key_info(char: str) -> Optional[tuple[str, str, int, int]]:
    """Return ``(key, code, windowsVirtualKeyCode, modifiers)`` for one ASCII char.

    Returns ``None`` for characters with no simple physical key (CJK, emoji,
    control chars): the caller then keeps the old minimal keyDown/keyUp shape.
    ``modifiers=8`` means Shift, matching how Chrome reports symbols that need
    the Shift key (``!`` / ``@`` / uppercase letters).
    """
    if len(char) != 1:
        return None
    if "0" <= char <= "9":
        return (char, f"Digit{char}", ord(char), 0)
    if "a" <= char <= "z":
        return (char, f"Key{char.upper()}", ord(char.upper()), 0)
    if "A" <= char <= "Z":
        return (char, f"Key{char}", ord(char), 8)
    info = _UNSHIFTED_PUNCT.get(char)
    if info is not None:
        return (char, info[0], info[1], 0)
    info = _SHIFTED_PUNCT.get(char)
    if info is not None:
        return (char, info[0], info[1], 8)
    return None


class ActionExecutor:
    def __init__(self, client: CDPClient, session_id: str) -> None:
        self.client = client
        self.session = session_id
        self._mouse: tuple[float, float] = (random.uniform(100, 400), random.uniform(100, 400))
        # BID109：被跟踪候选面板元素的 CDP objectId 列表（「这个控件的这个面板」的身份）。
        # 每个互动开始时由 controller 调用 :meth:`panel_forget` 复位，因此同一时刻
        # 最多只持有这一组句柄；拿到句柄后，``panel_state()`` 会顺带回传「还活着几个」，
        # 判据不再需要从「全页浮层计数」反推（BID089–BID108 二十轮的根因）。
        #
        # 为什么是一组而不是一个：控件旁可能同时有多个「像候选面板」的盒子
        # （BID091 的常驻 sticky-hint、BID101 的校验提示、真面板）。只认第一个会让
        # 常驻提示顶替真面板——提示永远可见 ⇒ 面板被点关了也判「还在」（BID109 审计
        # CASE-AA/AD/AL/AO 的回归就是它）。认领**全部**候选之后，判据看「还活着几个」，
        # 数量变化是身份级证据，不受候选行数与无关浮层影响。
        self._panel_object_ids: list[str] = []  # BID109

    # ------------------------------------------------------------------ #
    # low level
    # ------------------------------------------------------------------ #
    def _send(self, method: str, params: dict) -> dict:
        return self.client.send(method, params, session_id=self.session)

    def _send_input(self, method: str, params: dict) -> None:
        """Send an input event best-effort with a short timeout.

        Input events are "fire and forget": once handed to Chrome the effect
        happens regardless of when/if the ACK arrives. On some machines the ACK
        for a single ``Input.dispatchMouseEvent`` can be delayed by seconds;
        waiting on it would turn a ~20-step human-like mouse move into tens of
        seconds. We bound the wait (``timing.cdp.input_timeout``) and ignore a
        timeout — the next step proceeds and a late ACK is matched to a slot
        that no longer exists (harmlessly ignored).
        """
        try:
            self.client.send(
                method, params, session_id=self.session,
                timeout=timing.get().cdp.input_timeout,
            )
        except CDPError:
            pass

    def _send_input_nowait(self, method: str, params: dict) -> None:
        """Send an input event without waiting for its ACK at all.

        Used for intermediate mouse moves: they are pure cosmetics, so a slow
        ACK must never stall the action. Ordering is preserved by the shared
        WebSocket, and the click itself is detected by the DOM diff afterwards.
        """
        try:
            self.client.send_nowait(method, params, session_id=self.session)
        except Exception:  # noqa: BLE001 - best effort
            pass

    def _dispatch_mouse(
        self,
        event_type: str,
        x: float,
        y: float,
        button: str = "none",
        buttons: int = 0,
        click_count: int = 0,
        delta_x: float = 0,
        delta_y: float = 0,
    ) -> None:
        params = {
            "type": event_type,
            "x": x,
            "y": y,
            "button": button,
            "buttons": buttons,
            "clickCount": click_count,
        }
        if event_type == "mouseWheel":
            params["deltaX"] = delta_x
            params["deltaY"] = delta_y
            self._send_input("Input.dispatchMouseEvent", params)
            return
        if event_type == "mouseMoved":
            # Intermediate move: fire-and-forget so a slow ACK cannot stall a
            # multi-step human-like move (observed up to seconds per event).
            self._send_input_nowait("Input.dispatchMouseEvent", params)
            return
        self._send_input("Input.dispatchMouseEvent", params)

    def _resolve(self, backend_node_id: int) -> Optional[str]:
        try:
            res = self._send("DOM.resolveNode", {"backendNodeId": backend_node_id})
            return (res.get("object") or {}).get("objectId")
        except Exception:
            return None

    def _call_on_node(self, object_id: str, function: str, args: Optional[list] = None) -> object:
        res = self._send(
            "Runtime.callFunctionOn",
            {
                "objectId": object_id,
                "functionDeclaration": function,
                "arguments": args or [],
                "returnByValue": True,
            },
        )
        return (res.get("result") or {}).get("value")

    # ------------------------------------------------------------------ #
    # geometry
    # ------------------------------------------------------------------ #
    def _node_box(
        self, backend_node_id: int
    ) -> Optional[tuple[float, float, float, float]]:
        """Return (x, y, w, h) in viewport coordinates, scrolling into view first.

        The scroll-into-view is made instant (many component sites set
        ``scroll-behavior: smooth``) and we wait until the element's own geometry
        settles, so the returned box — and any DOM capture taken right after — is
        a stable frame, not a mid-animation one.
        """
        self._force_scroll_behavior_auto()
        try:
            self._send("DOM.scrollIntoViewIfNeeded", {"backendNodeId": backend_node_id})
        except Exception:
            pass
        self._wait_box_stable(backend_node_id)
        _sleep(*timing.get().actions.node_box)
        return self._raw_box(backend_node_id)

    def _raw_box(
        self, backend_node_id: int
    ) -> Optional[tuple[float, float, float, float]]:
        """Current (x, y, w, h) in viewport coordinates, without scrolling."""
        try:
            res = self._send("DOM.getContentQuads", {"backendNodeId": backend_node_id})
            quads = res.get("quads") or []
        except Exception:
            quads = []
        best = None
        best_area = 0.0
        for quad in quads:
            if len(quad) >= 8:
                xs = quad[0::2]
                ys = quad[1::2]
                w = max(xs) - min(xs)
                h = max(ys) - min(ys)
                if w * h > best_area:
                    best_area = w * h
                    best = (min(xs), min(ys), w, h)
        if best:
            return best

        try:
            res = self._send("DOM.getBoxModel", {"backendNodeId": backend_node_id})
            content = (res.get("model") or {}).get("content") or []
            if len(content) >= 8:
                xs = content[0::2]
                ys = content[1::2]
                return (min(xs), min(ys), max(xs) - min(xs), max(ys) - min(ys))
        except Exception:
            pass

        object_id = self._resolve(backend_node_id)
        if object_id:
            try:
                rect = self._call_on_node(
                    object_id,
                    "function(){const r=this.getBoundingClientRect();"
                    "return {x:r.x,y:r.y,w:r.width,h:r.height};}",
                )
                if rect:
                    return (rect["x"], rect["y"], rect["w"], rect["h"])
            except Exception:
                pass
        return None

    def _wait_box_stable(
        self,
        backend_node_id: int,
        timeout: float = 0.8,
        interval: float = 0.05,
        quiet_reads: int = 2,
    ) -> None:
        """Poll the element's viewport rect until it stops moving.

        Covers both document scrolls and inner-container scrolls: whichever
        ancestor the browser chose to scroll, the element's on-screen box is what
        matters, and a ``scroll-behavior: smooth`` ancestor animates it over
        several frames. Reading geometry (or capturing the DOM) before this
        settles returned a mid-animation frame.
        """
        prev = self._raw_box(backend_node_id)
        stable = 0
        deadline = time.time() + timeout
        while time.time() < deadline:
            time.sleep(interval)
            cur = self._raw_box(backend_node_id)
            if prev is not None and cur is not None:
                if max(abs(a - b) for a, b in zip(prev, cur)) <= 1.0:
                    stable += 1
                    if stable >= quiet_reads:
                        return
                else:
                    stable = 0
            prev = cur

    def _node_center(self, backend_node_id: int) -> Optional[tuple[float, float]]:
        box = self._node_box(backend_node_id)
        if not box:
            return None
        x, y, w, h = box
        return (x + w / 2.0, y + h / 2.0)

    # 本函数于BID068引入
    def scroll_into_view(self, backend_node_id: int) -> bool:  # BID068 / BID078
        """把节点滚入视口并等其几何稳定（不点击、不移动鼠标）。  # BID068

        浮层「点前/点后」指纹是**视口坐标**（``getBoundingClientRect``）拼出来的；若点击
        自身会把页面滚动（触发者在折叠区时 ``click`` 内部会先 scrollIntoView），那么滚动
        会让大量常驻盒子的 rect 整体位移，指纹凭空变化，被误判成「浮层已打开」。在取
        ``panels_before`` 之前先调用本方法把视口稳定下来，之后 ``click`` 的滚动即为空操作，
        指纹只会因「真的新出现了浮层」而变化（BID068）。  # BID068

        返回「这次调用是否真的移动了节点在视口中的位置」（BID078）：调用方据此判断
        页面是否被自己滚动了——滚动会把「因滚动新进入视口」的整屏内容混进增量 diff，
        需要在动作前重建 diff 基线。
        """
        before = self._raw_box(backend_node_id)  # BID078
        self._node_box(backend_node_id)  # BID068
        after = self._raw_box(backend_node_id)  # BID078
        if before is None or after is None:  # BID078
            return False  # BID078
        return max(abs(a - b) for a, b in zip(before, after)) > 1.0  # BID078

    # ------------------------------------------------------------------ #
    # human-like mouse
    # ------------------------------------------------------------------ #
    def _human_move(self, target: tuple[float, float]) -> None:
        x0, y0 = self._mouse
        x1, y1 = target
        distance = ((x1 - x0) ** 2 + (y1 - y0) ** 2) ** 0.5
        steps = max(8, min(20, int(distance / 40) + 8))
        for i in range(1, steps + 1):
            t = i / steps
            eased = t * t * (3 - 2 * t)
            x = x0 + (x1 - x0) * eased + random.uniform(-1.5, 1.5)
            y = y0 + (y1 - y0) * eased + random.uniform(-1.5, 1.5)
            self._dispatch_mouse("mouseMoved", x, y)
            _sleep(*timing.get().actions.move_step)
        self._dispatch_mouse("mouseMoved", x1, y1)
        self._mouse = (x1, y1)

    def _is_occluded(self, backend_node_id: int, x: float, y: float) -> bool:
        object_id = self._resolve(backend_node_id)
        if not object_id:
            return False
        try:
            result = self._call_on_node(
                object_id,
                "function(x,y){const el=document.elementFromPoint(x,y);"
                "return !(el && (el===this || this.contains(el)));}",
                [{"value": x}, {"value": y}],
            )
            return bool(result)
        except Exception:
            return False

    def _js_click(self, backend_node_id: int) -> None:
        object_id = self._resolve(backend_node_id)
        if object_id:
            try:
                # Focus first: ``HTMLElement.click()`` does *not* move focus, so a
                # following ``Input.insertText`` would land in whatever element is
                # still focused (see ``input_text``). For non-focusable elements
                # ``focus()`` is a harmless no-op.
                #
                # Then fire the click on the element that actually owns the handler.
                # A JS ``this.click()`` on a *wrapper* does not reach a handler
                # bound to an inner icon (radio / checkbox rows name the wrapper's
                # icon as the control): the handler sits on the descendant, and
                # ``click()`` never walks down. Dispatch on the deepest
                # ``cursor:pointer`` descendant instead, which hits the real control
                # and bubbles exactly like a real mouse click.
                self._call_on_node(
                    object_id,
                    "function(){try{this.focus({preventScroll:true});}catch(e){}"
                    "var tag=this.tagName;"
                    "var semantic=(tag==='A'||tag==='BUTTON'||tag==='INPUT'||"
                    "tag==='SELECT'||tag==='TEXTAREA'||tag==='OPTION'||tag==='SUMMARY');"
                    "var t=this;"
                    "if(!semantic){try{"
                    "var q=this.querySelectorAll('*');"
                    "var cap=q.length<500?q.length:500;"
                    "for(var i=0;i<cap;i++){var cs;"
                    "try{cs=getComputedStyle(q[i]);}catch(e){continue;}"
                    "if(cs&&cs.cursor==='pointer'){t=q[i];break;}}}catch(e){}}"
                    "if(t&&t!==this&&t.dispatchEvent){"
                    "t.dispatchEvent(new MouseEvent('click',"
                    "{bubbles:true,cancelable:true,view:window}));}"
                    "else{try{this.click();}catch(e){}}"
                    "}",
                )
            except Exception:
                pass

    def js_click(self, backend_node_id: int) -> None:
        """Public JS-click (used as a no-op fallback by the controller)."""
        self._js_click(backend_node_id)

    def element_inside_overlay(self, backend_node_id: int) -> bool:
        """True if ``backend_node_id`` sits inside a currently visible popup.

        The controller neutralises the page (``blur_active`` + ``park_mouse``)
        before/after a click to strip hover / focus noise from the no-op
        signature. But blurring an already-open dropdown dismisses it, so an
        option click would miss its (now hidden) target and be misreported as a
        no-op. When the target is inside a live popup the caller skips that
        neutralisation so the option stays clickable.

        Membership is decided two ways along the ancestor chain: the class-name
        ``OVERLAY_ELEMENT_SELECTOR``, and the class-agnostic structural
        ``_FLOATING_PANEL_JS`` (BID067). The latter catches component libraries
        whose panel class the list does not know (Beisen ``common-unmodeled-layer``),
        without which the option's panel would be blurred shut before the click.
        """
        object_id = self._resolve(backend_node_id)
        if not object_id:
            return False
        script = (
            "function(sel){try{"
            "var ok=" + _OVERLAY_VISIBLE_JS + ";"
            # 除 class 清单外，再沿祖先链做**结构性**浮层判定：组件库自定义 class
            # 的面板（Beisen ``common-unmodeled-layer``）不在清单里，但它自身的
            # 形态满足 ``_FLOATING_PANEL_JS``。缺了这一步，点击面板内的候选项之前
            # 会先 blur（列表为空 ⇒ 该候选被视为「不在浮层内」），把面板关掉，
            # 导致点空（BID067）。
            "var panel=" + _FLOATING_PANEL_JS + ";"  # BID067
            "var el=this;"
            "while(el&&el!==document){"
            "if(el.matches&&el.matches(sel)&&ok(el)) return true;"
            "if(panel(el)) return true;"  # BID067
            "el=el.parentElement;}"
            "return false;}catch(e){return false;}}"
        )
        try:
            return bool(
                self._call_on_node(
                    object_id, script, [{"value": OVERLAY_ELEMENT_SELECTOR}]
                )
            )
        except Exception:
            return False

    def floating_panel_fingerprint(self) -> str:  # BID067
        """可见浮层的结构指纹（数量 + class@rect），用于「点前/点后」差分。

        使用 :data:`_FLOATING_BOX_JS`（盒子形态，不看候选行）做「点前/点后」差分，
        不看 class 名，故能感知任意自定义 class 面板的打开/关闭（BID067/BID068）。"""
        try:  # BID067
            value = self._eval(floating_panel_probe_expression())  # BID067
        except Exception:  # BID067
            return ""  # BID067
        return str(value) if value is not None else ""  # BID067

    # 本函数于BID089引入
    def panel_state(self, backend_node_id: int) -> dict:
        """控件此刻的浮层状态：``{"count", "anchored", "fingerprint", "near"}``。

        ``anchored`` 表示「控件旁边确实贴着一个可见**候选**面板」——这是判「这个下拉
        是不是已经展开」的**结构+几何**证据，比 class 清单（``_overlay_open``）稳：
        组件库的自绘面板常挂本工具不认识的 class（BID067/068），只看清单会把「已展开」
        判成「没展开」，于是补点一次把面板 toggle 关掉。``count`` 取不到时为 ``-1``
        （= 无法观测），调用方必须把它与「0 个浮层」区分开。

        ``near``（BID092）：贴着本控件、且有候选语义的浮层盒子个数（取不到时 ``-1``）。
        它与 ``anchored`` 同源（都走 :data:`_CANDIDATE_PANEL_JS` 的生成函数），但比布尔值
        能回答「点前那个面板还在不在」：判「这一击把面板关掉了」若用全页 ``count`` 的差分，
        会被同一击插入的无关浮层（保存提示/loading 遮罩）抵消；``near`` 只数本控件
        旁边的东西，无关浮层进不来。
        BID102：``near`` 用的是**宽松一档**的候选判据（没有候选 role 时 1 行候选即算，
        ``_candidate_panel_js(1)``），``anchored`` 仍要求 ≥2 行——所以「筛选把候选从
        3 行筛到 1 行」不会让 ``near`` 下降，不会被误读成「面板被关掉」。

        ``count`` 的口径（BID090 澄清）：它是「排除自身与包含控件的祖先盒子之后」的
        浮层盒子数，用于与本控件自身的状态做**同一口径**的前后对比；不要拿它去和
        :meth:`floating_panel_fingerprint` 的首段数量比较（后者不排除祖先容器）。

        BID109 起多回传四个键，全部服务于「给面板一个身份」：

        * ``tracked`` / ``alive``：是否持有面板句柄，以及那**一个**节点此刻的状态
          （``1`` 在场且可见 / ``0`` 不在了 / ``-1`` 没跟踪）。有了它，「这一击有没有
          把面板关掉」不再需要 ``count``/``near`` 去猜（BID101/102 那两轮修的就是
          「聚合量被无关浮层带偏」）；``alive == -1`` 时调用方必须退回旧口径；
        * ``aria_expanded``：触发器（≤4 层祖先）上的 ``aria-expanded`` 三态。
          **只进诊断字段，永不参与判定**——它可能挂在包装层、可能 stale、
          可能是 a11y 镜像（见 ``browser_agent/panel.py`` 的模块说明）；
        * ``page_hidden``：``document.hidden``。页面不可见时句柄的「可见」不可信，
          调用方要按 BID072「不可观测 ⇒ 不下否定结论」处理。
        """
        empty = {  # BID089 / BID092
            "count": -1,  # BID089
            "anchored": False,  # BID089
            "fingerprint": "",  # BID089
            "near": -1,  # BID092
            "tracked": False,  # BID109
            "alive": panel_evidence.ALIVE_UNKNOWN,  # BID109
            "aria_expanded": None,  # BID109
            "page_hidden": False,  # BID109
        }  # BID089 / BID092
        object_id = self._resolve(backend_node_id)  # BID089
        if not object_id:  # BID089
            return dict(empty)  # BID089
        try:  # BID089
            value = self._call_on_node(object_id, panel_state_probe_expression())  # BID089
        except Exception:  # noqa: BLE001  # BID089
            return dict(empty)  # BID089
        if not isinstance(value, (list, tuple)) or len(value) < 3:  # BID089
            return dict(empty)  # BID089
        try:  # BID089
            count = int(value[0])  # BID089
        except (TypeError, ValueError):  # BID089
            count = -1  # BID089
        try:  # BID092
            near = int(value[3])  # BID092
        except (IndexError, TypeError, ValueError):  # BID092
            near = -1  # BID092
        aria_expanded = None  # BID109
        page_hidden = False  # BID109
        if len(value) >= 6:  # BID109
            try:  # BID109
                aria_raw = int(value[4])  # BID109
            except (TypeError, ValueError):  # BID109
                aria_raw = -1  # BID109
            if aria_raw in (0, 1):  # BID109
                aria_expanded = bool(aria_raw)  # BID109
            page_hidden = bool(value[5])  # BID109
        state = {  # BID089
            "count": count,  # BID089
            "anchored": bool(value[1]),  # BID089
            "fingerprint": str(value[2] or ""),  # BID089
            "near": near,  # BID092
            "tracked": False,  # BID109
            "alive": panel_evidence.ALIVE_UNKNOWN,  # BID109
            "aria_expanded": aria_expanded,  # BID109
            "page_hidden": page_hidden,  # BID109
        }  # BID089
        handle = self.panel_object_state()  # BID109
        if handle.get("tracked"):  # BID109
            state.update(handle)  # BID109
        return state  # BID089

    # 本函数于BID109引入
    def panel_forget(self) -> None:
        """释放被跟踪的候选面板句柄。

        每个互动开始时调用一次：句柄是「本次动作看到的那几个面板候选」，跨动作复用会让
        ``alive_n`` 回答上一个控件的问题（比没句柄更糟）。``Runtime.releaseObject``
        失败不影响正确性（执行上下文销毁/导航也会回收），因此吞掉异常。
        """
        object_ids = self._panel_object_ids  # BID109
        self._panel_object_ids = []  # BID109
        for object_id in object_ids:  # BID109
            try:  # BID109
                self._send("Runtime.releaseObject", {"objectId": object_id})  # BID109
            except Exception:  # noqa: BLE001  # BID109
                pass  # BID109

    # 本函数于BID109引入
    _PANEL_TRACK_MAX = 3  # BID109

    def panel_track(self, backend_node_id: int) -> bool:
        """给「锚定在这个控件旁的候选面板」认领身份（最多 ``_PANEL_TRACK_MAX`` 个）。

        只在**动作前控件旁本来就有候选面板**时才值得调用：那是唯一需要区分
        「面板被自己点关」与「无关浮层被清掉」的场合（BID089–BID108 的 toggle /
        受控展开 / 常驻假面板全都落在这里）。普通「点击打开面板」不需要身份——
        面板是这次点击带来的，不存在「之前那个还在不在」的问题。

        **为什么认领一组而不是一个**：控件旁可能同时有多个「像候选面板」的盒子
        （BID091 的常驻 ``sticky-hint``、BID101 的校验提示、真面板）。只认第一个会让
        常驻提示顶替真面板（提示永远可见 ⇒ 面板被点关了也判「还在」）。认领全部候选后，
        判据看「还活着几个」——数量变化是身份级证据，与候选行数、无关浮层都无关。

        返回认领到的候选个数（0 = 没拿到）。拿不到（自绘面板没有被 ``anchored`` 认出来、
        节点在 ``scroll_into_view`` 后重渲染了）时返回 ``0``，调用方必须退回旧口径，
        **不得**凭空构造一个「差不多的节点」当身份。
        """
        self.panel_forget()  # BID109
        object_id = self._resolve(backend_node_id)  # BID109
        if not object_id:  # BID109
            return False  # BID109
        try:  # BID109
            for index in range(self._PANEL_TRACK_MAX):  # BID109
                try:  # BID109
                    res = self._send(  # BID109
                        "Runtime.callFunctionOn",  # BID109
                        {  # BID109
                            "objectId": object_id,  # BID109
                            "functionDeclaration": panel_anchor_expression(index),  # BID109
                            "arguments": [{"value": index}],  # BID109
                            "returnByValue": False,  # BID109
                        },  # BID109
                    )  # BID109
                except Exception:  # noqa: BLE001  # BID109
                    break  # BID109
                panel_id = (res.get("result") or {}).get("objectId")  # BID109
                if not panel_id:  # BID109
                    break  # BID109
                self._panel_object_ids.append(panel_id)  # BID109
        finally:  # BID109
            try:  # BID109
                self._send("Runtime.releaseObject", {"objectId": object_id})  # BID109
            except Exception:  # noqa: BLE001  # BID109
                pass  # BID109
        return len(self._panel_object_ids)  # BID109

    # 本函数于BID109引入
    def panel_object_state(self) -> dict:
        """查询被跟踪候选面板此刻「还活着几个」（每个 O(1)，不扫全页）。

        返回 ``{"tracked": bool, "alive_n": int, "tracked_n": int, "alive": -1|0|1}``：

        * ``tracked_n`` 是动作前认领到的候选个数（基线，整个互动内不变）；
        * ``alive_n`` 是此刻仍「在场且可见、且**不在离场中**」的个数；
        * ``alive`` 是给旧判据用的三态（``1`` 还有、``0`` 全没了、``-1`` 没跟踪）。

        判据为什么看「个数」而不是「某一个节点」：控件旁的常驻提示盒会让单个句柄恒真，
        而**候选集合的大小变化**是身份级证据——真面板消失、提示还在时 ``alive_n`` 会
        从 2 掉到 1，与「无关浮层进出」无关（BID101 的 toast、BID102 的候选行数变化
        都不会改变 ``alive_n``）。

        ``callFunctionOn`` 报错（对象已回收 / 执行上下文换了 / 节点已移除）一律按
        「这个节点不在了」计。``faint``（opacity≈0，入场首帧）不计为活着，但也不作为
        「关掉了」的**唯一**证据——调用方仍走确认窗口（BID096/BID098）。

        **离场中的节点不计为活着**（BID055/BID110）：组件库关闭浮层时先挂 leave 钩子
        类播放退场动画，此时节点仍 ``display:block``、``opacity`` 未归零，只认可见性会
        把「正在关闭」读成「还开着」（``alive_n`` 恒不降 ⇒ ``closed_since`` 恒假 ⇒
        漏补点）。但 ``leaving`` 同理**不是「已关闭」的强证据**：组件可能只是重挂前先
        离场（BID098 CASE-T），所以 ``alive_n`` 的下降仍必须经过调用方的确认窗口，
        不得直接判否定结论（BID072/BID096/BID098）。
        """
        if not self._panel_object_ids:  # BID109
            return {  # BID109
                "tracked": False,  # BID109
                "tracked_n": 0,  # BID109
                "alive_n": 0,  # BID109
                "alive": panel_evidence.ALIVE_UNKNOWN,  # BID109
            }  # BID109
        alive_n = 0  # BID109
        details: list[dict] = []  # BID109
        for object_id in self._panel_object_ids:  # BID109
            try:  # BID109
                res = self._send(  # BID109
                    "Runtime.callFunctionOn",  # BID109
                    {  # BID109
                        "objectId": object_id,  # BID109
                        "functionDeclaration": _PANEL_HANDLE_STATE_JS,  # BID109
                        "arguments": [],  # BID109
                        "returnByValue": True,  # BID109
                    },  # BID109
                )  # BID109
            except Exception:  # noqa: BLE001  # BID109
                details.append({"reason": "gone"})  # BID109
                continue  # BID109
            value = (res.get("result") or {}).get("value")  # BID109
            if not isinstance(value, (list, tuple)) or len(value) < 6:  # BID109
                details.append({"reason": "gone"})  # BID109
                continue  # BID109
            try:  # BID109
                connected = int(value[0])  # BID109
                css_hidden = int(value[1])  # BID109
                faint = int(value[2])  # BID109
                aria_hidden = int(value[3])  # BID109
                leaving = int(value[6]) if len(value) >= 7 else 0  # BID110
            except (TypeError, ValueError):  # BID109
                details.append({"reason": "gone"})  # BID109
                continue  # BID109
            shown = (  # BID109
                connected == 1  # BID109
                and not css_hidden  # BID109
                and not aria_hidden  # BID109
                and not faint  # BID109
                and not leaving  # BID110
            )  # BID109
            if shown:  # BID109
                alive_n += 1  # BID109
            details.append(  # BID109
                {  # BID109
                    "connected": bool(connected),  # BID109
                    "css_hidden": bool(css_hidden),  # BID109
                    "faint": bool(faint),  # BID109
                    "aria_hidden": bool(aria_hidden),  # BID109
                    "leaving": bool(leaving),  # BID110
                    "width": value[4],  # BID109
                    "height": value[5],  # BID109
                }  # BID109
            )  # BID109
        return {  # BID109
            "tracked": True,  # BID109
            "tracked_n": len(self._panel_object_ids),  # BID109
            "alive_n": alive_n,  # BID109
            "alive": (  # BID109
                panel_evidence.ALIVE_ALIVE  # BID109
                if alive_n > 0  # BID109
                else panel_evidence.ALIVE_GONE  # BID109
            ),  # BID109
            "alive_detail": details,  # BID109
        }  # BID109

    def is_popup_trigger(self, backend_node_id: int) -> bool:
        """True if the click target opens a self-drawn popup (combobox/haspopup).

        ``backend_node_id`` (or any ancestor, or any descendant) carrying
        ``aria-haspopup`` / ``role="combobox"`` means the click may open a popup
        that the component library dismisses on ``blur`` (a select's hidden search
        input is a *descendant* of the visible selector, so both directions are
        checked). The controller uses this to skip its blur/park neutralisation
        around such a click, so the just-opened option list survives to capture.
        """
        object_id = self._resolve(backend_node_id)
        if not object_id:
            return False
        script = (
            "function(sel){try{"
            "if(this.closest&&this.closest(sel)) return true;"
            "if(this.querySelector&&this.querySelector(sel)) return true;"
            "return false;}catch(e){return false;}}"
        )
        try:
            return bool(
                self._call_on_node(object_id, script, [{"value": _POPUP_TRIGGER_SELECTOR}])
            )
        except Exception:
            return False

    def _quiet_point(self) -> Optional[tuple[float, float]]:
        """Find a point over a non-interactive area, to "park" the mouse.

        The tool's own mouse move induces ``:hover``; component libraries respond
        to hover by toggling classes (e.g. a search box's clear button) or even
        re-rendering, which changes ``outerHTML`` without any functional change.
        Parking the mouse over a non-interactive element before/after an action
        removes that noise so ``dom_signature`` can tell a real change from a no-op.

        A real app page is covered edge-to-edge by app ``<div>``s, so the old
        "only ``<html>``/``<body>`` qualifies" scan almost always found nothing
        and ``park_mouse`` became a silent no-op — the no-op detection then
        stayed fooled by hover, exactly the bug this hook exists to fix. We now
        accept any point whose top element is *not interactive* (no
        ``cursor:pointer``, no control tag, no ``role``/``tabindex``), preferring
        ``<html>``/``<body>`` when present. Parking at a *consistent* point is
        what matters: before/after both sit on the same element, so even a hover
        effect of that element cancels out.
        """
        try:
            value = self._eval(
                "(function(){var w=window.innerWidth,h=window.innerHeight;"
                "function inert(el){if(!el)return false;var t=el.tagName;"
                "if(t==='HTML'||t==='BODY')return true;"
                "if(t==='A'||t==='BUTTON'||t==='INPUT'||t==='SELECT'||"
                "t==='TEXTAREA'||t==='OPTION'||t==='SUMMARY')return false;"
                "var cs;try{cs=getComputedStyle(el);}catch(e){return false;}"
                "if(cs.cursor==='pointer')return false;"
                "if(el.getAttribute&&(el.getAttribute('role')||"
                "el.getAttribute('tabindex')!=null))return false;"
                "return true;}"
                "var best='';"
                "for(var y=1;y<h;y+=29){for(var x=1;x<w;x+=29){"
                "var el=document.elementFromPoint(x,y);"
                "if(!inert(el))continue;"
                "if(el.tagName==='HTML'||el.tagName==='BODY'){return x+':'+y;}"
                "if(!best){best=x+':'+y;}}}"
                "return best;})()"
            )
        except Exception:
            return None
        if not value:
            # Last resort: a fixed, harmless top-left pixel. Parking consistently
            # is enough to cancel hover noise even when the scan finds nothing.
            return (2.0, 2.0)
        try:
            xs, ys = str(value).split(":", 1)
            return float(xs), float(ys)
        except (ValueError, TypeError):
            return (2.0, 2.0)

    def park_mouse(self) -> None:
        """Move the mouse to an inert point without clicking (see ``_quiet_point``)."""
        point = self._quiet_point()
        if point is None or self._mouse == point:
            return
        self._dispatch_mouse("mouseMoved", point[0], point[1])
        self._mouse = point
        _sleep(*timing.get().actions.move_step)

    def blur_active(self) -> None:
        """Blur whatever currently holds focus (best effort).

        A click that moves focus can make a component re-render (e.g. a search
        box toggles its clear-button class when it loses focus). That markup
        change is *not* a functional effect, but it changes ``outerHTML`` and so
        defeats the no-op signature: a dead click then looks like a real change.
        Blurring before each signature capture makes the focus state identical
        on both sides, removing that noise. Blurring is idempotent and does not
        alter values.
        """
        try:
            self._eval(
                "(()=>{const a=document.activeElement;"
                "if(a&&a.blur){a.blur();}return true;})()"
            )
        except Exception:
            pass

    def focus(self, backend_node_id: int) -> None:
        """Move keyboard focus to ``node`` (best effort).

        Used before clearing / typing: the target can be visually occluded by an
        open portal (dropdown / calendar) that overlaps it, in which case the
        real click falls back to a JS ``click()`` and focus stays on the
        previously edited field. Any subsequent ``Input.insertText`` would then
        be typed into *that* field, duplicating the value across two inputs.
        Focusing the intended node first makes typing deterministic.
        """
        object_id = self._resolve(backend_node_id)
        if not object_id:
            return
        try:
            self._call_on_node(
                object_id,
                "function(){try{this.focus({preventScroll:true});"
                "if(typeof this.setSelectionRange==='function'){"
                "try{this.setSelectionRange(this.value.length,this.value.length);}catch(e){}}"
                # BID111：可编辑区域（富文本编辑器）的光标用标准 Selection API 收到
                # 内容末尾，保证随后的 ``Input.insertText`` 不会插进正文中间（点击
                # 落点由坐标决定，不可控；先聚焦再显式收敛光标位置）。
                "else if(this.isContentEditable){try{"
                "const doc=this.ownerDocument;"
                "const sel=doc.getSelection();"
                "const rng=doc.createRange();"
                "rng.selectNodeContents(this);rng.collapse(false);"
                "sel.removeAllRanges();sel.addRange(rng);"
                "}catch(e){}}"
                "}catch(e){}}",
            )
        except Exception:
            pass

    def blur(self, backend_node_id: int) -> None:
        """Remove focus from ``node`` (best effort), firing the blur handlers.

        A controlled date/time picker commonly keeps typed text in the input
        without committing it; blurring makes the component re-render, so a
        re-read afterwards tells the caller whether the value really stuck.
        """
        object_id = self._resolve(backend_node_id)
        if not object_id:
            return
        try:
            self._call_on_node(
                object_id,
                "function(){try{if(this.blur){this.blur();}}catch(e){}}",
            )
        except Exception:
            pass

    # ------------------------------------------------------------------ #
    # actions
    # ------------------------------------------------------------------ #
    def click(self, backend_node_id: int) -> dict:
        center = self._node_center(backend_node_id)
        if not center:
            raise ActionError("无法定位元素几何信息")
        x = center[0] + random.uniform(-1.0, 1.0)
        y = center[1] + random.uniform(-1.0, 1.0)
        self._human_move((x, y))
        _sleep(*timing.get().actions.click_hover)

        if self._is_occluded(backend_node_id, x, y):
            self._js_click(backend_node_id)
            return {"degraded": True, "reason": "occluded"}

        self._dispatch_mouse("mousePressed", x, y, button="left", buttons=1, click_count=1)
        _sleep(*timing.get().actions.click_press)
        self._dispatch_mouse("mouseReleased", x, y, button="left", buttons=0, click_count=1)
        return {"degraded": False}

    # A single ``Input.insertText`` call is the CDP primitive behind IME /
    # clipboard insertion: the page receives one ``beforeinput``/``input`` event
    # carrying the whole string, exactly as if the user pasted it. Typing a long
    # string char-by-char, by contrast, takes tens of seconds (each character
    # waits ``type_char``) and — worse — a controlled framework (React/Ant
    # Design) re-renders on every keystroke, so state can be reverted or written
    # to the wrong field mid-fill. Above this length we paste in one shot.
    PASTE_THRESHOLD = 10

    def input_text(self, backend_node_id: int, text: str) -> dict:
        click_result = self.click(backend_node_id)
        # A click on an element covered by an open portal (a dropdown / calendar
        # overlapping the field) falls back to ``click()`` and does not focus it,
        # so force focus before touching the value. Without this the Ctrl+A /
        # insertText below would operate on the *previously* focused field and
        # write the text into both elements.
        self.focus(backend_node_id)
        _sleep(*timing.get().actions.input_focus)
        # Verifiable clear: the real-keyboard Ctrl+A/Delete can be swallowed by a
        # controlled widget (Element Plus' range picker restores its own model
        # while the panel animates in), after which typing APPENDS to the stale
        # value ("2026-05" + "2024-09"). Report honestly instead of leaving a
        # corrupted field behind.
        clear_ok = False
        if text:
            # Only clear when there is something to replace: an empty ``fill``
            # means "just click / focus this element", so a bare interaction must
            # not wipe a field the caller never meant to touch.
            clear_ok = self.clear_field(backend_node_id)
            _sleep(*timing.get().actions.input_clear)

        if len(text) > self.PASTE_THRESHOLD:
            self._insert_text(text)
        else:
            for char in text:
                self._type_char(char)
                _sleep(*timing.get().actions.type_char)

        current = self._read_value(backend_node_id)
        return {
            "degraded": click_result.get("degraded", False),
            "clear_ok": clear_ok,
            "value": current,
        }

    def interaction_state(self, backend_node_id: int) -> dict:
        """Live flags that decide whether a programmatic edit is *sane*.

        ``readonly`` (with ``aria-readonly``) is the important one: such a control
        only displays a value that the widget itself commits (a cascader, a date
        picker, a masked field). The native-setter fallback can still write into
        it, which leaves the visible text and the widget's model out of sync —
        the form then submits a different value than the screen shows. Callers use
        this to refuse the write and tell the model to drive the real control.
        """
        object_id = self._resolve(backend_node_id)
        if not object_id:
            return {"resolved": False, "readonly": False, "disabled": False}
        try:
            value = self._call_on_node(
                object_id,
                "function(){"
                "const ro = !!(this.readOnly || this.getAttribute('readonly') !== null"
                " || (this.getAttribute('aria-readonly') || '').toLowerCase() === 'true');"
                "const dis = !!this.disabled;"
                "return {resolved:true, readonly:ro, disabled:dis,"
                " tag:(this.tagName||'').toLowerCase(),"
                " type:(this.getAttribute('type')||'text').toLowerCase()};"
                "}",
            )
            return value if isinstance(value, dict) else {"resolved": False, "readonly": False, "disabled": False}
        except Exception:
            return {"resolved": False, "readonly": False, "disabled": False}

    # 本函数于BID085引入
    def is_focused(self, backend_node_id: int) -> bool:
        """True if ``node`` is the document's current ``activeElement``.

        Used to avoid a redundant *click* on a control that already has focus:
        component-library selects toggle their panel on click, so clicking an
        already-open (focused) select closes it — exactly the opposite of what
        "show me the full candidate list" wants (BID085, Moka ``sd-Select``).
        """
        object_id = self._resolve(backend_node_id)  # BID085
        if not object_id:  # BID085
            return False  # BID085
        try:  # BID085
            value = self._call_on_node(  # BID085
                object_id,  # BID085
                "function(){try{return this.ownerDocument.activeElement===this;}catch(e){return false;}}",
            )  # BID085
            return bool(value)  # BID085
        except Exception:  # noqa: BLE001  # BID085
            return False  # BID085

    def clear_field(self, backend_node_id: int) -> bool:
        """Focus an editable control and clear its text; return whether it is empty.

        Used by the searchable-dropdown tool (an empty filter means "show the full
        candidate list") and before every fill. Plain
        ``input_text(id, "")`` deliberately does *not* clear (there an empty fill
        means "just click / focus"), hence this explicit reset.

        The clear is *verified*: the keyboard select-all+delete is the honest
        first choice (it goes through the page's own handlers), but a controlled
        widget may swallow it. When the field is still non-empty the native setter
        is used as a bounded second attempt, and the real outcome is returned so
        the caller never believes a stale value was replaced.

        BID085：**框里已经是空的，就一个键都不发**。原实现无条件对空筛选框发
        Ctrl+A/Delete；组件的 select 常把「空筛选框上按删除键」解释为「删掉已选项」
        （tag/多选语义），于是「清空筛选词」会顺手抹掉用户/模型刚选好的值。空框本来
        就没有可清的内容，跳过既安全又省一次交互。
        """
        if self._read_value(backend_node_id) == "":  # BID085
            # 确认「读到的是空串」才跳过；读不到（None）不是「已空」，照旧走清理流程。
            return True  # BID085
        self.focus(backend_node_id)
        _sleep(*timing.get().actions.input_focus)
        self._clear_field()
        _sleep(*timing.get().actions.input_clear)
        current = self._read_value(backend_node_id)
        if current:
            self._clear_field()
            _sleep(*timing.get().actions.input_clear)
            current = self._read_value(backend_node_id)
        if current:
            # Last resort for composite widgets that re-render on every keystroke.
            self._native_set(backend_node_id, "")
            _sleep(*timing.get().actions.input_clear)
            current = self._read_value(backend_node_id)
        return not current

    def press_enter(self) -> None:
        """Dispatch a real Enter key press (search / form submit).

        Some search boxes have no visible submit control — the only way to submit
        is the Enter key. Sent as a real key event pair (with ``text="\\r"`` on
        keyDown) so page ``keydown``/``keypress`` and form-submit handlers fire,
        exactly as if the user pressed it.
        """
        self._send_input(
            "Input.dispatchKeyEvent",
            {
                "type": "keyDown",
                "key": "Enter",
                "code": "Enter",
                "text": "\r",
                "windowsVirtualKeyCode": 13,
                "nativeVirtualKeyCode": 13,
            },
        )
        self._send_input(
            "Input.dispatchKeyEvent",
            {
                "type": "keyUp",
                "key": "Enter",
                "code": "Enter",
                "windowsVirtualKeyCode": 13,
                "nativeVirtualKeyCode": 13,
            },
        )
        _sleep(*timing.get().actions.type_char)

    def drag(self, backend_node_id: int, pct: int) -> dict:
        pct = max(0, min(100, int(pct)))
        box = self._node_box(backend_node_id)
        if not box:
            raise ActionError("无法定位元素几何信息")
        x, y, w, h = box
        if h >= w:
            start = (x + w / 2.0, y + h / 2.0)
            target = (x + w / 2.0, y + h * (pct / 100.0))
        else:
            start = (x + w / 2.0, y + h / 2.0)
            target = (x + w * (pct / 100.0), y + h / 2.0)

        self._human_move(start)
        _sleep(*timing.get().actions.drag_press)
        self._dispatch_mouse("mousePressed", start[0], start[1], button="left", buttons=1, click_count=1)
        _sleep(*timing.get().actions.drag_press)

        x0, y0 = start
        x1, y1 = target
        steps = max(8, min(20, int(abs(x1 - x0) + abs(y1 - y0)) // 20 + 8))
        for i in range(1, steps + 1):
            t = i / steps
            eased = t * t * (3 - 2 * t)
            mx = x0 + (x1 - x0) * eased
            my = y0 + (y1 - y0) * eased
            self._dispatch_mouse("mouseMoved", mx, my, button="left", buttons=1)
            _sleep(*timing.get().actions.drag_move)
        self._mouse = (x1, y1)
        self._dispatch_mouse("mouseReleased", x1, y1, button="left", buttons=0, click_count=1)
        return {"degraded": False}

    def scroll_step(self, backend_node_id: int, delta_y: float) -> Optional[float]:
        """Dispatch one wheel event over the container; return its new scrollTop.

        Falls back to a *direct native scroll* (``scrollTop += delta``) when the
        wheel event leaves the element where it was. Some pages swallow
        synthetic wheel events even though the container is genuinely
        scrollable: custom "transition scroll" shells (``midas-customized-
        transition-scroll-element``), scroll-locked overlays/modals that
        intercept ``wheel``, and heavy SPAs that drop the event while busy.
        In that case reading ``scrollTop`` after the wheel reported "（已到底部
        …没有新的可见内容）" and the LLM concluded a long page had no more
        content (observed on the Feishu Jobs apply form, where the very same
        ``<section>`` scrolled fine once focus had moved). A direct ``scrollTop``
        assignment is exactly what dragging that container's scrollbar does, so
        it bypasses the swallowed wheel and restores the ability. It is a no-op
        for a container that really cannot scroll, keeping the honest
        "not scrollable" report.

        The wheel distance is also *normalised*: ``scroll_delta`` promises that
        one step is a fixed fraction (``0.7``) of the exposed height, but a
        synthetic wheel is not guaranteed to move that many CSS pixels — platform
        wheel acceleration, smooth-scroll easing and pages that turn a wheel into
        a different distance all made the same request move wildly different
        amounts (the Feishu year column moved 233 px on one call but 349 and 272
        px on others, versus the promised 233). When the wheel lands far from the
        requested distance the missing/extra pixels are driven natively via
        :meth:`scroll_by` (a scrollbar drag), so every step is deterministic. A
        small tolerance leaves a genuinely 1:1 wheel byte-for-byte unchanged.
        """
        center = self._node_center(backend_node_id)
        if not center:
            raise ActionError("无法定位元素几何信息")
        cx, cy = center
        if self._mouse != center:
            self._human_move((cx, cy))
        self._force_node_scroll_auto(backend_node_id)
        before = self.scroll_top(backend_node_id)
        self._dispatch_mouse("mouseWheel", cx, cy, delta_x=0, delta_y=delta_y)
        after = self._settle_node_scroll(backend_node_id)
        if before is None or after is None:
            return after
        requested = float(delta_y)
        moved = after - before
        tolerance = max(2.0, abs(requested) * 0.15)
        if abs(moved) < 1 or abs(moved - requested) > tolerance:
            after = self.scroll_by(backend_node_id, (before + requested) - after)
        return after

    def scroll_by(self, backend_node_id: int, delta_y: float) -> Optional[float]:
        """Scroll a container natively by ``delta_y`` CSS px; return new scrollTop.

        Used as the wheel fallback (see :meth:`scroll_step`): it sets
        ``scrollTop`` directly, mirroring a real scrollbar drag, so it works on
        containers whose ``wheel`` events are intercepted or dropped. A
        ``scroll-behavior: smooth`` container would animate a bare ``scrollTop``
        assignment too, so the behavior is forced instant first and the offset is
        polled to settle before it is reported.
        """
        object_id = self._resolve(backend_node_id)
        if not object_id:
            return None
        self._force_node_scroll_auto(backend_node_id)
        try:
            self._call_on_node(
                object_id,
                # 赋值 ``scrollTop`` 后，部分 JS 虚拟列表（Beisen ``phoenix-selectList``）
                # 不理会由此触发的原生 ``scroll`` 事件，只对显式派发的 ``scroll`` 事件
                # 重算渲染窗口（实测：仅赋值 scrollTop，内容不动；补派发一个不冒泡的
                # scroll 事件后，候选窗口立即滚动）。原生 ``scroll`` 不冒泡，故用默认
                # 不冒泡的 ``Event``，对普通滚动容器无害（幂等）（BID067）。
                "function(d){this.scrollTop += d;"  # BID067
                "try{this.dispatchEvent(new Event('scroll'));}catch(e){}}",  # BID067
                [{"value": float(delta_y)}],
            )
        except Exception:  # noqa: BLE001 - best effort; caller re-reads
            pass
        return self._settle_node_scroll(backend_node_id)

    def _force_node_scroll_auto(self, backend_node_id: int) -> None:
        """Inline-override ``scroll-behavior`` on this scroll container."""
        object_id = self._resolve(backend_node_id)
        if not object_id:
            return
        try:
            self._call_on_node(
                object_id,
                "function(){try{this.style.scrollBehavior='auto';}catch(e){}}",
            )
        except Exception:
            pass

    def _settle_node_scroll(
        self,
        backend_node_id: int,
        timeout: float = 1.2,
        interval: float = 0.05,
        quiet_reads: int = 3,
    ) -> Optional[float]:
        """Poll a container's scrollTop until it stops changing (or times out)."""
        prev = self.scroll_top(backend_node_id)
        stable = 0
        deadline = time.time() + timeout
        while time.time() < deadline:
            time.sleep(interval)
            cur = self.scroll_top(backend_node_id)
            if cur is None:
                return prev
            if prev is not None and abs(cur - prev) <= 0.5:
                stable += 1
                if stable >= quiet_reads:
                    return cur
            else:
                stable = 0
            prev = cur
        return self.scroll_top(backend_node_id)

    def scroll_top(self, backend_node_id: int) -> Optional[float]:
        object_id = self._resolve(backend_node_id)
        if not object_id:
            return None
        try:
            return self._call_on_node(
                object_id,
                "function(){return this.scrollTop + this.scrollLeft;}",
            )
        except Exception:
            return None

    def client_height(self, backend_node_id: int) -> Optional[float]:
        """Visible inner height of a scroll container (CSS px)."""
        object_id = self._resolve(backend_node_id)
        if not object_id:
            return None
        try:
            return self._call_on_node(object_id, "function(){return this.clientHeight;}")
        except Exception:
            return None

    def at_bottom(self, backend_node_id: int) -> bool:
        object_id = self._resolve(backend_node_id)
        if not object_id:
            return True
        try:
            result = self._call_on_node(
                object_id,
                "function(){return this.scrollTop + this.clientHeight "
                ">= this.scrollHeight - 1;}",
            )
            return bool(result)
        except Exception:
            return True

    def at_top(self, backend_node_id: int) -> bool:
        object_id = self._resolve(backend_node_id)
        if not object_id:
            return True
        try:
            return bool(
                self._call_on_node(
                    object_id, "function(){return this.scrollTop <= 1;}"
                )
            )
        except Exception:
            return True

    # ------------------------------------------------------------------ #
    # document-level (whole page) scrolling
    # ------------------------------------------------------------------ #
    def _eval(self, expression: str) -> object:
        result = self._send(
            "Runtime.evaluate",
            {"expression": expression, "returnByValue": True},
        )
        return (result.get("result") or {}).get("value")

    def dom_signature(self) -> str:
        """A cheap fingerprint of the live DOM, used to detect no-op actions.

        Computed in-page as a rolling hash over ``documentElement.outerHTML`` so
        only a short digest crosses the wire. Unlike a serialized snapshot it is
        immune to the ``:hover`` state our own mouse move induces (hover can
        change *computed* styles such as ``cursor`` without touching the markup),
        so ``signature_before == signature_after`` reliably means "the page was
        not changed".
        """
        try:
            value = self._eval(
                "(() => {"
                "const s = document.documentElement.outerHTML;"
                "let h = 0;"
                "for (let i = 0; i < s.length; i++) { h = (h * 31 + s.charCodeAt(i)) | 0; }"
                "return s.length + ':' + h;"
                "})()"
            )
        except Exception:
            return ""
        return str(value) if value is not None else ""

    def _force_scroll_behavior_auto(self) -> None:
        """Inline-override ``scroll-behavior: smooth`` on the scrolling elements.

        Many component sites set ``html/body { scroll-behavior: smooth }``. Every
        programmatic scroll (``window.scrollBy`` / ``scrollIntoView``) then
        animates over ~0.3–0.6 s, so a single read right after issuing it returned
        the *old* scrollTop and the tool wrongly reported "已到底部/已到顶部 …
        没有新的可见内容" on a form that still had thousands of px left. Inline
        style beats a stylesheet's ``smooth`` (no ``!important`` needed for the
        common case); the settle-poll is the fallback when it does not.
        """
        try:
            self._eval(
                "(function(){try{"
                "var se=document.scrollingElement||document.documentElement;"
                "se.style.scrollBehavior='auto';"
                "if(document.body)document.body.style.scrollBehavior='auto';"
                "return 1;}catch(e){return 0;}})()"
            )
        except Exception:
            pass

    def _settle_page_scroll(
        self, timeout: float = 1.2, interval: float = 0.05, quiet_reads: int = 3
    ) -> Optional[float]:
        """Poll the document scrollTop until it stops changing (or times out)."""
        prev = self.page_scroll_top()
        stable = 0
        deadline = time.time() + timeout
        while time.time() < deadline:
            time.sleep(interval)
            cur = self.page_scroll_top()
            if cur is None:
                return prev
            if prev is not None and abs(cur - prev) <= 0.5:
                stable += 1
                if stable >= quiet_reads:
                    return cur
            else:
                stable = 0
            prev = cur
        return self.page_scroll_top()

    def page_scroll_step(self, delta_y: float) -> Optional[float]:
        """Scroll the document by ``delta_y`` CSS px; return the settled scrollTop.

        The whole-page scrollbar belongs to the viewport, not an element, so a
        wheel event would be captured by whatever inner scroller sits under the
        cursor. ``window.scrollBy`` deterministically drives the document; it is
        forced instant and then polled to settle so a smooth-scroll page cannot
        make the (unchanged-at-first-read) offset look like a boundary.
        """
        self._force_scroll_behavior_auto()
        try:
            self._eval(
                f"window.scrollBy({{left: 0, top: {float(delta_y)}, behavior: 'instant'}});"
            )
        except Exception:
            try:
                self._eval(f"window.scrollBy(0, {float(delta_y)});")
            except Exception:
                pass
        return self._settle_page_scroll()

    def page_scroll_top(self) -> Optional[float]:
        try:
            return float(
                self._eval(
                    "(document.scrollingElement || document.documentElement).scrollTop"
                )
            )
        except Exception:
            return None

    def page_client_height(self) -> Optional[float]:
        try:
            return float(
                self._eval(
                    "(document.scrollingElement || document.documentElement).clientHeight"
                )
            )
        except Exception:
            return None

    def page_at_bottom(self) -> bool:
        try:
            result = self._eval(
                "(() => {const se = document.scrollingElement "
                "|| document.documentElement; return se.scrollTop + "
                "se.clientHeight >= se.scrollHeight - 1;})()"
            )
            return bool(result)
        except Exception:
            return True

    def page_at_top(self) -> bool:
        try:
            result = self._eval(
                "(() => {const se = document.scrollingElement "
                "|| document.documentElement; return se.scrollTop <= 1;})()"
            )
            return bool(result)
        except Exception:
            return True

    # ------------------------------------------------------------------ #
    # keyboard helpers
    # ------------------------------------------------------------------ #
    def _type_char(self, char: str) -> None:
        # BID112：真键盘的 keydown 一定带 ``code`` / ``keyCode``（且 Shift 字符带
        # 修饰键）；旧实现只给 ``text``，于是 ``keydown.code==""``、``keyCode==0``，
        # 验证码/风控的键盘指纹能据此区分「合成输入」与真人。补全这三项后输入值
        # 与事件序列不变（真机对照见 debug_folder/bid112_probe/probe_key.py）。
        info = _char_key_info(char)  # BID112
        down = {"type": "keyDown", "text": char, "unmodifiedText": char, "key": char}  # BID112
        up = {"type": "keyUp", "key": char}  # BID112
        if info is not None:  # BID112
            key, code, vk, modifiers = info  # BID112
            down.update(  # BID112
                {"key": key, "code": code, "windowsVirtualKeyCode": vk, "nativeVirtualKeyCode": vk}  # BID112
            )  # BID112
            up.update(  # BID112
                {"key": key, "code": code, "windowsVirtualKeyCode": vk, "nativeVirtualKeyCode": vk}  # BID112
            )  # BID112
            if modifiers:  # BID112
                down["modifiers"] = modifiers  # BID112
                up["modifiers"] = modifiers  # BID112
        self._send_input("Input.dispatchKeyEvent", down)  # BID112
        self._send_input("Input.dispatchKeyEvent", up)  # BID112

    def _insert_text(self, text: str) -> None:
        """Insert ``text`` in one shot, like a paste (``Input.insertText``).

        This is the browser's own "text arrived from outside a key press"
        channel (IME / clipboard). It fires a real ``beforeinput`` + ``input``
        event, which frameworks with controlled inputs (React / Vue / Ant
        Design) handle exactly like human input — unlike a raw ``.value``
        assignment, which their value tracker ignores. A rejected call is
        swallowed; the caller re-reads the value and falls back to the native
        setter if the text did not land.
        """
        try:
            self._send("Input.insertText", {"text": text})
        except Exception:  # noqa: BLE001 - best effort; caller re-reads the value
            pass

    def _clear_field(self) -> None:
        for key, code, vk in (("a", "KeyA", 65), ("Delete", "Delete", 46)):
            self._send_input(
                "Input.dispatchKeyEvent",
                {
                    "type": "keyDown",
                    "key": key,
                    "code": code,
                    "windowsVirtualKeyCode": vk,
                    "modifiers": 2 if key == "a" else 0,
                },
            )
            self._send_input(
                "Input.dispatchKeyEvent",
                {
                    "type": "keyUp",
                    "key": key,
                    "code": code,
                    "windowsVirtualKeyCode": vk,
                    "modifiers": 2 if key == "a" else 0,
                },
            )

    def read_value(self, backend_node_id: int) -> Optional[str]:
        """Public read of a node's current value (used to verify a fill landed)."""
        return self._read_value(backend_node_id)

    def set_value(self, backend_node_id: int, text: str) -> None:
        """Public native value setter (used to correct a fill that did not land).

        Dispatches ``input`` + ``change`` so a framework's controlled value can
        still update; genuinely readonly / masked widgets ignore it, which the
        caller detects by re-reading.
        """
        self._native_set(backend_node_id, text)

    def select_option(self, backend_node_id: int, text: str) -> Optional[str]:
        """Select the ``<option>`` of a native ``<select>`` whose text matches.

        Returns the chosen option's visible text, or ``None`` when nothing
        matched. Matching is whitespace/case-insensitive and tries, in order:
        exact visible text, exact ``value``, then substring (both directions).
        Disabled options are skipped. The native select is set by JS and both
        ``input`` and ``change`` are dispatched so controlled frameworks update.
        """
        object_id = self._resolve(backend_node_id)
        if not object_id:
            return None
        try:
            result = self._call_on_node(
                object_id,
                "function(want){"
                "if(!this||this.tagName!=='SELECT')return null;"
                "var norm=function(s){return String(s==null?'':s).replace(/\\s+/g,' ').trim().toLowerCase();};"
                "var target=norm(want);"
                "var opts=Array.prototype.slice.call(this.options||[]).filter(function(o){return !o.disabled;});"
                "var otxt=function(o){return norm(o.textContent||o.text||'');};"
                "var match=null;"
                "if(target){match=opts.filter(function(o){return otxt(o)===target;})[0];}"
                "if(!match&&target){match=opts.filter(function(o){return norm(o.value)===target;})[0];}"
                "if(!match&&target){match=opts.filter(function(o){return otxt(o).indexOf(target)>=0;})[0];}"
                "if(!match&&target){match=opts.filter(function(o){var t=otxt(o);return t&&target.indexOf(t)>=0;})[0];}"
                "if(!match)return null;"
                "match.selected=true;"
                "try{this.value=match.value;}catch(e){}"
                "this.dispatchEvent(new Event('input',{bubbles:true}));"
                "this.dispatchEvent(new Event('change',{bubbles:true}));"
                "return (match.textContent||match.text||'').replace(/\\s+/g,' ').trim();"
                "}",
                [{"value": text}],
            )
            return result if isinstance(result, str) else None
        except Exception:
            return None

    def read_select_text(self, backend_node_id: int) -> Optional[str]:
        """Visible text of a native ``<select>``'s current selection.

        Reading ``.value`` would yield the option's internal value
        (``0/194/32520``); verification needs the *text* (``共青团员``).
        """
        object_id = self._resolve(backend_node_id)
        if not object_id:
            return None
        try:
            result = self._call_on_node(
                object_id,
                "function(){if(!this||this.tagName!=='SELECT')return null;"
                "var i=this.selectedIndex;var o=(i>=0&&this.options)?this.options[i]:null;"
                "return o?String(o.textContent||o.text||'').replace(/\\s+/g,' ').trim():'';}",
            )
            return result if isinstance(result, str) else None
        except Exception:
            return None

    def _read_value(self, backend_node_id: int) -> Optional[str]:
        object_id = self._resolve(backend_node_id)
        if not object_id:
            return None
        try:
            return self._call_on_node(
                object_id,
                # BID111：富文本编辑器（contenteditable）没有 ``value``，其可见文本
                # 要用 ``innerText`` 读——与 capture 采集 live 值的口径一致（也是
                # 用户真正看到的内容）。``textContent`` 会把隐藏装饰/零宽节点也算
                # 进来，导致「采集显示 A、复核读到 B」的假不一致。
                # 空白折叠是必须的：**空** ProseMirror 的 ``innerText`` 是 "\n"
                # （内部 ``<p><br></p>``），不折叠就会把空编辑器读成「非空」——
                # 清空永远验不过、复核永远对不上。
                "function(){if('value' in this) return this.value;"
                "try{ if(this.isContentEditable){"
                "return String(this.innerText||'').replace(/\\s+/g,' ').trim(); } }catch(e){}"
                "return this.textContent;}",
            )
        except Exception:
            return None

    def _native_set(self, backend_node_id: int, text: str) -> None:
        object_id = self._resolve(backend_node_id)
        if not object_id:
            return
        try:
            self._call_on_node(
                object_id,
                "function(value){"
                # BID111：可编辑区域（富文本编辑器）没有原生 ``value`` setter，
                # ``HTMLInputElement`` 的 setter 在 div 上调用会直接抛错（旧实现
                # 对编辑器等于什么都没做）。这里走浏览器自己的编辑命令
                # ``execCommand('insertText')``：它派发真实的 beforeinput/input，
                # 受控编辑器（ProseMirror/Quill/slate…）按用户输入处理；全选后插入
                # 等价于「覆盖式写入」。命令不可用时退化为设置 textContent，至少让
                # 内容落在 DOM 上（调用方随后会复核并如实报告）。
                "if(this.isContentEditable){"
                "try{"
                "this.focus({preventScroll:true});"
                "const doc=this.ownerDocument;"
                "const sel=doc.getSelection();"
                "const rng=doc.createRange();"
                "rng.selectNodeContents(this);"
                "sel.removeAllRanges();sel.addRange(rng);"
                "const ok=doc.execCommand('insertText',false,value);"
                "if(!ok){this.textContent=value;}"
                "}catch(e){try{this.textContent=value;}catch(e2){}}"
                "this.dispatchEvent(new Event('input',{bubbles:true}));"
                "this.dispatchEvent(new Event('change',{bubbles:true}));"
                "return;"
                "}"
                "const proto = this instanceof HTMLTextAreaElement"
                " ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;"
                "const setter = Object.getOwnPropertyDescriptor(proto,'value')"
                " && Object.getOwnPropertyDescriptor(proto,'value').set;"
                "if (setter) { setter.call(this, value); } else { this.value = value; }"
                "this.dispatchEvent(new Event('input',{bubbles:true}));"
                "this.dispatchEvent(new Event('change',{bubbles:true}));"
                "}",
                [{"value": text}],
            )
        except Exception:
            pass
