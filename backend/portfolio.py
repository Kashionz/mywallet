"""持倉資料的儲存與損益計算。"""

from __future__ import annotations

import json
import threading
import uuid
from pathlib import Path
from typing import Any, Callable

BASE_DIR = Path(__file__).resolve().parent
DATA_PATH = BASE_DIR / "data" / "portfolio.json"

EMPTY: dict[str, Any] = {"version": 1, "stocks": [], "cash": []}

_lock = threading.RLock()


# --------------------------------------------------------------------------
# 儲存
# --------------------------------------------------------------------------


def new_id(prefix: str) -> str:
    return f"{prefix}-{uuid.uuid4().hex[:8]}"


def load() -> dict[str, Any]:
    with _lock:
        if not DATA_PATH.exists():
            return json.loads(json.dumps(EMPTY))
        try:
            data = json.loads(DATA_PATH.read_text(encoding="utf-8"))
        except (json.JSONDecodeError, OSError):
            return json.loads(json.dumps(EMPTY))
    data.setdefault("version", 1)
    data.setdefault("stocks", [])
    data.setdefault("cash", [])
    return data


def save(data: dict[str, Any]) -> dict[str, Any]:
    with _lock:
        DATA_PATH.parent.mkdir(parents=True, exist_ok=True)
        tmp = DATA_PATH.with_suffix(".json.tmp")
        tmp.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")
        tmp.replace(DATA_PATH)
    return data


def mutate(fn: Callable[[dict[str, Any]], None]) -> dict[str, Any]:
    """讀取 → 修改 → 寫回，全程持鎖。"""
    with _lock:
        data = load()
        fn(data)
        return save(data)


def normalize_stock(payload: dict[str, Any], existing_id: str | None = None) -> dict[str, Any]:
    lots = []
    for raw in payload.get("lots") or []:
        shares = float(raw.get("shares") or 0)
        cost = float(raw.get("cost") or 0)
        if shares <= 0:
            continue
        lots.append(
            {
                "id": str(raw.get("id") or new_id("lot")),
                "shares": shares,
                "cost": cost,
                "note": str(raw.get("note") or ""),
            }
        )
    return {
        "id": existing_id or str(payload.get("id") or new_id("stk")),
        "symbol": str(payload.get("symbol") or "").strip(),
        "name": str(payload.get("name") or "").strip(),
        "market": str(payload.get("market") or "TSE").strip().upper(),
        "dividends": float(payload.get("dividends") or 0),
        "lots": lots,
    }


def normalize_cash(payload: dict[str, Any], existing_id: str | None = None) -> dict[str, Any]:
    return {
        "id": existing_id or str(payload.get("id") or new_id("cash")),
        "institution": str(payload.get("institution") or "").strip(),
        "currency": str(payload.get("currency") or "TWD").strip().upper(),
        "amount": float(payload.get("amount") or 0),
        "note": str(payload.get("note") or ""),
    }


# --------------------------------------------------------------------------
# 計算
# --------------------------------------------------------------------------


def _pct(part: float, whole: float) -> float:
    return round(part / whole * 100, 2) if whole else 0.0


def compute(
    data: dict[str, Any],
    quotes: dict[str, dict[str, Any] | None],
    rates: dict[str, float],
) -> dict[str, Any]:
    """把原始持倉 + 報價 + 匯率算成前端要顯示的完整快照。"""

    stocks: list[dict[str, Any]] = []
    stock_market_value = 0.0
    stock_cost_value = 0.0
    stock_dividends = 0.0

    for s in data.get("stocks", []):
        lots = s.get("lots") or []
        shares = sum(float(l.get("shares") or 0) for l in lots)
        cost_value = sum(float(l.get("shares") or 0) * float(l.get("cost") or 0) for l in lots)
        avg_cost = cost_value / shares if shares else 0.0

        q = quotes.get(str(s.get("symbol")))
        price = float(q["price"]) if q and q.get("price") is not None else None
        has_price = price is not None
        # 沒有即時報價時退回成本價，讓總覽仍可計算
        effective = price if has_price else avg_cost

        market_value = shares * effective
        unrealized = market_value - cost_value
        dividends = float(s.get("dividends") or 0)

        stock_market_value += market_value
        stock_cost_value += cost_value
        stock_dividends += dividends

        stocks.append(
            {
                "id": s.get("id"),
                "symbol": s.get("symbol"),
                "name": (q.get("name") if q and q.get("name") else s.get("name")) or s.get("symbol"),
                "market": s.get("market", "TSE"),
                "lots": lots,
                "shares": shares,
                "sheets": round(shares / 1000, 3),
                "avgCost": round(avg_cost, 4),
                "costValue": round(cost_value, 2),
                "price": round(effective, 4),
                "hasLivePrice": has_price,
                "priceSource": (q.get("source") or "unknown") if has_price and q else "cost",
                "priceSourceLabel": (q.get("sourceLabel") or "") if has_price and q else "成本價",
                "change": round(float(q["change"]), 4) if q and q.get("change") is not None else None,
                "changePercent": (
                    round(float(q["changePercent"]), 2)
                    if q and q.get("changePercent") is not None
                    else None
                ),
                "previousClose": q.get("previousClose") if q else None,
                "isClose": q.get("isClose") if q else None,
                "quoteDate": q.get("date") if q else None,
                "marketValue": round(market_value, 2),
                "unrealized": round(unrealized, 2),
                "unrealizedPct": _pct(unrealized, cost_value),
                "dividends": round(dividends, 2),
                "totalPl": round(unrealized + dividends, 2),
                "totalPlPct": _pct(unrealized + dividends, cost_value),
                "dayPl": (
                    round(shares * float(q["change"]), 2)
                    if q and q.get("change") is not None
                    else None
                ),
            }
        )

    stocks.sort(key=lambda x: x["marketValue"], reverse=True)

    cash: list[dict[str, Any]] = []
    cash_total_twd = 0.0
    for c in data.get("cash", []):
        currency = str(c.get("currency") or "TWD").upper()
        amount = float(c.get("amount") or 0)
        rate = float(rates.get(currency, 1.0))
        twd = amount * rate
        cash_total_twd += twd
        cash.append(
            {
                "id": c.get("id"),
                "institution": c.get("institution"),
                "currency": currency,
                "amount": round(amount, 2),
                "rate": round(rate, 6),
                "twdValue": round(twd, 2),
                "note": c.get("note", ""),
            }
        )

    cash.sort(key=lambda x: x["twdValue"], reverse=True)

    total = stock_market_value + cash_total_twd
    unrealized_total = stock_market_value - stock_cost_value
    day_pl = sum(s["dayPl"] for s in stocks if s.get("dayPl") is not None)

    allocation = [
        {
            "key": "stock",
            "label": "台股",
            "value": round(stock_market_value, 2),
            "percent": _pct(stock_market_value, total),
        },
        {
            "key": "cash",
            "label": "現金",
            "value": round(cash_total_twd, 2),
            "percent": _pct(cash_total_twd, total),
        },
    ]

    by_currency: dict[str, float] = {}
    for c in cash:
        by_currency[c["currency"]] = by_currency.get(c["currency"], 0.0) + c["twdValue"]

    return {
        "stocks": stocks,
        "cash": cash,
        "allocation": allocation,
        "cashByCurrency": [
            {"currency": k, "twdValue": round(v, 2), "percent": _pct(v, total)}
            for k, v in sorted(by_currency.items(), key=lambda kv: -kv[1])
        ],
        "holdingAllocation": [
            {
                "key": s["id"],
                "label": f'{s["name"]} {s["symbol"]}',
                "value": s["marketValue"],
                "percent": _pct(s["marketValue"], total),
            }
            for s in stocks
        ]
        + [
            {
                # 每個現金帳戶各自一塊，key 用帳戶 id 才不會撞號
                "key": str(c["id"]),
                "label": f'{c["institution"]} {c["currency"]}',
                "value": c["twdValue"],
                "percent": _pct(c["twdValue"], total),
            }
            for c in cash
        ],
        "totals": {
            "total": round(total, 2),
            "stockMarketValue": round(stock_market_value, 2),
            "stockCostValue": round(stock_cost_value, 2),
            "cashTwd": round(cash_total_twd, 2),
            "unrealized": round(unrealized_total, 2),
            "unrealizedPct": _pct(unrealized_total, stock_cost_value),
            "dividends": round(stock_dividends, 2),
            "totalPl": round(unrealized_total + stock_dividends, 2),
            "totalPlPct": _pct(unrealized_total + stock_dividends, stock_cost_value),
            "dayPl": round(day_pl, 2),
            "dayPlPct": _pct(day_pl, stock_market_value - day_pl),
        },
    }
