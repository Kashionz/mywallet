# 開發路線圖 · 2026/08

盤點當下狀態後排出來的候選項目。每項寫**為什麼值得做**、**要碰哪些檔案**、**風險**、**粗估工作量**。
順序是建議值，不是承諾；挑順眼的做即可。

盤點依據（2026-08-05 當下）：

- `main` 最後一筆 `30b2824`，工作區只有 CRLF 差異，沒有未追蹤檔案。
- `[cloud] enabled = true`、`base_url = https://wallet.kashionzarchive.com` —— **雲端已經在跑了**。
- 前端 34 個元件、`App.tsx` 1102 行、`main.py` 1333 行、`styles.css` 2673 行。
- 本機 6 套測試、雲端 7 套測試，沒有 CI。

---

## 建議順序總覽

**2026-08-06 更新：#1 #5 #6 #8 #9 #11 #12 已完成。** 細節見各項下方的「完成」段。

| # | 項目 | 分類 | 工作量 | 狀態 |
|---|---|---|---|---|
| 1 | 文件與部署實況對齊 | 雲端 | 0.5h | **完成** |
| 2 | 交割款提醒 | 資料 | 半天 | 未做 |
| 3 | 永豐持倉明細回填交易紀錄 | 資料 | 2–3 天 | 未做 |
| 4 | `Lot.date`（買進日） | 資料 | 1 天 | 未做 |
| 5 | Schema 漂移防護 | 雲端 | 1 天 | **完成** |
| 6 | CI（typecheck + 兩套測試 + context 體積） | 工程 | 半天 | **完成** |
| 7 | 報酬率（XIRR / 年化） | 分析 | 2 天 | 未做（依賴 #3 #4） |
| 8 | 負債納入走勢圖 | 分析 | 1 天 | **完成** |
| 9 | `main.py` 拆 router | 工程 | 1–2 天 | **完成** |
| 10 | 已實現損益（先探測資料源） | 資料 | 探測 0.5 天 | 未做 |
| 11 | 遠端指令佇列（設計階段 6） | 雲端 | 3–4 天 | **完成**（待部署雲端才會生效） |
| 12 | `App.tsx` 拆分 | 工程 | 2 天 | **完成** |
| 13 | 現金流預測 | 分析 | 1–2 天 | 未做 |

### 完成的那七項做成什麼樣

| # | 落地在哪 |
|---|---|
| 1 | `README.md` 第八章改成「已上線」，補了部署指令、`fly secrets` 清單、部署後確認方式、退回 `enabled=false` 的程序；`CLAUDE.md` / `cloud/README.md` / `cloud-sync-design.md` 同步 |
| 5 | `cloud/app/schema.py` 的 `SCHEMA_VERSION`＋本機 `cloud_agent.REQUIRED_CLOUD_SCHEMA`。版本回報在**每一個** agent 端點（只掛心跳的話，App 開著時永遠學不到）。「未知」不算漂移。三個 workaround 都標了可移除的版本 |
| 6 | `.github/workflows/ci.yml`：typecheck ／ 後端測試＋端點冒煙 ／ 雲端測試 ／ `scripts/check-build-context.sh`（體積、禁入清單、必要共用模組三項一起驗） |
| 8 | `history.FIELDS` 補 `liabilities` / `netWorth`，雲端 model 與 `_ADDED_COLUMNS` 跟上；`HistoryChart` 用 `brokenLine` 讓淨資產線從第一筆有值處才開始，**缺值不當 0** |
| 9 | `main.py` 拆到 ~86 行。共用執行期進 `runtime.py`，端點進 `routers/`（六個檔）。五組 CRUD 的雲端分支抽成 `proxy_write` / `proxy_ledger_delete` |
| 11 | `cloud/app/job_store.py` ＋ `/api/jobs`、`/api/agent/jobs/*`；本機 `jobs.py` ＋ `cloud_agent._run_one_job`；前端 `remoteSync.ts` ＋ `SyncModal` 的 `remote` 模式。**遠端沒有移除持倉的路徑** |
| 12 | `App.tsx` → 358 行。`pages/` 六頁、`hooks/useLedger.ts`、`components/ModalHost.tsx` |

### 驗證紀錄（2026-08-06，本機重跑）

| # | 檢查內容 | 結果 |
|---|---|---|
| 1 | `README.md` 第八章標題「雲端同步（已上線）」；內文有 `fly deploy --config cloud/fly.toml .`、`fly secrets`、`enabled = false` 退回程序。`CLAUDE.md` 寫「已經部署上線」；`cloud/README.md` 有部署／secrets | **通過** |
| 5 | `cloud/app/schema.py`：`SCHEMA_VERSION = 4`；`backend/cloud_agent.py`：`REQUIRED_CLOUD_SCHEMA = 3`、`schema_drift()`、「未知」不算漂移；雲端 `main.py` agent 回應帶 `schemaVersion`；設定頁有漂移提示 | **通過** |
| 6 | `.github/workflows/ci.yml` 四 job（typecheck / backend+verify_endpoints / cloud / build-context）；`scripts/check-build-context.sh`、`backend/requirements-test.txt` 存在 | **通過**（workflow 檔案與腳本齊；本機 Docker daemon 連不上，context 體積由 CI 跑） |
| 8 | `history.FIELDS` 含 `liabilities`/`netWorth`；雲端 `HISTORY_FIELDS`、`HistoryPoint`、`_ADDED_COLUMNS` 同步；`HistoryChart` 的 `brokenLine` 只在「有值的負債日」畫淨資產，缺值不當 0 | **通過** |
| 9 | `backend/main.py` 只建 app、掛 `routers.install`；`runtime.py` 有 `proxy_write` / `proxy_ledger_delete`；`routers/` 六檔（system/providers/stocks/cash/debt/ledger） | **通過** |
| 11 | `job_store.py` 拒 `removeSymbols`；`backend/jobs.py` 白名單 kind；agent 每輪最多 claim 一筆；前端 `remoteSync.ts` + `SyncModal` remote 模式 | **通過**（程式完成；雲端需部署後才在線上生效） |
| 12 | `src/pages/` 六頁、`useLedger.ts`、`ModalHost.tsx`；`App.tsx` 358 行 | **通過** |

| 測試套件 | 結果 |
|---|---|
| `npm run typecheck` | OK |
| `cd backend && python -m unittest`（九套：portfolio/trades/trade_logic/cloud_agent/cloud_proxy/liability_logic/liabilities/dividend_logic/fx_transfers） | **269 OK** |
| `cd cloud && python -m unittest`（八套：auth/agent_auth/snapshot/import/trades/writes/liabilities/jobs） | **179 OK** |
| `backend/tools/verify_endpoints.py`（沙盒設定，真 HTTP） | **62 端點、失敗 0** |
| `scripts/check-build-context.sh` | 本機 Docker daemon 不可用（與先前紀錄相同；CI 的 `build-context` job 會跑） |

---

## 一、補完資料面

### 1.3 永豐持倉明細回填交易紀錄 ★ 最推薦

**現況**：`sinopac_client.positions()` 已經在對每檔呼叫 `list_position_detail`，
但迴圈裡只加總了 `ex_dividends`，其他欄位（`date` 買進日、`price` 成交價、`quantity`、`fee`、`pnl`）
全部被丟掉。也就是說**回填交易紀錄需要的資料每次同步都拿到了，只是沒存**。

**做法**：新增 `/api/import/{provider}/plan` 回傳可匯入的候選列，前端做成「列出來讓使用者勾選匯入」，
套用時走既有的 `trade_logic.apply()`。

**要碰**：`sinopac_client.py`（明細欄位一起帶出來）、新的 `import_logic.py`（純函式，
與 `trade_logic` 同一層）、`trades.py`、前端新的匯入 Modal。

**風險**：

- 匯入的 `cost` **必須是純成交價**（不變條件 1）。券商明細的 `price` 要確認是否含費 —— 用一筆已知的
  交易對帳，不要用推測的。
- 只涵蓋得到**現有持股**（明細掛在未平倉部位上），已賣出的查不到。UI 要講出來。
- 去重：同一筆不能匯入兩次。需要在 trade 上留 `source` / `externalId`。
- 「不下單」邊界不受影響 —— 這是讀取 + 記帳，沒有新增下單路徑。

### 1.4 `Lot.date`（買進日）

有了買進日才算得出持有天數與年化報酬。目前紀錄有日期、持倉沒有。

**風險（重點）**：`sync.py` 比對 lot 時多一個欄位不能讓它把整批判成 `update` ——
否則每次同步都會被券商數字蓋回去。加欄位前先確認比對函式只看 `shares` / `cost` / `broker`。
另外 `portfolio.json` 既有資料沒有這個欄位，讀取要容忍缺值，不要補一個假日期。

**一起改**：`portfolio.py` 讀寫、`sync.py` 分組、`types.ts`、`StockModal.tsx`、雲端 `models.py`。

### 1.2 交割款提醒

兩家都有 `query_settlement`（元大是 `GetStkTransactionOutlay`），做成 T+2 應收付提醒。
目前 `bank_remain` / `account_balance` 只取了餘額一個數字，其餘交割欄位都丟掉了。

純新增的讀取路徑，碰不到持倉、碰不到不變條件，適合當暖身題。UI 可以掛在現金頁或 `DueNotice` 旁邊
（但**不要**套 `--up` / `--down`，那是漲跌慣例）。

### 1.10 已實現損益與股利（先探測，別直接做 UI）

2026/07 做過一版又整個拿掉，原因不是程式問題，是資料撐不起一個分頁。**不要重蹈覆轍**：
先寫一支 `backend/tools/realized_probe.py`，實際打

- 富邦 `accounting.realized_gains_and_loses`
- 永豐 `list_profit_loss`

把真實回傳筆數與欄位印出來。**看到資料再決定要不要做 UI。** 股利仍然沒有可靠來源
（永豐的 `ex_dividends` 是累計數、日期是買進日，這個坑已經踩過），除非另尋來源否則不要碰。

---

## 二、雲端收尾與穩固

### 2.1 文件與部署實況對齊 ★ **已完成**（2026-08-06 驗證）

曾落後的敘述已改：`README.md` 第八章是「雲端同步（已上線）」，含部署指令、
`fly secrets`、心跳確認、退回 `enabled = false`；`CLAUDE.md` / `cloud/README.md` /
`docs/cloud-sync-design.md` 同步為已上線。

### 2.5 Schema 漂移防護 ★ **已完成**（2026-08-06 驗證）

`cloud/app/schema.py` 的 `SCHEMA_VERSION`（目前 4）＋本機 `REQUIRED_CLOUD_SCHEMA`（目前 3）。
版本掛在**每一個** agent 端點，不是只有心跳；「未知」不算漂移。
既有 `dueAckDate` / `termMonths` / 405 workaround 已標「雲端 schema ≥ 2 可移除」。

### 2.11 遠端指令佇列（設計階段 6）★ **已完成**（2026-08-06 驗證；待部署雲端才上線）

雲端 `job_store` + `/api/jobs` / `/api/agent/jobs/*`；本機 `jobs.py` + agent claim 一筆執行；
前端 remote 模式。紅線守住：不安裝券商 SDK、只搬意圖、`removeSymbols` 遠端不存在且本機不傳。

### 2.x 409 樂觀鎖的實地體驗

程式面已經處理了，但沒驗過「桌面版與瀏覽器同時改同一筆」時使用者實際看到什麼。
花半小時手動製造衝突，確認提示看得懂、重新整理後不會掉資料。

---

## 三、分析與洞察

### 3.7 報酬率（XIRR / 年化）

目前只有 `unrealized`（不含息）與 `totalPl`（含息），都是**點狀**的絕對金額，沒有時間維度。
有了 `trades.jsonl` 的現金流時間軸 + `history.jsonl` 的淨值序列，可以算：

- **XIRR**：以每筆買賣為現金流，算內部報酬率
- **TWR**：時間加權報酬，排除加減碼時點的影響

**前置**：#3（交易回填）與 #4（`Lot.date`）—— 沒有完整的買進時間軸算出來的數字會騙人。
建議在 `portfolio.py` 之外開 `return_logic.py`（純函式），**不要**塞進 `compute()`
（那個檔案要複製進雲端容器，依賴要保持單向）。

### 3.8 負債納入走勢圖 ★ **已完成**（2026-08-06 驗證）

`history.FIELDS` / 雲端 `HISTORY_FIELDS` / `HistoryPoint` / `_ADDED_COLUMNS` 已補
`liabilities` 與 `netWorth`。`HistoryChart` 用 `brokenLine`，缺值不當 0；
完全沒負債的日子不畫淨資產線（會與總資產重合）。

### 3.13 現金流預測

負債已經有 `monthlyPayment` / `dueDay` / `termMonths`，可以畫未來 12 個月的還款負擔曲線，
疊上現金餘額看會不會撞牆。純前端計算（`loanMath.ts` 已經有攤還互推的邏輯可以複用），
不需要後端改動。

---

## 四、工程健康度

### 4.6 CI ★ **已完成**（2026-08-06 驗證）

`.github/workflows/ci.yml` 四個平行 job：typecheck、本機 unittest + `verify_endpoints.py`、
雲端 unittest（SQLite）、`scripts/check-build-context.sh`。本機依賴用
`backend/requirements-test.txt`（不含券商 SDK）。

### 4.9 `main.py` 拆 router ★ **已完成**（2026-08-06 驗證）

`main.py` 只建 app 與 lifespan；執行期在 `runtime.py`；端點在 `routers/` 六檔。
雲端分支集中在 `proxy_write` / `proxy_ledger_delete`。端點冒煙：62 個、失敗 0。

### 4.12 `App.tsx` 拆分 ★ **已完成**（2026-08-06 驗證）

`App.tsx` 358 行；分頁在 `pages/`，流水帳載入在 `hooks/useLedger.ts`，modal 集中
`ModalHost.tsx`；`Pending` 用聯集而非一堆布林。

### 4.x 券商層契約測試

三家 client 的回傳形狀（`positions()` / `bank_balance()` / `quote()`）沒有統一斷言。
`fubon_client.py` 的 `_pick_num` / `_pick_str` 候選鍵機制尤其脆弱 ——
「第一個候選鍵是 0」的陷阱只靠註解防守。可以用假資料寫一組形狀測試，不需要真的連券商。

---

## 不建議做的

- **任何下單路徑**，模擬模式也不行。
- **股利分頁**，除非找到帶除息日的資料源。永豐的 `ex_dividends` 是累計數、日期是買進日，
  硬做出來的圖表看起來正常但數字是錯的。
- **元大相關的新功能**：登入是壞的，且是元大伺服器端狀態，不是程式問題。
  修好之前 `GetUserPermission` / `GetHisRealizedGainLoss` 都不用碰。
- **裝圖表套件**：圓環與走勢圖都是手畫的，為了一張新圖裝一個套件不划算。
- **把永豐輪詢間隔調小**：`snapshots` 有每日上限，15 秒是下限。
