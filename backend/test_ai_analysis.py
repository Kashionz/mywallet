"""AI 健檢資料最小化與 Responses API 解析測試（不打真實網路）。"""

from __future__ import annotations

import json
import unittest
from datetime import date
from unittest import mock

import ai_analysis


SNAPSHOT = {
    "totals": {
        "total": 1_000_000,
        "netWorth": 800_000,
        "stockMarketValue": 700_000,
        "cashTwd": 300_000,
        "liabilities": 200_000,
        "netUnrealizedPct": 12.34,
        "dayPlPct": -0.5,
    },
    "stocks": [
        {
            "symbol": "2330",
            "name": "台積電",
            "marketValue": 700_000,
            "netUnrealizedPct": 8.5,
            "hasLivePrice": True,
            "lots": [{"broker": "secret-broker", "note": "私人備註"}],
        }
    ],
    "cashByCurrency": [{"currency": "TWD", "twdValue": 300_000, "percent": 30}],
    "liabilities": [
        {
            "kind": "loan",
            "institution": "不應送出的銀行",
            "currency": "TWD",
            "twdValue": 200_000,
            "rate": 2.5,
            "monthlyPayment": 10_000,
            "termMonths": 20,
            "note": "不應送出的備註",
        }
    ],
    "allocation": [
        {"key": "stock", "label": "台股", "value": 700_000, "percent": 70}
    ],
    "rebalance": {"enabled": True, "targets": {"stock": 60, "cash": 40}, "rows": []},
    "fx": {"source": "online"},
}

EXPENSES = [
    {
        "id": "exp-1",
        "date": "2026-09-05",
        "title": "不應送出的品項",
        "category": "餐飲聚會",
        "merchant": "不應送出的商家",
        "currency": "TWD",
        "amount": 1200,
        "note": "不應送出的消費備註",
    },
    {
        "id": "exp-2",
        "date": "2026-08-10",
        "title": "Hotel",
        "category": "旅遊住宿",
        "merchant": "Private Hotel",
        "currency": "JPY",
        "amount": 30000,
        "note": "private",
    },
    {
        "id": "exp-old",
        "date": "2024-01-01",
        "title": "太舊",
        "category": "其他",
        "currency": "TWD",
        "amount": 999,
    },
]


class SanitizedPortfolioTest(unittest.TestCase):
    def test_excludes_personal_and_free_text_fields(self) -> None:
        result = ai_analysis.sanitized_portfolio(SNAPSHOT)
        encoded = json.dumps(result, ensure_ascii=False)

        self.assertNotIn("不應送出的銀行", encoded)
        self.assertNotIn("私人備註", encoded)
        self.assertNotIn("secret-broker", encoded)
        self.assertEqual(result["holdings"][0]["portfolioPct"], 70)
        self.assertEqual(result["liabilities"][0]["annualRatePct"], 2.5)

    def test_rebalance_holdings_are_not_sent(self) -> None:
        """逐檔買賣股數不給模型 —— 指示禁止它要求買賣特定證券；類別層級照舊。"""
        rebalance = {
            **SNAPSHOT["rebalance"],
            "holdings": [
                {"stockId": "stk-secret-id", "symbol": "2330", "name": "台積電",
                 "action": "reduce", "shares": 24, "price": 1180.0, "amount": 28320.0}
            ],
        }
        result = ai_analysis.sanitized_portfolio({**SNAPSHOT, "rebalance": rebalance})

        self.assertNotIn("holdings", result["rebalance"])
        self.assertNotIn("stk-secret-id", json.dumps(result, ensure_ascii=False))
        self.assertEqual(result["rebalance"], {
            **SNAPSHOT["rebalance"], "basis": "totalAssets", "basisAmount": 1_000_000
        })

    def test_missing_rebalance_is_reported_as_disabled(self) -> None:
        snapshot = {k: v for k, v in SNAPSHOT.items() if k != "rebalance"}
        self.assertEqual(
            ai_analysis.sanitized_portfolio(snapshot)["rebalance"], {"enabled": False}
        )

    def test_only_sends_twenty_largest_holdings(self) -> None:
        snapshot = {**SNAPSHOT, "stocks": []}
        snapshot["stocks"] = [
            {"symbol": str(i), "marketValue": i * 1_000, "name": str(i),
             "hasLivePrice": i != 24} for i in range(25)
        ]
        result = ai_analysis.sanitized_portfolio(snapshot)

        self.assertEqual(len(result["holdings"]), 20)
        self.assertEqual(result["holdings"][0]["symbol"], "24")
        self.assertEqual(result["holdings"][-1]["symbol"], "5")
        self.assertEqual(result["holdingsSummary"], {
            "totalCount": 25,
            "shownCount": 20,
            "omittedValue": 10_000,
            "omittedPctOfAssets": 1,
            "unpricedCount": 1,
            "unpricedPctOfAssets": 2.4,
        })

    def test_expenses_include_item_and_note_but_exclude_merchant(self) -> None:
        result = ai_analysis.sanitized_expenses(
            EXPENSES, today=date(2026, 9, 21)
        )
        encoded = json.dumps(result, ensure_ascii=False)

        self.assertEqual(result["window"], {"from": "2025-10-01", "to": "2026-09-21"})
        self.assertEqual(result["recordCount"], 2)
        self.assertIn("餐飲聚會", encoded)
        self.assertIn("旅遊住宿", encoded)
        self.assertIn("不應送出的品項", encoded)
        self.assertIn("不應送出的消費備註", encoded)
        self.assertNotIn("不應送出的商家", encoded)
        self.assertNotIn("太舊", encoded)
        self.assertEqual([row["month"] for row in result["monthly"]], ["2026-08", "2026-09"])
        self.assertEqual(
            result["transactions"],
            [
                {
                    "date": "2026-08-10",
                    "title": "Hotel",
                    "category": "旅遊住宿",
                    "currency": "JPY",
                    "amount": 30000.0,
                    "note": "private",
                },
                {
                    "date": "2026-09-05",
                    "title": "不應送出的品項",
                    "category": "餐飲聚會",
                    "currency": "TWD",
                    "amount": 1200.0,
                    "note": "不應送出的消費備註",
                },
            ],
        )

    def test_one_off_income_is_not_counted_as_spending(self) -> None:
        rows = [
            *EXPENSES,
            {
                "date": "2026-09-06",
                "title": "舊筆電",
                "category": "物品出售",
                "currency": "TWD",
                "amount": 8000,
                "note": "拍賣",
                "kind": "income",
                "merchant": "不該出現的買家",
            },
        ]
        spending = ai_analysis.sanitized_expenses(rows, today=date(2026, 9, 21))
        income = ai_analysis.sanitized_expenses(rows, today=date(2026, 9, 21), kind="income")
        self.assertEqual(spending["recordCount"], 2)
        self.assertNotIn("舊筆電", json.dumps(spending, ensure_ascii=False))
        self.assertEqual(income["recordCount"], 1)
        self.assertEqual(income["transactions"][0]["title"], "舊筆電")
        self.assertEqual(income["transactions"][0]["amount"], 8000.0)
        encoded = json.dumps(income, ensure_ascii=False)
        self.assertNotIn("不該出現的買家", encoded)


class AnalyzeTest(unittest.TestCase):
    def test_requires_api_key_before_network_call(self) -> None:
        with mock.patch("urllib.request.urlopen") as urlopen:
            with self.assertRaisesRegex(ai_analysis.AnalysisError, "API Key"):
                ai_analysis.analyze(SNAPSHOT, "", "gpt-5.6-terra")
        urlopen.assert_not_called()

    def test_parses_structured_output_and_disables_storage(self) -> None:
        analysis = {
            "summary": "整體配置尚可。",
            "riskLevel": "medium",
            "highlights": [],
            "suggestions": [
                {
                    "title": "檢查集中度",
                    "reason": "單一持股占比較高。",
                    "action": "設定可接受的持股上限。",
                    "priority": "high",
                }
            ],
            "disclaimer": "本內容僅供參考。",
        }
        api_payload = {
            "output": [
                {
                    "type": "message",
                    "content": [{"type": "output_text", "text": json.dumps(analysis)}],
                }
            ],
            "usage": {"total_tokens": 123},
        }
        response = mock.MagicMock()
        response.__enter__.return_value.read.return_value = json.dumps(api_payload).encode()

        with mock.patch("urllib.request.urlopen", return_value=response) as urlopen:
            result = ai_analysis.analyze(
                SNAPSHOT, "sk-test", "gpt-5.6-terra", EXPENSES
            )

        request = urlopen.call_args.args[0]
        sent = json.loads(request.data.decode())
        self.assertFalse(sent["store"])
        self.assertEqual(sent["instructions"], ai_analysis.ANALYSIS_INSTRUCTIONS)
        self.assertIn("必須依 `rebalance.basis`", sent["instructions"])
        self.assertIn("不得判定現金緩衝", sent["instructions"])
        self.assertIn("在目前已記錄資料中最高", sent["instructions"])
        self.assertEqual(sent["text"]["format"]["type"], "json_schema")
        self.assertIn("spending", sent["input"])
        self.assertIn("oneOffIncome", sent["input"])
        self.assertIn("oneOffIncome", sent["instructions"])
        self.assertIn("不應送出的品項", sent["input"])
        self.assertIn("不應送出的消費備註", sent["input"])
        self.assertNotIn("Private Hotel", sent["input"])
        self.assertEqual(result["riskLevel"], "medium")
        self.assertEqual(result["model"], "gpt-5.6-terra")
        self.assertEqual(result["usage"]["total_tokens"], 123)

    def test_retries_when_structured_output_hits_token_limit(self) -> None:
        analysis = {
            "summary": "重試後完成。",
            "riskLevel": "medium",
            "highlights": [],
            "suggestions": [
                {
                    "title": "檢查配置",
                    "reason": "需要定期檢視。",
                    "action": "每季檢查一次。",
                    "priority": "medium",
                }
            ],
            "disclaimer": "本內容僅供參考。",
        }
        incomplete_payload = {
            "status": "incomplete",
            "incomplete_details": {"reason": "max_output_tokens"},
            "output": [
                {
                    "type": "message",
                    "content": [{"type": "output_text", "text": '{"summary":'}],
                }
            ],
        }
        completed_payload = {
            "status": "completed",
            "output": [
                {
                    "type": "message",
                    "content": [{"type": "output_text", "text": json.dumps(analysis)}],
                }
            ],
            "usage": {"total_tokens": 2345},
        }

        def response_for(payload: dict[str, object]) -> mock.MagicMock:
            response = mock.MagicMock()
            response.__enter__.return_value.read.return_value = json.dumps(payload).encode()
            return response

        with mock.patch(
            "urllib.request.urlopen",
            side_effect=[response_for(incomplete_payload), response_for(completed_payload)],
        ) as urlopen:
            result = ai_analysis.analyze(
                SNAPSHOT, "sk-test", "gpt-5.6-terra", EXPENSES
            )

        self.assertEqual(result["summary"], "重試後完成。")
        self.assertEqual(urlopen.call_count, 2)
        first_request = json.loads(urlopen.call_args_list[0].args[0].data.decode())
        retry_request = json.loads(urlopen.call_args_list[1].args[0].data.decode())
        self.assertGreater(
            retry_request["max_output_tokens"], first_request["max_output_tokens"]
        )


if __name__ == "__main__":
    unittest.main()
