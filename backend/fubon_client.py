"""富邦新一代 API（Fubon Neo）—— 台股庫存／交割戶餘額，以及行情備援。

此 client 負責登入、帳務（`positions()` / `bank_balance()`）、報價與日 K 收盤
（補迷你走勢圖）。`raw_accounting()` 只給診斷端點用。
SDK 未安裝或登入失敗時，不會讓服務崩潰；狀態會透過 status() 回報給前端。

帳務欄位照官方文件（fbs.com.tw/TradeAPI 的 accountManagement）寫死，不猜候選鍵：
- 庫存 `inventories`：數量單位是「股」，`today_qty` 是整股今日餘額（含今日成交），
  零股在 `odd.today_qty`。**沒有成本欄位。**
- 未實現損益 `unrealized_gains_and_loses`：唯一有每股成本 `cost_price` 的地方。
- 交割戶 `bank_remain`：`balance` / `available_balance` / `currency`，已用真實回傳核對。
複委託（海外）不在任何富邦 API 裡，海外持股只能手動維護。
"""

from __future__ import annotations

import math
import threading
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

import redact

CERT_SUFFIXES = (".pfx", ".p12", ".pem", ".cer", ".crt")

# 台股日 K 的日期是台北日期
TAIPEI = timezone(timedelta(hours=8))


def resolve_cert_path(raw: str) -> str:
    """憑證欄位可填資料夾或檔案；填資料夾時自動找出裡面的憑證檔。"""
    if not raw:
        return ""
    p = Path(raw)
    if p.is_file():
        return str(p)
    if p.is_dir():
        for suffix in CERT_SUFFIXES:
            found = sorted(p.glob(f"*{suffix}"))
            if found:
                return str(found[0])
        # 找不到已知副檔名時，退而求其次挑資料夾內唯一的檔案
        files = [f for f in sorted(p.iterdir()) if f.is_file()]
        if len(files) == 1:
            return str(files[0])
    return str(p)


class FubonNotLoggedIn(RuntimeError):
    """帳務查詢需要已登入的 session；診斷端點不替使用者登入。"""


# 會識別帳戶的欄位：整段遮掉，其餘字串只遮身分證字號樣式
_ACCOUNT_KEYS = {"account", "account_id", "branch_no", "id_no", "user_id"}


def _jsonable(value: Any, depth: int = 0) -> Any:
    """把 SDK 回傳的物件盡量轉成可 JSON 序列化的結構。"""
    if depth > 6:
        return str(value)
    if value is None or isinstance(value, (bool, int, float, str)):
        return value
    if isinstance(value, (list, tuple)):
        return [_jsonable(v, depth + 1) for v in value[:200]]
    if isinstance(value, dict):
        return {str(k): _jsonable(v, depth + 1) for k, v in value.items()}
    attrs = getattr(value, "__dict__", None)
    if isinstance(attrs, dict) and attrs:
        return {str(k): _jsonable(v, depth + 1) for k, v in attrs.items() if not str(k).startswith("_")}
    # pyo3 綁定的物件沒有 __dict__，改用 dir() 掃公開屬性。列舉的成員是同型別的類別屬性，
    # 跳過才不會無限展開；只剩列舉本身時用 str() 看出是哪一種（例如 OrderType.Stock）
    out: dict[str, Any] = {}
    for name in dir(value):
        if name.startswith("_"):
            continue
        try:
            attr = getattr(value, name)
        except Exception:
            continue
        if callable(attr) or type(attr) is type(value):
            continue
        out[name] = _jsonable(attr, depth + 1)
    return out or str(value)


def _redact_raw(value: Any) -> Any:
    if isinstance(value, list):
        return [_redact_raw(v) for v in value]
    if isinstance(value, dict):
        return {
            k: (redact.mask_id(str(v)) if k.lower() in _ACCOUNT_KEYS and v not in (None, "") else _redact_raw(v))
            for k, v in value.items()
        }
    if isinstance(value, str):
        return redact.mask_path(value)
    return value


# 算進持股的委託別：現股與融資的股票都是自己的（融資的負債另計）；
# 融券、借券是借來的，不能當持股（見 build_positions）
HELD_ORDER_TYPES = ("Stock", "Margin")


def _order_type_name(value: Any) -> str:
    """`OrderType.Stock` → `Stock`。pyo3 列舉沒有 `.name`，只能從 str() 拆。"""
    return str(value or "").rsplit(".", 1)[-1]


def _qty(value: Any) -> float:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return 0.0
    return float(value) if math.isfinite(value) else 0.0


def _odd_today_qty(odd: Any) -> float:
    """零股今日餘額。文件型別寫 list / Object、範例是單一物件，兩種都收。"""
    if odd is None:
        return 0.0
    if isinstance(odd, (list, tuple)):
        return sum(_qty(getattr(o, "today_qty", None)) for o in odd)
    return _qty(getattr(odd, "today_qty", None))


def _pick_stock_account(data: Any) -> Any:
    """登入回傳的帳戶清單裡挑第一個證券帳戶（`account_type == "stock"`）。

    多帳號時清單裡可能先出現期貨帳戶（futopt），直接取 `data[0]` 會拿錯帳戶，
    庫存就是空的。都沒有 `account_type` 的舊版 SDK 才退回第一個。"""
    items = list(data) if isinstance(data, (list, tuple)) else ([data] if data else [])
    for it in items:
        if str(getattr(it, "account_type", "") or "").lower() == "stock":
            return it
    if items and not any(getattr(it, "account_type", None) for it in items):
        return items[0]
    return None


def build_positions(inventories: Any, unrealized: Any) -> dict[str, Any]:
    """把庫存與未實現損益的原始列合成 `positions()` 的結果（純函式，方便測試）。

    - 股數 = 整股 `today_qty` + 零股 `odd.today_qty`，現股與融資合併成同一檔
    - 平均成本 = 同一檔、同委託別的未實現損益 `cost_price`，依各委託別的股數加權
    - 融券／借券與找不到成本的列不進 positions，放進 `unmapped` 說明原因
    """
    shares: dict[str, dict[str, float]] = {}
    unmapped: list[dict[str, Any]] = []
    for row in inventories or []:
        symbol = str(getattr(row, "stock_no", "") or "").strip()
        kind = _order_type_name(getattr(row, "order_type", None))
        qty = _qty(getattr(row, "today_qty", None)) + _odd_today_qty(getattr(row, "odd", None))
        if not symbol or qty <= 0:
            continue
        if kind not in HELD_ORDER_TYPES:
            unmapped.append({"symbol": symbol, "orderType": kind, "shares": qty, "reason": "融券／借券部位不同步"})
            continue
        by_kind = shares.setdefault(symbol, {})
        by_kind[kind] = by_kind.get(kind, 0.0) + qty

    # (代碼, 委託別) → [成本×權重, 權重, 未實現損益]。同鍵多列時依該列股數加權
    costs: dict[tuple[str, str], list[float]] = {}
    for row in unrealized or []:
        symbol = str(getattr(row, "stock_no", "") or "").strip()
        kind = _order_type_name(getattr(row, "order_type", None))
        price = getattr(row, "cost_price", None)
        if not symbol or isinstance(price, bool) or not isinstance(price, (int, float)) or not price > 0:
            continue
        weight = _qty(getattr(row, "today_qty", None)) or 1.0
        acc = costs.setdefault((symbol, kind), [0.0, 0.0, 0.0])
        acc[0] += float(price) * weight
        acc[1] += weight
        acc[2] += _qty(getattr(row, "unrealized_profit", None)) - _qty(getattr(row, "unrealized_loss", None))

    positions: list[dict[str, Any]] = []
    for symbol in sorted(shares):
        by_kind = shares[symbol]
        total = sum(by_kind.values())
        if any((symbol, k) not in costs for k in by_kind):
            # 寧可不同步，也不要把成本寫成 0
            unmapped.append({"symbol": symbol, "orderType": "+".join(sorted(by_kind)), "shares": total, "reason": "缺成本"})
            continue
        avg = sum(costs[(symbol, k)][0] / costs[(symbol, k)][1] * q for k, q in by_kind.items()) / total
        positions.append(
            {
                "symbol": symbol,
                "name": None,
                "shares": total,
                "avgCost": round(avg, 4),
                "costValue": round(total * avg, 2),
                "lastPrice": None,
                "pnl": sum(costs[(symbol, k)][2] for k in by_kind),
                # 富邦沒有股利 API；None 讓前端不顯示「匯入股利」
                "dividends": None,
                "detailCount": 0,
            }
        )
    return {"positions": positions, "unmapped": unmapped}


def _friendly_login_error(error: object) -> str:
    """登入狀態會送到前端，不轉送可能夾帶帳號或憑證路徑的 SDK 原文。"""
    text = str(error).lower()
    if "憑證狀態無效" in text:
        return "憑證狀態無效，請在設定確認憑證檔與密碼；若仍失敗，請洽富邦確認憑證狀態"
    if "憑證" in text or "certificate" in text:
        return "憑證驗證失敗，請在設定確認憑證檔與密碼"
    return "登入失敗，請確認富邦帳號、密碼與券商服務狀態"


def _verify_pfx_locally(path: str, password: str) -> str:
    """在本機驗 .pfx／.p12 憑證密碼，**不碰券商**。回傳錯誤訊息，通過（或不適用）回空字串。

    AGENTS.md 鐵律 3：富邦會鎖帳號，憑證密碼不對就不能拿去登入。訊息不帶路徑、
    不帶 SDK 或 cryptography 的原文（可能夾帶檔名與身分證字號）。
    """
    if not path:
        return ""
    target = Path(path)
    if not target.is_file() or target.suffix.lower() not in (".pfx", ".p12"):
        return ""
    try:
        from cryptography.hazmat.primitives.serialization import pkcs12
    except Exception:  # noqa: BLE001 — 沒裝 cryptography 時無法預檢，交給 SDK
        return ""
    try:
        data = target.read_bytes()
    except OSError:
        return "無法讀取憑證檔，請確認檔案權限"
    try:
        pkcs12.load_key_and_certificates(data, password.encode("utf-8") if password else None)
    except Exception:  # noqa: BLE001 — 密碼錯誤與檔案損毀都不重送登入
        # 在本機就擋下、沒有送出登入（避免鎖定帳號）；給使用者的只講原因
        return "憑證密碼不正確或憑證檔損毀"
    return ""


class FubonClient:
    """Thread-safe 的 SDK 包裝，含報價快取。"""

    name = "fubon"
    label = "富邦"

    def __init__(self, cache_seconds: int = 10) -> None:
        self._lock = threading.RLock()
        self._sdk: Any = None
        self._rest: Any = None
        self._account_obj: Any = None
        self._accounts: list[str] = []
        # 登入回傳的帳戶清單（類型＋遮過的帳號＋是否選用），給診斷 dump 看選到哪個
        self._account_summary: list[dict[str, Any]] = []
        self._logged_in = False
        self._retry_blocked = False
        self._message = "尚未登入"
        self._cache: dict[str, tuple[float, dict[str, Any]]] = {}
        self.cache_seconds = cache_seconds

    # ---------- 狀態 ----------

    @staticmethod
    def sdk_available() -> bool:
        try:
            import fubon_neo  # noqa: F401
        except Exception:
            return False
        return True

    def status(self) -> dict[str, Any]:
        return {
            "provider": self.name,
            "label": self.label,
            "sdk_installed": self.sdk_available(),
            "logged_in": self._logged_in,
            "message": self._message,
            "accounts": [redact.mask_id(account) for account in self._accounts],
            "retryBlocked": self._retry_blocked,
        }

    # ---------- 登入／登出 ----------

    def login(
        self,
        account_id: str,
        password: str,
        cert_path: str,
        cert_password: str = "",
    ) -> tuple[bool, str]:
        with self._lock:
            # login 只由明確的使用者操作或首次自動登入呼叫；失敗後輪詢不可再試。
            self._retry_blocked = True
            if not account_id or not password:
                self._message = "尚未設定帳號或密碼"
                return False, self._message

            try:
                from fubon_neo.sdk import FubonSDK
            except Exception as exc:  # SDK 未安裝
                self._logged_in = False
                self._message = "未安裝 fubon_neo，請至富邦官網下載 wheel 安裝"
                return False, self._message

            resolved = resolve_cert_path(cert_path)
            if resolved and not Path(resolved).exists():
                # 訊息會出現在 /api/status 與 snapshot；慣例路徑裡有身分證字號
                self._message = f"找不到憑證檔：{redact.mask_path(resolved, account_id)}"
                return False, self._message

            # 先在本機驗 .pfx／.p12 的密碼（AGENTS.md 鐵律 3）：密碼打錯就不要拿去登入，
            # 券商會鎖帳號。只有檔案真的存在且副檔名是 pfx/p12 才驗。
            cert_error = _verify_pfx_locally(resolved, cert_password or "")
            if cert_error:
                self._message = cert_error
                return False, self._message

            try:
                self._logout_locked()
                sdk = FubonSDK()
                res = sdk.login(account_id, password, resolved, cert_password or "")
            except Exception as exc:
                self._logged_in = False
                self._message = _friendly_login_error(exc)
                return False, self._message

            if not getattr(res, "is_success", False):
                self._logged_in = False
                self._message = _friendly_login_error(getattr(res, "message", None) or "")
                return False, self._message

            self._sdk = sdk
            data = getattr(res, "data", None)
            self._accounts = self._extract_accounts(data)
            # 帳務 API 都要傳帳戶物件，留證券帳戶那一份（不是 data[0]，見 _pick_stock_account）
            items = list(data) if isinstance(data, (list, tuple)) else ([data] if data else [])
            self._account_obj = _pick_stock_account(data)
            self._account_summary = [
                {
                    "type": str(getattr(it, "account_type", "") or ""),
                    "account": redact.mask_id(str(getattr(it, "account", "") or "")),
                    "selected": it is self._account_obj,
                }
                for it in items
            ]

            ok, msg = self._init_realtime_locked()
            self._logged_in = True
            self._retry_blocked = False
            self._message = "登入成功" if ok else f"已登入，行情初始化失敗：{msg}"
            self._cache.clear()
            return True, self._message

    def _init_realtime_locked(self) -> tuple[bool, str]:
        try:
            try:
                self._sdk.init_realtime()
            except TypeError:
                # 部分版本需要指定連線模式
                from fubon_neo.sdk import Mode  # type: ignore

                self._sdk.init_realtime(Mode.Normal)
            self._rest = self._sdk.marketdata.rest_client.stock
            return True, "ok"
        except Exception as exc:
            self._rest = None
            return False, str(exc)

    @staticmethod
    def _extract_accounts(data: Any) -> list[str]:
        if not data:
            return []
        items = data if isinstance(data, (list, tuple)) else [data]
        out: list[str] = []
        for it in items:
            acc = getattr(it, "account", None) or getattr(it, "account_id", None)
            branch = getattr(it, "branch_no", "") or ""
            if acc:
                out.append(f"{branch}-{acc}" if branch else str(acc))
        return out

    def logout(self) -> None:
        with self._lock:
            self._logout_locked()
            self._retry_blocked = True
            self._message = "已登出"

    def _logout_locked(self) -> None:
        if self._sdk is not None:
            try:
                self._sdk.logout()
            except Exception:
                pass
        self._sdk = None
        self._rest = None
        self._account_obj = None
        self._accounts = []
        self._account_summary = []
        self._logged_in = False
        self._cache.clear()

    # ---------- 帳務 ----------

    def _accounting_call(self, kind: str) -> tuple[bool, Any, str]:
        """呼叫 `sdk.accounting.<kind>(account)`，回 (成功, data, 給使用者看的錯誤)。"""
        with self._lock:
            sdk, account, logged_in = self._sdk, self._account_obj, self._logged_in
        if sdk is None or not logged_in:
            return False, None, "尚未登入富邦"
        if account is None:
            return False, None, "富邦登入的帳戶裡沒有證券帳戶"
        fn = getattr(getattr(sdk, "accounting", None), kind, None)
        if fn is None:
            return False, None, f"富邦 SDK 沒有 accounting.{kind}，請更新 fubon_neo"
        try:
            res = fn(account)
        except Exception as exc:
            # 例外原文可能夾帶身分證字號，不轉送
            return False, None, f"查詢富邦帳務失敗（{type(exc).__name__}）"
        if not getattr(res, "is_success", False):
            message = redact.mask_path(str(getattr(res, "message", "") or "").strip())
            return False, None, f"富邦回報：{message}" if message else "查詢富邦帳務失敗"
        return True, getattr(res, "data", None), ""

    def positions(self) -> dict[str, Any]:
        """台股庫存。回傳 {'ok', 'positions', 'unmapped', 'error'}，形狀同永豐（見 build_positions）。"""
        ok, inventories, error = self._accounting_call("inventories")
        if not ok:
            return {"ok": False, "positions": [], "error": error}
        ok, unrealized, error = self._accounting_call("unrealized_gains_and_loses")
        if not ok:
            # 沒有成本就不能同步：寧可整份失敗，也不要把成本寫成 0
            return {"ok": False, "positions": [], "error": error}
        out = build_positions(inventories, unrealized)
        for item in out["positions"]:
            # 庫存沒有股名；報價有快取，查不到就讓同步端用代碼
            quote = self.quote(item["symbol"])
            if quote:
                item["name"] = quote.get("name")
                item["lastPrice"] = quote.get("price")
        return {"ok": True, "positions": out["positions"], "unmapped": out["unmapped"], "error": ""}

    def bank_balance(self) -> dict[str, Any]:
        """交割戶餘額（交割銀行是台北富邦或 LINE Bank 才查得到）。形狀同永豐，多一個 available。"""
        ok, data, error = self._accounting_call("bank_remain")
        if not ok:
            return {"ok": False, "error": error}
        if isinstance(data, (list, tuple)):
            data = data[0] if data else None
        amount = getattr(data, "balance", None)
        available = getattr(data, "available_balance", None)
        currency = str(getattr(data, "currency", "") or "").strip().upper()
        if isinstance(amount, bool) or not isinstance(amount, (int, float)):
            return {"ok": False, "error": "富邦回傳中找不到交割戶餘額"}
        if currency != "TWD":
            return {"ok": False, "error": f"富邦交割戶幣別不是台幣（{currency or '空白'}），不同步"}
        return {
            "ok": True,
            "currency": currency,
            "amount": float(amount),
            "available": (
                float(available) if isinstance(available, (int, float)) and not isinstance(available, bool) else None
            ),
            "error": "",
        }

    # ---------- 帳務原始回傳（診斷用）----------

    RAW_ACCOUNTING_KINDS = ("unrealized_gains_and_loses", "inventories", "bank_remain")

    def raw_accounting(self) -> dict[str, Any]:
        """把帳務 API 的原始回傳 dump 出來。只用已登入的 session，不會自己登入。

        帳號、分公司代號一律遮掉；SDK 例外原文可能夾帶身分證字號，也先遮過。"""
        with self._lock:
            sdk, account = self._sdk, self._account_obj
        if sdk is None or account is None or not self._logged_in:
            raise FubonNotLoggedIn("富邦尚未登入，請先在設定登入後再試")

        # 選到哪個帳戶：類型與遮過的帳號，看得出是不是挑錯了
        out: dict[str, Any] = {"accounts": [dict(a) for a in self._account_summary]}
        for kind in self.RAW_ACCOUNTING_KINDS:
            fn = getattr(getattr(sdk, "accounting", None), kind, None)
            if fn is None:
                out[kind] = {"ok": False, "error": f"SDK 沒有 accounting.{kind}"}
                continue
            try:
                res = fn(account)
            except Exception as exc:
                out[kind] = {"ok": False, "error": redact.mask_path(f"{type(exc).__name__}: {exc}")}
                continue
            out[kind] = {
                "ok": bool(getattr(res, "is_success", False)),
                "message": redact.mask_path(str(getattr(res, "message", "") or "")),
                "data": _redact_raw(_jsonable(getattr(res, "data", None))),
            }
        return out

    # ---------- 報價 ----------

    def clear_cache(self) -> None:
        with self._lock:
            self._cache.clear()

    def quotes(self, symbols: list[str]) -> dict[str, dict[str, Any] | None]:
        """批次查詢；富邦是逐檔 REST，這裡只是包一層方便與永豐介面一致。"""
        return {str(s): self.quote(str(s)) for s in symbols}

    def quote(self, symbol: str) -> dict[str, Any] | None:
        """回傳個股報價，失敗回 None。結果依 cache_seconds 快取。"""
        symbol = str(symbol).strip()
        if not symbol:
            return None

        now = time.time()
        with self._lock:
            hit = self._cache.get(symbol)
            if hit and now - hit[0] < self.cache_seconds:
                return hit[1]

            # 已登入但行情通道還沒建好（登入是背景執行的，可能被搶先呼叫），
            # 先補建一次就好，不需要整個重新登入
            if self._rest is None and self._logged_in and self._sdk is not None:
                self._init_realtime_locked()

            rest = self._rest

        if rest is None:
            return None

        try:
            raw = rest.intraday.quote(symbol=symbol)
        except Exception:
            return None

        parsed = self._parse_quote(raw)
        if parsed is None:
            return None

        with self._lock:
            self._cache[symbol] = (now, parsed)
        return parsed

    def daily_closes(self, symbol: str, days: int = 21) -> list[tuple[str, float]] | None:
        """最近 `days` 個日曆日的日 K 收盤價 `[(YYYY-MM-DD, 收盤), …]`，舊 → 新。

        給迷你走勢圖補歷史用，永豐沒登入時才用（`runtime._backfill_price_history`）。查詢失敗回 None —— 跟「這段期間
        沒有成交」（空清單）分開，呼叫端才知道要不要晚點再試。不快取：每檔每次後端
        啟動只補一次，由呼叫端控制頻率。"""
        symbol = str(symbol).strip()
        if not symbol:
            return None
        with self._lock:
            if self._rest is None and self._logged_in and self._sdk is not None:
                self._init_realtime_locked()
            rest = self._rest
        if rest is None:
            return None
        today = datetime.now(TAIPEI).date()
        params = {"symbol": symbol, "from": (today - timedelta(days=days)).isoformat(), "to": today.isoformat(), "fields": "close"}
        try:
            # `from` 是保留字，只能用 dict 展開傳
            raw = rest.historical.candles(**params)
        except Exception:
            return None
        return self._parse_candles(raw)

    @staticmethod
    def _parse_candles(raw: Any) -> list[tuple[str, float]] | None:
        d = raw if isinstance(raw, dict) else getattr(raw, "__dict__", None)
        if not isinstance(d, dict):
            return None
        rows = d.get("data")
        if not isinstance(rows, list):
            # 錯誤回應是 {"statusCode": …, "message": …}，沒有 data
            return None
        out: dict[str, float] = {}
        for row in rows:
            if not isinstance(row, dict):
                continue
            day = str(row.get("date") or "")[:10]
            close = row.get("close")
            if len(day) != 10 or isinstance(close, bool) or not isinstance(close, (int, float)):
                continue
            if math.isfinite(close) and close > 0:
                out[day] = float(close)
        return sorted(out.items())

    @staticmethod
    def _parse_quote(raw: Any) -> dict[str, Any] | None:
        if raw is None:
            return None
        d = raw if isinstance(raw, dict) else getattr(raw, "__dict__", None)
        if not isinstance(d, dict):
            return None

        def num(*keys: str) -> float | None:
            for k in keys:
                v = d.get(k)
                if isinstance(v, bool):
                    continue
                if isinstance(v, str):
                    v = v.strip().replace(",", "")
                    if not v:
                        continue
                try:
                    n = float(v)
                except (TypeError, ValueError):
                    continue
                if n == n:  # 排除 NaN
                    return n
            return None

        def positive(*keys: str) -> float | None:
            for k in keys:
                n = num(k)
                if n is not None and n > 0:
                    return n
            return None

        # 盤後 lastPrice 常是 0，真正的收盤在 closePrice。0 不能壓過收盤價，
        # 兩個都沒有就交給證交所／櫃買的收盤後援，不要拿參考價充數。
        price = positive("lastPrice", "closePrice")
        if price is None:
            return None

        prev = num("previousClose", "referencePrice")
        change = num("change")
        change_pct = num("changePercent")
        if change is None and prev:
            change = price - prev
        if change_pct is None and prev:
            change_pct = (price - prev) / prev * 100 if prev else None

        return {
            "symbol": d.get("symbol"),
            "name": d.get("name"),
            "price": price,
            "previousClose": prev,
            "change": change,
            "changePercent": change_pct,
            "openPrice": num("openPrice"),
            "highPrice": num("highPrice"),
            "lowPrice": num("lowPrice"),
            "isClose": bool(d.get("isClose", False)),
            "date": d.get("date"),
            "updatedAt": time.time(),
        }
