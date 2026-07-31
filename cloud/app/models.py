"""資料模型。

欄位名稱刻意對齊本機的 `portfolio.normalize_stock()` / `normalize_cash()` 與
`history.FIELDS`，第二階段的遷移腳本才單純。對外的 API 仍用 camelCase，
前端的 types.ts 不用改。

JSONB 只有 Postgres 有，開發時想用 SQLite 就靠 variant 退回一般 JSON。
"""

from __future__ import annotations

from datetime import date, datetime

import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column, relationship

JSONType = JSONB().with_variant(sa.JSON(), "sqlite")

# SQLite 只會對 `INTEGER PRIMARY KEY` 自動編號，BIGINT 不吃 —— 開發／測試
# 跑 SQLite 時會直接 NOT NULL constraint failed。正式環境仍然是 bigint。
BigInt = sa.BigInteger().with_variant(sa.Integer(), "sqlite")


class Base(DeclarativeBase):
    pass


class User(Base):
    """能登入的人。實務上只會有一列 —— 白名單只放一個 email。

    還是留 user 維度，之後真的要多帳號時不用動結構。
    """

    __tablename__ = "app_user"

    id: Mapped[int] = mapped_column(BigInt, primary_key=True, autoincrement=True)
    email: Mapped[str] = mapped_column(sa.Text, unique=True, nullable=False)
    name: Mapped[str] = mapped_column(sa.Text, nullable=False, default="")
    picture: Mapped[str] = mapped_column(sa.Text, nullable=False, default="")
    created_at: Mapped[datetime] = mapped_column(
        sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()
    )
    last_login_at: Mapped[datetime | None] = mapped_column(sa.DateTime(timezone=True))


class Portfolio(Base):
    """每個使用者一列，放整份持倉的目標比例與版本號。

    `version` 是樂觀鎖：任何寫入都要帶上讀到的版本，不符就回 409。
    這個專案被靜默覆蓋咬過一次（009816 從 7000 股變 335 股），
    兩台裝置同時編輯時不能再走「後寫的贏」。
    """

    __tablename__ = "portfolio"

    user_id: Mapped[int] = mapped_column(
        BigInt, sa.ForeignKey("app_user.id", ondelete="CASCADE"), primary_key=True
    )
    targets: Mapped[dict] = mapped_column(
        JSONType, nullable=False, default=lambda: {"stock": 0, "cash": 0}
    )
    version: Mapped[int] = mapped_column(BigInt, nullable=False, default=1)
    updated_at: Mapped[datetime] = mapped_column(
        sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()
    )


class Stock(Base):
    __tablename__ = "stock"

    # 沿用本機既有的 stk-xxxx，遷移時不用重編
    id: Mapped[str] = mapped_column(sa.Text, primary_key=True)
    user_id: Mapped[int] = mapped_column(
        BigInt, sa.ForeignKey("app_user.id", ondelete="CASCADE"), nullable=False
    )
    symbol: Mapped[str] = mapped_column(sa.Text, nullable=False)
    name: Mapped[str] = mapped_column(sa.Text, nullable=False, default="")
    market: Mapped[str] = mapped_column(sa.Text, nullable=False, default="TSE")
    dividends: Mapped[float] = mapped_column(sa.Numeric(18, 4), nullable=False, default=0)
    sort_order: Mapped[int] = mapped_column(sa.Integer, nullable=False, default=0)

    lots: Mapped[list["Lot"]] = relationship(
        back_populates="stock", cascade="all, delete-orphan", order_by="Lot.id"
    )

    __table_args__ = (sa.UniqueConstraint("user_id", "symbol", name="uq_stock_user_symbol"),)


class Lot(Base):
    """一批持股。`broker` 是整個多券商設計的支點 —— 空字串代表未指定，
    同步時會被保護不動（見本機 sync.py）。"""

    __tablename__ = "lot"

    id: Mapped[str] = mapped_column(sa.Text, primary_key=True)
    stock_id: Mapped[str] = mapped_column(
        sa.Text, sa.ForeignKey("stock.id", ondelete="CASCADE"), nullable=False, index=True
    )
    shares: Mapped[float] = mapped_column(sa.Numeric(18, 4), nullable=False)
    cost: Mapped[float] = mapped_column(sa.Numeric(18, 4), nullable=False)
    broker: Mapped[str] = mapped_column(sa.Text, nullable=False, default="")
    note: Mapped[str] = mapped_column(sa.Text, nullable=False, default="")

    stock: Mapped[Stock] = relationship(back_populates="lots")


class CashAccount(Base):
    __tablename__ = "cash_account"

    id: Mapped[str] = mapped_column(sa.Text, primary_key=True)
    user_id: Mapped[int] = mapped_column(
        BigInt, sa.ForeignKey("app_user.id", ondelete="CASCADE"), nullable=False
    )
    institution: Mapped[str] = mapped_column(sa.Text, nullable=False, default="")
    currency: Mapped[str] = mapped_column(sa.Text, nullable=False, default="TWD")
    amount: Mapped[float] = mapped_column(sa.Numeric(18, 4), nullable=False, default=0)
    note: Mapped[str] = mapped_column(sa.Text, nullable=False, default="")


class HistoryPoint(Base):
    """每日淨值。同一天只留最後一筆，與本機 history.py 現行行為一致。

    本機沒開機的日子不會有資料點 —— 走勢圖直接斷開，不補值也不內插。
    """

    __tablename__ = "history_point"

    user_id: Mapped[int] = mapped_column(
        BigInt, sa.ForeignKey("app_user.id", ondelete="CASCADE"), primary_key=True
    )
    date: Mapped[date] = mapped_column(sa.Date, primary_key=True)
    ts: Mapped[datetime | None] = mapped_column(sa.DateTime(timezone=True))
    source: Mapped[str] = mapped_column(sa.Text, nullable=False, default="")
    total: Mapped[float | None] = mapped_column(sa.Numeric(18, 4))
    stock_market_value: Mapped[float | None] = mapped_column(sa.Numeric(18, 4))
    stock_cost_value: Mapped[float | None] = mapped_column(sa.Numeric(18, 4))
    cash_twd: Mapped[float | None] = mapped_column(sa.Numeric(18, 4))
    unrealized: Mapped[float | None] = mapped_column(sa.Numeric(18, 4))
    net_unrealized: Mapped[float | None] = mapped_column(sa.Numeric(18, 4))
    dividends: Mapped[float | None] = mapped_column(sa.Numeric(18, 4))


class Job(Base):
    """券商同步的指令佇列。

    遠端瀏覽器不能直接連券商（憑證只在本機），所以改成下指令：遠端建立 job，
    本機 agent 長輪詢領取、用本地憑證執行、把結果寫回來。
    """

    __tablename__ = "job"

    id: Mapped[str] = mapped_column(sa.Text, primary_key=True)
    user_id: Mapped[int] = mapped_column(
        BigInt, sa.ForeignKey("app_user.id", ondelete="CASCADE"), nullable=False
    )
    kind: Mapped[str] = mapped_column(sa.Text, nullable=False)
    payload: Mapped[dict] = mapped_column(JSONType, nullable=False, default=dict)
    status: Mapped[str] = mapped_column(sa.Text, nullable=False, default="pending", index=True)
    result: Mapped[dict | None] = mapped_column(JSONType)
    error: Mapped[str] = mapped_column(sa.Text, nullable=False, default="")
    created_at: Mapped[datetime] = mapped_column(
        sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()
    )
    started_at: Mapped[datetime | None] = mapped_column(sa.DateTime(timezone=True))
    finished_at: Mapped[datetime | None] = mapped_column(sa.DateTime(timezone=True))
