"""离线验证「导出PDF而非HTML」模式。

覆盖：
1. Settings：新开关默认 False；旧 show_local_pdf_convert_button 无论传什么都为 False；
   切换新开关不改动其它配置项的值（config 项仍是原来那套 export_html_*）；
2. 三种导出（单条 AI、消息链/快照消息链、本地 md）在 PDF 模式下：
   - 仍用原来的出口与输出路径字段，实际写 .pdf；
   - 文件名 stem 与 HTML 模式一致（仅扩展名变化），页脚 label 就是该 stem；
   - 不写 HTML 文件；本地 md 的 PDF 同名冲突会加时间戳另存、绝不覆盖；
3. HTML 模式行为与原来一致（扩展名 .html、内容就是 md2print HTML）；
4. 真实无头浏览器打印一遍多页 PDF（需要本机有 Chrome 或 Edge）：
   - 有效 PDF、A4、多页；页脚左侧是最终文件名 stem、右侧是 当前页 / 总页数；
   - 不出现 Chrome 默认页眉（日期 + 标题）、不出现 about:blank；
   - md2print 配置表的边距生效（设 35mm 左边距 → 正文从约 35mm 开始）。

不碰真实 settings.json / 数据库；临时目录最后清理。
运行：venv\\Scripts\\python.exe scripts\\verify_pdf_export_mode.py
"""

from __future__ import annotations

import shutil
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

# 复用同一个真实实现做最后的端到端打印测试
from app.services.html_to_pdf import html_to_pdf as real_html_to_pdf  # noqa: E402

from app.api import export_html as eh  # noqa: E402
from app.api import local_md as lm  # noqa: E402
from app.config.settings import Settings  # noqa: E402

WORK = Path(tempfile.mkdtemp(prefix="verify_pdf_export_"))
OUT = WORK / "out"
OUT.mkdir()


def fake_settings(**over):
    st = Settings()
    st.export_html_path = str(OUT)
    for k, v in over.items():
        setattr(st, k, v)
    return st


# ---------------------------------------------------------------- 1. Settings
assert Settings().export_pdf_instead_of_html is False
assert Settings().show_local_pdf_convert_button is False

old = Settings.model_validate_json(
    '{"show_local_pdf_convert_button": true, "export_html_path": "D:/keep-path", '
    '"export_html_config": {"colors": {"h1": "#123456"}}, "export_chain_html": false}'
)
assert old.show_local_pdf_convert_button is False, "旧值 true 必须被强制为 False"
assert old.export_html_path == "D:/keep-path"
assert old.export_html_config["colors"]["h1"] == "#123456"
assert old.export_chain_html is False

before_dump = old.model_dump()
old.export_pdf_instead_of_html = True
assert old.export_html_path == before_dump["export_html_path"]
assert old.export_html_config == before_dump["export_html_config"]
assert old.export_chain_html == before_dump["export_chain_html"]
assert old.export_html == before_dump["export_html"]
assert old.show_local_md_convert_button == before_dump["show_local_md_convert_button"]
old.export_pdf_instead_of_html = False
after_dump = old.model_dump()
assert after_dump == before_dump, "新开关来回切换不应改动其它配置项的值"
print("[1] Settings：新开关默认 False、旧开关强制 False、切开关不改配置值 OK")

# ------------------------------------------------- 2/3. 端点逻辑（spy html_to_pdf）
pdf_calls = []
real_eh_html_to_pdf = eh.html_to_pdf
real_lm_html_to_pdf = lm.html_to_pdf


def fake_eh_html_to_pdf(html_str, out_path, *, footer_label=""):
    pdf_calls.append({"html": html_str, "path": Path(out_path), "footer": footer_label})
    Path(out_path).write_bytes(b"%PDF-1.4\n%fake\n")
    return Path(out_path)


def fake_lm_html_to_pdf(html_str, out_path, *, footer_label=""):
    pdf_calls.append({"html": html_str, "path": Path(out_path), "footer": footer_label})
    Path(out_path).write_bytes(b"%PDF-1.4\n%fake md\n")
    return Path(out_path)


eh.html_to_pdf = fake_eh_html_to_pdf
lm.html_to_pdf = fake_lm_html_to_pdf
real_load = eh.load_settings
real_lm_load = lm.load_settings
real_dialog = lm.win_file_dialog.open_file_dialog

try:
    eh.load_settings = lambda _d: fake_settings(export_pdf_instead_of_html=True)
    r = eh.export_html(
        "a", "会话 甲",
        eh.ExportHtmlRequest(markdown="# 标题\n\n正文 $E=mc^2$\n\n```python\nprint(1)\n```"),
    )
    out = Path(r["path"])
    assert r["format"] == "pdf", r
    assert out.suffix == ".pdf" and out.exists(), out
    assert out.stem.startswith("会话_甲_"), out.name
    assert pdf_calls[-1]["path"] == out
    assert pdf_calls[-1]["footer"] == out.stem, "页脚左侧必须就是最终文件名 stem"
    assert "<title>会话 甲</title>" in pdf_calls[-1]["html"]
    assert "katex" in pdf_calls[-1]["html"].lower()
    assert "E=mc" in pdf_calls[-1]["html"]
    assert list(OUT.glob("*.html")) == [], "PDF 模式不应写 HTML 文件"
    print("[2] 单条 AI 导出 PDF：格式/命名/页脚 label/无 HTML 落盘 OK ->", out.name)

    # 同一输出目录再导出：不应覆盖已有 PDF
    first_bytes = out.read_bytes()
    r2 = eh.export_html("a", "会话 甲", eh.ExportHtmlRequest(markdown="# 第二份\n\n内容"))
    out2 = Path(r2["path"])
    assert out2 != out and out2.exists() and out.read_bytes() == first_bytes
    print("[2b] 连续导出不覆盖已有 PDF OK")

    # 消息链 + 快照消息链
    eh.load_settings = lambda _d: fake_settings(export_pdf_instead_of_html=True)
    rc = eh.export_chain_html(
        "a", "会话 乙",
        eh.ChainExportRequest(
            title="我的会话",
            blocks=[eh.ChainExportBlock(human="什么是梯度下降？", ais=["梯度下降是一种优化方法。"])],
        ),
    )
    outc = Path(rc["path"])
    assert rc["format"] == "pdf" and outc.suffix == ".pdf", rc
    assert "_chain_" in outc.name
    assert pdf_calls[-1]["footer"] == outc.stem
    assert "class=\"chain-user\"" in pdf_calls[-1]["html"]
    assert list(OUT.glob("*.html")) == []

    rs = eh.export_snapshot_chain_html(
        "a", "snap 一",
        eh.ChainExportRequest(
            title="快照会话",
            blocks=[eh.ChainExportBlock(human="快照问题", ais=["快照回答"])],
        ),
    )
    outs = Path(rs["path"])
    assert rs["format"] == "pdf" and outs.suffix == ".pdf" and outs.name.startswith("snap_一_chain_")
    assert pdf_calls[-1]["footer"] == outs.stem
    print("[2c] 消息链 / 快照消息链导出 PDF OK ->", outc.name, "|", outs.name)

    # PDF 模式的错误文案跟随改名
    eh.load_settings = lambda _d: fake_settings(export_pdf_instead_of_html=True, export_html=False)
    try:
        eh.export_html("a", "t", eh.ExportHtmlRequest(markdown="x"))
        raise AssertionError("关闭导出开关时不应成功")
    except Exception as e:  # HTTPException
        assert "PDF 转换未开启" in str(getattr(e, "detail", e)), e

    eh.load_settings = lambda _d: fake_settings(export_pdf_instead_of_html=True, export_html_path="")
    try:
        eh.export_html("a", "t", eh.ExportHtmlRequest(markdown="x"))
        raise AssertionError("输出路径为空时不应成功")
    except Exception as e:  # HTTPException
        assert "PDF输出路径" in str(getattr(e, "detail", e)), e

    eh.load_settings = lambda _d: fake_settings(export_pdf_instead_of_html=True, export_chain_html=False)
    try:
        eh.export_chain_html("a", "t", eh.ChainExportRequest(blocks=[]))
        raise AssertionError("消息链导出关闭时不应成功")
    except Exception as e:  # HTTPException
        assert "导出消息链为PDF文件" in str(getattr(e, "detail", e)), e
    print("[2d] PDF 模式错误文案跟随更名 OK")

    # HTML 模式行为不变：写 .html、返回 format=html
    eh.load_settings = lambda _d: fake_settings(export_pdf_instead_of_html=False)
    n_before = len(pdf_calls)
    rh = eh.export_html("a", "t", eh.ExportHtmlRequest(markdown="# HTML 模式\n\n正文"))
    oh = Path(rh["path"])
    assert rh["format"] == "html" and oh.suffix == ".html" and oh.exists()
    assert len(pdf_calls) == n_before, "HTML 模式不应调用 PDF 打印"
    assert "<title>t</title>" in oh.read_text(encoding="utf-8")
    print("[3] HTML 模式行为不变 OK ->", oh.name)

    # ---------- 本地 md → PDF：同目录同名 .pdf、不覆盖、无 HTML 落盘 ----------
    local_dir = WORK / "local"
    local_dir.mkdir()
    md = local_dir / "样例文档.md"
    md.write_text("# 标题一\n\n正文内容。\n", encoding="utf-8")
    lm.load_settings = lambda _d: fake_settings(export_pdf_instead_of_html=True)
    lm.win_file_dialog.open_file_dialog = lambda **kw: str(md)

    rl = lm.convert_local_md(None)
    outl = Path(rl["path"])
    assert rl["format"] == "pdf" and outl.suffix == ".pdf" and outl.exists(), rl
    assert outl.parent.resolve() == local_dir.resolve()
    assert outl.name == "样例文档.pdf", outl.name
    assert pdf_calls[-1]["footer"] == "样例文档"
    assert "<title>样例文档</title>" in pdf_calls[-1]["html"]
    assert not (local_dir / "样例文档.html").exists(), "不应生成 HTML"
    print("[4] 本地 md → PDF：同目录同名 .pdf、无 HTML OK ->", outl.name)

    # 同名 PDF 已存在 → 时间戳另存，绝不覆盖；已有 HTML 不影响 PDF 命名
    old_pdf_bytes = outl.read_bytes()
    md.write_text("# 第二版\n\n新内容。\n", encoding="utf-8")
    rl2 = lm.convert_local_md(None)
    outl2 = Path(rl2["path"])
    assert outl2 != outl and outl2.exists() and outl2.suffix == ".pdf"
    assert outl.read_bytes() == old_pdf_bytes, "已有 PDF 被覆盖了"
    assert outl2.name.startswith("样例文档_") and outl2.name.endswith(".pdf"), outl2.name
    assert pdf_calls[-1]["footer"] == outl2.stem

    md3 = local_dir / "有html的文档.md"
    md3.write_text("# 标题\n", encoding="utf-8")
    (local_dir / "有html的文档.html").write_text("old html", encoding="utf-8")
    lm.win_file_dialog.open_file_dialog = lambda **kw: str(md3)
    rl3 = lm.convert_local_md(None)
    outl3 = Path(rl3["path"])
    assert outl3.name == "有html的文档.pdf", outl3.name
    assert (local_dir / "有html的文档.html").read_text(encoding="utf-8") == "old html"
    print("[4b] PDF 冲突时间戳另存、已有 HTML 保持不动 OK")

    # 本地 md → HTML 模式仍可用
    lm.load_settings = lambda _d: fake_settings(export_pdf_instead_of_html=False)
    md4 = local_dir / "纯html.md"
    md4.write_text("# html 模式\n", encoding="utf-8")
    lm.win_file_dialog.open_file_dialog = lambda **kw: str(md4)
    rl4 = lm.convert_local_md(None)
    assert rl4["format"] == "html" and Path(rl4["path"]).name == "纯html.html"
    print("[4c] 本地 md → HTML 模式回归 OK")

    # ---------- 5. 真实无头 Chrome/Edge 打印（用真实端点走完整链路） ----------
    eh.html_to_pdf = real_html_to_pdf
    real_dir = WORK / "real"
    real_dir.mkdir()
    eh.load_settings = lambda _d: fake_settings(
        export_pdf_instead_of_html=True, export_html_path=str(real_dir),
        export_html_config={
            "page": {"margin": {"top": "30mm", "right": "20mm", "bottom": "30mm", "left": "35mm"}}
        },
    )
    md_parts = ["# 真实打印验收", ""]
    for i in range(1, 42):
        md_parts.append(f"第 {i} 段：用于制造多页的内容。" + "测试文字" * 35)
        md_parts.append("")
    md_parts += [
        "公式：$E = mc^2$，以及行内 `code`。",
        "",
        "```python\ndef hello():\n    print('hello pdf')\n```",
        "",
        "| 列A | 列B |\n|---|---|\n| 1 | 2 |",
    ]
    rr = eh.export_html(
        "a", "真实会话",
        eh.ExportHtmlRequest(markdown="\n".join(md_parts)),
    )
    outr = Path(rr["path"])
    assert rr["format"] == "pdf" and outr.suffix == ".pdf" and outr.exists(), rr
    assert outr.stat().st_size > 10000
    assert sorted(p.name for p in real_dir.iterdir()) == [outr.name], "真实输出目录里不应有 HTML 文件"

    import pdfplumber  # noqa: E402

    with pdfplumber.open(outr) as pdf:
        n_pages = len(pdf.pages)
        assert n_pages >= 2, n_pages
        p1 = pdf.pages[0]
        assert abs(p1.width - 595.0) < 2 and abs(p1.height - 841.9) < 2, (p1.width, p1.height)
        lines = p1.extract_text().splitlines()
        assert "真实打印验收" in lines[0], lines[:3]
        assert not any("about:blank" in line for line in lines), lines[:3]
        assert not any(line.startswith("20") and "/" in line and "真实打印" in line for line in lines), \
            "不应出现 Chrome 默认页眉（日期 + 标题）: " + str(lines[:3])

        footer_label = outr.stem
        for idx in (0, 1, n_pages - 1):
            pg = pdf.pages[idx]
            txt = pg.extract_text() or ""
            last_line = txt.splitlines()[-1]
            assert footer_label in last_line, (idx + 1, last_line)
            assert f"{idx + 1} / {n_pages}" in last_line, (idx + 1, last_line)
        # 页脚左/右位置：label 起点在左半页，页码在右半页
        pg1 = pdf.pages[0]
        hits = pg1.search(footer_label)
        assert hits, "页脚 label 无法在 PDF 文本中定位"
        page_hits = pg1.search(f"1 / {n_pages}") or pg1.search("1 /")
        assert page_hits, "页脚页码无法在 PDF 文本中定位"
        assert hits[0]["x0"] < pg1.width / 2 < page_hits[0]["x0"], (hits[0], page_hits[0])
        # 边距：配置表设左边距 35mm ≈ 99.2pt；正文第一个字的 x0 应该在 99pt 附近
        body_chars = [c for c in pg1.chars if 90 < c["top"] < p1.height - 80]
        assert body_chars, "找不到正文文本"
        min_x0 = min(c["x0"] for c in body_chars)
        assert 96 <= min_x0 <= 103, f"配置表 35mm 左边距未生效：正文 x0={min_x0}"
        body_text = "\n".join(p.extract_text() or "" for p in pdf.pages)
        assert "E = mc" in body_text or "E=mc" in body_text.replace(" ", ""), "公式文字缺失"
        assert "$" not in body_text, "KaTeX 公式似乎未渲染（仍残留 $）"
    print(f"[5] 真实无头打印 OK：{n_pages} 页，A4，页脚 {footer_label} …，边距 35mm 生效")
finally:
    eh.html_to_pdf = real_eh_html_to_pdf
    lm.html_to_pdf = real_lm_html_to_pdf
    eh.load_settings = real_load
    lm.load_settings = real_lm_load
    lm.win_file_dialog.open_file_dialog = real_dialog
    shutil.rmtree(WORK, ignore_errors=True)

print("ALL OK")
