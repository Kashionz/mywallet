"""交易紀錄：手動輸入的買進與賣出，同時把持倉扣加回去。

以 JSONL 追加寫入（`data/trades.jsonl`），每行一筆。紀錄本身是不可變的流水帳，
要修正就刪掉重記 —— 就地編輯一筆已經套用到持倉的紀錄，等於要反推它當初做了
什麼，那個路徑幾乎不可能維持正確。

**這個模組是唯一會因為交易而改動 `portfolio.json` 的地方**，而且一律走
`portfolio.mutate()`，跟持股 CRUD 共用同一把鎖與同一套備份。

三條不變條件：

1. **lot.cost 存純成交價，不含手續費。** 券商回報的 `avgCost` 也是不含費的，
   兩邊要同一個定義，否則每記一筆買進、下次同步就會被判成 `update` 而被券商的
   數字蓋回去。手續費另外記在交易紀錄的 `fee` 欄位，不進成本。
2. **賣出一定指定 lot。** 減碼是從某一批扣，不是從一個總池扣。攤到多批會讓
   `lot.broker` 的分佈跟券商實際庫存對不上，下次同步就是一團亂。整檔只有一批
   時前端會自動帶入，其他情況必須明講。
3. **刪除紀錄不還原持倉。** 見 `delete()` 的說明。

`portfolio.py` 不 import 這裡 —— 依賴是單向的。那個檔案會被複製進雲端容器，
而雲端沒有 trades.py（也沒有交易紀錄這回事）。
"""

from __future__ import annotations

import json
import threading
import time
from datetime import date
from pathlib import Path
from typing import Any

import brokers
import fees
import portfolio

BASE_DIR = Path(__file__).resolve().parent
DATA_PATH = BASE_DIR / "data" / "trades.jsonl"

SIDES = ("buy", "sell")

_lock = threading.RLock()


class TradeError(ValueError):
    """使用者輸入或持倉狀態的問題。端點會轉成 400，訊息直接給使用者看。"""


# --------------------------------------------------------------------------
# 儲存
# --------------------------------------------------------------------------


def _read_lines() -> list[dict[str, Any]]:
    if not DATA_PATH.exists():
        return []
    rows: list[dict[str, Any]] = []
    try:
        with DATA_PATH.open("r", encoding="utf-8") as fh:
            for line in fh:
                line = line.strip()
                if not line:
                    continue
                try:
                    row = json.loads(line)
                except json.JSONDecodeError:
                    continue  # 壞行跳過，不要讓整份紀錄掛掉
                if isinstance(row, dict) and row.get("id"):
                    rows.append(row)
    except OSError:
        return []
    return rows


def _append_locked(row: dict[str, Any]) -> None:
    DATA_PATH.parent.mkdir(parents=True, exist_ok=True)
    with DATA_PATH.open("a", encoding="utf-8") as fh:
        fh.write(json.dumps(row, ensure_ascii=False) + "\n")


def _rewrite_locked(rows: list[dict[str, Any]]) -> None:
    tmp = DATA_PATH.with_suffix(".jsonl.tmp")
    tmp.parent.mkdir(parents=True, exist_ok=True)
    with tmp.open("w", encoding="utf-8") as fh:
        for row in rows:
            fh.write(json.dumps(row, ensure_ascii=False) + "\n")
    tmp.replace(DATA_PATH)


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


def _parse(payload: dict[str, Any]) -> dict[str, Any]:
    side = str(payload.get("side") or "").strip().lower()
    if side not in SIDES:
        raise TradeError("買賣別只能是 buy 或 sell")

    symbol = str(payload.get("symbol") or "").strip()
    if not symbol:
        raise TradeError("股票代碼不可空白")

    shares = _num(payload.get("shares"))
    if shares <= 0:
        raise TradeError("股數要大於 0")

    price = _num(payload.get("price"))
    if price <= 0:
        raise TradeError("成交價要大於 0")

    return {
        "side": side,
        "symbol": symbol,
        "shares": shares,
        "price": price,
        "date": _clean_date(payload.get("date")),
        "broker": brokers.normalize(payload.get("broker")),
        "note": str(payload.get("note") or "").strip(),
        "lotId": str(payload.get("lotId") or "").strip(),
        "name": str(payload.get("name") or "").strip(),
        "market": str(payload.get("market") or "TSE").strip().upper() or "TSE",
        # None 代表「請後端照費率算」，0 是使用者真的要填 0（例如券商優惠）
        "fee": None if payload.get("fee") in (None, "") else _num(payload.get("fee")),
        "tax": None if payload.get("tax") in (None, "") else _num(payload.get("tax")),
    }


def _costs(
    parsed: dict[str, Any],
    fee_discount: float,
    min_fee: float,
) -> dict[str, float]:
    """成交金額與費稅。使用者有填就用使用者的，沒填才照費率算。

    買進不收證交稅，所以 `tax` 恆為 0 —— 就算前端傳了值也一樣，這是法規不是偏好。
    """
    amount = parsed["shares"] * parsed["price"]

    if parsed["side"] == "buy":
        fee = fees.buy_fee(amount, fee_discount, min_fee) if parsed["fee"] is None else parsed["fee"]
        fee = max(0.0, round(fee, 2))
        # 買進的 net 是「實際付出去多少」
        return {"amount": round(amount, 2), "fee": fee, "tax": 0.0, "net": round(amount + fee, 2)}

    auto = fees.sell_costs(amount, parsed["symbol"], fee_discount, min_fee)
    fee = max(0.0, round(auto["fee"] if parsed["fee"] is None else parsed["fee"], 2))
    tax = max(0.0, round(auto["tax"] if parsed["tax"] is None else parsed["tax"], 2))
    # 賣出的 net 是「實際拿回來多少」
    return {"amount": round(amount, 2), "fee": fee, "tax": tax, "net": round(amount - fee - tax, 2)}


def _find_stock(data: dict[str, Any], symbol: str) -> dict[str, Any] | None:
    for s in data.get("stocks", []):
        if str(s.get("symbol")) == symbol:
            return s
    return None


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


def preview(
    payload: dict[str, Any],
    fee_discount: float = 1.0,
    min_fee: float = 20.0,
) -> dict[str, Any]:
    """表單即時試算。**不寫入任何東西。**

    賣出時如果指定得出批次，順便把成本基礎與實現損益算出來 —— 使用者在按下
    儲存之前就該看到「這筆會實現多少損益」。
    """
    parsed = _parse(payload)
    costs = _costs(parsed, fee_discount, min_fee)

    out: dict[str, Any] = {
        "side": parsed["side"],
        "symbol": parsed["symbol"],
        "shares": parsed["shares"],
        "price": parsed["price"],
        **costs,
        "isEtf": fees.is_etf(parsed["symbol"]),
        # 手續費佔成交金額的比率。小額交易會被 20 元最低收費吃掉，值得看見
        "feeRate": round(costs["fee"] / costs["amount"] * 100, 4) if costs["amount"] else 0.0,
        "costBasis": None,
        "realized": None,
        "realizedPct": None,
        "lotShares": None,
        "warning": "",
    }

    if parsed["side"] != "sell":
        return out

    data = portfolio.load()
    stock = _find_stock(data, parsed["symbol"])
    if stock is None:
        out["warning"] = f'持股裡沒有 {parsed["symbol"]}，無法賣出'
        return out

    try:
        lot = _pick_lot(stock, parsed["lotId"])
    except TradeError as exc:
        out["warning"] = str(exc)
        return out

    lot_shares = _num(lot.get("shares"))
    basis = _num(lot.get("cost"))
    cost_value = parsed["shares"] * basis
    out["lotShares"] = lot_shares
    out["costBasis"] = round(basis, 4)
    out["realized"] = round(costs["net"] - cost_value, 2)
    out["realizedPct"] = round((costs["net"] - cost_value) / cost_value * 100, 2) if cost_value else 0.0
    if parsed["shares"] > lot_shares:
        out["warning"] = f"這批只有 {lot_shares:g} 股，不夠賣 {parsed['shares']:g} 股"
    return out


# --------------------------------------------------------------------------
# 寫入
# --------------------------------------------------------------------------


def record(
    payload: dict[str, Any],
    fee_discount: float = 1.0,
    min_fee: float = 20.0,
) -> dict[str, Any]:
    """記一筆交易，並把持倉一起改掉。

    持倉的改動與紀錄的寫入不是同一個原子操作（一個是 JSON、一個是 JSONL），
    順序刻意是**先改持倉、成功了才寫紀錄**：兩者若不同步，寧可少一行紀錄也不要
    多一行對不上任何持倉變化的紀錄 —— 前者看得出來（持股數字對了但清單少一筆），
    後者會讓已實現損益永遠多算。
    """
    parsed = _parse(payload)
    costs = _costs(parsed, fee_discount, min_fee)

    result: dict[str, Any] = {
        "stockId": "",
        "lotId": "",
        "costBasis": None,
        "realized": None,
        "lotClosed": False,
        "stockRemoved": False,
        "lostDividends": 0.0,
        # 名稱與券商在賣出時通常不用填，從持股與那批 lot 補回來 ——
        # 紀錄是流水帳，事後持股被刪掉了也要還看得出賣的是什麼
        "name": parsed["name"],
        "broker": parsed["broker"],
    }
    # mutate 的 callback 不能丟回傳值，用這個 dict 帶出來
    error: list[str] = []

    def apply(data: dict[str, Any]) -> None:
        stocks: list[dict[str, Any]] = data.setdefault("stocks", [])
        stock = _find_stock(data, parsed["symbol"])

        if parsed["side"] == "buy":
            lot = {
                "id": portfolio.new_id("lot"),
                "shares": parsed["shares"],
                # 純成交價。手續費不進成本 —— 見模組開頭的不變條件 1
                "cost": parsed["price"],
                "broker": parsed["broker"],
                "note": f'{parsed["date"]} 買進',
            }
            if stock is None:
                stock = {
                    "id": portfolio.new_id("stk"),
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
            result["stockId"] = str(stock.get("id") or "")
            result["lotId"] = lot["id"]
            result["name"] = parsed["name"] or str(stock.get("name") or "")
            return

        # ── 賣出 ──────────────────────────────────────────────────────
        if stock is None:
            error.append(f'持股裡沒有 {parsed["symbol"]}，無法賣出')
            return

        try:
            lot = _pick_lot(stock, parsed["lotId"])
        except TradeError as exc:
            error.append(str(exc))
            return

        lot_shares = _num(lot.get("shares"))
        if parsed["shares"] > lot_shares + 1e-6:
            error.append(
                f'這批只有 {lot_shares:g} 股，不夠賣 {parsed["shares"]:g} 股。'
                "要跨批賣出請分開記錄。"
            )
            return

        basis = _num(lot.get("cost"))
        result["stockId"] = str(stock.get("id") or "")
        result["lotId"] = str(lot.get("id") or "")
        result["name"] = parsed["name"] or str(stock.get("name") or "")
        result["broker"] = parsed["broker"] or brokers.normalize(lot.get("broker"))
        result["costBasis"] = round(basis, 4)
        result["realized"] = round(costs["net"] - parsed["shares"] * basis, 2)

        remaining = round(lot_shares - parsed["shares"], 6)
        if remaining <= 1e-6:
            # 這批賣光了就把它拿掉，留一筆 0 股的批次只會在同步時造成誤判
            stock["lots"] = [x for x in (stock.get("lots") or []) if x is not lot]
            result["lotClosed"] = True
        else:
            lot["shares"] = remaining

        if not (stock.get("lots") or []):
            # 整檔清空 → 連股票一起移除，跟 sync.py 的移除路徑一致。
            # 累計已領股利會跟著消失，所以要回報出去讓使用者知道。
            result["stockRemoved"] = True
            result["lostDividends"] = _num(stock.get("dividends"))
            data["stocks"] = [s for s in stocks if s is not stock]

    portfolio.mutate(apply)
    if error:
        raise TradeError(error[0])

    row: dict[str, Any] = {
        "id": portfolio.new_id("trd"),
        "ts": round(time.time()),
        "date": parsed["date"],
        "side": parsed["side"],
        "symbol": parsed["symbol"],
        "name": result["name"] or parsed["symbol"],
        "shares": parsed["shares"],
        "price": parsed["price"],
        "amount": costs["amount"],
        "fee": costs["fee"],
        "tax": costs["tax"],
        # 買進 = 實付、賣出 = 實收
        "net": costs["net"],
        "broker": result["broker"],
        "note": parsed["note"],
        "stockId": result["stockId"],
        "lotId": result["lotId"],
        "costBasis": result["costBasis"],
        "realized": result["realized"],
    }

    with _lock:
        _append_locked(row)

    return {
        "trade": row,
        "lotClosed": result["lotClosed"],
        "stockRemoved": result["stockRemoved"],
        "lostDividends": result["lostDividends"],
    }


def delete(trade_id: str) -> dict[str, Any]:
    """刪掉一筆紀錄。**持倉不會跟著還原。**

    刻意不做自動還原：紀錄寫下之後，那批 lot 可能已經被券商同步收合、被手動
    編輯過、甚至整檔被移除了，「反向套用」在那些情況下要嘛失敗、要嘛安靜地把
    股數改成錯的。這個 App 寧可讓使用者自己去持股頁改一行，也不要多一條會在
    無人察覺時製造錯誤數字的路徑。

    呼叫端有義務在確認對話框裡把這件事講出來。
    """
    with _lock:
        rows = _read_lines()
        keep = [r for r in rows if str(r.get("id")) != str(trade_id)]
        if len(keep) == len(rows):
            raise TradeError("找不到這筆交易紀錄")
        _rewrite_locked(keep)
    return {"ok": True, "removed": trade_id}


# --------------------------------------------------------------------------
# 讀取
# --------------------------------------------------------------------------


def _summarize(rows: list[dict[str, Any]]) -> dict[str, Any]:
    this_year = str(date.today().year)
    realized = 0.0
    realized_ytd = 0.0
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
        if isinstance(r.get("realized"), (int, float)):
            realized += float(r["realized"])
            if str(r.get("date", "")).startswith(this_year):
                realized_ytd += float(r["realized"])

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
        "year": this_year,
    }


def load(limit: int = 0, symbol: str = "") -> dict[str, Any]:
    """交易紀錄，新的在前。`summary` 一律是**篩選後**那批的統計。"""
    with _lock:
        rows = _read_lines()

    if symbol:
        want = symbol.strip()
        rows = [r for r in rows if str(r.get("symbol")) == want]

    # 同一天可能記好幾筆，次要鍵用 ts 才不會在同日之間亂跳
    rows.sort(key=lambda r: (str(r.get("date") or ""), _num(r.get("ts"))), reverse=True)

    summary = _summarize(rows)
    if limit and limit > 0:
        rows = rows[:limit]

    return {"trades": rows, "summary": summary}
