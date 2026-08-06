"""Google 登入與 session。

設計重點：

- **白名單是硬性的**，而且擋在建立使用者之前。任何非白名單的 email 都不會在
  資料庫留下任何東西 —— 不自動建帳號、不記錄、不排隊等審核。
- 這個服務**不存密碼**，身分完全交給 Google。
- 瀏覽器：session 放在簽章 cookie（Starlette SessionMiddleware）。
- 原生殼（iOS）：Google 封鎖 WKWebView OAuth，且 cookie 進不了 App；改走
  系統瀏覽器 → `/auth/mobile/*` → deep link 帶回 opaque bearer。
  白名單與 `get_or_create_user` **與 cookie 路徑共用**，不複製一份。
"""

from __future__ import annotations

import hashlib
import secrets
import uuid
from datetime import datetime, timedelta, timezone
from urllib.parse import urlencode

from authlib.integrations.starlette_client import OAuth, OAuthError
from fastapi import Depends, HTTPException, Request, status
from fastapi.responses import RedirectResponse
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from .config import Settings, get_settings
from .db import get_session
from .models import Portfolio, SessionToken, User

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


# ── session cookie ───────────────────────────────────────────────────────


def remember(request: Request, user: User) -> None:
    request.session["uid"] = user.id
    request.session["email"] = user.email


def forget(request: Request) -> None:
    request.session.clear()


def _hash_token(raw: str) -> str:
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()


def _ensure_utc(dt: datetime) -> datetime:
    if dt.tzinfo is None:
        return dt.replace(tzinfo=timezone.utc)
    return dt


async def issue_session_token(
    session: AsyncSession,
    user: User,
    *,
    days: int,
    label: str = "mobile",
) -> str:
    """簽發 opaque bearer；回傳明文（只此一次）。表裡只存 hash。"""
    raw = secrets.token_urlsafe(32)
    row = SessionToken(
        id=f"tok-{uuid.uuid4().hex[:16]}",
        user_id=user.id,
        token_hash=_hash_token(raw),
        expires_at=datetime.now(timezone.utc) + timedelta(days=max(1, days)),
        label=label,
    )
    session.add(row)
    await session.flush()
    return raw


async def revoke_session_token(session: AsyncSession, raw: str) -> None:
    if not raw:
        return
    row = (
        await session.execute(
            select(SessionToken).where(SessionToken.token_hash == _hash_token(raw))
        )
    ).scalar_one_or_none()
    if row is None or row.revoked_at is not None:
        return
    row.revoked_at = datetime.now(timezone.utc)
    await session.flush()


async def user_from_bearer(
    session: AsyncSession,
    cfg: Settings,
    raw: str,
) -> User:
    """用 bearer 找使用者。過期／撤銷／白名單外一律 401。"""
    if not raw:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "尚未登入")

    row = (
        await session.execute(
            select(SessionToken).where(SessionToken.token_hash == _hash_token(raw))
        )
    ).scalar_one_or_none()
    if row is None or row.revoked_at is not None:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "尚未登入")

    if _ensure_utc(row.expires_at) <= datetime.now(timezone.utc):
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "登入已過期，請重新登入")

    user = await session.get(User, row.user_id)
    if user is None:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "帳號不存在")

    # 再驗白名單 —— 與 cookie 路徑同一道門
    if user.email.lower() != cfg.allowed_email:
        raise HTTPException(status.HTTP_403_FORBIDDEN, "這個帳號沒有存取權限")

    return user


def _bearer_from_request(request: Request) -> str | None:
    header = request.headers.get("Authorization") or ""
    if header.lower().startswith("bearer "):
        return header[7:].strip() or None
    return None


async def current_user(
    request: Request,
    session: AsyncSession = Depends(get_session),
    cfg: Settings = Depends(get_settings),
) -> User:
    """已登入的使用者，否則 401。

    接受兩種憑證（先 Bearer 再 cookie）：
    - `Authorization: Bearer <token>`（原生殼）
    - 簽章 session cookie（瀏覽器）

    兩條路都要**再驗一次白名單** —— 萬一 ALLOWED_EMAIL 改掉了，舊憑證不該還能用。
    """
    raw = _bearer_from_request(request)
    if raw:
        return await user_from_bearer(session, cfg, raw)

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


# ── 使用者 ───────────────────────────────────────────────────────────────


async def get_or_create_user(session: AsyncSession, email: str) -> User:
    """取得或建立使用者，連同它的 portfolio 那一列。

    登入與 agent 認證**共用這一段**，確保兩條路徑建出來的形狀完全一致。
    agent 那邊需要它是因為 `app_user` 原本只在 Google 登入成功時才會出現，
    而 agent 端點得在使用者第一次用瀏覽器登入之前就能測 —— 否則開發的第一步
    得先手寫 SQL 造一列，而手造的那列不保證跟真登入造出來的一樣。

    **這個函式不驗白名單，呼叫端負責。** 登入那條路的 email 來自 Google，是
    外部輸入，必須先擋；agent 那條路的 email 來自 `ALLOWED_EMAIL` 設定，本身
    就是白名單，沒有東西可擋。
    """
    user = (await session.execute(select(User).where(User.email == email))).scalar_one_or_none()
    if user is not None:
        return user

    user = User(email=email)
    session.add(user)
    await session.flush()
    # 每個使用者一份 portfolio，持股／現金都掛在它下面
    session.add(Portfolio(user_id=user.id))
    await session.flush()
    return user


# ── 登入流程 ─────────────────────────────────────────────────────────────


async def authenticate_google(request: Request, session: AsyncSession) -> User:
    """處理 Google 的 token 交換與白名單，成功回傳使用者（不寫 cookie、不發 bearer）。"""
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

    user = await get_or_create_user(session, email)

    user.name = str(info.get("name") or "")
    user.picture = str(info.get("picture") or "")
    user.last_login_at = datetime.now(timezone.utc)
    await session.flush()
    return user


async def start_login(request: Request):
    cfg = get_settings()
    return await oauth().google.authorize_redirect(request, cfg.redirect_uri)


async def finish_login(request: Request, session: AsyncSession) -> User:
    """瀏覽器 cookie 路徑：OAuth 成功後種 session。"""
    user = await authenticate_google(request, session)
    await session.commit()
    remember(request, user)
    return user


async def start_mobile_login(request: Request):
    """原生殼：把 client state 放進 session，OAuth 走 mobile redirect_uri。"""
    cfg = get_settings()
    client_state = str(request.query_params.get("state") or "").strip()
    request.session["mobile_oauth"] = True
    request.session["mobile_client_state"] = client_state
    return await oauth().google.authorize_redirect(request, cfg.mobile_redirect_uri)


async def finish_mobile_login(request: Request, session: AsyncSession) -> RedirectResponse:
    """原生殼：OAuth 成功後簽發 bearer，redirect 到 deep link（不種 cookie）。"""
    cfg = get_settings()
    if not request.session.get("mobile_oauth"):
        # 仍允許完成登入（session 在某些瀏覽器路徑可能遺失），但 state 會空
        pass

    user = await authenticate_google(request, session)
    raw = await issue_session_token(session, user, days=cfg.session_days, label="mobile")
    client_state = str(request.session.pop("mobile_client_state", "") or "")
    request.session.pop("mobile_oauth", None)
    await session.commit()

    # 不 remember cookie —— WKWebView 也拿不到系統瀏覽器的 cookie
    qs = urlencode({"token": raw, "state": client_state})
    scheme = cfg.mobile_deep_link_scheme
    return RedirectResponse(f"{scheme}://auth/callback?{qs}", status_code=303)


async def logout(request: Request, session: AsyncSession) -> None:
    """清 cookie；若有 Bearer 則撤銷。"""
    raw = _bearer_from_request(request)
    if raw:
        await revoke_session_token(session, raw)
        await session.commit()
    forget(request)
