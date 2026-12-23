"""离线验证 Ctrl+P 直接打印的后端链路（不启动真实浏览器）。

覆盖：
1. Settings：direct_print_auto_system_dialog 默认 False，老 JSON 兼容；
2. 会话历史始终带 AI 正文原文（关闭导出按钮开关也不影响直接打印）；
3. direct-print 端点：
   - 即使 export_pdf_instead_of_html 关闭、export_html/export_md 都关闭，仍强制写 PDF；
   - 用现有 export_html_path 与 export_html_config，不写临时 HTML；
   - 输出路径为空/正文为空给可读 400，不碰浏览器；
   - auto_system_dialog 设置正确传给浏览器环节；
   - PDF 已写出但浏览器打印失败时仍返回路径和错误；
   - PDF 转换失败才抛 500，且不启动浏览器；

真实 Chrome / Edge 的「打开 PDF → Ctrl+P → 系统对话框」另在实现时用
隔离 profile 实测过；本脚本刻意不弹可见窗口。
"""

from __future__ import annotations

import json
import shutil
import sys
import tempfile
from pathlib import Path

from fastapi import HTTPException

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from app.api import export_html as eh  # noqa: E402
from app.config.settings import Settings, load_settings, save_settings  # noqa: E402
from app.services import chat as chat_service  # noqa: E402

WORK = Path(tempfile.mkdtemp(prefix="verify_direct_print_"))
OUT = WORK / "out"
OUT.mkdir()


def fake_settings(**over):
    st = Settings()
    st.export_html_path = str(OUT)
    st.export_html = False
    st.export_md = False
    st.export_chain_html = False
    st.show_local_md_convert_button = False
    st.export_pdf_instead_of_html = False
    st.direct_print_auto_system_dialog = False
    st.export_html_config = {"page": {"size": "A4"}}
    for k, v in over.items():
        setattr(st, k, v)
    return st


# ---------------------------------------------------------------- 1. Settings
assert Settings().direct_print_auto_system_dialog is False
old = Settings.model_validate_json(
    '{"direct_print_auto_system_dialog": true, "export_html_path": "D:/keep-path"}'
)
assert old.direct_print_auto_system_dialog is True
assert old.export_html_path == "D:/keep-path"
round_trip = Settings.model_validate_json(old.model_dump_json())
assert round_trip.direct_print_auto_system_dialog is True
print("[1] Settings 默认值/老 JSON 兼容 OK")


# ------------------------------------------ 2. 历史始终保留可打印原文
CFG_DIR = WORK / "configs"
CFG_DIR.mkdir()
hist_settings = Settings()
hist_settings.export_html = False
hist_settings.export_md = False
save_settings(CFG_DIR, hist_settings)
loaded = load_settings(CFG_DIR)
assert loaded.export_html is False and loaded.export_md is False
hist = chat_service._load_history_settings(CFG_DIR)
assert hist["export_html"] is True, "关闭导出开关后，会话历史仍必须保留直接打印原文"
print("[2] 历史始终携带 AI 正文原文 OK")


# ---------------------------------------------- 3. direct-print 后端端点
real_load = eh.load_settings
real_pdf = eh.html_to_pdf
real_browser = eh.open_pdf_and_print
pdf_calls: list[dict] = []
browser_calls: list[dict] = []


def fake_pdf(html_text, out_path, *, footer_label=""):
    pdf_calls.append(
        {
            "html": html_text,
            "path": Path(out_path),
            "footer_label": footer_label,
        }
    )
    Path(out_path).write_bytes(b"%PDF-1.4\n%fake\n")
    return Path(out_path)


def fake_browser_ok(out_path, *, auto_system_dialog=False):
    browser_calls.append(
        {"path": Path(out_path), "auto_system_dialog": auto_system_dialog}
    )
    return {
        "print_window": True,
        "system_dialog_requested": bool(auto_system_dialog),
        "system_dialog": bool(auto_system_dialog),
        "error": "",
    }


try:
    eh.load_settings = lambda _d: fake_settings(direct_print_auto_system_dialog=False)
    eh.html_to_pdf = fake_pdf
    eh.open_pdf_and_print = fake_browser_ok

    pdf_calls.clear()
    browser_calls.clear()
    result = eh.direct_print(
        "agent-a",
        "会话 甲",
        eh.DirectPrintRequest(markdown="# 直接打印\n\n正文 **内容**"),
    )
    out_path = Path(result["path"])
    assert result["format"] == "pdf"
    assert result["print_window"] is True and result["system_dialog"] is False
    assert out_path.suffix == ".pdf" and out_path.is_file()
    assert out_path.parent == OUT
    assert not list(OUT.glob("*.html")), "直接打印不得落临时 HTML"
    assert len(pdf_calls) == 1 and pdf_calls[0]["path"] == out_path
    assert pdf_calls[0]["footer_label"] == out_path.stem
    assert "直接打印" in pdf_calls[0]["html"] and "内容" in pdf_calls[0]["html"]
    assert browser_calls and browser_calls[0]["path"] == out_path
    assert browser_calls[0]["auto_system_dialog"] is False
    print("[3] 开关关闭时仍强制生成真实 .pdf 并打开打印流程 OK")

    eh.load_settings = lambda _d: fake_settings(direct_print_auto_system_dialog=True)
    browser_calls.clear()
    result2 = eh.direct_print(
        "agent-a", "会话 甲", eh.DirectPrintRequest(markdown="自动系统对话框")
    )
    assert browser_calls[0]["auto_system_dialog"] is True
    assert result2["system_dialog_requested"] is True and result2["system_dialog"] is True
    print("[4] 进阶开关值正确传入浏览器环节 OK")

    # 空输出路径：400，而且不应调用 PDF/浏览器。
    eh.load_settings = lambda _d: fake_settings(export_html_path="   ")
    pdf_calls.clear()
    browser_calls.clear()
    try:
        eh.direct_print("a", "t", eh.DirectPrintRequest(markdown="x"))
        raise AssertionError("空路径应报 400")
    except HTTPException as exc:
        assert exc.status_code == 400 and "输出路径" in exc.detail
    assert not pdf_calls and not browser_calls
    print("[5] 输出路径为空给 400，不落盘不弹浏览器 OK")

    eh.load_settings = lambda _d: fake_settings()
    try:
        eh.direct_print("a", "t", eh.DirectPrintRequest(markdown="  "))
        raise AssertionError("空正文应报 400")
    except HTTPException as exc:
        assert exc.status_code == 400 and "正文" in exc.detail
    print("[6] 空正文 400 OK")

    # PDF 已写出但浏览器环节失败：仍然返回路径 + 可读错误。
    def fake_browser_fail(out_path, *, auto_system_dialog=False):
        return {
            "print_window": False,
            "system_dialog_requested": bool(auto_system_dialog),
            "system_dialog": False,
            "error": "测试：浏览器没有弹出打印窗口",
        }

    eh.open_pdf_and_print = fake_browser_fail
    result3 = eh.direct_print(
        "a", "t", eh.DirectPrintRequest(markdown="PDF 要留下")
    )
    assert Path(result3["path"]).is_file()
    assert result3["print_window"] is False
    assert "浏览器没有弹出打印窗口" in result3["error"]
    print("[7] 浏览器失败但 PDF 已落盘时仍返回路径 + 错误 OK")

    def fake_pdf_fail(html_text, out_path, *, footer_label=""):
        raise eh.HtmlToPdfError("测试：转换失败")

    eh.html_to_pdf = fake_pdf_fail
    browser_calls.clear()
    try:
        eh.direct_print("a", "t", eh.DirectPrintRequest(markdown="转换失败"))
        raise AssertionError("PDF 转换失败应报 500")
    except HTTPException as exc:
        assert exc.status_code == 500 and "转换为 PDF 失败" in exc.detail
    assert not browser_calls, "PDF 转换失败不应启动浏览器"
    print("[8] PDF 转换失败给 500，不启动浏览器 OK")
finally:
    eh.load_settings = real_load
    eh.html_to_pdf = real_pdf
    eh.open_pdf_and_print = real_browser
    shutil.rmtree(WORK, ignore_errors=True)

print("\n全部直接打印后端离线验证通过。")
