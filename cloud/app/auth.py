"""Google 登入與 session。

設計重點：

- **白名單是硬性的**，而且擋在建立使用者之前。任何非白名單的 email 都不會在
  資料庫留下任何東西 —— 不自動建帳號、不記錄、不排隊等審核。
- 這個服務**不存密碼**，身分完全交給 Google。
- session 放在簽章 cookie（Starlette SessionMiddleware），伺服器端不需要
  session store。單人使用不需要為了「遠端登出」而多養一張表。
"""

from __future__ import annotations

from datetime import datetime, timezone

from authlib.integrations.starlette_client import OAuth, OAuthError
from fastapi import Depends, HTTPException, Request, status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from .config import Settings, get_settings
from .db import get_session
from .models import Portfolio, User

GOOGLE_METADATA = "https://accounts.google.com/.well-known/openid-configuration"

_oauth: OAuth | None = None


def oauth() -> OAuth:
    global _oauth
    if _oauth is None:
        cfg = get_settings()
        o = OAuth()
        o.register(
            name="google",
            server_metadata_url=GOOGLE_METADATA,
            client_id=cfg.google_client_id,
            client_secret=cfg.google_client_secret,
            client_kwargs={"scope": "openid email profile"},
        )
        _oauth = o
    return _oauth


# ── session ──────────────────────────────────────────────────────────────


def remember(request: Request, user: User) -> None:
    request.session["uid"] = user.id
    request.session["email"] = user.email


def forget(request: Request) -> None:
    request.session.clear()


async def current_user(
    request: Request,
    session: AsyncSession = Depends(get_session),
    cfg: Settings = Depends(get_settings),
) -> User:
    """已登入的使用者，否則 401。

    除了看 session，還要**再驗一次白名單** —— 萬一 ALLOWED_EMAIL 改掉了，
    舊的 cookie 不該還能用。
    """
    uid = request.session.get("uid")
    if not uid:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "尚未登入")

    user = await session.get(User, uid)
    if user is None:
        forget(request)
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "帳號不存在")

    if user.email.lower() != cfg.allowed_email:
        forget(request)
        raise HTTPException(status.HTTP_403_FORBIDDEN, "這個帳號沒有存取權限")

    return user


# ── 登入流程 ─────────────────────────────────────────────────────────────


async def start_login(request: Request):
    cfg = get_settings()
    return await oauth().google.authorize_redirect(request, cfg.redirect_uri)


async def finish_login(request: Request, session: AsyncSession) -> User:
    """處理 Google 的回呼，成功就回傳使用者。

    失敗一律丟 HTTPException，訊息寫重點就好 —— 使用者看到的是一行字。
    """
    cfg = get_settings()
    try:
        token = await oauth().google.authorize_access_token(request)
    except OAuthError as exc:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, f"Google 登入失敗：{exc.error}")

    info = token.get("userinfo") or {}
    email = str(info.get("email") or "").strip().lower()

    if not email:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Google 沒有回傳 email")

    # Google 自己都說沒驗證過的 email 就不能信
    if info.get("email_verified") is False:
        raise HTTPException(status.HTTP_403_FORBIDDEN, "這個 Google 帳號的 email 尚未驗證")

    # ── 白名單：擋在建立使用者之前 ──────────────────────────────────
    if email != cfg.allowed_email:
        raise HTTPException(status.HTTP_403_FORBIDDEN, "這個帳號沒有存取權限")

    user = (await session.execute(select(User).where(User.email == email))).scalar_one_or_none()
    if user is None:
        user = User(email=email)
        session.add(user)
        await session.flush()
        # 每個使用者一份 portfolio，第二階段的持股／現金都掛在它下面
        session.add(Portfolio(user_id=user.id))

    user.name = str(info.get("name") or "")
    user.picture = str(info.get("picture") or "")
    user.last_login_at = datetime.now(timezone.utc)
    await session.commit()

    remember(request, user)
    return user
