"""券商連線與庫存同步。

**這裡不會有任何下單路徑，模擬模式也不行。** 同步只讀券商庫存並比對本地持倉。
`sync.py` 的核心不變條件（只動該券商的批次、移除走獨立參數）在那個檔案裡。
"""

from __future__ import annotations

import copy
from typing import Any

from fastapi import APIRouter, Body, HTTPException

import portfolio
import runtime
import settings
import sync

router = APIRouter()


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
        settings.save_credentials(account_id, password, cert_path, cert_password)
        runtime.reload_config()

    ok, msg = runtime.HUB.fubon.login(account_id, password, cert_path, cert_password)
    return {**runtime.HUB.status(), "ok": ok, "message": msg}


@router.post("/api/providers/sinopac/login")
def login_sinopac(body: dict[str, Any] = Body(default={})) -> dict[str, Any]:
    cfg = runtime.CFG
    api_key = str(body.get("apiKey") or cfg.sinopac_api_key)
    secret_key = str(body.get("secretKey") or cfg.sinopac_secret_key)
    simulation = bool(
        body.get("simulation") if body.get("simulation") is not None else cfg.sinopac_simulation
    )

    if body.get("save"):
        settings.save_sinopac(api_key, secret_key, simulation)
        runtime.reload_config()

    ok, msg = runtime.HUB.sinopac.login(api_key, secret_key, simulation)
    return {**runtime.HUB.status(), "ok": ok, "message": msg}


@router.post("/api/providers/yuanta/login")
def login_yuanta(body: dict[str, Any] = Body(default={})) -> dict[str, Any]:
    """元大只用於帳務查詢，不取行情也不下單。"""
    cfg = runtime.CFG
    account = str(body.get("account") or cfg.yuanta_account)
    password = str(body.get("password") or cfg.yuanta_password)
    sdk_path = str(body.get("sdkPath") or cfg.yuanta_sdk_path)
    simulation = bool(
        body.get("simulation") if body.get("simulation") is not None else cfg.yuanta_simulation
    )

    if body.get("save"):
        settings.save_yuanta(account, password, sdk_path, simulation)
        runtime.reload_config()

    ok, msg = runtime.YUANTA.login(account, password, sdk_path, simulation)
    st = runtime.HUB.status()
    st["providers"]["yuanta"] = runtime.YUANTA.status()
    # 自己的 ok/message 必須放在 **st 之後，否則會被 hub 的摘要訊息蓋掉
    return {**st, "ok": ok, "message": msg}


@router.post("/api/providers/{name}/logout")
def logout_provider(name: str) -> dict[str, Any]:
    if name not in runtime.ACCOUNT_PROVIDERS:
        raise HTTPException(status_code=404, detail="未知的券商")
    runtime.account_client(name).logout()
    st = runtime.HUB.status()
    st["providers"]["yuanta"] = runtime.YUANTA.status()
    return {**st, "ok": True}


# 舊路徑保留，等同富邦登入／登出
@router.post("/api/login")
def login_legacy(body: dict[str, Any] = Body(default={})) -> dict[str, Any]:
    return login_fubon(body)


@router.post("/api/logout")
def logout_legacy() -> dict[str, Any]:
    return logout_provider("fubon")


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
