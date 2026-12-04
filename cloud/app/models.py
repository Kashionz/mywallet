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


class SessionToken(Base):
    """Mobile / 原生殼用的 opaque bearer。

    明文只透過 HTTPS 的 PKCE 兌換回應交給 App；表裡只存 sha256。
    與 agent token（環境變數 AGENT_TOKEN_HASH）完全分開 —— agent 不能當使用者 session。
    """

    __tablename__ = "session_token"

    id: Mapped[str] = mapped_column(sa.Text, primary_key=True)
    user_id: Mapped[int] = mapped_column(
        BigInt, sa.ForeignKey("app_user.id", ondelete="CASCADE"), nullable=False, index=True
    )
    token_hash: Mapped[str] = mapped_column(sa.Text, unique=True, nullable=False)
    expires_at: Mapped[datetime] = mapped_column(sa.DateTime(timezone=True), nullable=False)
    revoked_at: Mapped[datetime | None] = mapped_column(sa.DateTime(timezone=True))
    created_at: Mapped[datetime] = mapped_column(
        sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()
    )
    label: Mapped[str] = mapped_column(sa.Text, nullable=False, default="mobile")


class MobileAuthCode(Base):
    """短效一次性登入碼；只有持有 App 端 PKCE verifier 才能兌換。"""

    __tablename__ = "mobile_auth_code"
    code_hash: Mapped[str] = mapped_column(sa.Text, primary_key=True)
    user_id: Mapped[int] = mapped_column(
        BigInt, sa.ForeignKey("app_user.id", ondelete="CASCADE"), nullable=False
    )
    challenge: Mapped[str] = mapped_column(sa.Text, nullable=False)
    state_hash: Mapped[str] = mapped_column(sa.Text, nullable=False)
    expires_at: Mapped[datetime] = mapped_column(
        sa.DateTime(timezone=True), nullable=False, index=True
    )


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
        BigInt, sa.ForeignKey("app_user.id", ondelete="CASCADE"), nullable=False, index=True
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
    # 加密貨幣數量到小數八位（幣安 0.03575421 BTC）；四位會被捨入成 0.0358。
    # 既有表靠 db.py 的 `_WIDENED_COLUMNS` 加寬。
    shares: Mapped[float] = mapped_column(sa.Numeric(22, 8), nullable=False)
    cost: Mapped[float] = mapped_column(sa.Numeric(18, 4), nullable=False)
    broker: Mapped[str] = mapped_column(sa.Text, nullable=False, default="")
    note: Mapped[str] = mapped_column(sa.Text, nullable=False, default="")
    # 定期定額買進的批次（美股的買進手續費照定期定額費率）。既有表靠 db.py 的
    # `_ADDED_COLUMNS` 補欄位
    dca: Mapped[bool] = mapped_column(sa.Boolean, nullable=False, default=False)

    stock: Mapped[Stock] = relationship(back_populates="lots")


class CashAccount(Base):
    __tablename__ = "cash_account"

    id: Mapped[str] = mapped_column(sa.Text, primary_key=True)
    user_id: Mapped[int] = mapped_column(
        BigInt, sa.ForeignKey("app_user.id", ondelete="CASCADE"), nullable=False, index=True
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
    # **這個日期一律由本機決定，雲端不得自算。**
    #
    # 本機 history.record() 寫的是 date.today()，也就是台灣時間；這個容器與
    # Postgres 都是 UTC，快 8 小時。若雲端從 ts 反推日期或用 now() 補預設值，
    # 每天早上 08:00 之前寫進來的那筆就會被歸到前一天，**蓋掉前一天已經收盤
    # 的正確淨值**，而且救不回來（本機 jsonl 還是對的，兩邊從此永久不一致）。
    #
    # 這個錯只在早上 08:00 前發生，測試大概率遇不到，上線幾週後才會被發現。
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

    # 負債與淨資產。**可為 NULL，而且 NULL ≠ 0** —— 這兩欄是後來加的，
    # 之前的每一天都沒有值。讀取端把 NULL 當 0 會在走勢圖上畫出一段
    # 「負債從無到有」的假斜坡。`total` 不含負債；net_worth = total − liabilities。
    liabilities: Mapped[float | None] = mapped_column(sa.Numeric(18, 4))
    net_worth: Mapped[float | None] = mapped_column(sa.Numeric(18, 4))


class MarketState(Base):
    """agent 推上來的行情快照。每個使用者一列，整批替換。

    刻意用單列 JSONB 而不是 quote 表：報價永遠是整批推、整批換，從來不會單獨
    查一檔，拆成一列一檔只是多一次 join。

    `envelope` 放的是本機 `_snapshot()` 在 `compute()` 輸出之外疊上去的區塊
    （`fx` / `fees` / `connection` / `refreshSeconds` / `sparklines`，清單在本機
    `cloud_agent.ENVELOPE_KEYS`），**原樣搬、不拆欄**。

    拆成欄位的話這輪會漏掉 `fx.source` 與 `refreshSeconds`，而且下次本機在
    `_snapshot()` 多疊一個 key 時還是會漏 —— 症狀是遠端某個畫面空白，沒有任何
    測試會擋。原樣搬讓「本機疊什麼、雲端就有什麼」變成結構保證，不是紀律問題。

    雲端只需要理解其中兩處：`envelope["fx"]["rates"]` 與 `envelope["fees"]`，
    因為 `compute()` 要吃它們。
    """

    __tablename__ = "market_state"

    user_id: Mapped[int] = mapped_column(
        BigInt, sa.ForeignKey("app_user.id", ondelete="CASCADE"), primary_key=True
    )
    quotes: Mapped[dict] = mapped_column(JSONType, nullable=False, default=dict)
    envelope: Mapped[dict] = mapped_column(JSONType, nullable=False, default=dict)

    # 這批報價的時間。跟 date 一樣由本機決定，agent 送帶時區的 ISO 字串或
    # epoch 秒數 —— 送不帶時區的字串會被當成 UTC，顯示出來早 8 小時。
    ts: Mapped[datetime | None] = mapped_column(sa.DateTime(timezone=True))

    # 心跳：agent 最後一次出現。這是「本機還活著嗎」的唯一依據，跟報價多舊
    # 是兩件不同的事 —— 收盤後報價停在 13:30 但心跳還在跳，那是正常的。
    agent_seen_at: Mapped[datetime | None] = mapped_column(sa.DateTime(timezone=True))


class Job(Base):
    """券商同步的指令佇列。

    遠端瀏覽器不能直接連券商（憑證只在本機），所以改成下指令：遠端建立 job，
    本機 agent 長輪詢領取、用本地憑證執行、把結果寫回來。
    """

    __tablename__ = "job"
    __table_args__ = (
        sa.Index("ix_job_user_status_created", "user_id", "status", "created_at"),
    )

    id: Mapped[str] = mapped_column(sa.Text, primary_key=True)
    user_id: Mapped[int] = mapped_column(
        BigInt, sa.ForeignKey("app_user.id", ondelete="CASCADE"), nullable=False, index=True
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


class Trade(Base):
    """一筆已記錄的交易。對齊本機 `trades.jsonl` 一列。

    API 層 camelCase（見 `trade_store.trade_to_dict`），資料表 snake_case。
    `stock_id` / `lot_id` 只是記錄當下的指向，之後 lot 可能被收合 —— 僅稽核，
    不是 FK（lot 刪掉時 trade 還要在）。
    `cost_basis` / `realized` 只有賣出才有值，是**記錄當下**那批的成本，之後不重算。
    """

    __tablename__ = "trade"

    id: Mapped[str] = mapped_column(sa.Text, primary_key=True)
    user_id: Mapped[int] = mapped_column(
        BigInt, sa.ForeignKey("app_user.id", ondelete="CASCADE"), nullable=False, index=True
    )
    ts: Mapped[datetime] = mapped_column(sa.DateTime(timezone=True), nullable=False)
    # 交易日由客戶端／本機傳入，雲端不用 date.today() 猜（容器是 UTC）
    date: Mapped[date] = mapped_column(sa.Date, nullable=False)
    side: Mapped[str] = mapped_column(sa.Text, nullable=False)
    symbol: Mapped[str] = mapped_column(sa.Text, nullable=False)
    name: Mapped[str] = mapped_column(sa.Text, nullable=False, default="")
    shares: Mapped[float] = mapped_column(sa.Numeric(18, 4), nullable=False)
    price: Mapped[float] = mapped_column(sa.Numeric(18, 4), nullable=False)
    amount: Mapped[float] = mapped_column(sa.Numeric(18, 4), nullable=False)
    fee: Mapped[float] = mapped_column(sa.Numeric(18, 4), nullable=False, default=0)
    tax: Mapped[float] = mapped_column(sa.Numeric(18, 4), nullable=False, default=0)
    net: Mapped[float] = mapped_column(sa.Numeric(18, 4), nullable=False)
    broker: Mapped[str] = mapped_column(sa.Text, nullable=False, default="")
    note: Mapped[str] = mapped_column(sa.Text, nullable=False, default="")
    stock_id: Mapped[str] = mapped_column(sa.Text, nullable=False, default="")
    lot_id: Mapped[str] = mapped_column(sa.Text, nullable=False, default="")
    # 可選：記帳時有連動加減的台幣現金帳戶 id（空字串 = 當下沒調現金）
    cash_id: Mapped[str] = mapped_column(sa.Text, nullable=False, default="")
    # 定期定額買進（手續費照券商的定期定額費率算）
    dca: Mapped[bool] = mapped_column(sa.Boolean, nullable=False, default=False)
    cost_basis: Mapped[float | None] = mapped_column(sa.Numeric(18, 4))
    realized: Mapped[float | None] = mapped_column(sa.Numeric(18, 4))

    __table_args__ = (
        sa.Index("ix_trade_user_date", "user_id", "date"),
        sa.Index("ix_trade_user_symbol", "user_id", "symbol"),
    )


class BrokerDeal(Base):
    """從本機永豐 SDK 匯入的成交；與會改持股的 Trade 記帳分開。"""

    __tablename__ = "broker_deal"

    id: Mapped[str] = mapped_column(sa.Text, primary_key=True)
    user_id: Mapped[int] = mapped_column(
        BigInt, sa.ForeignKey("app_user.id", ondelete="CASCADE"), nullable=False, index=True
    )
    ts: Mapped[datetime] = mapped_column(sa.DateTime(timezone=True), nullable=False)
    date: Mapped[date] = mapped_column(sa.Date, nullable=False)
    payload: Mapped[dict] = mapped_column(JSONType, nullable=False)


class Expense(Base):
    """單筆收支流水帳；不連動 portfolio、現金或負債。

    `kind` 缺省是 expense。income 是單筆收入（例如賣掉物品），金額仍存正數。
    """

    __tablename__ = "expense"

    id: Mapped[str] = mapped_column(sa.Text, primary_key=True)
    user_id: Mapped[int] = mapped_column(
        BigInt, sa.ForeignKey("app_user.id", ondelete="CASCADE"), nullable=False, index=True
    )
    ts: Mapped[datetime] = mapped_column(sa.DateTime(timezone=True), nullable=False)
    date: Mapped[date] = mapped_column(sa.Date, nullable=False)
    title: Mapped[str] = mapped_column(sa.Text, nullable=False)
    category: Mapped[str] = mapped_column(sa.Text, nullable=False, default="其他")
    merchant: Mapped[str] = mapped_column(sa.Text, nullable=False, default="")
    currency: Mapped[str] = mapped_column(sa.Text, nullable=False, default="TWD")
    amount: Mapped[float] = mapped_column(sa.Numeric(18, 4), nullable=False)
    note: Mapped[str] = mapped_column(sa.Text, nullable=False, default="")
    kind: Mapped[str] = mapped_column(sa.Text, nullable=False, default="expense")

    __table_args__ = (
        sa.Index("ix_expense_user_date", "user_id", "date"),
        sa.Index("ix_expense_user_category", "user_id", "category"),
    )


class ExpenseCategoryConfig(Base):
    """使用者可管理的消費分類；獨立於既有消費列。"""

    __tablename__ = "expense_category_config"

    user_id: Mapped[int] = mapped_column(
        BigInt, sa.ForeignKey("app_user.id", ondelete="CASCADE"), primary_key=True
    )
    categories: Mapped[list] = mapped_column(JSONType, nullable=False, default=list)


class UserProfile(Base):
    """使用者自訂的顯示名稱與頭像（data URL）。

    **不放在 `User.name` / `User.picture`** —— 那兩欄每次 Google 登入都會被蓋回
    Google 帳號的值。從沒設定過就沒有這一列（`updated_at` 也就是 null）。
    """

    __tablename__ = "user_profile"

    user_id: Mapped[int] = mapped_column(
        BigInt, sa.ForeignKey("app_user.id", ondelete="CASCADE"), primary_key=True
    )
    display_name: Mapped[str] = mapped_column(sa.Text, nullable=False, default="")
    avatar: Mapped[str] = mapped_column(sa.Text, nullable=False, default="")
    updated_at: Mapped[datetime | None] = mapped_column(
        sa.DateTime(timezone=True), nullable=True
    )


class RecurringIncome(Base):
    """固定收入規則；不連動現金或 portfolio。"""

    __tablename__ = "recurring_income"
    id: Mapped[str] = mapped_column(sa.Text, primary_key=True)
    user_id: Mapped[int] = mapped_column(BigInt, sa.ForeignKey("app_user.id", ondelete="CASCADE"), nullable=False, index=True)
    ts: Mapped[datetime] = mapped_column(sa.DateTime(timezone=True), nullable=False)
    name: Mapped[str] = mapped_column(sa.Text, nullable=False)
    category: Mapped[str] = mapped_column(sa.Text, nullable=False, default="其他")
    currency: Mapped[str] = mapped_column(sa.Text, nullable=False, default="TWD")
    expected_amount: Mapped[float] = mapped_column(sa.Numeric(18, 4), nullable=False)
    day_of_month: Mapped[int] = mapped_column(sa.Integer, nullable=False)
    start_month: Mapped[str] = mapped_column(sa.Text, nullable=False)
    end_month: Mapped[str] = mapped_column(sa.Text, nullable=False, default="")
    active: Mapped[bool] = mapped_column(sa.Boolean, nullable=False, default=True)
    note: Mapped[str] = mapped_column(sa.Text, nullable=False, default="")

    __table_args__ = (sa.Index("ix_recurring_income_user_active", "user_id", "active"),)


class IncomeOccurrence(Base):
    """某個固定收入月份已收到或略過；保存規則快照。"""

    __tablename__ = "income_occurrence"
    id: Mapped[str] = mapped_column(sa.Text, primary_key=True)
    user_id: Mapped[int] = mapped_column(BigInt, sa.ForeignKey("app_user.id", ondelete="CASCADE"), nullable=False, index=True)
    recurring_income_id: Mapped[str] = mapped_column(sa.Text, nullable=False)
    ts: Mapped[datetime] = mapped_column(sa.DateTime(timezone=True), nullable=False)
    period: Mapped[str] = mapped_column(sa.Text, nullable=False)
    status: Mapped[str] = mapped_column(sa.Text, nullable=False)
    received_date: Mapped[date | None] = mapped_column(sa.Date)
    amount: Mapped[float] = mapped_column(sa.Numeric(18, 4), nullable=False, default=0)
    source_name: Mapped[str] = mapped_column(sa.Text, nullable=False)
    category: Mapped[str] = mapped_column(sa.Text, nullable=False, default="其他")
    currency: Mapped[str] = mapped_column(sa.Text, nullable=False, default="TWD")
    note: Mapped[str] = mapped_column(sa.Text, nullable=False, default="")

    __table_args__ = (
        sa.UniqueConstraint("user_id", "recurring_income_id", "period", name="uq_income_occurrence_user_rule_period"),
        sa.Index("ix_income_occurrence_user_period", "user_id", "period"),
    )


class RecurringExpense(Base):
    """固定支出規則；不連動現金或 portfolio。"""

    __tablename__ = "recurring_expense"
    id: Mapped[str] = mapped_column(sa.Text, primary_key=True)
    user_id: Mapped[int] = mapped_column(BigInt, sa.ForeignKey("app_user.id", ondelete="CASCADE"), nullable=False, index=True)
    ts: Mapped[datetime] = mapped_column(sa.DateTime(timezone=True), nullable=False)
    name: Mapped[str] = mapped_column(sa.Text, nullable=False)
    category: Mapped[str] = mapped_column(sa.Text, nullable=False, default="其他")
    merchant: Mapped[str] = mapped_column(sa.Text, nullable=False, default="")
    currency: Mapped[str] = mapped_column(sa.Text, nullable=False, default="TWD")
    expected_amount: Mapped[float] = mapped_column(sa.Numeric(18, 4), nullable=False)
    day_of_month: Mapped[int] = mapped_column(sa.Integer, nullable=False)
    start_month: Mapped[str] = mapped_column(sa.Text, nullable=False)
    end_month: Mapped[str] = mapped_column(sa.Text, nullable=False, default="")
    active: Mapped[bool] = mapped_column(sa.Boolean, nullable=False, default=True)
    note: Mapped[str] = mapped_column(sa.Text, nullable=False, default="")

    __table_args__ = (sa.Index("ix_recurring_expense_user_active", "user_id", "active"),)


class ExpenseOccurrence(Base):
    """某個固定支出月份已支付或略過；保存規則快照。"""

    __tablename__ = "expense_occurrence"
    id: Mapped[str] = mapped_column(sa.Text, primary_key=True)
    user_id: Mapped[int] = mapped_column(BigInt, sa.ForeignKey("app_user.id", ondelete="CASCADE"), nullable=False, index=True)
    recurring_expense_id: Mapped[str] = mapped_column(sa.Text, nullable=False)
    ts: Mapped[datetime] = mapped_column(sa.DateTime(timezone=True), nullable=False)
    period: Mapped[str] = mapped_column(sa.Text, nullable=False)
    status: Mapped[str] = mapped_column(sa.Text, nullable=False)
    paid_date: Mapped[date | None] = mapped_column(sa.Date)
    amount: Mapped[float] = mapped_column(sa.Numeric(18, 4), nullable=False, default=0)
    item_name: Mapped[str] = mapped_column(sa.Text, nullable=False)
    category: Mapped[str] = mapped_column(sa.Text, nullable=False, default="其他")
    merchant: Mapped[str] = mapped_column(sa.Text, nullable=False, default="")
    currency: Mapped[str] = mapped_column(sa.Text, nullable=False, default="TWD")
    note: Mapped[str] = mapped_column(sa.Text, nullable=False, default="")

    __table_args__ = (
        sa.UniqueConstraint("user_id", "recurring_expense_id", "period", name="uq_expense_occurrence_user_rule_period"),
        sa.Index("ix_expense_occurrence_user_period", "user_id", "period"),
    )


class AiAnalysisRecord(Base):
    """已完成的 AI 健檢輸出；不保存送給模型的原始資產或消費 payload。"""

    __tablename__ = "ai_analysis_record"

    id: Mapped[str] = mapped_column(sa.Text, primary_key=True)
    user_id: Mapped[int] = mapped_column(
        BigInt, sa.ForeignKey("app_user.id", ondelete="CASCADE"), nullable=False, index=True
    )
    result: Mapped[dict] = mapped_column(JSONType, nullable=False)
    created_at: Mapped[datetime] = mapped_column(
        sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now(), index=True
    )


class Dividend(Base):
    """一筆已領股息。對齊本機 `dividends.jsonl`。

    寫入時已加過 stock.dividends 與 cash；刪除不還原。
    stock_id / cash_id 不是 FK，只是記錄當下指向。
    """

    __tablename__ = "dividend"

    id: Mapped[str] = mapped_column(sa.Text, primary_key=True)
    user_id: Mapped[int] = mapped_column(
        BigInt, sa.ForeignKey("app_user.id", ondelete="CASCADE"), nullable=False, index=True
    )
    ts: Mapped[datetime] = mapped_column(sa.DateTime(timezone=True), nullable=False)
    date: Mapped[date] = mapped_column(sa.Date, nullable=False)
    stock_id: Mapped[str] = mapped_column(sa.Text, nullable=False, default="")
    symbol: Mapped[str] = mapped_column(sa.Text, nullable=False, default="")
    name: Mapped[str] = mapped_column(sa.Text, nullable=False, default="")
    cash_id: Mapped[str] = mapped_column(sa.Text, nullable=False, default="")
    cash_institution: Mapped[str] = mapped_column(sa.Text, nullable=False, default="")
    amount: Mapped[float] = mapped_column(sa.Numeric(18, 4), nullable=False, default=0)
    note: Mapped[str] = mapped_column(sa.Text, nullable=False, default="")

    __table_args__ = (sa.Index("ix_dividend_user_date", "user_id", "date"),)


class DividendReward(Base):
    """一筆待領股息。對齊本機 `dividend_rewards.jsonl`。

    建立時不動現金與 stock.dividends；領取後寫入 Dividend 並刪掉本列。
    stock_id 不是 FK，只是建立當下的指向。
    """

    __tablename__ = "dividend_reward"

    id: Mapped[str] = mapped_column(sa.Text, primary_key=True)
    user_id: Mapped[int] = mapped_column(
        BigInt, sa.ForeignKey("app_user.id", ondelete="CASCADE"), nullable=False, index=True
    )
    ts: Mapped[datetime] = mapped_column(sa.DateTime(timezone=True), nullable=False)
    stock_id: Mapped[str] = mapped_column(sa.Text, nullable=False, default="")
    symbol: Mapped[str] = mapped_column(sa.Text, nullable=False, default="")
    name: Mapped[str] = mapped_column(sa.Text, nullable=False, default="")
    amount: Mapped[float] = mapped_column(sa.Numeric(18, 4), nullable=False, default=0)
    note: Mapped[str] = mapped_column(sa.Text, nullable=False, default="")

    __table_args__ = (sa.Index("ix_dividend_reward_user_ts", "user_id", "ts"),)


class FxTransfer(Base):
    """一筆換匯／轉帳。對齊本機 `fx_transfers.jsonl`。"""

    __tablename__ = "fx_transfer"

    id: Mapped[str] = mapped_column(sa.Text, primary_key=True)
    user_id: Mapped[int] = mapped_column(
        BigInt, sa.ForeignKey("app_user.id", ondelete="CASCADE"), nullable=False, index=True
    )
    ts: Mapped[datetime] = mapped_column(sa.DateTime(timezone=True), nullable=False)
    date: Mapped[date] = mapped_column(sa.Date, nullable=False)
    from_cash_id: Mapped[str] = mapped_column(sa.Text, nullable=False, default="")
    to_cash_id: Mapped[str] = mapped_column(sa.Text, nullable=False, default="")
    from_institution: Mapped[str] = mapped_column(sa.Text, nullable=False, default="")
    to_institution: Mapped[str] = mapped_column(sa.Text, nullable=False, default="")
    from_currency: Mapped[str] = mapped_column(sa.Text, nullable=False, default="TWD")
    to_currency: Mapped[str] = mapped_column(sa.Text, nullable=False, default="TWD")
    from_amount: Mapped[float] = mapped_column(sa.Numeric(18, 4), nullable=False)
    to_amount: Mapped[float] = mapped_column(sa.Numeric(18, 4), nullable=False)
    rate: Mapped[float] = mapped_column(sa.Numeric(18, 8), nullable=False, default=0)
    is_fx: Mapped[bool] = mapped_column(sa.Boolean, nullable=False, default=True)
    note: Mapped[str] = mapped_column(sa.Text, nullable=False, default="")

    __table_args__ = (sa.Index("ix_fx_user_date", "user_id", "date"),)


class Liability(Base):
    """一筆負債（貸款或信用卡）。對齊本機 `portfolio.json` 的 `liabilities` 一列。

    **不進 `portfolio.compute()` 的 `total`** —— 總資產仍是股票 + 現金，
    負債另算 `totals.liabilities` 與 `totals.netWorth`。

    `rate` / `monthly_payment` 由前端本息攤還互推後寫入，雲端不重算。
    `term_months` 剩餘期數（月），0 = 未填。
    `cash_id` 是預設扣款帳戶，幣別必須與本列相同（`liability_logic.check_cash_link`）；
    只是記錄指向，**不是 FK** —— 現金帳戶刪掉時這列還要在。
    """

    __tablename__ = "liability"

    id: Mapped[str] = mapped_column(sa.Text, primary_key=True)
    user_id: Mapped[int] = mapped_column(
        BigInt, sa.ForeignKey("app_user.id", ondelete="CASCADE"), nullable=False, index=True
    )
    kind: Mapped[str] = mapped_column(sa.Text, nullable=False, default="loan")
    institution: Mapped[str] = mapped_column(sa.Text, nullable=False, default="")
    currency: Mapped[str] = mapped_column(sa.Text, nullable=False, default="TWD")
    balance: Mapped[float] = mapped_column(sa.Numeric(18, 4), nullable=False, default=0)
    rate: Mapped[float] = mapped_column(sa.Numeric(18, 4), nullable=False, default=0)
    monthly_payment: Mapped[float] = mapped_column(sa.Numeric(18, 4), nullable=False, default=0)
    # 剩餘期數（月）；0 = 未填
    term_months: Mapped[int] = mapped_column(sa.Integer, nullable=False, default=0)
    # 1–31；0 = 不追蹤到期
    due_day: Mapped[int] = mapped_column(sa.Integer, nullable=False, default=0)
    cash_id: Mapped[str] = mapped_column(sa.Text, nullable=False, default="")
    # 待繳「忽略本期」的截止日期 YYYY-MM-DD；空 = 沒忽略
    due_ack_date: Mapped[str] = mapped_column(sa.Text, nullable=False, default="")
    note: Mapped[str] = mapped_column(sa.Text, nullable=False, default="")


class Repayment(Base):
    """一筆還款。對齊本機 `repayments.jsonl` 一列。

    `liability_id` / `cash_id` 只是記錄當下的指向，**不是 FK**；
    `liability_name` / `cash_institution` 是當下的名稱快照，負債或帳戶刪掉之後
    這筆紀錄仍然讀得懂。

    `principal = amount - interest`，只有 principal 減負債餘額；利息是純支出。
    """

    __tablename__ = "repayment"

    id: Mapped[str] = mapped_column(sa.Text, primary_key=True)
    user_id: Mapped[int] = mapped_column(
        BigInt, sa.ForeignKey("app_user.id", ondelete="CASCADE"), nullable=False, index=True
    )
    ts: Mapped[datetime] = mapped_column(sa.DateTime(timezone=True), nullable=False)
    # 由客戶端／本機傳入，雲端不用 date.today() 猜（容器是 UTC）
    date: Mapped[date] = mapped_column(sa.Date, nullable=False)
    liability_id: Mapped[str] = mapped_column(sa.Text, nullable=False, default="")
    liability_name: Mapped[str] = mapped_column(sa.Text, nullable=False, default="")
    cash_id: Mapped[str] = mapped_column(sa.Text, nullable=False, default="")
    cash_institution: Mapped[str] = mapped_column(sa.Text, nullable=False, default="")
    currency: Mapped[str] = mapped_column(sa.Text, nullable=False, default="TWD")
    amount: Mapped[float] = mapped_column(sa.Numeric(18, 4), nullable=False)
    interest: Mapped[float] = mapped_column(sa.Numeric(18, 4), nullable=False, default=0)
    principal: Mapped[float] = mapped_column(sa.Numeric(18, 4), nullable=False)
    note: Mapped[str] = mapped_column(sa.Text, nullable=False, default="")

    __table_args__ = (sa.Index("ix_repayment_user_date", "user_id", "date"),)


class ApiToken(Base):
    """對外 bot（Grok 等）用的 bearer。一個 bot 一把，可單獨撤銷。

    明文只在簽發當下印一次；表裡只存 sha256。與 agent token、session token
    是三套互不相通的憑證：這一把只能打 bot app（`bot_app.py`）。
    """

    __tablename__ = "api_token"

    id: Mapped[str] = mapped_column(sa.Text, primary_key=True)
    user_id: Mapped[int] = mapped_column(
        BigInt, sa.ForeignKey("app_user.id", ondelete="CASCADE"), nullable=False, index=True
    )
    token_hash: Mapped[str] = mapped_column(sa.Text, unique=True, nullable=False)
    label: Mapped[str] = mapped_column(sa.Text, nullable=False, default="")
    scopes: Mapped[list] = mapped_column(JSONType, nullable=False, default=list)
    created_at: Mapped[datetime] = mapped_column(
        sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()
    )
    last_used_at: Mapped[datetime | None] = mapped_column(sa.DateTime(timezone=True))
    revoked_at: Mapped[datetime | None] = mapped_column(sa.DateTime(timezone=True))


class BotAction(Base):
    """bot 每一次寫入的稽核列，兼作冪等紀錄。

    同一把 token 帶同一個 `idempotency_key` 重送時回傳 `result`，不再執行。
    """

    __tablename__ = "bot_action"

    id: Mapped[int] = mapped_column(BigInt, primary_key=True, autoincrement=True)
    token_id: Mapped[str] = mapped_column(
        sa.Text, sa.ForeignKey("api_token.id", ondelete="CASCADE"), nullable=False, index=True
    )
    tool: Mapped[str] = mapped_column(sa.Text, nullable=False)
    idempotency_key: Mapped[str | None] = mapped_column(sa.Text)
    result: Mapped[dict] = mapped_column(JSONType, nullable=False, default=dict)
    created_at: Mapped[datetime] = mapped_column(
        sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()
    )

    __table_args__ = (
        sa.UniqueConstraint("token_id", "idempotency_key", name="uq_bot_action_idempotency"),
    )


class BotRecord(Base):
    """哪一筆紀錄是哪一把 token 建立的。bot 只能刪改自己建立的紀錄。"""

    __tablename__ = "bot_record"

    kind: Mapped[str] = mapped_column(sa.Text, primary_key=True)
    record_id: Mapped[str] = mapped_column(sa.Text, primary_key=True)
    token_id: Mapped[str] = mapped_column(
        sa.Text, sa.ForeignKey("api_token.id", ondelete="CASCADE"), nullable=False, index=True
    )
    created_at: Mapped[datetime] = mapped_column(
        sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()
    )
