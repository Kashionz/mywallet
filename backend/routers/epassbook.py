"""集保 e 存摺：連線、OTP、狀態。餘額寫入現金走 `routers/cashsync.py`（source=tdcc）。

檔名跟 `backend/tdcc.py` 錯開（同 `routers/debt.py` 不叫 liabilities 的理由）。

身分證字號與密碼從 body 進來、只在 `tdcc.SESSION.connect()` 裡活著；這個 router
不 log 任何 body。回應一律只有布林、時間與錯誤碼。
"""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Body, HTTPException

import runtime
import tdcc

router = APIRouter()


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
