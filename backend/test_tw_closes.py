"""證交所／櫃買收盤價後援。

用法（在 backend/ 底下）：
    python -m unittest test_tw_closes -v
"""

from __future__ import annotations

import unittest
from unittest import mock

import tw_closes

TSE_ROWS = [
    {
        "Date": "1151008",
        "Code": "2345",
        "Name": "智邦",
        "OpeningPrice": "1990.00",
        "HighestPrice": "2100.00",
        "LowestPrice": "1970.00",
        "ClosingPrice": "2070.00",
        "Change": "55.0000",
    },
    {
        "Date": "1151008",
        "Code": "009816",
        "Name": "凱基台灣TOP50",
        "OpeningPrice": "16.95",
        "HighestPrice": "16.96",
        "LowestPrice": "16.87",
        "ClosingPrice": "16.87",
        "Change": "-0.1700",
    },
    {
        "Date": "1151008",
        "Code": "00625K",
        "Name": "富邦上証+R",
        "OpeningPrice": "",
        "HighestPrice": "",
        "LowestPrice": "",
        "ClosingPrice": "",
        "Change": "0.0000",
    },
]

TSE_CSV = (
    "日期,證券代號,證券名稱,成交股數,成交金額,開盤價,最高價,最低價,收盤價,漲跌價差,成交筆數\n"
    '"1151008","2345","智邦","3176284","5729393175","1990.00","2100.00","1970.00","2070.00","55.0000","7726"\n'
    '"1151008","009816","凱基台灣TOP50","1","1","16.95","16.96","16.87","16.87","-0.1700","1"\n'
    '"1151008","00625K","富邦上証+R","0","0","--","--","--","--","0.0000","0"\n'
)

TPEX_ROWS = [
    {
        "Date": "1151008",
        "SecuritiesCompanyCode": "6488",
        "CompanyName": "環球晶",
        "Close": "493.00",
        "Change": "-7.00 ",
        "Open": "500.00",
        "High": "502.00",
        "Low": "490.00",
    }
]


class ParseTest(unittest.TestCase):
    def test_roc_date(self) -> None:
        self.assertEqual(tw_closes.roc_date("1151008"), "2026-10-08")
        self.assertIsNone(tw_closes.roc_date("1151332"))
        self.assertIsNone(tw_closes.roc_date(""))

    def test_listed_closes_keep_the_session_move(self) -> None:
        rows = tw_closes.parse_rows(TSE_ROWS, "twse")
        assert rows is not None
        self.assertNotIn("00625K", rows)
        acbel = rows["2345"]
        self.assertEqual(acbel["price"], 2070.0)
        self.assertEqual(acbel["previousClose"], 2015.0)
        self.assertEqual(acbel["change"], 55.0)
        self.assertAlmostEqual(acbel["changePercent"], 2.73)
        self.assertEqual(acbel["date"], "2026-10-08")
        self.assertTrue(acbel["isClose"])
        self.assertEqual((acbel["source"], acbel["sourceLabel"]), ("twse", "證交所收盤價"))
        etf = rows["009816"]
        self.assertEqual(etf["price"], 16.87)
        self.assertEqual(etf["previousClose"], 17.04)
        self.assertEqual(etf["change"], -0.17)
        self.assertEqual(etf["name"], "凱基台灣TOP50")

    def test_otc_change_may_have_trailing_space(self) -> None:
        rows = tw_closes.parse_rows(TPEX_ROWS, "tpex")
        assert rows is not None
        quote = rows["6488"]
        self.assertEqual(quote["price"], 493.0)
        self.assertEqual(quote["change"], -7.0)
        self.assertEqual(quote["previousClose"], 500.0)
        self.assertEqual(quote["sourceLabel"], "櫃買收盤價")

    def test_website_csv_matches_openapi_rows(self) -> None:
        from_csv = tw_closes.parse_rows(tw_closes.csv_rows(TSE_CSV), "twse")
        from_api = tw_closes.parse_rows(TSE_ROWS, "twse")
        assert from_csv is not None and from_api is not None
        self.assertEqual(sorted(from_csv), sorted(from_api))
        for symbol, quote in from_api.items():
            self.assertEqual(
                {k: v for k, v in from_csv[symbol].items() if k != "updatedAt"},
                {k: v for k, v in quote.items() if k != "updatedAt"},
            )

    def test_csv_with_unknown_header_is_not_rows(self) -> None:
        self.assertIsNone(tw_closes.csv_rows("<html>維護中</html>"))
        self.assertIsNone(tw_closes.csv_rows(""))
        self.assertIsNone(tw_closes.csv_rows(None))

    def test_empty_or_broken_payload_is_not_a_successful_fetch(self) -> None:
        self.assertIsNone(tw_closes.parse_rows([], "twse"))
        self.assertIsNone(tw_closes.parse_rows({"message": "err"}, "twse"))
        self.assertIsNone(tw_closes.parse_rows(None, "twse"))
        self.assertIsNone(tw_closes.parse_rows([{"Code": "2345", "ClosingPrice": "0", "Date": "1151008"}], "twse"))


class FetchTest(unittest.TestCase):
    def setUp(self) -> None:
        tw_closes.clear_cache()

    def tearDown(self) -> None:
        tw_closes.clear_cache()

    def test_listed_hit_does_not_ask_the_otc_market(self) -> None:
        def fake_text(url: str) -> str:
            self.assertIn("www.twse.com.tw", url)
            return TSE_CSV

        with (
            mock.patch.object(tw_closes, "_get_text", side_effect=fake_text) as get_text,
            mock.patch.object(tw_closes, "_get") as get,
        ):
            out = tw_closes.quotes(["2345", "009816", "2345"])
        self.assertEqual(get_text.call_count, 1)
        get.assert_not_called()
        self.assertEqual(out["2345"]["price"], 2070.0)
        self.assertEqual(out["009816"]["price"], 16.87)
        self.assertIsNone(out.get("00625K"))

    def test_symbol_missing_from_twse_falls_through_to_tpex(self) -> None:
        def fake(url: str) -> list:
            self.assertIn("tpex", url)
            return TPEX_ROWS

        with (
            mock.patch.object(tw_closes, "_get_text", return_value=TSE_CSV),
            mock.patch.object(tw_closes, "_get", side_effect=fake) as get,
        ):
            out = tw_closes.quotes(["2345", "6488"])
        self.assertEqual(get.call_count, 1)
        self.assertEqual(out["2345"]["source"], "twse")
        self.assertEqual(out["6488"]["source"], "tpex")

    def test_broken_website_csv_falls_back_to_openapi(self) -> None:
        def fake(url: str) -> list:
            self.assertIn("openapi.twse.com.tw", url)
            return TSE_ROWS

        for broken in (mock.DEFAULT, "<html>維護中</html>"):
            tw_closes.clear_cache()
            effect = RuntimeError("down") if broken is mock.DEFAULT else None
            with (
                mock.patch.object(tw_closes, "_get_text", side_effect=effect, return_value=broken),
                mock.patch.object(tw_closes, "_get", side_effect=fake),
            ):
                self.assertEqual(tw_closes.quotes(["2345"])["2345"]["price"], 2070.0)

    def test_unknown_symbol_is_none_not_zero(self) -> None:
        with (
            mock.patch.object(tw_closes, "_get_text", return_value=TSE_CSV),
            mock.patch.object(tw_closes, "_get", return_value=[]),
        ):
            out = tw_closes.quotes(["9999"])
        self.assertIsNone(out["9999"])

    def test_failed_fetch_keeps_the_last_good_close(self) -> None:
        with mock.patch.object(tw_closes, "CACHE_SECONDS", 0):
            with mock.patch.object(tw_closes, "_get_text", return_value=TSE_CSV):
                self.assertEqual(tw_closes.quotes(["2345"])["2345"]["price"], 2070.0)
            with (
                mock.patch.object(tw_closes, "_get_text", side_effect=RuntimeError("down")),
                mock.patch.object(tw_closes, "_get", side_effect=RuntimeError("down")),
            ):
                self.assertEqual(tw_closes.quotes(["2345"])["2345"]["price"], 2070.0)

    def test_failed_fetch_with_nothing_cached_is_none(self) -> None:
        with (
            mock.patch.object(tw_closes, "_get_text", side_effect=RuntimeError("down")),
            mock.patch.object(tw_closes, "_get", side_effect=RuntimeError("down")),
        ):
            self.assertIsNone(tw_closes.quotes(["2345"])["2345"])


if __name__ == "__main__":
    unittest.main()
