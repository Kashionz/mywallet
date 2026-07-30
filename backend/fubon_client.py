"""富邦新一代 API（Fubon Neo）連線與報價封裝。

SDK 未安裝或登入失敗時，不會讓服務崩潰；狀態會透過 status() 回報給前端。
"""

from __future__ import annotations

import threading
import time
from pathlib import Path
from typing import Any

CERT_SUFFIXES = (".pfx", ".p12", ".pem", ".cer", ".crt")


def _pick_str(row: dict[str, Any], *keys: str) -> str | None:
    for k in keys:
        v = row.get(k)
        if isinstance(v, str) and v.strip():
            return v.strip()
    return None


def _pick_num(row: dict[str, Any], *keys: str) -> float | None:
    for k in keys:
        v = row.get(k)
        if isinstance(v, bool):
            continue
        if isinstance(v, (int, float)):
            return float(v)
        if isinstance(v, str):
            try:
                return float(v.replace(",", "").strip())
            except ValueError:
                continue
    return None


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
        return {str(k): _jsonable(v, depth + 1) for k, v in attrs.items()}

    # pyo3 / rust binding 的物件沒有 __dict__，改用 dir() 掃公開屬性
    out: dict[str, Any] = {}
    for name in dir(value):
        if name.startswith("_"):
            continue
        try:
            attr = getattr(value, name)
        except Exception:
            continue
        if callable(attr):
            continue
        out[name] = _jsonable(attr, depth + 1)
    return out or str(value)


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
            "accounts": list(self._accounts),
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
            if not account_id or not password:
                self._message = "尚未設定帳號或密碼"
                return False, self._message

            try:
                from fubon_neo.sdk import FubonSDK
            except Exception as exc:  # SDK 未安裝
                self._logged_in = False
                self._message = (
                    "尚未安裝 fubon_neo SDK，請至富邦 API 官網下載 wheel 後 "
                    f"pip install（{exc}）"
                )
                return False, self._message

            resolved = resolve_cert_path(cert_path)
            if resolved and not Path(resolved).exists():
                self._message = f"找不到憑證檔：{resolved}"
                return False, self._message

            try:
                self._logout_locked()
                sdk = FubonSDK()
                res = sdk.login(account_id, password, resolved, cert_password or "")
            except Exception as exc:
                self._logged_in = False
                self._message = f"登入時發生例外：{exc}"
                return False, self._message

            if not getattr(res, "is_success", False):
                self._logged_in = False
                self._message = str(getattr(res, "message", None) or "登入失敗")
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
            self._message = "登入成功" if ok else f"登入成功，但行情初始化失敗：{msg}"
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

    # ---------- 帳務 ----------

    def _account(self) -> Any:
        """取第一個帳戶物件（SDK 的帳務 API 都要傳它）。"""
        with self._lock:
            return self._account_obj

    def positions(self) -> dict[str, Any]:
        """券商庫存。

        優先用 unrealized_gains_and_loses（有成本價），沒有再退回 inventories。
        富邦的欄位名稱沒有公開文件，所以用候選鍵逐一嘗試；對不上的會把原始資料
        一併回傳，方便排查。
        """
        primary = self.raw_accounting("unrealized_gains_and_loses")
        rows = primary.get("data") if primary.get("ok") else None

        if not rows:
            fallback = self.raw_accounting("inventories")
            if not fallback.get("ok"):
                return {"ok": False, "positions": [], "error": fallback.get("error") or "查詢失敗"}
            rows = fallback.get("data")

        if not isinstance(rows, list):
            return {"ok": True, "positions": [], "error": "", "raw": rows}

        out: list[dict[str, Any]] = []
        unmapped: list[Any] = []

        for row in rows:
            if not isinstance(row, dict):
                unmapped.append(row)
                continue

            symbol = _pick_str(row, "stock_no", "symbol", "stockNo", "code")
            shares = _pick_num(row, "tradable_qty", "today_qty", "quantity", "qty", "shares")
            cost = _pick_num(row, "cost_price", "avg_price", "price", "cost")

            if not symbol or not shares:
                unmapped.append(row)
                continue

            out.append(
                {
                    "symbol": symbol,
                    "name": _pick_str(row, "stock_name", "name"),
                    "shares": float(shares),
                    "avgCost": round(float(cost or 0), 4),
                    "costValue": round(float(shares) * float(cost or 0), 2),
                    "lastPrice": _pick_num(row, "last_price", "market_price"),
                    "pnl": _pick_num(row, "unrealized_profit", "unrealized_pl"),
                    "dividends": None,
                    "detailCount": 0,
                }
            )

        result: dict[str, Any] = {"ok": True, "positions": out, "error": ""}
        if unmapped:
            result["unmapped"] = _jsonable(unmapped)[:20]
        return result

    def bank_balance(self) -> dict[str, Any]:
        res = self.raw_accounting("bank_remain")
        if not res.get("ok"):
            return {"ok": False, "error": res.get("error") or "查詢失敗"}

        data = res.get("data")
        if isinstance(data, list) and data:
            data = data[0]
        if not isinstance(data, dict):
            return {"ok": False, "error": "回傳格式無法解析"}

        amount = _pick_num(data, "available_balance", "balance", "amount")
        return {
            "ok": amount is not None,
            "currency": _pick_str(data, "currency") or "TWD",
            "amount": float(amount) if amount is not None else None,
            "account": _pick_str(data, "account"),
            "error": "" if amount is not None else "找不到餘額欄位",
        }

    def raw_accounting(self, kind: str) -> dict[str, Any]:
        """把帳務 API 的原始回傳 dump 出來，用於確認欄位格式。"""
        with self._lock:
            sdk, account = self._sdk, self._account_obj

        if sdk is None or account is None:
            return {"ok": False, "error": "尚未登入富邦"}

        fn = getattr(sdk.accounting, kind, None)
        if fn is None:
            return {"ok": False, "error": f"SDK 沒有 accounting.{kind}"}

        try:
            res = fn(account)
        except Exception as exc:
            return {"ok": False, "error": f"{type(exc).__name__}: {exc}"}

        return {
            "ok": bool(getattr(res, "is_success", True)),
            "message": str(getattr(res, "message", "") or ""),
            "repr": repr(res)[:6000],
            "data": _jsonable(getattr(res, "data", res)),
        }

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

    @staticmethod
    def _parse_quote(raw: Any) -> dict[str, Any] | None:
        if raw is None:
            return None
        d = raw if isinstance(raw, dict) else getattr(raw, "__dict__", None)
        if not isinstance(d, dict) or d.get("message"):
            return None

        def num(*keys: str) -> float | None:
            for k in keys:
                v = d.get(k)
                if isinstance(v, (int, float)):
                    return float(v)
            return None

        price = num("lastPrice", "closePrice", "previousClose", "referencePrice")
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
