"""bot app 的 dispatcher 與傳輸層：python -m unittest test_bot_app -v

驗的是「門」而不是工具本身：驗證、scope 矩陣、限流、冪等、稽核與所有權登記、
MCP 與 REST 的形狀，以及三套憑證互不相通。

**不依賴真工具。** 每個測試自己用 `@tool` 登記 `x_` 開頭的假工具、tearDown 再
移除；`bot_tools_*.py` 裡有沒有東西都不影響結果，所以斷言一律只看 `x_` 工具，
不假設 `TOOLS` 裡只有它們。

用 SQLite 跑，不需要 Postgres。
"""

from __future__ import annotations

import base64
import dataclasses
import hashlib
import io
import json
import logging
import re
import unittest
from unittest.mock import patch
from urllib.parse import parse_qs, urlsplit

import _testenv  # noqa: F401
from _testenv import AGENT_HEADERS, OWNER, OWNER_EMAIL, forget_google, reset_db, run, use_google

from fastapi.routing import APIRoute
from fastapi.testclient import TestClient
from sqlalchemy import select

from _bottest import issue

from app import auth, bot_app, bot_dispatch, bot_oauth, bot_registry, bot_store, bot_tokens, db
from app.bot_registry import BotToolError
from app.main import app as main_app
from app.models import ApiToken, BotAction, BotRecord

OBJECT = {"type": "object", "properties": {"note": {"type": "string"}}}
LEDGER = ("ledger:read", "ledger:write")
# 假裝是不小心寫進例外訊息的內部細節；任何回應都不該出現它。
LEAK = "SELECT-secret-detail-from-internal-table"


def bearer(raw: str) -> dict[str, str]:
    return {"Authorization": f"Bearer {raw}"}


class BotAppCase(unittest.TestCase):
    def setUp(self) -> None:
        self.calls: list[tuple[str, dict]] = []
        self._register()
        self.client = TestClient(bot_app.app)
        self.client.__enter__()  # 觸發 lifespan（建表）
        reset_db()
        bot_dispatch.reset_rate_limits()

    def tearDown(self) -> None:
        self.client.__exit__(None, None, None)
        for name in [name for name in bot_registry.TOOLS if name.startswith("x_")]:
            del bot_registry.TOOLS[name]
        bot_dispatch.reset_rate_limits()

    def _register(self) -> None:
        calls = self.calls

        @bot_registry.tool("x_read", scope="ledger:read", description="讀", input_schema=OBJECT)
        async def x_read(ctx, args):
            calls.append(("x_read", args))
            return {"echo": args, "userId": ctx.user_id}

        @bot_registry.tool(
            "x_write", scope="ledger:write", description="寫", input_schema=OBJECT, write=True
        )
        async def x_write(ctx, args):
            if args.get("reject"):
                raise BotToolError("金額必須大於 0")
            calls.append(("x_write", args))
            record_id = f"exp-{len(calls)}"
            ctx.mark_created("expense", record_id)
            return {"id": record_id, "args": args, "pair": (1, 2)}

        @bot_registry.tool(
            "x_other_write", scope="ledger:write", description="寫", input_schema=OBJECT, write=True
        )
        async def x_other_write(ctx, args):
            calls.append(("x_other_write", args))
            return {"ok": True}

        @bot_registry.tool(
            "x_portfolio_write",
            scope="portfolio:write",
            description="寫",
            input_schema=OBJECT,
            write=True,
        )
        async def x_portfolio_write(ctx, args):
            calls.append(("x_portfolio_write", args))
            return {"ok": True}

        @bot_registry.tool("x_summary", scope="summary:read", description="讀", input_schema=OBJECT)
        async def x_summary(ctx, args):
            return {"netWorth": 1}

        @bot_registry.tool("x_fail", scope="ledger:read", description="讀", input_schema=OBJECT)
        async def x_fail(ctx, args):
            raise BotToolError("工具說不行", args["code"])

        @bot_registry.tool(
            "x_boom", scope="ledger:write", description="寫", input_schema=OBJECT, write=True
        )
        async def x_boom(ctx, args):
            raise RuntimeError(LEAK)

        @bot_registry.tool("x_bad_result", scope="ledger:read", description="讀", input_schema=OBJECT)
        async def x_bad_result(ctx, args):
            return {"when": object()}

    # ── 小工具 ──────────────────────────────────────────────────────────

    def rest(self, raw: str, name: str, args: dict | None = None, key: str | None = None):
        headers = bearer(raw)
        if key is not None:
            headers["Idempotency-Key"] = key
        return self.client.post(f"/v1/tools/{name}", json=args or {}, headers=headers)

    def rpc(self, raw: str, method: str, params: dict | None = None, request_id: object = 1):
        message: dict = {"jsonrpc": "2.0", "method": method}
        if request_id is not None:
            message["id"] = request_id
        if params is not None:
            message["params"] = params
        return self.client.post("/mcp", json=message, headers=bearer(raw))

    def mcp_call(self, raw: str, name: str, args: dict | None = None) -> tuple[bool, dict]:
        """呼叫工具，回傳 (isError, 內容解析後的物件)。"""
        response = self.rpc(raw, "tools/call", {"name": name, "arguments": args or {}})
        self.assertEqual(response.status_code, 200)
        result = response.json()["result"]
        self.assertEqual(result["content"][0]["type"], "text")
        return result["isError"], json.loads(result["content"][0]["text"])

    def rows(self, model):
        async def _go():
            async with db.session_factory()() as session:
                return (await session.execute(select(model))).scalars().all()

        return run(_go())

    def x_names(self, tools: list[dict]) -> set[str]:
        return {tool["name"] for tool in tools if tool["name"].startswith("x_")}


class AuthTest(BotAppCase):
    def protected(self, headers: dict[str, str]):
        return [
            self.client.get("/v1/tools", headers=headers),
            self.client.get("/v1/openapi.json", headers=headers),
            self.client.post("/v1/tools/x_read", json={}, headers=headers),
            self.client.post(
                "/mcp", json={"jsonrpc": "2.0", "id": 1, "method": "initialize"}, headers=headers
            ),
            self.client.post(
                "/mcp", json={"jsonrpc": "2.0", "id": 1, "method": "tools/list"}, headers=headers
            ),
        ]

    def assert_all_401(self, headers: dict[str, str]) -> None:
        for response in self.protected(headers):
            self.assertEqual(response.status_code, 401, response.request.url)
            # 不說原因：每一種被拒絕的情況，回應內容都一模一樣
            self.assertEqual(response.json(), {"error": {"code": "unauthorized", "message": "未授權"}})
            self.assertEqual(response.headers["www-authenticate"], "Bearer")
        self.assertEqual(self.calls, [])

    def test_healthz_needs_no_token_and_reveals_nothing(self) -> None:
        response = self.client.get("/healthz")
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json(), {"ok": True})

    def test_missing_malformed_and_unknown_tokens_are_401(self) -> None:
        raw, _, _ = issue(scopes=LEDGER)
        for headers in (
            {},
            {"Authorization": ""},
            {"Authorization": raw},  # 少了 Bearer
            {"Authorization": f"Basic {raw}"},
            {"Authorization": "Bearer "},
            bearer("mwb_not-a-real-token"),
            bearer(raw + "x"),
            bearer(raw[len(bot_store.TOKEN_PREFIX) :]),  # 少了前綴
            {"X-Api-Key": raw},
        ):
            with self.subTest(headers=headers):
                self.assert_all_401(headers)
        # token 放在網址上也不行
        self.assertEqual(self.client.get(f"/v1/tools?token={raw}").status_code, 401)

    def test_revoked_token_is_401(self) -> None:
        raw, token_id, user_id = issue(scopes=LEDGER)
        self.assertEqual(self.rest(raw, "x_read").status_code, 200)
        self.calls.clear()

        async def _revoke():
            async with db.session_factory()() as session:
                await bot_store.revoke_token(session, user_id, token_id)
                await session.commit()

        run(_revoke())
        self.assert_all_401(bearer(raw))

    def test_token_stops_working_when_allowed_email_changes(self) -> None:
        raw, _, _ = issue(scopes=LEDGER)
        other = dataclasses.replace(bot_dispatch.get_settings(), allowed_email="someone.else@example.com")
        with patch.object(bot_dispatch, "get_settings", return_value=other):
            self.assert_all_401(bearer(raw))

    def test_successful_call_updates_last_used_at(self) -> None:
        raw, _, _ = issue(scopes=LEDGER)
        self.assertIsNone(self.rows(ApiToken)[0].last_used_at)
        self.assertEqual(self.rest(raw, "x_fail", {"code": "not_found"}).status_code, 404)
        self.assertIsNone(self.rows(ApiToken)[0].last_used_at)
        self.assertEqual(self.rest(raw, "x_read").status_code, 200)
        self.assertIsNotNone(self.rows(ApiToken)[0].last_used_at)


class CredentialIsolationTest(BotAppCase):
    """三套憑證互不相通：bot token、agent token、session（cookie 與 bearer）。"""

    def setUp(self) -> None:
        super().setUp()
        self.main = TestClient(main_app)
        self.main.__enter__()
        reset_db()

    def tearDown(self) -> None:
        forget_google()
        self.main.__exit__(None, None, None)
        super().tearDown()

    def bot_endpoints(self, **kwargs):
        return [
            self.client.get("/v1/tools", **kwargs),
            self.client.get("/v1/openapi.json", **kwargs),
            self.client.post("/v1/tools/x_read", json={}, **kwargs),
            self.client.post("/v1/tools/x_write", json={}, **kwargs),
            self.client.post("/mcp", json={"jsonrpc": "2.0", "id": 1, "method": "tools/list"}, **kwargs),
            self.client.post(
                "/mcp",
                json={"jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": {"name": "x_write"}},
                **kwargs,
            ),
        ]

    def test_bot_token_cannot_reach_any_main_api_route(self) -> None:
        raw, _, _ = issue(scopes=bot_store.SCOPES)
        self.assertEqual(self.rest(raw, "x_read").status_code, 200)  # 這把 token 確實有效

        checked = 0
        for route in main_app.routes:
            if not isinstance(route, APIRoute) or not route.path.startswith("/api/"):
                continue
            if route.path.startswith("/api/health"):
                continue  # 公開的健康檢查，不需要也不接受任何憑證
            path = re.sub(r"\{[^}]+\}", "x", route.path)
            for method in sorted(route.methods - {"HEAD", "OPTIONS"}):
                body = {"json": {}} if method in ("POST", "PUT", "PATCH") else {}
                response = self.main.request(method, path, headers=bearer(raw), **body)
                self.assertEqual(response.status_code, 401, f"{method} {route.path}")
                checked += 1
        # 路由表真的被走過一遍，而不是條件寫錯、一條都沒測到
        self.assertGreater(checked, 30)
        self.assertEqual(self.main.post("/auth/logout", headers=bearer(raw)).status_code, 200)
        self.assertEqual(self.rest(raw, "x_read").status_code, 200)  # 主服務的登出撤不掉 bot token

    def test_agent_token_cannot_reach_bot_app(self) -> None:
        self.assertEqual(self.main.post("/api/agent/heartbeat", headers=AGENT_HEADERS).status_code, 200)
        for response in self.bot_endpoints(headers=AGENT_HEADERS):
            self.assertEqual(response.status_code, 401, response.request.url)
        self.assertEqual(self.calls, [])

    def test_session_cookie_cannot_reach_bot_app(self) -> None:
        use_google(OWNER)
        self.main.get("/auth/callback", follow_redirects=False)
        self.assertEqual(self.main.get("/api/me").status_code, 200)  # cookie 確實有效
        self.assertTrue(dict(self.main.cookies))

        self.client.cookies.update(self.main.cookies)
        for response in self.bot_endpoints():
            self.assertEqual(response.status_code, 401, response.request.url)
        self.assertEqual(self.calls, [])

    def test_session_bearer_cannot_reach_bot_app(self) -> None:
        async def _issue() -> str:
            async with db.session_factory()() as session:
                user = await auth.get_or_create_user(session, OWNER_EMAIL)
                raw = await auth.issue_session_token(session, user, days=1)
                await session.commit()
                return raw

        raw = run(_issue())
        self.assertEqual(self.main.get("/api/me", headers=bearer(raw)).status_code, 200)
        for response in self.bot_endpoints(headers=bearer(raw)):
            self.assertEqual(response.status_code, 401, response.request.url)
        self.assertEqual(self.calls, [])


class ScopeTest(BotAppCase):
    def test_tool_outside_scope_is_forbidden_on_both_transports(self) -> None:
        raw, _, _ = issue(scopes=("ledger:read",))

        response = self.rest(raw, "x_write")
        self.assertEqual(response.status_code, 403)
        self.assertEqual(response.json()["error"]["code"], "forbidden")
        for name in ("x_portfolio_write", "x_summary"):
            self.assertEqual(self.rest(raw, name).status_code, 403)

        is_error, payload = self.mcp_call(raw, "x_write")
        self.assertTrue(is_error)
        self.assertEqual(payload["error"]["code"], "forbidden")

        self.assertEqual(self.calls, [])
        self.assertEqual(self.rows(BotAction), [])

    def test_scope_matrix(self) -> None:
        tools = {
            "x_read": "ledger:read",
            "x_write": "ledger:write",
            "x_portfolio_write": "portfolio:write",
            "x_summary": "summary:read",
        }
        for scope in bot_store.SCOPES:
            raw, _, _ = issue(label=scope, scopes=(scope,))
            for name, needed in tools.items():
                with self.subTest(scope=scope, tool=name):
                    self.assertEqual(self.rest(raw, name).status_code, 200 if scope == needed else 403)

    def test_listings_only_show_tools_the_token_can_use(self) -> None:
        raw, _, _ = issue(scopes=("ledger:read", "summary:read"))
        expected = {"x_read", "x_fail", "x_bad_result", "x_summary"}

        rest = self.client.get("/v1/tools", headers=bearer(raw)).json()["tools"]
        self.assertEqual(self.x_names(rest), expected)
        self.assertTrue(all(tool["scope"] in ("ledger:read", "summary:read") for tool in rest))

        mcp = self.rpc(raw, "tools/list").json()["result"]["tools"]
        self.assertEqual(self.x_names(mcp), expected)

        paths = self.client.get("/v1/openapi.json", headers=bearer(raw)).json()["paths"]
        self.assertEqual(
            {path for path in paths if "/x_" in path}, {f"/v1/tools/{name}" for name in expected}
        )

        everything, _, _ = issue(label="all", scopes=bot_store.SCOPES)
        listed = self.x_names(self.rpc(everything, "tools/list").json()["result"]["tools"])
        self.assertIn("x_write", listed)
        self.assertIn("x_portfolio_write", listed)


class RateLimitTest(BotAppCase):
    def test_writes_are_limited_per_token_per_minute(self) -> None:
        raw, _, _ = issue(label="grok", scopes=LEDGER)
        other, _, _ = issue(label="other", scopes=LEDGER)
        now = [1000.0]

        with patch.object(bot_dispatch, "_clock", lambda: now[0]):
            for _ in range(bot_dispatch.WRITE_LIMIT):
                self.assertEqual(self.rest(raw, "x_write").status_code, 200)

            limited = self.rest(raw, "x_write")
            self.assertEqual(limited.status_code, 429)
            self.assertEqual(limited.json()["error"]["code"], "rate_limited")
            self.assertEqual(limited.headers["retry-after"], "60")
            is_error, payload = self.mcp_call(raw, "x_other_write")
            self.assertTrue(is_error)
            self.assertEqual(payload["error"]["code"], "rate_limited")
            self.assertEqual(len(self.calls), bot_dispatch.WRITE_LIMIT)

            # 讀取不受限；別把 token 的額度也不受影響
            self.assertEqual(self.rest(raw, "x_read").status_code, 200)
            self.assertEqual(self.rest(other, "x_write").status_code, 200)

            now[0] += bot_dispatch.WRITE_WINDOW_SECONDS - 1
            self.assertEqual(self.rest(raw, "x_write").status_code, 429)
            now[0] += 1
            self.assertEqual(self.rest(raw, "x_write").status_code, 200)

        self.assertEqual(len(self.rows(BotAction)), bot_dispatch.WRITE_LIMIT + 2)


class IdempotencyTest(BotAppCase):
    def test_rest_replay_runs_once_and_returns_the_same_result(self) -> None:
        raw, _, _ = issue(scopes=LEDGER)
        first = self.rest(raw, "x_write", {"note": "午餐"}, key="k-1")
        again = self.rest(raw, "x_write", {"note": "午餐"}, key="k-1")

        self.assertEqual(first.status_code, 200)
        self.assertEqual(again.status_code, 200)
        self.assertEqual(first.json(), again.json())
        self.assertEqual(first.content, again.content)
        self.assertEqual(len(self.calls), 1)
        self.assertEqual(len(self.rows(BotAction)), 1)
        self.assertEqual(len(self.rows(BotRecord)), 1)

    def test_mcp_replay_uses_the_argument_and_hides_it_from_the_handler(self) -> None:
        raw, _, _ = issue(scopes=LEDGER)
        args = {"note": "午餐", "idempotencyKey": "k-1"}
        first = self.mcp_call(raw, "x_write", args)
        again = self.mcp_call(raw, "x_write", args)

        self.assertEqual(first, again)
        self.assertFalse(first[0])
        self.assertEqual(self.calls, [("x_write", {"note": "午餐"})])
        self.assertEqual(first[1]["args"], {"note": "午餐"})
        # 兩種傳輸共用同一份紀錄：MCP 記的鍵，REST 重送也認得
        self.assertEqual(self.rest(raw, "x_write", {"note": "午餐"}, key="k-1").json(), first[1])
        self.assertEqual(len(self.calls), 1)

    def test_same_key_on_another_token_is_independent(self) -> None:
        raw, first_id, _ = issue(label="grok", scopes=LEDGER)
        other, second_id, _ = issue(label="other", scopes=LEDGER)

        mine = self.rest(raw, "x_write", {"note": "a"}, key="shared").json()
        theirs = self.rest(other, "x_write", {"note": "b"}, key="shared").json()

        self.assertEqual(len(self.calls), 2)
        self.assertNotEqual(mine["id"], theirs["id"])
        self.assertEqual(theirs["args"], {"note": "b"})
        self.assertEqual({row.token_id for row in self.rows(BotAction)}, {first_id, second_id})

    def test_without_a_key_nothing_is_deduplicated(self) -> None:
        raw, _, _ = issue(scopes=LEDGER)
        self.rest(raw, "x_write", {"note": "a"})
        self.rest(raw, "x_write", {"note": "a"})
        self.assertEqual(len(self.calls), 2)
        self.assertEqual([row.idempotency_key for row in self.rows(BotAction)], [None, None])

    def test_failed_call_does_not_consume_the_key(self) -> None:
        raw, _, _ = issue(scopes=LEDGER)
        self.assertEqual(self.rest(raw, "x_write", {"reject": True}, key="k-1").status_code, 400)
        self.assertEqual(self.rows(BotAction), [])
        self.assertEqual(self.rest(raw, "x_write", {"note": "修正後"}, key="k-1").status_code, 200)
        self.assertEqual(len(self.calls), 1)

    def test_key_reused_on_another_tool_or_malformed_is_rejected(self) -> None:
        raw, _, _ = issue(scopes=LEDGER)
        self.assertEqual(self.rest(raw, "x_write", key="k-1").status_code, 200)

        reused = self.rest(raw, "x_other_write", key="k-1")
        self.assertEqual(reused.status_code, 400)
        self.assertEqual(reused.json()["error"]["code"], "invalid_request")

        self.assertEqual(self.rest(raw, "x_write", key="x" * 201).status_code, 400)
        self.assertEqual(self.rest(raw, "x_write", key="  ").status_code, 400)
        is_error, payload = self.mcp_call(raw, "x_write", {"idempotencyKey": 123})
        self.assertTrue(is_error)
        self.assertEqual(payload["error"]["code"], "invalid_request")
        self.assertEqual(len(self.calls), 1)

    def test_concurrent_replays_run_once(self) -> None:
        """兩個帶同一把鍵的請求同時進來：不能兩個都查不到紀錄、兩個都執行。"""
        import asyncio

        _, token_id, user_id = issue(scopes=LEDGER)
        caller = bot_dispatch.Caller(token_id, user_id, frozenset(LEDGER))
        started = 0

        @bot_registry.tool(
            "x_slow_write", scope="ledger:write", description="寫", input_schema=OBJECT, write=True
        )
        async def x_slow_write(ctx, args):
            nonlocal started
            started += 1
            await asyncio.sleep(0.05)
            return {"run": started}

        async def _one():
            async with db.session_factory()() as session:
                return await bot_dispatch.call(session, caller, "x_slow_write", {}, "k-1")

        async def _go():
            return await asyncio.gather(_one(), _one(), _one())

        results = run(_go())
        self.assertEqual(started, 1)
        self.assertEqual(results, [{"run": 1}] * 3)
        self.assertEqual(len(self.rows(BotAction)), 1)

    def test_only_write_tools_advertise_the_key(self) -> None:
        raw, _, _ = issue(scopes=LEDGER)
        tools = {tool["name"]: tool for tool in self.rpc(raw, "tools/list").json()["result"]["tools"]}

        self.assertIn("idempotencyKey", tools["x_write"]["inputSchema"]["properties"])
        self.assertIn("note", tools["x_write"]["inputSchema"]["properties"])
        self.assertNotIn("idempotencyKey", tools["x_read"]["inputSchema"]["properties"])
        self.assertEqual(tools["x_write"]["annotations"], {"readOnlyHint": False})
        self.assertEqual(tools["x_read"]["annotations"], {"readOnlyHint": True})
        # 加欄位用的是複本，登記表裡那份 schema 沒被改到
        self.assertNotIn("idempotencyKey", bot_registry.TOOLS["x_write"].input_schema["properties"])
        self.assertNotIn("idempotencyKey", OBJECT["properties"])

        # 讀取工具不認這個欄位，原樣交給 handler
        self.mcp_call(raw, "x_read", {"idempotencyKey": "k"})
        self.assertEqual(self.calls, [("x_read", {"idempotencyKey": "k"})])


class AuditTest(BotAppCase):
    def test_write_leaves_an_audit_row_and_registers_ownership(self) -> None:
        raw, token_id, _ = issue(label="grok", scopes=LEDGER)
        _, other_id, _ = issue(label="other", scopes=LEDGER)
        result = self.rest(raw, "x_write", {"note": "午餐"}, key="k-1").json()

        (action,) = self.rows(BotAction)
        self.assertEqual(action.token_id, token_id)
        self.assertEqual(action.tool, "x_write")
        self.assertEqual(action.idempotency_key, "k-1")
        self.assertEqual(action.result, result)

        (record,) = self.rows(BotRecord)
        self.assertEqual((record.kind, record.record_id, record.token_id), ("expense", result["id"], token_id))

        async def _owns():
            async with db.session_factory()() as session:
                return (
                    await bot_store.owns(session, token_id, "expense", result["id"]),
                    await bot_store.owns(session, other_id, "expense", result["id"]),
                )

        self.assertEqual(run(_owns()), (True, False))

    def test_reads_and_failed_writes_leave_no_audit_row(self) -> None:
        raw, _, _ = issue(scopes=LEDGER)
        self.assertEqual(self.rest(raw, "x_read").status_code, 200)
        self.assertEqual(self.rest(raw, "x_write", {"reject": True}).status_code, 400)
        self.assertEqual(self.rest(raw, "x_fail", {"code": "conflict"}).status_code, 409)
        with self.assertLogs("mywallet.bot", level="ERROR"):
            self.assertEqual(self.rest(raw, "x_boom").status_code, 503)
        self.assertEqual(self.rows(BotAction), [])
        self.assertEqual(self.rows(BotRecord), [])


class CallLogTest(BotAppCase):
    """MCP 的工具層錯誤是 200 ＋ `isError`，只有這行 log 看得出成敗。"""

    SECRET_NOTE = "note-value-that-must-not-be-logged"

    def test_logs_tool_token_and_result_code_but_never_arguments(self) -> None:
        raw, token_id, _ = issue(scopes=LEDGER)
        note = {"note": self.SECRET_NOTE}
        with self.assertLogs("mywallet.bot.calls", level="INFO") as logs:
            self.assertEqual(self.mcp_call(raw, "x_read", note)[0], False)
            self.assertEqual(self.mcp_call(raw, "x_write", {**note, "reject": True})[0], True)
            self.assertEqual(self.mcp_call(raw, "x_summary", note)[0], True)
            self.assertEqual(self.mcp_call(raw, "x_missing", note)[0], True)
            self.assertEqual(self.rest(raw, "x_fail", {"code": "conflict"}).status_code, 409)
        self.assertEqual(
            [line.split(":", 2)[2] for line in logs.output],
            [
                f"tools/call tool='x_read' token={token_id} result=ok",
                f"tools/call tool='x_write' token={token_id} result=invalid_request",
                f"tools/call tool='x_summary' token={token_id} result=forbidden",
                f"tools/call tool='x_missing' token={token_id} result=not_found",
                f"tools/call tool='x_fail' token={token_id} result=conflict",
            ],
        )
        self.assertNotIn(self.SECRET_NOTE, "\n".join(logs.output))
        self.assertNotIn(raw, "\n".join(logs.output))

    def test_unexpected_error_is_logged_as_unavailable(self) -> None:
        raw, token_id, _ = issue(scopes=LEDGER)
        with self.assertLogs("mywallet.bot", level="ERROR"):
            with self.assertLogs("mywallet.bot.calls", level="INFO") as logs:
                self.mcp_call(raw, "x_boom")
        self.assertEqual(
            logs.output,
            [f"INFO:mywallet.bot.calls:tools/call tool='x_boom' token={token_id} result=unavailable"],
        )
        self.assertNotIn(LEAK, "\n".join(logs.output))

    def test_client_supplied_tool_name_is_truncated(self) -> None:
        raw, _, _ = issue(scopes=LEDGER)
        with self.assertLogs("mywallet.bot.calls", level="INFO") as logs:
            self.mcp_call(raw, "y" * 5000)
        self.assertIn("y" * bot_dispatch.MAX_LOGGED_NAME + "'", logs.output[0])
        self.assertNotIn("y" * (bot_dispatch.MAX_LOGGED_NAME + 1), logs.output[0])

    def test_lifespan_enables_info_once_without_touching_root(self) -> None:
        calls = bot_dispatch.call_log
        root_level = logging.getLogger().level
        # setUp 已經跑過一次 lifespan；再啟動一次也不能多掛一個 handler
        with TestClient(bot_app.app):
            pass
        self.assertEqual(calls.level, logging.INFO)
        self.assertEqual(len(calls.handlers), 1)
        self.assertFalse(calls.propagate)
        self.assertEqual(logging.getLogger().level, root_level)


class UnexpectedErrorTest(BotAppCase):
    def test_unexpected_exception_is_unavailable_and_does_not_leak(self) -> None:
        raw, _, _ = issue(scopes=LEDGER)

        with self.assertLogs("mywallet.bot", level="ERROR") as logs:
            response = self.rest(raw, "x_boom", key="k-1")
        self.assertEqual(response.status_code, 503)
        self.assertEqual(
            response.json(),
            {"error": {"code": "unavailable", "message": bot_dispatch.UNAVAILABLE_MESSAGE}},
        )
        self.assertNotIn(LEAK, response.text)
        self.assertNotIn("RuntimeError", response.text)
        # 細節留在伺服器 log，查問題的人看得到
        self.assertIn(LEAK, "\n".join(logs.output))

        with self.assertLogs("mywallet.bot", level="ERROR"):
            response = self.rpc(raw, "tools/call", {"name": "x_boom", "arguments": {}})
        self.assertNotIn(LEAK, response.text)
        result = response.json()["result"]
        self.assertTrue(result["isError"])
        self.assertEqual(json.loads(result["content"][0]["text"])["error"]["code"], "unavailable")

    def test_unserializable_result_is_unavailable(self) -> None:
        raw, _, _ = issue(scopes=LEDGER)
        with self.assertLogs("mywallet.bot", level="ERROR"):
            response = self.rest(raw, "x_bad_result")
        self.assertEqual(response.status_code, 503)
        self.assertNotIn("object", response.text)

    def test_audit_failure_after_the_write_is_reported_not_swallowed(self) -> None:
        raw, _, _ = issue(scopes=LEDGER)
        with patch.object(bot_store, "record_action", side_effect=RuntimeError(LEAK)):
            with self.assertLogs("mywallet.bot", level="ERROR"):
                response = self.rest(raw, "x_write", key="k-1")
        self.assertEqual(response.status_code, 503)
        self.assertNotIn(LEAK, response.text)
        self.assertIn("不要直接重送", response.json()["error"]["message"])


class McpTest(BotAppCase):
    def setUp(self) -> None:
        super().setUp()
        self.raw, _, _ = issue(scopes=LEDGER)

    def test_initialize_negotiates_the_protocol_version(self) -> None:
        for wanted, expected in (
            ("2025-06-18", "2025-06-18"),
            ("2025-03-26", "2025-03-26"),
            ("2024-11-05", "2024-11-05"),
            ("2099-01-01", bot_app.MCP_VERSIONS[0]),  # 不認得：回我們最新的
            (None, bot_app.MCP_VERSIONS[0]),
        ):
            with self.subTest(wanted=wanted):
                params = {"capabilities": {}, "clientInfo": {"name": "t", "version": "1"}}
                if wanted:
                    params["protocolVersion"] = wanted
                response = self.rpc(self.raw, "initialize", params, request_id="init-1")
                self.assertEqual(response.status_code, 200)
                self.assertEqual(response.headers["content-type"], "application/json")
                body = response.json()
                self.assertEqual((body["jsonrpc"], body["id"]), ("2.0", "init-1"))
                self.assertEqual(body["result"]["protocolVersion"], expected)
                self.assertEqual(body["result"]["capabilities"], {"tools": {"listChanged": False}})
                self.assertEqual(body["result"]["serverInfo"]["name"], "mywallet-bot")
        # 無狀態：不發 session id
        self.assertNotIn("mcp-session-id", response.headers)

    def test_ping_and_notifications(self) -> None:
        self.assertEqual(self.rpc(self.raw, "ping", request_id=7).json(), {"jsonrpc": "2.0", "id": 7, "result": {}})

        for method in ("notifications/initialized", "notifications/cancelled"):
            response = self.rpc(self.raw, method, request_id=None)
            self.assertEqual(response.status_code, 202)
            self.assertEqual(response.content, b"")
        # client 對伺服器的回覆也只是收下
        response = self.client.post(
            "/mcp", json={"jsonrpc": "2.0", "id": 1, "result": {}}, headers=bearer(self.raw)
        )
        self.assertEqual(response.status_code, 202)

    def test_tools_call_without_an_id_never_runs_the_tool(self) -> None:
        response = self.rpc(self.raw, "tools/call", {"name": "x_write", "arguments": {}}, request_id=None)
        self.assertEqual(response.status_code, 202)
        self.assertEqual(self.calls, [])
        self.assertEqual(self.rows(BotAction), [])

    def test_tools_list_and_call(self) -> None:
        tools = self.rpc(self.raw, "tools/list").json()["result"]["tools"]
        listed = {tool["name"]: tool for tool in tools}
        self.assertEqual(listed["x_read"]["description"], "讀")
        self.assertEqual(listed["x_read"]["inputSchema"], OBJECT)

        is_error, payload = self.mcp_call(self.raw, "x_read", {"note": "中文"})
        self.assertFalse(is_error)
        self.assertEqual(payload["echo"], {"note": "中文"})
        # arguments 可以省略
        response = self.rpc(self.raw, "tools/call", {"name": "x_read"})
        self.assertFalse(response.json()["result"]["isError"])
        # 中文不轉成 \uXXXX，模型讀起來才是字
        response = self.rpc(self.raw, "tools/call", {"name": "x_read", "arguments": {"note": "午餐"}})
        self.assertIn("午餐", response.json()["result"]["content"][0]["text"])

    def test_tool_errors_are_is_error_results_not_protocol_errors(self) -> None:
        for name, args, code in (
            ("x_fail", {"code": "not_found"}, "not_found"),
            ("x_fail", {"code": "conflict"}, "conflict"),
            ("x_fail", {"code": "not_owned"}, "not_owned"),
            ("x_write", {"reject": True}, "invalid_request"),
            ("x_no_such_tool", {}, "not_found"),
            ("x_portfolio_write", {}, "forbidden"),
        ):
            with self.subTest(tool=name, code=code):
                response = self.rpc(self.raw, "tools/call", {"name": name, "arguments": args})
                self.assertEqual(response.status_code, 200)
                body = response.json()
                self.assertNotIn("error", body)
                self.assertTrue(body["result"]["isError"])
                payload = json.loads(body["result"]["content"][0]["text"])
                self.assertEqual(set(payload), {"error"})
                self.assertEqual(payload["error"]["code"], code)
                self.assertTrue(payload["error"]["message"])
        self.assertEqual(
            self.mcp_call(self.raw, "x_write", {"reject": True})[1]["error"]["message"], "金額必須大於 0"
        )

    def test_protocol_errors(self) -> None:
        headers = bearer(self.raw)

        response = self.client.post("/mcp", content=b"{not json", headers=headers)
        self.assertEqual(response.status_code, 400)
        self.assertEqual(response.json()["error"]["code"], -32700)

        response = self.client.post("/mcp", content=b"[" * 100_000, headers=headers)
        self.assertEqual(response.status_code, 400)

        for message in ({"id": 1, "method": "ping"}, {"jsonrpc": "2.0", "id": 1}, "ping", 5):
            with self.subTest(message=message):
                body = self.client.post("/mcp", json=message, headers=headers).json()
                self.assertEqual(body["error"]["code"], -32600)

        for method in ("resources/list", "prompts/list", "tools/delete", "no/such"):
            body = self.rpc(self.raw, method, request_id=3).json()
            self.assertEqual((body["id"], body["error"]["code"]), (3, -32601))

        for params in (None, {}, {"name": 5}, {"name": "x_read", "arguments": [1]}):
            with self.subTest(params=params):
                self.assertEqual(self.rpc(self.raw, "tools/call", params).json()["error"]["code"], -32602)
        self.assertEqual(self.calls, [])

    def test_batch(self) -> None:
        headers = bearer(self.raw)
        batch = [
            {"jsonrpc": "2.0", "method": "notifications/initialized"},
            {"jsonrpc": "2.0", "id": "a", "method": "ping"},
            {"jsonrpc": "2.0", "id": "b", "method": "tools/call", "params": {"name": "x_read"}},
        ]
        replies = self.client.post("/mcp", json=batch, headers=headers).json()
        self.assertEqual([reply["id"] for reply in replies], ["a", "b"])

        self.assertEqual(self.client.post("/mcp", json=[batch[0]], headers=headers).status_code, 202)
        self.assertEqual(self.client.post("/mcp", json=[], headers=headers).status_code, 400)
        too_many = [batch[1]] * (bot_app.MCP_MAX_BATCH + 1)
        self.assertEqual(self.client.post("/mcp", json=too_many, headers=headers).status_code, 400)

    def test_get_mcp_is_405(self) -> None:
        # 有沒有帶 token 都一樣：這個伺服器不提供 SSE 串流
        for headers in ({}, bearer(self.raw)):
            response = self.client.get("/mcp", headers={**headers, "Accept": "text/event-stream"})
            self.assertEqual(response.status_code, 405)
            self.assertEqual(response.headers["allow"], "POST")
        self.assertEqual(self.client.delete("/mcp", headers=bearer(self.raw)).status_code, 405)


class RestTest(BotAppCase):
    def setUp(self) -> None:
        super().setUp()
        self.raw, _, self.user_id = issue(scopes=LEDGER)

    def test_call_returns_the_tool_result(self) -> None:
        response = self.rest(self.raw, "x_read", {"note": "午餐"})
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json(), {"echo": {"note": "午餐"}, "userId": self.user_id})
        # 沒有參數的工具可以不帶 body
        response = self.client.post("/v1/tools/x_read", headers=bearer(self.raw))
        self.assertEqual(response.json()["echo"], {})

    def test_error_codes_map_to_status(self) -> None:
        for code, status in (
            ("invalid_request", 400),
            ("forbidden", 403),
            ("not_owned", 403),
            ("not_found", 404),
            ("conflict", 409),
            ("rate_limited", 429),
            ("unavailable", 503),
        ):
            with self.subTest(code=code):
                response = self.rest(self.raw, "x_fail", {"code": code})
                self.assertEqual(response.status_code, status)
                self.assertEqual(response.json(), {"error": {"code": code, "message": "工具說不行"}})
        self.assertEqual(set(bot_app.STATUS), {
            "invalid_request", "forbidden", "not_owned", "not_found", "conflict", "rate_limited", "unavailable",
        })

    def test_unknown_tool_and_bad_bodies(self) -> None:
        headers = bearer(self.raw)
        response = self.rest(self.raw, "x_no_such_tool")
        self.assertEqual(response.status_code, 404)
        self.assertEqual(response.json()["error"]["code"], "not_found")

        for content in (b"{not json", b"[1, 2]", b'"text"', b"5", b"null"):
            with self.subTest(content=content):
                response = self.client.post("/v1/tools/x_read", content=content, headers=headers)
                self.assertEqual(response.status_code, 400)
                self.assertEqual(response.json()["error"]["code"], "invalid_request")
        self.assertEqual(self.calls, [])

    def test_oversize_body_is_rejected(self) -> None:
        response = self.client.post(
            "/v1/tools/x_read", content=b"x" * (bot_app.MAX_BODY_BYTES + 1), headers=bearer(self.raw)
        )
        self.assertEqual(response.status_code, 413)

    def test_openapi_is_generated_from_the_registry(self) -> None:
        document = self.client.get("/v1/openapi.json", headers=bearer(self.raw)).json()
        self.assertEqual(document["openapi"], "3.1.0")
        self.assertEqual(document["security"], [{"bearer": []}])

        write = document["paths"]["/v1/tools/x_write"]["post"]
        self.assertEqual(write["operationId"], "x_write")
        self.assertEqual(write["requestBody"]["content"]["application/json"]["schema"], OBJECT)
        self.assertEqual([p["name"] for p in write["parameters"]], ["Idempotency-Key"])
        self.assertNotIn("parameters", document["paths"]["/v1/tools/x_read"]["post"])

    def test_no_builtin_docs_no_frontend_no_main_routes(self) -> None:
        for path in ("/docs", "/redoc", "/openapi.json", "/", "/index.html", "/assets/x.js"):
            self.assertEqual(self.client.get(path, headers=bearer(self.raw)).status_code, 404, path)
        for path in ("/api/health", "/api/me", "/api/snapshot", "/api/agent/export", "/auth/login"):
            self.assertEqual(self.client.get(path, headers=bearer(self.raw)).status_code, 404, path)
        # 路由表就這麼幾條；多出一條都要是刻意的
        routes = {(route.path, tuple(sorted(route.methods))) for route in bot_app.app.routes}
        self.assertEqual(
            routes,
            {
                ("/healthz", ("GET",)),
                ("/mcp", ("POST",)),
                ("/v1/tools", ("GET",)),
                ("/v1/tools/{name}", ("POST",)),
                ("/v1/openapi.json", ("GET",)),
                ("/.well-known/oauth-protected-resource", ("GET",)),
                ("/.well-known/oauth-protected-resource/mcp", ("GET",)),
                ("/.well-known/oauth-authorization-server", ("GET",)),
                ("/oauth/authorize", ("GET",)),
                ("/oauth/token", ("POST",)),
            },
        )

    def test_responses_are_not_cacheable(self) -> None:
        response = self.rest(self.raw, "x_read")
        self.assertEqual(response.headers["cache-control"], "no-store")
        self.assertEqual(response.headers["x-content-type-options"], "nosniff")


BOT_URL = "https://bot.example.test:8443"
CALLBACK = "https://grok.com/oauth/callback"
VERIFIER = "v" * 64
CHALLENGE = (
    base64.urlsafe_b64encode(hashlib.sha256(VERIFIER.encode()).digest()).rstrip(b"=").decode()
)
OAUTH_PATHS = (
    ("GET", "/.well-known/oauth-protected-resource"),
    ("GET", "/.well-known/oauth-protected-resource/mcp"),
    ("GET", "/.well-known/oauth-authorization-server"),
    ("GET", "/oauth/authorize"),
    ("POST", "/oauth/token"),
)


class OAuthTest(BotAppCase):
    """只會走 OAuth 的 bot：client_id = token id、client_secret = `mwb_` 明文。"""

    def setUp(self) -> None:
        super().setUp()
        bot_oauth.reset()
        self.raw, self.token_id, _ = issue(scopes=LEDGER)
        cfg = dataclasses.replace(bot_app.get_settings(), bot_base_url=BOT_URL)
        patcher = patch.object(bot_app, "get_settings", return_value=cfg)
        patcher.start()
        self.addCleanup(patcher.stop)
        self.addCleanup(bot_oauth.reset)

    def authorize(self, **overrides):
        params = {
            "response_type": "code",
            "client_id": self.token_id,
            "redirect_uri": CALLBACK,
            "state": "st-1",
            "code_challenge": CHALLENGE,
            "code_challenge_method": "S256",
        }
        params.update(overrides)
        params = {key: value for key, value in params.items() if value is not None}
        return self.client.get("/oauth/authorize", params=params, follow_redirects=False)

    def code(self, **overrides) -> str:
        response = self.authorize(**overrides)
        self.assertEqual(response.status_code, 302, response.text)
        return parse_qs(urlsplit(response.headers["location"]).query)["code"][0]

    def exchange(self, code: str, *, headers: dict | None = None, **overrides):
        form = {
            "grant_type": "authorization_code",
            "code": code,
            "redirect_uri": CALLBACK,
            "code_verifier": VERIFIER,
            "client_id": self.token_id,
            "client_secret": self.raw,
        }
        form.update(overrides)
        form = {key: value for key, value in form.items() if value is not None}
        return self.client.post("/oauth/token", data=form, headers=headers or {})

    def test_disabled_without_a_base_url(self) -> None:
        cfg = dataclasses.replace(bot_app.get_settings(), bot_base_url="")
        with patch.object(bot_app, "get_settings", return_value=cfg):
            for method, path in OAUTH_PATHS:
                response = self.client.request(method, path)
                self.assertEqual(response.status_code, 404, path)
            response = self.client.get("/v1/tools")
            self.assertEqual(response.headers["www-authenticate"], "Bearer")

    def test_metadata_points_at_the_public_url(self) -> None:
        resource = self.client.get("/.well-known/oauth-protected-resource").json()
        self.assertEqual(resource["resource"], f"{BOT_URL}/mcp")
        self.assertEqual(resource["authorization_servers"], [BOT_URL])
        server = self.client.get("/.well-known/oauth-authorization-server").json()
        self.assertEqual(server["issuer"], BOT_URL)
        self.assertEqual(server["authorization_endpoint"], f"{BOT_URL}/oauth/authorize")
        self.assertEqual(server["token_endpoint"], f"{BOT_URL}/oauth/token")
        self.assertEqual(server["code_challenge_methods_supported"], ["S256"])
        self.assertNotIn("none", server["token_endpoint_auth_methods_supported"])
        challenge = self.client.post("/mcp", json={}).headers["www-authenticate"]
        self.assertIn(f'{BOT_URL}/.well-known/oauth-protected-resource"', challenge)

    def test_full_flow_returns_a_token_that_works(self) -> None:
        response = self.authorize()
        self.assertEqual(response.status_code, 302)
        location = urlsplit(response.headers["location"])
        self.assertEqual(f"{location.scheme}://{location.netloc}{location.path}", CALLBACK)
        query = parse_qs(location.query)
        self.assertEqual(query["state"], ["st-1"])

        token = self.exchange(query["code"][0])
        self.assertEqual(token.status_code, 200, token.text)
        body = token.json()
        self.assertEqual(body["token_type"], "Bearer")
        self.assertEqual(body["scope"], "ledger:read ledger:write")
        self.assertEqual(token.headers["cache-control"], "no-store")
        tools = self.client.get("/v1/tools", headers=bearer(body["access_token"]))
        self.assertEqual(tools.status_code, 200)

        # 撤銷那把 token，OAuth 換到的 access token 也一起失效
        async def _revoke():
            async with db.session_factory()() as session:
                row = await session.get(ApiToken, self.token_id)
                await bot_store.revoke_token(session, row.user_id, self.token_id)
                await session.commit()

        run(_revoke())
        again = self.client.get("/v1/tools", headers=bearer(body["access_token"]))
        self.assertEqual(again.status_code, 401)

    def test_client_secret_basic(self) -> None:
        basic = base64.b64encode(f"{self.token_id}:{self.raw}".encode()).decode()
        token = self.exchange(
            self.code(),
            headers={"Authorization": f"Basic {basic}"},
            client_id=None,
            client_secret=None,
        )
        self.assertEqual(token.status_code, 200, token.text)

    def test_code_alone_is_useless(self) -> None:
        """授權端點不驗身分，所以拿到授權碼的人必須什麼都換不到。"""
        other_raw, other_id, _ = issue(label="other", scopes=LEDGER)
        cases = {
            "沒有 secret": {"client_secret": None},
            "錯的 secret": {"client_secret": "mwb_not-a-real-token"},
            "別把 token 的 secret": {"client_secret": other_raw},
            "agent token 當 secret": {"client_secret": _testenv.AGENT_TOKEN},
        }
        for label, overrides in cases.items():
            with self.subTest(label):
                code = self.code()
                response = self.exchange(code, **overrides)
                self.assertEqual(response.status_code, 401, response.text)
                self.assertEqual(response.json()["error"], "invalid_client")
                self.assertNotIn("access_token", response.text)
                # client 驗證失敗不會作廢授權碼：正確的 client 之後還換得到
                self.assertEqual(self.exchange(code).status_code, 200)
        # 另一把 token 用自己的 secret，也換不走發給這把 token 的授權碼
        stolen = self.exchange(self.code(), client_id=other_id, client_secret=other_raw)
        self.assertEqual(stolen.json()["error"], "invalid_grant")

    def test_invalid_grants(self) -> None:
        cases = {
            "PKCE 不符": {"code_verifier": "w" * 64},
            "沒有 verifier": {"code_verifier": None},
            "回呼網址不同": {"redirect_uri": "https://grok.com/other"},
        }
        for label, overrides in cases.items():
            with self.subTest(label):
                response = self.exchange(self.code(), **overrides)
                self.assertEqual(response.status_code, 400, response.text)
                self.assertEqual(response.json()["error"], "invalid_grant")
        self.assertEqual(self.exchange("not-a-code").json()["error"], "invalid_grant")

    def test_code_is_single_use_and_expires(self) -> None:
        code = self.code()
        self.assertEqual(self.exchange(code).status_code, 200)
        self.assertEqual(self.exchange(code).json()["error"], "invalid_grant")

        expired = self.code()
        with patch.object(bot_oauth.time, "monotonic", return_value=bot_oauth.time.monotonic() + 61):
            self.assertEqual(self.exchange(expired).json()["error"], "invalid_grant")

    def test_revoked_client_cannot_exchange(self) -> None:
        code = self.code()

        async def _revoke():
            async with db.session_factory()() as session:
                row = await session.get(ApiToken, self.token_id)
                await bot_store.revoke_token(session, row.user_id, self.token_id)
                await session.commit()

        run(_revoke())
        self.assertEqual(self.exchange(code).json()["error"], "invalid_client")

    def test_authorize_never_redirects_to_an_unlisted_host(self) -> None:
        for uri in (
            "https://evil.example/cb",
            "https://grok.com.evil.example/cb",
            "https://notgrok.com/cb",
            "http://grok.com/cb",
            "https://user:pw@grok.com/cb",
            "https://grok.com/cb#frag",
            "javascript:alert(1)",
            "",
        ):
            with self.subTest(uri=uri):
                response = self.authorize(redirect_uri=uri)
                self.assertEqual(response.status_code, 400, response.text)
                self.assertNotIn("location", response.headers)
        for uri in ("https://grok.com/cb?x=1", "https://auth.x.ai/callback"):
            with self.subTest(uri=uri):
                response = self.authorize(redirect_uri=uri)
                self.assertEqual(response.status_code, 302)
                self.assertTrue(response.headers["location"].startswith(uri))

    def test_authorize_rejects_bad_requests(self) -> None:
        self.assertEqual(self.authorize(client_id="not-a-bot-id").status_code, 400)
        cases = {
            "unsupported_response_type": {"response_type": "token"},
            "invalid_request": {"code_challenge_method": "plain"},
        }
        for error, overrides in cases.items():
            with self.subTest(error):
                response = self.authorize(**overrides)
                self.assertEqual(response.status_code, 302)
                query = parse_qs(urlsplit(response.headers["location"]).query)
                self.assertEqual(query["error"], [error])
                self.assertEqual(query["state"], ["st-1"])
                self.assertNotIn("code", query)
        missing = parse_qs(
            urlsplit(self.authorize(code_challenge=None).headers["location"]).query
        )
        self.assertEqual(missing["error"], ["invalid_request"])

    def test_authorize_does_not_reveal_which_tokens_exist(self) -> None:
        unknown = self.authorize(client_id="bot-00000000")
        self.assertEqual(unknown.status_code, 302)
        code = parse_qs(urlsplit(unknown.headers["location"]).query)["code"][0]
        response = self.exchange(code, client_id="bot-00000000")
        self.assertEqual(response.json()["error"], "invalid_client")

    def test_pending_codes_are_bounded(self) -> None:
        first = self.code()
        for _ in range(bot_oauth.MAX_PENDING):
            self.code()
        self.assertLessEqual(len(bot_oauth._codes), bot_oauth.MAX_PENDING)
        self.assertEqual(self.exchange(first).json()["error"], "invalid_grant")

    def test_token_endpoint_rejects_other_grants(self) -> None:
        response = self.exchange(self.code(), grant_type="client_credentials")
        self.assertEqual(response.json()["error"], "unsupported_grant_type")


class LifespanTest(unittest.TestCase):
    def test_refuses_to_start_without_its_own_settings(self) -> None:
        for blank in ({"database_url": ""}, {"allowed_email": ""}):
            cfg = dataclasses.replace(bot_app.get_settings(), **blank)
            with self.subTest(blank=blank), patch.object(bot_app, "get_settings", return_value=cfg):
                with self.assertRaises(RuntimeError):
                    TestClient(bot_app.app).__enter__()

    def test_starts_without_the_main_service_secrets(self) -> None:
        """compose 不給 bot 容器 Google OAuth、session 金鑰與 agent token 的雜湊。"""
        cfg = dataclasses.replace(
            bot_app.get_settings(),
            google_client_id="",
            google_client_secret="",
            session_secret="",
            agent_token_hash="",
        )
        self.assertTrue(cfg.missing())
        with patch.object(bot_app, "get_settings", return_value=cfg):
            with TestClient(bot_app.app) as client:
                self.assertEqual(client.get("/healthz").status_code, 200)


class TokenCliTest(BotAppCase):
    def cli(self, *argv: str) -> tuple[int, str]:
        out = io.StringIO()
        code = run(bot_tokens.execute(argv, out))
        return code, out.getvalue()

    def test_issue_list_revoke(self) -> None:
        code, issued = self.cli("issue", "--label", "grok", "--scopes", "ledger:write, ledger:read")
        self.assertEqual(code, 0)
        raw = re.search(r"mwb_[A-Za-z0-9_-]+", issued).group(0)
        token_id = re.search(r"bot-[0-9a-f]{8}", issued).group(0)
        self.assertEqual(issued.count(raw), 1)

        # 簽出來的 token 真的能用，而且只有被授予的權限
        self.assertEqual(self.rest(raw, "x_write").status_code, 200)
        self.assertEqual(self.rest(raw, "x_portfolio_write").status_code, 403)

        code, listed = self.cli("list")
        self.assertEqual(code, 0)
        self.assertIn(token_id, listed)
        self.assertIn("grok", listed)
        self.assertIn("ledger:read, ledger:write", listed)
        self.assertIn("有效", listed)
        self.assertNotIn(raw, listed)
        self.assertNotIn(bot_store.hash_token(raw), listed)

        self.assertEqual(self.cli("revoke", token_id)[0], 0)
        self.assertEqual(self.rest(raw, "x_write").status_code, 401)
        self.assertIn("已撤銷", self.cli("list")[1])
        self.assertEqual(self.cli("revoke", token_id)[0], 1)
        self.assertEqual(self.cli("revoke", "bot-00000000")[0], 1)

    def test_issue_rejects_unknown_scope_and_other_email(self) -> None:
        code, out = self.cli("issue", "--label", "grok", "--scopes", "ledger:write,orders:place")
        self.assertEqual(code, 1)
        self.assertNotIn("mwb_", out)

        for argv in (
            ("issue", "--label", "grok", "--scopes", "ledger:read", "--email", "someone.else@example.com"),
            ("--email", "someone.else@example.com", "list"),
        ):
            code, out = self.cli(*argv)
            self.assertEqual(code, 1)
            self.assertNotIn("mwb_", out)
        self.assertEqual(self.rows(ApiToken), [])

        code, out = self.cli("issue", "--label", "grok", "--scopes", "ledger:read", "--email", OWNER_EMAIL.upper())
        self.assertEqual(code, 0)
        self.assertIn("mwb_", out)

    def test_empty_list(self) -> None:
        code, out = self.cli("list")
        self.assertEqual(code, 0)
        self.assertIn("還沒有", out)


if __name__ == "__main__":
    unittest.main()
