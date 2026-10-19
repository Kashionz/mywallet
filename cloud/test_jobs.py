"""券商同步指令佇列的測試：python -m unittest test_jobs -v

驗三件事，每一件都對應一個一定會發生的失敗：

1. **紅線** —— 遠端不能移除持倉、不能對沒有 API 的券商下指令、
   payload 不整包轉送。
2. **權限矩陣** —— 建立／查詢只認 session，領取／回報只認 agent token。
   兩個方向都要測（少測一邊等於沒測）。
3. **時間** —— 沒人領會過期、領走不回報會逾時、逾時之後的回報要被丟掉。

用 SQLite 跑，不需要 Postgres。
"""

from __future__ import annotations

import unittest
from datetime import datetime, timedelta, timezone

from _testenv import AGENT_HEADERS as AUTH
from _testenv import OWNER, forget_google, reset_db, run, use_google

from fastapi.testclient import TestClient  # noqa: E402

from app import db, job_store  # noqa: E402
from app.main import app  # noqa: E402
from app.models import Job  # noqa: E402


class JobQueueTest(unittest.TestCase):
    def setUp(self) -> None:
        self.client = TestClient(app)
        self.client.__enter__()
        reset_db()
        # agent 先出現一次，使用者才存在（get-or-create）
        self.client.post("/api/agent/heartbeat", headers=AUTH)
        use_google(OWNER)
        self.client.get("/auth/callback", follow_redirects=False)

    def tearDown(self) -> None:
        self.client.__exit__(None, None, None)
        forget_google()

    def plan_job(self, provider: str = "sinopac"):
        return self.client.post(
            "/api/jobs", json={"kind": "sync.plan", "payload": {"provider": provider}}
        )

    def _shift(self, job_id: str, field: str, delta: timedelta) -> None:
        """把時間往回推，模擬「已經過了很久」。

        不用 sleep —— 逾時門檻是分鐘級的，真的睡會讓這支測試跑十分鐘。
        """

        async def _go() -> None:
            async with db.session_factory()() as s:
                row = await s.get(Job, job_id)
                assert row is not None
                setattr(row, field, datetime.now(timezone.utc) - delta)
                await s.commit()

        run(_go())

    # ── 紅線 ──────────────────────────────────────────────────────────

    def test_remote_cannot_remove_holdings(self) -> None:
        """**這是整個佇列最重要的一條。**

        移除是唯一會讓股數變少的路徑（009816 從 7000 股變 335 股那次），
        所以遠端連表達這個意圖的欄位都不該有。而且要**明確拒絕**，不是安靜
        丟掉 —— 使用者以為勾了會刪、結果沒刪，比直接報錯更糟。
        """
        res = self.client.post(
            "/api/jobs",
            json={
                "kind": "sync.apply",
                "payload": {"provider": "sinopac", "symbols": ["2330"], "removeSymbols": ["0050"]},
            },
        )
        self.assertEqual(res.status_code, 400)
        self.assertIn("移除", res.json()["detail"])

    def test_payload_is_not_forwarded_wholesale(self) -> None:
        """逐欄挑，不整包轉送 —— 這是外部唯一流進本機券商程式碼的路徑。"""
        job = self.client.post(
            "/api/jobs",
            json={
                "kind": "sync.apply",
                "payload": {
                    "provider": "sinopac",
                    "symbols": ["2330"],
                    "importDividends": True,
                    "somethingElse": {"nested": "會不會被搬過去"},
                },
            },
        ).json()
        self.assertEqual(
            set(job["payload"]), {"provider", "symbols", "importDividends"}
        )

    def test_provider_without_api_is_rejected(self) -> None:
        """國泰、凱基沒有帳務 API，本機根本沒有能執行的路徑。"""
        for provider in ("cathay", "kgi"):
            with self.subTest(provider=provider):
                res = self.plan_job(provider)
                self.assertEqual(res.status_code, 400)
                self.assertIn("沒有 API", res.json()["detail"])

    def test_fubon_inventory_sync_can_be_triggered_remotely(self) -> None:
        self.assertEqual(self.plan_job("fubon").status_code, 200)

    def test_fubon_settlement_cash_sync_can_be_triggered_remotely(self) -> None:
        self.client.post("/api/agent/jobs/claim", headers=AUTH, json={"kinds": list(job_store.JOB_KINDS)})
        res = self.client.post("/api/jobs", json={"kind": "cash.plan", "payload": {"source": "fubon"}})
        self.assertEqual(res.status_code, 200)
        self.assertEqual(res.json()["payload"], {"source": "fubon"})

    def test_unknown_kind_is_rejected(self) -> None:
        res = self.client.post("/api/jobs", json={"kind": "place.order", "payload": {}})
        self.assertEqual(res.status_code, 400)

    def test_extended_jobs_reject_secrets_and_unexpected_fields(self):
        for kind, payload in (("cash.plan", {"source": "esun", "password": "placeholder"}),
                              ("cash.apply", {"source": "tdcc", "keys": ["k"], "version": 1, "binds": {"k": "id"}}),
                              ("binance.apply", {"symbols": ["BTC"], "version": 1, "removeSymbols": ["ETH"]}),
                              ("tdcc.reconcile", {"otp": "000000"})):
            with self.subTest(kind=kind):
                res = self.client.post("/api/jobs", json={"kind": kind, "payload": payload})
                self.assertEqual(res.status_code, 400)

    def test_old_agents_only_claim_original_jobs(self):
        rejected = self.client.post("/api/jobs", json={"kind": "cash.plan", "payload": {"source": "esun"}})
        self.assertEqual(rejected.status_code, 400)
        self.assertIn("更新 Windows", rejected.json()["detail"])
        self.client.post("/api/agent/jobs/claim", headers=AUTH, json={"kinds": list(job_store.JOB_KINDS)})
        extended = self.client.post("/api/jobs", json={"kind": "cash.plan", "payload": {"source": "esun"}}).json()
        self.assertEqual(extended["status"], "pending")
        self.assertIsNone(self.client.post("/api/agent/jobs/claim", headers=AUTH).json()["job"])
        claimed = self.client.post("/api/agent/jobs/claim", headers=AUTH, json={"kinds": list(job_store.JOB_KINDS)}).json()["job"]
        self.assertEqual(claimed["id"], extended["id"])

    def test_same_extended_job_cannot_be_submitted_twice(self):
        self.client.post("/api/agent/jobs/claim", headers=AUTH, json={"kinds": list(job_store.JOB_KINDS)})
        body = {"kind": "quotes.refresh", "payload": {}}
        self.assertEqual(self.client.post("/api/jobs", json=body).status_code, 200)
        self.assertEqual(self.client.post("/api/jobs", json=body).status_code, 400)

    def test_remote_apply_requires_version(self):
        res = self.client.post("/api/jobs", json={"kind": "cash.apply", "payload": {"source": "tdcc", "keys": ["k"]}})
        self.assertEqual(res.status_code, 400)

    def test_apply_without_symbols_is_rejected(self) -> None:
        res = self.client.post(
            "/api/jobs", json={"kind": "sync.apply", "payload": {"provider": "sinopac"}}
        )
        self.assertEqual(res.status_code, 400)

    # ── 權限矩陣 ──────────────────────────────────────────────────────

    def test_agent_token_cannot_create_jobs(self) -> None:
        """agent 不該給自己派工 —— 那條路徑存在的話，被偷走的 token 就能
        自己觸發同步。"""
        forget_google()
        self.client.cookies.clear()
        res = self.client.post(
            "/api/jobs", headers=AUTH, json={"kind": "sync.plan", "payload": {"provider": "sinopac"}}
        )
        self.assertEqual(res.status_code, 401)

    def test_session_cannot_claim_or_report(self) -> None:
        """領取與回報只認 agent token；瀏覽器 cookie 進不來。"""
        job = self.plan_job().json()
        self.assertEqual(self.client.post("/api/agent/jobs/claim").status_code, 401)
        self.assertEqual(
            self.client.post(f"/api/agent/jobs/{job['id']}/result", json={"ok": True}).status_code,
            401,
        )

    def test_anonymous_cannot_list_jobs(self) -> None:
        forget_google()
        self.client.cookies.clear()
        self.assertEqual(self.client.get("/api/jobs").status_code, 401)

    # ── 一輪完整的流程 ────────────────────────────────────────────────

    def test_full_round_trip(self) -> None:
        job = self.plan_job().json()
        self.assertEqual(job["status"], "pending")
        self.assertIsNone(job["result"])

        claimed = self.client.post("/api/agent/jobs/claim", headers=AUTH).json()["job"]
        self.assertEqual(claimed["id"], job["id"])
        self.assertEqual(claimed["status"], "running")
        self.assertEqual(claimed["payload"]["provider"], "sinopac")

        reported = self.client.post(
            f"/api/agent/jobs/{job['id']}/result",
            headers=AUTH,
            json={"ok": True, "result": {"ok": True, "items": [], "actionable": []}},
        ).json()
        self.assertTrue(reported["ok"])

        final = self.client.get(f"/api/jobs/{job['id']}").json()
        self.assertEqual(final["status"], "done")
        self.assertEqual(final["result"]["actionable"], [])
        self.assertIsNotNone(final["finishedAt"])

    def test_failure_message_reaches_the_browser(self) -> None:
        """本機回報的錯誤是給人看的一行字，要原樣送到前端。"""
        job = self.plan_job().json()
        self.client.post("/api/agent/jobs/claim", headers=AUTH)
        self.client.post(
            f"/api/agent/jobs/{job['id']}/result",
            headers=AUTH,
            json={"ok": False, "error": "無此權限使用此功能，請向營業員確認 API 是否已開通"},
        )
        final = self.client.get(f"/api/jobs/{job['id']}").json()
        self.assertEqual(final["status"], "failed")
        self.assertIn("營業員", final["error"])

    def test_claim_returns_none_when_queue_is_empty(self) -> None:
        self.assertIsNone(self.client.post("/api/agent/jobs/claim", headers=AUTH).json()["job"])

    def test_claim_takes_the_oldest_first(self) -> None:
        first = self.plan_job("sinopac").json()
        self._shift(first["id"], "created_at", timedelta(seconds=30))
        self.plan_job("sinopac")
        claimed = self.client.post("/api/agent/jobs/claim", headers=AUTH).json()["job"]
        self.assertEqual(claimed["id"], first["id"])

    def test_claim_takes_one_job_per_call(self) -> None:
        """一次只領一筆 —— 連跑好幾個券商查詢會讓心跳停掉，
        雲端就誤報成「這台電腦沒有開機」。"""
        self.plan_job("sinopac")
        self.plan_job("sinopac")
        self.assertIsNotNone(self.client.post("/api/agent/jobs/claim", headers=AUTH).json()["job"])
        remaining = [j for j in self.client.get("/api/jobs").json()["jobs"] if j["status"] == "pending"]
        self.assertEqual(len(remaining), 1)

    def test_a_claimed_job_is_not_handed_out_twice(self) -> None:
        """孤兒後端還活著的時候真的會有兩個 agent 在領（CLAUDE.md 那個坑）。
        領兩次等於同一個同步跑兩遍。"""
        job = self.plan_job().json()
        self.client.post("/api/agent/jobs/claim", headers=AUTH)
        again = self.client.post("/api/agent/jobs/claim", headers=AUTH).json()["job"]
        self.assertIsNone(again, f"{job['id']} 被領了第二次")

    # ── 時間 ──────────────────────────────────────────────────────────

    def test_pending_job_expires_when_nobody_claims_it(self) -> None:
        """本機沒開機時指令會堆積。同步一小時前的請求沒有意義，而且會在
        使用者早就忘記的時候突然改動持倉。"""
        job = self.plan_job().json()
        self._shift(job["id"], "created_at", job_store.PENDING_TTL + timedelta(minutes=1))

        after = self.client.get(f"/api/jobs/{job['id']}").json()
        self.assertEqual(after["status"], "expired")
        self.assertIn("沒有本機來領", after["error"])
        # 過期的不該再被領走
        self.assertIsNone(self.client.post("/api/agent/jobs/claim", headers=AUTH).json()["job"])

    def test_running_job_times_out_when_the_agent_dies(self) -> None:
        """卡在 running 的 job 會擋住後面所有的。"""
        job = self.plan_job().json()
        self.client.post("/api/agent/jobs/claim", headers=AUTH)
        self._shift(job["id"], "started_at", job_store.RUNNING_TIMEOUT + timedelta(minutes=1))

        after = self.client.get(f"/api/jobs/{job['id']}").json()
        self.assertEqual(after["status"], "failed")
        self.assertIn("沒有回報", after["error"])

    def test_late_report_after_a_timeout_is_ignored(self) -> None:
        """**不能讓「失敗」變回「成功」** —— 那個成功是十分鐘前的事實。"""
        job = self.plan_job().json()
        self.client.post("/api/agent/jobs/claim", headers=AUTH)
        self._shift(job["id"], "started_at", job_store.RUNNING_TIMEOUT + timedelta(minutes=1))
        self.client.get(f"/api/jobs/{job['id']}")  # 觸發清掃

        res = self.client.post(
            f"/api/agent/jobs/{job['id']}/result",
            headers=AUTH,
            json={"ok": True, "result": {"遲到了": True}},
        ).json()
        self.assertTrue(res["ignored"])
        self.assertEqual(self.client.get(f"/api/jobs/{job['id']}").json()["status"], "failed")

    def test_queue_depth_is_capped(self) -> None:
        """使用者連按時不要讓佇列無限長。"""
        for _ in range(job_store.MAX_PENDING):
            self.assertEqual(self.plan_job().status_code, 200)
        res = self.plan_job()
        self.assertEqual(res.status_code, 400)
        self.assertIn("排隊", res.json()["detail"])

    def test_unknown_job_id_is_404(self) -> None:
        self.assertEqual(self.client.get("/api/jobs/job-nope").status_code, 404)
        self.assertEqual(
            self.client.post("/api/agent/jobs/job-nope/result", headers=AUTH, json={"ok": True})
            .status_code,
            404,
        )


class RealAgentRoundTripTest(unittest.TestCase):
    """把**真的** `CloudAgent` 接到**真的**雲端 app 上跑一輪。

    為什麼需要這一支：上面的測試用假的 agent，`backend/test_cloud_agent.py`
    用假的雲端 —— 兩邊各自對「claim 回什麼形狀」「result 要送什麼欄位」有一份
    假設，而假設可以同時都錯。這條接縫是這個功能唯一沒有型別擋著的地方
    （JSON over HTTP），所以要有一支真的把兩半接起來。

    只有傳輸是真的；券商那一段仍然是假的（本機測試不連券商）。
    """

    def setUp(self) -> None:
        self.client = TestClient(app)
        self.client.__enter__()
        reset_db()
        self.client.post("/api/agent/heartbeat", headers=AUTH)
        use_google(OWNER)
        self.client.get("/auth/callback", follow_redirects=False)

        from cloud_agent import CloudAgent

        self.agent = CloudAgent()
        # 把 agent 的 HTTP 換成打這個 TestClient，其餘邏輯原封不動
        self.agent._post = self._post  # type: ignore[method-assign]

    def tearDown(self) -> None:
        self.client.__exit__(None, None, None)
        forget_google()

    def _post(self, path: str, body: dict | None = None) -> dict:
        res = self.client.post(path, headers=AUTH, json=body if body is not None else {})
        res.raise_for_status()
        payload = res.json()
        return payload if isinstance(payload, dict) else {}

    def test_browser_to_agent_and_back(self) -> None:
        job = self.client.post(
            "/api/jobs", json={"kind": "sync.plan", "payload": {"provider": "sinopac"}}
        ).json()

        seen: list[tuple[str, dict]] = []

        def runner(kind: str, payload: dict) -> dict:
            seen.append((kind, payload))
            return {"ok": True, "items": [], "actionable": ["2330"]}

        self.agent.set_job_runner(runner)
        self.agent._run_one_job()

        # agent 拿到的 kind 與 payload 就是瀏覽器送的那一份
        self.assertEqual(seen, [("sync.plan", {"provider": "sinopac"})])

        final = self.client.get(f"/api/jobs/{job['id']}").json()
        self.assertEqual(final["status"], "done")
        self.assertEqual(final["result"]["actionable"], ["2330"])

    def test_agent_failure_surfaces_to_the_browser(self) -> None:
        job = self.client.post(
            "/api/jobs", json={"kind": "sync.plan", "payload": {"provider": "sinopac"}}
        ).json()

        self.agent.set_job_runner(
            lambda kind, payload: (_ for _ in ()).throw(RuntimeError("尚未設定富邦帳號"))
        )
        self.agent._run_one_job()

        final = self.client.get(f"/api/jobs/{job['id']}").json()
        self.assertEqual(final["status"], "failed")
        self.assertEqual(final["error"], "尚未設定富邦帳號")

    def test_agent_polls_an_empty_queue_without_side_effects(self) -> None:
        self.agent.set_job_runner(lambda kind, payload: {})
        self.agent._run_one_job()
        self.assertEqual(self.client.get("/api/jobs").json()["jobs"], [])


if __name__ == "__main__":
    unittest.main()
