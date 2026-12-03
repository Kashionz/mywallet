"""驗證大小限制在解析／認證前執行，且不信任 Content-Length。"""
import asyncio
import unittest
from unittest.mock import patch
from _testenv import AGENT_HEADERS
from fastapi.testclient import TestClient
from app.main import app
from app.body_limit import BodyLimit, MAX_BODY_BYTES


class BodyLimitTest(unittest.IsolatedAsyncioTestCase):
    async def check_chunks(self, chunks, headers=(), status=413):
        called = False
        sent = []
        async def downstream(scope, receive, send):
            nonlocal called
            called = True
        async def receive():
            body = chunks.pop(0)
            return {"type": "http.request", "body": body, "more_body": bool(chunks)}
        async def send(message): sent.append(message)
        await BodyLimit(downstream, max_bytes=8)({"type": "http", "headers": list(headers)}, receive, send)
        self.assertFalse(called)
        self.assertEqual(sent[0]["status"], status)

    async def test_chunked_without_length_is_bounded(self):
        await self.check_chunks([b"1234", b"5678", b"9", b"never-read"])

    async def test_forged_length_is_bounded(self):
        await self.check_chunks([b"123456789"], [(b"content-length", b"1")])

    async def test_length_is_rejected_without_reading(self):
        await self.check_chunks([], [(b"content-length", b"999")])

    async def test_invalid_length_is_rejected(self):
        await self.check_chunks([], [(b"content-length", b"-1")], 400)

    def test_real_routes_reject_oversize_before_auth_or_json(self):
        client = TestClient(app)
        for headers in ({}, AGENT_HEADERS):
            response = client.post("/api/agent/import", headers=headers, content=b"x" * (MAX_BODY_BYTES + 1))
            self.assertEqual(response.status_code, 413)

    async def test_small_body_is_replayed_exactly(self):
        got = []
        chunks = [b'{"a":', b'1}']
        async def receive():
            body = chunks.pop(0)
            return {"type": "http.request", "body": body, "more_body": bool(chunks)}
        async def downstream(scope, receive, send): got.append((await receive())["body"])
        async def send(message): pass
        await BodyLimit(downstream, max_bytes=8)({"type": "http", "headers": []}, receive, send)
        self.assertEqual(got, [b'{"a":1}'])

    async def test_slow_body_is_rejected_without_calling_parser(self):
        sent = []
        called = False
        def receive(): return asyncio.get_running_loop().create_future()
        async def send(message): sent.append(message)
        async def downstream(scope, receive, send):
            nonlocal called
            called = True
        with patch("app.body_limit.asyncio.wait_for", side_effect=asyncio.TimeoutError):
            await BodyLimit(downstream)({"type": "http", "headers": []}, receive, send)
        self.assertFalse(called)
        self.assertEqual(sent[0]["status"], 408)

    async def test_concurrent_buffered_requests_are_bounded(self):
        active = 0
        maximum = 0
        reads = 0
        entered = asyncio.Event()
        release = asyncio.Event()
        async def receive():
            nonlocal reads
            reads += 1
            return {"type": "http.request", "body": b"{}", "more_body": False}
        async def send(message): pass
        async def downstream(scope, receive, send):
            nonlocal active, maximum
            active += 1
            maximum = max(active, maximum)
            if active == 4:
                entered.set()
            await release.wait()
            active -= 1
        middleware = BodyLimit(downstream)
        tasks = [asyncio.create_task(middleware({"type": "http", "headers": []}, receive, send)) for _ in range(7)]
        try:
            await asyncio.wait_for(entered.wait(), 1)
            await asyncio.sleep(0)
            self.assertEqual(reads, 4)
        finally:
            release.set()
            await asyncio.gather(*tasks)
        self.assertEqual(maximum, 4)

    async def test_bodyless_get_bypasses_buffer_slots(self):
        entered = asyncio.Event()
        release = asyncio.Event()
        health_ok = False
        async def slow_receive():
            return {"type": "http.request", "body": b"{}", "more_body": False}
        async def empty_receive():
            return {"type": "http.request", "body": b"", "more_body": False}
        async def send(message): pass
        active_posts = 0
        async def downstream(scope, receive, send):
            nonlocal active_posts, health_ok
            if scope.get("method") == "GET":
                health_ok = True
                return
            active_posts += 1
            if active_posts == 4:
                entered.set()
            await release.wait()
        middleware = BodyLimit(downstream)
        posts = [
            asyncio.create_task(middleware({"type": "http", "method": "POST", "headers": []}, slow_receive, send))
            for _ in range(4)
        ]
        try:
            await asyncio.wait_for(entered.wait(), 1)
            await asyncio.wait_for(
                middleware({"type": "http", "method": "GET", "headers": []}, empty_receive, send),
                0.5,
            )
            self.assertTrue(health_ok)
        finally:
            release.set()
            await asyncio.gather(*posts)
