"""使用者個人資料：顯示名稱＋頭像。

跟消費分類同一套模式：雲端同步開啟時寫入轉送雲端（SoT），成功後 pull 刷新本機
快取；未開啟時直接寫 `data/profile.json`。讀取一律回本機快取。

**雲端還沒部署這個端點時改寫本機，而不是失敗。** 雲端舊映像對 PUT 回 405
（StaticFiles），沒掛前端時回 404 —— 只有這個路由接住這兩種情況。舊雲端的
pull 不帶 `profile` 鍵，本機快取不會被蓋掉；`REQUIRED_CLOUD_SCHEMA` 因此不必跟。
"""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Body, HTTPException

import cloud_proxy
import profile_logic
import runtime
import user_profile

router = APIRouter()


def _cloud_lacks_endpoint(exc: HTTPException) -> bool:
    # 雲端 PUT /api/profile 本身不會回 404（沒有「找不到哪一列」的情況），
    # 所以 404 只可能是端點不存在
    return isinstance(exc, cloud_proxy.CloudEndpointMissing) or exc.status_code == 404


def _cache_profile(response: dict[str, Any]) -> None:
    if isinstance(response, dict):
        user_profile.replace(response)


@router.get("/api/profile")
def get_profile() -> dict[str, Any]:
    return user_profile.load()


@router.put("/api/profile")
def update_profile(body: Any = Body(...)) -> dict[str, Any]:
    # 先在本機驗證：不合法的內容不必送到雲端，舊雲端改走本機時規則也一致
    try:
        changes = profile_logic.parse_update(body)
    except user_profile.ProfileError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    try:
        proxied = runtime.proxy_ledger_write(
            "/api/profile", "PUT", changes, _cache_profile
        )
    except HTTPException as exc:
        if not _cloud_lacks_endpoint(exc):
            raise
        print("[mywallet] 雲端尚不支援 /api/profile，個人資料先存在本機")
        proxied = None
    if proxied is not None:
        return profile_logic.normalize(proxied)
    try:
        return user_profile.update(changes)
    except user_profile.ProfileError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
