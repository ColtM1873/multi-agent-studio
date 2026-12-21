"""验证「文件读写工具 带有页码信息」设置与 .docx 页码注入。

覆盖：
- 纯逻辑：页头格式、表格在页边界处拆表并补回表头、异常 token 回退；
- 启动自检：开关关闭时不探测 Word；开启但无 Word COM 时自动关闭并落盘；
- 回退：Word COM / 书签 / 哨兵任一环节拿不到页码时不注入任何页码信息；
- 真实 Word COM（本机装有 Word 时）：普通多页段落、跨页表格、末尾空页、
  read_file 返回与同名 .md 副本完全一致（去掉读取时的行号前缀后）。

运行：
    venv\\Scripts\\python.exe scripts\\verify_docx_page_info.py
"""

from __future__ import annotations

import os
import re
import shutil
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from app.config.settings import Settings, load_settings, save_settings  # noqa: E402
from app.runtime import file_tools, word_com  # noqa: E402


def check_pure_markdown():
    toks = ["TOKENPAGEALPHA1", "TOKENPAGEALPHA2", "TOKENPAGEALPHA3"]
    md = (
        "TOKENPAGEALPHA1Intro line\n\n"
        "|  |  |\n| --- | --- |\n"
        "| Row 1 | a |\n"
        "| TOKENPAGEALPHA2Row 2 | b |\n"
        "| Row 3 | c |\n\n"
        "tail TOKENPAGEALPHA3 end\n"
    )
    out = file_tools._format_markdown_with_page_markers(md, toks, 3)
    assert out is not None
    lines = out.splitlines()
    assert lines[0] == "page 1 / 3", lines[:2]
    assert lines[1] == "Intro line"
    assert "page 2 / 3" in lines
    i2 = lines.index("page 2 / 3")
    assert lines[i2 + 1:i2 + 4] == ["|  |  |", "| --- | --- |", "| Row 2 | b |"], lines[i2:i2 + 5]
    assert any("| Row 1 |" in ln for ln in lines[:i2])
    assert any("| Row 3 |" in ln for ln in lines[i2:])
    assert any("page 3 / 3" == x for x in lines)
    i3 = lines.index("page 3 / 3")
    assert lines[i3 - 1].rstrip().endswith("tail")
    assert lines[i3 + 1].strip() == "end"

    # 缺少 token（拿不到完整页码）→ 返回 None，调用方回退为不注入页码。
    assert file_tools._format_markdown_with_page_markers("no tokens", toks, 3) is None
    # token 顺序不对 → 同样回退。
    assert file_tools._format_markdown_with_page_markers(
        "TOKENPAGEALPHA2a TOKENPAGEALPHA1b", toks[:2], 2
    ) is None
    print("[1] 纯 Markdown 页头 / 拆表 / 异常回退 OK")


def check_settings_defaults():
    s = Settings()
    assert s.file_tools_page_info is True
    old = Settings.model_validate_json('{"export_html": false}')
    assert old.file_tools_page_info is True
    print("[2] Settings 默认开启 / 旧配置兼容 OK")


def check_startup_settings():
    original = word_com.word_com_available
    try:
        with tempfile.TemporaryDirectory(prefix="studio_page_settings_") as d:
            calls: list[int] = []
            word_com.word_com_available = lambda: (calls.append(1), False)[1]
            save_settings(d, Settings(file_tools_page_info=True))
            assert word_com.ensure_word_com_setting_at_startup(d) is False
            assert calls == [1], calls
            assert load_settings(d).file_tools_page_info is False

            # 已经关闭时完全不检查 Word COM。
            calls.clear()
            assert word_com.ensure_word_com_setting_at_startup(d) is False
            assert calls == [], calls

            # 开启且 Word 可用 → 保持开启。
            save_settings(d, Settings(file_tools_page_info=True))
            word_com.word_com_available = lambda: (calls.append(1), True)[1]
            assert word_com.ensure_word_com_setting_at_startup(d) is True
            assert calls == [1], calls
            assert load_settings(d).file_tools_page_info is True
    finally:
        word_com.word_com_available = original
    print("[3] 启动自检只在开关开启时检查、无 COM 自动关闭并落盘 OK")


def check_api_guard():
    import asyncio
    from types import SimpleNamespace

    from fastapi import HTTPException

    import app.api.settings as settings_api

    original_store = settings_api.config_store
    original_available = word_com.word_com_available
    try:
        with tempfile.TemporaryDirectory(prefix="studio_page_api_") as d:
            save_settings(d, Settings(file_tools_page_info=False))
            settings_api.config_store = SimpleNamespace(_dir=d)
            word_com.word_com_available = lambda: False
            try:
                asyncio.run(settings_api.put_settings(Settings(file_tools_page_info=True)))
                raise AssertionError("无 Word COM 时不应允许把开关保存为开启")
            except HTTPException as exc:
                assert exc.status_code == 400 and "Microsoft Word" in str(exc.detail), exc
            assert load_settings(d).file_tools_page_info is False
    finally:
        settings_api.config_store = original_store
        word_com.word_com_available = original_available
    print("[3.1] PUT /api/settings 兜底拒绝无 Word COM 的「关 → 开」 OK")


def _make_word_docs(work: Path) -> tuple[Path, Path]:
    """用本机 Word 造两份临时 docx：普通多页段落、跨页长表格。"""
    import pythoncom
    import win32com.client

    p_para = work / "natural_pages.docx"
    p_table = work / "long_table.docx"
    pythoncom.CoInitialize()
    word = None
    try:
        word = win32com.client.DispatchEx("Word.Application")
        word.Visible = False
        word.DisplayAlerts = 0
        word.AutomationSecurity = 3

        doc = word.Documents.Add()
        sel = word.Selection
        for i in range(1, 56):
            sel.TypeText(
                f"Section {i} paragraph. The quick brown fox jumps over the lazy dog "
                "repeatedly to fill this page with enough text so that Word must "
                "paginate the document naturally across multiple pages."
            )
            sel.TypeParagraph()
        doc.SaveAs2(str(p_para), 16)
        doc.Close(0)

        doc = word.Documents.Add()
        sel = word.Selection
        sel.TypeText("Intro paragraph before the long table. " + "Some introductory text. " * 6)
        sel.TypeParagraph()
        tbl = doc.Tables.Add(sel.Range, 70, 3)
        for r in range(1, 71):
            tbl.Cell(r, 1).Range.Text = f"Row {r}"
            tbl.Cell(r, 2).Range.Text = f"Alpha value {r} " + "filler words " * 4
            tbl.Cell(r, 3).Range.Text = f"Beta {r}"
        doc.SaveAs2(str(p_table), 16)
        doc.Close(0)
    finally:
        if word is not None:
            try:
                word.Quit(0)
            except Exception:
                pass
        pythoncom.CoUninitialize()
    return p_para, p_table


def _page_heads(text: str) -> list[str]:
    return [ln for ln in text.splitlines() if re.fullmatch(r"page \d+ / \d+", ln)]


def check_real_word():
    if not word_com.word_com_available():
        print("[4] 跳过真实 Word COM 集成（本机无 Word）")
        return
    with tempfile.TemporaryDirectory(prefix="studio_page_real_") as d:
        work = Path(d)
        p_para, p_table = _make_word_docs(work)

        ok, para_md = file_tools._convert_to_markdown(str(p_para), True, True)
        assert ok, para_md
        heads = _page_heads(para_md)
        assert heads and heads[0].startswith("page 1 / "), heads[:3]
        total = int(heads[0].rsplit(" / ", 1)[1])
        assert heads == [f"page {i} / {total}" for i in range(1, total + 1)], heads
        assert "Section 1 paragraph" in para_md
        assert "Section 55 paragraph" in para_md
        # 末尾空页也应有页头（这个样本最后一个是空段）。
        assert para_md.rstrip().endswith(f"page {total} / {total}")

        ok, table_md = file_tools._convert_to_markdown(str(p_table), True, True)
        assert ok, table_md
        theads = _page_heads(table_md)
        assert len(theads) >= 2 and theads[0] == f"page 1 / {len(theads)}", theads[:3]
        # 跨页表格：每个新页表头补回；行号不丢、不重、不乱序。
        rows = [int(m.group(1)) for m in re.finditer(r"^\| Row (\d+) \|", table_md, flags=re.M)]
        assert rows == list(range(1, 71)), rows
        for h in theads[1:]:
            idx = table_md.splitlines().index(h)
            assert table_md.splitlines()[idx + 1] == "|  |  |  |"
            assert table_md.splitlines()[idx + 2] == "| --- | --- | --- |"

        # read_file 返回（去掉行号）必须与写入的 .md 副本完全一致；副本里没有行号前缀。
        root = work / "root"
        root.mkdir()
        shutil.copy2(p_table, root / "long_table.docx")
        tools = {t.name: t for t in file_tools.build_file_tools(str(root), True, True)}
        out = tools["read_file"].invoke({"file_path": "long_table.docx"})
        assert "<converted>true</converted>" in out and "<md_copy>" in out, out[:300]
        md_path = root / "long_table.md"
        assert md_path.exists()
        copy_text = md_path.read_text(encoding="utf-8")
        assert copy_text.splitlines()[0].startswith("page 1 / "), copy_text[:100]
        assert not copy_text.startswith("1: "), copy_text[:100]
        content = out.split("<content>\n", 1)[1].rsplit("\n</content>", 1)[0]
        body = re.split(r"\n\n\((?:End of file|Showing lines|Output capped)", content)[0]
        unnumbered = "\n".join(re.sub(r"^\d+: ", "", ln, count=1) for ln in body.splitlines())
        assert unnumbered == copy_text, (unnumbered[:300], copy_text[:300])
        assert body.splitlines()[0] == "1: page 1 / " + str(len(theads))

        # 开关关闭：完全走原来的无页码结果。
        ok_off, off_md = file_tools._convert_to_markdown(str(p_table), True, False)
        assert ok_off and _page_heads(off_md) == []

        # 故障回退：Word 拿不到分页时不出现任何页码行。
        orig = word_com.build_bookmarked_docx
        try:
            word_com.build_bookmarked_docx = lambda _p: None
            ok_fb, fb_md = file_tools._convert_to_markdown(str(p_table), True, True)
            assert ok_fb and _page_heads(fb_md) == [], fb_md[:200]
            word_com.build_bookmarked_docx = lambda _p: (
                p_table.read_bytes(), 2, ["THIS_TOKEN_DOES_NOT_EXIST_A", "THIS_TOKEN_DOES_NOT_EXIST_B"]
            )
            ok_fb2, fb2 = file_tools._convert_to_markdown(str(p_table), True, True)
            assert ok_fb2 and _page_heads(fb2) == [], fb2[:200]
        finally:
            word_com.build_bookmarked_docx = orig
    print("[4] 真实 Word COM 多页段落 / 跨页表格 / md 副本一致 / 回退 OK")


def main():
    check_pure_markdown()
    check_settings_defaults()
    check_startup_settings()
    check_api_guard()
    check_real_word()
    print("ALL OK")


if __name__ == "__main__":
    main()
