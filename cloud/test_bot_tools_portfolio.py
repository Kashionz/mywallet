"""bot 的持倉工具：直接呼叫 handler，不經傳輸層與 dispatcher。

要守住的事：
- 寫入一律要 version，衝突回 conflict、缺漏回 invalid_request
- 只能刪改這把 token 自己建立的紀錄（另一把 token、使用者自己建的都不行）
- 記錄交易只是記帳，賣出要指定 lot；沒有任何移除持倉的工具
- get_portfolio 只回白名單欄位
"""

from __future__ import annotations

import inspect
import json
import unittest
from datetime import date, datetime, timedelta, timezone
from unittest import mock

import _testenv  # noqa: F401
from _testenv import run

from _bottest import call, fresh_db, issue

from app import (
    bot_registry,
    bot_tools_portfolio,
    broker_deal_store,
    db,
    liability_store,
    recurring_expense_store,
    reward_store,
    trade_store,
    write_store,
)
from app.bot_registry import TOOLS, BotToolError
from app.models import MarketState

READ_TOOLS = {
    "get_portfolio",
    "list_trades", "list_dividends", "list_fx_transfers", "list_repayments",
    "preview_trade", "preview_dividend", "preview_fx_transfer", "preview_repayment",
    "list_dividend_rewards",
    "get_upcoming_dues",
    "list_broker_deals",
}
WRITE_TOOLS = {
    "record_trade", "record_dividend", "record_fx_transfer", "record_repayment",
    "delete_trade", "delete_dividend", "delete_fx_transfer", "delete_repayment",
    "add_stock_holding", "update_stock_holding",
    "add_cash_account", "update_cash_account",
    "add_liability", "update_liability", "delete_liability",
    "create_dividend_reward", "claim_dividend_reward", "discard_dividend_reward",
}


def mine() -> dict:
    """這個模組登記的工具（同一行程裡 ledger 的工具也可能在 TOOLS）。"""
    return {
        name: spec
        for name, spec in TOOLS.items()
        if spec.handler.__module__ == bot_tools_portfolio.__name__
    }


class BotPortfolioCase(unittest.TestCase):
    def setUp(self) -> None:
        fresh_db()
        _, self.token, self.user = issue(label="grok")
        _, self.other, _ = issue(label="other")

    def call(
        self,
        name: str,
        args: dict | None = None,
        *,
        token: str | None = None,
        scopes: tuple[str, ...] | None = None,
    ) -> dict:
        kwargs: dict = {"token_id": token or self.token, "user_id": self.user}
        if scopes is not None:
            kwargs["scopes"] = scopes
        result = call(name, args, **kwargs)
        json.dumps(result)  # 回傳值要能直接序列化
        return result

    def err(
        self,
        code: str,
        name: str,
        args: dict | None = None,
        *,
        token: str | None = None,
        scopes: tuple[str, ...] | None = None,
    ) -> BotToolError:
        with self.assertRaises(BotToolError) as caught:
            self.call(name, args, token=token, scopes=scopes)
        self.assertEqual(caught.exception.code, code, caught.exception.message)
        self.assertTrue(caught.exception.message)
        return caught.exception

    def version(self) -> int:
        return self.call("get_portfolio")["version"]

    def as_user(self, fn, *args):
        """模擬使用者自己從網頁做的寫入：直接呼叫 store。"""

        async def _go():
            async with db.session_factory()() as session:
                return await fn(session, self.user, *args)

        return run(_go())

    def cash(self, amount: float = 100000, currency: str = "TWD", name: str = "測試銀行") -> str:
        out = self.call(
            "add_cash_account",
            {"institution": name, "currency": currency, "amount": amount, "version": self.version()},
        )
        return out["cash"]["id"]

    def stock(self, symbol: str = "2330", lots: list | None = None) -> dict:
        out = self.call(
            "add_stock_holding",
            {
                "symbol": symbol,
                "name": "測試股",
                "lots": lots or [{"shares": 1000, "cost": 500}],
                "version": self.version(),
            },
        )
        return out["stock"]

    def holding(self, symbol: str) -> dict | None:
        for stock in self.call("get_portfolio")["stocks"]:
            if stock["symbol"] == symbol:
                return stock
        return None

    def balance(self, cash_id: str) -> float:
        return next(c["amount"] for c in self.call("get_portfolio")["cash"] if c["id"] == cash_id)


class RegistryTest(unittest.TestCase):
    def test_every_designed_tool_is_registered_with_scope_and_schema(self) -> None:
        tools = mine()
        self.assertEqual(set(tools), READ_TOOLS | WRITE_TOOLS)
        for name, spec in tools.items():
            with self.subTest(name):
                write = name in WRITE_TOOLS
                self.assertEqual(spec.write, write)
                self.assertEqual(spec.scope, "portfolio:write" if write else "portfolio:read")
                self.assertGreater(len(spec.description), 10)
                schema = spec.input_schema
                self.assertEqual(schema["type"], "object")
                # 寫入工具一律要 version
                self.assertEqual("version" in schema["required"], write)
                self.assertEqual("version" in schema["properties"], write)
                json.dumps(schema)

    def test_no_tool_removes_holdings_or_reaches_beyond_bookkeeping(self) -> None:
        tools = mine()
        banned = (
            "remove", "delete_stock", "delete_cash", "delete_holding", "target", "replace",
            "apply", "sync", "job", "analysis", "order", "import_deals",
        )
        for name in tools:
            self.assertFalse([word for word in banned if word in name], name)
        # 刪除只有流水帳、負債與待領股息（discard）
        self.assertEqual(
            {name for name in tools if name.startswith("delete_")},
            {"delete_trade", "delete_dividend", "delete_fx_transfer", "delete_repayment", "delete_liability"},
        )
        for spec in tools.values():
            text = spec.name + spec.description + json.dumps(spec.input_schema, ensure_ascii=False)
            for word in ("下單", "委託", "掛單"):
                self.assertNotIn(word, text, spec.name)
        self.assertIn("記錄", tools["record_trade"].description)

        # 連 store 層的移除／整包替換／同步／匯入都不該被這個模組碰到
        source = inspect.getsource(bot_tools_portfolio)
        for call_name in (
            "write_store.delete_stock", "write_store.delete_cash", "write_store.set_targets",
            "write_store.replace_holdings", "write_store.sync_", "job_store",
            "broker_deal_store.import_deals", "reward_store.replace_all", "ai_store",
        ):
            self.assertNotIn(call_name, source)


class PortfolioReadTest(BotPortfolioCase):
    def test_get_portfolio_returns_only_whitelisted_fields(self) -> None:
        async def _seed() -> None:
            async with db.session_factory()() as session:
                session.add(
                    MarketState(
                        user_id=self.user,
                        quotes={},
                        envelope={
                            "connection": {"provider": "sinopac", "account": "PLACEHOLDER-ACCOUNT"},
                            "secretish": "PLACEHOLDER-TOKEN",
                        },
                    )
                )
                await session.commit()

        run(_seed())
        cash_id = self.cash()
        stock = self.stock()
        self.call(
            "add_liability",
            {"institution": "測試房貸", "balance": 500000, "cashId": cash_id, "version": self.version()},
        )
        self.as_user(
            write_store.create_cash,
            {"institution": "使用者的帳戶", "amount": 1, "note": "私人備註", "version": self.version()},
        )

        out = self.call("get_portfolio")
        self.assertEqual(set(out), {"version", "stocks", "cash", "liabilities", "fx", "rebalance"})
        self.assertEqual(
            set(out["stocks"][0]),
            set(bot_tools_portfolio._STOCK_FIELDS) | {"lots", "editable"},
        )
        self.assertEqual(set(out["stocks"][0]["lots"][0]), set(bot_tools_portfolio._LOT_FIELDS))
        self.assertEqual(out["stocks"][0]["lots"][0]["id"], stock["lots"][0]["id"])
        self.assertEqual(out["stocks"][0]["shares"], 1000)
        self.assertEqual(set(out["cash"][0]), set(bot_tools_portfolio._CASH_FIELDS) | {"editable"})
        self.assertEqual(
            set(out["liabilities"][0]), set(bot_tools_portfolio._LIABILITY_FIELDS) | {"editable"}
        )
        self.assertEqual(out["liabilities"][0]["balance"], 500000)
        # 自己建的才 editable
        self.assertEqual(
            {c["institution"]: c["editable"] for c in out["cash"]},
            {"測試銀行": True, "使用者的帳戶": False},
        )
        text = json.dumps(out, ensure_ascii=False)
        for leaked in ("PLACEHOLDER", "connection", "capabilities", "私人備註"):
            self.assertNotIn(leaked, text)

        # 另一把 token 看得到同一份持倉，但都不是它的
        theirs = self.call("get_portfolio", token=self.other)
        self.assertFalse(any(item["editable"] for key in ("stocks", "cash", "liabilities") for item in theirs[key]))

    def test_read_tools_reject_unknown_and_malformed_arguments(self) -> None:
        self.err("invalid_request", "get_portfolio", {"includeSecrets": True})
        self.err("invalid_request", "list_trades", {"limit": 0})
        self.err("invalid_request", "list_trades", {"limit": 100000})
        self.err("invalid_request", "list_trades", {"limit": "10"})
        self.err("invalid_request", "list_dividends", {"symbol": 2330})


class HoldingsTest(BotPortfolioCase):
    def test_add_stock_holding_creates_owned_holding(self) -> None:
        before = self.version()
        out = self.call(
            "add_stock_holding",
            {
                "symbol": "aapl",
                "market": "US",
                "lots": [{"shares": 3, "cost": 180.5, "broker": "firstrade"}, {"shares": 2, "cost": 200}],
                "version": before,
            },
        )
        self.assertEqual(out["version"], before + 1)
        self.assertEqual(out["stock"]["symbol"], "AAPL")
        self.assertEqual(out["stock"]["shares"], 5)
        self.assertEqual(len({lot["id"] for lot in out["stock"]["lots"]}), 2)
        self.assertTrue(self.holding("AAPL")["editable"])

    def test_add_stock_holding_rejects_bad_input(self) -> None:
        v = self.version()
        lots = [{"shares": 1000, "cost": 500}]
        self.err("invalid_request", "add_stock_holding", {"symbol": "2330", "lots": lots})  # 沒 version
        self.err("invalid_request", "add_stock_holding", {"symbol": "2330", "lots": [], "version": v})
        self.err("invalid_request", "add_stock_holding", {"symbol": "  ", "lots": lots, "version": v})
        self.err(
            "invalid_request", "add_stock_holding",
            {"symbol": "2330", "lots": [{"shares": 0, "cost": 500}], "version": v},
        )
        self.err(
            "invalid_request", "add_stock_holding",
            {"symbol": "2330", "lots": [{"shares": "abc", "cost": 500}], "version": v},
        )
        self.err(
            "invalid_request", "add_stock_holding",
            {"symbol": "2330", "lots": [{"id": "lot-x", "shares": 1, "cost": 1}], "version": v},
        )
        self.err("invalid_request", "add_stock_holding", {"symbol": "2330", "lots": lots, "id": "stk-x", "version": v})
        self.err("invalid_request", "add_stock_holding", {"symbol": "2330", "market": "MOON", "lots": lots, "version": v})
        self.err("conflict", "add_stock_holding", {"symbol": "2330", "lots": lots, "version": v + 7})
        self.assertEqual(self.call("get_portfolio")["stocks"], [])

        self.stock("2330")
        dup = self.err("invalid_request", "add_stock_holding", {"symbol": "2330", "lots": lots, "version": self.version()})
        self.assertIn("record_trade", dup.message)

    def test_update_stock_holding_upserts_lots_and_never_removes_them(self) -> None:
        stock = self.stock("2330", [{"shares": 1000, "cost": 500}, {"shares": 2000, "cost": 600}])
        # lot 的順序跟著隨機 id 走，用股數認
        first, second = sorted(stock["lots"], key=lambda lot: lot["shares"])
        out = self.call(
            "update_stock_holding",
            {
                "id": stock["id"],
                "name": "台積電",
                "lots": [{"id": first["id"], "shares": 1500, "cost": 510}, {"shares": 100, "cost": 700}],
                "version": self.version(),
            },
        )
        lots = {lot["id"]: lot for lot in out["stock"]["lots"]}
        self.assertEqual(out["stock"]["name"], "台積電")
        self.assertEqual(len(lots), 3)
        self.assertEqual(lots[first["id"]]["shares"], 1500)
        # 沒列到的那一批原封不動
        self.assertEqual(lots[second["id"]]["shares"], 2000)
        self.assertEqual(out["stock"]["shares"], 3600)

        v = self.version()
        self.err("invalid_request", "update_stock_holding", {"id": stock["id"], "version": v})
        self.err("invalid_request", "update_stock_holding", {"id": stock["id"], "lots": [], "version": v})
        self.err("invalid_request", "update_stock_holding", {"id": stock["id"], "symbol": "2317", "version": v})
        self.err(
            "invalid_request", "update_stock_holding",
            {"id": stock["id"], "lots": [{"id": first["id"], "shares": 0, "cost": 1}], "version": v},
        )
        self.err(
            "invalid_request", "update_stock_holding",
            {"id": stock["id"], "lots": [{"id": "lot-nope", "shares": 1, "cost": 1}], "version": v},
        )
        self.err("conflict", "update_stock_holding", {"id": stock["id"], "name": "x", "version": v - 1})
        self.err("invalid_request", "update_stock_holding", {"id": stock["id"], "name": "x"})
        self.assertEqual(self.holding("2330")["shares"], 3600)

    def test_update_stock_holding_is_limited_to_own_records(self) -> None:
        stock = self.stock("2330")
        self.as_user(
            write_store.create_stock,
            {"id": "stk-user", "symbol": "0050", "lots": [{"shares": 10, "cost": 100}], "version": self.version()},
        )
        v = self.version()
        self.err("not_owned", "update_stock_holding", {"id": stock["id"], "name": "x", "version": v}, token=self.other)
        self.err("not_owned", "update_stock_holding", {"id": "stk-user", "name": "x", "version": v})
        self.err("not_owned", "update_stock_holding", {"id": "stk-missing", "name": "x", "version": v})
        self.assertEqual(self.version(), v)

    def test_cash_account_add_and_update(self) -> None:
        before = self.version()
        out = self.call(
            "add_cash_account",
            {"institution": "玉山銀行", "currency": "usd", "amount": 1200.5, "note": "外幣", "version": before},
        )
        cash_id = out["cash"]["id"]
        self.assertEqual(out["version"], before + 1)
        self.assertEqual(out["cash"]["currency"], "USD")
        self.assertEqual(out["cash"]["amount"], 1200.5)

        out = self.call("update_cash_account", {"id": cash_id, "amount": 900, "version": self.version()})
        # 沒給的欄位維持原值
        self.assertEqual(out["cash"]["institution"], "玉山銀行")
        self.assertEqual(out["cash"]["currency"], "USD")
        self.assertEqual(out["cash"]["amount"], 900)

        v = self.version()
        self.err("invalid_request", "add_cash_account", {"institution": "  ", "version": v})
        self.err("invalid_request", "add_cash_account", {"institution": "x", "amount": -1, "version": v})
        self.err("invalid_request", "add_cash_account", {"institution": "x", "amount": "一百", "version": v})
        self.err("invalid_request", "add_cash_account", {"institution": "x"})
        self.err("conflict", "add_cash_account", {"institution": "x", "version": v + 1})
        self.err("invalid_request", "update_cash_account", {"id": cash_id, "version": v})
        self.err("invalid_request", "update_cash_account", {"id": cash_id, "amount": 1})
        self.err("conflict", "update_cash_account", {"id": cash_id, "amount": 1, "version": v + 1})
        self.assertEqual(self.balance(cash_id), 900)

    def test_update_cash_account_is_limited_to_own_records(self) -> None:
        cash_id = self.cash()
        self.as_user(
            write_store.create_cash,
            {"id": "cash-user", "institution": "使用者的帳戶", "amount": 5000, "version": self.version()},
        )
        v = self.version()
        self.err("not_owned", "update_cash_account", {"id": cash_id, "amount": 0, "version": v}, token=self.other)
        self.err("not_owned", "update_cash_account", {"id": "cash-user", "amount": 0, "version": v})
        self.assertEqual(self.balance("cash-user"), 5000)
        self.assertEqual(self.balance(cash_id), 100000)


class TradeTest(BotPortfolioCase):
    def test_preview_matches_the_store_and_writes_nothing(self) -> None:
        args = {"side": "buy", "symbol": "2330", "shares": 1000, "price": 600, "date": "2026-03-02"}
        out = self.call("preview_trade", args)
        self.assertEqual(out, self.as_user(trade_store.preview, args))
        self.assertGreater(out["fee"], 0)
        self.assertEqual(out["net"], out["amount"] + out["fee"])  # 買進：實付 = 成交金額 + 手續費
        self.assertEqual(self.call("list_trades")["trades"], [])
        self.assertEqual(self.call("get_portfolio")["stocks"], [])

        self.err("invalid_request", "preview_trade", {"side": "hold", "symbol": "2330", "shares": 1, "price": 1})
        self.err("invalid_request", "preview_trade", {"side": "buy", "symbol": "2330", "price": 600})  # 沒股數
        self.err("invalid_request", "preview_trade", {"side": "buy", "symbol": "2330", "shares": 1, "price": 0})
        self.err("invalid_request", "preview_trade", {**args, "date": "03/02/2026"})
        self.err("invalid_request", "preview_trade", {**args, "market": "US"})
        # 賣出沒講哪一批：試算就先擋
        self.err("invalid_request", "preview_trade", {**args, "side": "sell"})

    def test_record_buy_adds_a_lot_and_moves_cash(self) -> None:
        cash_id = self.cash(1_000_000)
        before = self.version()
        out = self.call(
            "record_trade",
            {
                "side": "buy", "symbol": "2330", "name": "台積電", "shares": 1000, "price": 600,
                "cashId": cash_id, "date": "2026-03-02", "note": "bot 記的", "version": before,
            },
        )
        self.assertEqual(out["version"], before + 1)
        (trade,) = out["trades"]
        self.assertEqual((trade["side"], trade["shares"], trade["date"]), ("buy", 1000, "2026-03-02"))
        self.assertEqual(out["cashDelta"], -trade["net"])
        self.assertEqual(self.balance(cash_id), 1_000_000 - trade["net"])
        # lot.cost 存純成交價，不含手續費
        self.assertEqual(self.holding("2330")["lots"][0]["cost"], 600)

        listed = self.call("list_trades", {"symbol": "2330", "limit": 5})
        self.assertEqual([t["id"] for t in listed["trades"]], [trade["id"]])
        self.assertTrue(listed["trades"][0]["editable"])
        self.assertEqual(listed["summary"]["count"], 1)
        self.assertEqual(self.call("list_trades", {"symbol": "0050"})["trades"], [])

        # 日期與條件篩選
        self.assertEqual(len(self.call("list_trades", {"year": 2026})["trades"]), 1)
        self.assertEqual(len(self.call("list_trades", {"year": 2025})["trades"]), 0)
        self.assertEqual(len(self.call("list_trades", {"side": "buy", "cashId": cash_id})["trades"]), 1)
        self.assertEqual(len(self.call("list_trades", {"side": "sell"})["trades"]), 0)
        self.assertEqual(
            len(self.call("list_trades", {"startDate": "2026-03-01", "endDate": "2026-03-31"})["trades"]), 1
        )
        self.err(
            "invalid_request", "list_trades", {"startDate": "2026-04-01", "endDate": "2026-03-01"}
        )

    def test_record_trade_defaults_to_today_in_taiwan(self) -> None:
        with mock.patch.object(bot_registry, "today", return_value=date(2020, 1, 2)):
            self.assertEqual(
                self.call("preview_trade", {"side": "buy", "symbol": "2330", "shares": 1, "price": 600}).get("symbol"),
                "2330",
            )
            out = self.call(
                "record_trade",
                {"side": "buy", "symbol": "2330", "shares": 1000, "price": 600, "version": self.version()},
            )
        self.assertEqual(out["trades"][0]["date"], "2020-01-02")

    def test_sell_requires_a_lot_and_may_use_the_users_own_lot(self) -> None:
        # 使用者自己建的持股，兩批
        self.as_user(
            write_store.create_stock,
            {
                "id": "stk-user", "symbol": "2330",
                "lots": [{"id": "lot-a", "shares": 1000, "cost": 500}, {"id": "lot-b", "shares": 1000, "cost": 550}],
                "version": self.version(),
            },
        )
        v = self.version()
        sell = {"side": "sell", "symbol": "2330", "shares": 400, "price": 600, "date": "2026-03-03"}
        missing = self.err("invalid_request", "record_trade", {**sell, "version": v})
        self.assertIn("lot", missing.message)
        self.err("invalid_request", "record_trade", {**sell, "lotId": "  ", "version": v})
        self.err("invalid_request", "record_trade", {**sell, "lotId": "lot-nope", "version": v})
        self.err("invalid_request", "record_trade", {**sell, "lotId": "lot-a", "shares": 5000, "version": v})
        self.err("invalid_request", "record_trade", {**sell, "symbol": "9999", "lotId": "lot-a", "version": v})
        self.err("invalid_request", "record_trade", {**sell, "lotId": "lot-a"})  # 沒 version
        self.err("conflict", "record_trade", {**sell, "lotId": "lot-a", "version": v + 1})
        self.assertEqual(self.holding("2330")["shares"], 2000)
        self.assertEqual(self.call("list_trades")["trades"], [])

        preview = self.call("preview_trade", {**sell, "lotId": "lot-a"})
        self.assertEqual(preview["warning"], "")
        out = self.call("record_trade", {**sell, "lotId": "lot-a", "version": v})
        (trade,) = out["trades"]
        self.assertEqual((trade["lotId"], trade["costBasis"]), ("lot-a", 500))
        self.assertEqual(trade["realized"], preview["realized"])
        lots = {lot["id"]: lot["shares"] for lot in self.holding("2330")["lots"]}
        self.assertEqual(lots, {"lot-a": 600, "lot-b": 1000})

        # 跨批賣出：每批一筆紀錄，都歸這把 token
        out = self.call(
            "record_trade",
            {
                "side": "sell", "symbol": "2330", "price": 610,
                "lotAllocations": [{"lotId": "lot-a", "shares": 100}, {"lotId": "lot-b", "shares": 200}],
                "version": self.version(),
            },
        )
        self.assertEqual([t["lotId"] for t in out["trades"]], ["lot-a", "lot-b"])
        for trade in out["trades"]:
            self.call("delete_trade", {"id": trade["id"], "version": self.version()})

    def test_delete_trade_is_limited_to_own_records_and_keeps_holdings(self) -> None:
        mine_trade = self.call(
            "record_trade",
            {"side": "buy", "symbol": "2330", "shares": 1000, "price": 600, "version": self.version()},
        )["trades"][0]
        users = self.as_user(
            trade_store.record,
            {"side": "buy", "symbol": "0050", "shares": 1000, "price": 150, "version": self.version()},
        )["tradeResult"]["trade"]
        v = self.version()

        self.err("not_owned", "delete_trade", {"id": mine_trade["id"], "version": v}, token=self.other)
        self.err("not_owned", "delete_trade", {"id": users["id"], "version": v})
        self.err("not_owned", "delete_trade", {"id": "trd-missing", "version": v})
        self.err("invalid_request", "delete_trade", {"id": mine_trade["id"]})
        self.err("conflict", "delete_trade", {"id": mine_trade["id"], "version": v + 1})
        self.assertEqual(len(self.call("list_trades")["trades"]), 2)

        out = self.call("delete_trade", {"id": mine_trade["id"], "version": v})
        self.assertEqual(out, {"ok": True, "removed": mine_trade["id"], "version": v})
        self.assertEqual([t["id"] for t in self.call("list_trades")["trades"]], [users["id"]])
        # 刪紀錄不還原持倉、不動 version
        self.assertEqual(self.holding("2330")["shares"], 1000)
        self.assertEqual(self.version(), v)
        # 刪掉之後就不再是它的
        self.err("not_owned", "delete_trade", {"id": mine_trade["id"], "version": v})


class DividendTest(BotPortfolioCase):
    def test_preview_record_list_delete(self) -> None:
        cash_id = self.cash(1000)
        stock = self.stock("2330")
        args = {"stockId": stock["id"], "cashId": cash_id, "amount": 3500, "date": "2026-07-15"}

        preview = self.call("preview_dividend", args)
        self.assertEqual((preview["warning"], preview["cashAfter"], preview["dividendsAfter"]), ("", 4500, 3500))
        self.assertEqual(self.call("list_dividends")["dividends"], [])

        before = self.version()
        out = self.call("record_dividend", {**args, "version": before})
        self.assertEqual(out["version"], before + 1)
        self.assertEqual((out["dividend"]["symbol"], out["dividend"]["amount"]), ("2330", 3500))
        self.assertEqual(self.balance(cash_id), 4500)
        self.assertEqual(self.holding("2330")["dividends"], 3500)
        listed = self.call("list_dividends", {"symbol": "2330", "year": 2026, "cashId": cash_id})
        self.assertEqual([d["id"] for d in listed["dividends"]], [out["dividend"]["id"]])
        self.assertTrue(listed["dividends"][0]["editable"])
        self.assertEqual(self.call("list_dividends", {"year": 2025})["dividends"], [])

        v = self.version()
        self.err("not_owned", "delete_dividend", {"id": out["dividend"]["id"], "version": v}, token=self.other)
        self.err("conflict", "delete_dividend", {"id": out["dividend"]["id"], "version": v + 1})
        self.call("delete_dividend", {"id": out["dividend"]["id"], "version": v})
        self.assertEqual(self.call("list_dividends")["dividends"], [])
        self.assertEqual(self.balance(cash_id), 4500)

    def test_record_dividend_rejects_bad_input(self) -> None:
        cash_id = self.cash(1000)
        usd = self.cash(10, "USD", "外幣戶")
        stock = self.stock("2330")
        v = self.version()
        ok = {"stockId": stock["id"], "cashId": cash_id, "amount": 100}
        self.err("invalid_request", "record_dividend", ok)
        self.err("conflict", "record_dividend", {**ok, "version": v + 1})
        self.err("invalid_request", "record_dividend", {**ok, "amount": 0, "version": v})
        self.err("invalid_request", "record_dividend", {"cashId": cash_id, "amount": 100, "version": v})
        self.err("invalid_request", "record_dividend", {**ok, "stockId": "stk-nope", "version": v})
        self.err("invalid_request", "record_dividend", {**ok, "cashId": usd, "version": v})
        self.err("invalid_request", "record_dividend", {**ok, "date": "2026/07/15", "version": v})
        self.err("invalid_request", "preview_dividend", {"stockId": stock["id"], "amount": 100})
        self.assertEqual(self.call("list_dividends")["dividends"], [])
        self.assertEqual(self.version(), v)


class DividendRewardTest(BotPortfolioCase):
    def test_create_list_discard_and_claim_reward(self) -> None:
        cash_id = self.cash(1000)
        stock = self.stock("2330")
        v = self.version()

        created = self.call(
            "create_dividend_reward",
            {"stockId": stock["id"], "amount": 2500, "note": "Q2 股息", "version": v},
        )
        reward = created["reward"]
        self.assertEqual(reward["symbol"], "2330")
        self.assertEqual(reward["amount"], 2500)

        listed = self.call("list_dividend_rewards")
        self.assertEqual([r["id"] for r in listed["rewards"]], [reward["id"]])
        self.assertTrue(listed["rewards"][0]["editable"])
        self.assertEqual(listed["summary"]["totalAmount"], 2500)

        # 非建立者的 token 不能 discard，但可以 claim（入帳是正常記帳）
        self.err("not_owned", "discard_dividend_reward", {"id": reward["id"], "version": v}, token=self.other)
        self.err("conflict", "discard_dividend_reward", {"id": reward["id"], "version": v + 1})

        # 測試 discard 自己建的待領
        self.call("discard_dividend_reward", {"id": reward["id"], "version": v})
        self.assertEqual(self.call("list_dividend_rewards")["rewards"], [])

        # 使用者自己建的待領，bot 也能幫忙領取入帳，且入帳後的 dividend 歸該 bot token
        user_reward = self.as_user(
            reward_store.create,
            {"stockId": stock["id"], "amount": 1800, "note": "使用者建的"},
        )["reward"]
        listed_user = self.call("list_dividend_rewards")
        self.assertFalse(listed_user["rewards"][0]["editable"])

        claimed = self.call(
            "claim_dividend_reward",
            {"id": user_reward["id"], "cashId": cash_id, "version": v},
        )
        self.assertEqual(claimed["version"], v + 1)
        self.assertEqual(claimed["rewardId"], user_reward["id"])
        self.assertEqual(claimed["dividend"]["amount"], 1800)
        self.assertEqual(self.balance(cash_id), 2800)
        self.assertEqual(self.call("list_dividend_rewards")["rewards"], [])

        # 入帳產生的 dividend 歸這把 token，可以刪除
        div_id = claimed["dividend"]["id"]
        self.call("delete_dividend", {"id": div_id, "version": self.version()})


class FxTest(BotPortfolioCase):
    def test_preview_record_list_delete(self) -> None:
        twd = self.cash(100000)
        usd = self.cash(0, "USD", "外幣戶")
        args = {"fromCashId": twd, "toCashId": usd, "fromAmount": 32000, "toAmount": 1000, "date": "2026-05-05"}

        preview = self.call("preview_fx_transfer", args)
        self.assertEqual((preview["warning"], preview["isFx"], preview["rate"]), ("", True, 0.03125))

        before = self.version()
        out = self.call("record_fx_transfer", {**args, "version": before})
        transfer = out["transfer"]
        self.assertEqual(out["version"], before + 1)
        self.assertEqual((transfer["fromCurrency"], transfer["toCurrency"]), ("TWD", "USD"))
        self.assertEqual((self.balance(twd), self.balance(usd)), (68000, 1000))
        listed = self.call("list_fx_transfers", {"year": 2026, "cashId": twd, "isFx": True})
        self.assertEqual([t["id"] for t in listed["transfers"]], [transfer["id"]])
        self.assertTrue(listed["transfers"][0]["editable"])
        self.assertEqual(listed["summary"]["fxCount"], 1)
        self.assertEqual(self.call("list_fx_transfers", {"isFx": False})["transfers"], [])

        v = self.version()
        self.err("not_owned", "delete_fx_transfer", {"id": transfer["id"], "version": v}, token=self.other)
        self.err("conflict", "delete_fx_transfer", {"id": transfer["id"], "version": v - 1})
        self.call("delete_fx_transfer", {"id": transfer["id"], "version": v})
        self.assertEqual(self.call("list_fx_transfers")["transfers"], [])
        self.assertEqual((self.balance(twd), self.balance(usd)), (68000, 1000))

    def test_record_fx_transfer_rejects_bad_input(self) -> None:
        twd = self.cash(1000)
        usd = self.cash(0, "USD", "外幣戶")
        v = self.version()
        ok = {"fromCashId": twd, "toCashId": usd, "fromAmount": 320, "toAmount": 10}
        self.err("invalid_request", "record_fx_transfer", ok)
        self.err("conflict", "record_fx_transfer", {**ok, "version": v + 1})
        self.err("invalid_request", "record_fx_transfer", {**ok, "toCashId": twd, "version": v})
        self.err("invalid_request", "record_fx_transfer", {**ok, "fromAmount": 99999, "version": v})  # 餘額不足
        self.err("invalid_request", "record_fx_transfer", {**ok, "toCashId": "cash-nope", "version": v})
        self.err("invalid_request", "record_fx_transfer", {**ok, "toAmount": -1, "version": v})
        self.err("invalid_request", "preview_fx_transfer", {"fromCashId": twd, "toCashId": usd, "fromAmount": 1})
        self.assertEqual(self.balance(twd), 1000)
        self.assertEqual(self.call("list_fx_transfers")["transfers"], [])


class LiabilityTest(BotPortfolioCase):
    def loan(self, **extra) -> dict:
        return self.call(
            "add_liability",
            {"institution": "測試房貸", "balance": 500000, "version": self.version(), **extra},
        )["liability"]

    def test_add_update_delete_liability(self) -> None:
        cash_id = self.cash()
        before = self.version()
        out = self.call(
            "add_liability",
            {
                "kind": "loan", "institution": "測試房貸", "balance": 500000, "rate": 2.1,
                "monthlyPayment": 12000, "termMonths": 48, "dueDay": 5, "cashId": cash_id, "version": before,
            },
        )
        loan = out["liability"]
        self.assertEqual(out["version"], before + 1)
        self.assertEqual((loan["kind"], loan["balance"], loan["dueDay"], loan["cashId"]), ("loan", 500000, 5, cash_id))

        out = self.call("update_liability", {"id": loan["id"], "rate": 2.3, "version": self.version()})
        # 沒給的欄位維持原值
        self.assertEqual(
            (out["liability"]["rate"], out["liability"]["balance"], out["liability"]["institution"], out["liability"]["dueDay"]),
            (2.3, 500000, "測試房貸", 5),
        )

        v = self.version()
        self.err("invalid_request", "update_liability", {"id": loan["id"], "version": v})
        self.err("invalid_request", "update_liability", {"id": loan["id"], "rate": 1})
        self.err("conflict", "update_liability", {"id": loan["id"], "rate": 1, "version": v + 1})
        self.err("invalid_request", "update_liability", {"id": loan["id"], "cashId": "cash-nope", "version": v})
        self.err("conflict", "delete_liability", {"id": loan["id"], "version": v + 1})
        self.err("invalid_request", "delete_liability", {"id": loan["id"]})

        out = self.call("delete_liability", {"id": loan["id"], "version": v})
        self.assertEqual(out, {"ok": True, "removed": loan["id"], "version": v + 1})
        self.assertEqual(self.call("get_portfolio")["liabilities"], [])
        self.err("not_owned", "delete_liability", {"id": loan["id"], "version": v + 1})

    def test_add_liability_rejects_bad_input(self) -> None:
        usd = self.cash(10, "USD", "外幣戶")
        v = self.version()
        self.err("invalid_request", "add_liability", {"institution": "x", "balance": 1})
        self.err("conflict", "add_liability", {"institution": "x", "balance": 1, "version": v + 1})
        self.err("invalid_request", "add_liability", {"institution": " ", "balance": 1, "version": v})
        self.err("invalid_request", "add_liability", {"institution": "x", "version": v})
        self.err("invalid_request", "add_liability", {"institution": "x", "balance": -5, "version": v})
        self.err("invalid_request", "add_liability", {"institution": "x", "balance": 1, "kind": "mortgage", "version": v})
        self.err("invalid_request", "add_liability", {"institution": "x", "balance": 1, "dueDay": 40, "version": v})
        # 扣款帳戶幣別要跟負債一致
        self.err("invalid_request", "add_liability", {"institution": "x", "balance": 1, "cashId": usd, "version": v})
        self.assertEqual(self.call("get_portfolio")["liabilities"], [])

    def test_liability_changes_are_limited_to_own_records(self) -> None:
        loan = self.loan()
        self.as_user(
            liability_store.create_liability,
            {"id": "lia-user", "institution": "使用者的卡", "kind": "card", "balance": 8000, "version": self.version()},
        )
        v = self.version()
        for name, extra in (("update_liability", {"balance": 0}), ("delete_liability", {})):
            self.err("not_owned", name, {"id": loan["id"], "version": v, **extra}, token=self.other)
            self.err("not_owned", name, {"id": "lia-user", "version": v, **extra})
        balances = {l["id"]: l["balance"] for l in self.call("get_portfolio")["liabilities"]}
        self.assertEqual(balances, {loan["id"]: 500000, "lia-user": 8000})

    def test_repayment_preview_record_list_delete(self) -> None:
        cash_id = self.cash(50000)
        # 還款可以記在使用者自己建的負債上（記帳本身的語意）
        self.as_user(
            liability_store.create_liability,
            {"id": "lia-user", "institution": "使用者的房貸", "balance": 300000, "version": self.version()},
        )
        args = {"liabilityId": "lia-user", "amount": 12000, "interest": 2000, "cashId": cash_id, "date": "2026-08-05"}

        preview = self.call("preview_repayment", args)
        self.assertEqual(
            (preview["warning"], preview["principal"], preview["balanceAfter"], preview["cashAfter"]),
            ("", 10000, 290000, 38000),
        )

        before = self.version()
        out = self.call("record_repayment", {**args, "version": before})
        repayment = out["repayment"]
        self.assertEqual(out["version"], before + 1)
        self.assertEqual((repayment["principal"], repayment["interest"]), (10000, 2000))
        self.assertEqual(self.balance(cash_id), 38000)
        self.assertEqual(self.call("get_portfolio")["liabilities"][0]["balance"], 290000)
        listed = self.call("list_repayments", {"liabilityId": "lia-user", "cashId": cash_id, "year": 2026})
        self.assertEqual([r["id"] for r in listed["repayments"]], [repayment["id"]])
        self.assertTrue(listed["repayments"][0]["editable"])
        self.assertEqual(self.call("list_repayments", {"liabilityId": "lia-other"})["repayments"], [])

        v = self.version()
        self.err("not_owned", "delete_repayment", {"id": repayment["id"], "version": v}, token=self.other)
        self.err("conflict", "delete_repayment", {"id": repayment["id"], "version": v + 1})
        self.call("delete_repayment", {"id": repayment["id"], "version": v})
        self.assertEqual(self.call("list_repayments")["repayments"], [])
        # 刪紀錄不還原餘額
        self.assertEqual(self.balance(cash_id), 38000)
        self.assertEqual(self.call("get_portfolio")["liabilities"][0]["balance"], 290000)

    def test_record_repayment_rejects_bad_input(self) -> None:
        cash_id = self.cash(1000)
        loan = self.loan()
        v = self.version()
        ok = {"liabilityId": loan["id"], "amount": 500}
        self.err("invalid_request", "record_repayment", ok)
        self.err("conflict", "record_repayment", {**ok, "version": v + 1})
        self.err("invalid_request", "record_repayment", {**ok, "amount": 0, "version": v})
        self.err("invalid_request", "record_repayment", {**ok, "interest": 600, "version": v})  # 利息大於實付
        self.err("invalid_request", "record_repayment", {**ok, "liabilityId": "lia-nope", "version": v})
        self.err("invalid_request", "record_repayment", {**ok, "amount": 5000, "cashId": cash_id, "version": v})  # 餘額不足
        self.err("invalid_request", "record_repayment", {**ok, "amount": 600000, "version": v})  # 超過負債餘額
        self.err("invalid_request", "preview_repayment", {"amount": 500})
        self.assertEqual(self.call("list_repayments")["repayments"], [])
        self.assertEqual(self.balance(cash_id), 1000)


class UpcomingDuesAndBrokerDealsTest(BotPortfolioCase):
    def test_get_upcoming_dues_and_scope_boundary(self) -> None:
        cash_id = self.cash(50000)
        stock = self.stock("2330")
        self.call(
            "add_liability",
            {
                "kind": "loan", "institution": "測試房貸", "balance": 500000,
                "monthlyPayment": 15000, "dueDay": 1, "cashId": cash_id, "version": self.version(),
            },
        )
        self.call(
            "create_dividend_reward",
            {"stockId": stock["id"], "amount": 3000, "version": self.version()},
        )
        self.as_user(
            recurring_expense_store.create_rule,
            {"name": "房租", "expectedAmount": 18000, "category": "居住", "dayOfMonth": 1, "startMonth": "2026-01"},
        )

        # 同時具備 ledger:read 時會包含固定收支待入帳
        full = self.call("get_upcoming_dues")
        self.assertEqual(len(full["pendingLiabilities"]), 1)
        self.assertEqual(len(full["dividendRewards"]), 1)
        self.assertIsInstance(full["recurringExpenseDue"], list)
        self.assertGreaterEqual(len(full["recurringExpenseDue"]), 1)

        # 只有 portfolio:read 時不會越權讀取固定收支
        portfolio_only = self.call("get_upcoming_dues", scopes=("portfolio:read",))
        self.assertEqual(len(portfolio_only["pendingLiabilities"]), 1)
        self.assertEqual(len(portfolio_only["dividendRewards"]), 1)
        self.assertNotIn("recurringExpenseDue", portfolio_only)
        self.assertNotIn("recurringIncomeDue", portfolio_only)

    def test_list_broker_deals(self) -> None:
        tz_tw = timezone(timedelta(hours=8))
        ts1 = int(datetime(2026, 3, 10, 10, 0, tzinfo=tz_tw).timestamp())
        ts2 = int(datetime(2026, 4, 15, 11, 0, tzinfo=tz_tw).timestamp())
        self.as_user(
            broker_deal_store.import_deals,
            [
                {
                    "id": "sinopac-1", "broker": "sinopac", "date": "2026-03-10", "ts": ts1,
                    "side": "buy", "symbol": "2330", "shares": 1000, "price": 600, "orderLot": "Common",
                },
                {
                    "id": "sinopac-2", "broker": "sinopac", "date": "2026-04-15", "ts": ts2,
                    "side": "sell", "symbol": "0050", "shares": 500, "price": 150, "orderLot": "Odd",
                },
            ],
        )

        all_deals = self.call("list_broker_deals")
        self.assertEqual(all_deals["count"], 2)
        self.assertEqual(
            self.call("list_broker_deals", {"symbol": "2330"})["count"], 1
        )
        self.assertEqual(
            self.call("list_broker_deals", {"side": "sell"})["count"], 1
        )
        self.assertEqual(
            self.call("list_broker_deals", {"startDate": "2026-04-01", "endDate": "2026-04-30"})["count"], 1
        )


if __name__ == "__main__":
    unittest.main()
