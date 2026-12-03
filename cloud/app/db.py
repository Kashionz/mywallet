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
            # 單人使用，連線數壓低就好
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


# 後來才加上去的欄位：(表, 欄, 型別與預設)。
#
# `create_all` 只會建**還不存在**的表，永遠不會 ALTER 已存在的表 —— 所以每次
# 在 models.py 加一個欄位，這裡就要補一行，否則正式 Postgres 上那一欄不存在，
# 第一個 SELECT 就 `UndefinedColumn`（而 SQLite 的測試因為每次都重建，全綠）。
#
# **這張表就是遷移紀錄。** 不引進 Alembic 是刻意的（單人自用、schema 不常動，
# 多一套工具要維護）；代價就是這裡要手動維護，所以刻意做成一眼看得完的清單，
# 而不是四個長得一樣的函式。
#
# DDL 片段是寫死的常數，不接受任何外部輸入 —— 這裡的 f-string 不是注入面。
# 語法要同時吃 SQLite 與 Postgres（`NUMERIC(18,4)` / `TEXT` / `INTEGER` 都可以）。
_ADDED_COLUMNS: tuple[tuple[str, str, str], ...] = (
    ("trade", "cash_id", "TEXT DEFAULT ''"),
    # 定期定額（費率依券商）。舊列都不是定期定額
    ("trade", "dca", "BOOLEAN NOT NULL DEFAULT FALSE"),
    ("lot", "dca", "BOOLEAN NOT NULL DEFAULT FALSE"),
    ("liability", "due_ack_date", "TEXT DEFAULT ''"),
    ("liability", "term_months", "INTEGER DEFAULT 0"),
    # 走勢圖的負債／淨資產。**刻意沒有 DEFAULT 0** —— 舊的每一天本來就沒有
    # 這個資訊，補 0 會讓走勢圖畫出一段「負債從無到有」的假斜坡。
    ("history_point", "liabilities", "NUMERIC(18,4)"),
    ("history_point", "net_worth", "NUMERIC(18,4)"),
    # 單筆收入。舊列補成 expense，不能是 NULL：NULL 被讀成支出沒差，但
    # 之後若有人把「沒寫」和「寫了支出」分成兩種就分不出來。
    ("expense", "kind", "TEXT NOT NULL DEFAULT 'expense'"),
)


# 後來才加寬精度的欄位：(表, 欄, 目標小數位數, 型別)。
#
# 跟 `_ADDED_COLUMNS` 同理，`create_all` 不會改既有欄位的型別。只在 Postgres
# 執行：SQLite 不強制 NUMERIC 的精度（捨入發生在 SQLAlchemy 依模型讀值時），
# 改 models.py 就生效，而且 SQLite 也不支援 ALTER COLUMN TYPE。
# 只能加寬（整數位數不減），不能縮，否則既有資料會被截掉。
_WIDENED_COLUMNS: tuple[tuple[str, str, int, str], ...] = (
    ("lot", "shares", 8, "NUMERIC(22,8)"),
)


def _ensure_columns(sync_conn) -> None:
    """把 `_ADDED_COLUMNS` 裡缺的欄位補上。重跑是冪等的。"""
    from sqlalchemy import inspect, text

    insp = inspect(sync_conn)
    tables = set(insp.get_table_names())

    for table, column, ddl in _ADDED_COLUMNS:
        # 表還不存在代表 create_all 剛剛就會建出完整 schema，不需要 ALTER
        if table not in tables:
            continue
        if column in {c["name"] for c in insp.get_columns(table)}:
            continue
        sync_conn.execute(text(f"ALTER TABLE {table} ADD COLUMN {column} {ddl}"))


def _widen_columns(sync_conn) -> None:
    """把 `_WIDENED_COLUMNS` 裡精度不足的欄位加寬。重跑是冪等的。"""
    if sync_conn.dialect.name != "postgresql":
        return
    from sqlalchemy import inspect, text

    insp = inspect(sync_conn)
    tables = set(insp.get_table_names())

    for table, column, scale, ddl in _WIDENED_COLUMNS:
        if table not in tables:
            continue
        found = next((c for c in insp.get_columns(table) if c["name"] == column), None)
        if found is None or getattr(found["type"], "scale", None) == scale:
            continue
        sync_conn.execute(text(f"ALTER TABLE {table} ALTER COLUMN {column} TYPE {ddl}"))


_ADDED_INDEXES: tuple[tuple[str, str, str], ...] = (
    ("ix_cash_account_user_id", "cash_account", "user_id"),
    ("ix_mobile_auth_code_expires_at", "mobile_auth_code", "expires_at"),
    ("ix_job_user_status_created", "job", "user_id, status, created_at"),
)


def _ensure_indexes(sync_conn) -> None:
    """為既有資料庫補齊新增的效能索引（冪等，SQLite 與 Postgres 皆支援）。"""
    from sqlalchemy import inspect, text

    tables = set(inspect(sync_conn).get_table_names())
    for index_name, table, cols in _ADDED_INDEXES:
        if table not in tables:
            continue
        sync_conn.execute(text(f"CREATE INDEX IF NOT EXISTS {index_name} ON {table} ({cols})"))


async def create_all() -> None:
    """建表。

    單人自用的規模用 `create_all` 就夠了，不引進 Alembic —— 多一套遷移工具
    要維護，而這個 schema 不會頻繁變動。補欄位見 `_ADDED_COLUMNS`，加寬精度見
    `_WIDENED_COLUMNS`，補索引見 `_ADDED_INDEXES`。
    """
    async with engine().begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
        await conn.run_sync(_ensure_columns)
        await conn.run_sync(_widen_columns)
        await conn.run_sync(_ensure_indexes)


async def dispose() -> None:
    global _engine, _session_factory
    if _engine is not None:
        await _engine.dispose()
    _engine = None
    _session_factory = None
