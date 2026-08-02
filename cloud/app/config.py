"""雲端服務的設定。全部從環境變數讀，檔案裡不放任何機密。

正式環境用 `fly secrets set` 設定，本機開發用 `.env`（已被 .gitignore 擋掉）。
"""

from __future__ import annotations

import os
from dataclasses import dataclass, field
from functools import lru_cache


def _env(key: str, default: str = "") -> str:
    return os.environ.get(key, default).strip()


def _bool(key: str, default: bool) -> bool:
    raw = _env(key)
    if not raw:
        return default
    return raw.lower() in ("1", "true", "yes", "on")


@dataclass(frozen=True)
class Settings:
    # ── 身分 ──────────────────────────────────────────────────────────
    # 只有這個 email 能登入。刻意用單一值而不是清單：這是單人自用的工具，
    # 清單會讓「不小心多加一個」變成很容易犯的錯。
    allowed_email: str = field(default_factory=lambda: _env("ALLOWED_EMAIL").lower())

    google_client_id: str = field(default_factory=lambda: _env("GOOGLE_CLIENT_ID"))
    google_client_secret: str = field(default_factory=lambda: _env("GOOGLE_CLIENT_SECRET"))

    # 簽 session cookie 用。換掉它等於讓所有人重新登入。
    session_secret: str = field(default_factory=lambda: _env("SESSION_SECRET"))
    session_days: int = field(default_factory=lambda: int(_env("SESSION_DAYS", "30")))

    # ── agent ─────────────────────────────────────────────────────────
    # 本機 agent 推送行情用的 token，這裡只存 sha256，明文只在本機的
    # config.ini。跟 session 是兩套完全分離的憑證：agent token 只能打
    # /api/agent/*，session 不能打 /api/agent/*。
    #
    # 產生方式見 cloud/README.md（沒有 UI，自己在終端機產）。
    agent_token_hash: str = field(default_factory=lambda: _env("AGENT_TOKEN_HASH").lower())

    # ── 位址 ──────────────────────────────────────────────────────────
    # OAuth 的 redirect URI 與 CORS 都綁在這個位址上，要跟 Google Cloud
    # Console 裡登記的完全一致（含 https 與結尾不加斜線）。
    base_url: str = field(
        default_factory=lambda: _env("BASE_URL", "https://wallet.kashionzarchive.com").rstrip("/")
    )

    # ── 資料庫 ────────────────────────────────────────────────────────
    database_url: str = field(default_factory=lambda: _env("DATABASE_URL"))

    # ── 環境 ──────────────────────────────────────────────────────────
    # dev 模式會放寬 cookie 的 Secure 旗標，讓 http://127.0.0.1 也能測。
    # 正式環境**絕對不要**打開。
    dev: bool = field(default_factory=lambda: _bool("DEV", False))

    @property
    def origin(self) -> str:
        """去掉結尾斜線的位址。redirect_uri 與 CORS 都要用這個，
        多一條斜線 Google 就會判定跟登記的不一致而拒絕。"""
        return self.base_url.rstrip("/")

    @property
    def redirect_uri(self) -> str:
        return f"{self.origin}/auth/callback"

    @property
    def normalized_database_url(self) -> str:
        """把常見的 Postgres URL 轉成 SQLAlchemy 的 async 驅動格式。

        Fly.io 與 Railway 給的是 `postgres://`，SQLAlchemy 只認 `postgresql+asyncpg://`。
        """
        url = self.database_url
        if url.startswith("postgres://"):
            url = "postgresql://" + url[len("postgres://") :]
        if url.startswith("postgresql://"):
            url = "postgresql+asyncpg://" + url[len("postgresql://") :]
        return url

    def missing(self) -> list[str]:
        """啟動前檢查：少了哪些必要設定。"""
        required = {
            "ALLOWED_EMAIL": self.allowed_email,
            "GOOGLE_CLIENT_ID": self.google_client_id,
            "GOOGLE_CLIENT_SECRET": self.google_client_secret,
            "SESSION_SECRET": self.session_secret,
            "DATABASE_URL": self.database_url,
            # 少了它，agent 的端點會全數 401，而遠端顯示的數字會停在最後一次
            # 成功推送 —— 是「半殘地跑起來」的典型，所以列為必要。
            # 部署順序：先 fly secrets set AGENT_TOKEN_HASH，再 fly deploy。
            "AGENT_TOKEN_HASH": self.agent_token_hash,
        }
        return [k for k, v in required.items() if not v]


@lru_cache
def get_settings() -> Settings:
    return Settings()
