"""TR001 解析與跨券商對帳：只產報表、六種狀態、未標記保護、遮罩。"""

from __future__ import annotations

import json
import unittest

import brokers
import tdcc_logic as tl

# 改寫自上游 selfcheck 的合成資料（不是任何人的真實持倉）
TR001 = {
    "lastServerTime": "20260920",
    "accounts": [
        {
            "brokerNo": "9A92",
            "brokerAccount": "1234567",
            "brokerName": "永豐金證券",
            "items": [
                ["2330", "台積電", None, None, None, None, "11", "1,000", None, None, None, None, None, None, None, None, None, "600", "20260920", "TWD", None, "20260920"],
                ["0050", "元大台灣50", None, None, None, None, "11", "500", None, None, None, None, None, None, None, None, None, "140", "20260920", "TWD", None, "20260920"],
            ],
        },
        {
            "brokerNo": "8880",
            "acctSerNo": "7654321",
            "broker": "國泰綜合證券",
            "items": [
                ["2330", "台積電", None, None, None, None, "11", "2000", None, None, None, None, None, None, None, None, None, "600", "20260920", "TWD", None, "20260920"],
                ["2603", "長榮", None, None, None, None, "11", "3000", None, None, None, None, None, None, None, None, None, "100", "20260920", "TWD", None, "20260920"],
            ],
        },
    ],
}

STOCKS = [
    {"symbol": "2330", "name": "台積電", "lots": [{"shares": 1000, "cost": 500, "broker": "sinopac"}, {"shares": 2000, "cost": 550, "broker": "cathay"}]},
    {"symbol": "0050", "name": "元大台灣50", "lots": [{"shares": 500, "cost": 100, "broker": "永豐"}]},
    {"symbol": "2603", "name": "長榮", "lots": [{"shares": 1000, "cost": 90, "broker": "cathay"}]},
    {"symbol": "2317", "name": "鴻海", "lots": [{"shares": 1000, "cost": 100, "broker": "cathay"}]},
    {"symbol": "2454", "name": "聯發科", "lots": [{"shares": 1000, "cost": 800, "broker": "kgi"}]},
]


class ParseTest(unittest.TestCase):
    def test_parses_positional_items_and_masks_account(self) -> None:
        h = tl.stock_holdings(TR001)
        self.assertEqual(len(h), 4)
        self.assertEqual(h[0]["shares"], 1000.0)  # "1,000" 去千分位
        self.assertEqual(h[0]["brokerAccountLast4"], "4567")
        self.assertEqual(h[1]["securityType"], "etf")
        self.assertEqual(h[2]["brokerName"], "國泰綜合證券")  # broker 欄位後備
        self.assertEqual(h[2]["brokerAccountLast4"], "4321")  # acctSerNo 後備
        self.assertNotIn("1234567", json.dumps(h, ensure_ascii=False))

    def test_shape_errors(self) -> None:
        with self.assertRaises(tl.TdccProtocolError):
            tl.stock_holdings({})
        with self.assertRaises(tl.TdccProtocolError):
            tl.stock_holdings({"accounts": [{"brokerNo": "1", "items": [{"not": "array"}]}]})

    def test_guess_broker_code(self) -> None:
        self.assertEqual(tl.guess_broker_code("永豐金證券股份有限公司", brokers.ALIASES), "sinopac")
        self.assertEqual(tl.guess_broker_code("國泰綜合證券", brokers.ALIASES), "cathay")
        self.assertEqual(tl.guess_broker_code("某某證券", brokers.ALIASES), "")


class ReconcileTest(unittest.TestCase):
    def _run(self, broker_map, stocks=STOCKS, recent=frozenset()):
        return tl.reconcile(tl.stock_holdings(TR001), stocks, broker_map, normalize_broker=brokers.normalize, recent_symbols=recent)

    def test_unmapped_broker_rows_are_flagged_not_compared(self) -> None:
        r = self._run({})
        self.assertTrue(all(row["status"] == "unmapped-broker" for row in r["rows"]))
        self.assertEqual({b["brokerNo"] for b in r["brokers"]}, {"9A92", "8880"})

    def test_six_statuses(self) -> None:
        r = self._run({"9A92": "sinopac", "8880": "cathay"})
        by = {(row["broker"], row["symbol"]): row["status"] for row in r["rows"]}
        self.assertEqual(by[("sinopac", "2330")], "match")
        self.assertEqual(by[("sinopac", "0050")], "match")  # lot.broker 寫「永豐」也認得
        self.assertEqual(by[("cathay", "2330")], "match")
        self.assertEqual(by[("cathay", "2603")], "diff")  # 集保 3000 vs 本地 1000
        self.assertEqual(by[("cathay", "2317")], "local-only")  # 本地有、集保沒有
        self.assertNotIn(("kgi", "2454"), by)  # 沒對應到集保券商的本地批次不列
        self.assertEqual(r["counts"]["match"], 3)

    def test_tdcc_only_and_untagged(self) -> None:
        stocks = [
            {"symbol": "2330", "name": "台積電", "lots": [{"shares": 3000, "cost": 500, "broker": ""}]},
        ]
        r = self._run({"9A92": "sinopac", "8880": "cathay"}, stocks=stocks)
        by = {(row["broker"], row["symbol"]): row for row in r["rows"]}
        self.assertEqual(by[("sinopac", "2330")]["status"], "untagged")
        self.assertEqual(by[("sinopac", "2330")]["untaggedShares"], 3000.0)
        self.assertEqual(by[("cathay", "2603")]["status"], "tdcc-only")
        self.assertIsNone(by[("cathay", "2603")]["localShares"])

    def test_recent_trade_is_a_note_not_a_verdict(self) -> None:
        r = self._run({"8880": "cathay"}, recent={"2603"})
        row = next(x for x in r["rows"] if x["symbol"] == "2603" and x["broker"] == "cathay")
        self.assertEqual(row["status"], "diff")
        self.assertTrue(row["recentTrade"])

    def test_reconcile_does_not_mutate_inputs(self) -> None:
        import copy

        stocks = copy.deepcopy(STOCKS)
        before = json.dumps(stocks, sort_keys=True)
        self._run({"9A92": "sinopac"}, stocks=stocks)
        self.assertEqual(json.dumps(stocks, sort_keys=True), before)


if __name__ == "__main__":
    unittest.main()
