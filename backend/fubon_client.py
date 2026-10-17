"""富邦新一代 API（Fubon Neo）—— 行情備援，以及帳務原始回傳的診斷 dump。

此 client 負責登入、報價、日 K 收盤（補迷你走勢圖）；`raw_accounting()` 只給診斷端點用。
SDK 未安裝或登入失敗時，不會讓服務崩潰；狀態會透過 status() 回報給前端。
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


def _friendly_login_error(error: object) -> str:
    """登入狀態會送到前端，不轉送可能夾帶帳號或憑證路徑的 SDK 原文。"""
    text = str(error).lower()
    if "憑證狀態無效" in text:
        return "憑證狀態無效，請在設定確認憑證檔與密碼；若仍失敗，請洽富邦確認憑證狀態"
    if "憑證" in text or "certificate" in text:
        return "憑證驗證失敗，請在設定確認憑證檔與密碼"
    return "登入失敗，請確認富邦帳號、密碼與券商服務狀態"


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
            # 帳務 API 都要傳帳戶物件，留一份下來
            if isinstance(data, (list, tuple)) and data:
                self._account_obj = data[0]
            else:
                self._account_obj = data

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
        self._logged_in = False
        self._cache.clear()

    # ---------- 帳務原始回傳（診斷用）----------

    # 富邦帳務的欄位名沒有文件，同步的欄位對應要照這份原始回傳寫死，不猜候選鍵
    RAW_ACCOUNTING_KINDS = ("unrealized_gains_and_loses", "inventories", "bank_remain")

    def raw_accounting(self) -> dict[str, Any]:
        """把帳務 API 的原始回傳 dump 出來。只用已登入的 session，不會自己登入。

        帳號、分公司代號一律遮掉；SDK 例外原文可能夾帶身分證字號，也先遮過。"""
        with self._lock:
            sdk, account = self._sdk, self._account_obj
        if sdk is None or account is None or not self._logged_in:
            raise FubonNotLoggedIn("富邦尚未登入，請先在設定登入後再試")

        out: dict[str, Any] = {}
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

    # ---------- 報價（帳務已收斂到永豐，此 client 只做行情備援）----------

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
