"""持股 CRUD 與目標配置。

`cloud.enabled=true` 時每個寫入都先 `runtime.proxy_write()`；回 `None` 才走本機
`portfolio.mutate()`。改持倉的入口只有三個（這裡、`sync.py`、記帳），一律共用
同一把鎖與備份。
"""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Body, HTTPException

import global_quotes
import portfolio
import runtime

router = APIRouter()


@router.post("/api/targets")
def set_targets(body: dict[str, Any] = Body(...)) -> dict[str, Any]:
    """設定目標配置比例。兩者皆 0 視為關閉再平衡建議。"""
    proxied = runtime.proxy_write("/api/targets", "POST", body)
    if proxied is not None:
        return proxied

    targets = portfolio.normalize_targets(body)
    portfolio.mutate(lambda d: d.__setitem__("targets", targets))
    return runtime.snapshot()


@router.post("/api/holdings/preview")
def preview_holding(body: dict[str, Any] = Body(...)) -> dict[str, Any]:
    """持股視窗的即時試算（美股、英股的買進手續費）。不寫入，cloud 模式也走本機。

    美股要知道是不是 ETF（手續費不同）：向 Yahoo 查類型（有快取），查不到以個股估。
    """
    market = str(body.get("market") or "").strip().upper()
    symbol = str(body.get("symbol") or "").strip()
    kind = (
        global_quotes.instrument_type(symbol, market)
        if symbol and portfolio.category_of(market) == "usStock"
        else None
    )
    return portfolio.preview_holding(body, instrument_type=kind, fee_table=runtime.CFG.fee_table)


@router.post("/api/stocks")
def create_stock(body: dict[str, Any] = Body(...)) -> dict[str, Any]:
    # 新代碼要重抓報價與名稱，所以 clear_quotes
    proxied = runtime.proxy_write("/api/stocks", "POST", body, clear_quotes=True)
    if proxied is not None:
        return proxied

    item = portfolio.normalize_stock(body)
    if not item["symbol"]:
        raise HTTPException(status_code=400, detail="股票代碼不可空白")
    portfolio.mutate(lambda d: d["stocks"].append(item))
    return runtime.snapshot()


@router.put("/api/stocks/{stock_id}")
def update_stock(stock_id: str, body: dict[str, Any] = Body(...)) -> dict[str, Any]:
    proxied = runtime.proxy_write(f"/api/stocks/{stock_id}", "PUT", body, clear_quotes=True)
    if proxied is not None:
        return proxied

    item = portfolio.normalize_stock(body, existing_id=stock_id)
    if not item["symbol"]:
        raise HTTPException(status_code=400, detail="股票代碼不可空白")

    found = {"hit": False}

    def apply(d: dict[str, Any]) -> None:
        for i, s in enumerate(d["stocks"]):
            if s.get("id") == stock_id:
                d["stocks"][i] = item
                found["hit"] = True
                return

    portfolio.mutate(apply)
    if not found["hit"]:
        raise HTTPException(status_code=404, detail="找不到該持股")
    runtime.HUB.clear_cache()
    return runtime.snapshot()


@router.post("/api/stocks/{stock_id}/split")
def split_stock(stock_id: str, body: dict[str, Any] = Body(...)) -> dict[str, Any]:
    """拆股／反向分割：依比例調整這檔所有 lot 的股數與每股成本（總成本不變）。"""
    try:
        ratio_from, ratio_to = portfolio.parse_split_ratio(body)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    proxied = runtime.proxy_write(f"/api/stocks/{stock_id}/split", "POST", body)
    if proxied is not None:
        return proxied

    found = {"hit": False}

    def apply(d: dict[str, Any]) -> None:
        for s in d["stocks"]:
            if s.get("id") == stock_id:
                portfolio.split_stock(s, ratio_from, ratio_to)
                found["hit"] = True
                return

    portfolio.mutate(apply)
    if not found["hit"]:
        raise HTTPException(status_code=404, detail="找不到該持股")
    return runtime.snapshot()


@router.delete("/api/stocks/{stock_id}")
def delete_stock(stock_id: str, body: dict[str, Any] | None = Body(None)) -> dict[str, Any]:
    proxied = runtime.proxy_write(
        f"/api/stocks/{stock_id}", "DELETE", body, version_only=True, clear_quotes=True
    )
    if proxied is not None:
        return proxied

    portfolio.mutate(
        lambda d: d.__setitem__("stocks", [s for s in d["stocks"] if s.get("id") != stock_id])
    )
    return runtime.snapshot()
