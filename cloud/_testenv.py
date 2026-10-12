"""測試共用的環境設定。

**必須在 import app 之前執行**，因為 `config.get_settings()` 是 `lru_cache` 的
—— 第一個碰到它的測試模組就決定了整個行程的設定，後面再改環境變數也沒用。

這個檔案存在的原因是一個真的踩到的坑：`test_auth` 與 `test_agent_auth` 各自
設一份環境變數，分開跑都全綠，**一起跑就爆炸**（`python -m unittest test_auth
test_agent_auth`）—— 因為兩邊的 `DATABASE_URL` 與 `AGENT_TOKEN_HASH` 不一樣，
而只有先 import 的那份生效。設定集中在這裡一份，兩邊都 import 它。

檔名刻意用底線開頭：`test*.py` 會被 unittest 當成測試模組去載入。
"""

from __future__ import annotations

import hashlib
import os
import sys
import tempfile
from pathlib import Path

# 共用模組（portfolio / fees / brokers）在容器裡靠 Dockerfile 的
# `COPY ... /srv/shared` + `ENV PYTHONPATH=/srv/shared` 解析。本機測試沒有那一層，
# 所以把 backend/ 加進 sys.path 模擬它。
#
# 差別在於**本機的 sys.path 什麼都找得到** —— 有人給 portfolio.py 加一行
# `import market_data`，本機測試照樣全綠，要到部署那一刻容器才炸。
# `test_snapshot.py` 的 import 白名單斷言就是為了補上這個缺口。
_BACKEND = Path(__file__).resolve().parent.parent / "backend"
# append，不要 insert(0)：後者會讓 unittest 在載入 `test_trades` 時先找到
# backend/test_trades.py，整包雲端 suite 就永遠跑不到 cloud/test_trades.py。
# cwd（cloud/）仍在 path 最前，測試模組名稱不會被 backend 蓋掉；
# portfolio / fees / brokers 只在 backend/，append 一樣找得到。
if str(_BACKEND) not in sys.path:
    sys.path.append(str(_BACKEND))

OWNER_EMAIL = "owner@example.com"
AGENT_TOKEN = "test-agent-token-not-used-in-production"
AGENT_HEADERS = {"Authorization": f"Bearer {AGENT_TOKEN}"}


def with_import_version(client, payload):
    """一般匯入 fixture 帶上剛讀到的版本；衝突測試則明確送舊版。"""
    version = client.get("/api/agent/export", headers=AGENT_HEADERS).json()["version"]
    return {**payload, "version": version}

_TMP = tempfile.mkdtemp()

os.environ.update(
    ALLOWED_EMAIL=OWNER_EMAIL,
    GOOGLE_CLIENT_ID="test-client-id",
    GOOGLE_CLIENT_SECRET="test-client-secret",
    SESSION_SECRET="test-session-secret-not-used-in-production",
    AGENT_TOKEN_HASH=hashlib.sha256(AGENT_TOKEN.encode()).hexdigest(),
    BASE_URL="http://127.0.0.1:8080",
    DATABASE_URL="sqlite+aiosqlite:///" + str(Path(_TMP) / "test.db"),
    DEV="true",
    OPENAI_API_KEY="test-openai-key",
)


_loop = None


def run(coro):
    """在測試裡直接跑 async 查詢。

    自己養一個 loop 而不是 `asyncio.get_event_loop()` —— 後者在沒有現存 loop
    時會噴 DeprecationWarning，3.14 起直接變成錯誤。同一個 loop 重複使用也是
    必要的：AsyncEngine 的連線綁在建立它的 loop 上，每次換 loop 會出事。
    """
    global _loop
    import asyncio

    if _loop is None:
        _loop = asyncio.new_event_loop()
        asyncio.set_event_loop(_loop)
    return _loop.run_until_complete(coro)


def reset_db() -> None:
    """每個測試都從空的資料庫開始。

    SQLite 是同一個檔案、`create_all` 又不會清資料，不重建的話前一個測試寫進
    去的東西會被下一個看到 —— 症狀是斷言數量的測試莫名變成「22 != 1」，而且
    測試的執行順序一改就換一個地方紅。

    要在 `TestClient.__enter__()`（跑 lifespan、建表）之後呼叫。
    """
    from app import db
    from app.models import Base

    async def _go() -> None:
        async with db.engine().begin() as conn:
            await conn.run_sync(Base.metadata.drop_all)
            await conn.run_sync(Base.metadata.create_all)

    run(_go())


class FakeGoogle:
    """假的 authlib client：直接回傳我們指定的 userinfo。

    我們要驗的是白名單與 session 的行為，不是 Google 自己的 OAuth 實作。
    """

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
    from app import auth

    auth._oauth = FakeOAuth(FakeGoogle(userinfo, error))


def forget_google() -> None:
    from app import auth

    auth._oauth = None


OWNER = {"email": OWNER_EMAIL, "email_verified": True, "name": "Owner"}
STRANGER = {"email": "someone.else@example.com", "email_verified": True, "name": "Stranger"}
