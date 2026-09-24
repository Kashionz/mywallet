"""集保 e 存摺：連線、OTP、狀態。餘額寫入現金走 `routers/cashsync.py`（source=tdcc）。

檔名跟 `backend/tdcc.py` 錯開（同 `routers/debt.py` 不叫 liabilities 的理由）。

身分證字號與密碼從 body 進來、只在 `tdcc.SESSION.connect()` 裡活著；這個 router
不 log 任何 body。回應一律只有布林、時間與錯誤碼。
"""

from __future__ import annotations

from typing import Any

from datetime import date, timedelta

from fastapi import APIRouter, Body, HTTPException

import brokers
import portfolio
import runtime
import source_links
import tdcc
import tdcc_logic
import trades

router = APIRouter()

# 近幾天有交易的代號只註記「可能在途」，不判定差異
RECENT_TRADE_DAYS = 3


def _run(fn, *args, **kwargs) -> dict[str, Any]:
    try:
        return fn(*args, **kwargs)
    except tdcc.TdccUserError as exc:
        raise HTTPException(status_code=exc.status, detail=str(exc)) from exc


@router.get("/api/tdcc/status")
def tdcc_status() -> dict[str, Any]:
    return runtime.tdcc_session().status()


@router.post("/api/tdcc/connect")
def tdcc_connect(body: dict[str, Any] = Body(...)) -> dict[str, Any]:
    """使用者按「連線」。需要驗證時回 `awaitingOtp: true`，並已寄出 email 驗證碼。"""
    user_id = str(body.get("userId") or "")
    password = str(body.get("password") or "")
    return _run(runtime.tdcc_session().connect, user_id, password)


@router.post("/api/tdcc/otp")
def tdcc_otp(body: dict[str, Any] = Body(...)) -> dict[str, Any]:
    return _run(runtime.tdcc_session().submit_otp, str(body.get("otp") or ""))


@router.post("/api/tdcc/otp/resend")
def tdcc_otp_resend() -> dict[str, Any]:
    return _run(runtime.tdcc_session().resend_otp)


@router.post("/api/tdcc/disconnect")
def tdcc_disconnect(body: dict[str, Any] | None = Body(None)) -> dict[str, Any]:
    forget = bool((body or {}).get("forgetDevice"))
    return _run(runtime.tdcc_session().disconnect, forget_device=forget)


# --------------------------------------------------------------------------
# 集保庫存對帳（唯讀）
# --------------------------------------------------------------------------


def _recent_symbols() -> set[str]:
    cutoff = (date.today() - timedelta(days=RECENT_TRADE_DAYS)).isoformat()
    return {
        str(r.get("symbol") or "")
        for r in trades.load().get("trades") or []
        if str(r.get("date") or "") >= cutoff and r.get("symbol")
    }


@router.get("/api/tdcc/reconcile")
def tdcc_reconcile() -> dict[str, Any]:
    """集保各券商庫存 vs 本地 lot 的股數差異。**只讀，沒有套用路徑。**

    集保沒有成本價、反映的是 T+2 交割後的數量，所以只能提示「哪裡可能漏記」，
    修改仍然到持股頁手動做 —— 沒有 API 的券商（國泰、凱基…）也因此不會被自動改到。
    """
    try:
        holdings = runtime.tdcc_session().stock_holdings()
    except tdcc.TdccUserError as exc:
        status = 428 if exc.code == "TDCC_NEEDS_VERIFICATION" else exc.status
        raise HTTPException(status_code=status, detail=str(exc)) from exc

    saved = source_links.broker_map()
    # 沒對應過的券商先用名稱猜一次，但只當建議（`suggested`），不寫入
    suggestions = {
        h["brokerNo"]: tdcc_logic.guess_broker_code(h.get("brokerName") or "", brokers.ALIASES)
        for h in holdings
        if h["brokerNo"] not in saved
    }
    report = tdcc_logic.reconcile(
        holdings,
        # 集保只有台股；美股／加密貨幣不進對帳，否則會被列成「本地有、集保查無」
        [s for s in portfolio.load().get("stocks") or [] if portfolio.is_tw_market(s.get("market"))],
        saved,
        normalize_broker=brokers.normalize,
        recent_symbols=_recent_symbols(),
    )
    for b in report["brokers"]:
        b["suggested"] = suggestions.get(b["brokerNo"], "")
        b["brokerLabel"] = brokers.label(b["broker"]) if b["broker"] else ""
    report["ok"] = True
    report["brokerOptions"] = [{"code": c, "label": brokers.label(c)} for c in brokers.SUGGESTIONS]
    return report


@router.post("/api/tdcc/broker-map")
def tdcc_broker_map(body: dict[str, Any] = Body(...)) -> dict[str, Any]:
    """使用者確認 brokerNo → 券商代碼。只是對照表，不碰持倉。"""
    raw = body.get("map")
    if not isinstance(raw, dict):
        raise HTTPException(status_code=400, detail="缺少 map")
    mapping = {str(k): brokers.normalize(v) for k, v in raw.items()}
    return {"ok": True, "map": source_links.set_broker_map(mapping)}
