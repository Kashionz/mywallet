"""MyWallet 雲端服務。

第一階段：只做身分。Google 登入、單一 email 白名單、健康檢查。
持股／現金／指令佇列在後續階段加上來。

**這個服務不碰券商，也不存任何憑證。** requirements.txt 裡不會出現任何券商
SDK，這是刻意的 —— 憑證與密碼永遠只留在使用者自己那台電腦。
"""

from __future__ import annotations

import secrets
from contextlib import asynccontextmanager
from typing import Any

from fastapi import Depends, FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse, RedirectResponse
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession
from starlette.middleware.sessions import SessionMiddleware

from . import auth, db
from .config import Settings, get_settings
from .models import User

VERSION = "0.1.0"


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

# 本機後端的 CORS 是 allow_origins=["*"]，那是因為它只綁 127.0.0.1。
# 這個服務對外，所以只允許自己的前端，而且要允許帶 cookie。
app.add_middleware(
    CORSMiddleware,
    allow_origins=[_cfg.origin],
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


# ── 健康檢查 ─────────────────────────────────────────────────────────────


@app.get("/api/health")
async def health() -> dict[str, Any]:
    return {"ok": True, "service": "mywallet-cloud", "version": VERSION}


@app.get("/api/health/db")
async def health_db(session: AsyncSession = Depends(db.get_session)) -> dict[str, Any]:
    """資料庫連得上嗎。部署後第一個要打的端點。"""
    try:
        await session.execute(text("select 1"))
    except Exception as exc:
        return JSONResponse({"ok": False, "error": f"{type(exc).__name__}: {exc}"}, 503)
    return {"ok": True}


# ── 登入 ────────────────────────────────────────────────────────────────


@app.get("/auth/login")
async def login(request: Request):
    return await auth.start_login(request)


@app.get("/auth/callback")
async def callback(request: Request, session: AsyncSession = Depends(db.get_session)):
    await auth.finish_login(request, session)
    return RedirectResponse(get_settings().origin + "/", status_code=303)


@app.post("/auth/logout")
async def logout(request: Request) -> dict[str, Any]:
    auth.forget(request)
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
