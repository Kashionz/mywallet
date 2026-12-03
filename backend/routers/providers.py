"""券商連線與庫存同步。

**這裡不會有任何下單路徑，模擬模式也不行。** 同步只讀券商庫存並比對本地持倉。
`sync.py` 的核心不變條件（只動該券商的批次、移除走獨立參數）在那個檔案裡。
"""

from __future__ import annotations

import copy
from typing import Any

from fastapi import APIRouter, Body, HTTPException

import binance_account
import binance_sync
import portfolio
import runtime
import settings
import sync

router = APIRouter()


@router.get("/api/binance/status")
def binance_status() -> dict[str, bool]:
    cfg = runtime.CFG
    return {"configured": bool(cfg.binance_api_key and cfg.binance_secret_key)}


@router.post("/api/binance/credentials")
def binance_credentials(body: dict[str, Any] = Body(...)) -> dict[str, bool]:
    api_key = str(body.get("apiKey") or "").strip()
    secret_key = str(body.get("secretKey") or "").strip()
    if not api_key or not secret_key:
        raise HTTPException(status_code=400, detail="請填寫 API Key 與 Secret Key")
    settings.save_binance(api_key, secret_key)
    runtime.reload_config()
    return {"configured": True}


def _binance_positions() -> list[dict[str, Any]]:
    try:
        return binance_account.positions(runtime.CFG.binance_api_key, runtime.CFG.binance_secret_key)
    except binance_account.BinanceAccountError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc


@router.get("/api/binance/plan")
def binance_plan() -> dict[str, Any]:
    positions = _binance_positions()
    return {"ok": True, **binance_sync.build_plan(portfolio.load(), positions)}


@router.post("/api/binance/apply")
def binance_apply(body: dict[str, Any] = Body(...)) -> dict[str, Any]:
    symbols = body.get("symbols")
    remove_symbols = body.get("removeSymbols")
    costs = body.get("costs")
    symbols = [str(s) for s in symbols] if isinstance(symbols, list) else []
    remove_symbols = [str(s) for s in remove_symbols] if isinstance(remove_symbols, list) else []
    costs = costs if isinstance(costs, dict) else {}
    if not symbols and not remove_symbols:
        raise HTTPException(status_code=400, detail="沒有選擇要同步的項目")
    positions = _binance_positions()
    if runtime.CFG.cloud_ready:
        draft = copy.deepcopy(portfolio.load())
        try:
            outcome = binance_sync.apply_to_data(draft, positions, symbols, costs, remove_symbols)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        cloud_res = runtime.cloud_write("/api/portfolio/apply", "POST", {
            "version": runtime.resolve_write_version(body), "stocks": draft.get("stocks") or [],
        })
        runtime.refresh_cache_after_cloud_write(cloud_res)
    else:
        box: list[dict[str, Any]] = []

        def change(data: dict[str, Any]) -> None:
            box.append(binance_sync.apply_to_data(data, positions, symbols, costs, remove_symbols))

        try:
            portfolio.mutate(change)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        outcome = box[0]
    snap = runtime.snapshot()
    snap["binanceSyncResult"] = outcome
    return snap


# --------------------------------------------------------------------------
# 券商連線
# --------------------------------------------------------------------------


@router.post("/api/providers/fubon/login")
def login_fubon(body: dict[str, Any] = Body(default={})) -> dict[str, Any]:
    cfg = runtime.CFG
    account_id = str(body.get("accountId") or cfg.account_id)
    password = str(body.get("password") or cfg.password)
    cert_path = str(body.get("certPath") or cfg.cert_path)
    cert_password = str(
        body.get("certPassword") if body.get("certPassword") is not None else cfg.cert_password
    )

    if body.get("save"):
        try:
            settings.save_credentials(account_id, password, cert_path, cert_password)
        except ValueError as exc:
            # 含換行／NUL 的值不寫入 config.ini，也不拿去登入（避免消耗券商嘗試次數）
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        runtime.reload_config()

    ok, msg = runtime.HUB.fubon.login(account_id, password, cert_path, cert_password)
    return {**runtime.HUB.status(), "ok": ok, "message": msg}


@router.post("/api/providers/sinopac/login")
def login_sinopac(body: dict[str, Any] = Body(default={})) -> dict[str, Any]:
    cfg = runtime.CFG
    api_key = str(body.get("apiKey") or cfg.sinopac_api_key)
    secret_key = str(body.get("secretKey") or cfg.sinopac_secret_key)
    if body.get("save"):
        try:
            settings.save_sinopac(api_key, secret_key)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        runtime.reload_config()

    ok, msg = runtime.HUB.sinopac.login(api_key, secret_key)
    return {**runtime.HUB.status(), "ok": ok, "message": msg}


@router.post("/api/providers/{name}/auto-login")
def set_auto_login(name: str, body: dict[str, Any] = Body(...)) -> dict[str, Any]:
    """開關「開啟 App 時自動登入」。只改設定，**不在這裡登入**。

    手動登出或登入被拒造成的自動重試暫停（retryBlocked）不受這個開關影響，
    仍要使用者手動登入一次才解除。
    """
    if name not in (settings.PROVIDER_FUBON, settings.PROVIDER_SINOPAC):
        raise HTTPException(status_code=404, detail="未知的券商")
    enabled = body.get("enabled")
    if not isinstance(enabled, bool):
        raise HTTPException(status_code=400, detail="enabled 必須是 true 或 false")
    settings.save_auto_login(name, enabled)
    runtime.reload_config()
    return {**runtime.HUB.status(), "ok": True, "autoLogin": enabled}


@router.post("/api/providers/{name}/logout")
def logout_provider(name: str) -> dict[str, Any]:
    # 登出涵蓋行情＋帳務兩種連線（兩家券商都是同一個 session）
    if name not in ("fubon", "sinopac"):
        raise HTTPException(status_code=404, detail="未知的券商")
    runtime.HUB.client(name).logout()
    return {**runtime.HUB.status(), "ok": True}


# --------------------------------------------------------------------------
# 庫存同步
# --------------------------------------------------------------------------


@router.get("/api/sync/{provider}/plan")
def sync_plan(provider: str) -> dict[str, Any]:
    """抓券商庫存並與本地持倉比對，只回傳差異，不做任何修改。"""
    if provider not in runtime.ACCOUNT_PROVIDERS:
        raise HTTPException(status_code=404, detail="未知的券商")

    runtime.ensure_account_login(provider)
    client = runtime.account_client(provider)
    res = client.positions()
    if not res.get("ok"):
        return {
            "ok": False,
            "provider": provider,
            "error": res.get("error") or "查詢庫存失敗",
            "items": [],
            "counts": {},
            "actionable": [],
        }

    positions = res.get("positions") or []
    plan = sync.build_plan(positions, provider)
    plan["ok"] = True
    plan["positions"] = positions
    plan["balance"] = client.bank_balance()
    if res.get("unmapped"):
        plan["unmapped"] = res["unmapped"]
    return plan


@router.post("/api/sync/{provider}/apply")
def sync_apply(provider: str, body: dict[str, Any] = Body(...)) -> dict[str, Any]:
    """套用選定的代碼。前端要把 plan 拿到的 symbols 傳回來。

    cloud 就緒時：在記憶體算 post-apply holdings → POST 雲端 → 成功後才刷新
    本機快取。雲端失敗時本地檔案完全不動。
    """
    if provider not in runtime.ACCOUNT_PROVIDERS:
        raise HTTPException(status_code=404, detail="未知的券商")

    symbols = body.get("symbols")
    symbols = [str(s) for s in symbols] if isinstance(symbols, list) else []
    # 移除走獨立欄位，不跟 symbols 共用，避免誤刪（見 sync.py 的說明）
    remove_symbols = body.get("removeSymbols")
    remove_symbols = [str(s) for s in remove_symbols] if isinstance(remove_symbols, list) else []
    if not symbols and not remove_symbols:
        raise HTTPException(status_code=400, detail="沒有選擇要同步的項目")

    runtime.ensure_account_login(provider)
    res = runtime.account_client(provider).positions()
    if not res.get("ok"):
        raise HTTPException(status_code=502, detail=res.get("error") or "查詢庫存失敗")

    positions = res.get("positions") or []
    import_div = bool(body.get("importDividends"))

    if runtime.CFG.cloud_ready:
        # 記憶體套用：雲端成功前不碰 portfolio.json
        draft = copy.deepcopy(portfolio.load())
        try:
            outcome = sync.apply_plan_to_data(
                draft,
                positions,
                symbols,
                provider,
                import_dividends=import_div,
                remove_symbols=remove_symbols,
            )
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

        cloud_res = runtime.cloud_write(
            "/api/portfolio/apply",
            "POST",
            {
                "version": runtime.resolve_write_version(body),
                "stocks": draft.get("stocks") or [],
            },
        )
        runtime.refresh_cache_after_cloud_write(cloud_res)
    else:
        try:
            outcome = sync.apply_plan(
                positions,
                symbols,
                provider,
                import_dividends=import_div,
                remove_symbols=remove_symbols,
            )
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

    runtime.HUB.clear_cache()
    snap = runtime.snapshot()
    snap["syncResult"] = outcome
    return snap
