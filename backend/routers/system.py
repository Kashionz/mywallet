"""健康檢查、狀態、設定、快照、歷史、券商清單，以及本機診斷用的 debug 端點。"""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Body, HTTPException

import brokers
import history
import portfolio
import runtime
import settings
from fubon_client import resolve_cert_path

router = APIRouter()


# --------------------------------------------------------------------------
# 一般
# --------------------------------------------------------------------------


@router.get("/api/health")
def health() -> dict[str, Any]:
    return {"ok": True, "service": "mywallet", "version": "1.1.0"}


@router.get("/api/status")
def status() -> dict[str, Any]:
    cfg = runtime.CFG
    st = runtime.HUB.status()
    st["settings"] = {
        "refreshSeconds": cfg.refresh_seconds,
        "fubon": {
            "hasCredentials": cfg.has_fubon_credentials,
            "accountId": cfg.account_id,
            "certPath": cfg.cert_path,
            "resolvedCertPath": resolve_cert_path(cfg.cert_path),
            "autoLogin": cfg.fubon_auto_login,
        },
        "sinopac": {
            "hasCredentials": cfg.has_sinopac_credentials,
            "apiKeyMasked": runtime.mask(cfg.sinopac_api_key),
            "simulation": cfg.sinopac_simulation,
            "autoLogin": cfg.sinopac_auto_login,
        },
        "yuanta": {
            "hasCredentials": cfg.has_yuanta_credentials,
            "account": cfg.yuanta_account,
            "sdkPath": cfg.yuanta_sdk_path,
            "simulation": cfg.yuanta_simulation,
            "autoLogin": cfg.yuanta_auto_login,
        },
    }
    # 元大只做帳務，狀態單獨掛在 providers 底下給設定面板用
    st["providers"]["yuanta"] = runtime.YUANTA.status()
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
    return runtime.snapshot()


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


@router.get("/api/debug/fubon/{kind}")
def debug_fubon(kind: str) -> dict[str, Any]:
    """診斷用：dump 富邦帳務 API 的原始回傳，方便確認欄位格式。僅限本機。"""
    allowed = {"inventories", "unrealized_gains_and_loses", "bank_remain"}
    if kind not in allowed:
        raise HTTPException(status_code=400, detail=f"kind 只能是 {sorted(allowed)}")
    return runtime.HUB.fubon.raw_accounting(kind)


@router.get("/api/debug/sinopac/positions")
def debug_sinopac_positions() -> dict[str, Any]:
    return {
        "positions": runtime.HUB.sinopac.positions(),
        "balance": runtime.HUB.sinopac.bank_balance(),
    }
