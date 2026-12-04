"""幣安現貨唯讀查詢與安全套用。"""

import copy
import unittest
from unittest.mock import Mock, patch

import binance_account
import binance_sync
import brokers
import portfolio


def stock(symbol, market, lots):
    return {"id": f"stk-{symbol}", "symbol": symbol, "name": symbol, "market": market, "dividends": 0, "lots": lots}


def lot(broker, shares, cost=1):
    return {"id": f"lot-{broker}-{shares}", "broker": broker, "shares": shares, "cost": cost, "note": ""}


class BinanceAccountTest(unittest.TestCase):
    def test_free_plus_locked_and_no_zero(self):
        payload = {"balances": [
            {"asset": "BTC", "free": "0.125", "locked": "0.25"},
            {"asset": "ETH", "free": "0", "locked": "0"},
        ]}
        self.assertEqual(binance_account.parse_balances(payload), [{"symbol": "BTC", "shares": 0.375}])

    def test_bad_response_is_error_not_empty_account(self):
        for payload in ({}, {"balances": None}, {"balances": [{"asset": "BTC", "free": "?", "locked": "0"}]}):
            with self.subTest(payload=payload), self.assertRaises(binance_account.BinanceAccountError):
                binance_account.parse_balances(payload)

    @patch("binance_account.requests.get")
    def test_signed_get_only(self, get):
        response = Mock()
        response.status_code = 200
        response.json.return_value = {"balances": []}
        get.return_value = response
        with patch("binance_account.time.time", return_value=1):
            self.assertEqual(binance_account.positions("KEY", "SECRET"), [])
        url = get.call_args.args[0]
        self.assertIn("/api/v3/account?recvWindow=5000&timestamp=1000&signature=", url)
        self.assertEqual(get.call_args.kwargs["headers"], {"X-MBX-APIKEY": "KEY"})


    def test_errors_say_the_cause_not_the_exception_class(self):
        import requests

        def http_error(status, body=None):
            res = Mock()
            res.status_code = status
            if body is None:
                res.json.side_effect = ValueError("no json")
            else:
                res.json.return_value = body
            return requests.HTTPError(response=res)

        cases = [
            (http_error(401, {"code": -2015, "msg": "Invalid API-key"}), "幣安拒絕了這組 API Key"),
            (http_error(400, {"code": -1021}), "時間跟幣安差太多"),
            (http_error(429), "限制查詢次數"),
            (http_error(502), "幣安暫時無法回應"),
            (http_error(400, {"code": -1100}), "幣安回應錯誤（400）"),
            (requests.Timeout(), "連線幣安逾時"),
            (requests.ConnectionError(), "連不上幣安"),
            (ValueError("bad json"), "格式不正確"),
        ]
        for exc, expected in cases:
            with self.subTest(expected=expected), patch("binance_account.requests.get", side_effect=exc):
                with self.assertRaises(binance_account.BinanceAccountError) as ctx:
                    binance_account.positions("KEY", "SECRET")
                self.assertIn(expected, str(ctx.exception))
                self.assertNotIn("Error", str(ctx.exception))
                self.assertNotIn("SECRET", str(ctx.exception))


class BinanceSyncTest(unittest.TestCase):
    def setUp(self):
        self.assertNotIn("binance", brokers.API_PROVIDERS)
        self.assertFalse(brokers.has_api("binance"))
        self.data = {"stocks": [
            stock("BTC", "CRYPTO", [lot("binance", 0.2, 30000), lot("other", 0.1, 32000)]),
            stock("ETH", "CRYPTO", [lot("", 1, 1000)]),
            stock("2330", "TSE", [lot("binance", 1000, 600)]),
        ]}
        self.remote = [{"symbol": "BTC", "shares": 0.3}, {"symbol": "ETH", "shares": 2}, {"symbol": "SOL", "shares": 5}]

    def test_plan_excludes_other_markets_and_protects_untagged(self):
        plan = binance_sync.build_plan(self.data, self.remote)
        self.assertEqual([(i["symbol"], i["action"]) for i in plan["items"]],
                         [("BTC", "update"), ("ETH", "untagged"), ("SOL", "add")])

    def test_apply_preserves_other_lots_and_existing_cost(self):
        result = binance_sync.apply_to_data(self.data, self.remote, ["BTC", "SOL"], {"SOL": 100}, [])
        self.assertEqual(result["applied"], ["BTC", "SOL"])
        btc = self.data["stocks"][0]
        self.assertEqual([(l["broker"], l["shares"], l["cost"]) for l in btc["lots"]],
                         [("other", 0.1, 32000), ("binance", 0.3, 30000)])
        self.assertEqual(self.data["stocks"][2]["market"], "TSE")
        self.assertEqual(self.data["stocks"][3]["lots"][0]["cost"], 100)

    def test_new_cost_required_before_mutation(self):
        before = copy.deepcopy(self.data)
        with self.assertRaisesRegex(ValueError, "SOL"):
            binance_sync.apply_to_data(self.data, self.remote, ["BTC", "SOL"], {}, [])
        self.assertEqual(self.data, before)

    def test_remove_only_binance_lot_and_reject_remote_present(self):
        remote = self.remote[1:]
        result = binance_sync.apply_to_data(self.data, remote, [], {}, ["BTC"])
        self.assertEqual(result["removed"], ["BTC"])
        self.assertEqual(self.data["stocks"][0]["lots"], [lot("other", 0.1, 32000)])
        with self.assertRaises(ValueError):
            binance_sync.apply_to_data(self.data, self.remote, [], {}, ["ETH"])

    def test_small_crypto_price_keeps_eight_decimals(self):
        data = {"stocks": [stock("SHIB", "CRYPTO", [lot("binance", 1000000, 0.00001)])],
                "cash": [], "liabilities": [], "targets": {"stock": 0, "cash": 0}}
        result = portfolio.compute(data, {"CRYPTO:SHIB": {"price": 0.00001234}}, {"USD": 30})
        self.assertEqual(result["stocks"][0]["price"], 0.00001234)


if __name__ == "__main__":
    unittest.main()
