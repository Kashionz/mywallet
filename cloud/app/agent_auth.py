"""本機 agent 的認證。

跟瀏覽器的 session 是**兩套完全分離的憑證**，權限矩陣有兩個方向：

- agent token **只能**打 `/api/agent/*`
- session **不能**打 `/api/agent/*`

兩個方向都要有測試（`test_agent_auth.py`）。理由是權責分離：瀏覽器那邊是唯讀
的檢視者，agent 才是唯一的寫入者，任一邊的憑證被偷走都不該順便獲得另一邊的
能力。

實作上這是自然成立的 —— agent 端點只依賴 `require_agent`（讀 Authorization
標頭），session 端點只依賴 `auth.current_user`（讀 cookie），兩者沒有交集。
但「自然成立」會被一次不小心的改動破壞，所以要測。
"""

from __future__ import annotations

import hashlib
import secrets

from fastapi import Depends, HTTPException, Request, status
from sqlalchemy.ext.asyncio import AsyncSession

from . import auth
from .config import Settings, get_settings
from .db import get_session
from .models import User


def _bearer(request: Request) -> str:
    """只認 `Authorization: Bearer <token>`。"""
    raw = request.headers.get("authorization") or ""
    scheme, _, token = raw.partition(" ")
    if scheme.lower() != "bearer":
        return ""
    return token.strip()


async def require_agent(
    request: Request,
    session: AsyncSession = Depends(get_session),
    cfg: Settings = Depends(get_settings),
) -> User:
    """驗 agent token，回傳它代表的使用者。

    失敗一律 401 且**不說明原因** —— 「沒帶標頭」「格式不對」「token 錯了」
    對攻擊者是三種不同的資訊量，對你則完全一樣（都是「再檢查一次 config.ini」）。
    """
    token = _bearer(request)

    # 設定缺失時也走同一條拒絕路徑。理論上 lifespan 的 missing() 會讓服務
    # 根本啟動不了，這裡是萬一那道檢查被繞過時的退路 —— 空 hash 不能變成
    # 「任何 token 都通過」。
    if not token or not cfg.agent_token_hash:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "未授權")

    given = hashlib.sha256(token.encode()).hexdigest()
    # compare_digest：比對耗時不隨「前面對了幾個字元」變化
    if not secrets.compare_digest(given, cfg.agent_token_hash):
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "未授權")

    # token 是全域的一把，所以 user 是設定裡那個白名單 email。
    # get-or-create 讓 agent 端點在使用者第一次用瀏覽器登入之前就能測；
    # 權限擴張是零 —— 能建出來的 user 只可能是 ALLOWED_EMAIL 那一個。
    user = await auth.get_or_create_user(session, cfg.allowed_email)
    await session.commit()
    return user
