"""bot 工具測試的共用工具：建表、簽 token、直接呼叫 handler。

工具模組的測試不經過傳輸層與 dispatcher，直接拿 `TOOLS[name].handler` 來跑，
所以不依賴 `bot_app.py`。import 這個檔案之前要先 import `_testenv`。
"""

from __future__ import annotations

from typing import Any

from _testenv import OWNER_EMAIL, run

from app import auth, bot_store, db
from app.bot_registry import TOOLS, BotContext
from app.models import Base


def fresh_db() -> None:
    """每個測試都從空的資料庫開始（不需要 TestClient 的 lifespan）。"""

    async def _go() -> None:
        async with db.engine().begin() as conn:
            await conn.run_sync(Base.metadata.drop_all)
            await conn.run_sync(Base.metadata.create_all)

    run(_go())


def issue(label: str = "grok", scopes: tuple[str, ...] = bot_store.SCOPES) -> tuple[str, str, int]:
    """簽一把 token，回傳 (明文, token_id, user_id)。"""

    async def _go() -> tuple[str, str, int]:
        async with db.session_factory()() as session:
            user = await auth.get_or_create_user(session, OWNER_EMAIL)
            raw, row = await bot_store.issue_token(session, user.id, label, scopes)
            await session.commit()
            return raw, row.id, user.id

    return run(_go())


def call(
    name: str,
    args: dict[str, Any] | None = None,
    *,
    token_id: str,
    user_id: int,
    scopes: tuple[str, ...] = bot_store.SCOPES,
) -> dict[str, Any]:
    """跑一個工具的 handler，並比照 dispatcher 把它建立的紀錄登記成這把 token 的。

    **不做** scope 檢查、限流與冪等 —— 那些是 dispatcher 的事，在
    `test_bot_app.py` 驗。
    """

    async def _go() -> dict[str, Any]:
        async with db.session_factory()() as session:
            ctx = BotContext(
                session=session, user_id=user_id, token_id=token_id, scopes=frozenset(scopes)
            )
            result = await TOOLS[name].handler(ctx, dict(args or {}))
            for kind, record_id in ctx.created:
                await bot_store.mark_owned(session, token_id, kind, record_id)
            await session.commit()
            return result

    return run(_go())
