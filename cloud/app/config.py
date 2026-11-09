"""雲端服務的設定。全部從環境變數讀，檔案裡不放任何機密。

正式環境放在自架主機的 `cloud/selfhost/.env`，本機開發用 `.env`（都被 .gitignore 擋掉）。
"""

from __future__ import annotations

import os
from dataclasses import dataclass, field
from functools import lru_cache


def _env(key: str, default: str = "") -> str:
    return os.environ.get(key, default).strip()


# libpq／psycopg 認得、但 asyncpg 不認得的連線參數。SQLAlchemy 會把 URL 的
# query 原樣當成關鍵字參數丟給驅動，留著就是啟動時 TypeError。
LIBPQ_ONLY_PARAMS = frozenset(
    {
        "sslmode",
        "sslrootcert",
        "sslcert",
        "sslkey",
        "sslpassword",
        "channel_binding",
        "target_session_attrs",
        "connect_timeout",
        "application_name",
        "options",
    }
)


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
        default_factory=lambda: _env("BASE_URL").rstrip("/")
    )

    # ── 資料庫 ────────────────────────────────────────────────────────
    database_url: str = field(default_factory=lambda: _env("DATABASE_URL"))

    # ── AI 資產健檢 ───────────────────────────────────────────────────
    # 選配；未設定時只有分析功能不可用，不影響帳務與同步。
    openai_api_key: str = field(default_factory=lambda: _env("OPENAI_API_KEY"))
    openai_model: str = field(default_factory=lambda: _env("OPENAI_MODEL", "gpt-5.6-terra"))

    # ── 對外 bot API 的 OAuth ─────────────────────────────────────────
    # 選配；只有 bot app 會讀。`BOT_BASE_URL` 是 bot app 對外的 HTTPS 網址
    # （含連接埠、不含路徑），沒設定時 OAuth 端點全部是 404。
    bot_base_url: str = field(default_factory=lambda: _env("BOT_BASE_URL").rstrip("/"))
    # 授權碼只會轉址到這些主機（或它們的子網域）。
    bot_oauth_redirect_hosts: tuple[str, ...] = field(
        default_factory=lambda: tuple(
            host.strip().lower()
            for host in _env("BOT_OAUTH_REDIRECT_HOSTS", "grok.com,x.ai").split(",")
            if host.strip()
        )
    )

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
    def mobile_redirect_uri(self) -> str:
        """原生殼 OAuth 回呼（系統瀏覽器 → 雲端 → deep link）。

        必須在 Google Cloud Console 登記，與 cookie 路徑的 redirect_uri 分開。
        """
        return f"{self.origin}/auth/mobile/callback"

    @property
    def mobile_deep_link_scheme(self) -> str:
        """App 自訂 URL scheme。可用環境變數覆寫，預設 mywallet。"""
        return _env("MOBILE_DEEP_LINK_SCHEME", "mywallet") or "mywallet"

    @property
    def normalized_database_url(self) -> str:
        """把常見的 Postgres URL 轉成 SQLAlchemy 的 async 驅動格式。

        很多託管服務與工具給的是 `postgres://`，SQLAlchemy 只認 `postgresql+asyncpg://`。

        還要處理 **libpq 專屬的 query 參數**。照 libpq 慣例寫的
        `DATABASE_URL` 常帶 `?sslmode=disable` 之類的參數，而 SQLAlchemy 會把 query 原樣
        當成連線參數丟給驅動 —— asyncpg 不認得 `sslmode`（那是 libpq／psycopg
        的名字），服務會在啟動時直接炸：

            TypeError: connect() got an unexpected keyword argument 'sslmode'

        **`sslmode` 要改名成 `ssl`，不能直接刪掉。** 值原樣保留 —— asyncpg 的
        `ssl` 認得的正是同一套詞彙（disable / allow / prefer / require /
        verify-ca / verify-full）。

        刪掉會更慘：asyncpg 沒有 ssl 參數時預設會**先試 TLS**，遇到不支援 TLS
        的 Postgres（例如只走內網的位址），交握到一半被重置，症狀變成看不出原因的

            ConnectionResetError  （uvloop/sslproto.pyx _on_handshake_complete）

        另外 `ssl=true` / `ssl=false` 都**不合法** —— asyncpg 只吃上面那六個字串。

        **這兩個坑都只在正式環境出現**：測試跑 SQLite，連這段都不會執行到。
        所以下面的邏輯是純字串處理，test_auth.py 直接測它，不需要資料庫。
        """
        url = self.database_url
        if not url:
            return ""
        if url.startswith("postgres://"):
            url = "postgresql://" + url[len("postgres://") :]
        if url.startswith("postgresql://"):
            url = "postgresql+asyncpg://" + url[len("postgresql://") :]

        base, sep, query = url.partition("?")
        if "+asyncpg" not in base or not sep:
            return url

        kept: list[str] = []
        for part in query.split("&"):
            if not part:
                continue
            key, _, value = part.partition("=")
            name = key.lower()
            if name == "sslmode":
                # 只換名字，值原樣 —— asyncpg 的 ssl 認得同一套詞彙
                kept.append(f"ssl={value}")
                continue
            if name in LIBPQ_ONLY_PARAMS:
                continue
            kept.append(part)

        return base + ("?" + "&".join(kept) if kept else "")

    def missing(self) -> list[str]:
        """啟動前檢查：少了哪些必要設定。"""
        required = {
            "ALLOWED_EMAIL": self.allowed_email,
            # OAuth 導回與 CORS 都綁在它上面；沒有預設值，避免把別人的網址當成自己的
            "BASE_URL": self.base_url,
            "GOOGLE_CLIENT_ID": self.google_client_id,
            "GOOGLE_CLIENT_SECRET": self.google_client_secret,
            "SESSION_SECRET": self.session_secret,
            "DATABASE_URL": self.database_url,
            # 少了它，agent 的端點會全數 401，而遠端顯示的數字會停在最後一次
            # 成功推送 —— 是「半殘地跑起來」的典型，所以列為必要。
            "AGENT_TOKEN_HASH": self.agent_token_hash,
        }
        return [k for k, v in required.items() if not v]


@lru_cache
def get_settings() -> Settings:
    return Settings()
