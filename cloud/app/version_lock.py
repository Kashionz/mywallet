"""Portfolio 樂觀鎖：FOR UPDATE → version 比對 → 衝突 409。

所有會改持倉的寫入（交易記帳、持股／現金／目標 CRUD）都要走這裡。
version 比對必須在**持鎖之後**做，否則兩個同 version 的請求會都通過檢查，
變成 last-write-wins（見 Task 3 review Critical）。
"""

from __future__ import annotations

from typing import Any

from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from .models import Portfolio


class VersionConflict(Exception):
    """樂觀鎖失敗。端點轉 409。"""


class MissingVersion(ValueError):
    """請求沒帶合法 version。端點轉 400。"""


def parse_version(body: dict[str, Any]) -> int:
    """從 body 取出整數 version；缺漏或型別錯 → MissingVersion。"""
    if "version" not in body or body.get("version") is None:
        raise MissingVersion("缺少 version，請重新整理後再送")
    try:
        return int(body["version"])
    except (TypeError, ValueError) as exc:
        raise MissingVersion("version 必須是整數") from exc


async def lock_portfolio(session: AsyncSession, user_id: int) -> Portfolio:
    """載入 portfolio 列並 `SELECT … FOR UPDATE`，串行化同使用者的寫入。

    列不存在時先 insert（version=1），flush 用 savepoint 包住，撞到併發建立
    就改鎖既有列；鎖完後呼叫端再比 version，併發那一方會拿到 409。
    """
    row = await session.get(Portfolio, user_id, with_for_update=True)
    if row is not None:
        return row

    try:
        async with session.begin_nested():
            session.add(Portfolio(user_id=user_id, version=1))
            await session.flush()
    except IntegrityError:
        # 另一交易剛插入同一 PK；savepoint 已回滾，下面改鎖對方那列
        pass

    row = await session.get(Portfolio, user_id, with_for_update=True)
    if row is None:
        # 極端情況（對方建完又刪？）—— 寧可 409 讓客戶端重試
        raise VersionConflict("資料已被另一台裝置更新，請重新整理")
    return row
