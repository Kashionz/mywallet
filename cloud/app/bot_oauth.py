"""bot app 的 OAuth 2.1 授權碼流程（選配；規則見 `docs/bot-api-design.md` 的「OAuth」）。

只為了一件事：有些 bot（grok.com 的自訂連接器）不能直接貼 bearer token，只會走
OAuth。這裡**不引進新的憑證**：

- client_id 是 token 的 id（`bot-xxxxxxxx`），client_secret 是 `mwb_` 明文。
- 換到的 access token 就是那把 `mwb_` token 本身，所以權限、撤銷、稽核都跟
  直接帶 bearer 完全一樣。

授權端點沒有登入頁、也沒有「按同意」：它只發一次性的短效授權碼。**授權碼本身
沒有用** —— token 端點要同時驗 client_secret 與 PKCE 才換得到東西。

這個檔案只有純邏輯與行程內的授權碼暫存（單一容器，比照限流），不碰資料庫。
"""

from __future__ import annotations

import base64
import hashlib
import hmac
import re
import secrets
import time
from dataclasses import dataclass
from urllib.parse import urlsplit

# 授權碼從發出到兌換是 bot 供應商伺服器之間的一次來回，幾秒內的事。
CODE_TTL = 60.0
# 授權端點不需驗證就能打；暫存有上限，灌爆它只會擠掉別人還沒兌換的碼。
MAX_PENDING = 200

_CLIENT_ID = re.compile(r"bot-[0-9a-f]{8}")
_CHALLENGE = re.compile(r"[A-Za-z0-9_-]{43}")
_VERIFIER = re.compile(r"[A-Za-z0-9._~-]{43,128}")


@dataclass(frozen=True)
class Pending:
    client_id: str
    redirect_uri: str
    challenge: str
    expires: float


# sha256(授權碼) → Pending。dict 保留插入順序，最舊的在最前面。
_codes: dict[str, Pending] = {}


def reset() -> None:
    """清掉所有還沒兌換的授權碼。給測試用。"""
    _codes.clear()


def client_id_ok(value: str) -> bool:
    """只看形狀，**不查資料庫**：不需驗證的端點不該能用來探哪些 token 存在。"""
    return bool(_CLIENT_ID.fullmatch(value or ""))


def challenge_ok(value: str) -> bool:
    return bool(_CHALLENGE.fullmatch(value or ""))


def redirect_allowed(uri: str, hosts: tuple[str, ...]) -> bool:
    """回呼網址必須是 https，而且主機在允許清單裡（或是它的子網域）。

    沒有這道檢查，授權端點就是一個掛在公網上的任意轉址器。
    """
    try:
        url = urlsplit(uri or "")
        host = (url.hostname or "").lower()
    except ValueError:
        return False
    if url.scheme != "https" or not host or url.username or url.password or url.fragment:
        return False
    return any(host == allowed or host.endswith("." + allowed) for allowed in hosts if allowed)


def _key(code: str) -> str:
    return hashlib.sha256(code.encode()).hexdigest()


def issue_code(
    client_id: str, redirect_uri: str, challenge: str, now: float | None = None
) -> str:
    now = time.monotonic() if now is None else now
    for key in [key for key, pending in _codes.items() if pending.expires <= now]:
        del _codes[key]
    while len(_codes) >= MAX_PENDING:
        del _codes[next(iter(_codes))]
    code = secrets.token_urlsafe(32)
    _codes[_key(code)] = Pending(client_id, redirect_uri, challenge, now + CODE_TTL)
    return code


def redeem_code(code: str, now: float | None = None) -> Pending | None:
    """取出並作廢一張授權碼。不存在、過期、用過都回 None。"""
    now = time.monotonic() if now is None else now
    pending = _codes.pop(_key(code or ""), None)
    if pending is None or pending.expires <= now:
        return None
    return pending


def pkce_ok(verifier: str, challenge: str) -> bool:
    """只認 S256。"""
    if not _VERIFIER.fullmatch(verifier or ""):
        return False
    digest = hashlib.sha256(verifier.encode()).digest()
    expected = base64.urlsafe_b64encode(digest).rstrip(b"=").decode()
    return hmac.compare_digest(expected, challenge)
