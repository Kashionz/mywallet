"""在 FastAPI 解析 JSON 與執行相依項之前限制實際接收的 body。"""

import asyncio
import weakref

from starlette.datastructures import Headers
from starlette.responses import JSONResponse

MAX_BODY_BYTES = 2 * 1024 * 1024


class BodyLimit:
    def __init__(self, app, max_bytes=MAX_BODY_BYTES):
        self.app = app
        self.max_bytes = max_bytes
        self.slots = weakref.WeakKeyDictionary()

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        # 無內容的讀取請求不建立緩衝，也不佔用寫入緩衝槽（避免慢速 POST 餓死 /healthz 與並發讀取）。
        method = str(scope.get("method") or "").upper()
        headers = Headers(scope=scope)
        length = headers.get("content-length")
        if (
            method in ("GET", "HEAD", "OPTIONS")
            and (length is None or length == "0")
            and headers.get("transfer-encoding") is None
        ):
            async def empty_receive():
                message = await receive()
                if message.get("type") == "http.request" and message.get("body"):
                    return {"type": "http.request", "body": b"", "more_body": False}
                return message

            await self.app(scope, empty_receive, send)
            return
        # 限制同時緩衝的請求數；每個 loop 有自己的 semaphore（測試會換 loop）。
        loop = asyncio.get_running_loop()
        slots = self.slots.setdefault(loop, asyncio.Semaphore(4))
        async with slots:
            await self.handle(scope, receive, send)

    async def handle(self, scope, receive, send):
        length = Headers(scope=scope).get("content-length")
        if length is not None:
            try:
                size = int(length)
                if size < 0:
                    raise ValueError
            except ValueError:
                await JSONResponse({"detail": "Content-Length 無效"}, 400)(scope, receive, send)
                return
            if size > self.max_bytes:
                await JSONResponse({"detail": "請求內容超過大小上限"}, 413)(scope, receive, send)
                return
        # 串流逐塊計數，不信任 Content-Length，也不讓超限內容進 JSON parser。
        chunks = []
        total = 0
        deadline = asyncio.get_running_loop().time() + 15
        while True:
            try:
                message = await asyncio.wait_for(receive(), max(0, deadline - asyncio.get_running_loop().time()))
            except asyncio.TimeoutError:
                await JSONResponse({"detail": "請求內容接收逾時"}, 408)(scope, receive, send)
                return
            if message["type"] == "http.disconnect":
                return
            body = message.get("body", b"")
            total += len(body)
            if total > self.max_bytes:
                await JSONResponse({"detail": "請求內容超過大小上限"}, 413)(scope, receive, send)
                return
            chunks.append(body)
            if not message.get("more_body", False):
                break
        payload = b"".join(chunks)
        chunks.clear()
        delivered = False

        async def bounded_receive():
            nonlocal delivered
            if delivered:
                return await receive()
            delivered = True
            return {"type": "http.request", "body": payload, "more_body": False}

        await self.app(scope, bounded_receive, send)
