"""資料匯出：把前端產生好的匯出檔存到這台電腦的「下載」資料夾。

內容（JSON 或 CSV 打包的 zip）在前端就組好了，隱私選項也在那裡套用 —— 這裡
**只負責落地**，不讀任何資料、不改任何資料。為什麼要後端存而不是瀏覽器下載：
WebView 的下載不會告訴使用者檔案去了哪裡，這裡回傳完整路徑，前端才能說出來、
也才能「在檔案總管中顯示」。

會寫檔的端點要收緊：檔名只接受固定格式（不能帶路徑）、只有 .json / .zip、
大小有上限、目的地固定是「下載」資料夾。同名檔案不覆蓋，改名成 `(2)`、`(3)`。
"""

from __future__ import annotations

import base64
import binascii
import os
import re
import sys
from pathlib import Path
from typing import Any

from fastapi import APIRouter, Body, HTTPException

import portfolio

router = APIRouter()

FILE_NAME = re.compile(r"^mywallet-data-export-\d{4}-\d{2}-\d{2}\.(json|zip)$")
MAX_BYTES = 25 * 1024 * 1024

# 測試用：指定目的地，不碰真的「下載」資料夾
TARGET_DIR: Path | None = None


def _windows_downloads() -> Path | None:
    """使用者可能把「下載」搬到別的磁碟，所以問系統，不猜 ~/Downloads。"""
    try:
        import ctypes
        from ctypes import wintypes

        class GUID(ctypes.Structure):
            _fields_ = [
                ("Data1", wintypes.DWORD),
                ("Data2", wintypes.WORD),
                ("Data3", wintypes.WORD),
                ("Data4", wintypes.BYTE * 8),
            ]

        # FOLDERID_Downloads {374DE290-123F-4565-9164-39C4925E467B}
        folder = GUID(
            0x374DE290, 0x123F, 0x4565, (wintypes.BYTE * 8)(0x91, 0x64, 0x39, 0xC4, 0x92, 0x5E, 0x46, 0x7B)
        )
        out = ctypes.c_wchar_p()
        if ctypes.windll.shell32.SHGetKnownFolderPath(ctypes.byref(folder), 0, None, ctypes.byref(out)) != 0:
            return None
        try:
            return Path(out.value) if out.value else None
        finally:
            ctypes.windll.ole32.CoTaskMemFree(out)
    except Exception:  # noqa: BLE001
        return None


def downloads_dir() -> Path:
    if TARGET_DIR is not None:
        return TARGET_DIR
    # tools/verify_endpoints.py 的沙盒用
    override = (os.environ.get("MYWALLET_EXPORT_DIR") or "").strip()
    if override:
        Path(override).mkdir(parents=True, exist_ok=True)
        return Path(override)
    candidates = [_windows_downloads()] if sys.platform == "win32" else []
    candidates.append(Path.home() / "Downloads")
    for c in candidates:
        if c and c.is_dir():
            return c
    # 沒有「下載」資料夾（精簡的 Linux 之類）：放在資料目錄底下，至少路徑講得出來
    fallback = portfolio.resolve_data_dir() / "exports"
    fallback.mkdir(parents=True, exist_ok=True)
    return fallback


def _unique(directory: Path, name: str) -> Path:
    target = directory / name
    stem, suffix = os.path.splitext(name)
    n = 2
    while target.exists():
        target = directory / f"{stem} ({n}){suffix}"
        n += 1
    return target


@router.post("/api/export/save")
def save_export(body: dict[str, Any] = Body(...)) -> dict[str, Any]:
    """body：`{fileName, contentBase64}`。回 `{path, fileName, directory}`。"""
    name = str(body.get("fileName") or "")
    if not FILE_NAME.match(name):
        raise HTTPException(status_code=400, detail="檔名不正確")
    try:
        content = base64.b64decode(str(body.get("contentBase64") or ""), validate=True)
    except (binascii.Error, ValueError) as exc:
        raise HTTPException(status_code=400, detail="檔案內容不正確") from exc
    if not content:
        raise HTTPException(status_code=400, detail="檔案是空的")
    if len(content) > MAX_BYTES:
        raise HTTPException(status_code=413, detail="檔案太大")

    directory = downloads_dir()
    target = _unique(directory, name)
    try:
        # "xb"：就算兩個請求同時算到同一個檔名，也不會互相蓋掉
        with open(target, "xb") as fh:
            fh.write(content)
    except FileExistsError:
        target = _unique(directory, name)
        with open(target, "xb") as fh:
            fh.write(content)
    except OSError as exc:
        raise HTTPException(status_code=500, detail=f"無法寫入 {directory}：{exc.strerror or exc}") from exc
    return {"path": str(target), "fileName": target.name, "directory": str(directory)}
