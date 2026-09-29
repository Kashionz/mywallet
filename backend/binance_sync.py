"""幣安現貨餘額與加密貨幣批次比對、套用。"""

from __future__ import annotations

import math
from typing import Any

import brokers
import portfolio

TOLERANCE = 1e-10


def _lots(stock: dict[str, Any], provider: str) -> tuple[list[dict], list[dict], list[dict]]:
    mine, untagged, others = [], [], []
    for lot in stock.get("lots") or []:
        code = brokers.normalize(lot.get("broker"))
        (mine if code == provider else untagged if not code else others).append(lot)
    return mine, untagged, others


def _quantity(lots: list[dict]) -> float:
    return sum(float(lot.get("shares") or 0) for lot in lots)


def _cost(lots: list[dict]) -> float:
    qty = _quantity(lots)
    return sum(float(lot.get("shares") or 0) * float(lot.get("cost") or 0) for lot in lots) / qty if qty else 0.0


def build_plan(data: dict[str, Any], positions: list[dict[str, Any]]) -> dict[str, Any]:
    local = {str(s.get("symbol") or "").upper(): s for s in data.get("stocks") or [] if s.get("market") == "CRYPTO"}
    remote = {p["symbol"]: p for p in positions}
    items = []
    for symbol in sorted(set(local) | set(remote)):
        stock = local.get(symbol)
        mine, untagged, others = _lots(stock, "binance") if stock else ([], [], [])
        found = remote.get(symbol)
        qty = float(found["shares"]) if found else 0.0
        if untagged and (found or mine):
            action = "untagged"
        elif found and not mine:
            action = "add"
        elif found:
            action = "same" if abs(_quantity(mine) - qty) <= TOLERANCE else "update"
        elif mine:
            action = "local-only"
        else:
            continue
        items.append({
            "symbol": symbol, "name": (stock or {}).get("name") or symbol,
            "action": action, "localShares": _quantity(mine), "remoteShares": qty if found else None,
            "otherShares": _quantity(others), "untaggedShares": _quantity(untagged),
            "avgCost": _cost(mine) if mine else None,
            "removesStock": action == "local-only" and not others,
            "stockDividends": float((stock or {}).get("dividends") or 0),
        })
    return {"items": items, "actionable": [i["symbol"] for i in items if i["action"] in ("add", "update")],
            "removable": [i["symbol"] for i in items if i["action"] == "local-only"]}


def apply_to_data(data: dict[str, Any], positions: list[dict[str, Any]], symbols: list[str], costs: dict[str, Any], remove_symbols: list[str]) -> dict[str, Any]:
    stocks = data.setdefault("stocks", [])
    local = {str(s.get("symbol") or "").upper(): s for s in stocks if s.get("market") == "CRYPTO"}
    remote = {p["symbol"]: p for p in positions}
    plan = build_plan(data, positions)
    allowed = {i["symbol"]: i for i in plan["items"]}
    wanted = set(symbols)
    removing = set(remove_symbols) - wanted
    if any(s not in allowed or allowed[s]["action"] not in ("add", "update") for s in wanted):
        raise ValueError("同步項目已變更，請重新比對")
    if any(s not in allowed or allowed[s]["action"] != "local-only" for s in removing):
        raise ValueError("移除項目已變更，請重新比對")
    new_costs = {}
    for symbol in wanted:
        if allowed[symbol]["action"] != "add":
            continue
        try:
            cost = float(costs[symbol])
        except (KeyError, TypeError, ValueError) as exc:
            raise ValueError(f"請填寫 {symbol} 的買入成本（USD）") from exc
        if not math.isfinite(cost) or cost < 0:
            raise ValueError(f"{symbol} 的買入成本格式不正確")
        new_costs[symbol] = cost
    applied, removed = [], []
    for symbol in sorted(wanted):
        stock = local.get(symbol)
        mine, untagged, others = _lots(stock, "binance") if stock else ([], [], [])
        if untagged:
            raise ValueError(f"{symbol} 有未標記批次，請先指定來源")
        cost = _cost(mine) if mine else new_costs[symbol]
        lot = {"id": portfolio.new_id("lot"), "shares": float(remote[symbol]["shares"]), "cost": cost, "broker": "binance", "note": "幣安現貨同步"}
        if stock:
            stock["lots"] = others + [lot]
        else:
            stocks.append({"id": portfolio.new_id("stk"), "symbol": symbol, "name": symbol, "market": "CRYPTO", "dividends": 0.0, "lots": [lot]})
        applied.append(symbol)
    for symbol in sorted(removing):
        stock = local[symbol]
        mine, untagged, others = _lots(stock, "binance")
        if untagged or not mine:
            raise ValueError(f"{symbol} 的批次已變更，請重新比對")
        if others:
            stock["lots"] = others
        else:
            stocks.remove(stock)
        removed.append(symbol)
    return {"applied": applied, "removed": removed}
