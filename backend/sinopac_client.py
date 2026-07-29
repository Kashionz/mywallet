"""永豐金證券 Shioaji API 連線與報價封裝（富邦不可用時的備援來源）。

重點：
- snapshots 是「請求式」查詢且有流量上限，不能當即時推播用，所以這裡一次
  批次查完所有持股，並強制最短快取秒數，避免觸發永豐的流量限制。
- 套件未安裝或登入失敗時不會讓服務崩潰，狀態透過 status() 回報。
"""

from __future__ import annotations

import threading
import time
from typing import Any

# 永豐官方建議不要高頻輪詢 snapshots，這裡設一個保底的快取秒數
MIN_CACHE_SECONDS = 15


class SinopacClient:
    """Thread-safe 的 Shioaji 包裝，含批次報價快取。"""

    name = "sinopac"
    label = "永豐金"

    def __init__(self, cache_seconds: int = MIN_CACHE_SECONDS) -> None:
        self._lock = threading.RLock()
        self._api: Any = None
        self._accounts: list[str] = []
        self._logged_in = False
        self._message = "尚未登入"
        self._cache: dict[str, tuple[float, dict[str, Any]]] = {}
        self._contract_cache: dict[str, Any] = {}
        self._cache_seconds = max(MIN_CACHE_SECONDS, cache_seconds)

    # ---------- 設定 ----------

    @property
    def cache_seconds(self) -> int:
        return self._cache_seconds

    @cache_seconds.setter
    def cache_seconds(self, value: int) -> None:
        self._cache_seconds = max(MIN_CACHE_SECONDS, int(value))

    # ---------- 狀態 ----------

    @staticmethod
    def sdk_available() -> bool:
        try:
            import shioaji  # noqa: F401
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
        api_key: str,
        secret_key: str,
        simulation: bool = False,
    ) -> tuple[bool, str]:
        with self._lock:
            if not api_key or not secret_key:
                self._message = "尚未設定 API Key 或 Secret Key"
                return False, self._message

            try:
                import shioaji as sj
            except Exception as exc:
                self._logged_in = False
                self._message = f"尚未安裝 shioaji 套件，請執行 pip install shioaji（{exc}）"
                return False, self._message

            try:
                self._logout_locked()
                api = sj.Shioaji(simulation=simulation)
                accounts = api.login(api_key=api_key, secret_key=secret_key)
            except Exception as exc:
                self._logged_in = False
                self._message = f"登入失敗：{exc}"
                return False, self._message

            self._api = api
            self._accounts = self._describe_accounts(accounts)
            self._logged_in = True
            self._cache.clear()
            self._contract_cache.clear()

            ok, note = self._wait_contracts_locked()
            self._message = "登入成功" if ok else f"登入成功，但商品檔載入異常：{note}"
            return True, self._message

    def _wait_contracts_locked(self, timeout: float = 30.0) -> tuple[bool, str]:
        """商品檔是背景下載的，等它就緒才能查報價。"""
        deadline = time.time() + timeout
        while time.time() < deadline:
            try:
                stocks = self._api.Contracts.Stocks
                if stocks is not None and stocks.get("2330") is not None:
                    return True, "ok"
            except Exception as exc:
                return False, str(exc)
            time.sleep(0.5)
        return False, "等待商品檔逾時"

    @staticmethod
    def _describe_accounts(accounts: Any) -> list[str]:
        if not accounts:
            return []
        items = accounts if isinstance(accounts, (list, tuple)) else [accounts]
        out: list[str] = []
        for it in items:
            acc = getattr(it, "account_id", None)
            broker = getattr(it, "broker_id", "") or ""
            signed = getattr(it, "signed", None)
            if not acc:
                continue
            label = f"{broker}-{acc}" if broker else str(acc)
            if signed is False:
                label += "（未簽署）"
            out.append(label)
        return out

    def logout(self) -> None:
        with self._lock:
            self._logout_locked()
            self._message = "已登出"

    def _logout_locked(self) -> None:
        if self._api is not None:
            try:
                self._api.logout()
            except Exception:
                pass
        self._api = None
        self._accounts = []
        self._logged_in = False
        self._cache.clear()
        self._contract_cache.clear()

    # ---------- 報價 ----------

    def clear_cache(self) -> None:
        with self._lock:
            self._cache.clear()

    def _contract(self, symbol: str) -> Any:
        if symbol in self._contract_cache:
            return self._contract_cache[symbol]
        try:
            contract = self._api.Contracts.Stocks[symbol]
        except Exception:
            contract = None
        self._contract_cache[symbol] = contract
        return contract

    def quotes(self, symbols: list[str]) -> dict[str, dict[str, Any] | None]:
        """一次查詢多檔（單一 snapshots 請求），回傳 {代碼: 報價或 None}。"""
        symbols = [str(s).strip() for s in symbols if str(s).strip()]
        result: dict[str, dict[str, Any] | None] = {s: None for s in symbols}
        if not symbols:
            return result

        now = time.time()
        pending: list[str] = []

        with self._lock:
            for s in symbols:
                hit = self._cache.get(s)
                if hit and now - hit[0] < self._cache_seconds:
                    result[s] = hit[1]
                else:
                    pending.append(s)
            api = self._api

        if api is None or not pending:
            return result

        with self._lock:
            contracts = []
            wanted: list[str] = []
            for s in pending:
                c = self._contract(s)
                if c is not None:
                    contracts.append(c)
                    wanted.append(s)

        if not contracts:
            return result

        try:
            # 單次請求上限 500 檔，個人持股不會超過，直接一次送出
            snapshots = api.snapshots(contracts)
        except Exception:
            return result

        by_code = {}
        for snap in snapshots or []:
            code = str(getattr(snap, "code", "") or "")
            if code:
                by_code[code] = snap

        with self._lock:
            for s in wanted:
                snap = by_code.get(s)
                parsed = self._parse_snapshot(snap, self._contract_cache.get(s))
                if parsed is not None:
                    self._cache[s] = (now, parsed)
                    result[s] = parsed

        return result

    def quote(self, symbol: str) -> dict[str, Any] | None:
        return self.quotes([symbol]).get(str(symbol).strip())

    @staticmethod
    def _parse_snapshot(snap: Any, contract: Any = None) -> dict[str, Any] | None:
        if snap is None:
            return None

        def num(attr: str) -> float | None:
            v = getattr(snap, attr, None)
            return float(v) if isinstance(v, (int, float)) else None

        price = num("close")
        if price is None:
            return None

        change = num("change_price")
        change_pct = num("change_rate")
        prev = price - change if change is not None else None

        ts = getattr(snap, "ts", None)
        date = None
        if isinstance(ts, (int, float)) and ts > 0:
            # ts 是奈秒
            date = time.strftime("%Y-%m-%d", time.localtime(ts / 1_000_000_000))

        return {
            "symbol": str(getattr(snap, "code", "") or ""),
            "name": getattr(contract, "name", None) if contract is not None else None,
            "price": price,
            "previousClose": prev,
            "change": change,
            "changePercent": change_pct,
            "openPrice": num("open"),
            "highPrice": num("high"),
            "lowPrice": num("low"),
            "isClose": None,
            "date": date,
            "updatedAt": time.time(),
        }
