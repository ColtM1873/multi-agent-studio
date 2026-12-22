"""Microsoft Word COM 支持：检测可用性 + 为 `.docx` 生成带逐页书签的临时副本。

本模块只做「靠 Word 本身排版」这一件事，供 file tools 的「文件读写工具
带有页码信息」开关使用：

- ``word_com_available()``：确认本机的 Word COM 自动化可用。已有桌面 Word
  实例时直接复用它（不新建、不退出）；没有时才创建/退出一个 ``Word.Application``。
  首次读取 .docx 的按需检测与前端点开关时调用。
- ``build_bookmarked_docx(path)``：用 Word 打开源文档（只读，绝不写回原文件），
  按 Word 排版的每一页起点加书签，另存到临时目录后读出字节返回。
  调用方再把书签换成哨兵文本、走 MarkItDown 转 Markdown，从而得到
  ``page N / 总页数`` 形式的页头。
- ``reset_doc_dom_check_at_startup(config_dir)``：每次启动只把本次检测标记置为
  False 并落盘，不做任何 COM 探测（避免每次启动都启动 Word）。
- ``should_use_page_info_for_docx_read(config_dir)``：本次运行首次读取 .docx 时
  按需检查 Word COM；可用就记下本次已检测，不可用就把页码开关关闭并落盘。

本模块只在 Windows 上、且装了 Microsoft Word（``Word.Application``）时可用；
任何异常都视为「不可用 / 本次取不到页码」，由调用方回退到不带页码的旧转换。

注意（Office 的已知行为）：桌面上已经有 Word 在运行时再 ``DispatchEx`` 新建实例，
会把「Microsoft Word 安全声明 —— Microsoft 已阻止宏运行，因为此文件的来源不受信任」
的模态框弹出来，新的自动化实例被卡住，最终报「服务器运行失败」（Word 的
Normal.dotm 模板带宏时尤其明显）。因此这里**优先复用已有 Word 实例**，
只在没有可复用实例时才新建；复用时绝不改它的 ``Visible``，也不 ``Quit``。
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

# 页哨兵文本的固定结构：STPB<8 位随机 hex>PAGE<页码>END。
# 末尾 END 是显式截止符，扫描时按完整结构整段匹配，PAGE1END 不会命中 PAGE10END；
# 页码直接写十进制原文，不需要按总页数位宽补零。
_PAGE_TOKEN_INFIX = "PAGE"
_PAGE_TOKEN_SUFFIX = "END"

# Word 的自动化对象不适合多个线程同时驱动：全局串行化（读多个文件时排队）。
_WORD_COM_LOCK = threading.Lock()
# 首次读取 .docx 的按需检测只允许一个调用真正探测并写回设置，其余调用等它完成。
_DOC_DOM_CHECK_LOCK = threading.Lock()


def _page_token(page_prefix: str, page_no: int) -> str:
    """单页的边界哨兵文本：``STPB<随机hex>PAGE<页码>END``（纯字母数字，避免被 Markdown 转义）。"""
    return f"{page_prefix}{_PAGE_TOKEN_INFIX}{page_no}{_PAGE_TOKEN_SUFFIX}"


def _attach_running_word():
    """返回已在运行的 ``Word.Application``；没有或拿不到时返回 None。

    调用方必须已经 ``CoInitialize``。不要用 ``DispatchEx`` 去探测「是否已有 Word」：
    桌面 Word 正在运行时新建实例会触发宏安全声明弹窗并卡住自动化（见模块说明）。
    """
    try:
        import win32com.client

        return win32com.client.GetActiveObject("Word.Application")
    except Exception:  # noqa: BLE001
        return None


def _acquire_word():
    """优先复用已运行的 Word 实例，没有时才新建。返回 ``(word, owned)``。

    ``owned`` 为 True 表示这个实例是我们新建的：用完必须 ``Quit``；
    为 False 表示复用了用户的桌面 Word：只能操作我们打开的文档，不能退出它。
    """
    import win32com.client

    word = _attach_running_word()
    if word is not None:
        return word, False
    return win32com.client.DispatchEx("Word.Application"), True


def word_com_available() -> bool:
    """本机是否真的能连接/创建 Microsoft Word COM 实例（失败一律返回 False）。

    已有桌面 Word 时只确认能连上并直接返回 True：既不 ``DispatchEx`` 新建实例
    （会触发宏安全声明弹窗），也不改它的 ``Visible`` / ``DisplayAlerts``，更不退出它。
    """
    pythoncom = None
    word = None
    owned = False
    with _WORD_COM_LOCK:
        try:
            import pythoncom as _pythoncom

            pythoncom = _pythoncom
            pythoncom.CoInitialize()
            word, owned = _acquire_word()
            if not owned:
                word = None
                return True
            try:
                word.Visible = False
                word.DisplayAlerts = 0
            except Exception:  # noqa: BLE001
                pass
            return word is not None
        except Exception:  # noqa: BLE001
            return False
        finally:
            if word is not None and owned:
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

    - 先把原文件复制到临时目录（同名）再只读打开，绝不改原文件；副本不带
      Zone.Identifier（「来自网络」标记），不会被受保护视图卡住；
    - 已有桌面 Word 时复用它：不新建实例，不改它的 ``Visible``，用完也不退出它；
      只临时改 ``DisplayAlerts`` / ``AutomationSecurity`` / ``UpdateLinksAtOpen`` 并在
      finally 中恢复。没有可复用实例时才新建隐藏实例并在 finally 中退出；
    - 书签名即之后要插入 Markdown 的哨兵文本（纯字母数字，避免被 Markdown 转义），
      形如 ``STPB<随机hex>PAGE<页码>END``；页码后有 END 截止符，扫描端按完整
      token 整段匹配（不是子串计数），任意页数都成立，不需要补零；
    - 任何失败返回 ``None``（调用方直接回退普通 MarkItDown 转换，不注入页码）。
    """
    tmp_dir = None
    word = None
    doc = None
    pythoncom = None
    owned = False
    saved_state: dict[str, object] = {}
    try:
        import pythoncom as _pythoncom

        pythoncom = _pythoncom
        pythoncom.CoInitialize()

        tmp_dir = tempfile.mkdtemp(prefix="studio_word_pages_")
        out_path = os.path.join(tmp_dir, "paginated.docx")
        # 同名副本：保留文件名（FILENAME 等字段不受影响）；不复制 ADS(Zone.Identifier)。
        local_src = os.path.join(tmp_dir, os.path.basename(path))
        shutil.copyfile(path, local_src)
        page_prefix = "STPB" + uuid.uuid4().hex[:8].upper()

        with _WORD_COM_LOCK:
            word, owned = _acquire_word()
            try:
                # 复用用户正在用的 Word：不改 Visible；改过的选项在 finally 里恢复。
                for attr in ("DisplayAlerts", "AutomationSecurity"):
                    try:
                        saved_state[attr] = getattr(word, attr)
                    except Exception:  # noqa: BLE001
                        pass
                try:
                    saved_state["UpdateLinksAtOpen"] = word.Options.UpdateLinksAtOpen
                except Exception:  # noqa: BLE001
                    pass
                try:
                    if owned:
                        word.Visible = False
                    word.DisplayAlerts = 0
                    # 禁止宏（msoAutomationSecurityForceDisable = 3）
                    word.AutomationSecurity = 3
                    word.Options.UpdateLinksAtOpen = False
                except Exception:  # noqa: BLE001
                    pass

                doc = word.Documents.Open(
                    local_src,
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
                    name = _page_token(page_prefix, p)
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
                if not owned and word is not None:
                    for attr in ("DisplayAlerts", "AutomationSecurity"):
                        if attr in saved_state:
                            try:
                                setattr(word, attr, saved_state[attr])
                            except Exception:  # noqa: BLE001
                                pass
                    if "UpdateLinksAtOpen" in saved_state:
                        try:
                            word.Options.UpdateLinksAtOpen = saved_state["UpdateLinksAtOpen"]
                        except Exception:  # noqa: BLE001
                            pass
                if word is not None and owned:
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


def reset_doc_dom_check_at_startup(config_dir) -> None:
    """每次程序启动时重置本次运行的 Word COM 检测标记并落盘。

    这里**不做任何 COM 探测**：只把 ``already_checked_doc_dom_on_this_startup``
    置为 False。实际检测推迟到本次运行第一次读取 .docx 时按需进行。
    """
    from app.config.settings import load_settings, save_settings

    settings = load_settings(config_dir)
    settings.already_checked_doc_dom_on_this_startup = False
    save_settings(config_dir, settings)


def should_use_page_info_for_docx_read(config_dir) -> bool:
    """本次运行首次读取 .docx 时按需检测 Word COM，返回本次是否按带页码方式转换。

    - ``file_tools_page_info`` 为 False：直接返回 False，不探测 COM；
    - 为 True 且本次启动已检测过（``already_checked_doc_dom_on_this_startup``）：
      直接返回 True，不再探测；
    - 为 True 但本次启动尚未检测：实际调用 ``word_com_available()``；可用则把
      检测标记置 True 并落盘，不可用则把 ``file_tools_page_info`` 置 False 并落盘。
    """
    from app.config.settings import load_settings, save_settings

    with _DOC_DOM_CHECK_LOCK:
        settings = load_settings(config_dir)
        if not settings.file_tools_page_info:
            return False
        if settings.already_checked_doc_dom_on_this_startup:
            return True
        if word_com_available():
            settings.already_checked_doc_dom_on_this_startup = True
            try:
                save_settings(config_dir, settings)
            except Exception:  # noqa: BLE001
                logger.exception("保存本次启动已检测 Word COM 的标记失败")
            return True
        settings.file_tools_page_info = False
        try:
            save_settings(config_dir, settings)
        except Exception:  # noqa: BLE001
            logger.exception("保存自动关闭的「文件读写工具 带有页码信息」设置失败")
        logger.info("未检测到 Microsoft Word COM，已自动关闭「文件读写工具 带有页码信息」")
        return False
