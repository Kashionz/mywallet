"""price_history：個股迷你走勢圖的每日收盤價。

用法（在 backend/ 底下）：
    python -m unittest test_price_history -v
"""

from __future__ import annotations

import contextlib
import io
import json
import os
import subprocess
import sys
import tempfile
import threading
import unittest
from datetime import date, datetime, time, timedelta
from pathlib import Path
from typing import Any
from unittest import mock

import price_history

TODAY = date(2026, 9, 22)  # 週二
BACKEND = Path(__file__).resolve().parent
# 盤中（台北）。開盤前的行為另外測。
INTRADAY = time(13, 30)


def at(day: date, clock: time = INTRADAY) -> datetime:
    return datetime.combine(day, clock, price_history.TAIPEI)


def stock(symbol: str, price: Any, *, live: bool = True, quote_date: Any = None) -> dict:
    return {
        "symbol": symbol,
        "price": price,
        "hasLivePrice": live,
        "quoteDate": quote_date,
    }


def snap(*stocks: dict, provider: str | None = "sinopac") -> dict:
    return {"connection": {"activeProvider": provider}, "stocks": list(stocks)}


class PriceHistoryCase(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self.path = Path(self._tmp.name) / "price_history.json"
        self._orig = price_history.DATA_PATH
        price_history.DATA_PATH = self.path
        self.today = TODAY
        self.clock = INTRADAY
        self._today = mock.patch.object(
            price_history, "taipei_now", side_effect=lambda: at(self.today, self.clock)
        )
        self._today.start()

    def tearDown(self) -> None:
        self._today.stop()
        price_history.DATA_PATH = self._orig
        self._tmp.cleanup()

    def stored(self) -> dict[str, dict[str, float]]:
        return json.loads(self.path.read_text("utf-8"))["prices"]

    def seed(self, prices: dict[str, dict[str, float]]) -> None:
        self.path.write_text(json.dumps({"version": 1, "prices": prices}), "utf-8")


class OncePerDayTest(PriceHistoryCase):
    def test_same_day_is_overwritten_in_place_last_write_wins(self) -> None:
        price_history.record(snap(stock("2330", 1080.0)))
        price_history.record(snap(stock("2330", 1085.5)))
        self.assertEqual(self.stored(), {"2330": {"2026-09-22": 1085.5}})

    def test_next_day_adds_a_second_point(self) -> None:
        price_history.record(snap(stock("2330", 1080.0)))
        self.today = TODAY + timedelta(days=1)
        price_history.record(snap(stock("2330", 1090.0)))
        self.assertEqual(
            self.stored(), {"2330": {"2026-09-22": 1080.0, "2026-09-23": 1090.0}}
        )

    def test_quote_date_wins_over_the_calendar(self) -> None:
        """週末報價回的是週五收盤 —— 記成週六會多一段假平線。"""
        self.today = date(2026, 9, 26)  # 週六
        price_history.record(snap(stock("2330", 1085.0, quote_date="2026-09-25")))
        self.assertEqual(self.stored(), {"2330": {"2026-09-25": 1085.0}})

    def test_slash_dated_quote_is_understood(self) -> None:
        self.today = date(2026, 9, 26)  # 週六
        price_history.record(snap(stock("2330", 1085.0, quote_date="2026/09/25")))
        self.assertEqual(self.stored(), {"2330": {"2026-09-25": 1085.0}})

    def test_bad_or_future_quote_date_falls_back_to_taipei_today(self) -> None:
        price_history.record(
            snap(
                stock("2330", 1085.0, quote_date="2026-09-30"),  # 時鐘不準
                stock("0050", 190.0, quote_date="not-a-date"),
            )
        )
        stored = self.stored()
        self.assertEqual(stored["2330"], {"2026-09-22": 1085.0})
        self.assertEqual(stored["0050"], {"2026-09-22": 190.0})

    def test_unchanged_price_does_not_rewrite_the_file(self) -> None:
        self.assertEqual(price_history.record(snap(stock("2330", 1085.0))), 1)
        with mock.patch.object(price_history, "_save_locked") as save:
            self.assertEqual(price_history.record(snap(stock("2330", 1085.0))), 0)
        save.assert_not_called()

    def test_taipei_today_is_utc_plus_8(self) -> None:
        self._today.stop()
        try:
            self.assertEqual(price_history.TAIPEI.utcoffset(None), timedelta(hours=8))
            self.assertIsInstance(price_history.taipei_today(), date)
            self.assertEqual(price_history.taipei_now().utcoffset(), timedelta(hours=8))
        finally:
            self._today.start()

    def test_taipei_date_not_machine_date_decides_the_day(self) -> None:
        """UTC 16:30 已經是台北隔天 00:30 —— 算隔天，不算機器時區的那天。"""
        self._today.stop()
        try:
            utc = datetime(2026, 9, 22, 16, 30, tzinfo=price_history.timezone.utc)
            with mock.patch.object(price_history, "datetime") as dt:
                dt.now.side_effect = lambda tz=None: utc.astimezone(tz)
                self.assertEqual(price_history.taipei_today(), date(2026, 9, 23))
        finally:
            self._today.start()


class PreOpenTest(PriceHistoryCase):
    """富邦盤前會回今天的日期、價格退回昨收。那不是今天的收盤。"""

    def test_today_dated_quote_before_the_open_is_not_recorded(self) -> None:
        self.clock = time(8, 45)
        self.assertEqual(
            price_history.record(snap(stock("2330", 1080.0, quote_date="2026-09-22"))), 0
        )
        # 沒帶日期的也一樣（會退回台北今天）
        self.assertEqual(price_history.record(snap(stock("0050", 190.0))), 0)
        self.assertFalse(self.path.exists())

    def test_yesterday_dated_quote_before_the_open_still_counts(self) -> None:
        """永豐盤前的 snapshot 時間戳是昨天最後一筆成交 —— 那是真的昨收。"""
        self.clock = time(8, 0)
        price_history.record(snap(stock("2330", 1080.0, quote_date="2026-09-21")))
        self.assertEqual(self.stored(), {"2330": {"2026-09-21": 1080.0}})

    def test_from_the_open_today_is_recorded(self) -> None:
        self.clock = time(9, 0)
        price_history.record(snap(stock("2330", 1080.0, quote_date="2026-09-22")))
        self.assertEqual(self.stored(), {"2330": {"2026-09-22": 1080.0}})

    def test_pre_open_is_judged_on_the_taipei_clock(self) -> None:
        """UTC 00:30 = 台北 08:30：開盤前，不管傳進來的時間是哪個時區。"""
        utc = datetime(2026, 9, 22, 0, 30, tzinfo=price_history.timezone.utc)
        live = price_history.live_prices(
            snap(stock("2330", 1080.0, quote_date="2026-09-22")), utc
        )
        self.assertEqual(live, {})
        utc_open = datetime(2026, 9, 22, 1, 0, tzinfo=price_history.timezone.utc)
        live = price_history.live_prices(
            snap(stock("2330", 1080.0, quote_date="2026-09-22")), utc_open
        )
        self.assertEqual(live, {"2330": (TODAY, 1080.0)})

    def test_pre_open_line_ends_at_the_last_real_close(self) -> None:
        self.seed({"2330": {"2026-09-18": 1070.0, "2026-09-21": 1080.0}})
        self.clock = time(8, 45)
        lines = price_history.sparklines(snap(stock("2330", 1080.0, quote_date="2026-09-22")))
        self.assertEqual(lines, {"2330": [1070.0, 1080.0]})
        self.assertNotIn("2026-09-22", self.stored()["2330"])


class LiveOnlyTest(PriceHistoryCase):
    def test_no_active_provider_records_nothing(self) -> None:
        self.assertEqual(price_history.record(snap(stock("2330", 1085.0), provider=None)), 0)
        self.assertFalse(self.path.exists())

    def test_cost_basis_estimates_are_never_recorded(self) -> None:
        """hasLivePrice=False 的 price 是成本價推的，寫進來只會畫出假平線。"""
        price_history.record(
            snap(stock("2330", 1085.0), stock("009816", 20.0, live=False))
        )
        self.assertEqual(set(self.stored()), {"2330"})

    def test_missing_or_nonsense_prices_are_skipped(self) -> None:
        price_history.record(
            snap(
                stock("A", None),
                stock("B", 0),
                stock("C", -5),
                stock("D", float("nan")),
                stock("E", True),
                stock("", 10.0),
            )
        )
        self.assertFalse(self.path.exists())

    def test_live_prices_matches_history_rule(self) -> None:
        live = price_history.live_prices(
            snap(stock("2330", 1085.0), stock("009816", 20.0, live=False)), at(TODAY)
        )
        self.assertEqual(live, {"2330": (TODAY, 1085.0)})
        self.assertEqual(
            price_history.live_prices(snap(stock("2330", 1085.0), provider=""), at(TODAY)), {}
        )


class PruneTest(PriceHistoryCase):
    def test_points_older_than_keep_days_are_pruned_on_write(self) -> None:
        old = (TODAY - timedelta(days=price_history.KEEP_DAYS + 1)).isoformat()
        edge = (TODAY - timedelta(days=price_history.KEEP_DAYS)).isoformat()
        self.seed(
            {
                "2330": {old: 900.0, edge: 950.0},
                "GONE": {old: 10.0},  # 只剩過期點的代碼整個拿掉
            }
        )
        price_history.record(snap(stock("2330", 1085.0)))
        self.assertEqual(
            self.stored(), {"2330": {edge: 950.0, "2026-09-22": 1085.0}}
        )

    def test_stale_live_quote_outside_retention_is_ignored(self) -> None:
        stale = (TODAY - timedelta(days=price_history.KEEP_DAYS + 5)).isoformat()
        self.assertEqual(
            price_history.record(snap(stock("2330", 1085.0, quote_date=stale))), 0
        )
        self.assertFalse(self.path.exists())

    def test_series_ignores_expired_points_even_before_a_write(self) -> None:
        old = (TODAY - timedelta(days=price_history.KEEP_DAYS + 1)).isoformat()
        self.seed({"2330": {old: 900.0, "2026-09-21": 1080.0, "2026-09-22": 1085.0}})
        self.assertEqual(price_history.series(["2330"]), {"2330": [1080.0, 1085.0]})


class SeriesTest(PriceHistoryCase):
    def ten_days(self) -> dict[str, float]:
        return {
            (TODAY - timedelta(days=9 - i)).isoformat(): float(100 + i) for i in range(10)
        }

    def test_last_n_points_oldest_to_newest(self) -> None:
        # 寫進檔案的順序故意打亂 —— 輸出要照日期排
        points = dict(reversed(list(self.ten_days().items())))
        self.seed({"2330": points})
        self.assertEqual(
            price_history.series(["2330"]),
            {"2330": [103.0, 104.0, 105.0, 106.0, 107.0, 108.0, 109.0]},
        )
        self.assertEqual(price_history.series(["2330"], n=3), {"2330": [107.0, 108.0, 109.0]})

    def test_fewer_than_two_points_means_no_line(self) -> None:
        self.seed({"2330": {"2026-09-22": 1085.0}, "0050": {}})
        self.assertEqual(price_history.series(["2330", "0050", "NOPE"]), {})

    def test_only_requested_symbols_are_returned(self) -> None:
        self.seed({"2330": self.ten_days(), "0050": self.ten_days()})
        self.assertEqual(set(price_history.series(["0050"])), {"0050"})

    def test_todays_live_price_overrides_the_stored_point(self) -> None:
        self.seed({"2330": {"2026-09-21": 1080.0, "2026-09-22": 1082.0}})
        live = {"2330": (TODAY, 1090.0)}
        self.assertEqual(
            price_history.series(["2330"], live=live), {"2330": [1080.0, 1090.0]}
        )

    def test_live_price_is_appended_when_today_is_not_stored_yet(self) -> None:
        self.seed({"2330": {"2026-09-21": 1080.0}})
        live = {"2330": (TODAY, 1090.0)}
        self.assertEqual(
            price_history.series(["2330"], live=live), {"2330": [1080.0, 1090.0]}
        )

    def test_missing_or_corrupt_file_is_empty(self) -> None:
        self.assertEqual(price_history.series(["2330"]), {})
        self.path.write_text("{ not json", "utf-8")
        self.assertEqual(price_history.series(["2330"]), {})
        self.path.write_bytes(b"\xff\xfe\x00garbage")
        self.assertEqual(price_history.series(["2330"]), {})
        self.seed({"2330": {"bad-date": 1.0, "2026-09-21": "x", "2026-09-22": 5.0}})
        self.assertEqual(price_history.series(["2330"]), {})

    def test_corrupt_file_is_rewritten_by_the_next_record(self) -> None:
        self.path.write_text("{ not json", "utf-8")
        self.assertEqual(price_history.record(snap(stock("2330", 1085.0))), 1)
        self.assertEqual(self.stored(), {"2330": {"2026-09-22": 1085.0}})

    def test_bad_entries_are_dropped_but_good_ones_survive(self) -> None:
        self.seed(
            {
                "2330": {"bad-date": 1.0, "2026-09-19": "x", "2026-09-21": 1080.0},
                "0050": [1, 2, 3],
            }
        )
        price_history.record(snap(stock("2330", 1085.0)))
        self.assertEqual(
            self.stored(), {"2330": {"2026-09-21": 1080.0, "2026-09-22": 1085.0}}
        )

    def test_unreadable_file_is_not_overwritten_with_a_partial_store(self) -> None:
        """讀檔失敗（鎖檔）不是「沒有資料」—— 寫下去會把整份歷史蓋成一天。"""
        self.seed({"2330": {"2026-09-18": 1070.0, "2026-09-21": 1080.0}})
        before = self.path.read_bytes()
        real = Path.read_text
        target = self.path

        def locked(path, *a, **kw):
            if Path(path) == target:
                raise PermissionError("locked by another process")
            return real(path, *a, **kw)

        with mock.patch.object(Path, "read_text", locked):
            self.assertEqual(price_history.record(snap(stock("2330", 1085.0))), 0)
            # 讀不到存檔時只剩這一輪的即時點（一點 → 不畫線），不會炸
            self.assertEqual(price_history.sparklines(snap(stock("2330", 1085.0))), {})
        self.assertEqual(self.path.read_bytes(), before)

    def test_sparklines_records_then_returns_series_for_held_stocks(self) -> None:
        self.seed({"2330": {"2026-09-19": 1070.0, "2026-09-21": 1080.0}})
        lines = price_history.sparklines(
            snap(stock("2330", 1085.0), stock("009816", 20.0, live=False))
        )
        self.assertEqual(lines, {"2330": [1070.0, 1080.0, 1085.0]})
        self.assertEqual(self.stored()["2330"]["2026-09-22"], 1085.0)

    def test_removed_or_renamed_symbol_has_no_line_and_ages_out(self) -> None:
        """持股改代碼／移除：舊代碼不再出現在 sparklines，點在 KEEP_DAYS 後修剪。"""
        self.seed({"OLD": {"2026-09-18": 50.0, "2026-09-21": 51.0}})
        self.assertEqual(price_history.sparklines(snap(stock("NEW", 52.0))), {})
        self.assertIn("OLD", self.stored())

        self.today = TODAY + timedelta(days=price_history.KEEP_DAYS + 1)
        price_history.record(snap(stock("NEW", 53.0)))
        self.assertNotIn("OLD", self.stored())

    def test_sparklines_never_raises(self) -> None:
        out = io.StringIO()
        with mock.patch.object(price_history, "_load_locked", side_effect=RuntimeError("boom")),                 contextlib.redirect_stdout(out):
            self.assertEqual(price_history.sparklines(snap(stock("2330", 1085.0))), {})
        self.assertIn("boom", out.getvalue())


class AtomicWriteTest(PriceHistoryCase):
    def test_failed_replace_keeps_the_old_file_intact(self) -> None:
        price_history.record(snap(stock("2330", 1080.0)))
        before = self.path.read_bytes()

        self.today = TODAY + timedelta(days=1)
        with mock.patch.object(price_history.os, "replace", side_effect=OSError("locked")):
            self.assertEqual(price_history.record(snap(stock("2330", 1090.0))), 0)

        self.assertEqual(self.path.read_bytes(), before)
        self.assertEqual(sorted(p.name for p in self.path.parent.iterdir()), [self.path.name])

    def test_failed_write_before_replace_never_touches_the_target(self) -> None:
        price_history.record(snap(stock("2330", 1080.0)))
        before = self.path.read_bytes()

        self.today = TODAY + timedelta(days=1)
        with mock.patch.object(price_history.os, "fsync", side_effect=OSError("disk full")):
            self.assertEqual(price_history.record(snap(stock("2330", 1090.0))), 0)

        self.assertEqual(self.path.read_bytes(), before)
        self.assertFalse(self.path.with_name(self.path.name + ".tmp").exists())

    def test_writes_go_through_a_temp_file_and_replace(self) -> None:
        calls: list[tuple[str, str]] = []
        real = os.replace

        def spy(src, dst):
            calls.append((Path(src).name, Path(dst).name))
            return real(src, dst)

        with mock.patch.object(price_history.os, "replace", side_effect=spy):
            price_history.record(snap(stock("2330", 1080.0)))

        self.assertEqual(calls, [("price_history.json.tmp", "price_history.json")])
        body = json.loads(self.path.read_text("utf-8"))
        self.assertEqual(body["version"], price_history.FORMAT_VERSION)

    def test_creates_the_data_dir_when_missing(self) -> None:
        price_history.DATA_PATH = Path(self._tmp.name) / "nested" / "price_history.json"
        self.path = price_history.DATA_PATH
        price_history.record(snap(stock("2330", 1080.0)))
        self.assertEqual(self.stored(), {"2330": {"2026-09-22": 1080.0}})


class ConcurrencyTest(PriceHistoryCase):
    def test_concurrent_snapshots_never_lose_or_corrupt_points(self) -> None:
        """FastAPI 的同步端點跑在 threadpool，snapshot() 可能同時好幾個在跑。"""
        symbols = [f"S{i:02d}" for i in range(16)]
        errors: list[BaseException] = []

        def worker(sym: str) -> None:
            try:
                for n in range(20):
                    price_history.sparklines(snap(stock(sym, 100.0 + n)))
            except BaseException as exc:  # noqa: BLE001
                errors.append(exc)

        threads = [threading.Thread(target=worker, args=(s,)) for s in symbols]
        for t in threads:
            t.start()
        for t in threads:
            t.join()

        self.assertEqual(errors, [])
        stored = self.stored()  # 檔案一定是完整的 JSON
        self.assertEqual(set(stored), set(symbols))
        for sym in symbols:
            self.assertEqual(stored[sym], {"2026-09-22": 119.0})
        self.assertFalse(self.path.with_name(self.path.name + ".tmp").exists())


class DataDirTest(unittest.TestCase):
    def test_respects_mywallet_data_dir(self) -> None:
        """跟 history.py / portfolio.py 同一個解析規則 —— 在乾淨的行程裡驗，
        不 reload 這個行程裡的模組。"""
        with tempfile.TemporaryDirectory() as tmp:
            env = {**os.environ, "MYWALLET_DATA_DIR": tmp, "PYTHONUTF8": "1"}
            out = subprocess.run(
                [sys.executable, "-c", "import price_history; print(price_history.DATA_PATH)"],
                cwd=BACKEND,
                env=env,
                capture_output=True,
                text=True,
                check=True,
            ).stdout.strip()
            self.assertEqual(Path(out), Path(tmp) / "price_history.json")

    def test_defaults_next_to_the_other_data_files(self) -> None:
        import history
        import portfolio

        self.assertEqual(
            price_history.DATA_PATH, portfolio.resolve_data_dir() / "price_history.json"
        )
        self.assertEqual(price_history.DATA_PATH.parent, history.DATA_PATH.parent)


class SharedModuleBoundaryTest(unittest.TestCase):
    """price_history 是本機專屬 —— 共用模組 import 它，雲端容器啟動就會炸。"""

    # 跟 cloud/Dockerfile 的 COPY 清單同一份
    SHARED = (
        "portfolio", "fees", "brokers", "trade_logic", "fx_logic", "liability_logic",
        "dividend_logic", "expense_logic", "income_logic", "recurring_expense_logic",
        "ai_analysis",
    )

    def test_no_shared_module_imports_price_history(self) -> None:
        import ast

        for name in self.SHARED:
            path = BACKEND / f"{name}.py"
            if not path.exists():
                continue
            found = set()
            for node in ast.walk(ast.parse(path.read_text("utf-8"))):
                if isinstance(node, ast.Import):
                    found |= {a.name.split(".")[0] for a in node.names}
                elif isinstance(node, ast.ImportFrom) and node.module:
                    found.add(node.module.split(".")[0])
            self.assertNotIn("price_history", found, name)


class RuntimeSnapshotTest(unittest.TestCase):
    """runtime.snapshot() 把 sparklines 掛在頂層、不進 compute()，並交給 agent 推。"""

    def setUp(self) -> None:
        import portfolio

        self._tmp = tempfile.TemporaryDirectory()
        root = Path(self._tmp.name)
        self._pf, self._bk = portfolio.DATA_PATH, portfolio.BACKUP_DIR
        self._ph = price_history.DATA_PATH
        portfolio.DATA_PATH = root / "portfolio.json"
        portfolio.BACKUP_DIR = root / "backups"
        price_history.DATA_PATH = root / "price_history.json"
        portfolio.save(
            {
                "version": 1,
                "stocks": [
                    {"id": "s1", "symbol": "2330", "name": "台積電",
                     "lots": [{"shares": 1000, "cost": 500, "broker": "sinopac"}]},
                    {"id": "s2", "symbol": "009816", "name": "某ETF",
                     "lots": [{"shares": 1000, "cost": 10, "broker": ""}]},
                ],
                "cash": [],
                "liabilities": [],
                "targets": {"stock": 0, "cash": 0},
            }
        )
        price_history.DATA_PATH.write_text(
            json.dumps({"version": 1, "prices": {"2330": {"2026-09-21": 1080.0}}}), "utf-8"
        )

    def tearDown(self) -> None:
        import portfolio

        portfolio.DATA_PATH, portfolio.BACKUP_DIR = self._pf, self._bk
        price_history.DATA_PATH = self._ph
        self._tmp.cleanup()

    def test_snapshot_carries_sparklines_and_offers_them(self) -> None:
        import portfolio
        import runtime

        quotes = {
            "2330": {"price": 1085.0, "source": "sinopac", "date": "2026-09-22"},
            "009816": None,
        }
        status = {"activeProvider": "sinopac", "provider": "auto", "providers": {},
                  "logged_in": True, "message": ""}
        rates = {"rates": {"TWD": 1.0}, "source": "fallback", "updatedAt": 0}
        with mock.patch.object(runtime.HUB, "quotes", return_value=quotes), \
                mock.patch.object(runtime.HUB, "status", return_value=status), \
                mock.patch.object(runtime, "rates", return_value=rates), \
                mock.patch.object(runtime.history, "record", return_value=None), \
                mock.patch.object(runtime.AGENT, "offer") as offer, \
                mock.patch.object(price_history, "taipei_now", return_value=at(TODAY)):
            result = runtime.snapshot()

        self.assertEqual(result["sparklines"], {"2330": [1080.0, 1085.0]})
        offered = offer.call_args.args[0]
        self.assertEqual(offered["sparklines"], {"2330": [1080.0, 1085.0]})
        # compute() 本身不產生這個鍵 —— 它是 snapshot 層疊上去的
        self.assertNotIn(
            "sparklines",
            portfolio.compute(portfolio.load(), quotes, {"TWD": 1.0}),
        )


if __name__ == "__main__":
    unittest.main()
