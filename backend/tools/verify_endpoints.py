"""端點冒煙測試：起一個真的 uvicorn 服務，用 HTTP 打完所有端點。

**為什麼不是單元測試就好。** 單元測試直接呼叫 handler 函式，繞過了路由註冊、
依賴注入與序列化 —— 而「拆 router 之後某個端點沒掛上」正是只有那一層會出的
錯。`python -c "import main"` 也不算數：Python 不會熱重載，執行中的後端還是
舊的，看似驗過其實沒有（這個坑 CLAUDE.md 記著）。

沙盒設定：另開一份 config.ini 與 data 目錄，**關掉自動登入與雲端**，
所以不會連任何券商、不會動到使用者的持倉、也不會打正式雲端。

隔離靠 `MYWALLET_DATA_DIR`（**必須在 import settings / runtime 之前設好**）。
`settings.load()` 每次都會 `CONFIG_PATH = resolve_config_path()`，只改
`settings.CONFIG_PATH` 會被蓋回本機真實 `config.ini`，雲端與券商就會被誤開。

**踩過的坑（2026-08-06）。** 隔離失敗時這支腳本會把測試持股 POST 進正式雲端
（當時用 2330 / cost 500 / broker fubon），雲端是 SoT，本機 agent 每 30 秒 pull
一次就把假台積電又拉回來 —— 症狀是「持股忽然多出台積電」。所以：
1. 沙盒斷言要擋 cloud / auto_login / 資料路徑三道；
2. 測試代碼用假代碼 `VRFY`，不要用真實標的；
3. 持股建立後用 try/finally 保證刪掉（記帳刪紀錄不還原持倉，中途掛掉會留殘）。

**啟動權杖是開著的**（跟 Tauri 起的後端一樣），所有請求都帶 `X-MyWallet-Token`。
門禁本身（沒帶權杖、外部 Origin、DNS rebinding、CORS preflight）也在這裡驗 ——
那是 middleware，單元測試碰不到。

用法（在 backend/ 底下）：
    python tools/verify_endpoints.py
"""

from __future__ import annotations

import os
import hashlib
import hmac
import secrets
import sys
import tempfile
import threading
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path

BACKEND = Path(__file__).resolve().parent.parent
PORT = 8791
BASE = f"http://127.0.0.1:{PORT}"
# 假代碼：隔離若再失效，至少不會把真實標的寫進正式持倉。
TEST_SYMBOL = "VRFY"
TEST_NAME = "沙盒測試股"
sys.path.insert(0, str(BACKEND))

SANDBOX = Path(tempfile.mkdtemp(prefix="mywallet-verify-")).resolve()
# 先寫沙盒設定，再設環境變數，最後才 import 會讀 config 的模組。
(SANDBOX / "config.ini").write_text(
    "[app]\n"
    "host = 127.0.0.1\n"
    f"port = {PORT}\n"
    "refresh_seconds = 3600\n"
    "auto_login = false\n"
    "[cloud]\n"
    "enabled = false\n"
    "base_url =\n"
    "agent_token =\n",
    encoding="utf-8",
)
# settings.migrate_legacy_data_dir() 在 import 時會把 backend/data 複製進
# MYWALLET_DATA_DIR（目標不存在才複製）。先放空檔擋住，否則 GET 空列表斷言會
# 吃到真資料，而且測到的是被污染的沙盒。
(SANDBOX / "backups").mkdir(exist_ok=True)
for _name in (
    "portfolio.json",
    "history.jsonl",
    "trades.jsonl",
    "repayments.jsonl",
    "dividends.jsonl",
    "fx_transfers.jsonl",
    "dividend_rewards.jsonl",
    "recurring_incomes.json",
    "income_occurrences.jsonl",
    "recurring_expenses.json",
    "expense_occurrences.jsonl",
    "cloud_meta.json",
    "profile.json",
):
    p = SANDBOX / _name
    if not p.exists():
        p.write_text("{}\n" if _name.endswith(".json") else "", encoding="utf-8")
os.environ["MYWALLET_DATA_DIR"] = str(SANDBOX)
# 跟 Tauri spawn 的後端一樣開著權杖。門禁每個請求都讀環境變數，設在這裡就生效，
# 也蓋掉外面 shell 可能殘留的值。
TOKEN = secrets.token_hex(16)
os.environ["MYWALLET_API_TOKEN"] = TOKEN
# 機密存放只有 Windows（DPAPI）與 macOS（鑰匙圈）有實作；CI 跑在 Linux，沒有它的話
# 玉山的查詢會先回 NO_SECRET_STORE、輪不到身分檢查。沙盒一律用記憶體版，
# 各平台驗到的是同一條路徑，也不會寫進使用者的鑰匙圈。
os.environ["MYWALLET_SECRET_STORE"] = "memory"
# 資料匯出存檔：寫進沙盒，不碰使用者真的「下載」資料夾
os.environ["MYWALLET_EXPORT_DIR"] = str(SANDBOX / "exports")

import settings  # noqa: E402

# 保險：就算環境被別處清掉，load() 也必須仍指向沙盒（見下方 assert）。
settings.CONFIG_PATH = SANDBOX / "config.ini"

import dividend_rewards  # noqa: E402
import dividends  # noqa: E402
import fx  # noqa: E402
import fx_transfers  # noqa: E402
import history  # noqa: E402
import incomes  # noqa: E402
import recurring_expenses  # noqa: E402
import liabilities  # noqa: E402
import portfolio  # noqa: E402
import price_history  # noqa: E402
import trades  # noqa: E402
import user_profile  # noqa: E402

# 匯率釘死，不打外部 API。
#
# 這不是為了跑快 —— `/api/snapshot` 第一次會去抓匯率，那支外部服務慢個十幾秒
# 就會讓這裡逾時。**在 CI 上那會變成一個時紅時綠、兩週後被關掉的檢查**，
# 而它要驗的其實是「端點掛上去了沒」，跟匯率一點關係都沒有。
fx.get_rates = lambda *a, **kw: {  # type: ignore[assignment]
    "rates": {"TWD": 1.0, "USD": 32.0, "JPY": 0.21},
    "source": "fallback",
    "updatedAt": 0,
}

# 交易所收盤價也一樣不打外部 API。
#
# 沙盒沒有券商報價，所以只要持倉裡有台股，每次算快照都會走收盤價 fallback，
# 去抓證交所、再抓櫃買的整市場收盤（各 15 秒逾時）。在台灣的機器上很快；
# **GitHub 的 runner 在國外，連過去會卡到超過這裡 10 秒的請求逾時** ——
# 這條檢查因此從 fallback 加進來那天起在 CI 上一直是紅的，本機卻全綠。
#
# 回「查不到」而不是假價格：下面的斷言驗的正是沒有行情來源時的形狀
# （市值退回成本、`sparklines` 是空的）。解析與 fallback 邏輯在
# `test_tw_closes.py`／`test_price_history.py` 用替身驗。
import tw_closes  # noqa: E402

tw_closes.quotes = lambda symbols: {  # type: ignore[assignment]
    str(symbol): None for symbol in symbols
}

# MYWALLET_DATA_DIR 已指向沙盒；resolve_data_dir() 會落在這裡。
# 仍顯式覆寫一次，避免日後模組改用固定路徑時測到真資料。
portfolio.DATA_PATH = SANDBOX / "portfolio.json"
portfolio.BACKUP_DIR = SANDBOX / "backups"
history.DATA_PATH = SANDBOX / "history.jsonl"
price_history.DATA_PATH = SANDBOX / "price_history.json"
trades.DATA_PATH = SANDBOX / "trades.jsonl"
liabilities.DATA_PATH = SANDBOX / "repayments.jsonl"
fx_transfers.DATA_PATH = SANDBOX / "fx_transfers.jsonl"
dividends.DATA_PATH = SANDBOX / "dividends.jsonl"
dividend_rewards.DATA_PATH = SANDBOX / "dividend_rewards.jsonl"
incomes.RULES_PATH = SANDBOX / "recurring_incomes.json"
incomes.OCCURRENCES_PATH = SANDBOX / "income_occurrences.jsonl"
recurring_expenses.RULES_PATH = SANDBOX / "recurring_expenses.json"
recurring_expenses.OCCURRENCES_PATH = SANDBOX / "expense_occurrences.jsonl"
user_profile.PROFILE_PATH = SANDBOX / "profile.json"

portfolio.save(
    {
        "version": 1,
        "stocks": [],
        "cash": [
            {
                "id": "cash-1",
                "institution": "沙盒銀行",
                "currency": "TWD",
                "amount": 100000.0,
                "note": "",
            }
        ],
        "liabilities": [],
        "targets": {"stock": 70, "cash": 30},
    }
)

import requests  # noqa: E402
import uvicorn  # noqa: E402

import cathay_portal  # noqa: E402
import esun_portal  # noqa: E402
import local_guard  # noqa: E402
import main  # noqa: E402
import runtime  # noqa: E402

# 玉山、國泰的查詢在檢查身分之前，先要 playwright 與 Edge。CI 是 Linux、只裝
# requirements-test.txt，兩個都沒有，會先回 NO_PLAYWRIGHT／NO_EDGE，輪不到要驗的
# 身分與 OTP 狀態檢查（本機有 Edge 所以綠燈，只在 CI 紅）。跟機密存放一樣，沙盒裡
# 一律假裝有，各平台驗到同一條路徑。這幾條檢查都在開瀏覽器之前就結束；萬一哪條
# 真的走到要開，Edge 是不存在的路徑，會失敗而不是連到銀行。
for _portal in (esun_portal, cathay_portal):
    _portal.available = lambda: True
    _portal.edge_path = lambda: str(SANDBOX / "no-edge" / "msedge")

# settings.load() 會重解 CONFIG_PATH；確認沙盒真的生效，否則這支腳本會打到
# 本機真實持倉／雲端（比測失敗更糟）。資料路徑也要在沙盒底下 —— 只靠
# cloud_enabled=false 不夠：本機 SoT 路徑一樣會改到 AppData / backend/data。
_cfg = settings.load()
_data_path = Path(portfolio.DATA_PATH).resolve()
_sandbox_ok = (
    not _cfg.cloud_enabled
    and not _cfg.cloud_ready
    and not _cfg.auto_login
    and settings.CONFIG_PATH.resolve() == (SANDBOX / "config.ini")
    and _data_path == (SANDBOX / "portfolio.json").resolve()
    and str(_data_path).startswith(str(SANDBOX))
    and Path(price_history.DATA_PATH).resolve() == (SANDBOX / "price_history.json").resolve()
)
if not _sandbox_ok:
    raise SystemExit(
        "沙盒隔離失敗："
        f"cloud_enabled={_cfg.cloud_enabled} cloud_ready={_cfg.cloud_ready} "
        f"auto_login={_cfg.auto_login} CONFIG_PATH={settings.CONFIG_PATH} "
        f"DATA_PATH={portfolio.DATA_PATH}（預期目錄 {SANDBOX}）"
    )
runtime.CFG = _cfg

server = uvicorn.Server(
    uvicorn.Config(main.app, host="127.0.0.1", port=PORT, log_level="error")
)
threading.Thread(target=server.run, daemon=True).start()

# /api/health 不驗權杖，所以這裡用裸的 requests；其餘請求都走帶權杖的 HTTP。
for _ in range(100):
    try:
        if requests.get(BASE + "/api/health", timeout=1).ok:
            break
    except Exception:
        time.sleep(0.1)
else:
    raise SystemExit("後端沒起來")

failures: list[str] = []
checked = 0


def check(label: str, cond: bool, extra: str = "") -> None:
    global checked
    checked += 1
    if not cond:
        failures.append(f"{label}{(' — ' + extra) if extra else ''}")


HTTP = requests.Session()
HTTP.headers[local_guard.TOKEN_HEADER] = TOKEN


def get(path: str, headers: dict[str, str] | None = None):
    return HTTP.get(BASE + path, headers=headers, timeout=10)


def post(path: str, body=None):
    return HTTP.post(BASE + path, json=body if body is not None else {}, timeout=10)


def put(path: str, body):
    return HTTP.put(BASE + path, json=body, timeout=10)


def delete(path: str, body=None):
    return HTTP.delete(BASE + path, json=body, timeout=10)


# ── 本機門禁（local_guard.py）─────────────────────────────────────────────
# 先驗這段：門禁壞掉時後面每一項都會是 403，看這裡就知道是哪一道。
TAURI = "http://tauri.localhost"
check("GET /api/health 不需要權杖", requests.get(BASE + "/api/health", timeout=10).ok)
_nonce = secrets.token_hex(32)
_proof = requests.get(BASE + "/api/health", params={"challenge": _nonce}, timeout=10).json().get("proof")
check("後端以本次權杖簽章，不需把權杖送給未知監聽者", _proof == hmac.new(TOKEN.encode(), f"mywallet-backend:{_nonce}".encode(), hashlib.sha256).hexdigest())
check("沒帶權杖 → 403", requests.get(BASE + "/api/status", timeout=10).status_code == 403)
check(
    "權杖錯誤 → 403",
    requests.get(
        BASE + "/api/status", headers={local_guard.TOKEN_HEADER: "nope"}, timeout=10
    ).status_code
    == 403,
)
# 這條是整件事的起點：沒有 body 的 POST 是 simple request，瀏覽器不會先 preflight
check(
    "POST 富邦登入沒帶權杖 → 403",
    requests.post(BASE + "/api/providers/fubon/login", timeout=10).status_code == 403,
)
check("外部網頁的 Origin → 403", get("/api/status", {"Origin": "https://evil.example"}).status_code == 403)
check("<img> 類的跨站請求 → 403", get("/api/status", {"Sec-Fetch-Site": "cross-site"}).status_code == 403)
check(
    "DNS rebinding（Host 不是 loopback）→ 403",
    get("/api/status", {"Host": f"evil.example:{PORT}", "Sec-Fetch-Site": "same-origin"}).status_code
    == 403,
)
for _origin in local_guard.ALLOWED_ORIGINS:
    _r = get("/api/status", {"Origin": _origin})
    check(
        f"Origin {_origin} 放行並回 CORS 標頭",
        _r.ok and _r.headers.get("access-control-allow-origin") == _origin,
        str(_r.status_code),
    )
_r = requests.get(BASE + "/api/status", headers={"Origin": TAURI}, timeout=10)
check(
    "403 也帶 CORS 標頭（前端讀得到 detail）",
    _r.status_code == 403 and _r.headers.get("access-control-allow-origin") == TAURI,
)
_preflight = {
    "Access-Control-Request-Method": "POST",
    "Access-Control-Request-Headers": f"content-type,{local_guard.TOKEN_HEADER.lower()}",
}
check(
    "App 的 preflight 允許權杖標頭",
    requests.options(BASE + "/api/stocks", headers={"Origin": TAURI, **_preflight}, timeout=10).ok,
)
_r = requests.options(
    BASE + "/api/stocks", headers={"Origin": "https://evil.example", **_preflight}, timeout=10
)
check(
    "外部網頁的 preflight 被拒",
    not _r.ok and "access-control-allow-origin" not in _r.headers,
    str(_r.status_code),
)


# ── 唯讀 ────────────────────────────────────────────────────────────────
check("GET /api/health", get("/api/health").json()["ok"])
_status = get("/api/status").json()
check("GET /api/status", "settings" in _status)
check(
    "GET /api/status 不回富邦帳號與憑證路徑原值",
    not {"accountId", "certPath", "resolvedCertPath"} & set(_status["settings"]["fubon"]),
    str(sorted(_status["settings"]["fubon"])),
)
check("GET /api/brokers", len(get("/api/brokers").json()["suggestions"]) > 0)
check("GET /api/binance/status 不洩漏憑證", get("/api/binance/status").json() == {"configured": False})
check("GET /api/holdings", get("/api/holdings").json()["version"] == 1)
check("GET /api/history", get("/api/history").json()["count"] == 0)
check("GET /api/quote/2330 → 404", get("/api/quote/2330").status_code == 404)

snap = get("/api/snapshot").json()
check("GET /api/snapshot 有 totals", "totals" in snap)
check("GET /api/snapshot 有 capabilities", snap["capabilities"]["brokerActions"] is True)
check("GET /api/snapshot 現金入帳", snap["totals"]["cashTwd"] == 100000.0)
# 沒有行情來源 → 不記錄、沒有線，但鍵一定在（前端缺值 = 不畫線）
check("GET /api/snapshot 有 sparklines", snap.get("sparklines") == {}, str(snap.get("sparklines")))
check("POST /api/refresh", "totals" in post("/api/refresh").json())

# ── 持股 CRUD（try/finally：中途失敗也要刪掉測試持股）──────────────────
# 記帳的 DELETE 不還原持倉，所以只要 POST 過股票／買進，殘留就會留在沙盒
# （隔離失敗時則是正式雲端）。finally 是最後一道清場。
stock_id: str | None = None
try:
    snap = post(
        "/api/stocks",
        {
            "symbol": TEST_SYMBOL,
            "name": TEST_NAME,
            "lots": [{"shares": 1000, "cost": 500, "broker": "fubon"}],
        },
    ).json()
    check("POST /api/stocks", len(snap["stocks"]) == 1, str(snap)[:120])
    stock_id = snap["stocks"][0]["id"]
    # 寫入後再確認一次資料仍在沙盒（防止 runtime 被別處改寫路徑）
    if Path(portfolio.DATA_PATH).resolve() != (SANDBOX / "portfolio.json").resolve():
        raise SystemExit(f"寫入後 DATA_PATH 偏離沙盒：{portfolio.DATA_PATH}")

    snap = put(
        f"/api/stocks/{stock_id}",
        {
            "symbol": TEST_SYMBOL,
            "name": TEST_NAME,
            "lots": [{"shares": 2000, "cost": 500, "broker": "fubon"}],
        },
    ).json()
    check("PUT /api/stocks/{id}", snap["stocks"][0]["shares"] == 2000)
    check("PUT 不存在的持股 → 404", put("/api/stocks/stk-nope", {"symbol": "X"}).status_code == 404)
    check("POST /api/stocks 空代碼 → 400", post("/api/stocks", {"symbol": ""}).status_code == 400)

    # 拆股 1 拆 2 再 2 併 1：股數回到 2000、成本回到 500
    snap = post(f"/api/stocks/{stock_id}/split", {"ratioFrom": 1, "ratioTo": 2}).json()
    lot = snap["stocks"][0]["lots"][0]
    check("POST /api/stocks/{id}/split", (lot["shares"], lot["cost"]) == (4000, 250), str(lot))
    snap = post(f"/api/stocks/{stock_id}/split", {"ratioFrom": 2, "ratioTo": 1}).json()
    check("拆股反向還原", snap["stocks"][0]["shares"] == 2000)
    check(
        "拆股比例相同 → 400",
        post(f"/api/stocks/{stock_id}/split", {"ratioFrom": 1, "ratioTo": 1}).status_code == 400,
    )
    check(
        "拆股不存在的持股 → 404",
        post("/api/stocks/stk-nope/split", {"ratioFrom": 1, "ratioTo": 2}).status_code == 404,
    )

    # ── 目標配置 ────────────────────────────────────────────────────────────
    check(
        "POST /api/targets",
        post("/api/targets", {"stock": 80, "cash": 20}).json()["rebalance"]["targets"]["stock"]
        == 80,
    )

    # ── 現金 CRUD ───────────────────────────────────────────────────────────
    snap = post("/api/cash", {"institution": "第二銀行", "currency": "USD", "amount": 500}).json()
    check("POST /api/cash", len(snap["cash"]) == 2)
    cash_id = [c for c in snap["cash"] if c["institution"] == "第二銀行"][0]["id"]
    check(
        "PUT /api/cash/{id}",
        any(
            c["amount"] == 900
            for c in put(
                f"/api/cash/{cash_id}",
                {"institution": "第二銀行", "currency": "USD", "amount": 900},
            ).json()["cash"]
        ),
    )
    check(
        "PUT 不存在的帳戶 → 404",
        put("/api/cash/cash-nope", {"institution": "X"}).status_code == 404,
    )
    check("DELETE /api/cash/{id}", len(delete(f"/api/cash/{cash_id}").json()["cash"]) == 1)

    # ── 現金餘額同步（沙盒沒登入永豐：plan 要回 ok:false 帶人話，不是 500 或餘額 0）──
    check("GET /api/cash-sync/nope/plan → 404", get("/api/cash-sync/nope/plan").status_code == 404)
    cs_plan = get("/api/cash-sync/sinopac/plan").json()
    check("GET /api/cash-sync/sinopac/plan 未登入 → ok:false", cs_plan.get("ok") is False and bool(cs_plan.get("error")))
    check("POST /api/cash-sync/sinopac/apply 沒有 keys → 400", post("/api/cash-sync/sinopac/apply", {"keys": []}).status_code == 400)
    check("POST /api/cash-sync/links/{id}/unlink", "cash" in post("/api/cash-sync/links/cash-nope/unlink").json())
    check("GET /api/snapshot 有 cashLinks", get("/api/snapshot").json().get("cashLinks") == {})

    # ── 資料匯出存檔（只落地前端給的檔案；檔名收緊） ──
    exp = post("/api/export/save", {"fileName": "mywallet-data-export-2026-09-24.json", "contentBase64": "e30="})
    exp_path = Path(exp.json().get("path", "")) if exp.status_code == 200 else None
    check(
        "POST /api/export/save 寫進沙盒",
        exp_path is not None and exp_path.parent == SANDBOX / "exports" and exp_path.read_bytes() == b"{}",
        exp.text[:120],
    )
    check(
        "POST /api/export/save 帶路徑的檔名 → 400",
        post("/api/export/save", {"fileName": "../x.json", "contentBase64": "e30="}).status_code == 400,
    )

    # ── 集保 e 存摺（沙盒沒有裝置身分：status 要能回、connect 缺欄位 400、otp 沒有 challenge 410）──
    tdcc_st = get("/api/tdcc/status").json()
    check("GET /api/tdcc/status", tdcc_st.get("status") == "unconfigured" and tdcc_st.get("configured") is False)
    check("GET /api/tdcc/status 不含識別資料", "userId" not in tdcc_st and "deviceId" not in tdcc_st)
    check("POST /api/tdcc/connect 空 body → 400", post("/api/tdcc/connect", {}).status_code == 400)
    check("POST /api/tdcc/otp 沒有 challenge → 410", post("/api/tdcc/otp", {"otp": "123456"}).status_code == 410)
    check("POST /api/tdcc/otp/resend 沒有 challenge → 410", post("/api/tdcc/otp/resend").status_code == 410)
    check("POST /api/tdcc/disconnect", post("/api/tdcc/disconnect", {}).json().get("status") == "unconfigured")
    tdcc_plan = get("/api/cash-sync/tdcc/plan").json()
    check("GET /api/cash-sync/tdcc/plan 未驗證 → errorCode", tdcc_plan.get("errorCode") == "TDCC_NEEDS_VERIFICATION")
    # ── 直連銀行（玉山；沒有身分、沒有快照）：apply 428、status、forget ──
    check("POST /api/cash-sync/esun/apply 無快照 → 428", post("/api/cash-sync/esun/apply", {"cardKeys": ["esun:card:TWD"]}).status_code == 428)
    check("GET /api/cash-sync/esun/status 未設定", get("/api/cash-sync/esun/status").json().get("configured") is False)
    check("POST /api/card-sync/links/{id}/unlink", "liabilities" in post("/api/card-sync/links/lia-nope/unlink").json())
    tx = get("/api/card-sync/transactions/lia-nope").json()
    check("GET /api/card-sync/transactions/{id} 沒綁定", tx.get("ok") is True and tx.get("linked") is False and tx.get("items") == [])
    imp = post("/api/card-sync/transactions/lia-nope/import", {"ids": ["tx-1"]})
    check("POST /api/card-sync/transactions/{id}/import 沒明細 → 400", imp.status_code == 400, str(imp.status_code))
    check("POST /api/cash-sync/esun/forget", post("/api/cash-sync/esun/forget").json().get("ok") is True)
    check("GET /api/snapshot 有 liabilityLinks", get("/api/snapshot").json().get("liabilityLinks") == {})
    esun_plan = get("/api/cash-sync/esun/plan").json()
    check(
        "GET /api/cash-sync/esun/plan 第一次 → ESUN_NEEDS_IDENTITY、不說過期",
        esun_plan.get("errorCode") == "ESUN_NEEDS_IDENTITY" and "過期" not in str(esun_plan.get("error")),
    )
    check("POST /api/cash-sync/esun/query 缺身分 → ESUN_NEEDS_IDENTITY", post("/api/cash-sync/esun/query", {"password": "x"}).json().get("errorCode") == "ESUN_NEEDS_IDENTITY")
    check("GET /api/cash-sync/esun/status 標示 experimental", get("/api/cash-sync/esun/status").json().get("experimental") is True)
    cathay_plan = get("/api/cash-sync/cathay/plan").json()
    check(
        "GET /api/cash-sync/cathay/plan 第一次 → CATHAY_NEEDS_IDENTITY、不說過期",
        cathay_plan.get("errorCode") == "CATHAY_NEEDS_IDENTITY" and "過期" not in str(cathay_plan.get("error")) and cathay_plan.get("errorExtra") == {},
    )
    check("POST /api/cash-sync/cathay/query 缺身分 → CATHAY_NEEDS_IDENTITY", post("/api/cash-sync/cathay/query", {"password": "x"}).json().get("errorCode") == "CATHAY_NEEDS_IDENTITY")
    check(
        "POST /api/cash-sync/cathay/query 沒有等待中的驗證 → CATHAY_NEEDS_QUERY（不開瀏覽器）",
        post("/api/cash-sync/cathay/query", {"otpChannel": "sms"}).json().get("errorCode") == "CATHAY_NEEDS_QUERY",
    )
    check("GET /api/cash-sync/cathay/status", get("/api/cash-sync/cathay/status").json().get("trustedDevice") is False)
    check("GET /api/tdcc/reconcile 未驗證 → 428", get("/api/tdcc/reconcile").status_code == 428)
    check("POST /api/tdcc/broker-map 缺 map → 400", post("/api/tdcc/broker-map", {}).status_code == 400)
    check("POST /api/tdcc/broker-map", post("/api/tdcc/broker-map", {"map": {"9A92": "永豐"}}).json()["map"] == {"9A92": "sinopac"})

    holding = post("/api/holdings/preview", {"market": "UK", "lots": [{"shares": 100, "cost": 4.5}]}).json()
    check("POST /api/holdings/preview 英股手續費 0.15%", holding["fee"] == 0.68 and holding["total"] == 450.68)

    # ── 交易紀錄 ────────────────────────────────────────────────────────────
    check("GET /api/trades", get("/api/trades").json()["summary"]["count"] == 0)
    preview = post(
        "/api/trades/preview",
        {"side": "buy", "symbol": TEST_SYMBOL, "shares": 1000, "price": 500},
    ).json()
    check("POST /api/trades/preview 有手續費", preview["fee"] > 0)

    snap = post(
        "/api/trades",
        {
            "side": "buy",
            "symbol": TEST_SYMBOL,
            "shares": 1000,
            "price": 500,
            "date": "2026-08-01",
            "broker": "fubon",
        },
    ).json()
    check("POST /api/trades", snap["tradeResult"]["trade"]["side"] == "buy", str(snap)[:120])
    trade_id = snap["tradeResult"]["trade"]["id"]
    check(
        "PUT /api/trades/{id}",
        put(
            f"/api/trades/{trade_id}",
            {
                "side": "buy",
                "symbol": TEST_SYMBOL,
                "shares": 500,
                "price": 500,
                "date": "2026-08-01",
            },
        ).json()["tradeResult"]["trade"]["shares"]
        == 500,
    )
    check("DELETE /api/trades/{id}", delete(f"/api/trades/{trade_id}").json()["ok"])
    check("DELETE 不存在的交易 → 404", delete("/api/trades/trd-nope").status_code == 404)

    # 真正走 HTTP 的今日買進損益，行情固定在沙盒，不碰券商。
    saved_quotes = runtime.HUB.quotes
    try:
        runtime.HUB.quotes = lambda symbols: {
            TEST_SYMBOL: {"price": 505, "previousClose": 500, "change": 5}
        }
        baseline = next(s for s in get("/api/snapshot").json()["stocks"] if s["symbol"] == TEST_SYMBOL)
        today = datetime.now(timezone(timedelta(hours=8))).date().isoformat()
        bought = post("/api/trades", {
            "side": "buy", "symbol": TEST_SYMBOL, "shares": 10, "price": 510, "date": today,
        }).json()
        trade = bought["tradeResult"]["trade"]
        row = next(s for s in bought["stocks"] if s["symbol"] == TEST_SYMBOL)
        check("今日買進以成交成本計算損益", row["dayPl"] == baseline["shares"] * 5 - 50)
        sold = post("/api/trades", {
            "side": "sell", "symbol": TEST_SYMBOL, "lotId": trade["lotId"],
            "shares": 5, "price": 505, "date": today,
        }).json()
        row = next(s for s in sold["stocks"] if s["symbol"] == TEST_SYMBOL)
        check("今日部分減碼只計剩餘股數", row["dayPl"] == baseline["shares"] * 5 - 25)
        closed = post("/api/trades", {
            "side": "sell", "symbol": TEST_SYMBOL, "lotId": trade["lotId"],
            "shares": 5, "price": 505, "date": today,
        }).json()
        for result in (bought, sold, closed):
            delete(f"/api/trades/{result['tradeResult']['trade']['id']}")
    finally:
        runtime.HUB.quotes = saved_quotes

    # ── 已領股息與股息待領 ──────────────────────────────────────────────────
    check("GET /api/dividends", get("/api/dividends").json()["summary"]["count"] == 0)
    check("GET /api/dividend-rewards", get("/api/dividend-rewards").json()["summary"]["count"] == 0)
    reward = post(
        "/api/dividend-rewards",
        {"stockId": stock_id, "amount": 1500, "note": "verify"},
    ).json()["reward"]
    check("POST /api/dividend-rewards", reward["amount"] == 1500, str(reward)[:120])
    rid = reward["id"]
    snap = post(
        f"/api/dividend-rewards/{rid}/claim",
        {"cashId": "cash-1"},
    ).json()
    check(
        "POST /api/dividend-rewards/{id}/claim",
        snap["dividendResult"]["dividend"]["amount"] == 1500,
        str(snap)[:120],
    )
    check("claim 後佇列清空", get("/api/dividend-rewards").json()["summary"]["count"] == 0)
    div_id = snap["dividendResult"]["dividend"]["id"]
    check("DELETE /api/dividends/{id}", delete(f"/api/dividends/{div_id}").json()["ok"])
    rid2 = post(
        "/api/dividend-rewards", {"stockId": stock_id, "amount": 100}
    ).json()["reward"]["id"]
    check(
        "DELETE /api/dividend-rewards/{id}",
        delete(f"/api/dividend-rewards/{rid2}").json()["ok"],
    )

    # ── 換匯／轉帳 ──────────────────────────────────────────────────────────
    check("GET /api/fx-transfers", get("/api/fx-transfers").json()["summary"]["count"] == 0)
    snap = post("/api/cash", {"institution": "外幣戶", "currency": "USD", "amount": 0}).json()
    usd_id = [c for c in snap["cash"] if c["institution"] == "外幣戶"][0]["id"]
    body = {
        "fromCashId": "cash-1",
        "toCashId": usd_id,
        "fromAmount": 3200,
        "toAmount": 100,
        "date": "2026-08-01",
    }
    check(
        "POST /api/fx-transfers/preview",
        post("/api/fx-transfers/preview", body).json()["isFx"] is True,
    )
    snap = post("/api/fx-transfers", body).json()
    check(
        "POST /api/fx-transfers",
        snap["fxResult"]["transfer"]["toAmount"] == 100,
        str(snap)[:120],
    )
    fx_id = snap["fxResult"]["transfer"]["id"]
    check(
        "PUT /api/fx-transfers/{id}",
        put(f"/api/fx-transfers/{fx_id}", {**body, "toAmount": 101}).json()["fxResult"][
            "transfer"
        ]["toAmount"]
        == 101,
    )
    check("DELETE /api/fx-transfers/{id}", delete(f"/api/fx-transfers/{fx_id}").json()["ok"])

    # ── 負債與還款 ──────────────────────────────────────────────────────────
    snap = post(
        "/api/liabilities",
        {
            "kind": "card",
            "institution": "沙盒卡",
            "currency": "TWD",
            "balance": 8000,
            "dueDay": 15,
            "cashId": "cash-1",
        },
    ).json()
    check("POST /api/liabilities", len(snap["liabilities"]) == 1, str(snap)[:120])
    lia_id = snap["liabilities"][0]["id"]
    check("負債有待繳判定", snap["liabilities"][0]["due"]["tracked"] is True)
    check(
        "totals.netWorth = total − liabilities",
        abs(
            snap["totals"]["netWorth"]
            - (snap["totals"]["total"] - snap["totals"]["liabilities"])
        )
        < 0.01,
    )
    check(
        "PUT /api/liabilities/{id}",
        put(
            f"/api/liabilities/{lia_id}",
            {
                "kind": "card",
                "institution": "沙盒卡",
                "currency": "TWD",
                "balance": 7000,
                "dueDay": 15,
                "cashId": "cash-1",
            },
        ).json()["liabilities"][0]["balance"]
        == 7000,
    )
    check(
        "PUT 不存在的負債 → 404",
        put("/api/liabilities/lia-nope", {"kind": "card", "institution": "X"}).status_code
        == 404,
    )
    check(
        "幣別不符的扣款帳戶 → 400",
        post(
            "/api/liabilities",
            {
                "kind": "loan",
                "institution": "壞的",
                "currency": "TWD",
                "balance": 1,
                "cashId": usd_id,
            },
        ).status_code
        == 400,
    )

    check("GET /api/liabilities（還款列表）", get("/api/liabilities").json()["summary"]["count"] == 0)
    check(
        "POST /api/repayments/preview",
        post(
            "/api/repayments/preview",
            {"liabilityId": lia_id, "cashId": "cash-1", "amount": 2000},
        ).json()["balanceAfter"]
        == 5000,
    )
    snap = post(
        "/api/repayments",
        {"liabilityId": lia_id, "cashId": "cash-1", "amount": 2000, "date": "2026-08-15"},
    ).json()
    check(
        "POST /api/repayments 減負債",
        snap["liabilities"][0]["balance"] == 5000,
        str(snap)[:120],
    )
    rep_id = snap["repaymentResult"]["repayment"]["id"]
    check(
        "PUT /api/repayments/{id}",
        put(
            f"/api/repayments/{rep_id}",
            {"liabilityId": lia_id, "cashId": "cash-1", "amount": 2500, "date": "2026-08-15"},
        ).json()["repaymentResult"]["repayment"]["amount"]
        == 2500,
    )
    check(
        "超額還款 → 400",
        post(
            "/api/repayments",
            {"liabilityId": lia_id, "cashId": "cash-1", "amount": 999999},
        ).status_code
        == 400,
    )
    check("DELETE /api/repayments/{id}", delete(f"/api/repayments/{rep_id}").json()["ok"])
    check(
        "DELETE /api/liabilities/{id}",
        delete(f"/api/liabilities/{lia_id}").json()["liabilities"] == [],
    )

    # ── 消費紀錄（純流水，不改 portfolio）────────────────────────────────
    before_expense_version = get("/api/snapshot").json()["version"]
    category_res = post("/api/expense-categories", {"name": "攝影器材"})
    check(
        "POST /api/expense-categories",
        category_res.status_code == 200 and "攝影器材" in category_res.json()["categories"],
    )
    check(
        "DELETE /api/expense-categories",
        delete("/api/expense-categories", {"name": "攝影器材"}).status_code == 200,
    )
    expense_body = {
        "date": "2026-09-21",
        "title": "測試消費",
        "category": "其他",
        "merchant": "測試商家",
        "currency": "TWD",
        "amount": 1234,
        "note": "端點驗證",
    }
    exp_res = post("/api/expenses", expense_body)
    exp_row = exp_res.json().get("expense") or {}
    exp_id = exp_row.get("id") or "missing"
    check("POST /api/expenses", exp_res.status_code == 200 and exp_id.startswith("exp-"))
    check("GET /api/expenses", get("/api/expenses").json()["summary"]["count"] == 1)
    expense_body["amount"] = 2345
    exp_update = put(f"/api/expenses/{exp_id}", expense_body)
    check(
        "PUT /api/expenses/{id}",
        exp_update.status_code == 200 and exp_update.json()["expense"]["amount"] == 2345,
    )
    check(
        "DELETE /api/expenses/{id}",
        delete(f"/api/expenses/{exp_id}").status_code == 200,
    )
    check(
        "消費 CRUD 不改 portfolio.version",
        get("/api/snapshot").json()["version"] == before_expense_version,
    )

    before_income_version = get("/api/snapshot").json()["version"]
    income_rule = {
        "name": "測試月薪", "category": "薪資", "currency": "TWD",
        "expectedAmount": 50000, "dayOfMonth": 5, "startMonth": "2026-09",
        "endMonth": "", "active": True, "note": "端點驗證",
    }
    income_res = post("/api/recurring-incomes", income_rule)
    income_id = (income_res.json().get("rule") or {}).get("id") or "missing"
    check("POST /api/recurring-incomes", income_res.status_code == 200 and income_id.startswith("rin-"))
    receive_res = post(
        f"/api/recurring-incomes/{income_id}/periods/2026-09/receive",
        {"receivedDate": "2026-09-05", "amount": 51000},
    )
    occurrence_id = (receive_res.json().get("occurrence") or {}).get("id") or "missing"
    check("POST 固定收入確認收到", receive_res.status_code == 200 and occurrence_id.startswith("inc-"))
    check("GET /api/incomes", get("/api/incomes?year=2026").json()["summary"]["receivedCount"] == 1)
    check("DELETE /api/income-occurrences/{id}", delete(f"/api/income-occurrences/{occurrence_id}").status_code == 200)
    check("固定收入 CRUD 不改 portfolio.version", get("/api/snapshot").json()["version"] == before_income_version)

    before_recurring_expense_version = get("/api/snapshot").json()["version"]
    expense_rule = {
        "name": "測試房租", "category": "居住", "merchant": "測試房東",
        "currency": "TWD", "expectedAmount": 18000, "dayOfMonth": 1,
        "startMonth": "2026-09", "endMonth": "", "active": True,
        "note": "端點驗證",
    }
    expense_rule_res = post("/api/recurring-expenses", expense_rule)
    expense_rule_id = (expense_rule_res.json().get("rule") or {}).get("id") or "missing"
    check(
        "POST /api/recurring-expenses",
        expense_rule_res.status_code == 200 and expense_rule_id.startswith("rex-"),
    )
    pay_res = post(
        f"/api/recurring-expenses/{expense_rule_id}/periods/2026-09/pay",
        {"paidDate": "2026-09-01", "amount": 18000},
    )
    expense_occurrence_id = (pay_res.json().get("occurrence") or {}).get("id") or "missing"
    check(
        "POST 固定支出確認支付",
        pay_res.status_code == 200 and expense_occurrence_id.startswith("exo-"),
    )
    check(
        "GET /api/recurring-expenses",
        len(get("/api/recurring-expenses?year=2026").json()["occurrences"]) == 1,
    )
    check(
        "DELETE /api/expense-occurrences/{id}",
        delete(f"/api/expense-occurrences/{expense_occurrence_id}").status_code == 200,
    )
    check(
        "固定支出 CRUD 不改 portfolio.version",
        get("/api/snapshot").json()["version"] == before_recurring_expense_version,
    )

    # ── 個人資料（顯示名稱＋頭像；不改 portfolio）──────────────────────────
    before_profile_version = get("/api/snapshot").json()["version"]
    check(
        "GET /api/profile 預設值",
        get("/api/profile").json() == {"displayName": "", "avatar": "", "updatedAt": None},
    )
    _avatar = "data:image/png;base64,iVBORw0KGgo="
    profile_res = put("/api/profile", {"displayName": "  沙盒使用者  ", "avatar": _avatar})
    check(
        "PUT /api/profile",
        profile_res.status_code == 200
        and profile_res.json().get("displayName") == "沙盒使用者"
        and profile_res.json().get("avatar") == _avatar
        and bool(profile_res.json().get("updatedAt")),
        profile_res.text[:120],
    )
    check(
        "PUT /api/profile 部分更新只改有帶的欄位",
        put("/api/profile", {"avatar": ""}).json() == {
            **get("/api/profile").json(),
            "displayName": "沙盒使用者",
            "avatar": "",
        },
    )
    check(
        "PUT /api/profile 名稱超過 24 字 → 400",
        put("/api/profile", {"displayName": "字" * 25}).status_code == 400,
    )
    check(
        "PUT /api/profile 非物件 → 400",
        put("/api/profile", ["nope"]).status_code == 400,
    )
    check(
        "PUT /api/profile 頭像不是圖片 data URL → 400",
        put("/api/profile", {"avatar": "https://example.com/a.png"}).status_code == 400,
    )
    check(
        "個人資料不改 portfolio.version",
        get("/api/snapshot").json()["version"] == before_profile_version,
    )

    # ── 券商與同步（沒有 SDK，走的是錯誤路徑，但路由必須在）─────────────────
    check("POST 未知券商登出 → 404", post("/api/providers/nope/logout").status_code == 404)
    check("GET 未知券商 plan → 404", get("/api/sync/nope/plan").status_code == 404)
    check(
        "POST 未知券商 apply → 404",
        post("/api/sync/nope/apply", {"symbols": ["x"]}).status_code == 404,
    )
    check(
        "GET /api/sync/fubon/plan 回 ok=false（沒登入，不替使用者登入）",
        get("/api/sync/fubon/plan").json()["ok"] is False,
    )
    check(
        "POST apply 沒選項目 → 400",
        post("/api/sync/sinopac/apply", {"symbols": [], "removeSymbols": []}).status_code
        == 400,
    )
    check(
        "GET /api/sync/sinopac/plan 回 ok=false（沒登入）",
        get("/api/sync/sinopac/plan").json()["ok"] is False,
    )
    check(
        "GET /api/debug/fubon/positions 沒登入 → 409（不替使用者登入）",
        get("/api/debug/fubon/positions").status_code == 409,
    )
    # 券商登入端點**只驗有沒有掛上，不實際呼叫**。
    #
    # 富邦與永豐：這台機器若沒有憑證，戳它們只是在測「沒有憑證會怎樣」，
    # 那已經有單元測試了。元大 API 已移除。
    LOGIN_ROUTES = [
        ("/api/providers/fubon/login", "post"),
        ("/api/providers/sinopac/login", "post"),
    ]
    spec_paths = get("/openapi.json").json()["paths"]
    for path, method in LOGIN_ROUTES:
        check(f"{method.upper()} {path} 有註冊", method in (spec_paths.get(path) or {}))

    # 順便把端點總數釘住。拆 router 之後最容易發生的錯就是某個
    # 檔案忘了 include，而那不會有任何測試失敗 —— 只會有一個端點安靜地 404。
    # 元大 login 與 /api/debug/fubon/{kind} 移除後為 47；股息待領 +4、消費 CRUD +4、
    # 分類 +2、固定收入規則／每月處理 +10、固定支出規則／每月處理 +8 → 75；
    # 現金餘額同步（plan / apply / unlink / ignore）+4 → 79；集保 e 存摺 +5 → 84；庫存對帳 +2 → 86；直連銀行（query / card unlink / forget / status，當初為中信加的）+4 → 90；
    # 資料匯出 +1 → 91；刷卡明細 +1 → 92；刷卡匯入收支 +1 → 93；幣安唯讀同步 +4 → 97；永豐成交 +2 → 99；
    # 券商自動登入開關 +1 → 100；富邦帳務原始回傳 /api/debug/fubon/positions +1 → 101；
    # 持股視窗試算 /api/holdings/preview +1 → 102；各券商手續費率 /api/settings/fees +1 → 103。
    # 移除直接入帳股息（POST /api/dividends、/api/dividends/preview）與舊版登入／登出（/api/login、/api/logout）-4 → 99。
    # 拆股 /api/stocks/{id}/split +1 → 100。個人資料 GET／PUT /api/profile +2 → 102。
    _n_ops = sum(len(ops) for ops in spec_paths.values() if isinstance(ops, dict))
    check("端點總數 102", _n_ops == 102, str(_n_ops))

    # ── 設定 ────────────────────────────────────────────────────────────────
    check(
        "POST /api/settings/refresh",
        post("/api/settings/refresh", {"seconds": 60}).json()["refreshSeconds"] == 60,
    )
    check(
        "POST /api/settings/refresh 非數字 → 400",
        post("/api/settings/refresh", {"seconds": "abc"}).status_code == 400,
    )
    check(
        "POST /api/settings/fees 富邦",
        post("/api/settings/fees", {"brokers": {"fubon": {"twDiscount": 0.18}}}).json()["fees"]["brokers"]["fubon"][
            "twDiscount"
        ]
        == 0.18,
    )
    check(
        "POST /api/settings/fees 不支援的券商 → 400",
        post("/api/settings/fees", {"brokers": {"yuanta": {"twDiscount": 0.5}}}).status_code == 400,
    )
    # 沙盒沒有券商金鑰，就算開關打開也不會真的登入
    check(
        "POST /api/providers/sinopac/auto-login 開",
        post("/api/providers/sinopac/auto-login", {"enabled": True}).json()["autoLogin"] is True
        and get("/api/status").json()["settings"]["sinopac"]["autoLogin"] is True,
    )
    check(
        "POST /api/providers/sinopac/auto-login 關",
        post("/api/providers/sinopac/auto-login", {"enabled": False}).json()["autoLogin"] is False
        and get("/api/status").json()["settings"]["sinopac"]["autoLogin"] is False,
    )
    check(
        "POST 未知券商 auto-login → 404",
        post("/api/providers/nope/auto-login", {"enabled": True}).status_code == 404,
    )
    check(
        "POST auto-login 非布林 → 400",
        post("/api/providers/fubon/auto-login", {"enabled": "yes"}).status_code == 400,
    )
    check(
        "POST /api/provider",
        post("/api/provider", {"provider": "sinopac"}).json()["connection"]["provider"]
        == "sinopac",
    )

    # ── 刪持股（正常路徑；finally 再保險一次）──────────────────────────────
    check("DELETE /api/stocks/{id}", delete(f"/api/stocks/{stock_id}").json()["stocks"] == [])
    stock_id = None  # 已清掉，finally 不必再刪
finally:
    if stock_id:
        try:
            delete(f"/api/stocks/{stock_id}")
        except Exception:
            pass

server.should_exit = True
print(f"\n沙盒：{SANDBOX}")
print(f"檢查 {checked} 項，失敗 {len(failures)} 項")
for f in failures:
    print("  X", f)
print("全部通過" if not failures else "有失敗")
sys.exit(1 if failures else 0)
