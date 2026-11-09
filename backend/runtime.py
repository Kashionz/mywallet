"""後端的共用執行期：設定、券商連線、雲端 proxy、snapshot 組裝。

`main.py` 只負責建 FastAPI app 與掛 router；**所有 router 共用的東西都住在這裡**。

## 為什麼 router 一律用 `runtime.xxx()` 而不是 `from runtime import xxx`

因為 `CFG` 會在執行期被 `reload_config()` 重新綁定，而測試要能把
`cloud_write` / `snapshot` 換掉。`from runtime import CFG` 綁的是 import 當下的
物件，之後 runtime 換掉自己的 CFG，router 手上那份還是舊的 —— 症狀是改了設定
之後某些端點行為沒變，而且只有部分端點如此。

走屬性存取（`runtime.CFG`）就沒有這個問題，測試也只要 patch 一個地方。
唯一的例外是純函式與常數（`ACCOUNT_PROVIDERS`），那些直接 import 沒差。

## 雲端 SoT 的兩種寫入形狀

`cloud.enabled=true` 時本機是 proxy 而不是 SoT。五組 CRUD 的分支長得幾乎一樣，
所以抽成兩個 helper：

- `proxy_write()` —— 會改持倉／餘額的寫入。帶 `version` 樂觀鎖，成功後把本機
  JSON 快取對齊雲端，回完整 snapshot。
- `proxy_ledger_delete()` —— 刪流水帳一列。**不 bump version、不改持倉**，
  所以拉不到快取時可以安全降級成只刪本機那一列。

兩個都在 `cloud.enabled=false` 時回 `None`，呼叫端接著走本機路徑 ——
「雲端就緒嗎」這個判斷因此只實作一次。
"""

from __future__ import annotations

import json
import threading
import time
from collections.abc import Callable
from datetime import date, datetime, timedelta, timezone
from typing import Any

from fastapi import HTTPException

import bank_common
import card_transactions
import cathay
import brokers
import esun
import expenses
import fees
import fx
import global_quotes
import history
import tw_closes
import liabilities
import liability_logic
import portfolio
import price_history
import remote_sync_contract
import settings
import source_links
import tdcc
import trades
from cloud_agent import AGENT, META_PATH
from market_data import MarketDataHub

CFG = settings.load()
HUB = MarketDataHub(CFG)

# 能查庫存／餘額並做同步的券商。行情用 HUB。
ACCOUNT_PROVIDERS = brokers.API_PROVIDERS


def account_client(name: str):
    """能查庫存的券商用戶端。行情用 HUB，帳務走這裡。"""
    if name not in ACCOUNT_PROVIDERS:
        raise ValueError(f"{name} 不支援帳務查詢")
    return HUB.client(name)


# 能回報「現金帳戶餘額」的來源。**跟 ACCOUNT_PROVIDERS / brokers.API_PROVIDERS 是
# 兩件事**：那兩份是券商庫存，這份是銀行／交割戶餘額；雲端 job_store 用
# API_PROVIDERS 判斷哪些券商可遠端觸發，把銀行塞進去會讓它誤判。
# 清單本身在 remote_sync_contract（雲端也讀那份），這裡不另存一份
CASH_SOURCES = remote_sync_contract.CASH_SOURCES
CASH_SOURCE_LABELS = {
    "sinopac": "永豐證券交割戶",
    "fubon": "富邦證券交割戶",
    "tdcc": "集保 e 存摺交割戶",
    "esun": "玉山銀行",
    "cathay": "國泰世華",
}
# 交割戶餘額直接問券商 API 的來源（其餘走集保或直連銀行）
BROKER_CASH_SOURCES = ("sinopac", "fubon")
# 能回報信用卡帳單、寫進 liabilities（kind=card）的來源
CARD_SOURCES = ("esun", "cathay")
# 每次查詢都要使用者輸入密碼的來源（沒有可復用的 session）：plan 走 POST query
CREDENTIAL_SOURCES = ("esun", "cathay")


class CashSourceError(Exception):
    """來源查詢失敗，訊息是要給使用者看的一行字。`code` 給前端分流（例如需要驗證）。"""

    def __init__(self, message: str, code: str = "", extra: dict[str, Any] | None = None) -> None:
        super().__init__(message)
        self.code = code
        # 給前端的附加資訊（例如驗證碼寄到哪），原樣帶進 plan 的 errorExtra
        self.extra = extra or {}


def tdcc_session():
    """集保 session 單例。走屬性存取讓測試能換掉（同 CFG 的理由）。"""
    return tdcc.SESSION


def bank_connector(name: str):
    """需要密碼的直連銀行 connector（fetch / snapshot / status / forget 同一個介面）。"""
    if name == "esun":
        return esun.CONNECTOR
    if name == "cathay":
        return cathay.CONNECTOR
    raise ValueError(f"{name} 不是直連銀行")


def _save_card_transactions(source: str) -> None:
    """查詢成功後把刷卡明細存到本機（只給畫面看）。存不了不影響這次查詢。"""
    try:
        snap = bank_connector(source).snapshot()
        card_transactions.save_snapshot(source, snap.get("cardTransactions") or {}, snap.get("fetchedAt"))
    except (bank_common.BankUserError, OSError) as exc:
        print(f"[mywallet] 刷卡明細存檔失敗：{type(exc).__name__}")


def card_transactions_for(liability_id: str) -> dict[str, Any]:
    """負債列 → 綁定的卡片 key → 本機存的刷卡明細。沒綁、或還沒查過都回 ok 但沒有 items。"""
    link = source_links.load()["liabilities"].get(liability_id)
    if not link:
        return {"ok": True, "linked": False, "items": [], "fetchedAt": None, "partial": False, "source": None}
    source = str(link.get("source") or "")
    entry = card_transactions.for_key(str(link.get("key") or ""))
    items = card_transactions.annotate(entry, expenses._read_lines())
    return {
        "ok": True,
        "linked": True,
        "source": source,
        "label": link.get("label"),
        "supported": source in ("esun", "cathay"),
        "fetchedAt": entry.get("fetchedAt") if entry else None,
        "partial": bool(entry.get("partial")) if entry else False,
        "items": items,
        "categories": expenses.load_categories(),
    }


_CARD_IMPORT_LOCK = threading.Lock()


def import_card_transactions(liability_id: str, body: dict[str, Any]) -> dict[str, Any]:
    """把勾選的刷卡明細寫成收支的消費紀錄。payload 只帶 id 與分類 —— 金額、日期、商店都從
    本機存的明細拿，不信前端。雲端 SoT 時逐筆寫到雲端，全部寫完才 pull 一次。

    中途失敗：已寫進去的那些照樣記成「已匯入」（否則重試會重複），剩下的回報錯誤。"""
    if not _CARD_IMPORT_LOCK.acquire(blocking=False):
        raise CashSourceError("上一次匯入還在進行中", "IMPORT_BUSY")
    try:
        state = card_transactions_for(liability_id)
        if not state["linked"] or state["fetchedAt"] is None:
            raise CashSourceError("這張卡還沒有刷卡明細可以匯入", "NO_TRANSACTIONS")
        ids = [str(x) for x in (body.get("ids") or []) if x]
        category = str(body.get("category") or "").strip() or "其他"
        label = str(state.get("label") or "信用卡")
        todo = card_transactions.import_payloads(state["items"], ids, category, label)
        key = str(source_links.load()["liabilities"][liability_id].get("key") or "")
        done: dict[str, str] = {}
        error: str | None = None
        try:
            for tx_id, payload in todo:
                if CFG.cloud_ready:
                    res = cloud_write("/api/expenses", "POST", payload)
                else:
                    res = expenses.record(payload)
                row = res.get("expense") if isinstance(res, dict) else None
                if not isinstance(row, dict) or not row.get("id"):
                    raise CashSourceError("收支沒有回傳新紀錄", "IMPORT_FAILED")
                done[tx_id] = str(row["id"])
                if CFG.cloud_ready:
                    try:
                        expenses.upsert_row(row)
                    except Exception:  # noqa: BLE001
                        pass
        except HTTPException as exc:
            error = str(exc.detail)
        except (CashSourceError, expenses.ExpenseError) as exc:
            error = str(exc)
        finally:
            card_transactions.mark_imported(key, done)
        if CFG.cloud_ready and done:
            try:
                AGENT.pull_now()
            except Exception as exc:  # noqa: BLE001
                print(f"[mywallet] 刷卡匯入後 pull 失敗：{exc}")
        return {
            "ok": error is None,
            "imported": len(done),
            "skipped": len(ids) - len(todo),
            "error": error,
            "remaining": len(todo) - len(done),
            **{k: v for k, v in card_transactions_for(liability_id).items() if k in ("items", "fetchedAt", "partial")},
        }
    finally:
        _CARD_IMPORT_LOCK.release()


def bank_query(source: str, body: dict[str, Any]) -> None:
    """需要密碼的來源：登入一次、把活存與信用卡抓回快照（之後 plan／apply 都用快照）。

    密碼只在這個呼叫裡活著。"""
    if source in CREDENTIAL_SOURCES:
        try:
            bank_connector(source).fetch(
                str(body.get("password") or ""),
                user_id=body.get("userId"),
                account=body.get("account"),
                confirm=bool(body.get("confirm")),
                salt=source_links.salt(),
                # 國泰的 OTP 回合（玉山忽略）。驗證碼只活在這個呼叫裡
                otp_channel=str(body.get("otpChannel") or "") or None,
                otp=str(body.get("otp") or "") or None,
                trust_device=bool(body.get("trustDevice")),
            )
        except bank_common.BankUserError as exc:
            raise CashSourceError(str(exc), exc.code, exc.extra) from exc
        _save_card_transactions(source)
        return
    raise ValueError(f"{source} 不需要輸入密碼查詢")


def card_source_cards(name: str) -> list[dict[str, Any]]:
    """來源的信用卡帳單（形狀見 card_sync_logic）。跟 cash_source_accounts 同一份快照。"""
    if name not in CARD_SOURCES:
        raise ValueError(f"{name} 不是信用卡來源")
    try:
        snap = bank_connector(name).snapshot()
    except bank_common.BankUserError as exc:
        raise CashSourceError(str(exc), exc.code) from exc
    if snap.get("cards") is None:
        # 活存查到了、帳單沒查到：不能回空清單（已綁定的卡會被當成「來源查無」）
        raise CashSourceError(str(snap.get("cardsError") or "這次查不到信用卡帳單"), "CARDS_UNAVAILABLE")
    return list(snap["cards"])


def cash_source_notes(name: str) -> list[str]:
    """來源快照附帶的說明（例：玉山的剩餘應繳是估計、外幣這次查不到）。沒有就空。"""
    if name not in CREDENTIAL_SOURCES:
        return []
    try:
        snap = bank_connector(name).snapshot()
    except bank_common.BankUserError:
        return []
    return [str(n) for n in (snap.get("notes") or []) if n]


def cash_source_accounts(name: str) -> list[dict[str, Any]]:
    """向來源查目前的餘額，回傳正規化的帳戶清單（形狀見 cash_sync_logic）。

    查詢失敗一律 raise CashSourceError，**不會回 0**：把錯誤頁當成餘額 0 寫進
    現金，資產會憑空少一截，而且看起來像是真的。
    """
    if name not in CASH_SOURCES:
        raise ValueError(f"{name} 不是現金餘額來源")
    if name in BROKER_CASH_SOURCES:
        broker = brokers.label(name)
        if not ensure_account_login(name):
            raise CashSourceError(f"{broker}尚未登入，無法查交割戶餘額")
        res = account_client(name).bank_balance()
        amount = res.get("amount")
        if not res.get("ok") or not isinstance(amount, (int, float)) or isinstance(amount, bool):
            raise CashSourceError(res.get("error") or f"查詢{broker}交割戶餘額失敗")
        available = res.get("available")
        return [
            {
                "key": f"{name}:settlement:TWD",
                "label": CASH_SOURCE_LABELS[name],
                "currency": str(res.get("currency") or "TWD").upper(),
                "balance": float(amount),
                "available": float(available) if isinstance(available, (int, float)) and not isinstance(available, bool) else None,
                "asOf": datetime.now(timezone.utc).isoformat(),
            }
        ]
    if name == "tdcc":
        # 只沿用存著的 token：這條路徑絕不登入、絕不寄 OTP（tdcc.py 的規則）
        try:
            return tdcc_session().settlement_accounts(source_links.salt())
        except tdcc.TdccUserError as exc:
            raise CashSourceError(str(exc), exc.code) from exc
    if name in CREDENTIAL_SOURCES:
        # 只用 bank_query() 抓回來、還新鮮的快照；這裡絕不登入
        try:
            return list(bank_connector(name).snapshot()["accounts"])
        except bank_common.BankUserError as exc:
            raise CashSourceError(str(exc), exc.code) from exc
    raise ValueError(f"{name} 不是現金餘額來源")


def reload_config() -> None:
    global CFG
    CFG = settings.load()
    HUB.apply_config(CFG)
    AGENT.configure(CFG)


def rates() -> dict[str, Any]:
    return fx.get_rates(CFG.fallback_jpy_twd, CFG.fallback_usd_twd, CFG.fx_cache_minutes)


# --------------------------------------------------------------------------
# 雲端樂觀鎖 version
# --------------------------------------------------------------------------


def cloud_meta_version() -> int | None:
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


def write_cloud_meta_version(version: int) -> None:
    META_PATH.parent.mkdir(parents=True, exist_ok=True)
    tmp = META_PATH.with_suffix(".json.tmp")
    tmp.write_text(
        json.dumps({"version": int(version)}, ensure_ascii=False, indent=2),
        encoding="utf-8",
    )
    tmp.replace(META_PATH)


def cloud_write_version() -> int:
    """樂觀鎖要用的 version：優先 cloud_meta，其次 portfolio.json。"""
    ver = cloud_meta_version()
    if ver is not None:
        return ver
    try:
        return int(portfolio.load().get("version") or 1)
    except (TypeError, ValueError):
        return 1


def resolve_write_version(body: dict[str, Any] | None = None) -> int:
    """樂觀鎖 version：優先 request body（UI 的 snap.version），缺了才用本機 meta。

    一律覆寫成 `cloud_write_version()` 會丟掉客戶端看過的 version，在 agent pull
    落後時可能 silent-clobber 遠端已改過的資料（雲端 409 也擋不住）。
    """
    if isinstance(body, dict) and body.get("version") is not None:
        try:
            return int(body["version"])
        except (TypeError, ValueError):
            pass
    return cloud_write_version()


# --------------------------------------------------------------------------
# 雲端寫入
# --------------------------------------------------------------------------


def cloud_write(path: str, method: str, body: dict[str, Any] | None = None) -> dict[str, Any]:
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
    #
    # 有了 schema 版本協商之後這條**通常**輪不到 —— 心跳會先在 UI 亮出「雲端
    # 版本過舊」。但它不能拿掉：部署到一半、映像回滾、或某個端點在 schema 沒
    # 變動的情況下被移掉，都會讓單一端點在版本看起來正常時消失。
    # 這是最後一道，訊息要能自己讀懂。
    if res.status_code == 405:
        raise HTTPException(
            status_code=502,
            detail=(
                f"雲端尚不支援 {method_u} {path}。"
                "請把雲端服務更新到最新版（備份後在服務主機執行 python3 scripts/selfhost.py up），"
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


def apply_cache_from_cloud_snapshot(cloud_response: dict[str, Any]) -> None:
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
                    "dca": bool(lot.get("dca")),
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
    write_cloud_meta_version(version)


def refresh_cache_after_cloud_write(cloud_response: dict[str, Any] | None = None) -> None:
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
            apply_cache_from_cloud_snapshot(cloud_response)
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


def snapshot_after_cloud(cloud_response: dict[str, Any] | None = None) -> dict[str, Any]:
    refresh_cache_after_cloud_write(cloud_response)
    return snapshot()


# --------------------------------------------------------------------------
# 雲端 proxy 的兩種形狀
# --------------------------------------------------------------------------


def proxy_write(
    path: str,
    method: str,
    body: dict[str, Any] | None = None,
    *,
    version_only: bool = False,
    clear_quotes: bool = False,
    result_key: str = "",
) -> dict[str, Any] | None:
    """會改持倉／餘額的寫入。**未啟用雲端時回 `None`，呼叫端接著走本機路徑。**

    - `version_only`：DELETE 用。只送 `{"version": N}`，不把整個 body 轉送過去。
    - `clear_quotes`：新代碼／改代碼要重抓報價與名稱時設 True。
    - `result_key`：雲端回應裡要原樣搬到 snapshot 上的鍵
      （`tradeResult` / `repaymentResult` / `fxResult` / `dividendResult`）。
    """
    if not CFG.cloud_ready:
        return None

    version = resolve_write_version(body)
    payload = {"version": version} if version_only else {**(body or {}), "version": version}

    cloud_res = cloud_write(path, method, payload)
    carried = cloud_res.get(result_key) if result_key else None

    if clear_quotes:
        HUB.clear_cache()

    snap = snapshot_after_cloud(cloud_res)
    if result_key and carried is not None:
        snap[result_key] = carried
    return snap


def proxy_ledger_delete(
    path: str,
    row_id: str,
    local_delete: Callable[[], Any],
) -> dict[str, Any] | None:
    """刪流水帳一列（交易／股息／換匯／還款）。未啟用雲端時回 `None`。

    **不 bump version、不改持倉**，所以拉不到快取時可以安全降級成「只刪本機
    那一列」—— 持倉與 version 都沒動過，下一次 pull 自然會對齊。這跟
    `proxy_write` 失敗時必須整個 502 是不同的處境，不要合併。
    """
    if not CFG.cloud_ready:
        return None

    cloud_res = cloud_write(path, "DELETE", None)
    try:
        AGENT.pull_now()
    except Exception as exc:  # noqa: BLE001
        print(f"[mywallet] 刪除後 pull 失敗：{exc}")
        try:
            local_delete()
        except Exception:  # noqa: BLE001 — 本機本來就可能已經沒有這一列
            pass
    return cloud_res if cloud_res else {"ok": True, "removed": row_id}


def proxy_ledger_write(
    path: str,
    method: str,
    body: dict[str, Any],
    local_apply: Callable[[dict[str, Any]], Any],
) -> dict[str, Any] | None:
    """只改流水列、不改 portfolio 的雲端寫入。未啟用雲端時回 ``None``。

    與 ``proxy_write`` 不同：不加 version、不重算 snapshot。雲端成功後優先 pull
    全部快取；pull 失敗時用回應中的列更新本機，讓目前這次操作仍可立即看見。
    """
    if not CFG.cloud_ready:
        return None

    cloud_res = cloud_write(path, method, body or {})
    try:
        AGENT.pull_now()
    except Exception as exc:  # noqa: BLE001
        print(f"[mywallet] 流水帳寫入後 pull 失敗：{exc}")
        try:
            local_apply(cloud_res)
        except Exception as cache_exc:  # noqa: BLE001
            print(f"[mywallet] 流水帳本機快取更新失敗：{cache_exc}")
    return cloud_res


# --------------------------------------------------------------------------
# snapshot
# --------------------------------------------------------------------------


def _with_bank_card(liability: dict[str, Any], meta: dict[str, Any] | None) -> dict[str, Any]:
    """負債列 ＋ 銀行回報的卡片資訊：`bankDueDate`（待繳推算用）、`bankCard`（畫面用）。

    下期未入帳優先用網銀自己算的數字（`unpostedSource: "bank"`）；網銀沒給時，用上次查到的
    未入帳明細加總（`"transactions"`，即時消費紀錄跟入帳後的金額可能有出入，畫面會標估計）。
    兩邊都沒有就不給 —— 不當 0。
    """
    if not meta:
        return liability
    out = dict(liability)
    if meta.get("paymentDueDate"):
        out["bankDueDate"] = meta["paymentDueDate"]
    unposted, source, as_of = meta.get("unpostedAmount"), "bank", meta.get("unpostedAsOf")
    if unposted is None and meta.get("key"):
        entry = card_transactions.for_key(str(meta["key"]))
        if entry:
            # 已入帳的授權在解析時就配對掉了（esun_logic.card_transactions）。不能再用結帳日過濾：
            # 即時紀錄的日期是**授權日**，結帳前刷、結帳後才入帳的就是下期的
            rows = [i for i in entry.get("items") or [] if i.get("status") == "unposted" and i.get("currency") == "TWD"]
            if rows:
                feed = "unbilled" if entry.get("unpostedFeed") == "unbilled" else "transactions"
                unposted, source, as_of = round(sum(float(i.get("amount") or 0) for i in rows), 2), feed, entry.get("fetchedAt")
    out["bankCard"] = {
        "source": meta.get("source"),
        "paymentDueDate": meta.get("paymentDueDate"),
        "unposted": unposted,
        "unpostedSource": source if unposted is not None else None,
        "unpostedAsOf": as_of if unposted is not None else None,
    }
    return out


# 迷你走勢圖的歷史補抓：每檔每次後端啟動只打一次富邦日 K，失敗的一小時後才再試。
PRICE_BACKFILL_RETRY_SECONDS = 3600
_PRICE_BACKFILL_LOCK = threading.Lock()
_PRICE_BACKFILL_TRIED: dict[str, float] = {}


def _backfill_price_history(result: dict[str, Any]) -> threading.Thread | None:
    """持股的迷你走勢圖點數不夠時，在背景補最近幾日收盤。

    - 台股永豐優先（`daily_quotes`：一天一次、全市場，湊滿 7 個交易日就停）；永豐沒登入時
      改用富邦（逐檔日 K，近 3 週）。兩家都沒登入就不補台股。
    - 美股、英股向 Yahoo 公開日 K 補（英股帶 `.L`，否則 VALU 會查到美股的另一家公司）、
      加密貨幣向 Binance 公開日 K 補，都不依賴台股券商登入。
    - 在背景執行緒跑：券商查詢要幾秒，不能拖慢 snapshot。補到的點下一輪 snapshot 就畫得出來。
    - 查詢失敗（回 None），或補完仍不足 7 點（剛上市、連假），都一小時後才再試。
    """
    source = (
        "sinopac" if HUB.sinopac.status().get("logged_in")
        else "fubon" if HUB.fubon.status().get("logged_in")
        else None
    )
    tw_symbols = [
        str(s.get("symbol") or "")
        for s in result.get("stocks") or []
        if isinstance(s, dict) and s.get("category", "stock") == "stock"
    ]
    # 海外股（美股、英股）：代碼 → 市場，查日 K 時才知道要不要加 `.L`
    us_markets = {
        str(s.get("symbol") or ""): str(s.get("market") or portfolio.MARKET_US)
        for s in result.get("stocks") or []
        if isinstance(s, dict) and s.get("category") == "usStock"
    }
    us_symbols = list(us_markets)
    crypto_symbols = [
        str(s.get("symbol") or "")
        for s in result.get("stocks") or []
        if isinstance(s, dict) and s.get("category") == "crypto"
    ]
    tw_todo = price_history.needs_backfill(tw_symbols) if source else []
    us_todo = price_history.needs_backfill(us_symbols)
    crypto_todo = price_history.needs_backfill(crypto_symbols)
    now = time.time()
    with _PRICE_BACKFILL_LOCK:
        ready = PRICE_BACKFILL_RETRY_SECONDS
        tw_todo = [s for s in tw_todo if now - _PRICE_BACKFILL_TRIED.get(s, float("-inf")) >= ready]
        us_todo = [s for s in us_todo if now - _PRICE_BACKFILL_TRIED.get(s, float("-inf")) >= ready]
        crypto_todo = [s for s in crypto_todo if now - _PRICE_BACKFILL_TRIED.get(s, float("-inf")) >= ready]
        for symbol in [*tw_todo, *us_todo, *crypto_todo]:
            _PRICE_BACKFILL_TRIED[symbol] = now
    if not tw_todo and not us_todo and not crypto_todo:
        return None

    def run() -> None:
        closes: dict[str, list[tuple[str, float]]] = {}
        if source == "fubon":
            for symbol in tw_todo:
                rows = HUB.fubon.daily_closes(symbol)
                if rows is not None:
                    closes[symbol] = rows
        elif source == "sinopac" and tw_todo:
            closes = HUB.sinopac.daily_closes(tw_todo) or {}
        for symbol in us_todo:
            rows = global_quotes.us_daily_closes(symbol, market=us_markets.get(symbol, portfolio.MARKET_US))
            if rows is not None:
                closes[symbol] = rows
        for symbol in crypto_todo:
            rows = global_quotes.crypto_daily_closes(symbol)
            if rows is not None:
                closes[symbol] = rows
        if closes:
            written = price_history.backfill(closes)
            print(f"[mywallet] 迷你走勢圖補了 {len(closes)} 檔的歷史收盤（{written} 點）")

    thread = threading.Thread(target=run, daemon=True, name="price-backfill")
    thread.start()
    return thread


def _positive_quote(quote: dict[str, Any] | None) -> bool:
    """有正的成交價才算數。0 與缺值都留給收盤價後援，不能當成市值。"""
    if not isinstance(quote, dict):
        return False
    price = quote.get("price")
    return (
        isinstance(price, (int, float))
        and not isinstance(price, bool)
        and price > 0
        and price == price
    )


def snapshot() -> dict[str, Any]:
    data = portfolio.load()
    # 券商行情只有台股；美股、英股與加密貨幣走公開行情（global_quotes），鍵帶市場前綴。
    # 券商沒給出正價格的台股，改用證交所／櫃買公布的收盤：報告日是今天就是
    # 當日收盤，否則是最後一個交易日。抓不到維持 None，compute() 才退回成本價。
    symbols = sorted(
        {
            str(s.get("symbol"))
            for s in data.get("stocks", [])
            if s.get("symbol") and portfolio.is_tw_market(s.get("market"))
        }
    )
    quotes: dict[str, dict[str, Any] | None] = dict(HUB.quotes(symbols))
    missing = [symbol for symbol in symbols if not _positive_quote(quotes.get(symbol))]
    if missing:
        for symbol, quote in tw_closes.quotes(missing).items():
            if _positive_quote(quote):
                quotes[symbol] = quote
    quotes.update(global_quotes.quotes(data.get("stocks", [])))
    rate_info = rates()

    conn = HUB.status()

    # 永豐有流量上限，實際生效的間隔會比設定值長，回報真實值給前端顯示
    effective = CFG.refresh_seconds
    if conn["activeProvider"] == settings.PROVIDER_SINOPAC:
        effective = max(effective, HUB.sinopac.cache_seconds)

    today = datetime.now(timezone(timedelta(hours=8))).date().isoformat()
    result = portfolio.compute(
        data,
        quotes,
        rate_info["rates"],
        fee_table=CFG.fee_table,
        day_trades=[t for t in trades.load()["trades"] if t.get("date") == today],
    )
    # 待繳判定掛在這一層而不是 compute() 裡 —— portfolio.py 不 import
    # liability_logic（依賴單向），而且 compute() 拿不到還款流水帳。
    # 綁定銀行帳單的卡：帶上銀行回報的本期繳款截止日與下期未入帳（本機 sidecar，不在負債列上、不上雲）
    meta = source_links.card_meta()
    result["liabilities"] = liability_logic.attach_due(
        [_with_bank_card(l, meta.get(str(l.get("id")))) for l in result.get("liabilities") or []],
        liabilities.rows(),
        date.today(),
    )
    result["fx"] = rate_info
    result["fees"] = fees.to_json(CFG.fee_table)
    result["connection"] = conn
    result["refreshSeconds"] = effective
    # 能力由後端宣告，前端據此決定要不要顯示同步／券商登入的入口。
    # 本機有券商 SDK 所以 brokerActions 恆為 True；雲端的 requirements.txt 永遠
    # 不會有券商 SDK 所以那邊恆為 False。前端不去猜「我跑在哪」。
    #
    # `remoteSync` 在本機是 False：這裡直接連得到券商，不需要繞指令佇列
    # 排隊等自己。
    result["capabilities"] = {"brokerActions": True, "edit": True, "remoteSync": False}

    # 雲端 schema 落後時把話講出來，而不是在本機安靜補洞（見 cloud_agent）。
    # 沒問題就整個不放這個鍵 —— 前端據此決定要不要顯示橫幅。
    drift = AGENT.schema_drift()
    if drift is not None:
        result["schemaDrift"] = drift

    # 雲端樂觀鎖 version：agent pull 寫在 cloud_meta.json；沒有就用 portfolio 檔。
    meta_ver = cloud_meta_version()
    if meta_ver is not None:
        result["version"] = meta_ver
    else:
        try:
            result["version"] = int(data.get("version") or 1)
        except (TypeError, ValueError):
            result["version"] = 1

    history_row = history.record(result)

    # 個股迷你走勢圖（最近 7 個交易日收盤）。跟待繳一樣掛在 snapshot 層而不是
    # compute() 裡：price_history 是本機專屬模組，雲端容器沒有它。雲端那邊靠
    # agent 把這個鍵放進 envelope 原樣搬過去（cloud_agent.ENVELOPE_KEYS）。
    result["sparklines"] = price_history.sparklines(result)
    try:
        _backfill_price_history(result)
    except Exception as exc:  # noqa: BLE001 — 顯示用資料不能拖垮 snapshot
        print(f"[mywallet] 迷你走勢圖補抓失敗：{exc}")

    # 現金帳戶 ↔ 外部來源（永豐交割戶…）的綁定。本機 sidecar，**不在 ENVELOPE_KEYS
    # 裡**所以不上雲；雲端 snapshot 沒有這個鍵，前端據此決定要不要顯示入口。
    result["cashLinks"] = source_links.summary()
    result["liabilityLinks"] = source_links.summary("liabilities")

    # 推送搭這裡的便車，一次都不會多打券商。offer() 只把最新結果放進單槽暫存，
    # 實際送出在背景執行緒 —— 雲端慢不能拖慢使用者按下的這一次重新整理。
    AGENT.offer(result, history_row)
    return result


# --------------------------------------------------------------------------
# 券商登入
# --------------------------------------------------------------------------


def login_fubon() -> tuple[bool, str]:
    if not CFG.has_fubon_credentials:
        return False, "尚未設定富邦帳號"
    return HUB.fubon.login(CFG.account_id, CFG.password, CFG.cert_path, CFG.cert_password)


def login_sinopac() -> tuple[bool, str]:
    # 永豐 SDK 連線逾時（這次執行中、或 App 因此重啟了後端）：自動登入暫停，
    # 手動登入端點不經過這裡、仍可用；手動登入成功後 client 會解除暫停。
    status = HUB.sinopac.status()
    if status.get("retryBlocked"):
        return False, str(status.get("message") or "永豐自動登入已暫停，請手動登入")
    if not CFG.has_sinopac_credentials:
        return False, "尚未設定永豐 API Key"
    return HUB.sinopac.login(CFG.sinopac_api_key, CFG.sinopac_secret_key)


def ensure_account_login(provider: str) -> bool:
    """要查帳務時才登入。"""
    return HUB.ensure_logged_in(provider)


def auto_login() -> None:
    """依設定的模式自動登入。auto 模式下永豐失敗才會去登富邦。"""
    if not CFG.auto_login:
        return

    mode = CFG.provider
    want_sinopac = mode in (settings.PROVIDER_AUTO, settings.PROVIDER_SINOPAC)
    want_fubon = mode == settings.PROVIDER_FUBON

    sinopac_ok = False
    if want_sinopac and CFG.sinopac_auto_login and CFG.has_sinopac_credentials:
        sinopac_ok, msg = login_sinopac()
        print(f"[mywallet] 永豐自動登入{'成功' if sinopac_ok else '失敗'}：{msg}")

    # auto 模式：永豐沒成功就把富邦掛上來當備援
    if mode == settings.PROVIDER_AUTO and not sinopac_ok:
        want_fubon = True

    if want_fubon and CFG.fubon_auto_login and CFG.has_fubon_credentials:
        ok, msg = login_fubon()
        print(f"[mywallet] 富邦自動登入{'成功' if ok else '失敗'}：{msg}")


def start_background_login() -> threading.Thread:
    """lifespan 用：讓 hub 能自己重登，並在背景跑一次自動登入。"""
    HUB.set_login_handlers(fubon=login_fubon, sinopac=login_sinopac)
    thread = threading.Thread(target=auto_login, daemon=True, name="market-login")
    thread.start()
    return thread
