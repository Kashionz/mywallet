"""持倉資料的儲存與損益計算。"""

from __future__ import annotations

import json
import math
import os
import threading
import time
import uuid
from pathlib import Path
from typing import Any, Callable

import brokers
import fees

BASE_DIR = Path(__file__).resolve().parent


def resolve_data_dir() -> Path:
    """本機 JSON 資料根目錄。

    Tauri 殼層會設 `MYWALLET_DATA_DIR` 到平台正確的 Application Support
    （macOS 的 .app bundle 是唯讀的，不能往 bundle 裡寫）。
    未設定時（`start-backend` / 單元測試）沿用 `backend/data/`。

    這個函式只讀環境變數與標準庫 —— 雲端容器也 import 本檔，不能依賴本機模組。
    """
    env = (os.environ.get("MYWALLET_DATA_DIR") or "").strip()
    if env:
        return Path(env)
    return BASE_DIR / "data"


DATA_PATH = resolve_data_dir() / "portfolio.json"
BACKUP_DIR = resolve_data_dir() / "backups"
KEEP_BACKUPS = 20

EMPTY: dict[str, Any] = {
    "version": 1,
    "stocks": [],
    "cash": [],
    "liabilities": [],
    "targets": {"stock": 0, "cash": 0},
}

# 偏離目標多少（佔總資產的百分點）才提出調整建議
REBALANCE_BAND = 1.0

# --------------------------------------------------------------------------
# 市場 → 資產類別
# --------------------------------------------------------------------------
#
# 持股清單是同一份，靠 `market` 分成三個類別。台股的各個板別（上市、上櫃、興櫃…）
# 都是 `stock`；認不出來的市場也當台股 —— 舊資料只有台股，這樣才不會改變它們的算法。
#
# 美股與加密貨幣以 USD 計價（`lot.cost`、報價都是 USD），compute() 用匯率換成台幣。
# 加密貨幣的報價是對 USDT，這裡當成 USD。
#
# 英股（`UK`，倫敦證交所）跟美股同一個配置類別 `usStock`（畫面叫「海外股」），
# 只支援**美元計價的交易線**（例如 VALU，而不是英鎊線 VALL）：lot.cost 與報價都是
# USD。報價回來的幣別不是 USD 時 global_quotes 不給價，不會把英鎊當美元算。

MARKET_US = "US"
MARKET_UK = "UK"
MARKET_CRYPTO = "CRYPTO"

# 目標配置的類別，順序就是畫面上的順序。`stock` 沿用舊鍵名（= 台股），
# 舊的 {"stock", "cash"} 目標不必搬移。
CATEGORIES: tuple[tuple[str, str], ...] = (
    ("stock", "台股"),
    ("usStock", "海外股"),
    ("crypto", "加密貨幣"),
    ("cash", "現金"),
)
CATEGORY_LABELS = dict(CATEGORIES)
# 再平衡建議的股數精度：台股、美股整股；加密貨幣到小數六位
_HOLDING_DECIMALS = {"stock": 0, "usStock": 0, "crypto": 6}


def category_of(market: Any) -> str:
    """持股的資產類別：`stock`（台股）/ `usStock`（海外股：美股、英股）/ `crypto`。"""
    m = str(market or "").strip().upper()
    if m in (MARKET_US, MARKET_UK):
        return "usStock"
    if m == MARKET_CRYPTO:
        return "crypto"
    return "stock"


def is_tw_market(market: Any) -> bool:
    """台股（券商同步、集保對帳、記帳只認這一類）。"""
    return category_of(market) == "stock"


def quote_currency(market: Any) -> str:
    """報價與成本的幣別。"""
    return "TWD" if is_tw_market(market) else "USD"


def quote_key(symbol: Any, market: Any) -> str:
    """報價 dict 的鍵。台股就是代碼（跟既有的行情、雲端 market_state 相容）；
    美股與加密貨幣加上市場前綴，避免 `BTC`、`ETH` 之類跟另一個市場撞名。"""
    sym = str(symbol or "").strip()
    if is_tw_market(market):
        return sym
    return f"{str(market).strip().upper()}:{sym.upper()}"


def quote_is_etf(quote: dict[str, Any] | None) -> bool | None:
    """海外股報價的 Yahoo `instrumentType`：ETF → True、其他 → False；沒有報價或
    沒有這一欄 → None（不知道）。"""
    if not quote:
        return None
    kind = str(quote.get("instrumentType") or "").strip().upper()
    return (kind == "ETF") if kind else None


def _priced_lots(lots: list[dict[str, Any]]) -> list[dict[str, Any]]:
    return [l for l in lots if float(l.get("shares") or 0) > 0]


def _broker_groups(lots: list[dict[str, Any]]) -> dict[str, float]:
    """依券商加總股數（未標記的歸到空字串）。全部賣出時每家券商各算一筆。"""
    out: dict[str, float] = {}
    for l in _priced_lots(lots):
        code = brokers.normalize(l.get("broker"))
        out[code] = out.get(code, 0.0) + float(l.get("shares") or 0)
    return out


def buy_fee_native(
    market: Any,
    lots: list[dict[str, Any]],
    etf: bool | None,
    fee_table: dict[str, Any] | None = None,
) -> float:
    """持股成本裡的買進手續費（原幣），每一批照它的券商費率算、每批當一筆。
    英股照費率；美股 ETF 有均一價就用均一價（不知道是不是 ETF 時以個股估）；
    標了定期定額（`lot.dca`）的美股批次照定期定額費率。
    台股與加密貨幣的成本不含手續費。"""
    m = str(market or "").strip().upper()
    if m not in (MARKET_UK, MARKET_US):
        return 0.0
    total = 0.0
    for l in _priced_lots(lots):
        amount = float(l.get("shares") or 0) * float(l.get("cost") or 0)
        p = fees.profile_for(fee_table, brokers.normalize(l.get("broker")))
        if m == MARKET_UK:
            total += fees.uk_fee(amount, p["ukRate"], p["ukMinFee"])
        elif l.get("dca"):
            total += fees.us_dca_fee(amount, bool(etf), p)
        else:
            total += fees.us_trade_fee(amount, bool(etf), p["usRate"], p["usEtfFee"], p["usMinFee"])
    return total


def fee_note(
    market: Any,
    etf: bool | None,
    fee_table: dict[str, Any] | None = None,
    lots: list[dict[str, Any]] | None = None,
) -> str | None:
    """手續費的說明（畫面上接在「手續費 · 」後面）。台股與加密貨幣是 None。
    持股跨好幾家券商、說明又不一樣時回「依券商費率」。"""
    m = str(market or "").strip().upper()
    if m not in (MARKET_UK, MARKET_US):
        return None
    # (券商, 是否定期定額)；英股沒有定期定額
    kinds = sorted(
        {
            (brokers.normalize(l.get("broker")), m == MARKET_US and bool(l.get("dca")))
            for l in _priced_lots(lots or [])
        }
    ) or [("", False)]
    notes = set()
    for code, dca in kinds:
        p = fees.profile_for(fee_table, code)
        if m == MARKET_UK:
            notes.add(fees.uk_fee_note(p))
        else:
            notes.add(fees.us_dca_note(p, etf) if dca else fees.us_fee_note(p, etf))
    return notes.pop() if len(notes) == 1 else "依券商費率"


def sell_costs_twd(
    s: dict[str, Any],
    market: str,
    category: str,
    lots: list[dict[str, Any]],
    effective: float,
    fx_rate: float,
    etf: bool | None,
    fee_table: dict[str, Any] | None,
    market_value: float,
) -> dict[str, float]:
    """若現在全部賣出要付的費稅（台幣）：每家券商的批次各算一筆、各套自己的費率。

    台股：手續費＋證交稅；英股：手續費；美股：手續費＋證管會徵費（`tax` 欄，USD
    算完再換台幣）。加密貨幣的費用各平台不同，不猜，當 0。
    """
    fee = tax = 0.0
    if category == "stock" or market in (MARKET_UK, MARKET_US):
        for code, shares in _broker_groups(lots).items():
            p = fees.profile_for(fee_table, code)
            native = shares * effective
            if category == "stock":
                c = fees.sell_costs(native * fx_rate, str(s.get("symbol") or ""), p["twDiscount"], p["twMinFee"])
                fee += c["fee"]
                tax += c["tax"]
            elif market == MARKET_UK:
                fee += fees.uk_fee(native, p["ukRate"], p["ukMinFee"]) * fx_rate
            else:
                fee += fees.us_trade_fee(native, bool(etf), p["usRate"], p["usEtfFee"], p["usMinFee"]) * fx_rate
                tax += fees.us_sec_fee(native) * fx_rate
    return {
        "fee": round(fee, 2),
        "tax": round(tax, 2),
        "total": round(fee + tax, 2),
        "net": round(market_value - fee - tax, 2),
    }


_lock = threading.RLock()


# --------------------------------------------------------------------------
# 儲存
# --------------------------------------------------------------------------


def new_id(prefix: str) -> str:
    return f"{prefix}-{uuid.uuid4().hex[:8]}"


def private_dir(path: Path) -> None:
    """資料目錄只允許擁有者存取，既有目錄也修正權限。"""
    if path.is_symlink():
        raise OSError("私有資料目錄不可是符號連結")
    path.mkdir(mode=0o700, parents=True, exist_ok=True)
    if os.name == "posix":
        path.chmod(0o700)


def private_tree(path: Path) -> None:
    """修正遷移前後的資料與保留的舊副本；不跟隨符號連結。"""
    if not path.exists():
        return
    if path.is_symlink():
        raise OSError("私有資料不可是符號連結")
    if os.name != "posix":
        return
    path.chmod(0o700 if path.is_dir() else 0o600)
    if path.is_dir():
        for child in path.iterdir():
            private_tree(child)


def private_write(path: Path, content: str | bytes) -> None:
    """以 0600 的新暫存檔原子取代，避免 truncate/copy 時短暫公開機密。"""
    private_dir(path.parent)
    tmp = path.with_name(f".{path.name}.{uuid.uuid4().hex}.tmp")
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    try:
        with os.fdopen(fd, "wb") as stream:
            stream.write(content.encode("utf-8") if isinstance(content, str) else content)
        tmp.replace(path)
    finally:
        tmp.unlink(missing_ok=True)


def load() -> dict[str, Any]:
    with _lock:
        if not DATA_PATH.exists():
            return json.loads(json.dumps(EMPTY))
        private_tree(DATA_PATH)
        try:
            data = json.loads(DATA_PATH.read_text(encoding="utf-8"))
        except (json.JSONDecodeError, OSError):
            return json.loads(json.dumps(EMPTY))
    data.setdefault("version", 1)
    data.setdefault("stocks", [])
    data.setdefault("cash", [])
    data.setdefault("liabilities", [])
    data.setdefault("targets", {"stock": 0, "cash": 0})
    return data


def _backup_locked() -> None:
    """寫入前先把現有檔案留一份，只保留最新的 KEEP_BACKUPS 份。"""
    if not DATA_PATH.exists():
        return
    try:
        private_dir(BACKUP_DIR)
        stamp = time.strftime("%Y%m%d-%H%M%S")
        private_write(BACKUP_DIR / f"portfolio-{stamp}.json", DATA_PATH.read_bytes())

        old = sorted(BACKUP_DIR.glob("portfolio-*.json"))
        for path in old[:-KEEP_BACKUPS]:
            path.unlink(missing_ok=True)
    except OSError:
        pass  # 備份失敗不該阻擋存檔


def save(data: dict[str, Any]) -> dict[str, Any]:
    encoded = json.dumps(data, ensure_ascii=False, indent=2)
    with _lock:
        private_dir(DATA_PATH.parent)
        # 內容完全相同時不重寫也不備份：雲端模式每 30 秒拉取快取，不擋的話
        # 10 分鐘就會把 KEEP_BACKUPS 份歷史備份全部洗成同一份內容。
        if DATA_PATH.exists():
            try:
                if DATA_PATH.read_text(encoding="utf-8") == encoded:
                    return data
            except OSError:
                pass
        _backup_locked()
        private_write(DATA_PATH, encoded)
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
                # 這批在哪家券商。空字串代表未指定，同步時會被保護不動。
                "broker": brokers.normalize(raw.get("broker")),
                "note": str(raw.get("note") or ""),
                # 定期定額買進的批次：美股的買進手續費照定期定額費率算
                "dca": bool(raw.get("dca")),
            }
        )
    market = str(payload.get("market") or "TSE").strip().upper() or "TSE"
    symbol = str(payload.get("symbol") or "").strip()
    if not is_tw_market(market):
        # 美股代碼、幣種一律大寫（aapl → AAPL），報價查詢才對得上
        symbol = symbol.upper()
    if market == MARKET_UK and symbol.endswith(".L"):
        # 英股存交易所代碼（VALU），Yahoo 的 `.L` 後綴只在查價時加
        symbol = symbol[:-2]
    return {
        "id": existing_id or str(payload.get("id") or new_id("stk")),
        "symbol": symbol,
        "name": str(payload.get("name") or "").strip(),
        "market": market,
        "dividends": float(payload.get("dividends") or 0),
        "lots": lots,
    }


SPLIT_SHARE_DECIMALS = 8  # 對齊雲端 lot.shares Numeric(22, 8)
SPLIT_COST_DECIMALS = 4  # 對齊雲端 lot.cost Numeric(18, 4)


def parse_split_ratio(payload: dict[str, Any] | None) -> tuple[float, float]:
    """拆股比例 `ratioFrom` 股 → `ratioTo` 股。1 拆 8 是 (1, 8)；10 併 1（反向分割）是 (10, 1)。

    不合法丟 `ValueError`（訊息直接給使用者看）。
    """
    body = payload or {}
    try:
        ratio_from = float(body.get("ratioFrom"))
        ratio_to = float(body.get("ratioTo"))
    except (TypeError, ValueError):
        raise ValueError("拆股比例必須是數字") from None
    if not (math.isfinite(ratio_from) and math.isfinite(ratio_to)) or ratio_from <= 0 or ratio_to <= 0:
        raise ValueError("拆股比例必須大於 0")
    if ratio_from == ratio_to:
        raise ValueError("拆股前後股數相同，不需要調整")
    return ratio_from, ratio_to


def split_stock(stock: dict[str, Any], ratio_from: float, ratio_to: float) -> None:
    """就地把一檔持股的每個 lot 依拆股比例調整：股數 × to/from、每股成本 × from/to。

    總成本不變。所有券商的 lot 一起調（拆股是公司行為，跟在哪家券商無關）。
    交易、股息等流水帳是當時的事實，不回頭改。
    """
    factor = ratio_to / ratio_from
    for lot in stock.get("lots") or []:
        lot["shares"] = round(float(lot.get("shares") or 0) * factor, SPLIT_SHARE_DECIMALS)
        lot["cost"] = round(float(lot.get("cost") or 0) / factor, SPLIT_COST_DECIMALS)


def preview_holding(
    payload: dict[str, Any],
    instrument_type: Any = None,
    fee_table: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """新增／編輯持股視窗的試算（原幣）：成交金額、買進手續費、總成本、含費均價。

    手續費跟 compute() 的成本同一條算法（`buy_fee_native`）：英股、美股照每一批的
    券商費率；台股與加密貨幣的持股成本不含手續費，fee 是 0。`instrument_type`
    是呼叫端查到的 Yahoo 類型（ETF／EQUITY），查不到給 None。
    """
    stock = normalize_stock(payload)
    market = stock["market"]
    lots = stock["lots"]
    kind = str(instrument_type or "").strip().upper()
    etf = (kind == "ETF") if kind and category_of(market) == "usStock" else None
    shares = sum(l["shares"] for l in lots)
    amount = sum(l["shares"] * l["cost"] for l in lots)
    fee = buy_fee_native(market, lots, etf, fee_table)
    return {
        "market": market,
        "currency": quote_currency(market),
        "isEtf": etf,
        "feeNote": fee_note(market, etf, fee_table, lots),
        "shares": shares,
        "amount": round(amount, 2),
        "fee": round(fee, 2),
        "total": round(amount + fee, 2),
        "avgCost": round((amount + fee) / shares, 4) if shares else 0.0,
    }


def normalize_targets(payload: dict[str, Any]) -> dict[str, float]:
    """目標比例（台股／美股／加密貨幣／現金）。全部是 0 代表未設定，介面會顯示
    提示而不給建議。缺的鍵當 0 —— 舊資料只有 stock / cash。"""

    def pct(key: str) -> float:
        try:
            return max(0.0, min(100.0, float(payload.get(key) or 0)))
        except (TypeError, ValueError):
            return 0.0

    return {key: round(pct(key), 2) for key, _ in CATEGORIES}


def normalize_cash(payload: dict[str, Any], existing_id: str | None = None) -> dict[str, Any]:
    return {
        "id": existing_id or str(payload.get("id") or new_id("cash")),
        "institution": str(payload.get("institution") or "").strip(),
        "currency": str(payload.get("currency") or "TWD").strip().upper(),
        "amount": float(payload.get("amount") or 0),
        "note": str(payload.get("note") or ""),
    }


LIABILITY_KINDS = ("card", "loan")


def normalize_liability(payload: dict[str, Any], existing_id: str | None = None) -> dict[str, Any]:
    """一筆負債（貸款或信用卡）。`kind` 只有 card / loan 兩種，認不出來一律當 loan。

    `rate` / `monthlyPayment` 由前端本息攤還表單互推後送入，後端**不重算** ——
    待繳提示仍只拿 `monthlyPayment` 當貸款預填（見 liability_logic.due_status）。
    `termMonths` 是剩餘期數（月），0 = 未填、前端不互推。
    """
    kind = str(payload.get("kind") or "loan").strip().lower()
    if kind not in LIABILITY_KINDS:
        kind = "loan"

    try:
        due_day = int(float(payload.get("dueDay") or 0))
    except (TypeError, ValueError):
        due_day = 0

    try:
        term_months = int(float(payload.get("termMonths") or 0))
    except (TypeError, ValueError):
        term_months = 0

    def num(key: str) -> float:
        try:
            return float(payload.get(key) or 0)
        except (TypeError, ValueError):
            return 0.0

    # 待繳「忽略本期」寫入的 YYYY-MM-DD；空 = 沒忽略。格式不對就當沒有。
    due_ack = str(payload.get("dueAckDate") or "").strip()
    if due_ack:
        try:
            from datetime import date as _date

            due_ack = _date.fromisoformat(due_ack).isoformat()
        except ValueError:
            due_ack = ""

    return {
        "id": existing_id or str(payload.get("id") or new_id("lia")),
        "kind": kind,
        "institution": str(payload.get("institution") or "").strip(),
        "currency": str(payload.get("currency") or "TWD").strip().upper() or "TWD",
        "balance": num("balance"),
        "rate": num("rate"),
        "monthlyPayment": num("monthlyPayment"),
        # 剩餘期數（月）。0 = 未填；上限 600（50 年）擋亂填
        "termMonths": max(0, min(600, term_months)),
        # 0 = 不追蹤到期；1–31 才會進待繳判定
        "dueDay": max(0, min(31, due_day)),
        # 指定扣款帳戶。幣別檢查在 liability_logic.check_cash_link，不在這裡
        # —— 這個函式看不到 cash 陣列。
        "cashId": str(payload.get("cashId") or "").strip(),
        "dueAckDate": due_ack,
        "note": str(payload.get("note") or ""),
    }


def merge_liability_acks(
    incoming: list[dict[str, Any]],
    previous: list[dict[str, Any]],
) -> list[dict[str, Any]]:
    """雲端舊版缺欄時，保留本機已寫入的值。

    - `dueAckDate`：雲端空字串 → 保留本機
    - `termMonths`：雲端**沒有這個鍵** → 保留本機（舊版 export 不會帶鍵；
      若鍵在且為 0 則尊重雲端，代表使用者清空或尚未填）

    **必須在 `normalize_liability` 之前呼叫** —— normalize 會把缺鍵填成 0 / ""，
    之後就分不出「舊雲端沒給」與「真的是 0」。

    agent pull / 雲端 snapshot 套用本機快取時用。雲端有值就以雲端為準。

    **雲端 schema ≥ 2 之後這支可以整個拿掉**（見 `cloud/app/schema.py` 的版本
    紀錄，以及 `routers/debt.py` 的那三個 `_set_local_*`）—— 那一版起雲端會把
    兩個欄位原樣存回來，不會再有「缺鍵」這回事。線上跑哪一版看
    `GET /api/status` 的 `cloud.cloudSchema`。
    """
    prev_by_id = {
        str(row.get("id") or ""): row
        for row in previous or []
        if isinstance(row, dict) and row.get("id")
    }
    out: list[dict[str, Any]] = []
    for raw in incoming or []:
        if not isinstance(raw, dict):
            continue
        row = dict(raw)
        lid = str(row.get("id") or "")
        prev = prev_by_id.get(lid) or {}

        if not str(row.get("dueAckDate") or "").strip():
            prev_ack = str(prev.get("dueAckDate") or "").strip()
            if prev_ack:
                row["dueAckDate"] = prev_ack

        if "termMonths" not in raw:
            try:
                prev_term = int(float(prev.get("termMonths") or 0))
            except (TypeError, ValueError):
                prev_term = 0
            if prev_term:
                row["termMonths"] = prev_term

        out.append(row)
    return out


# --------------------------------------------------------------------------
# 計算
# --------------------------------------------------------------------------


def _pct(part: float, whole: float) -> float:
    return round(part / whole * 100, 2) if whole else 0.0


def _rebalance_holdings(
    stocks: list[dict[str, Any]],
    action: str,
    amount: float,
    stock_value: float,
    category: str = "stock",
) -> list[dict[str, Any]]:
    """把某個類別（台股／美股／加密貨幣）要買賣的金額，按市值比例攤到該類別
    現有的持股，換算成股數。`stocks` 只傳那個類別的持股。

    按市值比例攤，等於每一檔都動**同一個比例的股數**：
    `amount × 市值ᵢ ÷ 類別市值 ÷ 價格ᵢ ＝ 股數ᵢ × (amount ÷ 類別市值)`。
    所以直接拿這個比例乘股數，不做「金額 ÷ 價格」—— 沒報價時價格是成本均價，
    輸出只留小數四位，拿它去除的話，目標台股 0%（全部賣掉）會每檔少賣一股。
    `amount` 與 `stock_value` 要傳**未四捨五入**的值，全賣時比例才會剛好是 1。

    - 只攤到 `price > 0` 的持股；股數無條件捨去（台股、美股到整股，加密貨幣到
      小數六位），0 股的列不出。捨去的關係，合計會略少於類別金額 —— 不補零頭，
      補了就得猜要補在哪一檔。
      （價格超過四位小數時，例如多批成本的均價，`股數 × price` 可能比類別金額
      多幾毛：那是 `price` 輸出只留四位的誤差，不是多賣。）
    - 每列的 `amount` 是 **股數 × 價格 × 匯率 的台幣毛額，不含手續費與證交稅**。
      `price` 是原幣（美股、加密貨幣是 USD）。費用試算只有 `/api/trades/preview`
      那一份，這裡不再算一次。
    - 沒有即時報價的持股**照樣參與**，`price` 是成本價、`hasLivePrice: false`。
      上面那一列的類別金額就是用同一個成本價市值算的：把它排除等於把它那份
      轉嫁到別檔；整個 App 沒行情時更會變成「類別說要賣、逐檔一列都沒有」。
      要不要標「以成本價估算」由畫面看 `hasLivePrice` 決定。
    - 減碼不會超過現有股數；加碼是「照現在的比例加」，不是選股建議。
    """
    if action not in ("reduce", "add") or amount <= 0 or stock_value <= 0:
        return []
    # 成本填成負數之類的壞資料會讓某檔市值 < 0，類別金額本身就沒有意義了，
    # 不要把它攤成一份看起來很精確的股數
    if any(float(s.get("marketValue") or 0) < 0 for s in stocks):
        return []

    fraction = amount / stock_value
    step = 10 ** _HOLDING_DECIMALS.get(category, 0)
    out: list[dict[str, Any]] = []
    for s in stocks:
        price = float(s.get("price") or 0)
        rate = float(s.get("fxRate") or 1.0)
        held = float(s.get("shares") or 0)
        if price <= 0 or held <= 0 or float(s.get("marketValue") or 0) <= 0:
            continue
        exact = held * fraction * step
        # 正數的 int() 就是 floor；相對容忍吸收「剛好整除卻算成 8.999…」的浮點誤差
        units = int(exact + 1e-9 * max(1.0, exact))
        if action == "reduce":
            units = min(units, int(held * step + 1e-9))
        if units <= 0:
            continue
        shares: float = units if step == 1 else units / step
        out.append(
            {
                "stockId": s.get("id"),
                "symbol": s.get("symbol"),
                "name": s.get("name"),
                "category": category,
                "currency": s.get("currency") or "TWD",
                "action": action,
                "shares": shares,
                "price": round(price, 4),
                "amount": round(shares * price * rate, 2),
                "hasLivePrice": bool(s.get("hasLivePrice")),
            }
        )

    out.sort(key=lambda r: (-r["amount"], str(r["symbol"] or "")))
    return out


def _rebalance(
    targets: dict[str, Any] | None,
    values: dict[str, float],
    total: float,
    stocks: list[dict[str, Any]] | None = None,
) -> dict[str, Any]:
    """算出各類別偏離目標多少，以及要買賣多少才能回到目標。

    `values` 是各類別的台幣市值（`stock` / `usStock` / `crypto` / `cash`，缺的
    當 0）。`stocks` 是 compute() 算好的持股列（要有 id/symbol/name/category/
    price/fxRate/marketValue/shares/hasLivePrice），用來把各股票類別的買賣金額
    攤成逐檔股數（`holdings`）。

    `rows` 一定有台股與現金兩列（舊的畫面與雲端都認得這個形狀）；美股、加密
    貨幣只有在設了目標或有持股時才出現。
    """
    t = normalize_targets(targets or {})
    weight = sum(t.values())

    if weight <= 0 or total <= 0:
        return {
            "enabled": False,
            "band": REBALANCE_BAND,
            "targets": t,
            "rows": [],
            "holdings": [],
        }

    # 允許使用者只填「台股 70」這種寫法，內部自動補成 100
    scale = 100.0 / weight
    plan = [
        (key, label, float(values.get(key) or 0), t[key] * scale)
        for key, label in CATEGORIES
        if key in ("stock", "cash") or t[key] > 0 or float(values.get(key) or 0) > 0
    ]

    rows: list[dict[str, Any]] = []
    drifts: dict[str, float] = {}  # 未四捨五入，給 holdings 用
    for key, label, current, target_pct in plan:
        target_value = total * target_pct / 100
        drift = current - target_value
        drift_pct = _pct(drift, total)
        drifts[key] = drift

        if abs(drift_pct) < REBALANCE_BAND:
            action = "hold"
        elif drift > 0:
            action = "reduce"
        else:
            action = "add"

        rows.append(
            {
                "key": key,
                "label": label,
                "current": round(current, 2),
                "currentPct": _pct(current, total),
                "targetPct": round(target_pct, 2),
                "targetValue": round(target_value, 2),
                "drift": round(drift, 2),
                "driftPct": drift_pct,
                "action": action,
                "amount": round(abs(drift), 2),
            }
        )

    holdings: list[dict[str, Any]] = []
    for row in rows:
        key = row["key"]
        if key == "cash":
            continue
        holdings += _rebalance_holdings(
            [s for s in stocks or [] if (s.get("category") or "stock") == key],
            row["action"],
            abs(drifts[key]),
            float(values.get(key) or 0),
            key,
        )

    return {
        "enabled": True,
        "band": REBALANCE_BAND,
        "targets": {key: round(t[key] * scale, 2) for key, _ in CATEGORIES},
        "rows": rows,
        "balanced": all(r["action"] == "hold" for r in rows),
        "holdings": holdings,
    }


def _day_profit(
    lots: list[dict[str, Any]],
    price: float | None,
    quote: dict[str, Any] | None,
    fx_rate: float,
    day_buys: dict[str, tuple[float, float]],
) -> float | None:
    """仍持有批次的今日損益：今日買進以成交均價，其餘以昨收為基準。"""
    if price is None:
        return None
    previous = quote.get("previousClose") if quote else None
    if previous is None and quote and quote.get("change") is not None:
        previous = price - float(quote["change"])
    profit = 0.0
    for lot in lots:
        held = float(lot.get("shares") or 0)
        buy = day_buys.get(str(lot.get("id") or ""))
        bought = min(held, buy[0]) if buy else 0.0
        if bought:
            profit += bought * (price - buy[1] / buy[0])
        if held > bought:
            if previous is None:
                return None
            profit += (held - bought) * (price - float(previous))
    return round(profit * fx_rate, 2)


def compute(
    data: dict[str, Any],
    quotes: dict[str, dict[str, Any] | None],
    rates: dict[str, float],
    fee_table: dict[str, Any] | None = None,
    day_trades: list[dict[str, Any]] | None = None,
) -> dict[str, Any]:
    """把持倉、報價、匯率算成快照；day_trades 由呼叫端篩出今日交易。

    `fee_table` 是 `fees.table()` 的費率表（各券商的手續費），None = 全部用預設。
    """

    stocks: list[dict[str, Any]] = []
    stock_market_value = 0.0
    stock_cost_value = 0.0
    stock_dividends = 0.0
    stock_net_proceeds = 0.0
    by_broker: dict[str, float] = {}
    # 各類別的台幣市值（台股／美股／加密貨幣），給 allocation 與 rebalance
    by_category: dict[str, float] = {"stock": 0.0, "usStock": 0.0, "crypto": 0.0}
    # 日期由 snapshot 層依台北時區篩選；共用計算不讀流水帳、不猜時區。
    day_buys: dict[str, dict[str, tuple[float, float]]] = {}
    for trade in day_trades or []:
        quantity = float(trade.get("shares") or 0)
        lot_id = str(trade.get("lotId") or "")
        stock_id = str(trade.get("stockId") or "")
        if trade.get("side") != "buy" or not lot_id or not stock_id or quantity <= 0:
            continue
        stock_buys = day_buys.setdefault(stock_id, {})
        old_quantity, old_cost = stock_buys.get(lot_id, (0.0, 0.0))
        stock_buys[lot_id] = (old_quantity + quantity, old_cost + quantity * float(trade["price"]))

    for s in data.get("stocks", []):
        market = str(s.get("market") or "TSE").strip().upper() or "TSE"
        category = category_of(market)
        price_decimals = 8 if category == "crypto" else 4
        currency = quote_currency(market)
        # 原幣 → 台幣。台股恆為 1；美股與加密貨幣用 USD 匯率
        fx_rate = float(rates.get(currency, 1.0)) if currency != "TWD" else 1.0

        lots = s.get("lots") or []
        shares = sum(float(l.get("shares") or 0) for l in lots)
        # 原幣的成本（lot.cost 是原幣的成交價）
        cost_native = sum(float(l.get("shares") or 0) * float(l.get("cost") or 0) for l in lots)

        q = quotes.get(quote_key(s.get("symbol"), market))
        # 美股的手續費分 ETF／個股；沒有報價時不知道，以個股估
        etf = quote_is_etf(q) if category == "usStock" else None
        # 美股、英股的成本含買進手續費（lot.cost 仍是成交價）；均價、損益都跟著含
        cost_native += buy_fee_native(market, lots, etf, fee_table)
        avg_cost = cost_native / shares if shares else 0.0

        price = float(q["price"]) if q and q.get("price") is not None else None
        has_price = price is not None
        # 沒有即時報價時退回成本價，讓總覽仍可計算
        effective = price if has_price else avg_cost

        # 以下金額都是台幣。外幣持股的成本用**現在的**匯率換算 —— 未實現損益
        # 因此只反映價格變動，不含匯差（lot 沒有記買進當時的匯率）。
        market_value = shares * effective * fx_rate
        cost_value = cost_native * fx_rate
        unrealized = market_value - cost_value
        dividends = float(s.get("dividends") or 0)

        # 若現在全部賣出，扣掉手續費與稅費之後實際能拿回多少（每家券商各套自己的費率）
        costs = sell_costs_twd(s, market, category, lots, effective, fx_rate, etf, fee_table, market_value)

        stock_market_value += market_value
        stock_cost_value += cost_value
        stock_dividends += dividends
        stock_net_proceeds += costs["net"]
        by_category[category] += market_value

        # 依券商累計市值，未標記的歸到空字串（介面顯示「未指定」）
        for lot in lots:
            code = brokers.normalize(lot.get("broker"))
            by_broker[code] = (
                by_broker.get(code, 0.0) + float(lot.get("shares") or 0) * effective * fx_rate
            )

        stocks.append(
            {
                "id": s.get("id"),
                "symbol": s.get("symbol"),
                "name": (q.get("name") if q and q.get("name") else s.get("name")) or s.get("symbol"),
                "market": market,
                "category": category,
                # 原幣。avgCost / price / change / previousClose / 開高低是原幣，
                # 其餘金額（市值、成本、損益）都是台幣
                "currency": currency,
                "fxRate": round(fx_rate, 6),
                "lots": lots,
                "shares": shares,
                "sheets": round(shares / 1000, 3),
                "avgCost": round(avg_cost, price_decimals),
                "costValue": round(cost_value, 2),
                "price": round(effective, price_decimals),
                "hasLivePrice": has_price,
                "priceSource": (q.get("source") or "unknown") if has_price and q else "cost",
                "priceSourceLabel": (q.get("sourceLabel") or "") if has_price and q else "成本價",
                "change": round(float(q["change"]), price_decimals) if q and q.get("change") is not None else None,
                "changePercent": (
                    round(float(q["changePercent"]), 2)
                    if q and q.get("changePercent") is not None
                    else None
                ),
                "previousClose": (
                    round(float(q["previousClose"]), price_decimals)
                    if q and q.get("previousClose") is not None
                    else None
                ),
                # 日 K 用；缺值時前端用昨收／現價推估
                "openPrice": (
                    round(float(q["openPrice"]), price_decimals) if q and q.get("openPrice") is not None else None
                ),
                "highPrice": (
                    round(float(q["highPrice"]), price_decimals) if q and q.get("highPrice") is not None else None
                ),
                "lowPrice": (
                    round(float(q["lowPrice"]), price_decimals) if q and q.get("lowPrice") is not None else None
                ),
                "isClose": q.get("isClose") if q else None,
                "quoteDate": q.get("date") if q else None,
                "marketValue": round(market_value, 2),
                "sellFee": costs["fee"],
                "sellTax": costs["tax"],
                "netProceeds": costs["net"],
                "netUnrealized": round(costs["net"] - cost_value, 2),
                "netUnrealizedPct": _pct(costs["net"] - cost_value, cost_value),
                "isEtf": (category == "stock" and fees.is_etf(str(s.get("symbol") or ""))) or bool(etf),
                # Yahoo 的類型（ETF／EQUITY）。cloud_agent 跟著報價推上去，雲端才分得出 ETF
                "instrumentType": (q.get("instrumentType") if q else None),
                "feeNote": fee_note(market, etf, fee_table, lots),
                "unrealized": round(unrealized, 2),
                "unrealizedPct": _pct(unrealized, cost_value),
                "dividends": round(dividends, 2),
                "totalPl": round(unrealized + dividends, 2),
                "totalPlPct": _pct(unrealized + dividends, cost_value),
                "dayPl": _day_profit(lots, price, q, fx_rate, day_buys.get(str(s.get("id") or ""), {})),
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

    # 負債。**不進 total、不進 allocation、不進 rebalance** —— 目標配置只在
    # 資產之間分配，貸款不該讓「台股佔比」失真，也不該讓 rebalance 建議去追
    # 一個被負債壓低的分母。待繳（due）掛在 snapshot 層，不在這裡。
    liabilities: list[dict[str, Any]] = []
    liability_total_twd = 0.0
    for l in data.get("liabilities") or []:
        currency = str(l.get("currency") or "TWD").upper()
        balance = float(l.get("balance") or 0)
        rate = float(rates.get(currency, 1.0))
        twd = balance * rate
        liability_total_twd += twd
        liabilities.append(
            {
                "id": l.get("id"),
                "kind": str(l.get("kind") or "loan"),
                "institution": l.get("institution", ""),
                "currency": currency,
                "balance": round(balance, 2),
                "rate": float(l.get("rate") or 0),
                "monthlyPayment": float(l.get("monthlyPayment") or 0),
                "termMonths": int(l.get("termMonths") or 0),
                "dueDay": int(l.get("dueDay") or 0),
                "cashId": str(l.get("cashId") or ""),
                "dueAckDate": str(l.get("dueAckDate") or ""),
                "fxRate": round(rate, 6),
                "twdValue": round(twd, 2),
                "note": l.get("note", ""),
            }
        )

    liabilities.sort(key=lambda x: x["twdValue"], reverse=True)

    total = stock_market_value + cash_total_twd
    unrealized_total = stock_market_value - stock_cost_value
    day_pl = sum(s["dayPl"] for s in stocks if s.get("dayPl") is not None)

    # 每一檔佔總資產（不含負債）幾 %
    for row in stocks:
        row["assetPct"] = _pct(row["marketValue"], total)

    category_values = {**by_category, "cash": cash_total_twd}
    # 台股與現金一定列出（舊形狀）；美股、加密貨幣有持股才列
    allocation = [
        {
            "key": key,
            "label": label,
            "value": round(category_values[key], 2),
            "percent": _pct(category_values[key], total),
        }
        for key, label in CATEGORIES
        if key in ("stock", "cash") or category_values[key] > 0
    ]

    by_currency: dict[str, float] = {}
    for c in cash:
        by_currency[c["currency"]] = by_currency.get(c["currency"], 0.0) + c["twdValue"]

    return {
        "stocks": stocks,
        "cash": cash,
        "liabilities": liabilities,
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
        # 台股按券商分佈；現金各帳戶也一起放進來，才是完整的「錢在哪裡」
        "brokerAllocation": [
            {
                "key": f"broker-{code or 'none'}",
                "label": brokers.label(code),
                "value": round(value, 2),
                "percent": _pct(value, total),
                "hasApi": brokers.has_api(code),
            }
            for code, value in sorted(by_broker.items(), key=lambda kv: -kv[1])
            if value > 0
        ]
        + [
            {
                "key": f'cash-{c["id"]}',
                "label": f'{c["institution"]}（現金）',
                "value": c["twdValue"],
                "percent": _pct(c["twdValue"], total),
                "hasApi": False,
            }
            for c in cash
            if c["twdValue"] > 0
        ],
        "rebalance": _rebalance(data.get("targets"), category_values, total, stocks),
        "totals": {
            "total": round(total, 2),
            # 全部持股（台股＋美股＋加密貨幣）的台幣市值；各類別另列在下面三個欄位
            "stockMarketValue": round(stock_market_value, 2),
            "twStockMarketValue": round(by_category["stock"], 2),
            "usStockMarketValue": round(by_category["usStock"], 2),
            "cryptoMarketValue": round(by_category["crypto"], 2),
            "stockCostValue": round(stock_cost_value, 2),
            "cashTwd": round(cash_total_twd, 2),
            # 負債台幣總額。**total 不含它** —— 負債另算淨資產
            "liabilities": round(liability_total_twd, 2),
            "netWorth": round(total - liability_total_twd, 2),
            "netProceeds": round(stock_net_proceeds, 2),
            "netTotal": round(stock_net_proceeds + cash_total_twd, 2),
            "sellCosts": round(stock_market_value - stock_net_proceeds, 2),
            "netUnrealized": round(stock_net_proceeds - stock_cost_value, 2),
            "netUnrealizedPct": _pct(stock_net_proceeds - stock_cost_value, stock_cost_value),
            "unrealized": round(unrealized_total, 2),
            "unrealizedPct": _pct(unrealized_total, stock_cost_value),
            "dividends": round(stock_dividends, 2),
            "totalPl": round(unrealized_total + stock_dividends, 2),
            "totalPlPct": _pct(unrealized_total + stock_dividends, stock_cost_value),
            "dayPl": round(day_pl, 2),
            "dayPlPct": _pct(day_pl, stock_market_value - day_pl),
        },
    }
