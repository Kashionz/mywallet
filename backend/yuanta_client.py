"""元大 SPARK API 帳務封裝。

跟富邦、永豐不同，元大的 SDK 是 .NET 8 元件（YuantaSparkAPI.dll），Python 端靠
pythonnet 橋接，而且**呼叫是事件驅動的** —— `GetStoreSummary()` 只回傳 bool，真正
的資料要從 `OnResponse` 回呼拿。這裡用 Event + 結果緩衝把它轉成跟另兩家一致的
同步介面。

前置條件：
1. 已完成元大 API 簽署、測試上傳，並由營業員開通
2. 安裝 .NET 8 執行環境與 `pip install pythonnet`
3. 下載 SDK 解壓到某個目錄，路徑填在 config.ini 的 [yuanta] sdk_path
4. 元大憑證已匯入 Windows 憑證存放區

這個 App 只用元大的帳務功能（庫存與餘額），不下單、不取行情。
"""

from __future__ import annotations

import os
import sys
import threading
import time
from pathlib import Path
from typing import Any, Callable

# 登入成功的訊息代碼（文件上兩種都可能出現）
LOGIN_OK_CODES = {"0001", "00001"}

# 交易種類：0 現股、3 資買、4 券賣、6 借券
LONG_TRADE_KINDS = {0, 3}
TRADE_KIND_LABEL = {0: "現股", 3: "資買", 4: "券賣", 6: "借券"}

DEFAULT_TIMEOUT = 15.0

BASE_DIR = Path(__file__).resolve().parent


class YuantaClient:
    """Thread-safe 的元大 SPARK API 包裝（僅帳務）。"""

    name = "yuanta"
    label = "元大"

    def __init__(self) -> None:
        self._lock = threading.RLock()
        self._api: Any = None
        self._account = ""
        self._logged_in = False
        self._message = "尚未登入"
        self._accounts: list[str] = []

        # strIndex -> 最近一次回應
        self._results: dict[str, Any] = {}
        self._events: dict[str, threading.Event] = {}
        # pythonnet 的事件處理器必須保持參照，否則會被 GC 掉
        self._handler: Any = None
        self._sdk_loaded = False

    # ---------- SDK 載入 ----------

    def _ensure_sdk(self, sdk_path: str) -> tuple[bool, str]:
        """把 .NET runtime 與 YuantaSparkAPI.dll 載進來。

        刻意延遲到登入時才做 —— 在 process 內啟動 CLR 成本不低，沒用到元大就不該付。
        """
        if self._sdk_loaded:
            return True, "ok"

        # 相對路徑以 backend/ 為基準；os.add_dll_directory 只接受絕對路徑
        folder = Path(sdk_path).expanduser()
        if not folder.is_absolute():
            folder = (BASE_DIR / folder).resolve()
        else:
            folder = folder.resolve()

        if not folder.is_dir():
            return False, f"找不到 SDK 目錄：{folder}"
        if not (folder / "YuantaSparkAPI.dll").exists():
            return False, f"{folder} 裡沒有 YuantaSparkAPI.dll"

        try:
            from pythonnet import load

            load("coreclr")
        except Exception as exc:
            return False, f"載入 .NET 執行環境失敗（是否已安裝 .NET 8？）：{exc}"

        try:
            import clr  # noqa: F401

            sys.path.append(str(folder))
            if sys.platform == "win32":
                os.add_dll_directory(str(folder))
            clr.AddReference("YuantaSparkAPI")
        except Exception as exc:
            return False, f"載入 YuantaSparkAPI.dll 失敗：{exc}"

        self._sdk_loaded = True
        return True, "ok"

    # ---------- 狀態 ----------

    @staticmethod
    def sdk_available() -> bool:
        try:
            import pythonnet  # noqa: F401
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

    # ---------- 事件轉同步 ----------

    def _event(self, key: str) -> threading.Event:
        with self._lock:
            if key not in self._events:
                self._events[key] = threading.Event()
            return self._events[key]

    def _on_response(self, int_mark: int, dw_index: int, str_index: str, handle: Any, value: Any):
        """SDK 的統一回呼。把結果丟進緩衝並喚醒等待中的呼叫。"""
        try:
            key = str(str_index or "")
            if not key:
                return
            with self._lock:
                self._results[key] = value
            self._event(key).set()
        except Exception as exc:  # 回呼裡千萬不能讓例外逃出去
            print(f"[mywallet] 元大回呼處理失敗：{exc}")

    def _request(
        self,
        key: str,
        call: Callable[[], Any],
        timeout: float = DEFAULT_TIMEOUT,
    ) -> tuple[Any, str]:
        """發一個請求並等它的回應。回傳 (結果, 錯誤訊息)。"""
        event = self._event(key)
        event.clear()
        with self._lock:
            self._results.pop(key, None)

        try:
            ok = call()
        except Exception as exc:
            return None, f"{type(exc).__name__}: {exc}"

        if ok is False:
            return None, f"{key} 呼叫被 SDK 拒絕"

        if not event.wait(timeout):
            return None, f"等待 {key} 回應逾時（{timeout:.0f} 秒）"

        with self._lock:
            return self._results.get(key), ""

    # ---------- 登入／登出 ----------

    def login(
        self,
        account: str,
        password: str,
        sdk_path: str,
        simulation: bool = False,
    ) -> tuple[bool, str]:
        with self._lock:
            if not account or not password:
                self._message = "尚未設定元大帳號或密碼"
                return False, self._message
            if not sdk_path:
                self._message = "尚未設定元大 SDK 路徑（config.ini 的 [yuanta] sdk_path）"
                return False, self._message

            ok, msg = self._ensure_sdk(sdk_path)
            if not ok:
                self._logged_in = False
                self._message = msg
                return False, msg

            try:
                from YuantaOneAPI import (  # type: ignore
                    YuantaSparkAPITrader,
                    enumEnvironmentMode,
                    enumLogType,
                )
            except Exception as exc:
                self._logged_in = False
                self._message = f"匯入 YuantaOneAPI 失敗：{exc}"
                return False, self._message

            try:
                self._shutdown_locked()

                api = YuantaSparkAPITrader()
                api.SetLogType(enumLogType.COMMON)

                # 保留參照，避免處理器被 GC
                self._handler = self._on_response
                api.OnResponse += self._handler

                mode = enumEnvironmentMode.UAT if simulation else enumEnvironmentMode.PROD
                api.Open(mode)
                time.sleep(1.0)  # SDK 需要一點時間建立連線

                self._api = api
                self._account = account.strip().upper()
            except Exception as exc:
                self._logged_in = False
                self._message = f"建立連線失敗：{exc}"
                return False, self._message

        value, err = self._request("Login", lambda: self._api.Login(self._account, password))
        if err:
            self._logged_in = False
            self._message = f"登入失敗：{err}"
            return False, self._message

        code = str(getattr(getattr(value, "LoginStatus", None), "MsgCode", "") or "")
        content = str(getattr(getattr(value, "LoginStatus", None), "MsgContent", "") or "")

        if code not in LOGIN_OK_CODES:
            self._logged_in = False
            self._message = f"登入被拒（{code}）：{content}"
            return False, self._message

        accounts: list[str] = []
        try:
            for item in value.LoginList:
                acc = str(getattr(item, "Account", "") or "")
                name = str(getattr(item, "Name", "") or "")
                if acc:
                    accounts.append(f"{acc} {name}".strip())
        except Exception:
            pass

        with self._lock:
            self._logged_in = True
            self._accounts = accounts
            self._message = "登入成功"
        return True, self._message

    def logout(self) -> None:
        with self._lock:
            self._shutdown_locked()
            self._message = "已登出"

    def _shutdown_locked(self) -> None:
        if self._api is not None:
            try:
                if self._handler is not None:
                    self._api.OnResponse -= self._handler
            except Exception:
                pass
            for method in ("Close", "Dispose"):
                try:
                    getattr(self._api, method)()
                except Exception:
                    pass
        self._api = None
        self._handler = None
        self._logged_in = False
        self._accounts = []
        self._results.clear()

    # ---------- 帳務 ----------

    def positions(self) -> dict[str, Any]:
        """股票庫存綜合總表。只取現股與資買，券賣／借券不列入持倉。"""
        with self._lock:
            api, account = self._api, self._account
        if api is None:
            return {"ok": False, "positions": [], "error": "尚未登入元大"}

        value, err = self._request("GetStoreSummary", lambda: api.GetStoreSummary(account))
        if err:
            return {"ok": False, "positions": [], "error": err}

        out: list[dict[str, Any]] = []
        skipped: list[str] = []

        try:
            stk_list = value.StkStoreList
            for i in range(stk_list.Count):
                row = stk_list[i]
                code = str(getattr(row, "StkCode", "") or "").strip()
                shares = float(getattr(row, "StockQty", 0) or 0)
                if not code or shares <= 0:
                    continue

                kind = int(getattr(row, "TradeKind", 0) or 0)
                if kind not in LONG_TRADE_KINDS:
                    skipped.append(f"{code}（{TRADE_KIND_LABEL.get(kind, kind)}）")
                    continue

                currency = str(getattr(row, "CurrencyType", "TWD") or "TWD").strip()
                if currency and currency != "TWD":
                    skipped.append(f"{code}（{currency}）")
                    continue

                avg_cost = float(getattr(row, "Price", 0) or 0)
                out.append(
                    {
                        "symbol": code,
                        "name": str(getattr(row, "StkName", "") or "").strip() or None,
                        "shares": shares,
                        "avgCost": round(avg_cost, 4),
                        "costValue": round(float(getattr(row, "Cost", 0) or 0), 2),
                        "lastPrice": float(getattr(row, "MarketPrice", 0) or 0) or None,
                        "pnl": float(getattr(row, "ReturnAmt", 0) or 0),
                        "dividends": None,
                        "detailCount": 0,
                    }
                )
        except Exception as exc:
            return {"ok": False, "positions": [], "error": f"解析庫存失敗：{exc}"}

        result: dict[str, Any] = {"ok": True, "positions": out, "error": ""}
        if skipped:
            result["skippedPositions"] = skipped
        return result

    def bank_balance(self) -> dict[str, Any]:
        """銀行餘額查詢。"""
        with self._lock:
            api, account = self._api, self._account
        if api is None:
            return {"ok": False, "error": "尚未登入元大"}

        value, err = self._request("GetBankBalance", lambda: api.GetBankBalance(account))
        if err:
            return {"ok": False, "error": err}

        # 欄位名稱沒有公開文件，用候選鍵逐一嘗試
        amount = None
        for attr in ("Balance", "BankBalance", "AvailableBalance", "Amount"):
            v = getattr(value, attr, None)
            if isinstance(v, (int, float)):
                amount = float(v)
                break

        if amount is None:
            try:
                lst = getattr(value, "BankBalanceList", None)
                if lst is not None and lst.Count > 0:
                    row = lst[0]
                    for attr in ("Balance", "AvailableBalance", "Amount"):
                        v = getattr(row, attr, None)
                        if isinstance(v, (int, float)):
                            amount = float(v)
                            break
            except Exception:
                pass

        return {
            "ok": amount is not None,
            "currency": "TWD",
            "amount": amount,
            "error": "" if amount is not None else "回傳中找不到餘額欄位",
            "raw": repr(value)[:800] if amount is None else None,
        }
