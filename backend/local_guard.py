"""本機 API 的門禁：只接受 MyWallet 自己的前端。

後端綁在 127.0.0.1，但**綁 127.0.0.1 擋不住瀏覽器** —— 使用者開著的任何網頁都能
對 `http://127.0.0.1:8756` 發請求。CORS 只管「讀不讀得到回應」，不管「請求有沒有
送到」：一個不帶 body 的 `POST /api/providers/fubon/login` 是 simple request，
不需要 preflight，就足以拿已存的憑證去登入券商，重複觸發會把帳號鎖掉。

所以這裡有兩道，互相獨立：

1. **來源檢查**（永遠開）。只看瀏覽器送來的請求（帶 `Origin` 或
   `Sec-Fetch-Site` 的）：`Host` 必須是 loopback（擋 DNS rebinding）；
   `Origin` 必須是 App 自己的前端或後端本身；沒有 `Origin` 的（`<img>`、導覽）
   要是 `Sec-Fetch-Site` 說它來自別的網站就擋。測試、curl、`requests` 不帶這些
   標頭，只略過瀏覽器來源判斷，仍須驗權杖。
2. **啟動權杖**。Tauri 每次 spawn 後端時產生一組隨機字串，用環境變數
   `MYWALLET_API_TOKEN` 交給後端、用 `backend_token` 指令交給前端，前端每個請求
   帶 `X-MyWallet-Token`。別的網頁拿不到這個字串。
   手動啟動也必須設定權杖；未設定時所有非健康檢查請求一律拒絕。

`/api/health` 不驗權杖：只回服務狀態與 nonce 簽章，不透露機密或帳戶資料。

CORS 的 `allow_origins` 也用 `ALLOWED_ORIGINS` 這一份，不要另外維護一張表。
"""

from __future__ import annotations

import hmac
import os
from collections.abc import Mapping
from urllib.parse import urlsplit

from starlette.datastructures import Headers
from starlette.responses import JSONResponse
from starlette.types import ASGIApp, Receive, Scope, Send

TOKEN_ENV = "MYWALLET_API_TOKEN"
TOKEN_HEADER = "X-MyWallet-Token"

# App 自己的前端。桌面版之外沒有別人會打本機後端：瀏覽器版與 iOS 殼都打雲端
# （見 src/api.ts 的 resolveBase），雲端遠端同步走指令佇列，是本機往外拉。
ALLOWED_ORIGINS = (
    "http://tauri.localhost",  # Tauri 2 · Windows（WebView2）
    "tauri://localhost",  # Tauri 2 · macOS / Linux
    "http://127.0.0.1:1420",  # Vite dev（`npm run app` 的 devUrl、start-web.bat）
    "http://localhost:1420",
)

OPEN_PATHS = frozenset({"/api/health"})

_LOOPBACK = frozenset({"127.0.0.1", "localhost", "::1"})
# 沒有 Origin 時，只有這兩種是「不是別的網站發的」：同源，或使用者自己打網址。
_FIRST_PARTY_FETCH = frozenset({"same-origin", "none"})


def expected_token() -> str:
    """每次都讀環境變數，測試用 `mock.patch.dict(os.environ)` 就能切換。"""
    return os.environ.get(TOKEN_ENV, "").strip()


def rejection(path: str, headers: Mapping[str, str], token: str) -> str | None:
    """回傳拒絕的理由；放行回 `None`。

    純函式，不碰 HTTP，單元測試直接餵標頭。`headers` 的 key 要小寫
    （Starlette 的 `Headers` 本來就不分大小寫）。
    """
    origin = headers.get("origin")
    fetch_site = headers.get("sec-fetch-site")

    if origin is not None or fetch_site is not None:
        host = headers.get("host", "")
        if urlsplit(f"//{host}").hostname not in _LOOPBACK:
            return "只接受 127.0.0.1 的請求"
        if origin is not None:
            # 後端自己的頁面（/docs）是同源，一併放行
            if origin not in ALLOWED_ORIGINS and origin != f"http://{host}":
                return f"不接受來自 {origin} 的請求"
        elif fetch_site not in _FIRST_PARTY_FETCH:
            return "不接受來自其他網站的請求"

    if path not in OPEN_PATHS:
        if not token:
            return "本機後端未設定啟動權杖，請設定 MYWALLET_API_TOKEN 後重新啟動"
        sent = headers.get(TOKEN_HEADER.lower(), "")
        if not hmac.compare_digest(sent.encode(), token.encode()):
            return "本機後端拒絕請求（啟動權杖不符）。請完全結束 MyWallet 再重新開啟"
    return None


class LocalGuard:
    """ASGI middleware。要掛在 CORS **裡面**：preflight 由 CORS 回，
    這裡回的 403 也才會帶 CORS 標頭，前端讀得到 detail。"""

    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] not in ("http", "websocket"):
            await self.app(scope, receive, send)
            return

        reason = rejection(scope["path"], Headers(scope=scope), expected_token())
        if reason is None:
            await self.app(scope, receive, send)
        elif scope["type"] == "websocket":
            # accept 之前送 close，伺服器會回 HTTP 403
            await send({"type": "websocket.close", "code": 1008})
        else:
            await JSONResponse({"detail": reason}, status_code=403)(scope, receive, send)
