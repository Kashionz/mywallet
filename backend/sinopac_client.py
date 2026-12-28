"""永豐金證券 Shioaji API 連線與報價封裝（富邦不可用時的備援來源）。

重點：
- snapshots 是「請求式」查詢且有流量上限，不能當即時推播用，所以這裡一次
  批次查完所有持股，並強制最短快取秒數，避免觸發永豐的流量限制。
- 套件未安裝或登入失敗時不會讓服務崩潰，狀態透過 status() 回報。
"""

from __future__ import annotations

import os
import re
import threading
import time
from datetime import datetime
from pathlib import Path
from typing import Any

from redact import mask_path

# 永豐官方建議不要高頻輪詢 snapshots，這裡設一個保底的快取秒數
MIN_CACHE_SECONDS = 15

# SDK 例外可能含金鑰與帳號；僅依明確的錯誤細節分類，回傳不含機密的提示。
NOT_SIGNED_HINT = "永豐帳號未通過 API 簽署或測試，相關查詢尚未開放"
AUTH_EXPIRED_HINT = "永豐登入狀態已失效，請在設定中手動重新登入"
SESSION_LOST_MESSAGE = "永豐連線已失效（報價查詢遭拒），已暫停自動登入；請在設定中手動重新登入"
DEAL_PERMISSION_HINT = "永豐拒絕委託成交查詢；請確認 API Key 的「交易」權限與證券帳戶綁定"


# 呼叫端等登入的上限。正常登入＋商品檔約 1～5 秒；商品檔本身最多再等 30 秒
LOGIN_TIMEOUT = 45.0
LOGIN_TIMEOUT_MESSAGE = "永豐 SDK 連線逾時；若要更換 API Key 測試，請重啟本機服務"
LOGIN_STUCK_MESSAGE = "前一次永豐 SDK 連線仍卡住；請重啟本機服務後再測試新的 API Key"
# 「重啟本機服務」啟動的後端：自動登入暫停到下次正常開啟 App（不寫檔 —— 寫檔的話維護
# 結束後也永遠不會自己恢復，除非使用者剛好記得去手動登入一次）
PAUSED_MESSAGE = "上次連線逾時，已暫停自動登入；可在設定手動登入，下次開啟 App 會恢復"


def _logout_quietly(api: Any) -> None:
    """收掉一個沒被採用的連線。logout() 也可能卡住，放背景執行緒不等它。"""

    def run() -> None:
        try:
            api.logout()
        except Exception:
            pass

    threading.Thread(target=run, daemon=True, name="sinopac-logout").start()


# 登入失敗的原始錯誤（遮蔽後）寫在這裡；畫面只顯示分類過的提示，判讀時看這份。
# backend/log/ 與 *.log 都在 .gitignore 內。
ERROR_LOG_PATH = Path(__file__).resolve().parent / "log" / "sinopac_error.log"
_ERROR_LOG_MAX_CHARS = 800
# 夠長的英數字串幾乎都是金鑰、token 或簽章，一律遮掉
_LONG_TOKEN = re.compile(r"[A-Za-z0-9+/=_\-]{20,}")


def _redact_error(text: str, *secrets: str) -> str:
    """去掉已知機密、身分證字號與疑似金鑰的長字串，只留判讀錯誤需要的文字。"""
    out = text
    for secret in secrets:
        secret = (secret or "").strip()
        if len(secret) >= 4:
            out = out.replace(secret, "<redacted>")
    out = _LONG_TOKEN.sub("<redacted>", out)
    out = mask_path(out)
    out = " ".join(out.split())
    if len(out) > _ERROR_LOG_MAX_CHARS:
        out = out[:_ERROR_LOG_MAX_CHARS] + "…"
    return out


def _log_raw_error(context: str, exc: BaseException, *secrets: str) -> None:
    """把遮蔽後的 SDK 原始錯誤印到 stdout 並附加到 ERROR_LOG_PATH；寫檔失敗不影響登入流程。"""
    detail = _redact_error(str(exc), *secrets)
    line = f"{datetime.now().isoformat(timespec='seconds')} {context} {type(exc).__name__}: {detail}"
    print(f"[mywallet] 永豐{context}原始錯誤：{type(exc).__name__}: {detail}")
    try:
        ERROR_LOG_PATH.parent.mkdir(parents=True, exist_ok=True)
        with ERROR_LOG_PATH.open("a", encoding="utf-8") as fh:
            fh.write(line + "\n")
    except OSError:
        pass


def _friendly_error(exc: Exception, *, deal_query: bool = False) -> str:
    text = str(exc)
    lower = text.lower()
    if "key:" in lower and "not exist" in lower:
        return "API Key 不存在或無效，請在設定確認永豐 API Key"
    if "not match signature" in lower:
        return "API Key 與 Secret Key 不相符，請在設定確認兩者配對"
    if "ip:" in lower and "not allow" in lower:
        return "目前 IP 不在 API Key 的允許清單，請檢查永豐 API 管理頁面"
    if "token doesn't have production permission" in lower:
        return "這把 API Key 未開通正式環境權限"
    if "key:" in lower and "is expired" in lower:
        return "這把 API Key 已過期，請檢查永豐 API 管理頁面"
    if "account not acceptable" in lower:
        return NOT_SIGNED_HINT
    if any(marker in lower for marker in (
        "token is expired", "not provided authenticated token", "could not validate credentials",
    )):
        return AUTH_EXPIRED_HINT
    if "token doesn't have permission" in lower or "shioajipermissionerror" in lower:
        return DEAL_PERMISSION_HINT if deal_query else "永豐拒絕這項 API 查詢，請確認金鑰的功能權限與帳戶綁定"
    if "401" in lower:
        return "永豐認證或查詢遭拒（401）；請檢查登入狀態、金鑰、IP 限制及功能權限"
    if "406" in lower:
        return "永豐拒絕這項請求（406）；請檢查金鑰效期與帳戶狀態"
    # SDK 的原始訊息可能包含完整 API Key；狀態會顯示在畫面與 API 回應中。
    return "券商連線或查詢失敗，請檢查永豐設定與服務狀態"


def _is_auth_failure(exc: Exception) -> bool:
    """查詢被永豐以認證理由拒絕：連線已不能用，不是暫時的網路問題。"""
    lower = str(exc).lower()
    return "401" in lower or any(marker in lower for marker in (
        "token is expired", "not provided authenticated token", "could not validate credentials",
    ))


class SinopacClient:
    """Thread-safe 的 Shioaji 包裝，含批次報價快取。"""

    name = "sinopac"
    label = "永豐金"

    def __init__(self, cache_seconds: int = MIN_CACHE_SECONDS) -> None:
        self._lock = threading.RLock()
        self._login_gate = threading.Lock()
        self._login_timed_out = False
        # 桌面殼層因 SDK 卡住而重啟後端時，不讓行情輪詢再次自動登入（只到這個後端結束）。
        self._retry_blocked = os.environ.get("MYWALLET_SKIP_SINOPAC_AUTO_LOGIN") == "1"
        self._generation = 0
        self._api: Any = None
        self._accounts: list[str] = []
        self._logged_in = False
        self._message = PAUSED_MESSAGE if self._retry_blocked else "尚未登入"
        self._cache: dict[str, tuple[float, dict[str, Any]]] = {}
        self._contract_cache: dict[str, Any] = {}
        # 上一次印出的非認證報價錯誤，避免每次輪詢都洗版
        self._quote_error = ""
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
            "accounts": ["已連結帳戶" for _ in self._accounts],
            "restartRequired": self._login_timed_out and self._login_gate.locked(),
            "retryBlocked": self._retry_blocked,
        }

    # ---------- 登入／登出 ----------

    def login(self, api_key: str, secret_key: str) -> tuple[bool, str]:
        # SDK 的 Solace 連線偶爾不返回（永豐夜間／週末維護時 login() 會無限重試，
        # 每 10 秒印一行 solClient_session_connect timed out）。登入放在背景執行緒，
        # 呼叫端最多等 LOGIN_TIMEOUT 秒；原生呼叫無法安全地從 Python 終止，
        # 逾時後由桌面殼層結束持有 SDK 的後端行程。
        # 閘門要等執行緒真的結束才放 —— 不在它還卡著時發起第二次登入（券商有限制
        # 連線與登入次數）。
        if not self._login_gate.acquire(blocking=False):
            return False, LOGIN_STUCK_MESSAGE if self._login_timed_out else "永豐仍在連線中，請稍後查看狀態，勿重複登入"
        self._login_timed_out = False
        result: list[tuple[bool, str]] = []

        def run() -> None:
            try:
                outcome = self._login_once(api_key, secret_key)
                if not outcome[0]:
                    # 登入遭拒後由使用者判讀錯誤；行情輪詢不得隔一分鐘再送一次。
                    with self._lock:
                        self._retry_blocked = True
                result.append(outcome)
            except Exception as exc:  # noqa: BLE001 — 背景執行緒不能無聲死掉
                _log_raw_error("登入", exc, api_key, secret_key)
                message = f"永豐登入失敗：{_friendly_error(exc)}"
                with self._lock:
                    self._message = message
                    self._retry_blocked = True
                result.append((False, message))
            finally:
                self._login_timed_out = False
                self._login_gate.release()

        worker = threading.Thread(target=run, daemon=True, name="sinopac-login")
        worker.start()
        worker.join(LOGIN_TIMEOUT)
        if result:
            return result[0]
        with self._lock:
            if result:  # 剛好在逾時那一刻登入完成
                return result[0]
            self._login_timed_out = True
            self._retry_blocked = True
            self._message = LOGIN_TIMEOUT_MESSAGE
        return False, LOGIN_TIMEOUT_MESSAGE

    def _login_once(self, api_key: str, secret_key: str) -> tuple[bool, str]:
        with self._lock:
            if not api_key or not secret_key:
                self._message = "尚未設定 API Key 或 Secret Key"
                return False, self._message

            self._message = "連線中"

            try:
                import shioaji as sj
            except Exception as exc:
                self._logged_in = False
                self._message = "未安裝 shioaji，請執行 pip install shioaji"
                return False, self._message

            self._logout_locked()
            generation = self._generation

        # 呼叫 SDK 時不握 _lock：login() 可能卡很久，握著鎖會讓報價、帳務、
        # 登出（含關閉後端）全部排在後面。
        try:
            # 資產同步只查真實庫存；舊 config.ini 的 simulation 設定不再使用。
            api = sj.Shioaji(simulation=False)
            # 本 App 不接收委託／成交推播；避免建立不需要的交易事件訂閱。
            accounts = api.login(
                api_key=api_key, secret_key=secret_key, subscribe_trade=False
            )
        except Exception as exc:
            _log_raw_error("登入", exc, api_key, secret_key)
            message = f"登入失敗：{_friendly_error(exc)}"
            with self._lock:
                if generation == self._generation:
                    self._logged_in = False
                    self._message = message
                return False, message

        # 商品檔是背景下載的：就緒之前不發布 api，免得報價先把「查不到」快取起來
        ok, note = self._wait_contracts(api)

        with self._lock:
            if generation != self._generation:
                # 等待期間使用者登出或重新設定了：這個連線不要了
                _logout_quietly(api)
                return False, "已登出"
            self._api = api
            self._accounts = self._describe_accounts(accounts)
            self._logged_in = True
            self._retry_blocked = False
            self._cache.clear()
            self._contract_cache.clear()
            self._message = "登入成功" if ok else f"已登入，商品檔異常：{note}"
            return True, self._message

    @staticmethod
    def _wait_contracts(api: Any, timeout: float = 30.0) -> tuple[bool, str]:
        """商品檔是背景下載的，等它就緒才能查報價。"""
        deadline = time.time() + timeout
        while time.time() < deadline:
            try:
                stocks = api.Contracts.Stocks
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
            self._retry_blocked = True
            self._message = "已登出"

    def _logout_locked(self) -> None:
        # 還在路上的登入回來時看到 generation 變了，就自己收掉
        self._generation += 1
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

    # ---------- 帳務 ----------

    def deal_records(self) -> dict[str, Any]:
        """只讀查詢永豐當日委託成交回報；不訂閱事件，也不送任何委託。"""
        with self._lock:
            api = self._api
        if api is None:
            return {"ok": False, "records": [], "error": "尚未登入永豐"}
        try:
            records = api.order_deal_records()
        except Exception as exc:
            return {"ok": False, "records": [], "error": _friendly_error(exc, deal_query=True)}
        if records is None:
            return {"ok": False, "records": [], "error": "永豐未回傳委託成交紀錄"}
        return {"ok": True, "records": list(records), "error": ""}

    def positions(self) -> dict[str, Any]:
        """券商庫存。回傳 {'ok':bool, 'positions':[...], 'error':str}

        以「股」為單位查詢（Unit.Share），`price` 是每股平均成本。
        每筆再用 list_position_detail 取分批明細，順便把 ex_dividends 加總起來。
        """
        with self._lock:
            api = self._api
            if api is None:
                return {"ok": False, "positions": [], "error": "尚未登入永豐"}

        try:
            from shioaji import Unit

            account = api.stock_account
            if account is None:
                return {"ok": False, "positions": [], "error": "沒有可用的證券帳戶"}
            raw = api.list_positions(account, unit=Unit.Share)
        except Exception as exc:
            return {"ok": False, "positions": [], "error": _friendly_error(exc)}

        out: list[dict[str, Any]] = []
        unmapped: list[dict[str, Any]] = []
        for p in raw or []:
            code = str(getattr(p, "code", "") or "")
            shares = float(getattr(p, "quantity", 0) or 0)
            if not code or shares <= 0:
                continue

            avg_cost = float(getattr(p, "price", 0) or 0)
            if avg_cost <= 0:
                # 寧可不同步，也不要把缺成本（如匯撥）的部位寫成成本 0（與富邦一致）
                unmapped.append({"symbol": code, "shares": shares, "reason": "券商未回報買進均價"})
                continue
            contract = self._contract(code) if api is not None else None

            item: dict[str, Any] = {
                "symbol": code,
                "name": getattr(contract, "name", None),
                "shares": shares,
                "avgCost": round(avg_cost, 4),
                "costValue": round(shares * avg_cost, 2),
                "lastPrice": float(getattr(p, "last_price", 0) or 0) or None,
                "pnl": float(getattr(p, "pnl", 0) or 0),
                "dividends": None,
                "detailCount": 0,
            }

            # 明細是加值資訊，抓不到就算了，不要讓整個同步失敗
            try:
                details = api.list_position_detail(account, detail_id=getattr(p, "id", 0))
                div = 0.0
                for d in details or []:
                    div += float(getattr(d, "ex_dividends", 0) or 0)
                item["dividends"] = round(div, 2)
                item["detailCount"] = len(details or [])
            except Exception:
                pass

            out.append(item)

        return {"ok": True, "positions": out, "unmapped": unmapped, "error": ""}

    def bank_balance(self) -> dict[str, Any]:
        """永豐交割帳戶餘額。"""
        with self._lock:
            api = self._api
            if api is None:
                return {"ok": False, "error": "尚未登入永豐"}
        try:
            bal = api.account_balance()
        except Exception as exc:
            return {"ok": False, "error": _friendly_error(exc)}

        if isinstance(bal, (list, tuple)):
            bal = bal[0] if bal else None

        # shioaji 查詢失敗時**不會 raise**，而是回一個帶 errmsg／status 的物件，
        # acc_balance 可能是 0。這個值會被拿去覆寫現金帳戶，錯誤當成 0 寫進去，
        # 資產就憑空少一截 —— 所以先看錯誤欄位。
        errmsg = str(getattr(bal, "errmsg", "") or "").strip()
        status = getattr(bal, "status", None)
        status_name = str(getattr(status, "name", status) or "")
        if errmsg:
            return {"ok": False, "error": f"永豐回報：{errmsg}"}
        if status_name and status_name not in ("Fetched", "FetchStatus.Fetched"):
            return {"ok": False, "error": f"永豐尚未回傳餘額（{status_name}）"}

        amount = getattr(bal, "acc_balance", None)

        return {
            "ok": amount is not None,
            "currency": "TWD",
            "amount": float(amount) if isinstance(amount, (int, float)) else None,
            "error": "" if amount is not None else "回傳中找不到 acc_balance",
        }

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
        except Exception as exc:
            self._on_quote_error(api, exc)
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

    def _on_quote_error(self, api: Any, exc: Exception) -> None:
        """報價查詢失敗。認證遭拒代表 session 已被永豐收掉（例如夜間 401 斷線），
        不能再回報「已登入」—— 否則畫面亮綠燈、價格卻靜靜退回昨天收盤。
        只在本機標記斷線並暫停自動登入，不自動重登（券商會鎖帳號）。"""
        friendly = _friendly_error(exc)
        if not _is_auth_failure(exc):
            # SDK 原文可能含金鑰，只印例外類別與過濾後的訊息；同一種錯誤只印一次
            note = f"{type(exc).__name__}：{friendly}"
            with self._lock:
                if note == self._quote_error:
                    return
                self._quote_error = note
            print(f"[mywallet] 永豐報價查詢失敗（{note}）")
            return

        with self._lock:
            if self._api is not api:
                # 查詢途中使用者已重新登入或登出，這個錯誤屬於舊連線
                return
            self._generation += 1
            self._api = None
            self._accounts = []
            self._logged_in = False
            self._retry_blocked = True
            self._cache.clear()
            self._contract_cache.clear()
            self._message = SESSION_LOST_MESSAGE
        print(f"[mywallet] 永豐報價遭拒，已標記斷線：{type(exc).__name__}：{friendly}")
        _logout_quietly(api)

    def daily_closes(
        self, symbols: list[str], days: int = 7, max_lookback: int = 14
    ) -> dict[str, list[tuple[str, float]]] | None:
        """最近 `days` 個交易日的收盤價 `{代碼: [(YYYY-MM-DD, 收盤), …]}`，舊 → 新。

        給迷你走勢圖補歷史用，有登入時優先於富邦（`runtime._backfill_price_history`）。
        用 `daily_quotes(date)`：一次回傳**那一天全市場**的日 K，所以請求數只跟天數有關、
        跟持股檔數無關（`kbars` 是逐檔的 1 分鐘 K，量大又要自己推收盤）。從昨天往回查，
        湊滿 `days` 個有資料的交易日就停；週末與休市日回空，最多往回 `max_lookback` 天。
        歷史查詢也算在永豐的每日流量裡，呼叫端要控制頻率。

        沒登入、或每一天都查失敗回 None（跟「查到了但這些代碼都沒有成交」分開）。"""
        wanted = {str(s).strip() for s in symbols if str(s).strip()}
        with self._lock:
            api = self._api
        if api is None or not wanted:
            return None
        from datetime import datetime, timedelta, timezone

        day = datetime.now(timezone(timedelta(hours=8))).date()
        out: dict[str, dict[str, float]] = {}
        found = failed = 0
        for _ in range(max_lookback):
            day -= timedelta(days=1)
            if day.weekday() >= 5:
                continue
            try:
                raw = api.daily_quotes(date=day)
            except Exception:
                failed += 1
                continue
            got = self._daily_quote_closes(raw, wanted)
            if not got:
                continue  # 休市日，或這天這些代碼都沒有成交
            found += 1
            for symbol, (iso, close) in got.items():
                out.setdefault(symbol, {})[iso] = close
            if found >= days:
                break
        if not found and failed:
            return None
        return {symbol: sorted(points.items()) for symbol, points in out.items()}

    @staticmethod
    def _daily_quote_closes(raw: Any, wanted: set[str]) -> dict[str, tuple[str, float]]:
        """`DailyQuotes`（欄位式：Date／Code／Close 各一條清單）→ `{代碼: (日期, 收盤)}`。"""

        def column(name: str) -> list[Any]:
            value = raw.get(name) if isinstance(raw, dict) else getattr(raw, name, None)
            return list(value) if isinstance(value, (list, tuple)) else []

        out: dict[str, tuple[str, float]] = {}
        for d, code, close in zip(column("Date"), column("Code"), column("Close")):
            symbol = str(code).strip()
            if symbol not in wanted or isinstance(close, bool) or not isinstance(close, (int, float)):
                continue
            if close != close or close <= 0:  # NaN、0 都不是收盤價
                continue
            iso = d.isoformat() if hasattr(d, "isoformat") else str(d)[:10]
            if len(iso) == 10:
                out[symbol] = (iso, float(close))
        return out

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
        # 沒成交時 close 是 0。那不是價格，留給收盤價後援。
        if price is None or price <= 0:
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
