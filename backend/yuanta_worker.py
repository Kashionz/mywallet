"""元大 SPARK API 的子行程工作者。

為什麼要獨立行程：

1. **回呼收不到** —— SDK 是 .NET 事件驅動，回呼從 .NET 執行緒送來。在 uvicorn 的
   執行緒池裡呼叫時，回呼不會在預期時間內被送達（獨立行程執行完全正常）。
2. **隔離風險** —— CLR 載進後端行程後，元大 DLL 若崩潰會把整個後端帶走；
   另兩家券商是純 Python，不該被這個風險波及。

用法（由 yuanta_client.py 呼叫，不需手動執行）：

    python yuanta_worker.py login
    python yuanta_worker.py positions
    python yuanta_worker.py balance

結果以單行 JSON 印到 stdout，SDK 自己的雜訊都在 stderr。
"""

from __future__ import annotations

import json
import os
import sys
import threading
import time
from pathlib import Path
from typing import Any

BASE_DIR = Path(__file__).resolve().parent
sys.path.insert(0, str(BASE_DIR))

# 結果要以 UTF-8 輸出，否則 Windows 預設碼頁會讓中文變亂碼、父行程解析失敗
for _stream in (sys.stdout, sys.stderr):
    try:
        _stream.reconfigure(encoding="utf-8", errors="replace")
    except Exception:
        pass

import settings  # noqa: E402

LOGIN_OK_CODES = {"0001", "00001"}
LONG_TRADE_KINDS = {0, 3}
TRADE_KIND_LABEL = {0: "現股", 3: "資買", 4: "券賣", 6: "借券"}

LOGIN_HINTS = {
    "0112": "，請向營業員確認 API 是否已開通",
}

_results: dict[str, Any] = {}
_events: dict[str, threading.Event] = {}
_system: list[str] = []
_errors: list[str] = []

# 任何一種回呼進來都會 set，_wait 再自己判斷是結果還是錯誤
_signal = threading.Event()


def _event(key: str) -> threading.Event:
    if key not in _events:
        _events[key] = threading.Event()
    return _events[key]


def _on_response(int_mark: int, dw_index: int, str_index: str, handle: Any, value: Any) -> None:
    """SDK 的事件回呼。

    三種東西會從這裡進來：
    - `intMark == 0`：連線狀態之類的系統訊息。
    - `intMark != 0` 且 `strIndex` 有值：某支查詢的結果，key 就是 strIndex。
    - `intMark != 0` 但 `strIndex` 是空的：**錯誤字串**。登入失敗就是走這條
      （例如 dwIndex=100000「Login 執行異常，登入資料無法取得」）。早期版本直接
      `return` 把它丟掉，於是使用者只會看到 20 秒逾時，看不到真正的原因。
    """
    try:
        if int_mark == 0:
            _system.append(str(value)[:200])
            print(f"[yuanta] {value}", file=sys.stderr)
            return

        key = str(str_index or "")
        if not key:
            text = str(value).strip()
            if text:
                _errors.append(f"{text[:300]}（代碼 {dw_index}）")
                print(f"[yuanta] 錯誤：{text}", file=sys.stderr)
                _signal.set()
            return

        _results[key] = value
        _event(key).set()
        _signal.set()
    except Exception as exc:
        print(f"[yuanta] 回呼失敗：{exc}", file=sys.stderr)


def _wait(key: str, call, timeout: float = 20.0) -> tuple[Any, str]:
    ev = _event(key)
    ev.clear()
    _signal.clear()
    _errors.clear()
    _results.pop(key, None)
    try:
        call()
    except Exception as exc:
        return None, f"{type(exc).__name__}: {exc}"

    deadline = time.monotonic() + timeout
    while True:
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            tail = " / ".join(_system[-4:])
            return None, f"{key} 逾時（{timeout:.0f} 秒）" + (f"：{tail}" if tail else "")
        if not _signal.wait(remaining):
            continue
        _signal.clear()
        if ev.is_set():
            return _results.get(key), ""
        if _errors:
            # SDK 直接把失敗原因丟回來了，沒必要再等到逾時
            return None, _errors[-1]


def _connect(cfg) -> tuple[Any, str, str]:
    """載入 SDK、連線並登入。回傳 (api, account, 錯誤訊息)。"""
    folder = Path(cfg.yuanta_sdk_path).expanduser()
    if not folder.is_absolute():
        folder = (BASE_DIR / folder).resolve()
    if not (folder / "YuantaSparkAPI.dll").exists():
        return None, "", f"找不到 YuantaSparkAPI.dll：{folder}"

    try:
        from pythonnet import load

        load("coreclr")
        import clr

        sys.path.append(str(folder))
        if sys.platform == "win32":
            os.add_dll_directory(str(folder))
        clr.AddReference("YuantaSparkAPI")
        from YuantaOneAPI import (  # type: ignore
            YuantaSparkAPITrader,
            enumEnvironmentMode,
            enumLogType,
        )
    except Exception as exc:
        return None, "", f"載入 SDK 失敗，請確認已安裝 .NET 8：{exc}"

    account = cfg.yuanta_account.strip().upper()
    api = YuantaSparkAPITrader()
    api.SetLogType(enumLogType.COMMON)
    api.OnResponse += _on_response

    mode = enumEnvironmentMode.UAT if cfg.yuanta_simulation else enumEnvironmentMode.PROD
    api.Open(mode)
    time.sleep(3.0)  # 等三條連線都建立

    value, err = _wait("Login", lambda: api.Login(account, cfg.yuanta_password))
    if err:
        return None, "", f"登入失敗：{err}"

    status = getattr(value, "LoginStatus", None)
    code = str(getattr(status, "MsgCode", "") or "")
    content = str(getattr(status, "MsgContent", "") or "")
    if code not in LOGIN_OK_CODES:
        return None, "", f"登入被拒（{code}）：{content}{LOGIN_HINTS.get(code, '')}"

    accounts = []
    try:
        for item in value.LoginList:
            acc = str(getattr(item, "Account", "") or "")
            nm = str(getattr(item, "Name", "") or "")
            if acc:
                accounts.append(f"{acc} {nm}".strip())
    except Exception:
        pass

    _results["__accounts__"] = accounts
    return api, account, ""


def _close(api) -> None:
    for method in ("Close", "Dispose"):
        try:
            getattr(api, method)()
        except Exception:
            pass


def cmd_login(api, account) -> dict[str, Any]:
    return {"ok": True, "accounts": _results.get("__accounts__", []), "message": "登入成功"}


def cmd_positions(api, account) -> dict[str, Any]:
    value, err = _wait("GetStoreSummary", lambda: api.GetStoreSummary(account))
    if err:
        return {"ok": False, "positions": [], "error": err}

    out: list[dict[str, Any]] = []
    skipped: list[str] = []
    try:
        lst = value.StkStoreList
        for i in range(lst.Count):
            row = lst[i]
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

            out.append(
                {
                    "symbol": code,
                    "name": str(getattr(row, "StkName", "") or "").strip() or None,
                    "shares": shares,
                    "avgCost": round(float(getattr(row, "Price", 0) or 0), 4),
                    "costValue": round(float(getattr(row, "Cost", 0) or 0), 2),
                    "lastPrice": float(getattr(row, "MarketPrice", 0) or 0) or None,
                    "pnl": float(getattr(row, "ReturnAmt", 0) or 0),
                    "dividends": None,
                    "detailCount": 0,
                }
            )
    except Exception as exc:
        return {"ok": False, "positions": [], "error": f"解析庫存失敗：{exc}"}

    res: dict[str, Any] = {"ok": True, "positions": out, "error": ""}
    if skipped:
        res["skippedPositions"] = skipped
    return res


def cmd_balance(api, account) -> dict[str, Any]:
    value, err = _wait("GetBankBalance", lambda: api.GetBankBalance(account))
    if err:
        return {"ok": False, "error": err}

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
    }


COMMANDS = {"login": cmd_login, "positions": cmd_positions, "balance": cmd_balance}


def main() -> int:
    command = sys.argv[1] if len(sys.argv) > 1 else "login"
    handler = COMMANDS.get(command)
    if handler is None:
        print(json.dumps({"ok": False, "error": f"未知的指令：{command}"}, ensure_ascii=False))
        return 2

    cfg = settings.load()
    if not cfg.has_yuanta_credentials:
        print(
            json.dumps(
                {"ok": False, "error": "元大帳號、密碼或 SDK 路徑未設定"}, ensure_ascii=False
            )
        )
        return 1

    api, account, err = _connect(cfg)
    if err:
        print(json.dumps({"ok": False, "error": err}, ensure_ascii=False))
        return 1

    try:
        result = handler(api, account)
    except Exception as exc:
        result = {"ok": False, "error": f"{type(exc).__name__}: {exc}"}
    finally:
        _close(api)

    print(json.dumps(result, ensure_ascii=False))
    return 0 if result.get("ok") else 1


if __name__ == "__main__":
    # SDK 的 .NET 執行緒可能在解譯器關閉時還在跑，用 os._exit 避開
    # "could not acquire lock for stdout at interpreter shutdown" 的問題
    code = main()
    sys.stdout.flush()
    sys.stderr.flush()
    os._exit(code)
