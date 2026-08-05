"""MyWallet 後端服務。

啟動：python main.py
預設監聽 http://127.0.0.1:8756（可在 config.ini 調整）

行情來源：富邦新一代 API 為主，永豐金 Shioaji 為備援。

`cloud.enabled=true` 且 token/base 齊全時：持倉／交易寫入先打雲端（SoT），
成功後再刷新本機 JSON 快取；`cloud.enabled=false` 時行為與純本機相同。
"""

from __future__ import annotations

import copy
import json
import sys
import threading
from contextlib import asynccontextmanager
from datetime import date
from typing import Any

from fastapi import Body, FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware

import brokers
import fx
import history
import liabilities
import liability_logic
import portfolio
import settings
import sync
import fx_transfers
import trades
import dividends
from cloud_agent import AGENT, META_PATH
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


def _cloud_meta_version() -> int | None:
    """讀 agent pull 寫下的 data/cloud_meta.json；沒有就 None。"""
    try:
        if not META_PATH.exists():
            return None
        meta = json.loads(META_PATH.read_text(encoding="utf-8"))
        if not isinstance(meta, dict) or meta.get("version") is None:
            return None
        return int(meta["version"])
    except (OSError, TypeError, ValueError, json.JSONDecodeError):
        return None


def _write_cloud_meta_version(version: int) -> None:
    META_PATH.parent.mkdir(parents=True, exist_ok=True)
    tmp = META_PATH.with_suffix(".json.tmp")
    tmp.write_text(
        json.dumps({"version": int(version)}, ensure_ascii=False, indent=2),
        encoding="utf-8",
    )
    tmp.replace(META_PATH)


def _cloud_write_version() -> int:
    """樂觀鎖要用的 version：優先 cloud_meta，其次 portfolio.json。"""
    ver = _cloud_meta_version()
    if ver is not None:
        return ver
    try:
        return int(portfolio.load().get("version") or 1)
    except (TypeError, ValueError):
        return 1


def _resolve_write_version(body: dict[str, Any] | None = None) -> int:
    """樂觀鎖 version：優先 request body（UI 的 snap.version），缺了才用本機 meta。

    一律覆寫成 _cloud_write_version() 會丟掉客戶端看過的 version，在 agent pull
    落後時可能 silent-clobber 遠端已改過的資料（雲端 409 也擋不住）。
    """
    if isinstance(body, dict) and body.get("version") is not None:
        try:
            return int(body["version"])
        except (TypeError, ValueError):
            pass
    return _cloud_write_version()


def _cloud_write(path: str, method: str, body: dict[str, Any] | None = None) -> dict[str, Any]:
    """把本機寫入轉送到雲端（Bearer agent token）。

    409 / 4xx 轉成 HTTPException，detail 盡量保留雲端的中文訊息。
    """
    import requests

    if not CFG.cloud_ready:
        raise RuntimeError("雲端未就緒")

    url = CFG.cloud_base_url + path
    headers = {"Authorization": f"Bearer {CFG.cloud_agent_token}"}
    method_u = method.upper()
    try:
        if method_u == "GET":
            res = requests.get(url, headers=headers, timeout=20)
        elif method_u == "DELETE":
            res = requests.delete(url, headers=headers, json=body if body is not None else {}, timeout=20)
        elif method_u == "PUT":
            res = requests.put(url, headers=headers, json=body if body is not None else {}, timeout=20)
        else:
            res = requests.post(url, headers=headers, json=body if body is not None else {}, timeout=20)
    except requests.RequestException as exc:
        raise HTTPException(status_code=502, detail=f"連不上雲端：{exc}") from exc

    detail = ""
    try:
        payload = res.json() if res.content else None
    except Exception:
        payload = None
        detail = (res.text or "")[:200]

    if isinstance(payload, dict):
        raw = payload.get("detail")
        if isinstance(raw, str):
            detail = raw
        elif raw is not None:
            detail = str(raw)

    if res.status_code == 409:
        raise HTTPException(
            status_code=409,
            detail=detail or "資料已被另一台裝置更新，請重新整理",
        )
    if res.status_code == 404:
        raise HTTPException(status_code=404, detail=detail or "找不到資源")
    if res.status_code == 400:
        raise HTTPException(status_code=400, detail=detail or "請求無效")
    if res.status_code == 401:
        raise HTTPException(
            status_code=502,
            detail=detail or "雲端拒絕了 agent token，請確認 config.ini",
        )
    # 405：多半是雲端還沒部署新端點（舊映像的 StaticFiles 對 POST 回 Method Not Allowed）
    if res.status_code == 405:
        raise HTTPException(
            status_code=502,
            detail=(
                f"雲端尚不支援 {method_u} {path}。"
                "請在 repo 根部署最新 cloud（fly deploy --config cloud/fly.toml .），"
                "或暫時把 config.ini 的 [cloud] enabled 設成 false 用本機記帳。"
            ),
        )
    if not res.ok:
        raise HTTPException(
            status_code=502,
            detail=detail or f"雲端回 {res.status_code}",
        )

    if not isinstance(payload, dict):
        return {}
    return payload


def _apply_cache_from_cloud_snapshot(cloud_response: dict[str, Any]) -> None:
    """從雲端寫入回傳的 snapshot 抽出 holdings + version，寫入本機快取。

    與 agent pull 一樣：portfolio.json 與 cloud_meta 的 version **一起**更新，
    不允許只推進 version 而持股仍是舊的。
    """
    try:
        version = int(cloud_response["version"])
    except (KeyError, TypeError, ValueError) as exc:
        raise RuntimeError("雲端回應缺少合法 version") from exc

    if not isinstance(cloud_response.get("stocks"), list):
        raise RuntimeError("雲端回應缺少 stocks，無法對齊本機快取")

    stocks: list[dict[str, Any]] = []
    for raw in cloud_response.get("stocks") or []:
        if not isinstance(raw, dict) or not raw.get("symbol"):
            continue
        lots: list[dict[str, Any]] = []
        for lot in raw.get("lots") or []:
            if not isinstance(lot, dict):
                continue
            shares = float(lot.get("shares") or 0)
            if shares <= 0:
                continue
            lots.append(
                {
                    "id": str(lot.get("id") or portfolio.new_id("lot")),
                    "shares": shares,
                    "cost": float(lot.get("cost") or 0),
                    "broker": brokers.normalize(lot.get("broker")),
                    "note": str(lot.get("note") or ""),
                }
            )
        stocks.append(
            {
                "id": str(raw.get("id") or portfolio.new_id("stk")),
                "symbol": str(raw.get("symbol") or "").strip(),
                "name": str(raw.get("name") or "").strip(),
                "market": str(raw.get("market") or "TSE").strip().upper(),
                "dividends": float(raw.get("dividends") or 0),
                "lots": lots,
            }
        )

    prev = portfolio.load()

    cash: list[dict[str, Any]] = []
    if isinstance(cloud_response.get("cash"), list):
        for raw in cloud_response["cash"]:
            if not isinstance(raw, dict):
                continue
            cash.append(
                {
                    "id": str(raw.get("id") or portfolio.new_id("cash")),
                    "institution": str(raw.get("institution") or "").strip(),
                    "currency": str(raw.get("currency") or "TWD").strip().upper(),
                    "amount": float(raw.get("amount") or 0),
                    "note": str(raw.get("note") or ""),
                }
            )
    else:
        cash = list(prev.get("cash") or [])

    # 負債：舊版 fallback 若漏掉這段，會把本機 liabilities 整個清掉
    # merge 必須在 normalize 前 —— 見 portfolio.merge_liability_acks 註解
    if isinstance(cloud_response.get("liabilities"), list):
        merged = portfolio.merge_liability_acks(
            [raw for raw in cloud_response["liabilities"] if isinstance(raw, dict)],
            prev.get("liabilities") or [],
        )
        lia_rows = [portfolio.normalize_liability(raw) for raw in merged]
    else:
        lia_rows = list(prev.get("liabilities") or [])

    targets = prev.get("targets") or {"stock": 0, "cash": 0}
    reb = cloud_response.get("rebalance")
    if isinstance(reb, dict) and isinstance(reb.get("targets"), dict):
        targets = portfolio.normalize_targets(reb["targets"])

    portfolio.save(
        {
            "version": version,
            "stocks": stocks,
            "cash": cash,
            "liabilities": lia_rows,
            "targets": targets,
        }
    )
    _write_cloud_meta_version(version)


def _refresh_cache_after_cloud_write(cloud_response: dict[str, Any] | None = None) -> None:
    """寫入成功後把本機 JSON 快取對齊雲端 SoT。

    優先 pull；失敗時若 response 帶完整 snapshot 就從中套用 holdings+version。
    **禁止**只更新 version 而留下舊持股。
    """
    try:
        AGENT.pull_now()
        return
    except Exception as exc:  # noqa: BLE001
        print(f"[mywallet] 寫入後 pull 快取失敗：{exc}")

    if cloud_response and isinstance(cloud_response.get("stocks"), list):
        try:
            _apply_cache_from_cloud_snapshot(cloud_response)
            return
        except Exception as exc:  # noqa: BLE001
            print(f"[mywallet] 從雲端回應套用快取失敗：{exc}")
            raise HTTPException(
                status_code=502,
                detail="雲端寫入成功但無法更新本機快取，請稍後重新整理",
            ) from exc

    # 沒有 holdings 形狀（例如 DELETE trade 只回 ok）— 不單獨 bump version
    raise HTTPException(
        status_code=502,
        detail="雲端寫入成功但無法更新本機快取，請稍後重新整理",
    )


def _snapshot_after_cloud(cloud_response: dict[str, Any] | None = None) -> dict[str, Any]:
    _refresh_cache_after_cloud_write(cloud_response)
    return _snapshot()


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
    # 待繳判定掛在這一層而不是 compute() 裡 —— portfolio.py 不 import
    # liability_logic（依賴單向），而且 compute() 拿不到還款流水帳。
    result["liabilities"] = liability_logic.attach_due(
        result.get("liabilities") or [], liabilities.rows(), date.today()
    )
    result["fx"] = rate_info
    result["fees"] = {"discount": CFG.fee_discount, "minFee": CFG.min_fee}
    result["connection"] = conn
    result["refreshSeconds"] = effective
    # 能力由後端宣告，前端據此決定要不要顯示同步／券商登入的入口。
    # 本機有券商 SDK 所以恆為 True；雲端的 requirements.txt 永遠不會有券商 SDK
    # 所以那邊恆為 False。前端不去猜「我跑在哪」。
    result["capabilities"] = {"brokerActions": True, "edit": True}

    # 雲端樂觀鎖 version：agent pull 寫在 cloud_meta.json；沒有就用 portfolio 檔。
    meta_ver = _cloud_meta_version()
    if meta_ver is not None:
        result["version"] = meta_ver
    else:
        try:
            result["version"] = int(data.get("version") or 1)
        except (TypeError, ValueError):
            result["version"] = 1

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
    """依設定的模式自動登入。auto 模式下永豐失敗才會去登富邦。"""
    if not CFG.auto_login:
        return

    mode = CFG.provider
    want_sinopac = mode in (settings.PROVIDER_AUTO, settings.PROVIDER_SINOPAC)
    want_fubon = mode == settings.PROVIDER_FUBON

    sinopac_ok = False
    if want_sinopac and CFG.sinopac_auto_login and CFG.has_sinopac_credentials:
        sinopac_ok, msg = _login_sinopac()
        print(f"[mywallet] 永豐自動登入{'成功' if sinopac_ok else '失敗'}：{msg}")

    # auto 模式：永豐沒成功就把富邦掛上來當備援
    if mode == settings.PROVIDER_AUTO and not sinopac_ok:
        want_fubon = True

    if want_fubon and CFG.fubon_auto_login and CFG.has_fubon_credentials:
        ok, msg = _login_fubon()
        print(f"[mywallet] 富邦自動登入{'成功' if ok else '失敗'}：{msg}")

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
    """套用選定的代碼。前端要把 plan 拿到的 symbols 傳回來。

    cloud 就緒時：在記憶體算 post-apply holdings → POST 雲端 → 成功後才刷新
    本機快取。雲端失敗時本地檔案完全不動。
    """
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

    positions = res.get("positions") or []
    import_div = bool(body.get("importDividends"))

    if CFG.cloud_ready:
        # 記憶體套用：雲端成功前不碰 portfolio.json
        draft = copy.deepcopy(portfolio.load())
        try:
            outcome = sync.apply_plan_to_data(
                draft,
                positions,
                symbols,
                provider,
                import_dividends=import_div,
                remove_symbols=remove_symbols,
            )
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

        cloud_res = _cloud_write(
            "/api/portfolio/apply",
            "POST",
            {
                "version": _resolve_write_version(body),
                "stocks": draft.get("stocks") or [],
            },
        )
        _refresh_cache_after_cloud_write(cloud_res)
    else:
        try:
            outcome = sync.apply_plan(
                positions,
                symbols,
                provider,
                import_dividends=import_div,
                remove_symbols=remove_symbols,
            )
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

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
    if CFG.cloud_ready:
        payload = {**body, "version": _resolve_write_version(body)}
        cloud_res = _cloud_write("/api/targets", "POST", payload)
        return _snapshot_after_cloud(cloud_res)

    targets = portfolio.normalize_targets(body)
    portfolio.mutate(lambda d: d.__setitem__("targets", targets))
    return _snapshot()


# --------------------------------------------------------------------------
# 持股 CRUD
# --------------------------------------------------------------------------


@app.post("/api/stocks")
def create_stock(body: dict[str, Any] = Body(...)) -> dict[str, Any]:
    if CFG.cloud_ready:
        payload = {**body, "version": _resolve_write_version(body)}
        cloud_res = _cloud_write("/api/stocks", "POST", payload)
        HUB.clear_cache()
        return _snapshot_after_cloud(cloud_res)

    item = portfolio.normalize_stock(body)
    if not item["symbol"]:
        raise HTTPException(status_code=400, detail="股票代碼不可空白")
    portfolio.mutate(lambda d: d["stocks"].append(item))
    return _snapshot()


@app.put("/api/stocks/{stock_id}")
def update_stock(stock_id: str, body: dict[str, Any] = Body(...)) -> dict[str, Any]:
    if CFG.cloud_ready:
        payload = {**body, "version": _resolve_write_version(body)}
        cloud_res = _cloud_write(f"/api/stocks/{stock_id}", "PUT", payload)
        HUB.clear_cache()
        return _snapshot_after_cloud(cloud_res)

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
def delete_stock(stock_id: str, body: dict[str, Any] | None = Body(None)) -> dict[str, Any]:
    if CFG.cloud_ready:
        cloud_res = _cloud_write(
            f"/api/stocks/{stock_id}",
            "DELETE",
            {"version": _resolve_write_version(body)},
        )
        HUB.clear_cache()
        return _snapshot_after_cloud(cloud_res)

    portfolio.mutate(
        lambda d: d.__setitem__("stocks", [s for s in d["stocks"] if s.get("id") != stock_id])
    )
    return _snapshot()


# --------------------------------------------------------------------------
# 現金 CRUD
# --------------------------------------------------------------------------


@app.post("/api/cash")
def create_cash(body: dict[str, Any] = Body(...)) -> dict[str, Any]:
    if CFG.cloud_ready:
        payload = {**body, "version": _resolve_write_version(body)}
        cloud_res = _cloud_write("/api/cash", "POST", payload)
        return _snapshot_after_cloud(cloud_res)

    item = portfolio.normalize_cash(body)
    if not item["institution"]:
        raise HTTPException(status_code=400, detail="帳戶名稱不可空白")
    portfolio.mutate(lambda d: d["cash"].append(item))
    return _snapshot()


@app.put("/api/cash/{cash_id}")
def update_cash(cash_id: str, body: dict[str, Any] = Body(...)) -> dict[str, Any]:
    if CFG.cloud_ready:
        payload = {**body, "version": _resolve_write_version(body)}
        cloud_res = _cloud_write(f"/api/cash/{cash_id}", "PUT", payload)
        return _snapshot_after_cloud(cloud_res)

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
def delete_cash(cash_id: str, body: dict[str, Any] | None = Body(None)) -> dict[str, Any]:
    if CFG.cloud_ready:
        cloud_res = _cloud_write(
            f"/api/cash/{cash_id}",
            "DELETE",
            {"version": _resolve_write_version(body)},
        )
        return _snapshot_after_cloud(cloud_res)

    portfolio.mutate(
        lambda d: d.__setitem__("cash", [c for c in d["cash"] if c.get("id") != cash_id])
    )
    return _snapshot()


# --------------------------------------------------------------------------
# 負債（貸款／信用卡）
# --------------------------------------------------------------------------
#
# 負債**不進 total** —— 總資產仍是股票 + 現金，負債另算 totals.netWorth。
# 還款是記帳：扣現金、減負債餘額，不會對任何金融機構送出指令。


def _check_cash_link(item: dict[str, Any]) -> None:
    """扣款帳戶幣別必須等於負債幣別。**設定當下就擋**，不要等到記還款才失敗。"""
    try:
        liability_logic.check_cash_link(portfolio.load(), item)
    except liability_logic.LiabilityError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.post("/api/liabilities")
def create_liability(body: dict[str, Any] = Body(...)) -> dict[str, Any]:
    if CFG.cloud_ready:
        payload = {**body, "version": _resolve_write_version(body)}
        cloud_res = _cloud_write("/api/liabilities", "POST", payload)
        snap = _snapshot_after_cloud(cloud_res)
        # 新建後 id 在雲端產生；從回應裡找剛寫入的那筆補 termMonths
        if "termMonths" in body and isinstance(cloud_res, dict):
            for row in cloud_res.get("liabilities") or []:
                if not isinstance(row, dict):
                    continue
                if str(row.get("institution") or "").strip() != str(
                    body.get("institution") or ""
                ).strip():
                    continue
                lid = str(row.get("id") or "")
                if lid:
                    _patch_local_liability_cloud_gaps(lid, body)
                    return _snapshot()
        return snap

    item = portfolio.normalize_liability(body)
    if not item["institution"]:
        raise HTTPException(status_code=400, detail="負債名稱不可空白")
    _check_cash_link(item)
    portfolio.mutate(lambda d: d.setdefault("liabilities", []).append(item))
    return _snapshot()


def _set_local_due_ack(liability_id: str, due_ack_date: str) -> None:
    """把「忽略本期」截止日寫進本機 portfolio 快取。

    雲端舊版會丟掉 `dueAckDate`（回 200 但欄位沒了）。寫入後 pull 回來
    也是空的，提示看起來「按了沒反應」。這裡強制補回本機；agent pull 會
    用 `merge_liability_acks` 在雲端仍缺欄時保留它。
    """
    ack = str(due_ack_date or "").strip()
    if not ack:
        return

    def apply(d: dict[str, Any]) -> None:
        for row in d.get("liabilities") or []:
            if str(row.get("id") or "") == liability_id:
                row["dueAckDate"] = ack
                return

    portfolio.mutate(apply)


def _set_local_term_months(liability_id: str, term_months: Any) -> None:
    """把剩餘期數寫進本機快取。

    與 dueAckDate 同一類問題：雲端尚未部署 `term_months` 時，寫入看似成功，
    pull 回來沒有這個鍵，期數又變回 0。寫入後強制補本機；後續 pull 靠
    `merge_liability_acks` 在缺鍵時保留。
    """
    try:
        term = max(0, min(600, int(float(term_months if term_months is not None else 0))))
    except (TypeError, ValueError):
        term = 0

    def apply(d: dict[str, Any]) -> None:
        for row in d.get("liabilities") or []:
            if str(row.get("id") or "") == liability_id:
                row["termMonths"] = term
                return

    portfolio.mutate(apply)


def _patch_local_liability_cloud_gaps(liability_id: str, body: dict[str, Any]) -> None:
    """雲端寫入後，把舊版會丟掉的欄位補回本機。"""
    if body.get("dueAckDate"):
        _set_local_due_ack(liability_id, str(body.get("dueAckDate") or ""))
    if "termMonths" in body:
        _set_local_term_months(liability_id, body.get("termMonths"))


@app.put("/api/liabilities/{liability_id}")
def update_liability(liability_id: str, body: dict[str, Any] = Body(...)) -> dict[str, Any]:
    if CFG.cloud_ready:
        payload = {**body, "version": _resolve_write_version(body)}
        cloud_res = _cloud_write(f"/api/liabilities/{liability_id}", "PUT", payload)
        _refresh_cache_after_cloud_write(cloud_res)
        # 雲端若尚未部署 dueAckDate / termMonths，pull 會洗掉 —— 本機補上
        _patch_local_liability_cloud_gaps(liability_id, body)
        return _snapshot()

    item = portfolio.normalize_liability(body, existing_id=liability_id)
    if not item["institution"]:
        raise HTTPException(status_code=400, detail="負債名稱不可空白")
    _check_cash_link(item)
    found = {"hit": False}

    def apply(d: dict[str, Any]) -> None:
        rows = d.setdefault("liabilities", [])
        for i, l in enumerate(rows):
            if l.get("id") == liability_id:
                rows[i] = item
                found["hit"] = True
                return

    portfolio.mutate(apply)
    if not found["hit"]:
        raise HTTPException(status_code=404, detail="找不到該負債")
    return _snapshot()


@app.delete("/api/liabilities/{liability_id}")
def delete_liability(
    liability_id: str, body: dict[str, Any] | None = Body(None)
) -> dict[str, Any]:
    """刪負債**保留**既有還款紀錄 —— 紀錄有 liabilityName 快照，仍讀得懂。
    與刪股票不刪交易紀錄一致。"""
    if CFG.cloud_ready:
        cloud_res = _cloud_write(
            f"/api/liabilities/{liability_id}",
            "DELETE",
            {"version": _resolve_write_version(body)},
        )
        return _snapshot_after_cloud(cloud_res)

    portfolio.mutate(
        lambda d: d.__setitem__(
            "liabilities",
            [l for l in (d.get("liabilities") or []) if l.get("id") != liability_id],
        )
    )
    return _snapshot()


# --------------------------------------------------------------------------
# 還款紀錄
# --------------------------------------------------------------------------


@app.get("/api/liabilities")
def list_repayments(limit: int = 0) -> dict[str, Any]:
    return liabilities.load(limit=limit)


@app.post("/api/repayments/preview")
def preview_repayment(body: dict[str, Any] = Body(...)) -> dict[str, Any]:
    try:
        return liabilities.preview(body)
    except liabilities.LiabilityError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.post("/api/repayments")
def create_repayment(body: dict[str, Any] = Body(...)) -> dict[str, Any]:
    if CFG.cloud_ready:
        payload = {**body, "version": _resolve_write_version(body)}
        cloud_res = _cloud_write("/api/repayments", "POST", payload)
        result = cloud_res.get("repaymentResult")
        snapshot = _snapshot_after_cloud(cloud_res)
        if result is not None:
            snapshot["repaymentResult"] = result
        return snapshot
    try:
        outcome = liabilities.record(body)
    except liabilities.LiabilityError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    snapshot = _snapshot()
    snapshot["repaymentResult"] = outcome
    return snapshot


@app.put("/api/repayments/{repayment_id}")
def edit_repayment(repayment_id: str, body: dict[str, Any] = Body(...)) -> dict[str, Any]:
    if CFG.cloud_ready:
        payload = {**body, "version": _resolve_write_version(body)}
        cloud_res = _cloud_write(f"/api/repayments/{repayment_id}", "PUT", payload)
        result = cloud_res.get("repaymentResult")
        snapshot = _snapshot_after_cloud(cloud_res)
        if result is not None:
            snapshot["repaymentResult"] = result
        return snapshot
    try:
        outcome = liabilities.update(repayment_id, body)
    except liabilities.LiabilityError as exc:
        code = 404 if "找不到" in str(exc) else 400
        raise HTTPException(status_code=code, detail=str(exc)) from exc
    snapshot = _snapshot()
    snapshot["repaymentResult"] = outcome
    return snapshot


@app.delete("/api/repayments/{repayment_id}")
def remove_repayment(repayment_id: str) -> dict[str, Any]:
    if CFG.cloud_ready:
        cloud_res = _cloud_write(f"/api/repayments/{repayment_id}", "DELETE", None)
        try:
            AGENT.pull_now()
        except Exception as exc:  # noqa: BLE001
            print(f"[mywallet] 刪還款後 pull 失敗：{exc}")
            try:
                liabilities.delete(repayment_id)
            except liabilities.LiabilityError:
                pass
        return cloud_res if cloud_res else {"ok": True, "removed": repayment_id}
    try:
        return liabilities.delete(repayment_id)
    except liabilities.LiabilityError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc


# --------------------------------------------------------------------------
# 交易紀錄
# --------------------------------------------------------------------------


@app.get("/api/trades")
def list_trades(limit: int = 0, symbol: str = "") -> dict[str, Any]:
    return trades.load(limit=limit, symbol=symbol)


@app.post("/api/trades/preview")
def preview_trade(body: dict[str, Any] = Body(...)) -> dict[str, Any]:
    """表單的即時試算。費率取自 config.ini，所以計算只實作在後端一次。

    cloud 模式下也走本機（本機持倉快取 + CFG 費率），延遲較低；真正寫入才 proxy。
    """
    try:
        return trades.preview(body, fee_discount=CFG.fee_discount, min_fee=CFG.min_fee)
    except trades.TradeError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.post("/api/trades")
def create_trade(body: dict[str, Any] = Body(...)) -> dict[str, Any]:
    """記一筆買進或賣出，並同步扣加持倉。"""
    if CFG.cloud_ready:
        payload = {**body, "version": _resolve_write_version(body)}
        cloud_res = _cloud_write("/api/trades", "POST", payload)
        trade_result = cloud_res.get("tradeResult")
        HUB.clear_cache()  # 新代碼要重抓報價與名稱
        snapshot = _snapshot_after_cloud(cloud_res)
        if trade_result is not None:
            snapshot["tradeResult"] = trade_result
        return snapshot

    try:
        outcome = trades.record(body, fee_discount=CFG.fee_discount, min_fee=CFG.min_fee)
    except trades.TradeError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    HUB.clear_cache()  # 新代碼要重抓報價與名稱
    snapshot = _snapshot()
    snapshot["tradeResult"] = outcome
    return snapshot


@app.put("/api/trades/{trade_id}")
def update_trade(trade_id: str, body: dict[str, Any] = Body(...)) -> dict[str, Any]:
    """編輯交易：反轉舊影響後套用新內容。"""
    if CFG.cloud_ready:
        payload = {**body, "version": _resolve_write_version(body)}
        cloud_res = _cloud_write(f"/api/trades/{trade_id}", "PUT", payload)
        trade_result = cloud_res.get("tradeResult")
        HUB.clear_cache()
        snapshot = _snapshot_after_cloud(cloud_res)
        if trade_result is not None:
            snapshot["tradeResult"] = trade_result
        return snapshot

    try:
        outcome = trades.update(
            trade_id, body, fee_discount=CFG.fee_discount, min_fee=CFG.min_fee
        )
    except trades.TradeError as exc:
        # 找不到 → 404；反轉失敗等 → 400
        code = 404 if "找不到" in str(exc) else 400
        raise HTTPException(status_code=code, detail=str(exc)) from exc

    HUB.clear_cache()
    snapshot = _snapshot()
    snapshot["tradeResult"] = outcome
    return snapshot


@app.delete("/api/trades/{trade_id}")
def remove_trade(trade_id: str) -> dict[str, Any]:
    """只刪紀錄，持倉不動 —— 理由見 trades.delete() 的說明。"""
    if CFG.cloud_ready:
        cloud_res = _cloud_write(f"/api/trades/{trade_id}", "DELETE", None)
        # DELETE 不 bump version、不改持倉；pull 對齊 trades.jsonl。
        # 失敗時本機只拿掉該列（version / holdings 不變，可安全降級）。
        try:
            AGENT.pull_now()
        except Exception as exc:  # noqa: BLE001
            print(f"[mywallet] 刪交易後 pull 失敗：{exc}")
            try:
                trades.delete(trade_id)
            except trades.TradeError:
                pass
        return cloud_res if cloud_res else {"ok": True, "removed": trade_id}

    try:
        return trades.delete(trade_id)
    except trades.TradeError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc


# --------------------------------------------------------------------------
# 已領股息
# --------------------------------------------------------------------------


@app.get("/api/dividends")
def list_dividends(limit: int = 0, symbol: str = "") -> dict[str, Any]:
    return dividends.load(limit=limit, symbol=symbol)


@app.post("/api/dividends/preview")
def preview_dividend(body: dict[str, Any] = Body(...)) -> dict[str, Any]:
    try:
        return dividends.preview(body)
    except dividends.DividendError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.post("/api/dividends")
def create_dividend(body: dict[str, Any] = Body(...)) -> dict[str, Any]:
    """記一筆已領股息：加現金、加該檔 stock.dividends。"""
    if CFG.cloud_ready:
        payload = {**body, "version": _resolve_write_version(body)}
        cloud_res = _cloud_write("/api/dividends", "POST", payload)
        div_result = cloud_res.get("dividendResult")
        snapshot = _snapshot_after_cloud(cloud_res)
        if div_result is not None:
            snapshot["dividendResult"] = div_result
        return snapshot

    try:
        outcome = dividends.record(body)
    except dividends.DividendError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    snapshot = _snapshot()
    snapshot["dividendResult"] = outcome
    return snapshot


@app.delete("/api/dividends/{dividend_id}")
def remove_dividend(dividend_id: str) -> dict[str, Any]:
    """只刪流水，不還原現金與累計已領股利。"""
    if CFG.cloud_ready:
        cloud_res = _cloud_write(f"/api/dividends/{dividend_id}", "DELETE", None)
        try:
            AGENT.pull_now()
        except Exception as exc:  # noqa: BLE001
            print(f"[mywallet] 刪股息後 pull 失敗：{exc}")
            try:
                dividends.delete(dividend_id)
            except dividends.DividendError:
                pass
        return cloud_res if cloud_res else {"ok": True, "removed": dividend_id}

    try:
        return dividends.delete(dividend_id)
    except dividends.DividendError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc


# --------------------------------------------------------------------------
# 換匯／轉帳
# --------------------------------------------------------------------------


@app.get("/api/fx-transfers")
def list_fx_transfers(limit: int = 0) -> dict[str, Any]:
    return fx_transfers.load(limit=limit)


@app.post("/api/fx-transfers/preview")
def preview_fx_transfer(body: dict[str, Any] = Body(...)) -> dict[str, Any]:
    try:
        return fx_transfers.preview(body)
    except fx_transfers.FxError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.post("/api/fx-transfers")
def create_fx_transfer(body: dict[str, Any] = Body(...)) -> dict[str, Any]:
    if CFG.cloud_ready:
        payload = {**body, "version": _resolve_write_version(body)}
        cloud_res = _cloud_write("/api/fx-transfers", "POST", payload)
        fx_result = cloud_res.get("fxResult")
        snapshot = _snapshot_after_cloud(cloud_res)
        if fx_result is not None:
            snapshot["fxResult"] = fx_result
        return snapshot
    try:
        outcome = fx_transfers.record(body)
    except fx_transfers.FxError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    snapshot = _snapshot()
    snapshot["fxResult"] = outcome
    return snapshot


@app.put("/api/fx-transfers/{transfer_id}")
def update_fx_transfer(transfer_id: str, body: dict[str, Any] = Body(...)) -> dict[str, Any]:
    if CFG.cloud_ready:
        payload = {**body, "version": _resolve_write_version(body)}
        cloud_res = _cloud_write(f"/api/fx-transfers/{transfer_id}", "PUT", payload)
        fx_result = cloud_res.get("fxResult")
        snapshot = _snapshot_after_cloud(cloud_res)
        if fx_result is not None:
            snapshot["fxResult"] = fx_result
        return snapshot
    try:
        outcome = fx_transfers.update(transfer_id, body)
    except fx_transfers.FxError as exc:
        code = 404 if "找不到" in str(exc) else 400
        raise HTTPException(status_code=code, detail=str(exc)) from exc
    snapshot = _snapshot()
    snapshot["fxResult"] = outcome
    return snapshot


@app.delete("/api/fx-transfers/{transfer_id}")
def remove_fx_transfer(transfer_id: str) -> dict[str, Any]:
    if CFG.cloud_ready:
        cloud_res = _cloud_write(f"/api/fx-transfers/{transfer_id}", "DELETE", None)
        try:
            AGENT.pull_now()
        except Exception as exc:  # noqa: BLE001
            print(f"[mywallet] 刪換匯後 pull 失敗：{exc}")
            try:
                fx_transfers.delete(transfer_id)
            except fx_transfers.FxError:
                pass
        return cloud_res if cloud_res else {"ok": True, "removed": transfer_id}
    try:
        return fx_transfers.delete(transfer_id)
    except fx_transfers.FxError as exc:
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
