"""交易紀錄：手動輸入的買進與賣出，同時把持倉扣加回去。

以 JSONL 追加寫入（`data/trades.jsonl`），每行一筆。紀錄本身是不可變的流水帳，
要修正就刪掉重記 —— 就地編輯一筆已經套用到持倉的紀錄，等於要反推它當初做了
什麼，那個路徑幾乎不可能維持正確。

**這個模組是唯一會因為交易而改動 `portfolio.json` 的地方**，而且一律走
`portfolio.mutate()`，跟持股 CRUD 共用同一把鎖與同一套備份。

純規則（parse / costs / apply / preview / summarize）在 `trade_logic.py`，
這裡只負責檔案 I/O 與 `portfolio` 適配，方便雲端共用同一套邏輯。

三條不變條件：

1. **lot.cost 存純成交價，不含手續費。** 券商回報的 `avgCost` 也是不含費的，
   兩邊要同一個定義，否則每記一筆買進、下次同步就會被判成 `update` 而被券商的
   數字蓋回去。手續費另外記在交易紀錄的 `fee` 欄位，不進成本。
2. **賣出一定指定 lot。** 減碼是從某一批扣，不是從一個總池扣。攤到多批會讓
   `lot.broker` 的分佈跟券商實際庫存對不上，下次同步就是一團亂。整檔只有一批
   時前端會自動帶入，其他情況必須明講。
3. **刪除紀錄不還原持倉。** 見 `delete()` 的說明。

`portfolio.py` 不 import 這裡 —— 依賴是單向的。雲端共用的是 `trade_logic.py`
（與 `portfolio` / `fees` / `brokers`），不是本模組的 JSONL 與 `portfolio.mutate` 適配層。
"""

from __future__ import annotations

import json
import threading
from typing import Any

import portfolio
import trade_logic
from trade_logic import TradeError  # re-export for main.py / tests

DATA_PATH = portfolio.resolve_data_dir() / "trades.jsonl"

SIDES = trade_logic.SIDES

_lock = threading.RLock()

__all__ = [
    "TradeError",
    "DATA_PATH",
    "SIDES",
    "preview",
    "record",
    "delete",
    "load",
    "replace_all",
]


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


def replace_all(rows: list[dict[str, Any]]) -> None:
    """整份覆寫交易紀錄（雲端 SoT pull 用）。

    不是追加：雲端回傳的列表就是完整真相，本機 jsonl 只是快取。
    """
    if not isinstance(rows, list):
        raise TradeError("trades 必須是陣列")
    cleaned: list[dict[str, Any]] = []
    for row in rows:
        if isinstance(row, dict) and row.get("id"):
            cleaned.append(row)
    with _lock:
        _rewrite_locked(cleaned)


# --------------------------------------------------------------------------
# 試算 / 寫入（適配 trade_logic）
# --------------------------------------------------------------------------


def preview(
    payload: dict[str, Any],
    fee_discount: float = 1.0,
    min_fee: float = 20.0,
) -> dict[str, Any]:
    """表單即時試算。**不寫入任何東西。**"""
    return trade_logic.preview_from_data(portfolio.load(), payload, fee_discount, min_fee)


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
    # 先 parse：格式錯誤不要進 mutate（否則會無謂 save + 備份輪替）
    trade_logic.parse(payload)

    # mutate 的 callback 不能丟回傳值；失敗用 list 帶出，成功用 box 帶出結果
    error: list[str] = []
    box: list[dict[str, Any]] = []

    def apply(data: dict[str, Any]) -> None:
        try:
            box.append(
                trade_logic.apply_to_data(
                    data,
                    payload,
                    fee_discount,
                    min_fee,
                    new_id=portfolio.new_id,
                )
            )
        except trade_logic.TradeError as exc:
            error.append(str(exc))

    portfolio.mutate(apply)
    if error:
        raise TradeError(error[0])
    if not box:
        raise TradeError("無法套用這筆交易")

    outcome = box[0]
    rows = list(outcome.get("trades") or [outcome["trade"]])

    with _lock:
        for row in rows:
            _append_locked(row)

    return {
        "trade": rows[0],
        "trades": rows,
        "lotClosed": outcome["lotClosed"],
        "stockRemoved": outcome["stockRemoved"],
        "lostDividends": outcome["lostDividends"],
        "cashDelta": outcome.get("cashDelta") or 0,
    }


def update(
    trade_id: str,
    payload: dict[str, Any],
    fee_discount: float = 1.0,
    min_fee: float = 20.0,
) -> dict[str, Any]:
    """編輯一筆：反轉舊影響 → 套用新內容 → 覆寫同一 id 的 JSONL 列。

    無法安全反轉時 raise，持倉維持原狀（mutate 內失敗會… 實際上 mutate 仍會
    save 若 callback 不 raise 到外層。我們在 callback 內 raise TradeError 會被
    吃掉嗎？下面用 error list 與 box，與 record 相同，失敗時 mutate 仍 save
    未改 data——前提是 reverse/apply 在 raise 前不改、或 raise 前已改。

    reverse_trade 在驗證通過後才改 data；若 reverse 成功、apply 失敗，data 已
    被 reverse。為避免半套用，在 callback 裡用 deepcopy 工作，成功才寫回。
    """
    trade_logic.parse(payload)

    with _lock:
        rows = _read_lines()
        existing = next((r for r in rows if str(r.get("id")) == str(trade_id)), None)
        if existing is None:
            raise TradeError("找不到這筆交易紀錄")

    error: list[str] = []
    box: list[dict[str, Any]] = []

    def apply(data: dict[str, Any]) -> None:
        try:
            # 在複本上做 reverse+apply，成功才寫回，避免 apply 失敗留下已反轉狀態
            import copy

            draft = copy.deepcopy(data)
            outcome = trade_logic.replace_trade(
                draft,
                existing,
                payload,
                fee_discount,
                min_fee,
                new_id=portfolio.new_id,
            )
            data["stocks"] = draft.get("stocks") or []
            data["cash"] = draft.get("cash") or []
            if "targets" in draft:
                data["targets"] = draft["targets"]
            box.append(outcome)
        except trade_logic.TradeError as exc:
            error.append(str(exc))

    portfolio.mutate(apply)
    if error:
        raise TradeError(error[0])
    if not box:
        raise TradeError("無法更新這筆交易")

    outcome = box[0]
    new_row = outcome["trade"]

    with _lock:
        rows = _read_lines()
        found = False
        for i, r in enumerate(rows):
            if str(r.get("id")) == str(trade_id):
                rows[i] = new_row
                found = True
                break
        if not found:
            # 持倉已改、紀錄不見了：追加，避免 silently 丟
            rows.append(new_row)
        _rewrite_locked(rows)

    return {
        "trade": new_row,
        "lotClosed": outcome["lotClosed"],
        "stockRemoved": outcome["stockRemoved"],
        "lostDividends": outcome["lostDividends"],
        "cashDelta": outcome.get("cashDelta") or 0,
    }


def delete(trade_id: str) -> dict[str, Any]:
    """刪掉一筆紀錄。**持倉與現金都不會跟著還原。**

    刻意不做自動還原：紀錄寫下之後，那批 lot 可能已經被券商同步收合、被手動
    編輯過、甚至整檔被移除了；連動過的現金也可能已被別筆調整。「反向套用」在
    那些情況下要嘛失敗、要嘛安靜地把數字改錯。這個 App 寧可讓使用者自己去
    持股／現金頁改一行，也不要多一條會在無人察覺時製造錯誤數字的路徑。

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


def load(limit: int = 0, symbol: str = "") -> dict[str, Any]:
    """交易紀錄，新的在前。`summary` 一律是**篩選後**那批的統計。"""
    with _lock:
        rows = _read_lines()

    # summary 要在 limit 截斷前算（篩選後、全部符合條件的統計）
    filtered = trade_logic.filter_sort_trades(rows, limit=0, symbol=symbol)
    summary = trade_logic.summarize(filtered)
    if limit and limit > 0:
        filtered = filtered[:limit]

    return {"trades": filtered, "summary": summary}
