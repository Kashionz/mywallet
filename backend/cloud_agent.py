"""把本機的行情與每日淨值推到雲端，並把雲端持倉拉回本機快取。

雲端沒有券商連線（也永遠不會有），所以它顯示的每一個即時數字都來自這裡。
持倉與交易紀錄則以**雲端為 SoT**：本機 `portfolio.json` / `trades.jsonl` 只是
快取。設計見 `docs/cloud-stage-2-4-plan.md` 與
`docs/superpowers/specs/2026-08-03-cloud-trades-sot-design.md`。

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
- `data/cloud_meta.json`（`{ "version": N }`，給 Task 7 snapshot 注入用）
"""

from __future__ import annotations

import json
import threading
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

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
ENVELOPE_KEYS = ("fx", "fees", "connection", "refreshSeconds")

# 雲端樂觀鎖 version 的本機 sidecar（Task 7 的 _snapshot 會讀）
META_PATH = Path(__file__).resolve().parent / "data" / "cloud_meta.json"


class CloudAgent:
    def __init__(self) -> None:
        self._lock = threading.Lock()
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
        fx / fees / connection / refreshSeconds。stock / lot / cash 一律不進
        payload —— 持倉 SoT 在雲端，本機只 pull。

        `history_row` 直接用 `history.record()` 實際寫進 jsonl 的那一列，
        而不是在這裡重新判斷「該不該記錄」。同一條規則只實作一次，否則本機的
        走勢圖與雲端的走勢圖遲早會不一樣。
        """
        if self._thread is None:
            return

        quotes = {
            s["symbol"]: {
                "price": s.get("price"),
                "name": s.get("name"),
                "change": s.get("change"),
                "changePercent": s.get("changePercent"),
                "previousClose": s.get("previousClose"),
                "openPrice": s.get("openPrice"),
                "highPrice": s.get("highPrice"),
                "lowPrice": s.get("lowPrice"),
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
            return {
                "enabled": self._thread is not None,
                "baseUrl": self._base,
                "lastPushAt": self.last_push_at or None,
                "lastPullAt": self.last_pull_at or None,
                "lastError": self.last_error,
                # 連續失敗夠久才值得在介面上點紅點
                "alert": bool(failing and time.time() - failing >= ALERT_AFTER_SECONDS),
            }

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

    def _push(self, pending: dict[str, Any]) -> None:
        # state 本身就會更新 agent_seen_at，所以這一輪不用再發心跳。
        # **只推 MarketState**（quotes + envelope + ts），絕不推持倉。
        self._post("/api/agent/state", pending["state"])
        row = pending.get("history")
        if row:
            self._post("/api/agent/history", {"points": [row]})

    def _pull_portfolio(self) -> None:
        """從雲端拉持倉 + 交易紀錄，覆寫本機 JSON 快取。"""
        body = self._get("/api/agent/portfolio")
        self._apply_portfolio_cache(body)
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

        META_PATH.parent.mkdir(parents=True, exist_ok=True)
        tmp = META_PATH.with_suffix(".json.tmp")
        tmp.write_text(
            json.dumps({"version": version}, ensure_ascii=False, indent=2),
            encoding="utf-8",
        )
        tmp.replace(META_PATH)

    def _post(self, path: str, body: dict[str, Any] | None) -> None:
        import requests

        with self._lock:
            base, token = self._base, self._token
        if not base or not token:
            raise RuntimeError("尚未設定 base_url 或 agent_token")

        res = requests.post(
            base + path,
            json=body if body is not None else {},
            headers={"Authorization": f"Bearer {token}"},
            timeout=TIMEOUT,
        )
        self._raise_for_status(res)

    def _get(self, path: str) -> dict[str, Any]:
        import requests

        with self._lock:
            base, token = self._base, self._token
        if not base or not token:
            raise RuntimeError("尚未設定 base_url 或 agent_token")

        res = requests.get(
            base + path,
            headers={"Authorization": f"Bearer {token}"},
            timeout=TIMEOUT,
        )
        self._raise_for_status(res)
        try:
            data = res.json()
        except Exception as exc:  # noqa: BLE001
            raise RuntimeError("雲端回應不是 JSON") from exc
        if not isinstance(data, dict):
            raise RuntimeError("雲端回應必須是物件")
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
            self.last_error = str(exc) or type(exc).__name__
            if not self.failing_since:
                self.failing_since = time.time()


AGENT = CloudAgent()
