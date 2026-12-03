"""對外 bot 的 token、稽核與「誰建立的」紀錄。

只碰 `api_token`／`bot_action`／`bot_record` 三張表，不改任何帳務資料。
函式一律 flush 不 commit，由呼叫端（dispatcher 或測試）決定交易邊界 ——
稽核列必須跟它描述的那筆寫入同生共死。
"""

from __future__ import annotations

import hashlib
import secrets
import uuid
from datetime import datetime, timezone
from typing import Any, Iterable

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from .models import ApiToken, BotAction, BotRecord

# bot 能被授予的權限。新增一項要同步 `docs/bot-api-design.md`。
SCOPES = (
    "ledger:read",
    "ledger:write",
    "summary:read",
    "portfolio:read",
    "portfolio:write",
)

TOKEN_PREFIX = "mwb_"


class TokenError(ValueError):
    """簽發參數不合法。"""


def hash_token(raw: str) -> str:
    return hashlib.sha256(raw.encode()).hexdigest()


def clean_scopes(values: Iterable[Any]) -> list[str]:
    """去重並維持 `SCOPES` 的順序；不認得的 scope 要擋下來，不能悄悄略過。"""
    wanted = {str(value).strip() for value in values if str(value).strip()}
    unknown = sorted(wanted - set(SCOPES))
    if unknown:
        raise TokenError("不認得的權限：" + "、".join(unknown))
    if not wanted:
        raise TokenError("至少要授予一項權限")
    return [scope for scope in SCOPES if scope in wanted]


def token_to_dict(row: ApiToken) -> dict[str, Any]:
    """給 CLI 列表用。**不含** hash。"""
    return {
        "id": row.id,
        "label": row.label,
        "scopes": list(row.scopes or []),
        "createdAt": row.created_at.isoformat() if row.created_at else None,
        "lastUsedAt": row.last_used_at.isoformat() if row.last_used_at else None,
        "revokedAt": row.revoked_at.isoformat() if row.revoked_at else None,
    }


async def issue_token(
    session: AsyncSession, user_id: int, label: str, scopes: Iterable[Any]
) -> tuple[str, ApiToken]:
    """簽發一把新 token。回傳 (明文, 列)；明文只有這一次拿得到。"""
    name = str(label or "").strip()
    if not name:
        raise TokenError("請給這把 token 一個標籤（例如 grok）")
    raw = TOKEN_PREFIX + secrets.token_urlsafe(32)
    row = ApiToken(
        id=f"bot-{uuid.uuid4().hex[:8]}",
        user_id=user_id,
        token_hash=hash_token(raw),
        label=name,
        scopes=clean_scopes(scopes),
    )
    session.add(row)
    await session.flush()
    return raw, row


async def find_token(session: AsyncSession, raw: str) -> ApiToken | None:
    """明文換成列。不存在或已撤銷都回 None —— 呼叫端不該分得出這兩種。"""
    if not raw:
        return None
    row = (
        await session.execute(select(ApiToken).where(ApiToken.token_hash == hash_token(raw)))
    ).scalar_one_or_none()
    if row is None or row.revoked_at is not None:
        return None
    return row


async def touch_token(session: AsyncSession, row: ApiToken) -> None:
    row.last_used_at = datetime.now(timezone.utc)
    await session.flush()


async def revoke_token(session: AsyncSession, user_id: int, token_id: str) -> bool:
    row = await session.get(ApiToken, token_id)
    if row is None or row.user_id != user_id or row.revoked_at is not None:
        return False
    row.revoked_at = datetime.now(timezone.utc)
    await session.flush()
    return True


async def list_tokens(session: AsyncSession, user_id: int) -> list[dict[str, Any]]:
    rows = (
        (
            await session.execute(
                select(ApiToken).where(ApiToken.user_id == user_id).order_by(ApiToken.created_at)
            )
        )
        .scalars()
        .all()
    )
    return [token_to_dict(row) for row in rows]


# ── 冪等與稽核 ──────────────────────────────────────────────────────────


async def find_action(
    session: AsyncSession, token_id: str, idempotency_key: str | None
) -> BotAction | None:
    if not idempotency_key:
        return None
    return (
        await session.execute(
            select(BotAction).where(
                BotAction.token_id == token_id,
                BotAction.idempotency_key == idempotency_key,
            )
        )
    ).scalar_one_or_none()


async def record_action(
    session: AsyncSession,
    token_id: str,
    tool: str,
    idempotency_key: str | None,
    result: dict[str, Any],
    created: Iterable[tuple[str, str]] = (),
) -> BotAction:
    """記一筆寫入，並把它建立的紀錄登記成這把 token 所有。"""
    row = BotAction(
        token_id=token_id,
        tool=tool,
        idempotency_key=idempotency_key or None,
        result=result,
    )
    session.add(row)
    for kind, record_id in created:
        await mark_owned(session, token_id, kind, record_id)
    await session.flush()
    return row


# ── 誰建立的 ────────────────────────────────────────────────────────────


async def mark_owned(session: AsyncSession, token_id: str, kind: str, record_id: str) -> None:
    if await session.get(BotRecord, (kind, record_id)) is None:
        session.add(BotRecord(kind=kind, record_id=record_id, token_id=token_id))


async def owns(session: AsyncSession, token_id: str, kind: str, record_id: str) -> bool:
    row = await session.get(BotRecord, (kind, record_id))
    return row is not None and row.token_id == token_id


async def owned_ids(
    session: AsyncSession, token_id: str, kind: str, record_ids: Iterable[str]
) -> set[str]:
    """批次查詢這把 token 擁有的 record_id，避免列表工具產生 N+1 SELECT。"""
    wanted = [str(rid) for rid in record_ids if rid]
    if not wanted:
        return set()
    rows = (
        await session.execute(
            select(BotRecord.record_id).where(
                BotRecord.token_id == token_id,
                BotRecord.kind == kind,
                BotRecord.record_id.in_(wanted),
            )
        )
    ).scalars().all()
    return set(rows)


async def forget(session: AsyncSession, kind: str, record_id: str) -> None:
    row = await session.get(BotRecord, (kind, record_id))
    if row is not None:
        await session.delete(row)
