"""MyWallet 雲端服務。

已完成：身分（Google 登入、單一 email 白名單、健康檢查）、agent 推送。
唯讀 API 與指令佇列在後續階段加上來。

**這個服務不碰券商，也不存任何憑證。** requirements.txt 裡不會出現任何券商
SDK，這是刻意的 —— 憑證與密碼永遠只留在使用者自己那台電腦。
"""

from __future__ import annotations

import secrets
import asyncio
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any

from fastapi import Body, Depends, FastAPI, HTTPException, Request, status
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse, RedirectResponse
from fastapi.staticfiles import StaticFiles
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession
from starlette.middleware.sessions import SessionMiddleware

import brokers  # /srv/shared/brokers.py，與本機同一份
import fx_logic  # /srv/shared/fx_logic.py
import trade_logic  # /srv/shared/trade_logic.py，與本機同一份
import dividend_logic  # /srv/shared/dividend_logic.py
import expense_logic  # /srv/shared/expense_logic.py
import income_logic  # /srv/shared/income_logic.py
import recurring_expense_logic  # /srv/shared/recurring_expense_logic.py
import ai_analysis  # /srv/shared/ai_analysis.py
import portfolio  # /srv/shared/portfolio.py，與本機同一份

from . import agent_auth, agent_store, ai_store, auth, db
from . import fx_store
from . import job_store
from . import liability_store
from . import snapshot as snapshot_api
from . import dividend_store, expense_store, income_store, recurring_expense_store, reward_store, trade_store, write_store
from .config import Settings, get_settings
from .models import MarketState, User
from .schema import SCHEMA_VERSION
from .body_limit import BodyLimit

VERSION = "0.2.0"


@asynccontextmanager
async def lifespan(_app: FastAPI):
    cfg = get_settings()
    missing = cfg.missing()
    if missing:
        # 與其半殘地跑起來，不如直接不啟動。少一個 SESSION_SECRET
        # 就等於 cookie 可以被偽造。
        raise RuntimeError("缺少必要的環境變數：" + "、".join(missing))

    await db.create_all()
    print(f"[cloud] 啟動完成 base_url={cfg.base_url} dev={cfg.dev}")
    yield
    await db.dispose()


app = FastAPI(title="MyWallet Cloud", version=VERSION, lifespan=lifespan)

_cfg = get_settings()

# session cookie 的簽章。dev 模式才放寬 Secure，正式環境一律只走 HTTPS。
#
# middleware 在 import 時就要掛上，比 lifespan 的設定檢查早，所以這裡需要一個
# 退路。用隨機值而不是固定字串 —— 沒設定 SESSION_SECRET 時服務本來就會拒絕
# 啟動，但萬一哪天那道檢查被繞過，固定字串等於 cookie 可以被偽造。
app.add_middleware(
    SessionMiddleware,
    secret_key=_cfg.session_secret or secrets.token_urlsafe(32),
    session_cookie="mywallet_session",
    max_age=_cfg.session_days * 24 * 3600,
    same_site="lax",
    https_only=not _cfg.dev,
)

# 前端由這個容器自己掛在 `/`（見檔案最後），所以**沒有跨來源請求**，
# CORS 的允許清單刻意留空 —— 少一個會出錯的地方。
#
# 中介層留著不拿掉：留空的清單會讓任何跨來源請求都拿不到 CORS 標頭而被瀏覽器
# 擋下，這正是我們要的行為；拿掉整個中介層反而讓「這裡是不是忘了設」變成需要
# 翻歷史才知道的事。
#
# 桌面版**不會**打到這裡（它一律連本機後端），所以不需要為 tauri:// 開洞。
app.add_middleware(
    CORSMiddleware,
    allow_origins=[],
    allow_credentials=True,
    allow_methods=["GET", "POST", "PUT", "DELETE"],
    allow_headers=["Content-Type", "Authorization"],
)


@app.middleware("http")
async def security_headers(request: Request, call_next):
    response = await call_next(request)
    response.headers["X-Content-Type-Options"] = "nosniff"
    response.headers["Referrer-Policy"] = "same-origin"
    response.headers["X-Frame-Options"] = "DENY"
    if not _cfg.dev:
        response.headers["Strict-Transport-Security"] = "max-age=31536000; includeSubDomains"
    return response


app.add_middleware(BodyLimit)


# ── 健康檢查 ─────────────────────────────────────────────────────────────


@app.get("/api/health")
async def health() -> dict[str, Any]:
    # schemaVersion 也放這裡：部署完不必登入就能用 curl 確認新版本真的上去了
    return {
        "ok": True,
        "service": "mywallet-cloud",
        "version": VERSION,
        "schemaVersion": SCHEMA_VERSION,
    }


@app.get("/api/health/db")
async def health_db(session: AsyncSession = Depends(db.get_session)) -> dict[str, Any]:
    """資料庫連得上嗎。部署後第一個要打的端點。"""
    try:
        await session.execute(text("select 1"))
    except Exception:
        return JSONResponse({"ok": False, "error": "資料庫暫時無法使用"}, 503)
    return {"ok": True}


# ── 登入 ────────────────────────────────────────────────────────────────


@app.get("/auth/login")
async def login(request: Request):
    return await auth.start_login(request)


@app.get("/auth/callback")
async def callback(request: Request, session: AsyncSession = Depends(db.get_session)):
    await auth.finish_login(request, session)
    return RedirectResponse(get_settings().origin + "/", status_code=303)


@app.get("/auth/mobile/login")
async def mobile_login(request: Request):
    """原生殼：系統瀏覽器走這條，避免 WKWebView 被 Google 擋。"""
    return await auth.start_mobile_login(request)


@app.get("/auth/mobile/callback")
async def mobile_callback(request: Request, session: AsyncSession = Depends(db.get_session)):
    """OAuth 成功後 303 到 mywallet://auth/callback?code=…&state=…"""
    return await auth.finish_mobile_login(request, session)


@app.post("/auth/mobile/exchange")
async def mobile_exchange(body: dict = Body(...), session: AsyncSession = Depends(db.get_session)):
    result = await auth.exchange_mobile_code(session, body)
    return JSONResponse(result, headers={"Cache-Control": "no-store", "Pragma": "no-cache"})


@app.post("/auth/logout")
async def logout(
    request: Request, session: AsyncSession = Depends(db.get_session)
) -> dict[str, Any]:
    await auth.logout(request, session)
    return {"ok": True}


@app.get("/api/me")
async def me(
    user: User = Depends(auth.current_user), cfg: Settings = Depends(get_settings)
) -> dict[str, Any]:
    return {
        "email": user.email,
        "name": user.name,
        "picture": user.picture,
        "lastLoginAt": user.last_login_at.isoformat() if user.last_login_at else None,
    }


# ── 快照與唯讀 ──────────────────────────────────────────────────────────
#
# 這一段全部走 session（agent token 進不來）。snapshot / history / brokers
# 是讀；交易紀錄的寫入見下方「交易紀錄」。


@app.get("/api/snapshot")
async def snapshot(
    user: User = Depends(auth.current_user),
    session: AsyncSession = Depends(db.get_session),
) -> dict[str, Any]:
    return await snapshot_api.build(session, user.id)


@app.get("/api/history")
async def history(
    days: int = 0,
    user: User = Depends(auth.current_user),
    session: AsyncSession = Depends(db.get_session),
) -> dict[str, Any]:
    return await snapshot_api.load_history(session, user.id, days)


@app.get("/api/brokers")
async def broker_options(_: User = Depends(auth.current_user)) -> dict[str, Any]:
    """給前端下拉建議用。用的是共用的 brokers.py，跟本機同一份清單。"""
    return {
        "suggestions": [
            {"code": c, "label": brokers.label(c), "hasApi": brokers.has_api(c)}
            for c in brokers.SUGGESTIONS
        ]
    }


@app.post("/api/ai/analyze")
async def analyze_portfolio(
    user: User = Depends(auth.current_user),
    session: AsyncSession = Depends(db.get_session),
    cfg: Settings = Depends(get_settings),
) -> dict[str, Any]:
    """分析登入者的最新資產快照；外部 API 呼叫移到 thread，避免卡住 event loop。"""
    if not cfg.openai_api_key:
        raise HTTPException(status_code=503, detail="雲端尚未設定 OPENAI_API_KEY")
    current = await snapshot_api.build(session, user.id)
    expense_rows = (await expense_store.load(session, user.id, limit=0)).get("expenses") or []
    try:
        result = await asyncio.to_thread(
            ai_analysis.analyze,
            current,
            cfg.openai_api_key,
            cfg.openai_model,
            expense_rows,
        )
        return await ai_store.save(session, user.id, result)
    except ai_analysis.AnalysisError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc


@app.get("/api/ai/analyses")
async def list_ai_analyses(
    limit: int = 20,
    user: User = Depends(auth.current_user),
    session: AsyncSession = Depends(db.get_session),
) -> dict[str, Any]:
    return await ai_store.load(session, user.id, limit)


# ── 消費紀錄（純流水，不改 portfolio）──────────────────────────────────


@app.post("/api/expense-categories")
async def create_expense_category(
    body: dict[str, Any] = Body(...),
    user: User = Depends(agent_auth.require_session_or_agent),
    session: AsyncSession = Depends(db.get_session),
) -> dict[str, Any]:
    try:
        return await expense_store.add_category(session, user.id, body.get("name"))
    except expense_logic.ExpenseError as exc:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, str(exc)) from exc


@app.delete("/api/expense-categories")
async def remove_expense_category(
    body: dict[str, Any] = Body(...),
    user: User = Depends(agent_auth.require_session_or_agent),
    session: AsyncSession = Depends(db.get_session),
) -> dict[str, Any]:
    try:
        return await expense_store.delete_category(session, user.id, body.get("name"))
    except expense_store.ExpenseNotFound as exc:
        raise HTTPException(status.HTTP_404_NOT_FOUND, str(exc)) from exc
    except expense_logic.ExpenseError as exc:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, str(exc)) from exc


@app.get("/api/expenses")
async def list_expenses(
    limit: int = 0,
    year: int = 0,
    category: str = "",
    q: str = "",
    user: User = Depends(auth.current_user),
    session: AsyncSession = Depends(db.get_session),
) -> dict[str, Any]:
    return await expense_store.load(
        session, user.id, limit=limit, year=year, category=category, query=q
    )


@app.post("/api/expenses")
async def create_expense(
    body: dict[str, Any] = Body(...),
    user: User = Depends(agent_auth.require_session_or_agent),
    session: AsyncSession = Depends(db.get_session),
) -> dict[str, Any]:
    try:
        return await expense_store.record(session, user.id, body)
    except expense_logic.ExpenseError as exc:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, str(exc)) from exc


@app.put("/api/expenses/{expense_id}")
async def update_expense(
    expense_id: str,
    body: dict[str, Any] = Body(...),
    user: User = Depends(agent_auth.require_session_or_agent),
    session: AsyncSession = Depends(db.get_session),
) -> dict[str, Any]:
    try:
        return await expense_store.update(session, user.id, expense_id, body)
    except expense_store.ExpenseNotFound as exc:
        raise HTTPException(status.HTTP_404_NOT_FOUND, str(exc)) from exc
    except expense_logic.ExpenseError as exc:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, str(exc)) from exc


@app.delete("/api/expenses/{expense_id}")
async def remove_expense(
    expense_id: str,
    user: User = Depends(agent_auth.require_session_or_agent),
    session: AsyncSession = Depends(db.get_session),
) -> dict[str, Any]:
    try:
        return await expense_store.delete(session, user.id, expense_id)
    except expense_store.ExpenseNotFound as exc:
        raise HTTPException(status.HTTP_404_NOT_FOUND, str(exc)) from exc


# ── 固定收入（純流水，不改 portfolio）──────────────────────────────────

@app.get("/api/incomes")
async def list_incomes(year: int = 0, q: str = "", user: User = Depends(auth.current_user), session: AsyncSession = Depends(db.get_session)) -> dict[str, Any]:
    return await income_store.load(session, user.id, year=year, query=q)


@app.post("/api/recurring-incomes")
async def create_recurring_income(body: dict[str, Any] = Body(...), user: User = Depends(agent_auth.require_session_or_agent), session: AsyncSession = Depends(db.get_session)) -> dict[str, Any]:
    try: return await income_store.create_rule(session, user.id, body)
    except income_logic.IncomeError as exc: raise HTTPException(status.HTTP_400_BAD_REQUEST, str(exc)) from exc


@app.put("/api/recurring-incomes/{rule_id}")
async def update_recurring_income(rule_id: str, body: dict[str, Any] = Body(...), user: User = Depends(agent_auth.require_session_or_agent), session: AsyncSession = Depends(db.get_session)) -> dict[str, Any]:
    try: return await income_store.update_rule(session, user.id, rule_id, body)
    except income_store.IncomeNotFound as exc: raise HTTPException(status.HTTP_404_NOT_FOUND, str(exc)) from exc
    except income_logic.IncomeError as exc: raise HTTPException(status.HTTP_400_BAD_REQUEST, str(exc)) from exc


@app.post("/api/recurring-incomes/{rule_id}/archive")
async def archive_recurring_income(rule_id: str, user: User = Depends(agent_auth.require_session_or_agent), session: AsyncSession = Depends(db.get_session)) -> dict[str, Any]:
    try: return await income_store.archive_rule(session, user.id, rule_id)
    except income_store.IncomeNotFound as exc: raise HTTPException(status.HTTP_404_NOT_FOUND, str(exc)) from exc


@app.post("/api/recurring-incomes/{rule_id}/periods/{period}/receive")
async def receive_recurring_income(rule_id: str, period: str, body: dict[str, Any] = Body(...), user: User = Depends(agent_auth.require_session_or_agent), session: AsyncSession = Depends(db.get_session)) -> dict[str, Any]:
    try: return await income_store.resolve(session, user.id, rule_id, period, "received", body)
    except income_store.IncomeNotFound as exc: raise HTTPException(status.HTTP_404_NOT_FOUND, str(exc)) from exc
    except income_logic.IncomeError as exc: raise HTTPException(status.HTTP_400_BAD_REQUEST, str(exc)) from exc


@app.post("/api/recurring-incomes/{rule_id}/periods/{period}/skip")
async def skip_recurring_income(rule_id: str, period: str, body: dict[str, Any] = Body(default={}), user: User = Depends(agent_auth.require_session_or_agent), session: AsyncSession = Depends(db.get_session)) -> dict[str, Any]:
    try: return await income_store.resolve(session, user.id, rule_id, period, "skipped", body)
    except income_store.IncomeNotFound as exc: raise HTTPException(status.HTTP_404_NOT_FOUND, str(exc)) from exc
    except income_logic.IncomeError as exc: raise HTTPException(status.HTTP_400_BAD_REQUEST, str(exc)) from exc


@app.put("/api/income-occurrences/{occurrence_id}")
async def update_income_occurrence(occurrence_id: str, body: dict[str, Any] = Body(...), user: User = Depends(agent_auth.require_session_or_agent), session: AsyncSession = Depends(db.get_session)) -> dict[str, Any]:
    try: return await income_store.update_occurrence(session, user.id, occurrence_id, body)
    except income_store.IncomeNotFound as exc: raise HTTPException(status.HTTP_404_NOT_FOUND, str(exc)) from exc
    except income_logic.IncomeError as exc: raise HTTPException(status.HTTP_400_BAD_REQUEST, str(exc)) from exc


@app.delete("/api/income-occurrences/{occurrence_id}")
async def delete_income_occurrence(occurrence_id: str, user: User = Depends(agent_auth.require_session_or_agent), session: AsyncSession = Depends(db.get_session)) -> dict[str, Any]:
    try: return await income_store.delete_occurrence(session, user.id, occurrence_id)
    except income_store.IncomeNotFound as exc: raise HTTPException(status.HTTP_404_NOT_FOUND, str(exc)) from exc


# ── 固定支出（純流水，不改 portfolio）──────────────────────────────────

@app.get("/api/recurring-expenses")
async def list_recurring_expenses(year: int = 0, q: str = "", user: User = Depends(auth.current_user), session: AsyncSession = Depends(db.get_session)) -> dict[str, Any]:
    return await recurring_expense_store.load(session, user.id, year=year, query=q)


@app.post("/api/recurring-expenses")
async def create_recurring_expense(body: dict[str, Any] = Body(...), user: User = Depends(agent_auth.require_session_or_agent), session: AsyncSession = Depends(db.get_session)) -> dict[str, Any]:
    try: return await recurring_expense_store.create_rule(session, user.id, body)
    except recurring_expense_logic.RecurringExpenseError as exc: raise HTTPException(status.HTTP_400_BAD_REQUEST, str(exc)) from exc


@app.put("/api/recurring-expenses/{rule_id}")
async def update_recurring_expense(rule_id: str, body: dict[str, Any] = Body(...), user: User = Depends(agent_auth.require_session_or_agent), session: AsyncSession = Depends(db.get_session)) -> dict[str, Any]:
    try: return await recurring_expense_store.update_rule(session, user.id, rule_id, body)
    except recurring_expense_store.RecurringExpenseNotFound as exc: raise HTTPException(status.HTTP_404_NOT_FOUND, str(exc)) from exc
    except recurring_expense_logic.RecurringExpenseError as exc: raise HTTPException(status.HTTP_400_BAD_REQUEST, str(exc)) from exc


@app.post("/api/recurring-expenses/{rule_id}/archive")
async def archive_recurring_expense(rule_id: str, user: User = Depends(agent_auth.require_session_or_agent), session: AsyncSession = Depends(db.get_session)) -> dict[str, Any]:
    try: return await recurring_expense_store.archive_rule(session, user.id, rule_id)
    except recurring_expense_store.RecurringExpenseNotFound as exc: raise HTTPException(status.HTTP_404_NOT_FOUND, str(exc)) from exc


@app.post("/api/recurring-expenses/{rule_id}/periods/{period}/pay")
async def pay_recurring_expense(rule_id: str, period: str, body: dict[str, Any] = Body(...), user: User = Depends(agent_auth.require_session_or_agent), session: AsyncSession = Depends(db.get_session)) -> dict[str, Any]:
    try: return await recurring_expense_store.resolve(session, user.id, rule_id, period, "paid", body)
    except recurring_expense_store.RecurringExpenseNotFound as exc: raise HTTPException(status.HTTP_404_NOT_FOUND, str(exc)) from exc
    except recurring_expense_logic.RecurringExpenseError as exc: raise HTTPException(status.HTTP_400_BAD_REQUEST, str(exc)) from exc


@app.post("/api/recurring-expenses/{rule_id}/periods/{period}/skip")
async def skip_recurring_expense(rule_id: str, period: str, body: dict[str, Any] = Body(default={}), user: User = Depends(agent_auth.require_session_or_agent), session: AsyncSession = Depends(db.get_session)) -> dict[str, Any]:
    try: return await recurring_expense_store.resolve(session, user.id, rule_id, period, "skipped", body)
    except recurring_expense_store.RecurringExpenseNotFound as exc: raise HTTPException(status.HTTP_404_NOT_FOUND, str(exc)) from exc
    except recurring_expense_logic.RecurringExpenseError as exc: raise HTTPException(status.HTTP_400_BAD_REQUEST, str(exc)) from exc


@app.put("/api/expense-occurrences/{occurrence_id}")
async def update_expense_occurrence(occurrence_id: str, body: dict[str, Any] = Body(...), user: User = Depends(agent_auth.require_session_or_agent), session: AsyncSession = Depends(db.get_session)) -> dict[str, Any]:
    try: return await recurring_expense_store.update_occurrence(session, user.id, occurrence_id, body)
    except recurring_expense_store.RecurringExpenseNotFound as exc: raise HTTPException(status.HTTP_404_NOT_FOUND, str(exc)) from exc
    except recurring_expense_logic.RecurringExpenseError as exc: raise HTTPException(status.HTTP_400_BAD_REQUEST, str(exc)) from exc


@app.delete("/api/expense-occurrences/{occurrence_id}")
async def delete_expense_occurrence(occurrence_id: str, user: User = Depends(agent_auth.require_session_or_agent), session: AsyncSession = Depends(db.get_session)) -> dict[str, Any]:
    try: return await recurring_expense_store.delete_occurrence(session, user.id, occurrence_id)
    except recurring_expense_store.RecurringExpenseNotFound as exc: raise HTTPException(status.HTTP_404_NOT_FOUND, str(exc)) from exc


# ── 交易紀錄 ────────────────────────────────────────────────────────────


@app.get("/api/broker-deals")
async def list_broker_deals(
    user: User = Depends(auth.current_user),
    session: AsyncSession = Depends(db.get_session),
) -> dict[str, Any]:
    from . import broker_deal_store

    return await broker_deal_store.load(session, user.id)


@app.post("/api/broker-deals/import")
async def import_broker_deals(
    body: dict[str, Any] = Body(...),
    user: User = Depends(agent_auth.require_agent),
    session: AsyncSession = Depends(db.get_session),
) -> dict[str, Any]:
    from . import broker_deal_store

    try:
        return await broker_deal_store.import_deals(session, user.id, body.get("deals"))
    except broker_deal_store.BrokerDealError as exc:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, str(exc)) from exc

#
# GET / preview：只認 session（瀏覽器）。
# POST / PUT record：session **或** agent token（本機 proxy 用 agent）。
# 必帶 version；衝突 409；成功改持倉並 bump version。
# PUT = 反轉舊筆再套用新筆（無法安全反轉則 400）。
# DELETE **不**還原持倉、**不** bump portfolio.version。
# preview 不寫庫。


@app.get("/api/trades")
async def list_trades(
    limit: int = 0,
    symbol: str = "",
    user: User = Depends(auth.current_user),
    session: AsyncSession = Depends(db.get_session),
) -> dict[str, Any]:
    return await trade_store.load(session, user.id, limit=limit, symbol=symbol)


@app.post("/api/trades/preview")
async def preview_trade(
    body: dict[str, Any] = Body(...),
    user: User = Depends(auth.current_user),
    session: AsyncSession = Depends(db.get_session),
) -> dict[str, Any]:
    """表單即時試算。費率取自 agent 推上的 envelope，沒有就用預設。"""
    try:
        return await trade_store.preview(session, user.id, body)
    except trade_logic.TradeError as exc:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, str(exc)) from exc


@app.post("/api/trades")
async def create_trade(
    body: dict[str, Any] = Body(...),
    user: User = Depends(agent_auth.require_session_or_agent),
    session: AsyncSession = Depends(db.get_session),
) -> dict[str, Any]:
    """記一筆買進或賣出，並同步扣加持倉。body 必須帶當前 portfolio.version。"""
    try:
        return await trade_store.record(session, user.id, body)
    except trade_store.VersionConflict as exc:
        raise HTTPException(status.HTTP_409_CONFLICT, str(exc)) from exc
    except trade_store.MissingVersion as exc:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, str(exc)) from exc
    except trade_logic.TradeError as exc:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, str(exc)) from exc


@app.put("/api/trades/{trade_id}")
async def update_trade(
    trade_id: str,
    body: dict[str, Any] = Body(...),
    user: User = Depends(agent_auth.require_session_or_agent),
    session: AsyncSession = Depends(db.get_session),
) -> dict[str, Any]:
    """編輯一筆：反轉舊影響後套用新內容。body 必須帶 version。"""
    try:
        return await trade_store.update(session, user.id, trade_id, body)
    except trade_store.VersionConflict as exc:
        raise HTTPException(status.HTTP_409_CONFLICT, str(exc)) from exc
    except trade_store.MissingVersion as exc:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, str(exc)) from exc
    except trade_store.TradeNotFound as exc:
        raise HTTPException(status.HTTP_404_NOT_FOUND, str(exc)) from exc
    except trade_logic.TradeError as exc:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, str(exc)) from exc


@app.delete("/api/trades/{trade_id}")
async def remove_trade(
    trade_id: str,
    user: User = Depends(agent_auth.require_session_or_agent),
    session: AsyncSession = Depends(db.get_session),
) -> dict[str, Any]:
    """只刪紀錄，持倉不動 —— 理由見本機 trades.delete()。"""
    try:
        return await trade_store.delete(session, user.id, trade_id)
    except trade_store.TradeNotFound as exc:
        raise HTTPException(status.HTTP_404_NOT_FOUND, str(exc)) from exc


# ── 已領股息 ────────────────────────────────────────────────────────────


@app.get("/api/dividends")
async def list_dividends(
    limit: int = 0,
    symbol: str = "",
    user: User = Depends(auth.current_user),
    session: AsyncSession = Depends(db.get_session),
) -> dict[str, Any]:
    return await dividend_store.load(session, user.id, limit=limit, symbol=symbol)


@app.post("/api/dividends/preview")
async def preview_dividend(
    body: dict[str, Any] = Body(...),
    user: User = Depends(auth.current_user),
    session: AsyncSession = Depends(db.get_session),
) -> dict[str, Any]:
    try:
        return await dividend_store.preview(session, user.id, body)
    except dividend_logic.DividendError as exc:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, str(exc)) from exc


@app.post("/api/dividends")
async def create_dividend(
    body: dict[str, Any] = Body(...),
    user: User = Depends(agent_auth.require_session_or_agent),
    session: AsyncSession = Depends(db.get_session),
) -> dict[str, Any]:
    try:
        return await dividend_store.record(session, user.id, body)
    except dividend_store.VersionConflict as exc:
        raise HTTPException(status.HTTP_409_CONFLICT, str(exc)) from exc
    except dividend_store.MissingVersion as exc:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, str(exc)) from exc
    except dividend_logic.DividendError as exc:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, str(exc)) from exc


@app.delete("/api/dividends/{dividend_id}")
async def remove_dividend(
    dividend_id: str,
    user: User = Depends(agent_auth.require_session_or_agent),
    session: AsyncSession = Depends(db.get_session),
) -> dict[str, Any]:
    try:
        return await dividend_store.delete(session, user.id, dividend_id)
    except dividend_store.DividendNotFound as exc:
        raise HTTPException(status.HTTP_404_NOT_FOUND, str(exc)) from exc


# ── 股息待領 ────────────────────────────────────────────────────────────


@app.get("/api/dividend-rewards")
async def list_dividend_rewards(
    user: User = Depends(auth.current_user),
    session: AsyncSession = Depends(db.get_session),
) -> dict[str, Any]:
    return await reward_store.load(session, user.id)


@app.post("/api/dividend-rewards")
async def create_dividend_reward(
    body: dict[str, Any] = Body(...),
    user: User = Depends(agent_auth.require_session_or_agent),
    session: AsyncSession = Depends(db.get_session),
) -> dict[str, Any]:
    try:
        return await reward_store.create(session, user.id, body)
    except dividend_logic.DividendError as exc:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, str(exc)) from exc


@app.delete("/api/dividend-rewards/{reward_id}")
async def discard_dividend_reward(
    reward_id: str,
    user: User = Depends(agent_auth.require_session_or_agent),
    session: AsyncSession = Depends(db.get_session),
) -> dict[str, Any]:
    try:
        return await reward_store.discard(session, user.id, reward_id)
    except reward_store.RewardNotFound as exc:
        raise HTTPException(status.HTTP_404_NOT_FOUND, str(exc)) from exc


@app.post("/api/dividend-rewards/{reward_id}/claim")
async def claim_dividend_reward(
    reward_id: str,
    body: dict[str, Any] = Body(...),
    user: User = Depends(agent_auth.require_session_or_agent),
    session: AsyncSession = Depends(db.get_session),
) -> dict[str, Any]:
    try:
        return await reward_store.claim(session, user.id, reward_id, body)
    except reward_store.VersionConflict as exc:
        raise HTTPException(status.HTTP_409_CONFLICT, str(exc)) from exc
    except reward_store.MissingVersion as exc:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, str(exc)) from exc
    except reward_store.RewardNotFound as exc:
        raise HTTPException(status.HTTP_404_NOT_FOUND, str(exc)) from exc
    except dividend_logic.DividendError as exc:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, str(exc)) from exc


# ── 換匯／轉帳 ──────────────────────────────────────────────────────────


@app.get("/api/fx-transfers")
async def list_fx_transfers(
    limit: int = 0,
    user: User = Depends(auth.current_user),
    session: AsyncSession = Depends(db.get_session),
) -> dict[str, Any]:
    return await fx_store.load(session, user.id, limit=limit)


@app.post("/api/fx-transfers/preview")
async def preview_fx(
    body: dict[str, Any] = Body(...),
    user: User = Depends(auth.current_user),
    session: AsyncSession = Depends(db.get_session),
) -> dict[str, Any]:
    try:
        return await fx_store.preview(session, user.id, body)
    except fx_store.FxError as exc:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, str(exc)) from exc


@app.post("/api/fx-transfers")
async def create_fx(
    body: dict[str, Any] = Body(...),
    user: User = Depends(agent_auth.require_session_or_agent),
    session: AsyncSession = Depends(db.get_session),
) -> dict[str, Any]:
    try:
        return await fx_store.record(session, user.id, body)
    except fx_store.VersionConflict as exc:
        raise HTTPException(status.HTTP_409_CONFLICT, str(exc)) from exc
    except fx_store.MissingVersion as exc:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, str(exc)) from exc
    except fx_store.FxError as exc:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, str(exc)) from exc


@app.put("/api/fx-transfers/{transfer_id}")
async def update_fx(
    transfer_id: str,
    body: dict[str, Any] = Body(...),
    user: User = Depends(agent_auth.require_session_or_agent),
    session: AsyncSession = Depends(db.get_session),
) -> dict[str, Any]:
    try:
        return await fx_store.update(session, user.id, transfer_id, body)
    except fx_store.VersionConflict as exc:
        raise HTTPException(status.HTTP_409_CONFLICT, str(exc)) from exc
    except fx_store.MissingVersion as exc:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, str(exc)) from exc
    except fx_store.FxNotFound as exc:
        raise HTTPException(status.HTTP_404_NOT_FOUND, str(exc)) from exc
    except fx_store.FxError as exc:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, str(exc)) from exc


@app.delete("/api/fx-transfers/{transfer_id}")
async def remove_fx(
    transfer_id: str,
    user: User = Depends(agent_auth.require_session_or_agent),
    session: AsyncSession = Depends(db.get_session),
) -> dict[str, Any]:
    try:
        return await fx_store.delete(session, user.id, transfer_id)
    except fx_store.FxNotFound as exc:
        raise HTTPException(status.HTTP_404_NOT_FOUND, str(exc)) from exc


# ── 負債／還款 ──────────────────────────────────────────────────────────


@app.get("/api/liabilities")
async def list_liabilities(
    limit: int = 0,
    user: User = Depends(auth.current_user),
    session: AsyncSession = Depends(db.get_session),
) -> dict[str, Any]:
    """還款紀錄列表（路徑名對齊本機；負債本體在 snapshot.liabilities）。"""
    return await liability_store.load(session, user.id, limit=limit)


@app.post("/api/repayments/preview")
async def preview_repayment(
    body: dict[str, Any] = Body(...),
    user: User = Depends(auth.current_user),
    session: AsyncSession = Depends(db.get_session),
) -> dict[str, Any]:
    try:
        return await liability_store.preview(session, user.id, body)
    except liability_store.LiabilityError as exc:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, str(exc)) from exc


@app.post("/api/liabilities")
async def create_liability(
    body: dict[str, Any] = Body(...),
    user: User = Depends(agent_auth.require_session_or_agent),
    session: AsyncSession = Depends(db.get_session),
) -> dict[str, Any]:
    try:
        return await liability_store.create_liability(session, user.id, body)
    except liability_store.VersionConflict as exc:
        raise HTTPException(status.HTTP_409_CONFLICT, str(exc)) from exc
    except liability_store.MissingVersion as exc:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, str(exc)) from exc
    except liability_store.LiabilityError as exc:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, str(exc)) from exc


@app.put("/api/liabilities/{liability_id}")
async def update_liability(
    liability_id: str,
    body: dict[str, Any] = Body(...),
    user: User = Depends(agent_auth.require_session_or_agent),
    session: AsyncSession = Depends(db.get_session),
) -> dict[str, Any]:
    try:
        return await liability_store.update_liability(session, user.id, liability_id, body)
    except liability_store.VersionConflict as exc:
        raise HTTPException(status.HTTP_409_CONFLICT, str(exc)) from exc
    except liability_store.MissingVersion as exc:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, str(exc)) from exc
    except liability_store.LiabilityNotFound as exc:
        raise HTTPException(status.HTTP_404_NOT_FOUND, str(exc)) from exc
    except liability_store.LiabilityError as exc:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, str(exc)) from exc


@app.delete("/api/liabilities/{liability_id}")
async def remove_liability(
    liability_id: str,
    body: dict[str, Any] = Body(...),
    user: User = Depends(agent_auth.require_session_or_agent),
    session: AsyncSession = Depends(db.get_session),
) -> dict[str, Any]:
    try:
        return await liability_store.delete_liability(session, user.id, liability_id, body)
    except liability_store.VersionConflict as exc:
        raise HTTPException(status.HTTP_409_CONFLICT, str(exc)) from exc
    except liability_store.MissingVersion as exc:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, str(exc)) from exc
    except liability_store.LiabilityNotFound as exc:
        raise HTTPException(status.HTTP_404_NOT_FOUND, str(exc)) from exc


@app.post("/api/repayments")
async def create_repayment(
    body: dict[str, Any] = Body(...),
    user: User = Depends(agent_auth.require_session_or_agent),
    session: AsyncSession = Depends(db.get_session),
) -> dict[str, Any]:
    try:
        return await liability_store.record(session, user.id, body)
    except liability_store.VersionConflict as exc:
        raise HTTPException(status.HTTP_409_CONFLICT, str(exc)) from exc
    except liability_store.MissingVersion as exc:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, str(exc)) from exc
    except liability_store.LiabilityError as exc:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, str(exc)) from exc


@app.put("/api/repayments/{repayment_id}")
async def update_repayment(
    repayment_id: str,
    body: dict[str, Any] = Body(...),
    user: User = Depends(agent_auth.require_session_or_agent),
    session: AsyncSession = Depends(db.get_session),
) -> dict[str, Any]:
    try:
        return await liability_store.update(session, user.id, repayment_id, body)
    except liability_store.VersionConflict as exc:
        raise HTTPException(status.HTTP_409_CONFLICT, str(exc)) from exc
    except liability_store.MissingVersion as exc:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, str(exc)) from exc
    except liability_store.LiabilityNotFound as exc:
        raise HTTPException(status.HTTP_404_NOT_FOUND, str(exc)) from exc
    except liability_store.LiabilityError as exc:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, str(exc)) from exc


@app.delete("/api/repayments/{repayment_id}")
async def remove_repayment(
    repayment_id: str,
    user: User = Depends(agent_auth.require_session_or_agent),
    session: AsyncSession = Depends(db.get_session),
) -> dict[str, Any]:
    try:
        return await liability_store.delete(session, user.id, repayment_id)
    except liability_store.LiabilityNotFound as exc:
        raise HTTPException(status.HTTP_404_NOT_FOUND, str(exc)) from exc


# ── 持股／現金／目標（寫入） ────────────────────────────────────────────
#
# session **或** agent token。每筆 mutation 必帶 version；衝突 409；成功回完整 snapshot。
# 形狀對齊本機 stocks / cash / targets CRUD，多一個樂觀鎖。
# 本機 cloud.enabled 時以 agent token proxy 進來。


def _write_errors(exc: Exception) -> HTTPException:
    if isinstance(exc, write_store.VersionConflict):
        return HTTPException(status.HTTP_409_CONFLICT, str(exc))
    if isinstance(exc, write_store.MissingVersion):
        return HTTPException(status.HTTP_400_BAD_REQUEST, str(exc))
    if isinstance(exc, write_store.WriteError):
        return HTTPException(status.HTTP_400_BAD_REQUEST, str(exc))
    if isinstance(exc, write_store.NotFound):
        return HTTPException(status.HTTP_404_NOT_FOUND, str(exc))
    raise exc


@app.post("/api/targets")
async def set_targets(
    body: dict[str, Any] = Body(...),
    user: User = Depends(agent_auth.require_session_or_agent),
    session: AsyncSession = Depends(db.get_session),
) -> dict[str, Any]:
    try:
        return await write_store.set_targets(session, user.id, body)
    except (write_store.VersionConflict, write_store.MissingVersion, write_store.WriteError) as exc:
        raise _write_errors(exc) from exc


@app.post("/api/holdings/preview")
async def preview_holding(
    body: dict[str, Any] = Body(...),
    user: User = Depends(auth.current_user),
    session: AsyncSession = Depends(db.get_session),
) -> dict[str, Any]:
    """持股視窗的即時試算（美股、英股的買進手續費）。不寫入。

    美股的 ETF／個股看本機推上來的報價（`instrumentType`）；還沒有那一檔的報價
    就以個股估。雲端不連外部行情。
    """
    state = await session.get(MarketState, user.id)
    quotes = (state.quotes if state else None) or {}
    q = quotes.get(portfolio.quote_key(body.get("symbol"), body.get("market")))
    kind = q.get("instrumentType") if isinstance(q, dict) else None
    table = await trade_store.fee_table(session, user.id)
    return portfolio.preview_holding(body, instrument_type=kind, fee_table=table)


@app.post("/api/stocks")
async def create_stock(
    body: dict[str, Any] = Body(...),
    user: User = Depends(agent_auth.require_session_or_agent),
    session: AsyncSession = Depends(db.get_session),
) -> dict[str, Any]:
    try:
        return await write_store.create_stock(session, user.id, body)
    except (
        write_store.VersionConflict,
        write_store.MissingVersion,
        write_store.WriteError,
        write_store.NotFound,
    ) as exc:
        raise _write_errors(exc) from exc


@app.put("/api/stocks/{stock_id}")
async def update_stock(
    stock_id: str,
    body: dict[str, Any] = Body(...),
    user: User = Depends(agent_auth.require_session_or_agent),
    session: AsyncSession = Depends(db.get_session),
) -> dict[str, Any]:
    try:
        return await write_store.update_stock(session, user.id, stock_id, body)
    except (
        write_store.VersionConflict,
        write_store.MissingVersion,
        write_store.WriteError,
        write_store.NotFound,
    ) as exc:
        raise _write_errors(exc) from exc


@app.post("/api/stocks/{stock_id}/split")
async def split_stock(
    stock_id: str,
    body: dict[str, Any] = Body(...),
    user: User = Depends(agent_auth.require_session_or_agent),
    session: AsyncSession = Depends(db.get_session),
) -> dict[str, Any]:
    try:
        return await write_store.split_stock(session, user.id, stock_id, body)
    except (
        write_store.VersionConflict,
        write_store.MissingVersion,
        write_store.WriteError,
        write_store.NotFound,
    ) as exc:
        raise _write_errors(exc) from exc


@app.delete("/api/stocks/{stock_id}")
async def delete_stock(
    stock_id: str,
    body: dict[str, Any] = Body(...),
    user: User = Depends(agent_auth.require_session_or_agent),
    session: AsyncSession = Depends(db.get_session),
) -> dict[str, Any]:
    try:
        return await write_store.delete_stock(session, user.id, stock_id, body)
    except (write_store.VersionConflict, write_store.MissingVersion) as exc:
        raise _write_errors(exc) from exc


@app.post("/api/cash")
async def create_cash(
    body: dict[str, Any] = Body(...),
    user: User = Depends(agent_auth.require_session_or_agent),
    session: AsyncSession = Depends(db.get_session),
) -> dict[str, Any]:
    try:
        return await write_store.create_cash(session, user.id, body)
    except (
        write_store.VersionConflict,
        write_store.MissingVersion,
        write_store.WriteError,
        write_store.NotFound,
    ) as exc:
        raise _write_errors(exc) from exc


@app.put("/api/cash/{cash_id}")
async def update_cash(
    cash_id: str,
    body: dict[str, Any] = Body(...),
    user: User = Depends(agent_auth.require_session_or_agent),
    session: AsyncSession = Depends(db.get_session),
) -> dict[str, Any]:
    try:
        return await write_store.update_cash(session, user.id, cash_id, body)
    except (
        write_store.VersionConflict,
        write_store.MissingVersion,
        write_store.WriteError,
        write_store.NotFound,
    ) as exc:
        raise _write_errors(exc) from exc


@app.delete("/api/cash/{cash_id}")
async def delete_cash(
    cash_id: str,
    body: dict[str, Any] = Body(...),
    user: User = Depends(agent_auth.require_session_or_agent),
    session: AsyncSession = Depends(db.get_session),
) -> dict[str, Any]:
    try:
        return await write_store.delete_cash(session, user.id, cash_id, body)
    except (write_store.VersionConflict, write_store.MissingVersion) as exc:
        raise _write_errors(exc) from exc


@app.post("/api/portfolio/apply")
async def apply_portfolio(
    body: dict[str, Any] = Body(...),
    user: User = Depends(agent_auth.require_session_or_agent),
    session: AsyncSession = Depends(db.get_session),
) -> dict[str, Any]:
    """本機 sync apply 算完後的整包持倉寫入。cash 可選；沒送則現金不動。"""
    try:
        return await write_store.replace_holdings(session, user.id, body)
    except (
        write_store.VersionConflict,
        write_store.MissingVersion,
        write_store.WriteError,
    ) as exc:
        raise _write_errors(exc) from exc


# ── agent 推送 ──────────────────────────────────────────────────────────
#
# 這一段全部只認 agent token（Authorization: Bearer），瀏覽器的 session 進不
# 來。持倉寫入見上面 require_session_or_agent（本機 proxy + 瀏覽器 session）。
#
# agent 分兩層推送：
#   心跳  每 30 秒，獨立 timer，完全不碰券商 → 回答「本機還活著嗎」
#   報價  搭本機 _snapshot() 的便車，一次都不會多打券商 → 回答「這個價多舊」


@app.post("/api/agent/heartbeat")
async def agent_heartbeat(
    user: User = Depends(agent_auth.require_agent),
    session: AsyncSession = Depends(db.get_session),
) -> dict[str, Any]:
    seen = await agent_store.touch_heartbeat(session, user.id)
    # 心跳是本機唯一每 30 秒都會收到的雲端回應，所以 schema 版本協商搭在這裡 ——
    # 本機比對 `REQUIRED_CLOUD_SCHEMA`，落後就在 UI 提示「請部署」。
    #
    # **舊映像不會有這個欄位**，本機看到 `None` 時的語意是「版本未知」而不是
    # 「版本 0」—— 未知不該亮警告，否則部署新本機的當下就會誤報一次。
    return {
        "ok": True,
        "agentSeenAt": seen.isoformat(),
        "schemaVersion": SCHEMA_VERSION,
    }


@app.post("/api/agent/state")
async def agent_state(
    body: dict[str, Any] = Body(...),
    user: User = Depends(agent_auth.require_agent),
    session: AsyncSession = Depends(db.get_session),
) -> dict[str, Any]:
    try:
        await agent_store.push_state(session, user.id, body)
    except agent_store.PayloadError as exc:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, str(exc))
    # **每一個 agent 端點都要回報版本，不能只有心跳。**
    #
    # App 視窗開著時每一輪都有報價要推，心跳那條分支就不會執行（見
    # cloud_agent._run 的 if/else）—— 只在心跳回報的話，最常見的使用情境
    # 反而永遠學不到雲端版本，漂移偵測等於沒開。
    return {"ok": True, "schemaVersion": SCHEMA_VERSION}


@app.post("/api/agent/history")
async def agent_history(
    body: dict[str, Any] = Body(...),
    user: User = Depends(agent_auth.require_agent),
    session: AsyncSession = Depends(db.get_session),
) -> dict[str, Any]:
    try:
        result = await agent_store.push_history(session, user.id, body.get("points") or [])
    except agent_store.PayloadError as exc:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, str(exc))
    return {"ok": True, "schemaVersion": SCHEMA_VERSION, **result}


@app.post("/api/agent/import")
async def agent_import(
    body: dict[str, Any] = Body(...),
    user: User = Depends(agent_auth.require_agent),
    session: AsyncSession = Depends(db.get_session),
) -> dict[str, Any]:
    """整份持倉的遷移入口，由本機的 cloud_migrate 呼叫。

    不帶 `prune` 就只新增與更新，跑幾次都安全。
    """
    try:
        result = await agent_store.import_all(session, user.id, body)
    except write_store.VersionConflict as exc:
        raise HTTPException(status.HTTP_409_CONFLICT, str(exc))
    except write_store.MissingVersion as exc:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, str(exc))
    except agent_store.PayloadError as exc:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, str(exc))
    return {"ok": True, **result}


@app.get("/api/agent/export")
async def agent_export(
    user: User = Depends(agent_auth.require_agent),
    session: AsyncSession = Depends(db.get_session),
) -> dict[str, Any]:
    """原始持倉，給 `cloud_migrate --check` 逐筆比對。不含報價與市值。"""
    return await agent_store.export_all(session, user.id)


# ── 券商同步的指令佇列 ──────────────────────────────────────────────────
#
# **雲端不碰券商。** 這裡只搬「意圖」：瀏覽器建立 job，本機 agent 領走、用
# 本地憑證執行、把結果寫回來。憑證與 SDK 永遠只在那台電腦上。
#
# 遠端**沒有**移除持倉的路徑 —— `payload.removeSymbols` 會被 400 擋掉，
# 理由見 `job_store.py` 開頭。


@app.post("/api/jobs")
async def create_job(
    body: dict[str, Any] = Body(...),
    user: User = Depends(auth.current_user),
    session: AsyncSession = Depends(db.get_session),
) -> dict[str, Any]:
    """瀏覽器下指令。只認 session —— agent 不該給自己派工。"""
    try:
        return await job_store.create(session, user.id, body)
    except job_store.JobError as exc:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, str(exc)) from exc


@app.get("/api/jobs")
async def list_jobs(
    limit: int = 20,
    user: User = Depends(auth.current_user),
    session: AsyncSession = Depends(db.get_session),
) -> dict[str, Any]:
    return await job_store.load(session, user.id, limit=limit)


@app.get("/api/jobs/{job_id}")
async def get_job(
    job_id: str,
    user: User = Depends(auth.current_user),
    session: AsyncSession = Depends(db.get_session),
) -> dict[str, Any]:
    """前端輪詢這一支等結果。"""
    try:
        return await job_store.get_one(session, user.id, job_id)
    except job_store.JobNotFound as exc:
        raise HTTPException(status.HTTP_404_NOT_FOUND, str(exc)) from exc


@app.post("/api/agent/jobs/claim")
async def claim_job(
    body: dict[str, Any] = Body(default={}),
    user: User = Depends(agent_auth.require_agent),
    session: AsyncSession = Depends(db.get_session),
) -> dict[str, Any]:
    """本機 agent 領一筆待處理的指令。沒有就回 `{"job": null}`。

    一次只領一筆 —— 券商查詢要幾秒到十幾秒，一次領多筆會讓心跳停掉，
    雲端就會誤報成「這台電腦沒有開機」。
    """
    kinds = body.get("kinds")
    if kinds is not None and (not isinstance(kinds, list) or any(k not in job_store.JOB_KINDS for k in kinds)):
        raise HTTPException(400, "未知的同步能力")
    state = await agent_store._state_row(session, user.id)
    state.envelope = {**(state.envelope or {}), "remoteJobKinds": kinds or ["sync.plan", "sync.apply"]}
    return {"job": await job_store.claim(session, user.id, kinds)}


@app.post("/api/agent/jobs/{job_id}/result")
async def report_job(
    job_id: str,
    body: dict[str, Any] = Body(...),
    user: User = Depends(agent_auth.require_agent),
    session: AsyncSession = Depends(db.get_session),
) -> dict[str, Any]:
    try:
        return await job_store.report(session, user.id, job_id, body)
    except job_store.JobNotFound as exc:
        raise HTTPException(status.HTTP_404_NOT_FOUND, str(exc)) from exc


@app.get("/api/agent/portfolio")
async def agent_portfolio(
    user: User = Depends(agent_auth.require_agent),
    session: AsyncSession = Depends(db.get_session),
) -> dict[str, Any]:
    """本機 agent 定時拉的持倉快取：portfolio + version + trades。

    雲端是 SoT；本機只寫 `portfolio.json` / `trades.jsonl` 當離線快取。
    不含報價與市值 —— 行情仍由本機推 `POST /api/agent/state`。
    """
    return await agent_store.export_portfolio_pull(session, user.id)


# ── 前端 ────────────────────────────────────────────────────────────────
#
# **這一段必須放在整個檔案的最後。** Starlette 依註冊順序比對路由，掛在 `/`
# 的 StaticFiles 會吃掉所有還沒被前面認領的路徑 —— 放前面的話 /api/* 與
# /auth/* 全部會變成 404。
#
# 前端與 API 同源是刻意的：CORS 可以整個關掉、cookie 維持 SameSite=Lax、
# 不需要 VITE_CLOUD_BASE 這個建置期設定。少三個會出錯的地方。
#
# 登入流程會導回 `origin + "/"`，所以少了這一段的症狀是「Google 登入成功、
# 導回來卻看到 {"detail":"Not Found"}」—— 看起來像登入壞了，其實是沒有畫面。
_DIST = Path(__file__).resolve().parent.parent / "dist"

if _DIST.is_dir():
    # html=True：根路徑與目錄請求自動回 index.html
    app.mount("/", StaticFiles(directory=_DIST, html=True), name="ui")
else:
    # 本機只跑 API 時（沒有 npm run build）不掛，不要讓服務起不來。
    # 正式環境的 dist/ 由 Dockerfile 的 ui 階段建進映像，一定存在。
    print(f"[cloud] 找不到 {_DIST}，只提供 API（本機開發時正常）")
