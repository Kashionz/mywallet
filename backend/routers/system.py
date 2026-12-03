"""健康檢查、狀態、設定、快照、歷史、券商清單，以及本機診斷用的 debug 端點。"""

from __future__ import annotations

from typing import Any
import hashlib
import hmac
import re

from fastapi import APIRouter, Body, HTTPException

import brokers
import history
import local_guard
import portfolio
import redact
import runtime
import settings
from fubon_client import FubonNotLoggedIn, resolve_cert_path

router = APIRouter()


# --------------------------------------------------------------------------
# 一般
# --------------------------------------------------------------------------


@router.get("/api/health")
def health(challenge: str = "") -> dict[str, Any]:
    result = {"ok": True, "service": "mywallet", "version": "1.1.0"}
    token = local_guard.expected_token()
    if token and re.fullmatch(r"[a-f0-9]{64}", challenge):
        result["proof"] = hmac.new(token.encode(), f"mywallet-backend:{challenge}".encode(), hashlib.sha256).hexdigest()
    return result


@router.get("/api/status")
def status() -> dict[str, Any]:
    cfg = runtime.CFG
    st = runtime.HUB.status()
    # 最後一道資料邊界：即使某個 provider 回傳原始帳號，也不能送到前端。
    for provider in st.get("providers", {}).values():
        provider["accounts"] = ["已連結帳戶" for _ in provider.get("accounts", [])]
    # 帳號、憑證路徑、金鑰**只回遮罩後的值**。富邦的帳號是身分證字號，
    # 慣例憑證路徑裡也有一份。設定畫面留空就沿用已存的值，不需要原值。
    st["settings"] = {
        "refreshSeconds": cfg.refresh_seconds,
        "fubon": {
            "hasCredentials": cfg.has_fubon_credentials,
            "accountIdMasked": redact.mask_id(cfg.account_id),
            "certPathMasked": redact.mask_path(cfg.cert_path, cfg.account_id),
            "resolvedCertPathMasked": redact.mask_path(
                resolve_cert_path(cfg.cert_path), cfg.account_id
            ),
            "autoLogin": cfg.fubon_auto_login,
        },
        "sinopac": {
            "hasCredentials": cfg.has_sinopac_credentials,
            "apiKeyMasked": redact.mask_key(cfg.sinopac_api_key),
            "autoLogin": cfg.sinopac_auto_login,
        },
    }
    # 雲端推送的狀態。**不跳錯誤，但要查得到** —— 安靜失敗兩週而使用者毫無所覺
    # 是這個架構最容易發生的事，見 cloud_agent.py 的說明。
    st["cloud"] = runtime.AGENT.status()
    return st


@router.post("/api/settings/refresh")
def set_refresh(body: dict[str, Any] = Body(...)) -> dict[str, Any]:
    """調整自動更新間隔（秒）。下限 15 秒是為了守住永豐的流量限制。"""
    try:
        seconds = int(float(body.get("seconds")))
    except (TypeError, ValueError):
        raise HTTPException(status_code=400, detail="seconds 必須是數字")

    seconds = max(15, min(seconds, 86400))
    settings.save_section("app", {"refresh_seconds": seconds})
    runtime.reload_config()
    runtime.HUB.clear_cache()
    return runtime.snapshot()


@router.post("/api/settings/fees")
def set_fees(body: dict[str, Any] = Body(...)) -> dict[str, Any]:
    """存各券商的手續費率（config.ini 的 [fees] 與 [fees.<券商>]）。

    雲端沒有 config.ini：費率跟著 snapshot 的 envelope 推上去，所以這支只有本機有。
    """
    try:
        settings.save_fees(body)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    runtime.reload_config()
    runtime.HUB.clear_cache()
    # snapshot() 會把新的 envelope（含 fees）交給雲端 agent，遠端的估算跟著換
    return runtime.snapshot()


@router.post("/api/provider")
def set_provider(body: dict[str, Any] = Body(...)) -> dict[str, Any]:
    provider = settings.save_provider(str(body.get("provider") or ""))
    runtime.reload_config()
    runtime.HUB.set_provider(provider)
    runtime.HUB.clear_cache()
    return runtime.snapshot()


# --------------------------------------------------------------------------
# 資料
# --------------------------------------------------------------------------


@router.get("/api/snapshot")
def snapshot() -> dict[str, Any]:
    return runtime.snapshot()


@router.post("/api/refresh")
def refresh() -> dict[str, Any]:
    runtime.HUB.clear_cache()
    runtime.global_quotes.clear_cache()
    runtime.tw_closes.clear_cache()
    runtime.fx.clear_cache()
    return runtime.snapshot()


# NOTE(review): 前端目前未直接呼叫單檔報價與純持倉端點，保留供冒煙測試與 API 相容確認。
@router.get("/api/quote/{symbol}")
def quote(symbol: str) -> dict[str, Any]:
    q = runtime.HUB.quotes([symbol]).get(symbol.strip())
    if q is None:
        raise HTTPException(status_code=404, detail="取不到報價（可能尚未登入或代碼有誤）")
    return q


@router.get("/api/history")
def get_history(days: int = 0) -> dict[str, Any]:
    """資產淨值歷史。days=0 代表全部。"""
    return history.load(days if days > 0 else None)


@router.get("/api/brokers")
def broker_options() -> dict[str, Any]:
    """給前端下拉建議用。使用者仍可自行輸入清單外的券商。"""
    return {
        "suggestions": [
            {"code": c, "label": brokers.label(c), "hasApi": brokers.has_api(c)}
            for c in brokers.SUGGESTIONS
        ]
    }


@router.get("/api/holdings")
def holdings() -> dict[str, Any]:
    return portfolio.load()


# --------------------------------------------------------------------------
# 診斷（僅本機）
# --------------------------------------------------------------------------


@router.get("/api/debug/fubon/positions")
def debug_fubon_positions() -> dict[str, Any]:
    """富邦帳務的原始回傳（未實現損益、庫存、交割戶餘額），用來確認欄位格式。不會自己登入。"""
    try:
        return runtime.HUB.fubon.raw_accounting()
    except FubonNotLoggedIn as exc:
        raise HTTPException(status_code=409, detail=str(exc))


@router.get("/api/debug/sinopac/positions")
def debug_sinopac_positions() -> dict[str, Any]:
    return {
        "positions": runtime.HUB.sinopac.positions(),
        "balance": runtime.HUB.sinopac.bank_balance(),
    }
