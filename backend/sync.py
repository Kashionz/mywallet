"""券商庫存與本地持倉的比對與套用。

核心原則：**同步只碰「屬於該券商」的批次。**

持股常常分散在多家券商，而其中只有部分提供 API（目前是富邦與永豐）。每一筆 lot
都帶 broker 標記，比對時只看該券商的批次、套用時也只替換該券商的批次，國泰、元大
這類手動維護的部位完全不受影響。

未標記券商的批次（broker 為空）視為「來源不明」，一律不參與同步，並且會提醒使用者
先去標記 —— 否則券商回報的部位會被當成新增，造成重複計算。

`local-only`（本地標了這家券商、但券商查不到）是**唯一會減少持倉的路徑**，所以它走
獨立的參數 `remove_symbols`，不跟 add/update 共用 `symbols`。這樣即使前端把整份
`actionable` 送回來，也不可能誤刪任何東西。
"""

from __future__ import annotations

from typing import Any

import brokers
import portfolio

# 股數／成本的容許誤差，避免浮點數雜訊被當成差異
SHARE_TOLERANCE = 0.5
COST_TOLERANCE = 0.005


def _split_lots(stock: dict[str, Any], provider: str) -> tuple[list[dict], list[dict], list[dict]]:
    """把一檔的批次拆成「該券商的」「未標記的」「其他券商的」。"""
    mine: list[dict] = []
    untagged: list[dict] = []
    others: list[dict] = []

    for lot in stock.get("lots") or []:
        code = brokers.normalize(lot.get("broker"))
        if code == provider:
            mine.append(lot)
        elif not code:
            untagged.append(lot)
        else:
            others.append(lot)

    return mine, untagged, others


def _summarize(lots: list[dict[str, Any]]) -> tuple[float, float]:
    shares = sum(float(l.get("shares") or 0) for l in lots)
    cost_value = sum(float(l.get("shares") or 0) * float(l.get("cost") or 0) for l in lots)
    return shares, (cost_value / shares if shares else 0.0)


def build_plan(positions: list[dict[str, Any]], provider: str) -> dict[str, Any]:
    """比對券商庫存與本地「該券商的批次」，回傳差異。"""
    provider = brokers.normalize(provider)
    data = portfolio.load()
    # 券商庫存只有台股。美股／加密貨幣的持股就算標了這家券商（複委託）也不比對，
    # 否則會被當成「券商查不到」而出現在移除清單裡
    local = {
        str(s.get("symbol")): s
        for s in data.get("stocks", [])
        if s.get("symbol") and portfolio.is_tw_market(s.get("market"))
    }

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

        mine, untagged, others = _split_lots(existing, provider) if existing else ([], [], [])
        mine_shares, mine_avg = _summarize(mine)
        other_shares, _ = _summarize(others)
        untagged_shares, _ = _summarize(untagged)

        base = {
            "symbol": symbol,
            "name": (existing.get("name") if existing else None) or p.get("name") or symbol,
            "broker": {"shares": broker_shares, "avgCost": broker_cost},
            "otherShares": other_shares,
            "untaggedShares": untagged_shares,
            "dividends": p.get("dividends"),
        }

        # 有未標記的批次就先別動 —— 那些可能就是這家券商的部位，
        # 直接新增會變成重複計算
        if untagged:
            items.append({**base, "action": "untagged", "local": None})
            continue

        if not mine:
            items.append({**base, "action": "add", "local": None})
            continue

        same = (
            abs(mine_shares - broker_shares) <= SHARE_TOLERANCE
            and abs(mine_avg - broker_cost) <= COST_TOLERANCE
        )
        items.append(
            {
                **base,
                "action": "same" if same else "update",
                "local": {"shares": mine_shares, "avgCost": round(mine_avg, 4)},
            }
        )

    # 本地標了這家券商、但券商查不到 → 可能已賣出，或標記有誤
    for symbol, s in local.items():
        if symbol in seen:
            continue
        mine, untagged, others = _split_lots(s, provider)
        if not mine:
            continue  # 這檔跟這家券商無關，不必出現在清單裡
        shares, avg = _summarize(mine)
        other_shares, _ = _summarize(others)
        untagged_shares, _ = _summarize(untagged)
        base = {
            "symbol": symbol,
            "name": s.get("name") or symbol,
            "local": {"shares": shares, "avgCost": round(avg, 4)},
            "broker": None,
            "otherShares": other_shares,
            "untaggedShares": untagged_shares,
            "dividends": None,
        }

        # 有未標記批次時 apply 會直接略過，所以這裡就標成待標記，不要給一個
        # 勾了也不會發生任何事的選項
        if untagged:
            items.append({**base, "action": "untagged"})
            continue

        items.append(
            {
                **base,
                "action": "local-only",
                # 移除這家券商的批次之後，整檔會不會空掉（空了就會連同股票一起刪）
                "removesStock": not others,
                # 整檔一起刪的話，這個累計股利數字也會跟著消失，要讓使用者看到
                "stockDividends": float(s.get("dividends") or 0),
            }
        )

    order = {"untagged": 0, "add": 1, "update": 2, "local-only": 3, "same": 4}
    items.sort(key=lambda x: (order.get(x["action"], 9), x["symbol"]))

    counts: dict[str, int] = {}
    for it in items:
        counts[it["action"]] = counts.get(it["action"], 0) + 1

    actionable = [it["symbol"] for it in items if it["action"] in ("add", "update")]
    # local-only 刻意不放進 actionable / recommended：它走獨立的移除流程，
    # 預設一個都不勾，必須使用者自己選並二次確認。
    removable = [it["symbol"] for it in items if it["action"] == "local-only"]
    return {
        "provider": provider,
        "providerLabel": brokers.label(provider),
        "items": items,
        "counts": counts,
        "actionable": actionable,
        "recommended": actionable,
        "removable": removable,
        "needsTagging": [it["symbol"] for it in items if it["action"] == "untagged"],
        # 券商回 0 筆、本地卻有這家的批次：多半是查詢異常而不是全部賣光，前端要警告
        "brokerEmpty": not positions and bool(removable),
    }


def apply_plan_to_data(
    data: dict[str, Any],
    positions: list[dict[str, Any]],
    symbols: list[str],
    provider: str,
    import_dividends: bool = False,
    remove_symbols: list[str] | None = None,
) -> dict[str, Any]:
    """把選定的代碼套用到 `data`（就地修改），**不寫檔**。

    雲端 SoT 路徑：先在記憶體算完 post-apply holdings，POST 成功後才落本地。
    本機 SoT 路徑：`apply_plan` 包一層 `portfolio.mutate`。
    """
    provider = brokers.normalize(provider)
    if not brokers.has_api(provider):
        raise ValueError(f"{brokers.label(provider)} 沒有 API，不能自動同步")

    wanted = {str(s) for s in symbols}
    by_symbol = {str(p.get("symbol")): p for p in positions if p.get("symbol")}
    # 同一檔不可能既要更新又要移除；真的同時出現時以「不刪」為安全側。
    # 也再擋一次「券商這次查得到」的情況 —— plan 是稍早算的，中間可能已經變了。
    to_remove = {str(s) for s in (remove_symbols or [])} - wanted - set(by_symbol)
    changed: list[str] = []
    skipped: list[str] = []
    removed: list[dict[str, Any]] = []

    stocks: list[dict[str, Any]] = data.setdefault("stocks", [])
    index = {
        str(s.get("symbol")): i
        for i, s in enumerate(stocks)
        if s.get("symbol") and portfolio.is_tw_market(s.get("market"))
    }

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
            "broker": provider,
            "note": "券商同步",
        }

        if symbol in index:
            target = stocks[index[symbol]]
            mine, untagged, others = _split_lots(target, provider)

            # 有未標記批次就跳過，避免重複計算
            if untagged:
                skipped.append(symbol)
                continue

            target["lots"] = others + [lot]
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

    # ── 移除：只拿掉「這家券商」的批次 ───────────────────────────
    # 券商查不到但本地有，通常代表已賣出。其他券商與未標記的批次一律保留。
    emptied: list[int] = []
    for symbol in sorted(to_remove):
        i = index.get(symbol)
        if i is None:
            continue
        target = stocks[i]
        mine, untagged, others = _split_lots(target, provider)
        if not mine:
            continue  # 沒有這家券商的批次，沒什麼好刪的

        # 未標記批次可能就是這家的部位，判斷不了就別動（與新增路徑同一條規則）
        if untagged:
            skipped.append(symbol)
            continue

        shares, avg = _summarize(mine)
        target["lots"] = others
        entry = {
            "symbol": symbol,
            "name": target.get("name") or symbol,
            "shares": shares,
            "avgCost": round(avg, 4),
            "removedStock": False,
        }
        if not others:
            # 這家券商是唯一持有者 → 整檔移除，累計股利也會一併消失
            entry["removedStock"] = True
            entry["dividends"] = float(target.get("dividends") or 0)
            emptied.append(i)
        removed.append(entry)

    for i in sorted(emptied, reverse=True):
        stocks.pop(i)

    return {
        "applied": changed,
        "count": len(changed),
        "skipped": skipped,
        "removed": removed,
        "removedCount": len(removed),
    }


def apply_plan(
    positions: list[dict[str, Any]],
    symbols: list[str],
    provider: str,
    import_dividends: bool = False,
    remove_symbols: list[str] | None = None,
) -> dict[str, Any]:
    """把選定的代碼套用成本地持倉並存檔（本機 SoT / cloud off）。"""
    box: list[dict[str, Any]] = []

    def mutate(data: dict[str, Any]) -> None:
        box.append(
            apply_plan_to_data(
                data,
                positions,
                symbols,
                provider,
                import_dividends=import_dividends,
                remove_symbols=remove_symbols,
            )
        )

    portfolio.mutate(mutate)
    return box[0]
