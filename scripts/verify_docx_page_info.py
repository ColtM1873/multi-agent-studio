"""验证「文件读写工具 带有页码信息」设置与 .docx 页码注入。

覆盖：
- 纯逻辑：页头格式、表格在页边界处拆表并补回表头、异常 token 回退；
- 启动重置：每次启动只把本次检测标记置 False，不做任何 COM 探测；
- 首次读 .docx 才按需检测：开关关 / 已检测 / 未检测（有、无 Word）四种分支；
- 通过 build_file_tools 的 read_file 验证：非 .docx 不触发，首次 .docx 只探测一次；
- 回退：Word COM / 书签 / 哨兵任一环节拿不到页码时不注入任何页码信息；
- 真实 Word COM（本机装有 Word 时）：普通多页段落、跨页表格、末尾空页、
  read_file 返回与同名 .md 副本完全一致（去掉读取时的行号前缀后）。

运行：
    venv\\Scripts\\python.exe scripts\\verify_docx_page_info.py
"""

from __future__ import annotations

import os
import json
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
    base = "STPB0A1B2C3D"

    def tok(n: int) -> str:
        return f"{base}PAGE{n}END"

    toks = [tok(1), tok(2), tok(3)]
    md = (
        f"{tok(1)}Intro line\n\n"
        "|  |  |\n| --- | --- |\n"
        "| Row 1 | a |\n"
        f"| {tok(2)}Row 2 | b |\n"
        "| Row 3 | c |\n\n"
        f"tail {tok(3)} end\n"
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
        f"{tok(2)}a {tok(1)}b", toks[:2], 2
    ) is None
    # 哨兵重复 / 多出未知页 / token 不完整（缺 END 截止符）→ 都必须整体回退。
    assert file_tools._format_markdown_with_page_markers(
        f"{tok(1)}a {tok(1)}b", toks[:2], 2
    ) is None
    assert file_tools._format_markdown_with_page_markers(
        "\n".join(tok(i) for i in range(1, 14)), [tok(i) for i in range(1, 13)], 12
    ) is None
    assert file_tools._format_markdown_with_page_markers(f"{base}PAGE1content", [tok(1)], 1) is None

    # ≥10 页回归（不补零）：旧实现 markdown.count("…P1") 会把 …P10…P12 都算进去。
    # 现在按完整结构 PAGE<数字>END 扫描，PAGE1END 不会命中 PAGE10END。
    toks12 = [tok(i) for i in range(1, 13)]
    md12 = "\n".join(f"{tok}content {i}" for i, tok in enumerate(toks12, 1))
    out12 = file_tools._format_markdown_with_page_markers(md12, toks12, 12)
    assert out12 is not None
    assert [ln for ln in out12.splitlines() if re.fullmatch(r"page \d+ / 12", ln)] == [
        f"page {i} / 12" for i in range(1, 13)
    ]

    # 1000 页也不依赖补零/位宽：完整结构扫描照样成立。
    toks1000 = [tok(i) for i in range(1, 1001)]
    md1000 = "\n".join(f"{t}line {i}" for i, t in enumerate(toks1000, 1))
    out1000 = file_tools._format_markdown_with_page_markers(md1000, toks1000, 1000)
    assert out1000 is not None
    assert out1000.splitlines()[0] == "page 1 / 1000"
    assert out1000.splitlines()[-2:] == ["page 1000 / 1000", "line 1000"]
    assert len([ln for ln in out1000.splitlines() if re.fullmatch(r"page \d+ / 1000", ln)]) == 1000
    print("[1] 纯 Markdown 页头 / 拆表 / 异常回退 OK")


def check_settings_defaults():
    s = Settings()
    assert s.file_tools_page_info is True
    assert s.already_checked_doc_dom_on_this_startup is False
    assert "file_tools_page_info" in s.model_dump()
    old = Settings.model_validate_json('{"export_html": false}')
    assert old.file_tools_page_info is True
    assert old.already_checked_doc_dom_on_this_startup is False
    print("[2] Settings 默认开启 / file_tools_page_info 为 bool / 新字段默认 False OK")


def check_startup_reset_and_lazy_detection():
    original = word_com.word_com_available
    try:
        with tempfile.TemporaryDirectory(prefix="studio_page_settings_") as d:
            calls: list[int] = []
            word_com.word_com_available = lambda: (calls.append(1), True)[1]

            # 启动只把本次检测标记重置为 False 并写进 JSON，不调用 Word COM。
            save_settings(
                d,
                Settings(
                    file_tools_page_info=True,
                    already_checked_doc_dom_on_this_startup=True,
                ),
            )
            assert word_com.reset_doc_dom_check_at_startup(d) is None
            assert calls == [], calls
            raw = json.loads((Path(d) / "settings.json").read_text(encoding="utf-8"))
            assert raw["already_checked_doc_dom_on_this_startup"] is False
            assert raw["file_tools_page_info"] is True
            assert load_settings(d).already_checked_doc_dom_on_this_startup is False

            # file_tools_page_info=False：不管检测标记是什么，直接无页码、零探测。
            for checked in (False, True):
                save_settings(
                    d,
                    Settings(
                        file_tools_page_info=False,
                        already_checked_doc_dom_on_this_startup=checked,
                    ),
                )
                calls.clear()
                assert word_com.should_use_page_info_for_docx_read(d) is False
                assert calls == [], calls

            # True + 未检测 + 无 Word：探测一次，把开关关掉并落盘；后续读取不再探测。
            save_settings(
                d,
                Settings(
                    file_tools_page_info=True,
                    already_checked_doc_dom_on_this_startup=False,
                ),
            )
            calls.clear()
            word_com.word_com_available = lambda: (calls.append(1), False)[1]
            assert word_com.should_use_page_info_for_docx_read(d) is False
            assert calls == [1], calls
            after_fail = load_settings(d)
            assert after_fail.file_tools_page_info is False
            assert after_fail.already_checked_doc_dom_on_this_startup is False
            assert word_com.should_use_page_info_for_docx_read(d) is False
            assert calls == [1], calls

            # True + 未检测 + 有 Word：探测一次，置标记 True；后续读取直接带页码、不再探测。
            save_settings(
                d,
                Settings(
                    file_tools_page_info=True,
                    already_checked_doc_dom_on_this_startup=False,
                ),
            )
            calls.clear()
            word_com.word_com_available = lambda: (calls.append(1), True)[1]
            assert word_com.should_use_page_info_for_docx_read(d) is True
            assert calls == [1], calls
            after_ok = load_settings(d)
            assert after_ok.file_tools_page_info is True
            assert after_ok.already_checked_doc_dom_on_this_startup is True
            # 标记为 True 后即使可用性此时返回 False，也直接按“已检测过”处理。
            word_com.word_com_available = lambda: (calls.append(1), False)[1]
            assert word_com.should_use_page_info_for_docx_read(d) is True
            assert calls == [1], calls

            # 下一次程序启动：重置标记，本次运行第一次读 .docx 时会再次检测。
            word_com.reset_doc_dom_check_at_startup(d)
            assert load_settings(d).already_checked_doc_dom_on_this_startup is False
            word_com.word_com_available = lambda: (calls.append(1), True)[1]
            assert word_com.should_use_page_info_for_docx_read(d) is True
            assert calls == [1, 1], calls

            # 并发首次读取：只允许一个线程真正探测、写回，其余线程复用结果。
            from concurrent.futures import ThreadPoolExecutor
            import time

            save_settings(
                d,
                Settings(
                    file_tools_page_info=True,
                    already_checked_doc_dom_on_this_startup=False,
                ),
            )
            calls.clear()
            def slow_available():
                calls.append(1)
                time.sleep(0.03)
                return True

            word_com.word_com_available = slow_available
            with ThreadPoolExecutor(max_workers=4) as pool:
                results = list(
                    pool.map(lambda _: word_com.should_use_page_info_for_docx_read(d), range(4))
                )
            assert results == [True] * 4, results
            assert calls == [1], calls
    finally:
        word_com.word_com_available = original
    print("[3] 启动只重置标记；首次读 .docx 才按需检测（无 COM 自动关闭、并发只探测一次） OK")


def check_api_guard():
    import asyncio
    from types import SimpleNamespace

    from fastapi import HTTPException

    import app.api.settings as settings_api

    original_store = settings_api.config_store
    original_available = word_com.word_com_available
    original_apply_stop_ball = settings_api._apply_stop_ball_visibility
    original_invalidate_all = settings_api.chat_manager.invalidate_all

    async def _noop_invalidate_all(*_args, **_kwargs):
        return None

    try:
        with tempfile.TemporaryDirectory(prefix="studio_page_api_") as d:
            settings_api.config_store = SimpleNamespace(_dir=d)
            settings_api._apply_stop_ball_visibility = lambda _show: None
            settings_api.chat_manager.invalidate_all = _noop_invalidate_all

            save_settings(d, Settings(file_tools_page_info=False))
            word_com.word_com_available = lambda: False
            try:
                asyncio.run(settings_api.put_settings(Settings(file_tools_page_info=True)))
                raise AssertionError("无 Word COM 时不应允许把开关保存为开启")
            except HTTPException as exc:
                assert exc.status_code == 400 and "Microsoft Word" in str(exc.detail), exc
            failed = load_settings(d)
            assert failed.file_tools_page_info is False
            assert failed.already_checked_doc_dom_on_this_startup is False

            # 成功「关 → 开」：刚刚已经实际确认过 Word COM，本次启动的检测标记置 True。
            calls: list[int] = []
            word_com.word_com_available = lambda: (calls.append(1), True)[1]
            saved = asyncio.run(settings_api.put_settings(Settings(file_tools_page_info=True)))
            assert saved["file_tools_page_info"] is True
            assert saved["already_checked_doc_dom_on_this_startup"] is True
            after_on = load_settings(d)
            assert after_on.file_tools_page_info is True
            assert after_on.already_checked_doc_dom_on_this_startup is True
            assert calls == [1], calls

            # 模拟前端拿着旧快照（标记 False）保存其他设置：不能把本次已检测标记覆盖回 False。
            saved2 = asyncio.run(
                settings_api.put_settings(
                    Settings(
                        file_tools_page_info=True,
                        already_checked_doc_dom_on_this_startup=False,
                        export_html=False,
                    )
                )
            )
            assert saved2["already_checked_doc_dom_on_this_startup"] is True
            assert load_settings(d).already_checked_doc_dom_on_this_startup is True
            assert calls == [1], calls

            # 关闭页码开关同时清掉本次检测标记（本次启动的检测结果不再适用）。
            saved3 = asyncio.run(settings_api.put_settings(Settings(file_tools_page_info=False)))
            assert saved3["already_checked_doc_dom_on_this_startup"] is False
            after_off = load_settings(d)
            assert after_off.file_tools_page_info is False
            assert after_off.already_checked_doc_dom_on_this_startup is False
    finally:
        settings_api.config_store = original_store
        word_com.word_com_available = original_available
        settings_api._apply_stop_ball_visibility = original_apply_stop_ball
        settings_api.chat_manager.invalidate_all = original_invalidate_all
    print("[3.1] PUT /api/settings 兜底拒绝无 Word COM 的「关 → 开」；成功开启置已检测标记、旧快照不覆盖 OK")


def check_lazy_detection_through_read_file():
    """通过 build_file_tools().read_file() 验证：非 .docx 不触发，首次 .docx 才检测。"""
    original_available = word_com.word_com_available
    original_build = word_com.build_bookmarked_docx
    original_markitdown = file_tools._convert_with_markitdown
    try:
        with tempfile.TemporaryDirectory(prefix="studio_page_read_gate_") as d:
            work = Path(d)
            settings_dir = work / "configs"
            settings_dir.mkdir()
            root = work / "root"
            root.mkdir()
            (root / "note.txt").write_text("hello world", encoding="utf-8")
            (root / "sample.docx").write_bytes(b"placeholder")

            calls: list[int] = []
            word_com.word_com_available = lambda: (calls.append(1), True)[1]
            word_com.build_bookmarked_docx = lambda _path: None
            file_tools._convert_with_markitdown = lambda _path: (True, "plain markdown")
            save_settings(
                settings_dir,
                Settings(
                    file_tools_page_info=True,
                    already_checked_doc_dom_on_this_startup=False,
                ),
            )
            tools = {
                t.name: t
                for t in file_tools.build_file_tools(
                    str(root), True, True, str(settings_dir)
                )
            }
            read_file = tools["read_file"]

            # 普通文本文件不触发 Word COM 检测，检测标记保持 False。
            out_txt = read_file.invoke({"file_path": "note.txt"})
            assert "hello world" in out_txt and calls == [], (out_txt[:200], calls)
            untouched = load_settings(settings_dir)
            assert untouched.already_checked_doc_dom_on_this_startup is False
            assert untouched.file_tools_page_info is True

            # 第一次读 .docx：实际探测一次，有 Word → 本次运行后续 .docx 不再探测。
            read_file.invoke({"file_path": "sample.docx"})
            assert calls == [1], calls
            checked = load_settings(settings_dir)
            assert checked.already_checked_doc_dom_on_this_startup is True
            assert checked.file_tools_page_info is True
            read_file.invoke({"file_path": "sample.docx"})
            assert calls == [1], calls

            # 模拟下一次程序启动（只重置标记），并令 Word COM 不可用：
            # 第一次读 .docx 探测一次 → file_tools_page_info 自动关闭并落盘；
            # 即使旧 runtime 闭包里 file_tools_page_info 仍为 True，也不再探测、不再输出页码。
            word_com.reset_doc_dom_check_at_startup(settings_dir)
            word_com.word_com_available = lambda: (calls.append(1), False)[1]
            out_off = read_file.invoke({"file_path": "sample.docx"})
            assert calls == [1, 1], calls
            off = load_settings(settings_dir)
            assert off.file_tools_page_info is False
            assert off.already_checked_doc_dom_on_this_startup is False
            assert "page 1 /" not in out_off and "<content>" in out_off, out_off[:300]
            read_file.invoke({"file_path": "sample.docx"})
            assert calls == [1, 1], calls
    finally:
        word_com.word_com_available = original_available
        word_com.build_bookmarked_docx = original_build
        file_tools._convert_with_markitdown = original_markitdown
    print("[3.2] read_file 仅在首次 .docx 触发检测；无 Word 自动关开关且旧闭包不再输出页码 OK")


def check_reuse_running_word():
    """已有桌面 Word 时必须复用：不 DispatchEx、不改 Visible、不退出它。"""
    import win32com.client

    class FakeWord:
        def __init__(self):
            self.Visible = True
            self.DisplayAlerts = -1
            self.quit_calls = 0

        def Quit(self, *args, **kwargs):
            self.quit_calls += 1

    fake = FakeWord()
    orig_attach = word_com._attach_running_word
    orig_dispatch = win32com.client.DispatchEx
    try:
        word_com._attach_running_word = lambda: fake

        def _no_dispatch(*_args, **_kwargs):
            raise AssertionError("已有 Word 时不应 DispatchEx 新建实例")

        win32com.client.DispatchEx = _no_dispatch
        assert word_com._acquire_word() == (fake, False)
        assert word_com.word_com_available() is True
        assert fake.Visible is True and fake.DisplayAlerts == -1 and fake.quit_calls == 0

        # 拿不到已有实例才新建，并在探测结束后退出「自己新建的」实例。
        created = FakeWord()
        word_com._attach_running_word = lambda: None
        win32com.client.DispatchEx = lambda _name: created
        assert word_com._acquire_word() == (created, True)
        assert word_com.word_com_available() is True
        assert created.quit_calls >= 1
    finally:
        word_com._attach_running_word = orig_attach
        win32com.client.DispatchEx = orig_dispatch
    print("[3.3] 已有 Word 时复用（不 DispatchEx / 不改 Visible / 不退出）；无实例时才新建并退出 OK")


def check_build_bookmarked_reuses_running_word():
    """build_bookmarked_docx 复用已有 Word：打开临时副本、恢复选项、不退出桌面 Word。"""
    opened: dict[str, object] = {}

    class FakeBookmarks:
        def Add(self, name, rng):
            opened.setdefault("bookmarks", []).append(name)

    class FakeDoc:
        def __init__(self):
            self.Bookmarks = FakeBookmarks()

        def ComputeStatistics(self, _kind):
            return 12

        def GoTo(self, *_args):
            return object()

        def SaveAs2(self, path, _fmt):
            with open(path, "wb") as f:
                f.write(b"fake-docx-bytes")

        def Close(self, *_args):
            opened["closed"] = opened.get("closed", 0) + 1

    class FakeDocuments:
        def Open(self, path, **_kwargs):
            opened["path"] = path
            return FakeDoc()

    class FakeOptions:
        UpdateLinksAtOpen = True

    class FakeWord:
        Visible = True
        DisplayAlerts = -1
        AutomationSecurity = 1

        def __init__(self):
            self.Documents = FakeDocuments()
            self.Options = FakeOptions()
            self.quit_calls = 0

        def Quit(self, *args, **kwargs):
            self.quit_calls += 1

    fake = FakeWord()
    orig_attach = word_com._attach_running_word
    try:
        word_com._attach_running_word = lambda: fake
        with tempfile.TemporaryDirectory(prefix="studio_page_fake_word_") as d:
            src = Path(d) / "sample.docx"
            src.write_bytes(b"original-bytes")
            result = word_com.build_bookmarked_docx(str(src))
            assert result is not None
            data, pages, names = result
            assert data == b"fake-docx-bytes" and pages == 12 and len(names) == 12
            assert len(set(names)) == 12 and all(n.isalnum() for n in names)
            # 新哨兵结构：STPB<8位hex>PAGE<页码>END（页码不补零）；END 截止符保证
            # PAGE1END 不会成为 PAGE10END 的一部分。
            assert all(re.fullmatch(r"STPB[0-9A-F]{8}PAGE\d+END", n) for n in names), names[:2]
            assert names[0].endswith("PAGE1END") and names[-1].endswith("PAGE12END"), (
                names[:2] + names[-1:]
            )
            assert not any(
                a != b and a in b for a in names for b in names
            ), names
            # 打开的是临时目录里的同名副本，不是原文件。
            opened_path = Path(str(opened["path"]))
            assert opened_path.name == "sample.docx" and opened_path != src, opened["path"]
            assert "studio_word_pages_" in str(opened_path)
            assert src.read_bytes() == b"original-bytes"
        # 复用的桌面 Word：选项恢复、Visible 不变、不退出。
        assert fake.Visible is True
        assert fake.DisplayAlerts == -1 and fake.AutomationSecurity == 1
        assert fake.Options.UpdateLinksAtOpen is True
        assert fake.quit_calls == 0
        assert opened["closed"] == 1, opened
    finally:
        word_com._attach_running_word = orig_attach
    print("[3.4] 复用已有 Word 打开临时副本 / 恢复选项 / 不退出桌面 Word OK")


def _make_word_docs(work: Path) -> tuple[Path, Path]:
    """用本机 Word 造两份临时 docx：普通多页段落、跨页长表格。

    桌面 Word 已打开时复用现有实例（DispatchEx 新建实例会触发 Office 的宏安全
    声明弹窗并卡住自动化）；没有可复用实例时才新建，并在结束时退出自己新建的实例。
    """
    import pythoncom

    from app.runtime import word_com as wc

    p_para = work / "natural_pages.docx"
    p_table = work / "long_table.docx"
    pythoncom.CoInitialize()
    word = None
    owned = False
    doc = None
    saved_state: dict[str, object] = {}
    try:
        word, owned = wc._acquire_word()
        for attr in ("DisplayAlerts", "AutomationSecurity"):
            try:
                saved_state[attr] = getattr(word, attr)
            except Exception:
                pass
        try:
            if owned:
                word.Visible = False
            word.DisplayAlerts = 0
            word.AutomationSecurity = 3
        except Exception:
            pass

        doc = word.Documents.Add(Visible=False)
        content = doc.Content
        # 110 段：确保 Word 排出的页数 ≥10，覆盖「页码 token 不能互为前缀」的回归
        # （旧实现 P1 会被 count 成 P10/P11… 导致整体回退）。
        for i in range(1, 111):
            content.InsertAfter(
                f"Section {i} paragraph. The quick brown fox jumps over the lazy dog "
                "repeatedly to fill this page with enough text so that Word must "
                "paginate the document naturally across multiple pages."
            )
            content.InsertAfter("\r")
        doc.SaveAs2(str(p_para), 16)
        doc.Close(0)
        doc = None

        doc = word.Documents.Add(Visible=False)
        doc.Content.InsertAfter("Intro paragraph before the long table. " + "Some introductory text. " * 6)
        doc.Content.InsertAfter("\r")
        tbl = doc.Tables.Add(doc.Content, 70, 3)
        for r in range(1, 71):
            tbl.Cell(r, 1).Range.Text = f"Row {r}"
            tbl.Cell(r, 2).Range.Text = f"Alpha value {r} " + "filler words " * 4
            tbl.Cell(r, 3).Range.Text = f"Beta {r}"
        doc.SaveAs2(str(p_table), 16)
        doc.Close(0)
        doc = None
    finally:
        if doc is not None:
            try:
                doc.Close(0)
            except Exception:
                pass
        if word is not None and not owned:
            for attr, val in saved_state.items():
                try:
                    setattr(word, attr, val)
                except Exception:
                    pass
        if word is not None and owned:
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
        assert total >= 10, total
        assert heads == [f"page {i} / {total}" for i in range(1, total + 1)], heads
        assert "Section 1 paragraph" in para_md
        assert "Section 110 paragraph" in para_md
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
        settings_dir = work / "settings"
        save_settings(
            settings_dir,
            Settings(
                file_tools_page_info=True,
                already_checked_doc_dom_on_this_startup=False,
            ),
        )
        real_available = word_com.word_com_available
        probe_calls: list[int] = []

        def counting_available():
            probe_calls.append(1)
            return real_available()

        word_com.word_com_available = counting_available
        try:
            tools = {
                t.name: t
                for t in file_tools.build_file_tools(
                    str(root), True, True, settings_dir=str(settings_dir)
                )
            }
            out = tools["read_file"].invoke({"file_path": "long_table.docx"})
        finally:
            word_com.word_com_available = real_available
        # 首次 .docx 的按需检测只做一次；有 Word → 本次启动检测标记置 True。
        assert probe_calls == [1], probe_calls
        assert load_settings(settings_dir).already_checked_doc_dom_on_this_startup is True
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
    check_startup_reset_and_lazy_detection()
    check_api_guard()
    check_lazy_detection_through_read_file()
    check_reuse_running_word()
    check_build_bookmarked_reuses_running_word()
    check_real_word()
    print("ALL OK")


if __name__ == "__main__":
    main()
