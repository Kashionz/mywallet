"""券商庫存與本地持倉的比對與套用。

刻意不做「自動覆蓋」：先算出差異清單給使用者確認，套用時只動被勾選的項目。
理由是這個 App 同時管理多家券商與四個現金帳戶，盲目同步會把手動維護的部位刷掉。
"""

from __future__ import annotations

from typing import Any

import portfolio

# 股數／成本的容許誤差，避免浮點數雜訊被當成差異
SHARE_TOLERANCE = 0.5
COST_TOLERANCE = 0.005


def _local_summary(stock: dict[str, Any]) -> tuple[float, float]:
    lots = stock.get("lots") or []
    shares = sum(float(l.get("shares") or 0) for l in lots)
    cost_value = sum(float(l.get("shares") or 0) * float(l.get("cost") or 0) for l in lots)
    avg = cost_value / shares if shares else 0.0
    return shares, avg


def build_plan(positions: list[dict[str, Any]], provider: str) -> dict[str, Any]:
    """比對券商庫存與 portfolio.json，回傳每一檔的差異。"""
    data = portfolio.load()
    local = {str(s.get("symbol")): s for s in data.get("stocks", []) if s.get("symbol")}

    items: list[dict[str, Any]] = []
    seen: set[str] = set()

    for p in positions:
        symbol = str(p.get("symbol") or "")
        if not symbol:
            continue
        seen.add(symbol)

        broker_shares = float(p.get("shares") or 0)
        broker_cost = float(p.get("avgCost") or 0)
        existing = local.get(symbol)

        if existing is None:
            items.append(
                {
                    "symbol": symbol,
                    "name": p.get("name") or symbol,
                    "action": "add",
                    "local": None,
                    "broker": {"shares": broker_shares, "avgCost": broker_cost},
                    "dividends": p.get("dividends"),
                }
            )
            continue

        cur_shares, cur_avg = _local_summary(existing)
        same = (
            abs(cur_shares - broker_shares) <= SHARE_TOLERANCE
            and abs(cur_avg - broker_cost) <= COST_TOLERANCE
        )

        # 券商股數比本地少，很可能代表這檔分散在多家券商，本地記的是總和。
        # 這種情況套用下去會讓資產憑空縮水，必須標出來且預設不勾選。
        shrinks = broker_shares < cur_shares - SHARE_TOLERANCE

        items.append(
            {
                "symbol": symbol,
                "name": existing.get("name") or p.get("name") or symbol,
                "action": "same" if same else "update",
                "local": {"shares": cur_shares, "avgCost": round(cur_avg, 4)},
                "broker": {"shares": broker_shares, "avgCost": broker_cost},
                "dividends": p.get("dividends"),
                "shrinks": shrinks,
                "sharesDelta": round(broker_shares - cur_shares, 2),
            }
        )

    # 本地有、券商沒有的，只提示不處理 —— 可能是別家券商的部位
    for symbol, s in local.items():
        if symbol in seen:
            continue
        shares, avg = _local_summary(s)
        items.append(
            {
                "symbol": symbol,
                "name": s.get("name") or symbol,
                "action": "local-only",
                "local": {"shares": shares, "avgCost": round(avg, 4)},
                "broker": None,
                "dividends": None,
            }
        )

    order = {"add": 0, "update": 1, "local-only": 2, "same": 3}
    items.sort(key=lambda x: (order.get(x["action"], 9), x["symbol"]))

    counts: dict[str, int] = {}
    for it in items:
        counts[it["action"]] = counts.get(it["action"], 0) + 1

    return {
        "provider": provider,
        "items": items,
        "counts": counts,
        "actionable": [it["symbol"] for it in items if it["action"] in ("add", "update")],
        # 預設只勾「新增」與「不會讓股數變少的更新」，縮水的要使用者自己決定
        "recommended": [
            it["symbol"]
            for it in items
            if it["action"] == "add" or (it["action"] == "update" and not it.get("shrinks"))
        ],
        "hasShrinking": any(it.get("shrinks") for it in items),
    }


def apply_plan(
    positions: list[dict[str, Any]],
    symbols: list[str],
    import_dividends: bool = False,
) -> dict[str, Any]:
    """把選定的代碼套用成本地持倉。

    券商只提供加權平均成本，所以會把該檔的 lots 換成單一筆平均成本部位；
    加權平均相同，所有市值與損益數字不會變，只是分批明細會被收合。
    """
    wanted = {str(s) for s in symbols}
    by_symbol = {str(p.get("symbol")): p for p in positions if p.get("symbol")}
    changed: list[str] = []

    def mutate(data: dict[str, Any]) -> None:
        stocks: list[dict[str, Any]] = data.setdefault("stocks", [])
        index = {str(s.get("symbol")): i for i, s in enumerate(stocks) if s.get("symbol")}

        for symbol in sorted(wanted):
            p = by_symbol.get(symbol)
            if p is None:
                continue

            shares = float(p.get("shares") or 0)
            cost = float(p.get("avgCost") or 0)
            if shares <= 0:
                continue

            lot = {
                "id": portfolio.new_id("lot"),
                "shares": shares,
                "cost": cost,
                "note": "券商同步",
            }

            if symbol in index:
                target = stocks[index[symbol]]
                target["lots"] = [lot]
                if p.get("name") and not target.get("name"):
                    target["name"] = p["name"]
                if import_dividends and isinstance(p.get("dividends"), (int, float)):
                    target["dividends"] = float(p["dividends"])
            else:
                stocks.append(
                    {
                        "id": portfolio.new_id("stk"),
                        "symbol": symbol,
                        "name": p.get("name") or symbol,
                        "market": "TSE",
                        "dividends": (
                            float(p["dividends"])
                            if import_dividends and isinstance(p.get("dividends"), (int, float))
                            else 0.0
                        ),
                        "lots": [lot],
                    }
                )

            changed.append(symbol)

    portfolio.mutate(mutate)
    return {"applied": changed, "count": len(changed)}
