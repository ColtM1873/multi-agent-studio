"""离线验证桌面窗口启动看门狗 / 用户数据目录回退 / WebView2 诊断日志（不启动真实 GUI）。"""

from __future__ import annotations

import io
import json
import logging
import os
import re
import sys
import tempfile
import threading
import time
import types
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

import desktop_app  # noqa: E402


class FakeEvents:
    def __init__(self, *, loaded: bool = False, closed: bool = False):
        self.loaded = threading.Event()
        self.closed = threading.Event()
        if loaded:
            self.loaded.set()
        if closed:
            self.closed.set()


class FakeWindow:
    def __init__(self, *, loaded: bool = False, closed: bool = False):
        self.events = FakeEvents(loaded=loaded, closed=closed)
        self.destroyed = threading.Event()

    def destroy(self):
        self.destroyed.set()
        self.events.closed.set()


def _reset_watch_state():
    desktop_app._start_failure = None
    desktop_app._start_failure_detail = None
    desktop_app._start_failure_count = 0
    desktop_app._active_profile_dir = None
    desktop_app._quitting = False


def _capture_desktop_log():
    logs = []
    original = desktop_app._log_desktop
    desktop_app._log_desktop = logs.append
    return logs, original


def test_profile_dir_fallback():
    with tempfile.TemporaryDirectory() as td:
        base = Path(td)
        not_a_dir = base / "webview_profile"
        not_a_dir.write_text("blocked", encoding="utf-8")
        old_profile = desktop_app.PROFILE_DIR
        old_local = os.environ.get("LOCALAPPDATA")
        try:
            desktop_app.PROFILE_DIR = not_a_dir
            os.environ["LOCALAPPDATA"] = str(base / "local")
            resolved = desktop_app._resolve_profile_dir()
            assert resolved != not_a_dir
            assert resolved.is_dir()
            assert (base / "local" / "MultiAgentStudio") in resolved.parents
            assert desktop_app._can_write_dir(resolved)

            writable = base / "ok_profile"
            desktop_app.PROFILE_DIR = writable
            assert desktop_app._resolve_profile_dir() == writable
        finally:
            desktop_app.PROFILE_DIR = old_profile
            if old_local is None:
                os.environ.pop("LOCALAPPDATA", None)
            else:
                os.environ["LOCALAPPDATA"] = old_local
    print("ok profile dir fallback")


def test_init_error_handler():
    _reset_watch_state()
    handler = desktop_app._WebViewInitErrorHandler()
    logger = logging.getLogger("pywebview")
    logger.addHandler(handler)
    try:
        logger.error("unrelated error")
        assert desktop_app._start_failure is None
        logger.warning("WebView2 initialization failed with exception: ignored because warning")
        assert desktop_app._start_failure is None
        logger.error("WebView2 initialization failed with exception:\n  (0x80004004) E_ABORT")
        assert desktop_app._start_failure == "WebView2 initialization failed with exception:"
    finally:
        logger.removeHandler(handler)
    print("ok init error handler")


def test_watch_healthy():
    _reset_watch_state()
    win = FakeWindow(loaded=True)
    desktop_app._window = win
    old_timeout = desktop_app.START_LOAD_TIMEOUT
    logs, original_log = _capture_desktop_log()
    try:
        desktop_app.START_LOAD_TIMEOUT = 2.0
        t0 = time.monotonic()
        desktop_app._watch_first_load()
        assert time.monotonic() - t0 < 1.0
        assert desktop_app._start_failure is None
        assert not win.destroyed.is_set()
        assert any("first_load_ok" in line for line in logs)
    finally:
        desktop_app._log_desktop = original_log
        desktop_app.START_LOAD_TIMEOUT = old_timeout
        desktop_app._window = None
    print("ok watch healthy")


def test_watch_init_failure():
    _reset_watch_state()
    win = FakeWindow()
    desktop_app._window = win
    old_timeout = desktop_app.START_LOAD_TIMEOUT
    handler = desktop_app._WebViewInitErrorHandler()
    logger = logging.getLogger("pywebview")
    logger.addHandler(handler)
    logs, original_log = _capture_desktop_log()
    original_diag = desktop_app._write_webview2_diagnostics
    diag_calls = []
    desktop_app._write_webview2_diagnostics = diag_calls.append
    try:
        desktop_app.START_LOAD_TIMEOUT = 5.0
        threading.Timer(
            0.1,
            lambda: logger.error("WebView2 initialization failed with exception:\n  E_ABORT"),
        ).start()
        t0 = time.monotonic()
        desktop_app._watch_first_load()
        elapsed = time.monotonic() - t0
        assert elapsed < 2.0, elapsed
        assert desktop_app._start_failure.startswith("WebView2 initialization failed")
        assert win.destroyed.is_set()
        # 失败后必须放行 closing：否则 tray 模式 hide_on_close=True 会把 destroy 变成隐藏。
        assert desktop_app._quitting is True
        assert desktop_app._closing_handler(win)() is True
        assert diag_calls and diag_calls[0].startswith("WebView2 initialization failed")
        assert any("webview2_start_failed" in line for line in logs)
    finally:
        desktop_app._write_webview2_diagnostics = original_diag
        desktop_app._log_desktop = original_log
        logger.removeHandler(handler)
        desktop_app.START_LOAD_TIMEOUT = old_timeout
        desktop_app._window = None
    print("ok watch init failure")


def test_watch_timeout():
    _reset_watch_state()
    win = FakeWindow()
    desktop_app._window = win
    old_timeout = desktop_app.START_LOAD_TIMEOUT
    logs, original_log = _capture_desktop_log()
    original_diag = desktop_app._write_webview2_diagnostics
    diag_calls = []
    desktop_app._write_webview2_diagnostics = diag_calls.append
    try:
        desktop_app.START_LOAD_TIMEOUT = 0.25
        desktop_app._watch_first_load()
        assert desktop_app._start_failure
        assert "0.25" in desktop_app._start_failure
        assert win.destroyed.is_set()
        assert len(diag_calls) == 1
        assert any("webview2_start_failed" in line for line in logs)
    finally:
        desktop_app._write_webview2_diagnostics = original_diag
        desktop_app._log_desktop = original_log
        desktop_app.START_LOAD_TIMEOUT = old_timeout
        desktop_app._window = None
    print("ok watch timeout")


def test_start_raises_and_cleans_handler():
    _reset_watch_state()
    old_window = desktop_app._window
    old_webview = sys.modules.get("webview")
    before_handlers = list(logging.getLogger("pywebview").handlers)

    calls = {}

    def fake_start(**kwargs):
        calls.update(kwargs)
        # 模拟 pywebview 6.2.1：初始化失败不抛异常，只记日志并让 start 返回。
        desktop_app._quitting = True
        logging.getLogger("pywebview").error(
            "WebView2 initialization failed with exception:\n  (0x80004004) E_ABORT"
        )

    fake_module = types.ModuleType("webview")
    fake_module.start = fake_start
    logs, original_log = _capture_desktop_log()
    try:
        sys.modules["webview"] = fake_module
        desktop_app._window = FakeWindow()
        raised = None
        try:
            desktop_app.start()
        except desktop_app.WindowStartFailed as exc:
            raised = exc
        assert raised is not None, "init failure must raise WindowStartFailed"
        assert "WebView2 initialization failed" in str(raised)
        assert calls.get("gui") == "edgechromium"
        assert calls.get("private_mode") is False
        assert calls.get("func") is desktop_app._watch_first_load
        assert calls.get("storage_path")
        # handler 必须在 finally 里摘掉，不能越积越多。
        assert list(logging.getLogger("pywebview").handlers) == before_handlers
        assert any("webview.start enter" in line for line in logs)
        assert any("raise WindowStartFailed" in line for line in logs)
    finally:
        desktop_app._log_desktop = original_log
        if old_webview is None:
            sys.modules.pop("webview", None)
        else:
            sys.modules["webview"] = old_webview
        desktop_app._window = old_window
        _reset_watch_state()
    print("ok start raises WindowStartFailed")


def test_log_line_has_timestamp_and_pid():
    old_stderr = sys.stderr
    buf = io.StringIO()
    sys.stderr = buf
    try:
        desktop_app._log_desktop("diag-test")
    finally:
        sys.stderr = old_stderr
    line = buf.getvalue().strip()
    assert re.match(r"^\d{4}-\d{2}-\d{2}T\S+\s+\[desktop pid=\d+ tid=\d+\] diag-test$", line), line
    print("ok log line timestamp/pid")


def test_diagnostics_output():
    _reset_watch_state()
    old_profile = desktop_app.PROFILE_DIR
    logs, original_log = _capture_desktop_log()
    with tempfile.TemporaryDirectory() as td:
        profile = Path(td) / "webview_profile"
        (profile / "EBWebView").mkdir(parents=True)
        try:
            desktop_app.PROFILE_DIR = profile
            desktop_app._active_profile_dir = profile
            desktop_app._start_failure = "WebView2 initialization failed with exception:"
            desktop_app._start_failure_detail = "WebView2 initialization failed with exception:\n  E_ACCESSDENIED"
            desktop_app._start_failure_count = 3
            desktop_app._write_webview2_diagnostics("test-reason")
            assert logs[0].startswith("===== WEBVIEW2 DIAG BEGIN")
            assert logs[-1] == "===== WEBVIEW2 DIAG END ====="
            joined = "\n".join(logs)
            for name in ("error", "process", "env", "versions", "profile"):
                assert f"webview2_diag.{name} " in joined, name
            if sys.platform == "win32":
                for name in ("webview2_registry", "webview2_runtime_dirs", "profile_acl", "studio_processes_ports"):
                    assert f"webview2_diag.{name} " in joined, name
            prefix = "webview2_diag.profile "
            line = next(x for x in logs if x.startswith(prefix))
            profile_data = json.loads(line[len(prefix):])
            assert profile_data["active"] == str(profile)
            assert profile_data["write_probe"] is True
            assert profile_data["ebwebview"] is True
            error_data = json.loads(next(x for x in logs if x.startswith("webview2_diag.error ")).split(" ", 1)[1])
            assert error_data["count"] == 3
            assert "E_ACCESSDENIED" in error_data["detail"]
        finally:
            desktop_app.PROFILE_DIR = old_profile
            _reset_watch_state()
            desktop_app._log_desktop = original_log
    print("ok diagnostics output sections")


def main():
    test_profile_dir_fallback()
    test_init_error_handler()
    test_watch_healthy()
    test_watch_init_failure()
    test_watch_timeout()
    test_start_raises_and_cleans_handler()
    test_log_line_has_timestamp_and_pid()
    test_diagnostics_output()
    print("ALL DESKTOP STARTUP CHECKS PASSED")


if __name__ == "__main__":
    main()
