"""純交易邏輯：parse / costs / preview / apply / summarize。

本模組**不**碰 portfolio 檔案、**不**碰 JSONL、**不** import `portfolio`。
本地 `trades.py` 與雲端 API 共用同一套規則；ID 產生器由呼叫端注入
（本地用 `portfolio.new_id`，雲端用同風格的 `trd-` / `lot-` / `stk-` 產生器）。

三條不變條件（與 `trades.py` 模組說明一致）：

1. **lot.cost 存純成交價，不含手續費。**
2. **賣出一定指定 lot**（整檔只有一批時可自動帶入）。
   跨批賣出用 `lotAllocations: [{lotId, shares}, ...]`，每批仍各自扣、各自寫流水。
3. 刪除紀錄不還原持倉（也不還原現金）—— 那條路徑不在這裡。

可選 **cashId**：有填時，買進從該台幣帳戶扣 `net`、賣出撥入 `net`。
留空則只改持股（舊行為）。非台幣帳戶拒絕，避免把 TWD 淨額硬塞進外幣。

可 import：`fees`、`brokers`。不可 import：`portfolio`、`trades`。
"""

from __future__ import annotations

import time
from datetime import date
from typing import Any, Callable

import brokers
import fees

SIDES = ("buy", "sell")

NewId = Callable[[str], str]


class TradeError(ValueError):
    """使用者輸入或持倉狀態的問題。端點會轉成 400，訊息直接給使用者看。"""


# --------------------------------------------------------------------------
# 輸入正規化與試算
# --------------------------------------------------------------------------


def _num(value: Any, default: float = 0.0) -> float:
    try:
        n = float(value)
    except (TypeError, ValueError):
        return default
    return n if n == n and n not in (float("inf"), float("-inf")) else default


def _today() -> str:
    return date.today().isoformat()


def _clean_date(raw: Any) -> str:
    """只認 YYYY-MM-DD。空的就用今天，格式不對就直接擋下來。"""
    text = str(raw or "").strip()
    if not text:
        return _today()
    try:
        return date.fromisoformat(text).isoformat()
    except ValueError as exc:
        raise TradeError("交易日期格式要是 YYYY-MM-DD") from exc


def _parse_allocations(payload: dict[str, Any], side: str) -> list[dict[str, Any]] | None:
    """跨批賣出：`lotAllocations: [{lotId, shares}, ...]`。買進不接受。"""
    raw = payload.get("lotAllocations")
    if raw is None:
        return None
    if side != "sell":
        raise TradeError("只有賣出可以用多批配置")
    if not isinstance(raw, list) or not raw:
        raise TradeError("請至少指定一批要賣的持有批次")

    seen: set[str] = set()
    cleaned: list[dict[str, Any]] = []
    for item in raw:
        if not isinstance(item, dict):
            raise TradeError("批次配置格式不正確")
        lot_id = str(item.get("lotId") or "").strip()
        shares = _num(item.get("shares"))
        if not lot_id:
            raise TradeError("每一批都要指定 lotId")
        if shares <= 0:
            raise TradeError("每一批賣出股數都要大於 0")
        if lot_id in seen:
            raise TradeError("同一批不可重複指定")
        seen.add(lot_id)
        cleaned.append({"lotId": lot_id, "shares": shares})
    return cleaned


def parse(payload: dict[str, Any]) -> dict[str, Any]:
    side = str(payload.get("side") or "").strip().lower()
    if side not in SIDES:
        raise TradeError("買賣別只能是 buy 或 sell")

    symbol = str(payload.get("symbol") or "").strip()
    if not symbol:
        raise TradeError("股票代碼不可空白")

    allocations = _parse_allocations(payload, side)
    if allocations is not None:
        shares = sum(a["shares"] for a in allocations)
    else:
        shares = _num(payload.get("shares"))
    if shares <= 0:
        raise TradeError("股數要大於 0")

    price = _num(payload.get("price"))
    if price <= 0:
        raise TradeError("成交價要大於 0")

    lot_id = str(payload.get("lotId") or "").strip()
    if allocations is not None and len(allocations) == 1:
        lot_id = allocations[0]["lotId"]

    return {
        "side": side,
        "symbol": symbol,
        "shares": shares,
        "price": price,
        "date": _clean_date(payload.get("date")),
        "broker": brokers.normalize(payload.get("broker")),
        "note": str(payload.get("note") or "").strip(),
        "lotId": lot_id,
        "lotAllocations": allocations,
        # 空字串 = 不調整現金；有值則必須是現有台幣帳戶 id
        "cashId": str(payload.get("cashId") or "").strip(),
        "name": str(payload.get("name") or "").strip(),
        "market": str(payload.get("market") or "TSE").strip().upper() or "TSE",
        # None 代表「請後端照費率算」，0 是使用者真的要填 0（例如券商優惠）
        "fee": None if payload.get("fee") in (None, "") else _num(payload.get("fee")),
        "tax": None if payload.get("tax") in (None, "") else _num(payload.get("tax")),
        # 定期定額只有買進；手續費照券商的定期定額費率（`fees.tw_dca_fee`）
        "dca": side == "buy" and bool(payload.get("dca")),
    }


def costs(
    parsed: dict[str, Any],
    profile: dict[str, Any] | None = None,
) -> dict[str, float]:
    """成交金額與費稅。使用者有填就用使用者的，沒填才照券商費率（`fees.profile()`）算。

    買進不收證交稅，所以 `tax` 恆為 0 —— 就算前端傳了值也一樣，這是法規不是偏好。
    """
    p = profile or fees.DEFAULT_PROFILE
    fee_discount, min_fee = p["twDiscount"], p["twMinFee"]
    amount = parsed["shares"] * parsed["price"]

    if parsed["side"] == "buy":
        if parsed["fee"] is not None:
            fee = parsed["fee"]
        elif parsed.get("dca"):
            fee = fees.tw_dca_fee(amount, p)
        else:
            fee = fees.buy_fee(amount, fee_discount, min_fee)
        fee = max(0.0, round(fee, 2))
        # 買進的 net 是「實際付出去多少」
        return {"amount": round(amount, 2), "fee": fee, "tax": 0.0, "net": round(amount + fee, 2)}

    auto = fees.sell_costs(amount, parsed["symbol"], fee_discount, min_fee)
    fee = max(0.0, round(auto["fee"] if parsed["fee"] is None else parsed["fee"], 2))
    tax = max(0.0, round(auto["tax"] if parsed["tax"] is None else parsed["tax"], 2))
    # 賣出的 net 是「實際拿回來多少」
    return {"amount": round(amount, 2), "fee": fee, "tax": tax, "net": round(amount - fee - tax, 2)}


def fee_broker(data: dict[str, Any], parsed: dict[str, Any]) -> str:
    """這筆交易照哪一家券商的費率算。表單有選券商就用它；賣出沒選時看賣的是哪家的
    批次（跨好幾家的話不猜，用預設費率）。買進沒選 = 預設費率。"""
    if parsed["broker"]:
        return parsed["broker"]
    if parsed["side"] != "sell":
        return ""
    stock = _find_stock(data, parsed["symbol"])
    if stock is None:
        return ""
    try:
        plan = _sell_plan(stock, parsed)
    except TradeError:
        return ""
    codes = {p["broker"] for p in plan}
    return codes.pop() if len(codes) == 1 else ""


def _fee_costs(
    data: dict[str, Any], parsed: dict[str, Any], fee_table: dict[str, Any] | None
) -> tuple[str, dict[str, float]]:
    broker = fee_broker(data, parsed)
    return broker, costs(parsed, fees.profile_for(fee_table, broker))


def _find_stock(data: dict[str, Any], symbol: str) -> dict[str, Any] | None:
    for s in data.get("stocks", []):
        if str(s.get("symbol")) == symbol:
            return s
    return None


# 美股、英股與加密貨幣（`portfolio.MARKET_US` / `MARKET_UK` / `MARKET_CRYPTO`）。這個檔案
# 在雲端容器裡不能 import portfolio（見 cloud/test_snapshot 的白名單），所以抄一份市場代碼。
FOREIGN_MARKETS = ("US", "UK", "CRYPTO")


def _reject_foreign(data: dict[str, Any], parsed: dict[str, Any]) -> None:
    """記帳只支援台股：費率、證交稅、台幣現金連動都是台股的。美股與加密貨幣以
    USD 計價，套這條路徑會把 USD 當台幣扣現金 —— 那些持股請直接編輯。"""
    stock = _find_stock(data, parsed["symbol"])
    market = str((stock or {}).get("market") or parsed["market"] or "TSE").strip().upper()
    if market in FOREIGN_MARKETS:
        raise TradeError("海外股與加密貨幣目前不支援記帳，請到持股頁直接編輯股數與成本")


def _find_cash(data: dict[str, Any], cash_id: str) -> dict[str, Any] | None:
    for c in data.get("cash") or []:
        if str(c.get("id") or "") == cash_id:
            return c
    return None


def _apply_cash_delta(
    data: dict[str, Any],
    cash_id: str,
    side: str,
    net: float,
) -> float:
    """調整現金帳戶。回傳 signed delta（買進為負、賣出為正）；無 cashId 回 0。

    驗證失敗 raise，且尚未改動 amount。
    """
    if not cash_id:
        return 0.0

    row = _find_cash(data, cash_id)
    if row is None:
        raise TradeError("找不到指定的現金帳戶")

    currency = str(row.get("currency") or "TWD").strip().upper() or "TWD"
    if currency != "TWD":
        raise TradeError("自動加減現金只支援台幣帳戶（成交淨額是台幣）")

    bal = _num(row.get("amount"))
    if side == "buy":
        if bal + 1e-9 < net:
            raise TradeError(
                f"現金不足：帳戶餘額 {bal:g} 元，這筆實付 {net:g} 元。"
                "請換帳戶、先加現金，或選「不調整現金」。"
            )
        row["amount"] = round(bal - net, 4)
        return round(-net, 4)

    row["amount"] = round(bal + net, 4)
    return round(net, 4)


def _pick_lot(stock: dict[str, Any], lot_id: str) -> dict[str, Any]:
    """賣出要扣的批次。沒指定時只有在「整檔就一批」才敢自己決定。"""
    lots = stock.get("lots") or []
    if not lots:
        raise TradeError(f'{stock.get("symbol")} 目前沒有任何持有批次')

    if lot_id:
        for lot in lots:
            if str(lot.get("id")) == lot_id:
                return lot
        raise TradeError("找不到指定的持有批次，可能已經被同步或編輯改掉了")

    if len(lots) == 1:
        return lots[0]
    raise TradeError("這檔有多筆持有批次，請指定要從哪一批賣出")


def _sell_plan(stock: dict[str, Any], parsed: dict[str, Any]) -> list[dict[str, Any]]:
    """賣出扣哪些批、各扣多少。每項含 lot 物件與 shares / basis。"""
    allocs = parsed.get("lotAllocations")
    if allocs:
        plan: list[dict[str, Any]] = []
        for a in allocs:
            lot = _pick_lot(stock, a["lotId"])
            plan.append(
                {
                    "lot": lot,
                    "lotId": str(lot.get("id") or a["lotId"]),
                    "shares": a["shares"],
                    "lotShares": _num(lot.get("shares")),
                    "basis": round(_num(lot.get("cost")), 4),
                    "broker": brokers.normalize(lot.get("broker")),
                }
            )
        return plan

    lot = _pick_lot(stock, parsed["lotId"])
    return [
        {
            "lot": lot,
            "lotId": str(lot.get("id") or ""),
            "shares": parsed["shares"],
            "lotShares": _num(lot.get("shares")),
            "basis": round(_num(lot.get("cost")), 4),
            "broker": brokers.normalize(lot.get("broker")),
        }
    ]


def _split_fee_tax(
    total_shares: float,
    total_fee: float,
    total_tax: float,
    parts: list[float],
) -> list[tuple[float, float]]:
    """依股數比例拆費稅；最後一批吃掉尾差，總和精確。"""
    if not parts:
        return []
    out: list[tuple[float, float]] = []
    rem_fee, rem_tax = total_fee, total_tax
    for i, sh in enumerate(parts):
        if i == len(parts) - 1:
            out.append((round(rem_fee, 2), round(rem_tax, 2)))
            break
        ratio = sh / total_shares if total_shares else 0.0
        fee_i = round(total_fee * ratio, 2)
        tax_i = round(total_tax * ratio, 2)
        rem_fee = round(rem_fee - fee_i, 2)
        rem_tax = round(rem_tax - tax_i, 2)
        out.append((fee_i, tax_i))
    return out


def preview_from_data(
    data: dict[str, Any],
    payload: dict[str, Any],
    fee_table: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """表單即時試算。**不寫入任何東西，也不改 data。**

    賣出時如果指定得出批次，順便把成本基礎與實現損益算出來。`fee_table` 是
    `fees.table()` 的費率表，None = 預設費率。
    """
    parsed = parse(payload)
    _reject_foreign(data, parsed)
    fee_code, c = _fee_costs(data, parsed, fee_table)

    out: dict[str, Any] = {
        "side": parsed["side"],
        "symbol": parsed["symbol"],
        "shares": parsed["shares"],
        "price": parsed["price"],
        **c,
        "isEtf": fees.is_etf(parsed["symbol"]),
        "dca": parsed["dca"],
        # 照哪一家的費率算的（空字串 = 預設費率），畫面上標出來免得以為算錯
        "feeBroker": fee_code,
        # 手續費佔成交金額的比率。小額交易會被最低收費吃掉，值得看見
        "feeRate": round(c["fee"] / c["amount"] * 100, 4) if c["amount"] else 0.0,
        "costBasis": None,
        "realized": None,
        "realizedPct": None,
        "lotShares": None,
        "warning": "",
    }

    if parsed["side"] != "sell":
        return out

    stock = _find_stock(data, parsed["symbol"])
    if stock is None:
        out["warning"] = f'持股裡沒有 {parsed["symbol"]}，無法賣出'
        return out

    try:
        plan = _sell_plan(stock, parsed)
    except TradeError as exc:
        out["warning"] = str(exc)
        return out

    cost_value = sum(p["shares"] * p["basis"] for p in plan)
    total_lot_shares = sum(p["lotShares"] for p in plan)
    # 加權平均成本（顯示用）；多批時 realized 用各批加總
    wavg = (cost_value / parsed["shares"]) if parsed["shares"] else 0.0
    out["lotShares"] = total_lot_shares if len(plan) == 1 else None
    out["costBasis"] = round(wavg, 4)
    out["realized"] = round(c["net"] - cost_value, 2)
    out["realizedPct"] = (
        round((c["net"] - cost_value) / cost_value * 100, 2) if cost_value else 0.0
    )
    out["lots"] = [
        {
            "lotId": p["lotId"],
            "shares": p["shares"],
            "lotShares": p["lotShares"],
            "costBasis": p["basis"],
        }
        for p in plan
    ]
    for p in plan:
        if p["shares"] > p["lotShares"] + 1e-6:
            out["warning"] = (
                f"其中一批只有 {p['lotShares']:g} 股，不夠賣 {p['shares']:g} 股"
            )
            break
    return out


def apply_to_data(
    data: dict[str, Any],
    payload: dict[str, Any],
    fee_table: dict[str, Any] | None,
    *,
    new_id: NewId,
) -> dict[str, Any]:
    """把一筆交易套用到 in-memory portfolio data，並回傳完整 trade row。

    會**就地**改動 `data["stocks"]`；若有 `cashId` 也改 `data["cash"]`。
    失敗時 raise `TradeError`，持股／現金驗證在寫入之前完成。

    跨批賣出時回傳 `trades` 陣列（每批一列流水），`trade` 為第一列（相容舊呼叫端）。
    """
    parsed = parse(payload)
    _reject_foreign(data, parsed)
    _, c = _fee_costs(data, parsed, fee_table)

    stock_id = ""
    lot_id = ""
    cost_basis: float | None = None
    realized: float | None = None
    lot_closed = False
    stock_removed = False
    lost_dividends = 0.0
    name = parsed["name"]
    broker = parsed["broker"]
    cash_id = parsed["cashId"]
    trade_rows: list[dict[str, Any]] = []

    # 先驗證現金（只讀檢查），通過後再動持股與餘額，避免半套用
    if cash_id:
        cash_row = _find_cash(data, cash_id)
        if cash_row is None:
            raise TradeError("找不到指定的現金帳戶")
        currency = str(cash_row.get("currency") or "TWD").strip().upper() or "TWD"
        if currency != "TWD":
            raise TradeError("自動加減現金只支援台幣帳戶（成交淨額是台幣）")
        if parsed["side"] == "buy":
            bal = _num(cash_row.get("amount"))
            if bal + 1e-9 < c["net"]:
                raise TradeError(
                    f"現金不足：帳戶餘額 {bal:g} 元，這筆實付 {c['net']:g} 元。"
                    "請換帳戶、先加現金，或選「不調整現金」。"
                )

    stocks: list[dict[str, Any]] = data.setdefault("stocks", [])
    stock = _find_stock(data, parsed["symbol"])
    ts = round(time.time())

    if parsed["side"] == "buy":
        lot = {
            "id": new_id("lot"),
            "shares": parsed["shares"],
            # 純成交價。手續費不進成本 —— 見模組開頭的不變條件 1
            "cost": parsed["price"],
            "broker": parsed["broker"],
            # 不要寫「日期 買進」—— 會出現在持股批次明細的券商名稱底下
            "note": "",
            "dca": parsed["dca"],
        }
        if stock is None:
            stock = {
                "id": new_id("stk"),
                "symbol": parsed["symbol"],
                "name": parsed["name"] or parsed["symbol"],
                "market": parsed["market"],
                "dividends": 0.0,
                "lots": [lot],
            }
            stocks.append(stock)
        else:
            stock.setdefault("lots", []).append(lot)
            if parsed["name"] and not stock.get("name"):
                stock["name"] = parsed["name"]
        stock_id = str(stock.get("id") or "")
        lot_id = lot["id"]
        name = parsed["name"] or str(stock.get("name") or "")
        trade_rows.append(
            {
                "id": new_id("trd"),
                "ts": ts,
                "date": parsed["date"],
                "side": "buy",
                "symbol": parsed["symbol"],
                "name": name or parsed["symbol"],
                "shares": parsed["shares"],
                "price": parsed["price"],
                "amount": c["amount"],
                "fee": c["fee"],
                "tax": c["tax"],
                "net": c["net"],
                "broker": broker,
                "note": parsed["note"],
                "stockId": stock_id,
                "lotId": lot_id,
                "cashId": cash_id,
                "costBasis": None,
                "realized": None,
                "dca": parsed["dca"],
            }
        )
    else:
        # ── 賣出（可跨批）────────────────────────────────────────────
        if stock is None:
            raise TradeError(f'持股裡沒有 {parsed["symbol"]}，無法賣出')

        plan = _sell_plan(stock, parsed)
        for p in plan:
            if p["shares"] > p["lotShares"] + 1e-6:
                raise TradeError(
                    f'這批只有 {p["lotShares"]:g} 股，不夠賣 {p["shares"]:g} 股。'
                )

        stock_id = str(stock.get("id") or "")
        name = parsed["name"] or str(stock.get("name") or "")
        fee_tax_parts = _split_fee_tax(
            parsed["shares"],
            c["fee"],
            c["tax"],
            [p["shares"] for p in plan],
        )

        for i, p in enumerate(plan):
            lot = p["lot"]
            sh = p["shares"]
            fee_i, tax_i = fee_tax_parts[i]
            amount_i = round(sh * parsed["price"], 2)
            net_i = round(amount_i - fee_i - tax_i, 2)
            basis = p["basis"]
            lot_broker = parsed["broker"] or p["broker"]
            realized_i = round(net_i - sh * basis, 2)

            remaining = round(p["lotShares"] - sh, 6)
            if remaining <= 1e-6:
                stock["lots"] = [x for x in (stock.get("lots") or []) if x is not lot]
                lot_closed = True
            else:
                lot["shares"] = remaining

            trade_rows.append(
                {
                    "id": new_id("trd"),
                    "ts": ts,
                    "date": parsed["date"],
                    "side": "sell",
                    "symbol": parsed["symbol"],
                    "name": name or parsed["symbol"],
                    "shares": sh,
                    "price": parsed["price"],
                    "amount": amount_i,
                    "fee": fee_i,
                    "tax": tax_i,
                    "net": net_i,
                    "broker": lot_broker,
                    "note": parsed["note"],
                    "stockId": stock_id,
                    "lotId": p["lotId"],
                    "cashId": cash_id,
                    "costBasis": basis,
                    "realized": realized_i,
                    "dca": False,
                }
            )

        if not (stock.get("lots") or []):
            # 整檔清空 → 連股票一起移除，跟 sync.py 的移除路徑一致。
            stock_removed = True
            lost_dividends = _num(stock.get("dividends"))
            data["stocks"] = [s for s in stocks if s is not stock]

        # 相容：主 trade 用第一列；總損益用合計
        lot_id = trade_rows[0]["lotId"] if trade_rows else ""
        broker = trade_rows[0]["broker"] if trade_rows else broker
        if len(trade_rows) == 1:
            cost_basis = trade_rows[0]["costBasis"]
            realized = trade_rows[0]["realized"]
        else:
            cost_value = sum(p["shares"] * p["basis"] for p in plan)
            cost_basis = round(cost_value / parsed["shares"], 4) if parsed["shares"] else 0.0
            realized = round(c["net"] - cost_value, 2)

    cash_delta = _apply_cash_delta(data, cash_id, parsed["side"], c["net"])

    trade = trade_rows[0]
    return {
        "trade": trade,
        "trades": trade_rows,
        "lotClosed": lot_closed,
        "stockRemoved": stock_removed,
        "lostDividends": lost_dividends,
        "cashDelta": cash_delta,
    }


def reverse_trade(data: dict[str, Any], trade: dict[str, Any]) -> None:
    """把一筆**已寫下的**交易對持倉／現金的影響反轉。

    用於編輯：先 reverse 舊筆再 apply 新筆。無法安全反轉時 raise，且應在
    呼叫端用 deepcopy 保護（本函式在驗證通過後才開始改 data）。

    刪除紀錄**不**走這裡 —— 刪除刻意不還原。
    """
    side = str(trade.get("side") or "").strip().lower()
    if side not in SIDES:
        raise TradeError("這筆紀錄的買賣別無法辨識，不能安全反轉")

    symbol = str(trade.get("symbol") or "").strip()
    shares = _num(trade.get("shares"))
    net = _num(trade.get("net"))
    lot_id = str(trade.get("lotId") or "")
    stock_id = str(trade.get("stockId") or "")
    cash_id = str(trade.get("cashId") or "")
    name = str(trade.get("name") or symbol)
    broker = brokers.normalize(trade.get("broker"))
    cost_basis = trade.get("costBasis")
    basis = _num(cost_basis if cost_basis is not None else trade.get("price"))

    if shares <= 0:
        raise TradeError("這筆紀錄的股數異常，不能安全反轉")

    # 反轉賣出要從現金扣回 net：先確認夠不夠，避免持股已還原、現金卻失敗
    if side == "sell" and cash_id:
        crow = _find_cash(data, cash_id)
        if crow is None:
            raise TradeError("反轉失敗：當初連動的現金帳戶已不存在")
        currency = str(crow.get("currency") or "TWD").strip().upper() or "TWD"
        if currency != "TWD":
            raise TradeError("反轉失敗：連動的現金帳戶不是台幣")
        if _num(crow.get("amount")) + 1e-9 < net:
            raise TradeError(
                f"反轉失敗：現金帳戶餘額不足以扣回當初實收 {net:g} 元。"
                "請先調現金再編輯。"
            )

    stocks: list[dict[str, Any]] = data.setdefault("stocks", [])

    if side == "buy":
        # 反轉買進 = 拿掉當初加的那批股
        stock = None
        if stock_id:
            stock = next((s for s in stocks if str(s.get("id")) == stock_id), None)
        if stock is None:
            stock = _find_stock(data, symbol)
        if stock is None:
            raise TradeError(
                f"反轉失敗：持股裡已找不到 {symbol}（可能已被同步或手動移除）。"
                "請改持股後再編輯，或刪除紀錄後重記。"
            )

        lot = None
        if lot_id:
            lot = next(
                (x for x in (stock.get("lots") or []) if str(x.get("id")) == lot_id),
                None,
            )
        if lot is None and len(stock.get("lots") or []) == 1:
            lot = stock["lots"][0]
        if lot is None:
            raise TradeError(
                "反轉失敗：找不到當初買進的批次（可能已被同步收合）。"
                "請改持股後再編輯，或刪除紀錄後重記。"
            )

        lot_shares = _num(lot.get("shares"))
        if lot_shares + 1e-6 < shares:
            raise TradeError(
                f"反轉失敗：該批現在只有 {lot_shares:g} 股，少於紀錄的 {shares:g} 股"
                "（之後可能又賣過）。請先手動調持股。"
            )

        remaining = round(lot_shares - shares, 6)
        if remaining <= 1e-6:
            stock["lots"] = [x for x in (stock.get("lots") or []) if x is not lot]
        else:
            lot["shares"] = remaining

        if not (stock.get("lots") or []):
            data["stocks"] = [s for s in stocks if s is not stock]

        # 反轉買進的扣款 = 把 net 加回現金
        if cash_id:
            _apply_cash_delta(data, cash_id, "sell", net)
        return

    # ── 反轉賣出 = 把股加回去 ────────────────────────────────────────
    stock = None
    if stock_id:
        stock = next((s for s in stocks if str(s.get("id")) == stock_id), None)
    if stock is None:
        stock = _find_stock(data, symbol)

    if stock is None:
        # 當初賣光整檔；用紀錄重建
        stock = {
            "id": stock_id or f"stk-{symbol}",
            "symbol": symbol,
            "name": name,
            "market": "TSE",
            "dividends": 0.0,
            "lots": [],
        }
        stocks.append(stock)

    lot = None
    if lot_id:
        lot = next(
            (x for x in (stock.get("lots") or []) if str(x.get("id")) == lot_id),
            None,
        )
    if lot is None:
        lot = {
            "id": lot_id or f"lot-rev-{symbol}",
            "shares": shares,
            "cost": basis if basis > 0 else _num(trade.get("price")),
            "broker": broker,
            "note": f'反轉還原 {trade.get("date") or ""} 賣出'.strip(),
        }
        stock.setdefault("lots", []).append(lot)
    else:
        lot["shares"] = round(_num(lot.get("shares")) + shares, 6)

    # 反轉賣出的入帳 = 從現金扣回 net
    if cash_id:
        _apply_cash_delta(data, cash_id, "buy", net)


def replace_trade(
    data: dict[str, Any],
    existing: dict[str, Any],
    payload: dict[str, Any],
    fee_table: dict[str, Any] | None,
    *,
    new_id: NewId,
) -> dict[str, Any]:
    """編輯：反轉舊筆 → 套用新筆；新 trade 列沿用舊 id。"""
    if not existing.get("id"):
        raise TradeError("找不到要編輯的交易紀錄")

    reverse_trade(data, existing)
    outcome = apply_to_data(data, payload, fee_table, new_id=new_id)
    # 保持同一筆流水帳 id；ts 更新為這次修改時間
    outcome["trade"]["id"] = str(existing["id"])
    return outcome


# --------------------------------------------------------------------------
# 讀取輔助
# --------------------------------------------------------------------------


def _sell_cost(row: dict[str, Any]) -> float | None:
    """賣出部位的成本金額 = 股數 × 批次成本價。缺欄位則無法算報酬率。"""
    basis = row.get("costBasis")
    if not isinstance(basis, (int, float)):
        return None
    shares = _num(row.get("shares"))
    if shares <= 0 or float(basis) < 0:
        return None
    return shares * float(basis)


def summarize(rows: list[dict[str, Any]], *, year: str | None = None) -> dict[str, Any]:
    this_year = year if year is not None else str(date.today().year)
    realized = 0.0
    realized_ytd = 0.0
    # 報酬率分母：有 costBasis 的賣出成本合計；分子只用同一批賣出的 realized
    cost_total = 0.0
    cost_ytd = 0.0
    realized_for_pct = 0.0
    realized_ytd_for_pct = 0.0
    buy_amount = 0.0
    sell_amount = 0.0
    fee_total = 0.0
    tax_total = 0.0
    buys = 0
    sells = 0

    for r in rows:
        fee_total += _num(r.get("fee"))
        tax_total += _num(r.get("tax"))
        if r.get("side") == "buy":
            buys += 1
            buy_amount += _num(r.get("amount"))
            continue
        sells += 1
        sell_amount += _num(r.get("amount"))
        if not isinstance(r.get("realized"), (int, float)):
            continue
        pl = float(r["realized"])
        realized += pl
        in_ytd = str(r.get("date", "")).startswith(this_year)
        if in_ytd:
            realized_ytd += pl

        cost = _sell_cost(r)
        if cost is not None and cost > 0:
            cost_total += cost
            realized_for_pct += pl
            if in_ytd:
                cost_ytd += cost
                realized_ytd_for_pct += pl

    def _pct(num: float, den: float) -> float | None:
        if den <= 0:
            return None
        return round(num / den * 100, 2)

    return {
        "count": len(rows),
        "buys": buys,
        "sells": sells,
        "buyAmount": round(buy_amount, 2),
        "sellAmount": round(sell_amount, 2),
        "feeTotal": round(fee_total, 2),
        "taxTotal": round(tax_total, 2),
        # 已實現損益已扣掉賣出的費稅，但**沒有**扣當初買進的手續費 ——
        # 成本基礎是純成交價，買進手續費另計在 feeTotal 裡
        "realized": round(realized, 2),
        "realizedYtd": round(realized_ytd, 2),
        # 總報酬% = 已實現 / 賣出部位成本合計（有 costBasis 的列）
        "realizedCost": round(cost_total, 2),
        "realizedPct": _pct(realized_for_pct, cost_total),
        "realizedYtdCost": round(cost_ytd, 2),
        "realizedYtdPct": _pct(realized_ytd_for_pct, cost_ytd),
        "year": this_year,
    }


def filter_sort_trades(
    rows: list[dict[str, Any]],
    limit: int = 0,
    symbol: str = "",
) -> list[dict[str, Any]]:
    """篩選（可選 symbol）並依日期／ts 新到舊排序；limit>0 時截斷。"""
    out = list(rows)
    if symbol:
        want = symbol.strip()
        out = [r for r in out if str(r.get("symbol")) == want]

    # 同一天可能記好幾筆，次要鍵用 ts 才不會在同日之間亂跳
    out.sort(key=lambda r: (str(r.get("date") or ""), _num(r.get("ts"))), reverse=True)

    if limit and limit > 0:
        out = out[:limit]
    return out
