"""全局系统设置 REST API。"""

from __future__ import annotations

import logging

from fastapi import APIRouter, HTTPException

from app.config.settings import Settings, load_settings, save_settings
from app.config.store import sync_store_database
from app.deps import chat_manager, config_store
from app.services import pg_databases

router = APIRouter(prefix="/api", tags=["settings"])

logger = logging.getLogger(__name__)


def _apply_stop_ball_visibility(show: bool) -> None:
    """把「显示浏览器暂停悬浮球」开关落到后端原生窗口（ID91 / ID57）。

    悬浮球是后端拥有的桌面置顶窗口，前端只同步状态；若只在界面上隐藏开关，
    provider 每 500ms 一轮仍会把它画回来，因此**必须**在后端执行。
    悬浮球只是附加 UI：这里失败不影响设置本身保存成功。

    「关闭 = 全部切回继续」：悬浮球本质是一个刹车，用户选择让刹车消失就等于选择
    继续，所以关闭时必须把所有会话从暂停态恢复——球是唯一的暂停入口，隐藏后若仍
    保持暂停，会话会卡在一个没有恢复入口的状态。
    """
    try:
        from app.runtime.floating_stop import FloatingStop

        FloatingStop.instance().set_show_enabled(bool(show))
    except Exception:  # noqa: BLE001
        logger.exception("应用「显示浏览器暂停悬浮球」开关失败")
        return
    if show:
        return
    try:
        from app.deps import browser_session_manager

        browser_session_manager.resume_all()
    except Exception:  # noqa: BLE001
        logger.exception("关闭暂停悬浮球时恢复会话失败")


@router.get("/settings")
def get_settings():
    return load_settings(config_store._dir).model_dump()


@router.get("/word-com/status")
def get_word_com_status():
    """前端点开「文件读写工具 带有页码信息」开关时，实时确认 Word COM 是否可用。"""
    from app.runtime.word_com import word_com_available

    return {"available": bool(word_com_available())}


def _is_sqlite_storage() -> bool:
    """Lite + SQLite 模式：没有 PostgreSQL store 库可改名/迁移。

    普通版恒为 False（即使 configs/lite/storage.json 是此前 Lite 安装留下的）。
    """
    if not chat_manager.__class__.__module__.startswith("lite."):
        return False
    try:
        from app.config import storage_backend

        return storage_backend.is_sqlite(config_store._dir)
    except Exception:  # noqa: BLE001
        return False


def _deep_merge(base: dict, override: dict) -> dict:
    out = dict(base)
    for key, value in (override or {}).items():
        if isinstance(value, dict) and isinstance(out.get(key), dict):
            out[key] = _deep_merge(out[key], value)
        else:
            out[key] = value
    return out


@router.get("/browser-timing")
def get_browser_timing():
    """浏览器交互延迟的有效配置（默认值深合并用户覆盖项）与原始默认值。"""
    from browser_agent import timing as ba_timing

    settings = load_settings(config_store._dir)
    defaults = ba_timing.defaults()
    return {
        "config": _deep_merge(defaults, settings.browser_timing or {}),
        "defaults": defaults,
    }


@router.put("/settings")
async def put_settings(body: Settings):
    old = load_settings(config_store._dir)
    if body.file_tools_page_info and not old.file_tools_page_info:
        # 前端点开关时已检查过一次；这里兜底防止绕过前端/并发写入把开关留下 True。
        from app.runtime.word_com import word_com_available

        if not word_com_available():
            raise HTTPException(
                status_code=400,
                detail="未检测到 Microsoft Word（Office），无法启用「文件读写工具 带有页码信息」。",
            )
        # 刚刚已实际确认 Word COM 可用，本次启动的“已检测”标记直接置真。
        body.already_checked_doc_dom_on_this_startup = True
    elif not body.file_tools_page_info:
        body.already_checked_doc_dom_on_this_startup = False
    else:
        # 该字段只反映本次启动的按需检测结果，不能被前端/旧快照里的值覆盖。
        body.already_checked_doc_dom_on_this_startup = (
            old.already_checked_doc_dom_on_this_startup
        )
    old_store_db = old.effective_store_database()
    try:
        new_store_db = pg_databases.validate_store_database_name(body.global_store_database)
    except pg_databases.DatabaseError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    body.global_store_database = new_store_db

    # BID084：整合分隔符只接受单行文本，空串回退到默认英文冒号。
    sep = (body.browser_interactive_merge_separator or ":").strip()  # BID084
    if not sep or "\n" in sep or "\r" in sep:  # BID084
        sep = ":"  # BID084
    body.browser_interactive_merge_separator = sep  # BID084

    store_db_changed = old_store_db != new_store_db
    if store_db_changed and not _is_sqlite_storage():
        # 先关闭所有运行时，释放对旧 store 库的连接，才能 ALTER DATABASE ... RENAME
        await chat_manager.invalidate_all()

        # 同一套全局 store 数据库名可能出现在多台服务器上（每个 agent 可有自己的连接前缀）
        targets: list[tuple[str, str]] = []
        seen: set[tuple[str, str]] = set()
        for cfg in config_store.list():
            pair = (cfg.postgres.prefix, cfg.postgres.suffix)
            if cfg.postgres.prefix and pair not in seen:
                seen.add(pair)
                targets.append(pair)
        if body.global_postgres_prefix:
            pair = (body.global_postgres_prefix, body.global_postgres_suffix)
            if pair not in seen:
                seen.add(pair)
                targets.append(pair)

        try:
            for prefix, suffix in targets:
                await pg_databases.rename_database(
                    prefix, suffix, old_store_db, new_store_db
                )
        except pg_databases.DatabaseError as exc:
            raise HTTPException(status_code=400, detail=f"重命名 store 数据库失败：{exc}")

        # 改名成功后，把所有 agent 配置里的 store 库名同步成新名字
        sync_store_database(config_store, new_store_db)

    save_settings(config_store._dir, body)
    # 悬浮球是后端拥有的原生窗口：开关值必须在这里落实到 FloatingStop（见函数注释）。
    _apply_stop_ball_visibility(body.show_browser_stop_ball)
    # 记忆吸附、默认总结百分比、记忆相似度门槛、PDF 表格提取在构建图时被闭包捕获，变更后需全量失效重建。
    # store 数据库改名也需要重建（已在上面的改名分支里先失效过一次）。
    # BID084：浏览器可交互元素的整合/英文渲染会改变 bind_tools 时注入的工具描述，同样需要重建图。
    if (
        store_db_changed
        or old.memory_attach != body.memory_attach
        or old.num_memories_attached != body.num_memories_attached
        or old.summary_token_percent != body.summary_token_percent
        or old.search_memory_threshold != body.search_memory_threshold
        or old.attach_memory_threshold != body.attach_memory_threshold
        or old.pdf_table_extraction != body.pdf_table_extraction
        or old.file_tools_page_info != body.file_tools_page_info
        or old.simplified_file_tools != body.simplified_file_tools
        or old.browser_interactive_merge != body.browser_interactive_merge  # BID084
        or old.browser_interactive_merge_separator != body.browser_interactive_merge_separator  # BID084
        or old.browser_interactive_english != body.browser_interactive_english  # BID084
    ):
        await chat_manager.invalidate_all()
    return body.model_dump()
