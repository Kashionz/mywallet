"""登入流程的測試：python -m unittest test_auth -v

Google 的部分用假的 userinfo 取代 —— 我們要驗的是**白名單與 session 的行為**，
不是 Google 自己的 OAuth 實作。

用 SQLite 跑，靠 models.py 的 JSON variant 支援。schema 與正式環境是同一份
SQLAlchemy 模型，不會分岔。

環境變數集中在 `_testenv`，**要在 import app 之前** —— 理由見那個檔案。
"""

from __future__ import annotations

import unittest

from _testenv import OWNER, STRANGER, forget_google, reset_db, run, use_google  # noqa: F401

from fastapi.testclient import TestClient  # noqa: E402

from app import db  # noqa: E402
from app.main import app  # noqa: E402
from app.models import User  # noqa: E402


class AuthTest(unittest.TestCase):
    def setUp(self) -> None:
        self.client = TestClient(app)
        self.client.__enter__()  # 觸發 lifespan（建表）
        reset_db()

    def tearDown(self) -> None:
        self.client.__exit__(None, None, None)
        forget_google()

    async def _users(self) -> list[str]:
        from sqlalchemy import select

        async with db.session_factory()() as s:
            rows = (await s.execute(select(User.email))).scalars().all()
            return list(rows)

    def users(self) -> list[str]:
        return run(self._users())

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

    # ── mobile bearer ─────────────────────────────────────────────────

    def mobile_start(self):
        import hashlib
        import base64
        self.verifier = "v" * 43
        self.client_state = "state-placeholder-123456"
        challenge = base64.urlsafe_b64encode(hashlib.sha256(self.verifier.encode()).digest()).decode().rstrip("=")
        return self.client.get("/auth/mobile/login", params={"state": self.client_state,
            "code_challenge": challenge, "code_challenge_method": "S256"}, follow_redirects=False)

    def mobile_code(self):
        from urllib.parse import parse_qs, urlparse
        self.mobile_start()
        response = self.client.get("/auth/mobile/callback", follow_redirects=False)
        self.assertEqual(response.status_code, 303, response.text)
        location = response.headers["location"]
        self.assertNotIn("token=", location)
        return parse_qs(urlparse(location).query)["code"][0]

    def exchange(self, code, **changes):
        return self.client.post("/auth/mobile/exchange", json={"code": code,
            "codeVerifier": self.verifier, "state": self.client_state, **changes})

    def test_mobile_login_redirects_to_google(self) -> None:
        use_google(OWNER)
        r = self.mobile_start()
        self.assertIn(r.status_code, (302, 307))
        self.assertIn("accounts.google.com", r.headers["location"])

    def test_mobile_callback_issues_only_pkce_code(self) -> None:
        use_google(OWNER)
        code = self.mobile_code()
        # 被攔截的碼本身不能當作權杖。
        self.assertEqual(self.client.get("/api/me", headers={"Authorization": f"Bearer {code}"}).status_code, 401)
        self.assertEqual(self.exchange(code, codeVerifier="w" * 43).status_code, 401)
        self.assertEqual(self.exchange(code, state="other-state-placeholder").status_code, 401)
        response = self.exchange(code)
        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual(response.headers["cache-control"], "no-store")
        token = response.json()["token"]
        self.assertEqual(self.exchange(code).status_code, 401)
        me = self.client.get("/api/me", headers={"Authorization": f"Bearer {token}"})
        self.assertEqual(me.status_code, 200)
        self.assertEqual(me.json()["email"], "owner@example.com")

    def test_mobile_stranger_rejected_no_token(self) -> None:
        use_google(STRANGER)
        self.mobile_start()
        r = self.client.get("/auth/mobile/callback", follow_redirects=False)
        self.assertEqual(r.status_code, 403)
        self.assertNotIn("someone.else@example.com", self.users())

    def test_bearer_logout_revokes_token(self) -> None:
        use_google(OWNER)
        token = self.exchange(self.mobile_code()).json()["token"]
        headers = {"Authorization": f"Bearer {token}"}
        self.assertEqual(self.client.get("/api/me", headers=headers).status_code, 200)
        self.assertTrue(self.client.post("/auth/logout", headers=headers).json()["ok"])
        self.assertEqual(self.client.get("/api/me", headers=headers).status_code, 401)

    def test_mobile_missing_pkce_and_expired_code_are_rejected(self):
        self.assertEqual(self.client.get("/auth/mobile/login?state=placeholder-state").status_code, 400)
        self.assertEqual(self.client.get("/auth/mobile/callback").status_code, 400)
        use_google(OWNER)
        code = self.mobile_code()

        async def expire():
            from sqlalchemy import update
            from datetime import datetime, timezone, timedelta
            from app.models import MobileAuthCode
            async with db.session_factory()() as session:
                await session.execute(update(MobileAuthCode).values(expires_at=datetime.now(timezone.utc) - timedelta(minutes=1)))
                await session.commit()
        run(expire())
        self.assertEqual(self.exchange(code).status_code, 401)

    def test_health_db_does_not_reveal_failure_details(self):
        from unittest.mock import AsyncMock
        async def broken_db():
            yield AsyncMock(execute=AsyncMock(side_effect=RuntimeError("secret-host/password-placeholder SQL")))
        app.dependency_overrides[db.get_session] = broken_db
        try:
            response = self.client.get("/api/health/db")
        finally:
            app.dependency_overrides.pop(db.get_session)
        self.assertEqual(response.status_code, 503)
        self.assertEqual(response.json(), {"ok": False, "error": "資料庫暫時無法使用"})

    def test_agent_bearer_cannot_be_user_session(self) -> None:
        """agent token 與 session bearer 分家：agent 的 hash 不在 session_token 表。"""
        from _testenv import AGENT_TOKEN

        r = self.client.get("/api/me", headers={"Authorization": f"Bearer {AGENT_TOKEN}"})
        self.assertEqual(r.status_code, 401)


class ConfigTest(unittest.TestCase):
    def test_postgres_url_is_normalized_for_asyncpg(self) -> None:
        """Fly.io 與 Railway 給的是 postgres://，SQLAlchemy 只認 postgresql+asyncpg://。"""
        from app.config import Settings

        for given in ("postgres://u:p@h:5432/d", "postgresql://u:p@h:5432/d"):
            s = Settings(database_url=given)
            self.assertTrue(s.normalized_database_url.startswith("postgresql+asyncpg://"), given)

    def test_sslmode_is_renamed_not_removed(self) -> None:
        """`fly postgres attach` 注入的 URL 帶 ?sslmode=disable，而 asyncpg 不認得那個名字。

        兩個坑都踩過，而且都只在正式環境出現（測試跑 SQLite，不會走到這段）：

        - 留著 sslmode → `TypeError: connect() got an unexpected keyword
          argument 'sslmode'`，服務啟動即掛。
        - 直接刪掉 → asyncpg 預設會先試 TLS，而舊版 Fly Postgres 的內部位址
          不支援，交握被重置，變成看不出原因的 ConnectionResetError。

        所以是**改名，不是刪除**。
        """
        from app.config import Settings

        s = Settings(database_url="postgres://u:p@h.flycast:5432/d?sslmode=disable")
        self.assertEqual(
            s.normalized_database_url, "postgresql+asyncpg://u:p@h.flycast:5432/d?ssl=disable"
        )

    def test_sslmode_value_is_passed_through_verbatim(self) -> None:
        """asyncpg 的 ssl 認得的正是 sslmode 那套詞彙，值不用翻譯。

        特別注意 ssl=true / ssl=false 都**不合法** —— asyncpg 只吃這六個字串。
        """
        from app.config import Settings

        for mode in ("disable", "allow", "prefer", "require", "verify-ca", "verify-full"):
            s = Settings(database_url=f"postgres://u:p@h:5432/d?sslmode={mode}")
            self.assertTrue(s.normalized_database_url.endswith(f"?ssl={mode}"), mode)

    def test_asyncpg_accepts_every_value_we_emit(self) -> None:
        """把上一個測試的假設釘在 asyncpg 自己身上，而不是我們的記憶。"""
        from asyncpg import connect_utils

        for mode in ("disable", "allow", "prefer", "require", "verify-ca", "verify-full"):
            connect_utils.SSLMode.parse(mode)  # 不合法會丟例外
        for bad in ("true", "false", "1", "yes"):
            with self.assertRaises(Exception, msg=bad):
                connect_utils.SSLMode.parse(bad)

    def test_other_libpq_params_are_dropped_but_real_ones_survive(self) -> None:
        from app.config import Settings

        s = Settings(
            database_url="postgres://u:p@h:5432/d?sslmode=disable&application_name=x&prepared_statement_cache_size=0"
        )
        self.assertEqual(
            s.normalized_database_url,
            "postgresql+asyncpg://u:p@h:5432/d?ssl=disable&prepared_statement_cache_size=0",
        )

    def test_sqlite_url_is_untouched(self) -> None:
        from app.config import Settings

        given = "sqlite+aiosqlite:///./test.db"
        self.assertEqual(Settings(database_url=given).normalized_database_url, given)

    def test_missing_lists_required_vars(self) -> None:
        from app.config import Settings

        s = Settings(
            allowed_email="", google_client_id="", google_client_secret="",
            session_secret="", database_url="", agent_token_hash="",
        )
        self.assertEqual(
            set(s.missing()),
            {"ALLOWED_EMAIL", "GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET",
             "SESSION_SECRET", "DATABASE_URL", "AGENT_TOKEN_HASH"},
        )

    def test_redirect_uri_has_no_double_slash(self) -> None:
        from app.config import Settings

        s = Settings(base_url="https://kashionzmac-mini.tail46e601.ts.net/")
        self.assertEqual(s.redirect_uri, "https://kashionzmac-mini.tail46e601.ts.net/auth/callback")


if __name__ == "__main__":
    unittest.main()
