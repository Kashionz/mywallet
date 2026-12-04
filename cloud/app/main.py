"""MyWallet 雲端服務。

已完成：身分（Google 登入、單一 email 白名單、健康檢查）、agent 推送、
快照與唯讀 API、遠端寫入與指令佇列。業務路由依領域拆分在 `routers/`。

**這個服務不碰券商，也不存任何憑證。** requirements.txt 裡不會出現任何券商
SDK，這是刻意的 —— 憑證與密碼永遠只留在使用者自己那台電腦。
"""

from __future__ import annotations

import asyncio
import secrets
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any

from fastapi import Body, Depends, FastAPI, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse, RedirectResponse
from fastapi.staticfiles import StaticFiles
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession
from starlette.middleware.sessions import SessionMiddleware

import ai_analysis  # /srv/shared/ai_analysis.py
import brokers  # /srv/shared/brokers.py，與本機同一份

from . import ai_store, auth, db, expense_store
from . import snapshot as snapshot_api
from .body_limit import BodyLimit
from .config import Settings, get_settings
from .models import User
from .routers import (
    agent as agent_router,
    debt as debt_router,
    jobs as jobs_router,
    ledger as ledger_router,
    portfolio as portfolio_router,
    profile as profile_router,
    recurring as recurring_router,
)
from .schema import SCHEMA_VERSION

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
    # Cookie 認證的狀態變更請求：阻擋跨站／跨子網域表單 CSRF（如無 JSON body 的 POST）。
    if (
        request.method not in ("GET", "HEAD", "OPTIONS")
        and "mywallet_session" in request.cookies
        and not request.headers.get("authorization")
    ):
        cfg = get_settings()
        origin = request.headers.get("origin")
        fetch_site = request.headers.get("sec-fetch-site")
        if origin and cfg.origin and origin.rstrip("/") != cfg.origin.rstrip("/"):
            return JSONResponse({"detail": "拒絕跨來源請求"}, status_code=403)
        if fetch_site and fetch_site not in ("same-origin", "none"):
            return JSONResponse({"detail": "拒絕跨站請求"}, status_code=403)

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


# ── 領域路由（必須在 StaticFiles 之前掛載） ─────────────────────────────

app.include_router(ledger_router.router)
app.include_router(recurring_router.router)
app.include_router(debt_router.router)
app.include_router(portfolio_router.router)
app.include_router(agent_router.router)
app.include_router(jobs_router.router)
app.include_router(profile_router.router)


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
