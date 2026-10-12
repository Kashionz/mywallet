"""由 Windows 執行的遠端同步；絕不登入銀行或要求 OTP。"""
from __future__ import annotations

from typing import Any

from remote_sync_contract import clean_payload


def run(kind: str, raw: dict[str, Any]) -> dict[str, Any]:
    from fastapi import HTTPException
    import runtime
    from routers import cashsync, epassbook, ledger, providers, system

    payload = clean_payload(kind, raw)  # 本機再驗一次，不依賴雲端已驗過
    if kind in ("cash.apply", "binance.apply", "card.import"):
        if payload["version"] != runtime.cloud_write_version():
            raise HTTPException(409, "資料已變更，請重新查詢差異後再套用")
    if kind == "quotes.refresh":
        system.refresh()  # snapshot 會 offer 最新報價給 agent
        return {"ok": True}
    if kind == "deals.sync":
        result = ledger.sync_sinopac_deals()
        return {"added": result.get("added", 0)}
    if kind == "cash.plan":
        version = runtime.cloud_write_version()
        return {**cashsync.cash_sync_plan(payload["source"]), "version": version}
    if kind == "cash.apply":
        # 金額由來源決定，只准更新已綁定的列，沒有綁定／新增／解除欄位。
        result = cashsync.cash_sync_apply(payload["source"], payload)
        return {k: result.get(k) for k in ("cashSyncResult", "cardSyncResult")}
    if kind == "tdcc.reconcile":
        return epassbook.tdcc_reconcile()  # 只沿用有效 token
    if kind == "tdcc.map":
        return epassbook.tdcc_broker_map(payload)
    if kind == "binance.status":
        return providers.binance_status()
    if kind == "binance.plan":
        version = runtime.cloud_write_version()
        result = providers.binance_plan()
        return {**result, "removable": [], "version": version}  # 遠端沒有移除路徑
    if kind == "binance.apply":
        result = providers.binance_apply(payload)
        return {"binanceSyncResult": result.get("binanceSyncResult")}
    if kind == "card.transactions":
        version = runtime.cloud_write_version()
        return {**cashsync.card_sync_transactions(payload["liabilityId"]), "version": version}
    if kind == "card.import":
        result = cashsync.card_sync_import(payload["liabilityId"], payload)
        return {**result, "version": runtime.cloud_write_version()}
    raise ValueError("不認得的同步指令")
