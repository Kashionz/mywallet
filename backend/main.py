"""MyWallet 後端服務。

啟動：python main.py
預設監聽 http://127.0.0.1:8756（可在 config.ini 調整）

行情來源：富邦新一代 API 為主，永豐金 Shioaji 為備援。
"""

from __future__ import annotations

import sys
import threading
from contextlib import asynccontextmanager
from typing import Any

from fastapi import Body, FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware

import brokers
import fx
import history
import portfolio
import settings
import sync
import trades
from cloud_agent import AGENT
from fubon_client import resolve_cert_path
from market_data import MarketDataHub
from yuanta_client import YuantaClient

if sys.platform == "win32":
    try:
        sys.stdout.reconfigure(encoding="utf-8")
        sys.stderr.reconfigure(encoding="utf-8")
    except Exception:
        pass

CFG = settings.load()
HUB = MarketDataHub(CFG)

# 元大只提供帳務（庫存、餘額），不參與行情，所以不放進 MarketDataHub
YUANTA = YuantaClient()


def account_client(name: str):
    """能查庫存的券商用戶端。行情用 HUB，帳務走這裡。"""
    if name == "yuanta":
        return YUANTA
    return HUB.client(name)


ACCOUNT_PROVIDERS = ("fubon", "sinopac", "yuanta")


@asynccontextmanager
async def lifespan(_app: FastAPI):
    # 讓 hub 在偵測到連線失效時能自己重登
    HUB.set_login_handlers(fubon=_login_fubon, sinopac=_login_sinopac)
    threading.Thread(target=_auto_login, daemon=True, name="market-login").start()
    # [cloud] enabled = false 時這裡什麼都不會起來，本機行為完全不變
    AGENT.configure(CFG)
    yield
    AGENT.stop()
    HUB.fubon.logout()
    HUB.sinopac.logout()
    YUANTA.logout()


app = FastAPI(title="MyWallet API", version="1.1.0", lifespan=lifespan)
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=False,
    allow_methods=["*"],
    allow_headers=["*"],
)


# --------------------------------------------------------------------------
# 共用
# --------------------------------------------------------------------------


def _reload_config() -> None:
    global CFG
    CFG = settings.load()
    HUB.apply_config(CFG)
    AGENT.configure(CFG)


def _rates() -> dict[str, Any]:
    return fx.get_rates(CFG.fallback_jpy_twd, CFG.fallback_usd_twd, CFG.fx_cache_minutes)


def _snapshot() -> dict[str, Any]:
    data = portfolio.load()
    symbols = sorted({str(s.get("symbol")) for s in data.get("stocks", []) if s.get("symbol")})
    quotes = HUB.quotes(symbols)
    rate_info = _rates()

    conn = HUB.status()

    # 永豐有流量上限，實際生效的間隔會比設定值長，回報真實值給前端顯示
    effective = CFG.refresh_seconds
    if conn["activeProvider"] == settings.PROVIDER_SINOPAC:
        effective = max(effective, HUB.sinopac.cache_seconds)

    result = portfolio.compute(
        data,
        quotes,
        rate_info["rates"],
        fee_discount=CFG.fee_discount,
        min_fee=CFG.min_fee,
    )
    result["fx"] = rate_info
    result["fees"] = {"discount": CFG.fee_discount, "minFee": CFG.min_fee}
    result["connection"] = conn
    result["refreshSeconds"] = effective
    # 能力由後端宣告，前端據此決定要不要顯示同步／券商登入的入口。
    # 本機有券商 SDK 所以恆為 True；雲端的 requirements.txt 永遠不會有券商 SDK
    # 所以那邊恆為 False。前端不去猜「我跑在哪」。
    result["capabilities"] = {"brokerActions": True, "edit": True}

    # 推送搭這裡的便車，一次都不會多打券商。offer() 只把最新結果放進單槽暫存，
    # 實際送出在背景執行緒 —— 雲端慢不能拖慢使用者按下的這一次重新整理。
    AGENT.offer(result, history.record(result))
    return result


def _login_fubon() -> tuple[bool, str]:
    if not CFG.has_fubon_credentials:
        return False, "尚未設定富邦帳號"
    return HUB.fubon.login(CFG.account_id, CFG.password, CFG.cert_path, CFG.cert_password)


def _ensure_account_login(provider: str) -> bool:
    """要查帳務時才登入。元大不在 HUB 裡，所以獨立處理。"""
    if provider == "yuanta":
        if YUANTA.status()["logged_in"]:
            return True
        ok, msg = _login_yuanta()
        if not ok:
            print(f"[mywallet] 元大登入失敗：{msg}")
        return ok
    return HUB.ensure_logged_in(provider)


def _login_yuanta() -> tuple[bool, str]:
    if not CFG.has_yuanta_credentials:
        return False, "尚未設定元大帳號、密碼或 SDK 路徑"
    return YUANTA.login(
        CFG.yuanta_account,
        CFG.yuanta_password,
        CFG.yuanta_sdk_path,
        CFG.yuanta_simulation,
    )


def _login_sinopac() -> tuple[bool, str]:
    if not CFG.has_sinopac_credentials:
        return False, "尚未設定永豐 API Key"
    return HUB.sinopac.login(
        CFG.sinopac_api_key, CFG.sinopac_secret_key, CFG.sinopac_simulation
    )


def _auto_login() -> None:
    """依設定的模式自動登入。auto 模式下富邦失敗才會去登永豐。"""
    if not CFG.auto_login:
        return

    mode = CFG.provider
    want_fubon = mode in (settings.PROVIDER_AUTO, settings.PROVIDER_FUBON)
    want_sinopac = mode == settings.PROVIDER_SINOPAC

    fubon_ok = False
    if want_fubon and CFG.fubon_auto_login and CFG.has_fubon_credentials:
        fubon_ok, msg = _login_fubon()
        print(f"[mywallet] 富邦自動登入{'成功' if fubon_ok else '失敗'}：{msg}")

    # auto 模式：富邦沒成功就把永豐掛上來當備援
    if mode == settings.PROVIDER_AUTO and not fubon_ok:
        want_sinopac = True

    if want_sinopac and CFG.sinopac_auto_login and CFG.has_sinopac_credentials:
        ok, msg = _login_sinopac()
        print(f"[mywallet] 永豐自動登入{'成功' if ok else '失敗'}：{msg}")

    # 元大只做帳務，預設不自動登入（會在 process 內啟動 .NET CLR，按需再開）
    if CFG.yuanta_auto_login and CFG.has_yuanta_credentials:
        ok, msg = _login_yuanta()
        print(f"[mywallet] 元大自動登入{'成功' if ok else '失敗'}：{msg}")


# --------------------------------------------------------------------------
# 一般
# --------------------------------------------------------------------------


@app.get("/api/health")
def health() -> dict[str, Any]:
    return {"ok": True, "service": "mywallet", "version": "1.1.0"}


@app.get("/api/status")
def status() -> dict[str, Any]:
    st = HUB.status()
    st["settings"] = {
        "refreshSeconds": CFG.refresh_seconds,
        "fubon": {
            "hasCredentials": CFG.has_fubon_credentials,
            "accountId": CFG.account_id,
            "certPath": CFG.cert_path,
            "resolvedCertPath": resolve_cert_path(CFG.cert_path),
            "autoLogin": CFG.fubon_auto_login,
        },
        "sinopac": {
            "hasCredentials": CFG.has_sinopac_credentials,
            "apiKeyMasked": _mask(CFG.sinopac_api_key),
            "simulation": CFG.sinopac_simulation,
            "autoLogin": CFG.sinopac_auto_login,
        },
        "yuanta": {
            "hasCredentials": CFG.has_yuanta_credentials,
            "account": CFG.yuanta_account,
            "sdkPath": CFG.yuanta_sdk_path,
            "simulation": CFG.yuanta_simulation,
            "autoLogin": CFG.yuanta_auto_login,
        },
    }
    # 元大只做帳務，狀態單獨掛在 providers 底下給設定面板用
    st["providers"]["yuanta"] = YUANTA.status()
    # 雲端推送的狀態。**不跳錯誤，但要查得到** —— 安靜失敗兩週而使用者毫無所覺
    # 是這個架構最容易發生的事，見 cloud_agent.py 的說明。
    st["cloud"] = AGENT.status()
    return st


def _mask(value: str) -> str:
    if not value:
        return ""
    if len(value) <= 8:
        return value[:2] + "…"
    return f"{value[:4]}…{value[-4:]}"


@app.post("/api/settings/refresh")
def set_refresh(body: dict[str, Any] = Body(...)) -> dict[str, Any]:
    """調整自動更新間隔（秒）。下限 15 秒是為了守住永豐的流量限制。"""
    try:
        seconds = int(float(body.get("seconds")))
    except (TypeError, ValueError):
        raise HTTPException(status_code=400, detail="seconds 必須是數字")

    seconds = max(15, min(seconds, 86400))
    settings.save_section("app", {"refresh_seconds": seconds})
    _reload_config()
    HUB.clear_cache()
    return _snapshot()


@app.post("/api/provider")
def set_provider(body: dict[str, Any] = Body(...)) -> dict[str, Any]:
    provider = settings.save_provider(str(body.get("provider") or ""))
    _reload_config()
    HUB.set_provider(provider)
    HUB.clear_cache()
    return _snapshot()


# --------------------------------------------------------------------------
# 券商連線
# --------------------------------------------------------------------------


@app.post("/api/providers/fubon/login")
def login_fubon(body: dict[str, Any] = Body(default={})) -> dict[str, Any]:
    account_id = str(body.get("accountId") or CFG.account_id)
    password = str(body.get("password") or CFG.password)
    cert_path = str(body.get("certPath") or CFG.cert_path)
    cert_password = str(
        body.get("certPassword") if body.get("certPassword") is not None else CFG.cert_password
    )

    if body.get("save"):
        settings.save_credentials(account_id, password, cert_path, cert_password)
        _reload_config()

    ok, msg = HUB.fubon.login(account_id, password, cert_path, cert_password)
    return {**HUB.status(), "ok": ok, "message": msg}


@app.post("/api/providers/sinopac/login")
def login_sinopac(body: dict[str, Any] = Body(default={})) -> dict[str, Any]:
    api_key = str(body.get("apiKey") or CFG.sinopac_api_key)
    secret_key = str(body.get("secretKey") or CFG.sinopac_secret_key)
    simulation = bool(
        body.get("simulation") if body.get("simulation") is not None else CFG.sinopac_simulation
    )

    if body.get("save"):
        settings.save_sinopac(api_key, secret_key, simulation)
        _reload_config()

    ok, msg = HUB.sinopac.login(api_key, secret_key, simulation)
    return {**HUB.status(), "ok": ok, "message": msg}


@app.post("/api/providers/yuanta/login")
def login_yuanta(body: dict[str, Any] = Body(default={})) -> dict[str, Any]:
    """元大只用於帳務查詢，不取行情也不下單。"""
    account = str(body.get("account") or CFG.yuanta_account)
    password = str(body.get("password") or CFG.yuanta_password)
    sdk_path = str(body.get("sdkPath") or CFG.yuanta_sdk_path)
    simulation = bool(
        body.get("simulation") if body.get("simulation") is not None else CFG.yuanta_simulation
    )

    if body.get("save"):
        settings.save_yuanta(account, password, sdk_path, simulation)
        _reload_config()

    ok, msg = YUANTA.login(account, password, sdk_path, simulation)
    st = HUB.status()
    st["providers"]["yuanta"] = YUANTA.status()
    # 自己的 ok/message 必須放在 **st 之後，否則會被 hub 的摘要訊息蓋掉
    return {**st, "ok": ok, "message": msg}


@app.post("/api/providers/{name}/logout")
def logout_provider(name: str) -> dict[str, Any]:
    if name not in ACCOUNT_PROVIDERS:
        raise HTTPException(status_code=404, detail="未知的券商")
    account_client(name).logout()
    st = HUB.status()
    st["providers"]["yuanta"] = YUANTA.status()
    return {**st, "ok": True}


# 舊路徑保留，等同富邦登入／登出
@app.post("/api/login")
def login_legacy(body: dict[str, Any] = Body(default={})) -> dict[str, Any]:
    return login_fubon(body)


@app.post("/api/logout")
def logout_legacy() -> dict[str, Any]:
    return logout_provider("fubon")


# --------------------------------------------------------------------------
# 資料
# --------------------------------------------------------------------------


@app.get("/api/snapshot")
def snapshot() -> dict[str, Any]:
    return _snapshot()


@app.post("/api/refresh")
def refresh() -> dict[str, Any]:
    HUB.clear_cache()
    return _snapshot()


@app.get("/api/quote/{symbol}")
def quote(symbol: str) -> dict[str, Any]:
    q = HUB.quotes([symbol]).get(symbol.strip())
    if q is None:
        raise HTTPException(status_code=404, detail="取不到報價（可能尚未登入或代碼有誤）")
    return q


@app.get("/api/sync/{provider}/plan")
def sync_plan(provider: str) -> dict[str, Any]:
    """抓券商庫存並與本地持倉比對，只回傳差異，不做任何修改。"""
    if provider not in ACCOUNT_PROVIDERS:
        raise HTTPException(status_code=404, detail="未知的券商")

    _ensure_account_login(provider)
    client = account_client(provider)
    res = client.positions()
    if not res.get("ok"):
        return {
            "ok": False,
            "provider": provider,
            "error": res.get("error") or "查詢庫存失敗",
            "items": [],
            "counts": {},
            "actionable": [],
        }

    positions = res.get("positions") or []
    plan = sync.build_plan(positions, provider)
    plan["ok"] = True
    plan["positions"] = positions
    plan["balance"] = client.bank_balance()
    if res.get("unmapped"):
        plan["unmapped"] = res["unmapped"]
    return plan


@app.post("/api/sync/{provider}/apply")
def sync_apply(provider: str, body: dict[str, Any] = Body(...)) -> dict[str, Any]:
    """套用選定的代碼。前端要把 plan 拿到的 symbols 傳回來。"""
    if provider not in ACCOUNT_PROVIDERS:
        raise HTTPException(status_code=404, detail="未知的券商")

    symbols = body.get("symbols")
    symbols = [str(s) for s in symbols] if isinstance(symbols, list) else []
    # 移除走獨立欄位，不跟 symbols 共用，避免誤刪（見 sync.py 的說明）
    remove_symbols = body.get("removeSymbols")
    remove_symbols = [str(s) for s in remove_symbols] if isinstance(remove_symbols, list) else []
    if not symbols and not remove_symbols:
        raise HTTPException(status_code=400, detail="沒有選擇要同步的項目")

    _ensure_account_login(provider)
    res = account_client(provider).positions()
    if not res.get("ok"):
        raise HTTPException(status_code=502, detail=res.get("error") or "查詢庫存失敗")

    outcome = sync.apply_plan(
        res.get("positions") or [],
        symbols,
        provider,
        import_dividends=bool(body.get("importDividends")),
        remove_symbols=remove_symbols,
    )
    HUB.clear_cache()
    snap = _snapshot()
    snap["syncResult"] = outcome
    return snap


@app.get("/api/debug/fubon/{kind}")
def debug_fubon(kind: str) -> dict[str, Any]:
    """診斷用：dump 富邦帳務 API 的原始回傳，方便確認欄位格式。僅限本機。"""
    allowed = {"inventories", "unrealized_gains_and_loses", "bank_remain"}
    if kind not in allowed:
        raise HTTPException(status_code=400, detail=f"kind 只能是 {sorted(allowed)}")
    return HUB.fubon.raw_accounting(kind)


@app.get("/api/debug/sinopac/positions")
def debug_sinopac_positions() -> dict[str, Any]:
    return {"positions": HUB.sinopac.positions(), "balance": HUB.sinopac.bank_balance()}


@app.get("/api/history")
def get_history(days: int = 0) -> dict[str, Any]:
    """資產淨值歷史。days=0 代表全部。"""
    return history.load(days if days > 0 else None)


@app.get("/api/brokers")
def broker_options() -> dict[str, Any]:
    """給前端下拉建議用。使用者仍可自行輸入清單外的券商。"""
    return {
        "suggestions": [
            {"code": c, "label": brokers.label(c), "hasApi": brokers.has_api(c)}
            for c in brokers.SUGGESTIONS
        ]
    }


@app.get("/api/holdings")
def holdings() -> dict[str, Any]:
    return portfolio.load()


@app.post("/api/targets")
def set_targets(body: dict[str, Any] = Body(...)) -> dict[str, Any]:
    """設定目標配置比例。兩者皆 0 視為關閉再平衡建議。"""
    targets = portfolio.normalize_targets(body)
    portfolio.mutate(lambda d: d.__setitem__("targets", targets))
    return _snapshot()


# --------------------------------------------------------------------------
# 持股 CRUD
# --------------------------------------------------------------------------


@app.post("/api/stocks")
def create_stock(body: dict[str, Any] = Body(...)) -> dict[str, Any]:
    item = portfolio.normalize_stock(body)
    if not item["symbol"]:
        raise HTTPException(status_code=400, detail="股票代碼不可空白")
    portfolio.mutate(lambda d: d["stocks"].append(item))
    return _snapshot()


@app.put("/api/stocks/{stock_id}")
def update_stock(stock_id: str, body: dict[str, Any] = Body(...)) -> dict[str, Any]:
    item = portfolio.normalize_stock(body, existing_id=stock_id)
    if not item["symbol"]:
        raise HTTPException(status_code=400, detail="股票代碼不可空白")

    found = {"hit": False}

    def apply(d: dict[str, Any]) -> None:
        for i, s in enumerate(d["stocks"]):
            if s.get("id") == stock_id:
                d["stocks"][i] = item
                found["hit"] = True
                return

    portfolio.mutate(apply)
    if not found["hit"]:
        raise HTTPException(status_code=404, detail="找不到該持股")
    HUB.clear_cache()
    return _snapshot()


@app.delete("/api/stocks/{stock_id}")
def delete_stock(stock_id: str) -> dict[str, Any]:
    portfolio.mutate(
        lambda d: d.__setitem__("stocks", [s for s in d["stocks"] if s.get("id") != stock_id])
    )
    return _snapshot()


# --------------------------------------------------------------------------
# 現金 CRUD
# --------------------------------------------------------------------------


@app.post("/api/cash")
def create_cash(body: dict[str, Any] = Body(...)) -> dict[str, Any]:
    item = portfolio.normalize_cash(body)
    if not item["institution"]:
        raise HTTPException(status_code=400, detail="帳戶名稱不可空白")
    portfolio.mutate(lambda d: d["cash"].append(item))
    return _snapshot()


@app.put("/api/cash/{cash_id}")
def update_cash(cash_id: str, body: dict[str, Any] = Body(...)) -> dict[str, Any]:
    item = portfolio.normalize_cash(body, existing_id=cash_id)
    found = {"hit": False}

    def apply(d: dict[str, Any]) -> None:
        for i, c in enumerate(d["cash"]):
            if c.get("id") == cash_id:
                d["cash"][i] = item
                found["hit"] = True
                return

    portfolio.mutate(apply)
    if not found["hit"]:
        raise HTTPException(status_code=404, detail="找不到該帳戶")
    return _snapshot()


@app.delete("/api/cash/{cash_id}")
def delete_cash(cash_id: str) -> dict[str, Any]:
    portfolio.mutate(
        lambda d: d.__setitem__("cash", [c for c in d["cash"] if c.get("id") != cash_id])
    )
    return _snapshot()


# --------------------------------------------------------------------------
# 交易紀錄
# --------------------------------------------------------------------------


@app.get("/api/trades")
def list_trades(limit: int = 0, symbol: str = "") -> dict[str, Any]:
    return trades.load(limit=limit, symbol=symbol)


@app.post("/api/trades/preview")
def preview_trade(body: dict[str, Any] = Body(...)) -> dict[str, Any]:
    """表單的即時試算。費率取自 config.ini，所以計算只實作在後端一次。"""
    try:
        return trades.preview(body, fee_discount=CFG.fee_discount, min_fee=CFG.min_fee)
    except trades.TradeError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.post("/api/trades")
def create_trade(body: dict[str, Any] = Body(...)) -> dict[str, Any]:
    """記一筆買進或賣出，並同步扣加持倉。"""
    try:
        outcome = trades.record(body, fee_discount=CFG.fee_discount, min_fee=CFG.min_fee)
    except trades.TradeError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    HUB.clear_cache()  # 新代碼要重抓報價與名稱
    snapshot = _snapshot()
    snapshot["tradeResult"] = outcome
    return snapshot


@app.delete("/api/trades/{trade_id}")
def remove_trade(trade_id: str) -> dict[str, Any]:
    """只刪紀錄，持倉不動 —— 理由見 trades.delete() 的說明。"""
    try:
        return trades.delete(trade_id)
    except trades.TradeError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc


# --------------------------------------------------------------------------


if __name__ == "__main__":
    import os

    import uvicorn

    # 開發時設 MYWALLET_RELOAD=1，改 .py 就自動重啟後端，
    # 不必為了讓 Python 生效而重建整個 Tauri App
    reload = os.environ.get("MYWALLET_RELOAD") == "1"
    print(f"[mywallet] 後端啟動於 http://{CFG.host}:{CFG.port}" + ("（自動重載）" if reload else ""))

    uvicorn.run(
        "main:app" if reload else app,
        host=CFG.host,
        port=CFG.port,
        log_level="warning",
        reload=reload,
        reload_dirs=[str(settings.BASE_DIR)] if reload else None,
    )
