"""本機 agent 的認證。

跟瀏覽器的 session 是**兩套憑證**，權限矩陣：

- `/api/agent/*`：**只認** agent token；session cookie → 401
- 持倉／交易**寫入**端點：session **或** agent token 皆可
  （本機 `cloud.enabled` 時以 agent token proxy 寫入，雲端 SoT）
- 其餘 session 端點（snapshot、trades list…）：**只認** session

兩個方向都要有測試（`test_agent_auth.py` / `test_writes.py` / `test_trades.py`）。
持倉 SoT 在雲端之後，本機與瀏覽器都是寫入者，所以寫入端點必須同時接受
agent token；agent 專用推送／拉取仍只認 token，避免 cookie 被偷後能改
heartbeat 狀態語意以外的 agent 通道。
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


def _agent_token_ok(token: str, cfg: Settings) -> bool:
    if not token or not cfg.agent_token_hash:
        return False
    given = hashlib.sha256(token.encode()).hexdigest()
    # compare_digest：比對耗時不隨「前面對了幾個字元」變化
    return secrets.compare_digest(given, cfg.agent_token_hash)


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
    if not _agent_token_ok(token, cfg):
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "未授權")

    # token 是全域的一把，所以 user 是設定裡那個白名單 email。
    # get-or-create 讓 agent 端點在使用者第一次用瀏覽器登入之前就能測；
    # 權限擴張是零 —— 能建出來的 user 只可能是 ALLOWED_EMAIL 那一個。
    user = await auth.get_or_create_user(session, cfg.allowed_email)
    await session.commit()
    return user


async def require_session_or_agent(
    request: Request,
    session: AsyncSession = Depends(get_session),
    cfg: Settings = Depends(get_settings),
) -> User:
    """持倉／交易寫入用：session cookie 或 agent Bearer 擇一。

    本機 App 沒有 Google session，只有 config.ini 的 agent_token；
    遠端瀏覽器只有 session。兩邊都要能記帳／改持倉。
    """
    token = _bearer(request)
    if _agent_token_ok(token, cfg):
        user = await auth.get_or_create_user(session, cfg.allowed_email)
        await session.commit()
        return user
    return await auth.current_user(request, session, cfg)
