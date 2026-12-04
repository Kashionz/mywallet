"""把本機的行情與每日淨值推到雲端，並把雲端持倉拉回本機快取。

雲端沒有券商連線（也永遠不會有），所以它顯示的每一個即時數字都來自這裡。
持倉與各流水帳則以**雲端為 SoT**：本機 `portfolio.json` / `*.jsonl` 只是快取。
完整資料流與不變條件見 `cloud/README.md` 與 `docs/selfhost-macos.md`。

## 一、分兩層推送，因為它們回答不同的問題

| 層 | 觸發 | 回答 |
|---|---|---|
| 心跳 | 獨立 timer，30 秒，**完全不碰券商** | 那台電腦還活著嗎 |
| 報價 | 搭 `_snapshot()` 的便車 | 這個價多舊 |

不能合併。後端**沒有**自己的定時刷新迴圈 —— 真正在定時的是前端的
`setInterval`，後端只是被動回應。所以「每次刷新後推送」實際等於「只有 App 視窗
開著才推」，而視窗關著、後端還在跑（`start-backend.bat` 就是這樣）會被雲端看成
跟關機一樣。心跳獨立出來才分得清。

反過來，心跳也不能順便去查報價 —— 那會在盤中沒人開窗時持續打券商，正是
「不得為了雲端即時而增加券商請求」要擋的事。心跳只發一個空的 POST。

## 二、單槽暫存，不是佇列

`offer()` 只把**最新**的結果放進一個槽，後到的直接蓋掉先到的。

用一般佇列的話，雲端斷線期間會堆積一串過期報價，恢復連線後全部補送 —— 那些
舊價一個都沒有意義，只有最後一筆有。而且推送若落在使用者請求的路徑上，雲端慢
就會拖慢本機 UI，所以送出這件事一定要在背景執行緒。

## 三、失敗要**可見**，但不打擾

「安靜重試」推到極端會變成：token 打錯，推送連續失敗兩週，你人在本機什麼都不
知道；等你出門打開瀏覽器，看到兩週前的數字加一條「這台電腦沒有開機」—— 但那
台電腦明明開著，連原因都是錯的。

所以：不跳任何錯誤對話框、不阻塞任何本機功能，但狀態隨時查得到（設定頁的
「雲端同步」），而且連續失敗超過 30 分鐘會在設定圖示上點一個紅點。安靜重試會
吸收掉所有短暫抖動，所以那顆紅點幾乎永遠不會亮 —— 一個幾乎不會亮的指示燈，
亮起來時一定會被看見。

## 四、持倉只拉不推（SoT 在雲端）

`POST /api/agent/state` **禁止**夾帶或覆寫 stock / lot / cash。
`offer()` 只組 `quotes` + `envelope` + `ts`；雲端 `push_state` 也只碰
`MarketState`。持倉變更走雲端寫入 API（本機 `main.py` 在 cloud.enabled 時 proxy）。

本機定時 `GET /api/agent/portfolio`，把回傳寫進：
- `data/portfolio.json`（stocks / cash / targets + version）
- `data/trades.jsonl`（整份覆寫）
- `data/expenses.jsonl` 等流水帳（整份覆寫）
- `data/profile.json`（顯示名稱＋頭像；雲端從沒設定過時保留本機）
- `data/cloud_meta.json`（`{ "version": N }`，給 Task 7 snapshot 注入用）
"""

from __future__ import annotations

import json
import threading
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import portfolio

# 心跳間隔。門檻（雲端判定 offline）是 2 分鐘，也就是容得下連掉 3 次。
HEARTBEAT_SECONDS = 30

# 連續失敗多久才值得在介面上點紅點
ALERT_AFTER_SECONDS = 30 * 60

# 單次請求的逾時。雲端慢不該讓背景執行緒卡住太久
TIMEOUT = 15

# 每隔幾個心跳週期拉一次持倉快取（1 = 每次；約 30 秒）
PULL_EVERY_N_CYCLES = 1

# `_snapshot()` 疊在 compute() 之上的區塊，原樣搬給雲端。
#
# 逐欄挑會漏 —— 下次這裡多疊一個 key 時，症狀是遠端某個畫面空白，而且沒有
# 任何測試會擋。整包搬讓「本機疊什麼、雲端就有什麼」變成結構保證。
#
# `sparklines`（個股 7 日走勢點，price_history.py）只有本機記得住 —— 雲端沒有
# 那份每日收盤檔，所以跟著 envelope 搬。純顯示用：舊雲端映像也會原樣疊回去，
# 少了只是遠端沒有那條線，不會掉資料，所以不動 REQUIRED_CLOUD_SCHEMA。
ENVELOPE_KEYS = ("fx", "fees", "connection", "refreshSeconds", "sparklines")

# 雲端樂觀鎖 version 的本機 sidecar。尊重 MYWALLET_DATA_DIR。
META_PATH = portfolio.resolve_data_dir() / "cloud_meta.json"

# 雲端至少要是第幾版，本機送出去的東西才不會被**安靜丟掉**。
#
# **這不是「雲端的最新版本」。** 它只跟到「少了它就會靜默掉資料」的那一版：
#
#   2 → `dueAckDate` / `termMonths`。少了它們，寫入回 200 但欄位不見了。
#   3 → history 的 `liabilities` / `netWorth`。同上。
#   4 → 指令佇列。**不列入** —— 少了它只是遠端沒有「請本機同步」這個按鈕，
#        沒有任何資料會消失，而桌面版本來就直接連券商，根本用不到。
#  11 → 目標配置的 `usStock` / `crypto`。舊雲端只存 stock / cash，另外兩個目標
#        寫入回 200 但不見了；舊雲端的 compute() 也不會把美股／加密貨幣的 USD
#        換成台幣。
#  13 → `expense.kind`。舊雲端不認得這個欄位，單筆收入會以 200 存成消費，
#        流水帳的正負號整個反過來。
#  16 → 英股 `market=UK`。舊雲端的 compute() 把不認得的市場當台股，USD 報價
#        會被當成台幣，英股市值少掉三十幾倍。
#
# 分清楚這件事的理由：警告要留給真的會掉資料的情況。把「少一個遠端才用得到的
# 功能」也算成漂移的話，一條紅色橫幅會在桌面版上一直亮著講一件跟它無關的事，
# 兩週後就沒有人看它了 —— 而下次真的掉欄位時，它還是不會被看到。
#
# 為什麼是「提示」而不是「拒絕寫入」：拒絕的話部署空窗期整個 App 不能用，
# 而實際的後果只是某幾個欄位存不進去。講清楚讓使用者自己決定要不要先用。
REQUIRED_CLOUD_SCHEMA = 16


class CloudAgent:
    def __init__(self) -> None:
        self._lock = threading.Lock()
        # 串行化本機快取寫入，避免背景 30 秒拉取與寫入後 pull_now 併發造成版本倒退或 Windows 撞檔
        self._pull_lock = threading.Lock()
        self._pull_seq = 0
        self._pending: dict[str, Any] | None = None
        self._wake = threading.Event()
        self._stop = threading.Event()
        self._thread: threading.Thread | None = None
        self._cycle = 0

        self._base = ""
        self._token = ""

        # 給介面看的狀態
        self.last_push_at = 0.0
        self.last_pull_at = 0.0
        self.last_error = ""
        self.failing_since = 0.0
        # 雲端回報的 schema 版本。**None = 還沒問到或舊映像沒有這個欄位**，
        # 語意是「未知」而不是「版本 0」—— 未知不亮警告，見 schema_drift()。
        self.cloud_schema: int | None = None

        # 指令佇列的執行器。由 runtime 註冊，**cloud_agent 自己不 import
        # sync / brokers** —— 這個檔案是純傳輸層，讓它認得券商邏輯會讓
        # 「雲端不碰券商」那條界線在本機這一側先糊掉。
        self._job_runner: Any = None
        self.last_job_at = 0.0
        self.last_job_error = ""

    # ── 生命週期 ──────────────────────────────────────────────────────

    def configure(self, cfg: Any) -> None:
        """套用設定。`[cloud] enabled = false` 時整個執行緒不會存在。"""
        ready = bool(getattr(cfg, "cloud_ready", False))
        with self._lock:
            self._base = getattr(cfg, "cloud_base_url", "") or ""
            self._token = getattr(cfg, "cloud_agent_token", "") or ""

        if ready and self._thread is None:
            self._stop.clear()
            self._cycle = 0
            self._thread = threading.Thread(target=self._run, daemon=True, name="cloud-agent")
            self._thread.start()
        elif not ready and self._thread is not None:
            self.stop()

    def stop(self) -> None:
        self._stop.set()
        self._wake.set()
        thread, self._thread = self._thread, None
        if thread is not None:
            thread.join(timeout=2)

    # ── 對外 ──────────────────────────────────────────────────────────

    def offer(self, snapshot: dict[str, Any], history_row: dict[str, Any] | None) -> None:
        """由 `_snapshot()` 呼叫。**必須是非阻塞的** —— 使用者按重新整理不該等雲端。

        **只推行情，不推持倉。** `quotes` 來自有即時價的檔；`envelope` 是
        fx / fees / connection / refreshSeconds / sparklines。stock / lot / cash 一律不進
        payload —— 持倉 SoT 在雲端，本機只 pull。

        `history_row` 直接用 `history.record()` 實際寫進 jsonl 的那一列，
        而不是在這裡重新判斷「該不該記錄」。同一條規則只實作一次，否則本機的
        走勢圖與雲端的走勢圖遲早會不一樣。
        """
        if self._thread is None:
            return

        # 鍵跟 compute() 查報價用的一樣（台股是代碼，美股／加密貨幣帶市場前綴）
        quotes = {
            portfolio.quote_key(s["symbol"], s.get("market")): {
                "price": s.get("price"),
                "name": s.get("name"),
                "change": s.get("change"),
                "changePercent": s.get("changePercent"),
                "previousClose": s.get("previousClose"),
                "openPrice": s.get("openPrice"),
                "highPrice": s.get("highPrice"),
                "lowPrice": s.get("lowPrice"),
                # 美股手續費分 ETF／個股，雲端的 compute() 靠這一欄判斷
                "instrumentType": s.get("instrumentType"),
            }
            for s in snapshot.get("stocks") or []
            # 沒有即時報價的檔不推 —— 推上去雲端會以為那是真價
            if s.get("hasLivePrice") and s.get("symbol")
        }

        payload = {
            "quotes": quotes,
            "envelope": {k: snapshot[k] for k in ENVELOPE_KEYS if k in snapshot},
            # 帶時區的 ISO。送不帶時區的字串會被 Postgres 當成 UTC，
            # 顯示出來早 8 小時。
            "ts": datetime.now(timezone.utc).isoformat(),
        }

        with self._lock:
            self._pending = {"state": payload, "history": history_row}
        self._wake.set()

    def status(self) -> dict[str, Any]:
        """給設定頁的「雲端同步」用。"""
        with self._lock:
            failing = self.failing_since
            cloud_schema = self.cloud_schema
        return {
            "enabled": self._thread is not None,
            "baseUrl": self._base,
            "lastPushAt": self.last_push_at or None,
            "lastPullAt": self.last_pull_at or None,
            "lastError": self.last_error,
            # 連續失敗夠久才值得在介面上點紅點
            "alert": bool(failing and time.time() - failing >= ALERT_AFTER_SECONDS),
            "requiredSchema": REQUIRED_CLOUD_SCHEMA,
            # None = 還沒問到，或雲端是還不會回報版本的舊映像
            "cloudSchema": cloud_schema,
            "schemaDrift": self.schema_drift(),
            "lastJobAt": self.last_job_at or None,
            "lastJobError": self.last_job_error,
        }

    def schema_drift(self) -> dict[str, Any] | None:
        """雲端的 schema 版本落後了嗎。沒問題（或還不知道）就回 `None`。

        **「未知」不算漂移。** 舊映像不會回報版本，剛啟動也還沒問到 —— 兩者
        都是 `None`。把未知當成落後的話，每次開 App 的頭幾秒都會閃一次紅字，
        而一個常常誤報的警告等於沒有警告。真的太舊的雲端會在第一次心跳之後
        被抓到，慢個幾十秒不影響任何事。

        雲端**比本機新**也不提示：那代表雲端先部署了，本機晚點更新就好，
        而且雲端對舊欄位是相容的（只新增，不改語意）。
        """
        with self._lock:
            actual = self.cloud_schema
        if actual is None or actual >= REQUIRED_CLOUD_SCHEMA:
            return None
        return {
            "required": REQUIRED_CLOUD_SCHEMA,
            "actual": actual,
            "message": (
                f"雲端的版本（schema {actual}）比這台電腦需要的（{REQUIRED_CLOUD_SCHEMA}）舊，"
                "部分欄位存上去會被丟掉。請更新雲端服務：備份後在服務主機執行 "
                "python3 scripts/selfhost.py up"
            ),
        }

    def set_job_runner(self, runner: Any) -> None:
        """註冊指令執行器：`runner(kind, payload) -> dict`。

        由 `runtime` 在啟動時掛上。丟出例外就代表這筆指令失敗，訊息會原樣
        回報給雲端 —— 使用者在瀏覽器看到的就是那一行，所以要寫成人話。
        """
        self._job_runner = runner

    def pull_now(self) -> None:
        """立刻從雲端拉持倉／交易快取（寫入 proxy 成功後刷新用）。

        不要求背景執行緒已啟動：只要 base/token 有值就能拉。
        失敗直接往外丟，讓呼叫端決定要不要降級。
        """
        self._pull_portfolio()

    # ── 背景執行緒 ────────────────────────────────────────────────────

    def _run(self) -> None:
        # 啟動立刻拉一次，不要等第一個 30 秒心跳才有快取
        try:
            self._pull_portfolio()
            self._mark_ok()
        except Exception as exc:  # noqa: BLE001 — 連不上就安靜重試
            self._mark_failed(exc)

        while not self._stop.is_set():
            # 有新資料就立刻醒來，否則每 30 秒醒一次發心跳
            self._wake.wait(HEARTBEAT_SECONDS)
            self._wake.clear()
            if self._stop.is_set():
                break

            with self._lock:
                pending = self._pending

            try:
                if pending is not None:
                    self._push(pending)
                    with self._lock:
                        # 期間若有更新的資料進來就留著，下一輪再送
                        if self._pending is pending:
                            self._pending = None
                else:
                    self._post("/api/agent/heartbeat", None)

                self._cycle += 1
                if self._cycle % PULL_EVERY_N_CYCLES == 0:
                    self._pull_portfolio()

                self._mark_ok()
            except Exception as exc:  # 連不上、逾時、401…一律安靜重試
                self._mark_failed(exc)

            # 指令佇列放在 _mark_ok 之後、而且自己吞例外：一筆同步失敗
            # （券商沒登入、權限沒開）**不該**讓整條雲端連線被標記成失敗，
            # 否則設定頁會亮紅點說「推送壞了」，而推送好好的。
            self._run_one_job()

    def _push(self, pending: dict[str, Any]) -> None:
        # state 本身就會更新 agent_seen_at，所以這一輪不用再發心跳。
        # **只推 MarketState**（quotes + envelope + ts），絕不推持倉。
        from remote_sync_contract import JOB_KINDS
        state = pending["state"]
        self._post("/api/agent/state", {**state, "envelope": {**state.get("envelope", {}), "remoteJobKinds": list(JOB_KINDS)}})
        row = pending.get("history")
        if row:
            self._post("/api/agent/history", {"points": [row]})

    def _run_one_job(self) -> None:
        """領一筆指令、執行、回報。**每輪最多一筆。**

        為什麼不一次領完：券商查詢要幾秒到十幾秒，連跑三筆會讓心跳停掉快一
        分鐘，雲端那邊就顯示「這台電腦沒有開機」—— 而它明明開著。誤報比慢一
        點嚴重得多，剩下的下一輪（30 秒後）再領。

        為什麼整支包在 try 裡：領不到、雲端斷線、券商登入失敗都只影響這一筆，
        不該波及推送與拉取的狀態。
        """
        if self._job_runner is None:
            return
        try:
            from remote_sync_contract import JOB_KINDS
            claimed = self._post("/api/agent/jobs/claim", {"kinds": list(JOB_KINDS)})
        except Exception:  # noqa: BLE001 — 連不上就下一輪再說，狀態已由主迴圈記錄
            return

        job = claimed.get("job") if isinstance(claimed, dict) else None
        if not isinstance(job, dict) or not job.get("id"):
            return

        job_id = str(job["id"])
        kind = str(job.get("kind") or "")
        payload = job.get("payload") if isinstance(job.get("payload"), dict) else {}

        try:
            from remote_sync_contract import EXTENDED_JOB_KINDS
            if kind in EXTENDED_JOB_KINDS:
                self._pull_portfolio()  # 比對前取最新 SoT，不以舊快取覆蓋遠端修改
            result = self._job_runner(kind, payload)
            body = {"ok": True, "result": result if isinstance(result, dict) else {}}
            with self._lock:
                self.last_job_at = time.time()
                self.last_job_error = ""
        except Exception as exc:  # noqa: BLE001
            # 使用者在瀏覽器看到的就是這一行，所以送訊息不送 traceback
            message = str(exc) or type(exc).__name__
            body = {"ok": False, "error": message}
            with self._lock:
                self.last_job_at = time.time()
                self.last_job_error = message

        try:
            self._post(f"/api/agent/jobs/{job_id}/result", body)
        except Exception as exc:  # noqa: BLE001
            # 回報失敗時雲端那筆會停在 running，3 分鐘後自己轉成 failed。
            # 這裡不重試 —— 重試等於可能把同一個同步再跑一次。
            print(f"[mywallet] 指令 {job_id} 回報失敗：{exc}")

    def bump_pull_seq(self) -> None:
        """本機寫入後從 snapshot fallback 更新快取時推進序號，防止進行中的舊 pull 蓋回舊版。"""
        with self._pull_lock:
            self._pull_seq += 1

    def _pull_portfolio(self) -> None:
        """從雲端拉持倉 + 交易紀錄，覆寫本機 JSON 快取。"""
        with self._pull_lock:
            started_seq = self._pull_seq
        body = self._get("/api/agent/portfolio")
        with self._pull_lock:
            if self._pull_seq != started_seq:
                # 在這次 HTTP 往返期間已有更新的快取寫入完成，丟棄過期回應避免版本倒退
                return
            self._apply_portfolio_cache(body)
            self._pull_seq += 1
        with self._lock:
            self.last_pull_at = time.time()

    def _apply_portfolio_cache(self, body: dict[str, Any]) -> None:
        """把 GET /api/agent/portfolio 的回傳寫進本機檔案。

        拆開成獨立方法方便單元測試（不必真的發 HTTP）。
        """
        import fx_transfers
        import liabilities
        import portfolio
        import trades
        import broker_deals

        if not isinstance(body, dict):
            raise RuntimeError("雲端 portfolio 回應格式不對")

        pf = body.get("portfolio")
        if not isinstance(pf, dict):
            raise RuntimeError("雲端 portfolio 缺少 portfolio 物件")

        try:
            version = int(body.get("version") or 1)
        except (TypeError, ValueError) as exc:
            raise RuntimeError("雲端 portfolio 的 version 不合法") from exc

        prev = portfolio.load()
        if isinstance(pf.get("liabilities"), list):
            # 雲端舊版不帶 dueAckDate 時，保留本機「忽略本期」狀態，否則每次
            # pull 都會把剛按掉的待繳提示又亮回來。
            lia_rows = portfolio.merge_liability_acks(
                pf.get("liabilities") or [], prev.get("liabilities") or []
            )
        else:
            lia_rows = []

        data = {
            "version": version,
            "stocks": pf.get("stocks") if isinstance(pf.get("stocks"), list) else [],
            "cash": pf.get("cash") if isinstance(pf.get("cash"), list) else [],
            # 不帶 liabilities 鍵時寫空陣列 —— 否則舊雲端／缺欄會留下本機殘留
            "liabilities": lia_rows,
            "targets": pf.get("targets")
            if isinstance(pf.get("targets"), dict)
            else {"stock": 0, "cash": 0},
        }
        portfolio.save(data)

        trade_rows = body.get("trades")
        if trade_rows is None:
            trade_rows = []
        if not isinstance(trade_rows, list):
            raise RuntimeError("雲端 portfolio 的 trades 必須是陣列")
        trades.replace_all(trade_rows)

        # 舊版雲端不含此欄位；避免升級空窗把本機已保存的成交快取清空。
        if "brokerDeals" in body:
            broker_rows = body["brokerDeals"]
            if not isinstance(broker_rows, list):
                raise RuntimeError("雲端 portfolio 的 brokerDeals 必須是陣列")
            broker_deals.replace_all(broker_rows)

        fx_rows = body.get("fxTransfers")
        if fx_rows is None:
            fx_rows = []
        if not isinstance(fx_rows, list):
            raise RuntimeError("雲端 portfolio 的 fxTransfers 必須是陣列")
        fx_transfers.replace_all(fx_rows)

        repay_rows = body.get("repayments")
        if repay_rows is None:
            repay_rows = []
        if not isinstance(repay_rows, list):
            raise RuntimeError("雲端 portfolio 的 repayments 必須是陣列")
        liabilities.replace_all(repay_rows)

        import dividends as div_mod

        div_rows = body.get("dividends")
        if div_rows is None:
            div_rows = []
        if not isinstance(div_rows, list):
            raise RuntimeError("雲端 portfolio 的 dividends 必須是陣列")
        div_mod.replace_all(div_rows)

        import dividend_rewards as dvr_mod

        # 舊雲端沒這個鍵 → 當空佇列，不要留下本機殘留待領
        dvr_rows = body.get("dividendRewards")
        if dvr_rows is None:
            dvr_rows = []
        if not isinstance(dvr_rows, list):
            raise RuntimeError("雲端 portfolio 的 dividendRewards 必須是陣列")
        dvr_mod.replace_all(dvr_rows)

        import expenses as expense_mod

        expense_rows = body.get("expenses")
        if expense_rows is None:
            expense_rows = []
        if not isinstance(expense_rows, list):
            raise RuntimeError("雲端 portfolio 的 expenses 必須是陣列")
        expense_mod.replace_all(expense_rows)

        category_rows = body.get("expenseCategories")
        if category_rows is not None:
            if not isinstance(category_rows, list):
                raise RuntimeError("雲端 portfolio 的 expenseCategories 必須是陣列")
            expense_mod.replace_categories(category_rows)

        # schema 8 才有固定收入；舊雲端缺鍵時保留本機資料，避免降版 pull 清空。
        if "recurringIncomes" in body or "incomeOccurrences" in body:
            import incomes as income_mod

            income_rules = body.get("recurringIncomes") or []
            income_occurrences = body.get("incomeOccurrences") or []
            if not isinstance(income_rules, list) or not isinstance(income_occurrences, list):
                raise RuntimeError("雲端 portfolio 的固定收入資料必須是陣列")
            income_mod.replace_all(income_rules, income_occurrences)

        # schema 9 才有固定支出；舊雲端缺鍵時保留本機資料。
        if "recurringExpenses" in body or "expenseOccurrences" in body:
            import recurring_expenses as recurring_expense_mod

            recurring_expense_rules = body.get("recurringExpenses") or []
            expense_occurrences = body.get("expenseOccurrences") or []
            if not isinstance(recurring_expense_rules, list) or not isinstance(expense_occurrences, list):
                raise RuntimeError("雲端 portfolio 的固定支出資料必須是陣列")
            recurring_expense_mod.replace_all(recurring_expense_rules, expense_occurrences)

        # schema 20 才有個人資料；舊雲端缺鍵時保留本機資料。
        # 雲端從沒設定過（updatedAt 為 null）也保留本機 —— 雲端尚未部署這個端點
        # 期間，桌面版是先存在本機的，升級雲端後的第一次 pull 不該把它清掉。
        if "profile" in body:
            import user_profile

            cloud_profile = body["profile"]
            if not isinstance(cloud_profile, dict):
                raise RuntimeError("雲端 portfolio 的 profile 必須是物件")
            if cloud_profile.get("updatedAt"):
                user_profile.replace(cloud_profile)

        portfolio.private_write(
            META_PATH,
            json.dumps({"version": version}, ensure_ascii=False, indent=2),
        )

    @staticmethod
    def _check_base_url(base: str) -> None:
        from urllib.parse import urlparse

        parsed = urlparse(base)
        if parsed.scheme == "https" and parsed.netloc:
            return
        if parsed.scheme == "http" and parsed.hostname in ("127.0.0.1", "localhost", "::1"):
            return
        raise RuntimeError("雲端 base_url 必須使用 https://（本機測試僅允許 localhost / 127.0.0.1）")

    def _post(self, path: str, body: dict[str, Any] | None) -> dict[str, Any]:
        import requests

        with self._lock:
            base, token = self._base, self._token
        if not base or not token:
            raise RuntimeError("尚未設定 base_url 或 agent_token")
        self._check_base_url(base)

        res = requests.post(
            base + path,
            json=body if body is not None else {},
            headers={"Authorization": f"Bearer {token}"},
            timeout=TIMEOUT,
            allow_redirects=False,
        )
        self._raise_for_status(res)
        try:
            payload = res.json()
        except Exception:  # noqa: BLE001 — 回應不是 JSON 也不算失敗
            return {}
        if not isinstance(payload, dict):
            return {}
        self._note_schema(payload)
        return payload

    def _note_schema(self, payload: dict[str, Any]) -> None:
        """從任何帶 `schemaVersion` 的雲端回應記下版本。

        不挑端點是刻意的：App 視窗開著時每一輪都有報價要推，心跳就不會發
        （見 `_push` 的說明），只認心跳的話版本永遠學不到。
        **沒有這個鍵時保持原值不動** —— 舊映像沒有它，覆寫成 None 只會讓
        「未知」與「舊版」互相蓋來蓋去。
        """
        raw = payload.get("schemaVersion")
        if raw is None:
            return
        try:
            value = int(raw)
        except (TypeError, ValueError):
            return
        with self._lock:
            self.cloud_schema = value

    def _get(self, path: str) -> dict[str, Any]:
        import requests

        with self._lock:
            base, token = self._base, self._token
        if not base or not token:
            raise RuntimeError("尚未設定 base_url 或 agent_token")
        self._check_base_url(base)

        res = requests.get(
            base + path,
            headers={"Authorization": f"Bearer {token}"},
            timeout=TIMEOUT,
            allow_redirects=False,
        )
        self._raise_for_status(res)
        try:
            data = res.json()
        except Exception as exc:  # noqa: BLE001
            raise RuntimeError("雲端回應不是 JSON") from exc
        if not isinstance(data, dict):
            raise RuntimeError("雲端回應必須是物件")
        self._note_schema(data)
        return data

    def _raise_for_status(self, res: Any) -> None:
        if res.status_code == 401:
            raise RuntimeError("雲端拒絕了 agent token，請確認 config.ini 與 AGENT_TOKEN_HASH")
        if not res.ok:
            detail = ""
            try:
                detail = str((res.json() or {}).get("detail") or "")
            except Exception:
                detail = (res.text or "")[:120]
            raise RuntimeError(f"雲端回 {res.status_code}{('：' + detail) if detail else ''}")

    def _mark_ok(self) -> None:
        with self._lock:
            self.last_push_at = time.time()
            self.last_error = ""
            self.failing_since = 0.0

    def _mark_failed(self, exc: Exception) -> None:
        with self._lock:
            # 錯誤訊息寫重點就好，使用者看到的是一行字不是 traceback
            self.last_error = describe_cloud_error(exc)
            if not self.failing_since:
                self.failing_since = time.time()


def describe_cloud_error(exc: BaseException, *, retrying: bool = True) -> str:
    """連雲端失敗的原因，翻成使用者看得懂的一句話。

    requests 的例外字串是給工程師看的（`HTTPSConnectionPool(host=…): Max retries
    exceeded … SSLEOFError(8, '[SSL: UNEXPECTED_EOF_WHILE_READING] …')`），設定頁上
    只要講「哪一類問題、要不要處理」。我們自己丟的 RuntimeError（401、雲端回 5xx）
    本來就是中文，照原樣。

    `retrying`：背景同步會自己重試（「稍後會自動重試」）；使用者按下去的寫入不會，
    要請他再按一次。
    """
    try:
        import requests
    except ImportError:  # pragma: no cover — 後端一定有 requests
        requests = None  # type: ignore[assignment]

    again = "稍後會自動重試" if retrying else "請再試一次"
    text = str(exc)
    low = text.lower()
    if requests is not None and isinstance(exc, requests.RequestException):
        if isinstance(exc, requests.exceptions.SSLError):
            return f"與雲端的加密連線中斷，{again}"
        if isinstance(exc, requests.exceptions.Timeout):
            return f"連線雲端逾時，{again}"
        if isinstance(exc, requests.exceptions.ConnectionError):
            if any(k in low for k in ("name resolution", "getaddrinfo", "nodename nor servname", "name or service not known", "failed to resolve")):
                return "找不到雲端主機，請確認網路或 Tailscale 已連線"
            if any(k in low for k in ("refused", "10061", "actively refused")):
                return "雲端服務沒有回應，請確認雲端主機已開機"
            return "連不上雲端，請確認網路或 Tailscale 已連線"
        return f"連線雲端失敗，{again}"
    return text or type(exc).__name__


AGENT = CloudAgent()
