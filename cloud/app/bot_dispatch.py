"""bot 工具呼叫的唯一入口：驗 token → 查 scope → 限流 → 冪等 → handler → 稽核。

傳輸層（`bot_app.py` 的 MCP 與 REST）只呼叫這裡的 `authenticate`、
`visible_tools`、`call`，不直接碰 handler；規則寫在 `docs/bot-api-design.md`
的「Dispatcher 的規則」。這個檔案不 import 任何工具模組，只讀 `TOOLS`。

兩種錯誤刻意分開處理：

- `BotToolError` 是工具講給 bot 聽的話（輸入不合法、找不到、版本衝突），
  code 與 message 原樣往外送。
- 其他例外是程式或資料庫出事。訊息裡可能有 SQL、路徑、資料內容，**一律不外
  洩**：寫進伺服器 log，對外只回固定的 `unavailable`。
"""

from __future__ import annotations

import asyncio
import copy
import json
import logging
import time
import weakref
from collections import deque
from dataclasses import dataclass
from typing import Any

from sqlalchemy.ext.asyncio import AsyncSession

from . import bot_store
from .bot_registry import TOOLS, BotContext, BotToolError, ToolSpec
from .config import get_settings
from .models import ApiToken, User

log = logging.getLogger("mywallet.bot")
# 每次工具呼叫一行：工具名稱、token id、結果碼。**不記參數與回傳內容** ——
# 那裡有金額、備註，而且 bot 的請求來自公網。handler 由 `bot_app` 啟動時掛上。
call_log = logging.getLogger("mywallet.bot.calls")
# 工具名稱是 client 送來的字串，記之前截斷，避免一個超長名稱灌爆 log。
MAX_LOGGED_NAME = 64

# 每把 token 每分鐘的寫入次數。行程內計數就夠：bot 服務只有一個容器、一個
# worker；重啟會歸零，最壞情況是多放行一分鐘的量。
WRITE_LIMIT = 30
WRITE_WINDOW_SECONDS = 60.0

# MCP 沒有自訂 header 可用，冪等鍵走工具參數；REST 走 `Idempotency-Key`。
IDEMPOTENCY_FIELD = "idempotencyKey"
MAX_IDEMPOTENCY_KEY = 200

UNAVAILABLE_MESSAGE = "服務暫時無法使用，請稍後再試"


class Unauthorized(Exception):
    """沒帶、格式不對、不存在、已撤銷 —— 對外都是同一個 401，不說是哪一種。"""


@dataclass(frozen=True)
class Caller:
    """驗過的 token。

    刻意不把 `ApiToken` 那一列往下傳：handler 失敗時 session 會 rollback，列上
    的屬性跟著過期，在 async session 裡再讀就是 `MissingGreenlet`。
    """

    token_id: str
    user_id: int
    scopes: frozenset[str]


# ── 驗證 ────────────────────────────────────────────────────────────────


def _bearer(authorization: str | None) -> str:
    scheme, _, token = (authorization or "").partition(" ")
    if scheme.lower() != "bearer":
        return ""
    return token.strip()


async def authenticate(session: AsyncSession, authorization: str | None) -> Caller:
    """`Authorization` 標頭換成 `Caller`，否則丟 `Unauthorized`。

    前綴檢查不是安全機制（真正的門是 hash 比對），只是讓 agent token 與
    session bearer 連資料庫都碰不到。
    """
    raw = _bearer(authorization)
    if not raw.startswith(bot_store.TOKEN_PREFIX):
        raise Unauthorized
    row = await bot_store.find_token(session, raw)
    if row is None:
        raise Unauthorized
    # 與 `auth.current_user` 同一道門：`ALLOWED_EMAIL` 改掉之後，舊 token 不該還能用。
    user = await session.get(User, row.user_id)
    allowed = get_settings().allowed_email
    if user is None or not allowed or user.email.lower() != allowed:
        raise Unauthorized
    return Caller(token_id=row.id, user_id=row.user_id, scopes=frozenset(row.scopes or []))


# ── 工具清單 ────────────────────────────────────────────────────────────


def visible_tools(caller: Caller) -> list[ToolSpec]:
    """這把 token 的 scope 用得到的工具。用不到的連名字都不列。"""
    return [spec for spec in TOOLS.values() if spec.scope in caller.scopes]


def mcp_input_schema(spec: ToolSpec) -> dict[str, Any]:
    """給 MCP 看的 schema：寫入工具多一個選填的 `idempotencyKey`。"""
    schema = copy.deepcopy(spec.input_schema)
    if spec.write:
        schema.setdefault("properties", {})[IDEMPOTENCY_FIELD] = {
            "type": "string",
            "maxLength": MAX_IDEMPOTENCY_KEY,
            "description": (
                "選填。同一次操作重送時帶同一個值（例如一組 UUID），"
                "就會拿到第一次的結果而不會重複記帳。"
            ),
        }
    return schema


# ── 限流 ────────────────────────────────────────────────────────────────

_clock = time.monotonic
_writes: dict[str, deque[float]] = {}


def reset_rate_limits() -> None:
    """給測試用：清掉行程內的計數。"""
    _writes.clear()


def _take_write_slot(token_id: str) -> None:
    now = _clock()
    stamps = _writes.setdefault(token_id, deque())
    while stamps and now - stamps[0] >= WRITE_WINDOW_SECONDS:
        stamps.popleft()
    if len(stamps) >= WRITE_LIMIT:
        raise BotToolError("寫入太頻繁，請一分鐘後再試", "rate_limited")
    stamps.append(now)


# 同一把 token 的寫入一次只跑一個。冪等是「先查、執行、再登記」三步，兩個帶
# 同一把鍵的請求同時進來時，不排隊就會兩個都查不到、兩個都執行。
# 每個 loop 有自己的鎖（測試會換 loop），作法比照 `body_limit.BodyLimit`。
_write_locks: weakref.WeakKeyDictionary[Any, dict[str, asyncio.Lock]] = weakref.WeakKeyDictionary()


def _write_lock(token_id: str) -> asyncio.Lock:
    locks = _write_locks.setdefault(asyncio.get_running_loop(), {})
    return locks.setdefault(token_id, asyncio.Lock())


# ── 呼叫 ────────────────────────────────────────────────────────────────


def _idempotency_key(args: dict[str, Any], header: str | None) -> str | None:
    """取出冪等鍵，並把它從參數裡拿掉（handler 不該看到）。標頭優先。"""
    in_args = args.pop(IDEMPOTENCY_FIELD, None)
    key = header if header is not None else in_args
    if key is None:
        return None
    if not isinstance(key, str) or not key.strip() or len(key.strip()) > MAX_IDEMPOTENCY_KEY:
        raise BotToolError(
            f"idempotencyKey 必須是 1 到 {MAX_IDEMPOTENCY_KEY} 個字元的字串", "invalid_request"
        )
    return key.strip()


async def _invoke(
    session: AsyncSession, caller: Caller, spec: ToolSpec, args: dict[str, Any]
) -> tuple[dict[str, Any], BotContext]:
    ctx = BotContext(
        session=session, user_id=caller.user_id, token_id=caller.token_id, scopes=caller.scopes
    )
    try:
        result = await spec.handler(ctx, args)
        if not isinstance(result, dict):
            raise TypeError("handler 必須回傳 dict")
        # 走一趟 JSON：不能序列化的結果在這裡就擋下，而且第一次回的內容會跟
        # 之後從稽核列重播的內容完全一樣（tuple 不會這次是 tuple、下次是 list）。
        result = json.loads(json.dumps(result))
    except BotToolError:
        await session.rollback()
        raise
    except Exception:
        await session.rollback()
        log.exception("bot 工具 %s 發生未預期的錯誤", spec.name)
        raise BotToolError(UNAVAILABLE_MESSAGE, "unavailable") from None
    return result, ctx


async def _touch(session: AsyncSession, caller: Caller) -> None:
    row = await session.get(ApiToken, caller.token_id)
    if row is not None:
        await bot_store.touch_token(session, row)


async def call(
    session: AsyncSession,
    caller: Caller,
    name: str,
    args: Any,
    idempotency_key: str | None = None,
) -> dict[str, Any]:
    """執行一個工具。失敗一律丟 `BotToolError`，由傳輸層換成各自的錯誤格式。

    `idempotency_key` 是 REST 的 `Idempotency-Key` 標頭；MCP 把鍵放在參數的
    `idempotencyKey` 裡，這裡會自己取出來。

    MCP 的工具層錯誤是 HTTP 200 ＋ `isError`，access log 看不出成敗，所以每次
    呼叫都在 `call_log` 留一行結果碼。
    """
    logged_name = name[:MAX_LOGGED_NAME] if isinstance(name, str) else repr(name)[:MAX_LOGGED_NAME]
    try:
        result = await _call(session, caller, name, args, idempotency_key)
    except BotToolError as exc:
        call_log.info(
            "tools/call tool=%r token=%s result=%s", logged_name, caller.token_id, exc.code
        )
        raise
    call_log.info("tools/call tool=%r token=%s result=ok", logged_name, caller.token_id)
    return result


async def _call(
    session: AsyncSession,
    caller: Caller,
    name: str,
    args: Any,
    idempotency_key: str | None,
) -> dict[str, Any]:
    spec = TOOLS.get(name)
    if spec is None:
        raise BotToolError("沒有這個工具", "not_found")
    if spec.scope not in caller.scopes:
        raise BotToolError(f"這把 token 沒有 {spec.scope} 權限", "forbidden")
    if not isinstance(args, dict):
        raise BotToolError("工具參數必須是 JSON 物件", "invalid_request")
    args = dict(args)

    if not spec.write:
        result, _ = await _invoke(session, caller, spec, args)
        try:
            await _touch(session, caller)
            await session.commit()
        except Exception:
            await session.rollback()
            log.exception("更新 bot token 的最後使用時間失敗")
            raise BotToolError(UNAVAILABLE_MESSAGE, "unavailable") from None
        return result

    key = _idempotency_key(args, idempotency_key)
    _take_write_slot(caller.token_id)

    async with _write_lock(caller.token_id):
        try:
            prior = await bot_store.find_action(session, caller.token_id, key)
            replay: dict[str, Any] | None = None
            if prior is not None:
                if prior.tool != spec.name:
                    raise BotToolError("這個 idempotencyKey 已經用在另一個工具", "invalid_request")
                replay = prior.result
                await _touch(session, caller)
                await session.commit()
        except BotToolError:
            raise
        except Exception:
            await session.rollback()
            log.exception("查詢 bot 冪等紀錄失敗")
            raise BotToolError(UNAVAILABLE_MESSAGE, "unavailable") from None
        if replay is not None:
            return replay

        result, ctx = await _invoke(session, caller, spec, args)

        # 既有的 store 已經自己 commit，所以這是緊接著的第二筆交易。它失敗時
        # 帳其實已經記了 —— 要講清楚，不能讓 bot 以為沒記成而直接重送。
        try:
            await bot_store.record_action(
                session, caller.token_id, spec.name, key, result, ctx.created
            )
            await _touch(session, caller)
            await session.commit()
        except Exception:
            await session.rollback()
            log.exception("bot 工具 %s 已執行，但稽核登記失敗", spec.name)
            raise BotToolError(
                "這筆寫入可能已經完成，但稽核登記失敗；請先查詢確認，不要直接重送",
                "unavailable",
            ) from None
        return result
