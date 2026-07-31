"""登入流程的測試：python -m unittest test_auth -v

Google 的部分用假的 userinfo 取代 —— 我們要驗的是**白名單與 session 的行為**，
不是 Google 自己的 OAuth 實作。

用 SQLite 跑，靠 models.py 的 JSON variant 支援。schema 與正式環境是同一份
SQLAlchemy 模型，不會分岔。
"""

from __future__ import annotations

import os
import tempfile
import unittest
from pathlib import Path

# 設定必須在 import app 之前準備好，config 是 lru_cache 的
_TMP = tempfile.mkdtemp()
os.environ.update(
    ALLOWED_EMAIL="owner@example.com",
    GOOGLE_CLIENT_ID="test-client-id",
    GOOGLE_CLIENT_SECRET="test-client-secret",
    SESSION_SECRET="test-session-secret-not-used-in-production",
    BASE_URL="http://127.0.0.1:8080",
    DATABASE_URL="sqlite+aiosqlite:///" + str(Path(_TMP) / "test.db"),
    DEV="true",
)

from fastapi.testclient import TestClient  # noqa: E402

from app import auth, db  # noqa: E402
from app.main import app  # noqa: E402
from app.models import User  # noqa: E402


class FakeGoogle:
    """假的 authlib client：直接回傳我們指定的 userinfo。"""

    def __init__(self, userinfo: dict | None, error: Exception | None = None):
        self._userinfo = userinfo
        self._error = error

    async def authorize_access_token(self, request):
        if self._error:
            raise self._error
        return {"userinfo": self._userinfo}

    async def authorize_redirect(self, request, redirect_uri):
        from fastapi.responses import RedirectResponse

        return RedirectResponse(f"https://accounts.google.com/o/oauth2/auth?ru={redirect_uri}")


class FakeOAuth:
    def __init__(self, google):
        self.google = google


def use_google(userinfo: dict | None, error: Exception | None = None) -> None:
    auth._oauth = FakeOAuth(FakeGoogle(userinfo, error))


OWNER = {"email": "owner@example.com", "email_verified": True, "name": "Owner"}
STRANGER = {"email": "someone.else@example.com", "email_verified": True, "name": "Stranger"}


class AuthTest(unittest.TestCase):
    def setUp(self) -> None:
        self.client = TestClient(app)
        self.client.__enter__()  # 觸發 lifespan（建表）

    def tearDown(self) -> None:
        self.client.__exit__(None, None, None)
        auth._oauth = None

    async def _users(self) -> list[str]:
        from sqlalchemy import select

        async with db.session_factory()() as s:
            rows = (await s.execute(select(User.email))).scalars().all()
            return list(rows)

    def users(self) -> list[str]:
        import asyncio

        return asyncio.get_event_loop().run_until_complete(self._users())

    # ── 基本 ──────────────────────────────────────────────────────────

    def test_health(self) -> None:
        r = self.client.get("/api/health")
        self.assertEqual(r.status_code, 200)
        self.assertTrue(r.json()["ok"])

    def test_health_db(self) -> None:
        self.assertTrue(self.client.get("/api/health/db").json()["ok"])

    def test_me_requires_login(self) -> None:
        self.assertEqual(self.client.get("/api/me").status_code, 401)

    def test_login_redirects_to_google(self) -> None:
        use_google(OWNER)
        r = self.client.get("/auth/login", follow_redirects=False)
        self.assertIn(r.status_code, (302, 307))
        self.assertIn("accounts.google.com", r.headers["location"])

    # ── 白名單 ────────────────────────────────────────────────────────

    def test_allowed_email_can_log_in(self) -> None:
        use_google(OWNER)
        r = self.client.get("/auth/callback", follow_redirects=False)
        self.assertEqual(r.status_code, 303)

        me = self.client.get("/api/me")
        self.assertEqual(me.status_code, 200)
        self.assertEqual(me.json()["email"], "owner@example.com")

    def test_stranger_is_rejected_and_leaves_no_trace(self) -> None:
        """非白名單不只要被擋，資料庫裡也不能留下任何東西。"""
        use_google(STRANGER)
        r = self.client.get("/auth/callback", follow_redirects=False)
        self.assertEqual(r.status_code, 403)
        self.assertEqual(self.client.get("/api/me").status_code, 401)
        self.assertNotIn("someone.else@example.com", self.users())

    def test_email_matching_is_case_insensitive(self) -> None:
        use_google({**OWNER, "email": "Owner@Example.COM"})
        self.assertEqual(self.client.get("/auth/callback", follow_redirects=False).status_code, 303)
        self.assertEqual(self.client.get("/api/me").json()["email"], "owner@example.com")

    def test_unverified_email_is_rejected(self) -> None:
        """Google 自己都說沒驗證過的 email 就不能信。"""
        use_google({**OWNER, "email_verified": False})
        self.assertEqual(self.client.get("/auth/callback", follow_redirects=False).status_code, 403)

    def test_missing_email_is_rejected(self) -> None:
        use_google({"name": "No Email"})
        self.assertEqual(self.client.get("/auth/callback", follow_redirects=False).status_code, 400)

    def test_oauth_error_is_reported(self) -> None:
        from authlib.integrations.starlette_client import OAuthError

        use_google(None, error=OAuthError(error="access_denied"))
        self.assertEqual(self.client.get("/auth/callback", follow_redirects=False).status_code, 400)

    # ── session ───────────────────────────────────────────────────────

    def test_logout_clears_session(self) -> None:
        use_google(OWNER)
        self.client.get("/auth/callback", follow_redirects=False)
        self.assertEqual(self.client.get("/api/me").status_code, 200)

        self.assertTrue(self.client.post("/auth/logout").json()["ok"])
        self.assertEqual(self.client.get("/api/me").status_code, 401)

    def test_changing_allowlist_invalidates_existing_session(self) -> None:
        """改掉 ALLOWED_EMAIL 之後，舊 cookie 不該還能用。"""
        use_google(OWNER)
        self.client.get("/auth/callback", follow_redirects=False)
        self.assertEqual(self.client.get("/api/me").status_code, 200)

        from app.config import get_settings

        cfg = get_settings()
        object.__setattr__(cfg, "allowed_email", "someone.new@example.com")
        try:
            self.assertEqual(self.client.get("/api/me").status_code, 403)
        finally:
            object.__setattr__(cfg, "allowed_email", "owner@example.com")

    def test_login_twice_does_not_duplicate_user(self) -> None:
        use_google(OWNER)
        self.client.get("/auth/callback", follow_redirects=False)
        self.client.post("/auth/logout")
        self.client.get("/auth/callback", follow_redirects=False)
        self.assertEqual(self.users().count("owner@example.com"), 1)


class ConfigTest(unittest.TestCase):
    def test_postgres_url_is_normalized_for_asyncpg(self) -> None:
        """Fly.io 與 Railway 給的是 postgres://，SQLAlchemy 只認 postgresql+asyncpg://。"""
        from app.config import Settings

        for given in ("postgres://u:p@h:5432/d", "postgresql://u:p@h:5432/d"):
            s = Settings(database_url=given)
            self.assertTrue(s.normalized_database_url.startswith("postgresql+asyncpg://"), given)

    def test_missing_lists_required_vars(self) -> None:
        from app.config import Settings

        s = Settings(
            allowed_email="", google_client_id="", google_client_secret="",
            session_secret="", database_url="",
        )
        self.assertEqual(
            set(s.missing()),
            {"ALLOWED_EMAIL", "GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET",
             "SESSION_SECRET", "DATABASE_URL"},
        )

    def test_redirect_uri_has_no_double_slash(self) -> None:
        from app.config import Settings

        s = Settings(base_url="https://wallet.kashionzarchive.com/")
        self.assertEqual(s.redirect_uri, "https://wallet.kashionzarchive.com/auth/callback")


if __name__ == "__main__":
    unittest.main()
