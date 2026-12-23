"""离线验证：本地 PDF→md 功能已停用（开关只允许 False）。

背景：该功能目前不完善，本次更新起从设置界面移除「显示转换本地PDF按钮」，
Settings 校验器把 show_local_pdf_convert_button 一律强制为 False，端点也加硬闸：
无论旧 settings.json / 请求残留什么值，都返回 400，且不会弹系统文件选择窗口。

运行：venv\\Scripts\\python.exe scripts\\verify_local_pdf_convert.py
"""

from __future__ import annotations

import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from app.api import local_pdf  # noqa: E402
from app.config.settings import Settings  # noqa: E402

# 1. 默认只能 False
assert Settings().show_local_pdf_convert_button is False

# 2. 旧 settings.json / 请求里传 true，一律被强制为 False
s = Settings.model_validate_json('{"show_local_pdf_convert_button": true}')
assert s.show_local_pdf_convert_button is False
s = Settings(show_local_pdf_convert_button=True)
assert s.show_local_pdf_convert_button is False
print("[1] 开关只允许 False OK")

# 3. 端点永远拒绝（即使绕过校验、把实例属性设成 True），且绝不弹对话框
called = {"dialog": False}
_orig_dialog = local_pdf.win_file_dialog.open_file_dialog
_orig_load = local_pdf.load_settings
try:
    def _boom(**kw):
        called["dialog"] = True
        raise AssertionError("停用功能不应弹出文件选择窗口")

    local_pdf.win_file_dialog.open_file_dialog = _boom
    fake = Settings()
    fake.show_local_pdf_convert_button = True
    local_pdf.load_settings = lambda _dir: fake
    try:
        local_pdf.convert_local_pdf(None)
        raise AssertionError("停用功能不应成功")
    except Exception as e:  # HTTPException
        detail = str(getattr(e, "detail", e))
        assert "已停用" in detail, detail
    assert called["dialog"] is False
finally:
    local_pdf.win_file_dialog.open_file_dialog = _orig_dialog
    local_pdf.load_settings = _orig_load

print("[2] 端点硬闸拒绝、未弹窗 OK")
print("ALL OK")
