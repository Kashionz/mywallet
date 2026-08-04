"""資料庫連線。

Postgres 是正式環境；SQLite 只給沙盒／單元測試用，靠 models.py 的 JSON variant
支援。兩邊共用同一份 SQLAlchemy 模型，schema 不會分岔。
"""

from __future__ import annotations

from collections.abc import AsyncIterator

from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession, async_sessionmaker, create_async_engine

from .config import get_settings
from .models import Base

_engine: AsyncEngine | None = None
_session_factory: async_sessionmaker[AsyncSession] | None = None


def engine() -> AsyncEngine:
    global _engine
    if _engine is None:
        url = get_settings().normalized_database_url
        if not url:
            raise RuntimeError("DATABASE_URL 未設定")

        # SQLite 用 NullPool，給它連線池參數會直接 TypeError
        opts: dict[str, object] = {"echo": False}
        if not url.startswith("sqlite"):
            # 單人使用，連線數壓低就好；Fly.io 的 Postgres 上限不高
            opts.update(pool_size=5, max_overflow=5, pool_pre_ping=True)

        _engine = create_async_engine(url, **opts)
    return _engine


def session_factory() -> async_sessionmaker[AsyncSession]:
    global _session_factory
    if _session_factory is None:
        _session_factory = async_sessionmaker(engine(), expire_on_commit=False)
    return _session_factory


async def get_session() -> AsyncIterator[AsyncSession]:
    """FastAPI 的 dependency。"""
    async with session_factory()() as session:
        yield session


def _ensure_trade_cash_id(sync_conn) -> None:
    """既有 DB 的 trade 表補 `cash_id` 欄。

    `create_all` 不會 ALTER 已存在的表；正式 Postgres 與測試 SQLite 都走這條。
    """
    from sqlalchemy import inspect, text

    insp = inspect(sync_conn)
    if "trade" not in insp.get_table_names():
        return
    cols = {c["name"] for c in insp.get_columns("trade")}
    if "cash_id" in cols:
        return
    # SQLite / Postgres 都接受這個語法
    sync_conn.execute(text("ALTER TABLE trade ADD COLUMN cash_id TEXT DEFAULT ''"))


def _ensure_liability_due_ack_date(sync_conn) -> None:
    """既有 DB 的 liability 表補 `due_ack_date`（待繳「忽略本期」）。

    `create_all` 不會 ALTER 已存在的表。表尚不存在時交給 create_all 建完整 schema。
    """
    from sqlalchemy import inspect, text

    insp = inspect(sync_conn)
    if "liability" not in insp.get_table_names():
        return
    cols = {c["name"] for c in insp.get_columns("liability")}
    if "due_ack_date" in cols:
        return
    sync_conn.execute(text("ALTER TABLE liability ADD COLUMN due_ack_date TEXT DEFAULT ''"))


def _ensure_liability_term_months(sync_conn) -> None:
    """既有 DB 的 liability 表補 `term_months`（剩餘期數，本息攤還用）。"""
    from sqlalchemy import inspect, text

    insp = inspect(sync_conn)
    if "liability" not in insp.get_table_names():
        return
    cols = {c["name"] for c in insp.get_columns("liability")}
    if "term_months" in cols:
        return
    sync_conn.execute(text("ALTER TABLE liability ADD COLUMN term_months INTEGER DEFAULT 0"))


async def create_all() -> None:
    """建表。

    單人自用的規模用 `create_all` 就夠了，不引進 Alembic —— 多一套遷移工具
    要維護，而這個 schema 不會頻繁變動。補欄位用 `_ensure_*` 手寫 ALTER。
    """
    async with engine().begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
        await conn.run_sync(_ensure_trade_cash_id)
        await conn.run_sync(_ensure_liability_due_ack_date)
        await conn.run_sync(_ensure_liability_term_months)


async def dispose() -> None:
    global _engine, _session_factory
    if _engine is not None:
        await _engine.dispose()
    _engine = None
    _session_factory = None
