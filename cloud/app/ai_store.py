"""雲端 AI 分析歷史；每位使用者最多保留最近 20 份模型輸出。"""

from __future__ import annotations

import uuid
from datetime import datetime, timezone
from typing import Any

from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import AsyncSession

from .models import AiAnalysisRecord

KEEP = 20


def _aware(value: datetime) -> datetime:
    return value if value.tzinfo is not None else value.replace(tzinfo=timezone.utc)


def to_dict(row: AiAnalysisRecord) -> dict[str, Any]:
    return {
        **(row.result or {}),
        "id": row.id,
        "createdAt": _aware(row.created_at).isoformat().replace("+00:00", "Z"),
    }


async def load(session: AsyncSession, user_id: int, limit: int = KEEP) -> dict[str, Any]:
    safe_limit = max(1, min(int(limit or KEEP), KEEP))
    rows = (
        (
            await session.execute(
                select(AiAnalysisRecord)
                .where(AiAnalysisRecord.user_id == user_id)
                .order_by(AiAnalysisRecord.created_at.desc())
                .limit(safe_limit)
            )
        )
        .scalars()
        .all()
    )
    return {"analyses": [to_dict(row) for row in rows], "count": len(rows)}


async def save(
    session: AsyncSession, user_id: int, result: dict[str, Any]
) -> dict[str, Any]:
    row = AiAnalysisRecord(
        id=f"aia-{uuid.uuid4().hex[:8]}",
        user_id=user_id,
        result=result,
        created_at=datetime.now(timezone.utc),
    )
    session.add(row)
    await session.flush()

    stale_ids = (
        (
            await session.execute(
                select(AiAnalysisRecord.id)
                .where(AiAnalysisRecord.user_id == user_id)
                .order_by(AiAnalysisRecord.created_at.desc())
                .offset(KEEP)
            )
        )
        .scalars()
        .all()
    )
    if stale_ids:
        await session.execute(delete(AiAnalysisRecord).where(AiAnalysisRecord.id.in_(stale_ids)))
    await session.commit()
    await session.refresh(row)
    return to_dict(row)
