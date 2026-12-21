"""Microsoft Word COM 支持：检测可用性 + 为 `.docx` 生成带逐页书签的临时副本。

本模块只做「靠 Word 本身排版」这一件事，供 file tools 的「文件读写工具
带有页码信息」开关使用：

- ``word_com_available()``：真实创建/退出一次 ``Word.Application``，确认本机
  的 Word COM 自动化可用。启动自检与前端点开关时调用。
- ``build_bookmarked_docx(path)``：用 Word 打开源文档（只读，绝不写回原文件），
  按 Word 排版的每一页起点加书签，另存到临时目录后读出字节返回。
  调用方再把书签换成哨兵文本、走 MarkItDown 转 Markdown，从而得到
  ``page N / 总页数`` 形式的页头。
- ``ensure_word_com_setting_at_startup(config_dir)``：启动时只在开关已打开时
  才检查 Word COM；不可用则把开关改为关闭并落盘（避免每次启动都启动 Word）。

本模块只在 Windows 上、且装了 Microsoft Word（``Word.Application``）时可用；
任何异常都视为「不可用 / 本次取不到页码」，由调用方回退到不带页码的旧转换。
"""

from __future__ import annotations

import logging
import os
import shutil
import tempfile
import threading
import uuid

logger = logging.getLogger(__name__)

# Word 对象模型常量
_WD_STATISTIC_PAGES = 2  # wdStatisticPages
_WD_GOTO_PAGE = 1  # wdGoToPage
_WD_GOTO_ABSOLUTE = 1  # wdGoToAbsolute
_WD_FORMAT_XML_DOCUMENT = 16  # wdFormatXMLDocument (.docx)

# Word 的自动化对象不适合多个线程同时驱动：全局串行化（读多个文件时排队）。
_WORD_COM_LOCK = threading.Lock()


def word_com_available() -> bool:
    """本机是否真的能创建 Microsoft Word COM 实例（失败一律返回 False）。"""
    pythoncom = None
    word = None
    with _WORD_COM_LOCK:
        try:
            import pythoncom as _pythoncom
            import win32com.client

            pythoncom = _pythoncom
            pythoncom.CoInitialize()
            word = win32com.client.DispatchEx("Word.Application")
            try:
                word.Visible = False
                word.DisplayAlerts = 0
            except Exception:  # noqa: BLE001
                pass
            return True
        except Exception:  # noqa: BLE001
            return False
        finally:
            if word is not None:
                try:
                    word.Quit(0)
                except Exception:  # noqa: BLE001
                    try:
                        word.Quit()
                    except Exception:
                        pass
            word = None
            if pythoncom is not None:
                try:
                    pythoncom.CoUninitialize()
                except Exception:  # noqa: BLE001
                    pass


def build_bookmarked_docx(path: str) -> tuple[bytes, int, list[str]] | None:
    """让 Word 给 ``path`` 排版并按页起点加书签，返回 (副本字节, 页数, 书签名列表)。

    - 原文件以只读方式打开，绝不写回；
    - 书签名即之后要插入 Markdown 的哨兵文本（纯字母数字，避免被 Markdown 转义）；
    - 任何失败返回 ``None``（调用方直接回退普通 MarkItDown 转换，不注入页码）。
    """
    tmp_dir = None
    word = None
    doc = None
    pythoncom = None
    try:
        import pythoncom as _pythoncom
        import win32com.client

        pythoncom = _pythoncom
        pythoncom.CoInitialize()

        tmp_dir = tempfile.mkdtemp(prefix="studio_word_pages_")
        out_path = os.path.join(tmp_dir, "paginated.docx")
        src = os.path.abspath(path)
        page_prefix = "STPB" + uuid.uuid4().hex[:8].upper()

        with _WORD_COM_LOCK:
            try:
                word = win32com.client.DispatchEx("Word.Application")
                try:
                    word.Visible = False
                    word.DisplayAlerts = 0
                    # 禁止宏（msoAutomationSecurityForceDisable = 3）
                    word.AutomationSecurity = 3
                except Exception:  # noqa: BLE001
                    pass
                try:
                    word.Options.UpdateLinksAtOpen = False
                except Exception:  # noqa: BLE001
                    pass

                doc = word.Documents.Open(
                    src,
                    ConfirmConversions=False,
                    ReadOnly=True,
                    AddToRecentFiles=False,
                    Visible=False,
                    NoEncodingDialog=True,
                )
                pages = int(doc.ComputeStatistics(_WD_STATISTIC_PAGES))
                if pages < 1:
                    return None

                names: list[str] = []
                for p in range(1, pages + 1):
                    # GoTo 返回该页起始处折叠的 Range；插入书签不产生文字、不改变排版。
                    rng = doc.GoTo(_WD_GOTO_PAGE, _WD_GOTO_ABSOLUTE, p)
                    name = f"{page_prefix}P{p}"
                    doc.Bookmarks.Add(name, rng)
                    names.append(name)

                doc.SaveAs2(out_path, _WD_FORMAT_XML_DOCUMENT)
                doc.Close(0)
                doc = None
                with open(out_path, "rb") as f:
                    data = f.read()
                return data, pages, names
            finally:
                if doc is not None:
                    try:
                        doc.Close(0)
                    except Exception:  # noqa: BLE001
                        pass
                    doc = None
                if word is not None:
                    try:
                        word.Quit(0)
                    except Exception:  # noqa: BLE001
                        try:
                            word.Quit()
                        except Exception:
                            pass
                    word = None
    except Exception:  # noqa: BLE001
        logger.warning("Word COM 取分页失败，将回退为不带页码的转换：%s", path, exc_info=True)
        return None
    finally:
        # 必须在释放 COM 引用之后再 CoUninitialize。
        doc = None
        word = None
        if pythoncom is not None:
            try:
                pythoncom.CoUninitialize()
            except Exception:  # noqa: BLE001
                pass
        if tmp_dir:
            # Word 刚退出时文件句柄可能还没立刻释放，失败也不影响功能。
            shutil.rmtree(tmp_dir, ignore_errors=True)


def ensure_word_com_setting_at_startup(config_dir) -> bool:
    """启动时校正「文件读写工具 带有页码信息」设置，返回最终值。

    只在开关已为 True 时才检查 Word COM（开关关闭时连检查都不做，启动只读
    settings.json 的字段）；检查失败就把开关设为 False 并立即落盘。
    """
    from app.config.settings import load_settings, save_settings

    settings = load_settings(config_dir)
    if not settings.file_tools_page_info:
        return False
    if word_com_available():
        return True
    settings.file_tools_page_info = False
    try:
        save_settings(config_dir, settings)
    except Exception:  # noqa: BLE001
        logger.exception("保存自动关闭的「文件读写工具 带有页码信息」设置失败")
    logger.info("未检测到 Microsoft Word COM，已自动关闭「文件读写工具 带有页码信息」")
    return False
