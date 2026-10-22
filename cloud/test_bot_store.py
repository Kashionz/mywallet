"""bot 的 token、冪等與「誰建立的」紀錄；以及工具登記表的基本約束。"""

from __future__ import annotations

import unittest

import _testenv  # noqa: F401
from _testenv import run

from _bottest import fresh_db, issue

from app import bot_registry, bot_store, db
from app.bot_registry import BotContext, BotToolError


class BotStoreTest(unittest.TestCase):
    def setUp(self) -> None:
        fresh_db()

    def test_token_is_stored_hashed_and_found_by_plaintext(self) -> None:
        raw, token_id, user_id = issue(scopes=("ledger:write", "ledger:read"))
        self.assertTrue(raw.startswith(bot_store.TOKEN_PREFIX))

        async def _go():
            async with db.session_factory()() as session:
                row = await bot_store.find_token(session, raw)
                listed = await bot_store.list_tokens(session, user_id)
                return row, listed

        row, listed = run(_go())
        self.assertEqual(row.id, token_id)
        self.assertNotEqual(row.token_hash, raw)
        # 順序跟 SCOPES 走，不跟輸入走
        self.assertEqual(row.scopes, ["ledger:read", "ledger:write"])
        self.assertNotIn("tokenHash", listed[0])
        self.assertNotIn(raw, str(listed))

    def test_unknown_or_revoked_token_is_not_found(self) -> None:
        raw, token_id, user_id = issue()

        async def _go():
            async with db.session_factory()() as session:
                missing = await bot_store.find_token(session, "mwb_not-a-real-token")
                empty = await bot_store.find_token(session, "")
                revoked = await bot_store.revoke_token(session, user_id, token_id)
                again = await bot_store.revoke_token(session, user_id, token_id)
                await session.commit()
                after = await bot_store.find_token(session, raw)
                return missing, empty, revoked, again, after

        missing, empty, revoked, again, after = run(_go())
        self.assertIsNone(missing)
        self.assertIsNone(empty)
        self.assertTrue(revoked)
        self.assertFalse(again)
        self.assertIsNone(after)

    def test_issue_rejects_unknown_scope_and_empty_label(self) -> None:
        with self.assertRaises(bot_store.TokenError):
            issue(scopes=("ledger:write", "orders:place"))
        with self.assertRaises(bot_store.TokenError):
            issue(scopes=())
        with self.assertRaises(bot_store.TokenError):
            issue(label="  ")

    def test_idempotency_key_is_per_token(self) -> None:
        _, first, _ = issue(label="grok")
        _, second, _ = issue(label="other")

        async def _go():
            async with db.session_factory()() as session:
                await bot_store.record_action(
                    session, first, "add_ledger_entry", "k1", {"id": "exp-1"}, [("expense", "exp-1")]
                )
                await session.commit()
                mine = await bot_store.find_action(session, first, "k1")
                theirs = await bot_store.find_action(session, second, "k1")
                no_key = await bot_store.find_action(session, first, None)
                return mine, theirs, no_key

        mine, theirs, no_key = run(_go())
        self.assertEqual(mine.result, {"id": "exp-1"})
        self.assertIsNone(theirs)
        self.assertIsNone(no_key)

    def test_ownership_is_per_token_and_forgettable(self) -> None:
        _, first, user_id = issue(label="grok")
        _, second, _ = issue(label="other")

        async def _go():
            async with db.session_factory()() as session:
                ctx = BotContext(session, user_id, first, frozenset())
                other = BotContext(session, user_id, second, frozenset())
                await bot_store.mark_owned(session, first, "expense", "exp-1")
                await session.commit()
                owned = await ctx.owns("expense", "exp-1")
                foreign = await other.owns("expense", "exp-1")
                unknown = await ctx.owns("expense", "exp-missing")
                with self.assertRaises(BotToolError) as caught:
                    await other.require_owned("expense", "exp-1")
                await ctx.forget("expense", "exp-1")
                await session.commit()
                return owned, foreign, unknown, caught.exception.code, await ctx.owns("expense", "exp-1")

        owned, foreign, unknown, code, after = run(_go())
        self.assertTrue(owned)
        self.assertFalse(foreign)
        self.assertFalse(unknown)
        self.assertEqual(code, "not_owned")
        self.assertFalse(after)


class BotRegistryTest(unittest.TestCase):
    def test_tool_rejects_unknown_scope_bad_schema_and_duplicates(self) -> None:
        schema = {"type": "object", "properties": {}}
        with self.assertRaises(ValueError):
            bot_registry.tool("x_bad_scope", scope="orders:place", description="", input_schema=schema)
        with self.assertRaises(ValueError):
            bot_registry.tool(
                "x_bad_schema", scope="ledger:read", description="", input_schema={"type": "array"}
            )

        async def handler(ctx, args):
            return {}

        try:
            bot_registry.tool("x_dup", scope="ledger:read", description="", input_schema=schema)(handler)
            with self.assertRaises(ValueError):
                bot_registry.tool("x_dup", scope="ledger:read", description="", input_schema=schema)(handler)
        finally:
            bot_registry.TOOLS.pop("x_dup", None)

    def test_mark_created_rejects_unknown_kind(self) -> None:
        ctx = BotContext(None, 1, "bot-x", frozenset())
        ctx.mark_created("expense", "exp-1")
        ctx.mark_created("dividend_reward", "rew-1")
        self.assertEqual(ctx.created, [("expense", "exp-1"), ("dividend_reward", "rew-1")])
        with self.assertRaises(ValueError):
            ctx.mark_created("order", "o-1")


if __name__ == "__main__":
    unittest.main()
