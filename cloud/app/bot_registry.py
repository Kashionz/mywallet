"""bot 工具的登記表：工具模組與傳輸層之間唯一的介面。

工具模組（`bot_tools_ledger.py`、`bot_tools_portfolio.py`）用 `@tool` 登記
handler；傳輸層（`bot_app.py` 的 MCP 與 REST）只讀 `TOOLS`、只透過 dispatcher
呼叫。兩邊互不 import，這個檔案不 import 它們任何一個。

handler 的約定：

- 簽名是 `async def handler(ctx: BotContext, args: dict) -> dict`，回傳值要能
  直接 JSON 序列化。
- **不要自己 commit 以外的交易收尾。** 既有的 store 函式會 commit，那沒關係；
  dispatcher 之後再寫稽核列。
- 不合法的輸入、找不到、版本衝突都丟 `BotToolError`，不能回空陣列或 0。
- 建立了紀錄就 `ctx.mark_created(kind, id)`；刪改既有紀錄前先
  `await ctx.require_owned(kind, id)`。
"""

from __future__ import annotations

from dataclasses import dataclass, field
from datetime import date, datetime, timedelta, timezone
from typing import Any, Awaitable, Callable

from sqlalchemy.ext.asyncio import AsyncSession

from . import bot_store

# 使用者在台灣。容器的時區是 UTC，bot 沒給日期時不能用容器的「今天」。
# 台灣沒有日光節約時間，固定 +8 就好，不必讓精簡映像多裝一份 tzdata。
LOCAL_TZ = timezone(timedelta(hours=8))

# `ctx.mark_created` / `ctx.require_owned` 的 kind。工具模組只能用這裡列的值，
# 兩個模組才不會各自發明拼法。
KINDS = (
    "expense",
    "recurring_income",
    "income_occurrence",
    "recurring_expense",
    "expense_occurrence",
    "trade",
    "dividend",
    "dividend_reward",
    "fx_transfer",
    "liability",
    "repayment",
    "stock",
    "cash",
)


class BotToolError(Exception):
    """工具層的錯誤。`code` 給機器分支用，`message` 給 bot 轉述給使用者。

    code 的固定值：`invalid_request`、`not_found`、`not_owned`、`conflict`
    （版本衝突，請重新讀取後再試）、`forbidden`、`rate_limited`、`unavailable`。
    """

    def __init__(self, message: str, code: str = "invalid_request") -> None:
        super().__init__(message)
        self.message = message
        self.code = code


def today() -> date:
    return datetime.now(LOCAL_TZ).date()


@dataclass
class BotContext:
    """一次工具呼叫的身分與資料庫連線。"""

    session: AsyncSession
    user_id: int
    token_id: str
    scopes: frozenset[str]
    created: list[tuple[str, str]] = field(default_factory=list)

    def mark_created(self, kind: str, record_id: str) -> None:
        if kind not in KINDS:
            raise ValueError(f"不認得的紀錄種類：{kind}")
        self.created.append((kind, str(record_id)))

    async def owns(self, kind: str, record_id: str) -> bool:
        return await bot_store.owns(self.session, self.token_id, kind, str(record_id))

    async def owned_ids(self, kind: str, record_ids: list[str]) -> set[str]:
        return await bot_store.owned_ids(self.session, self.token_id, kind, record_ids)

    async def require_owned(self, kind: str, record_id: str) -> None:
        """不是這把 token 建立的就拒絕。不存在的 id 也走同一條路。"""
        if not await self.owns(kind, record_id):
            raise BotToolError("只能修改或刪除由這個 bot 建立的紀錄", "not_owned")

    async def forget(self, kind: str, record_id: str) -> None:
        await bot_store.forget(self.session, kind, str(record_id))


Handler = Callable[[BotContext, dict[str, Any]], Awaitable[dict[str, Any]]]


@dataclass(frozen=True)
class ToolSpec:
    name: str
    scope: str
    description: str
    input_schema: dict[str, Any]
    handler: Handler
    # True：會改資料。dispatcher 只對這種工具做限流、冪等與稽核。
    write: bool = False


TOOLS: dict[str, ToolSpec] = {}


def tool(
    name: str,
    *,
    scope: str,
    description: str,
    input_schema: dict[str, Any],
    write: bool = False,
) -> Callable[[Handler], Handler]:
    """登記一個工具。`input_schema` 是 JSON Schema（type 必為 object）。"""
    if scope not in bot_store.SCOPES:
        raise ValueError(f"不認得的權限：{scope}")
    if input_schema.get("type") != "object":
        raise ValueError(f"{name} 的 input_schema 必須是 object")

    def register(handler: Handler) -> Handler:
        if name in TOOLS:
            raise ValueError(f"工具名稱重複：{name}")
        TOOLS[name] = ToolSpec(
            name=name,
            scope=scope,
            description=description,
            input_schema=input_schema,
            handler=handler,
            write=write,
        )
        return handler

    return register
