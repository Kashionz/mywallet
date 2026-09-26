# CLAUDE.md

給 AI 助理的開發參考。使用說明看 `README.md`，這裡只寫**為什麼這樣寫**、**哪些地方不能亂改**、以及**踩過的坑**。

---

## 這是什麼

單人自用的資產配置管理桌面 App。三層：

```
Tauri 殼層 (Rust)  ──spawn──▶  Python 後端 (FastAPI, 127.0.0.1:8756)
      │                              │
      └── WebView ──▶ React 前端 ──REST──┘
```

- 前端不直接碰券商 SDK，一律走後端 REST。
- 計算在後端；前端只負責顯示與格式化。
- **`[cloud] enabled = false`（預設）**：沒有資料庫。持倉是 `backend/data/portfolio.json`，淨值歷史、交易紀錄、換匯、還款是 JSONL（含 `repayments.jsonl`），設定是 `config.ini` —— 本機 JSON 就是 SoT。
- **`[cloud] enabled = true`**：Postgres 是持倉、交易、換匯、負債與還款的**唯一真實來源**；本機 `portfolio.json` / `trades.jsonl` / `repayments.jsonl` 等降級為離線快取。所有改持倉／記帳寫入**先打雲端**（帶 `version` 樂觀鎖），再刷新本地快取。

另外有一個第四層 `cloud/`：獨立的 FastAPI + Postgres 服務，用 Google 帳號登入。**已經部署上線**（`config.ini` 是 `enabled = true`、`base_url` 指向自有網域），身分、agent 推送／拉取、遷移、snapshot、遠端記帳與持股／現金／目標／負債寫入、`capabilities.edit=true` 都在跑。本機版在 `enabled=false` 時完全不依賴它。

部署指令、`fly secrets` 清單、怎麼確認心跳正常、出事怎麼退回 `enabled=false`，全部在 `README.md` 第八章。**部署 context 是 repo 根目錄**：`fly deploy --config cloud/fly.toml .`。

修改雲端資料流、agent 同步、遠端寫入或部署架構前，先讀 `docs/cloud-sync-design.md`。

改 `cloud/` 時維持這兩條：**雲端不安裝任何券商 SDK**（`requirements.txt` 不得出現 `fubon_neo` / `shioaji` / `pythonnet`），以及**券商連線只能從本機發出**。

### 遠端指令佇列（`cloud/app/job_store.py` + `backend/jobs.py`）

遠端要同步券商庫存不是直接連券商，是**下指令**：瀏覽器建 job → 本機 agent 每 30 秒領一次 → 用本地憑證執行 → 把結果寫回來。佇列搬的是**意圖**，不是憑證。

三條紅線，改之前先看懂：

1. **`removeSymbols` 在遠端不存在。** 送了會 400。移除是唯一會讓持倉變少的路徑（規則 3），所以連表達這個意圖的欄位都不開 —— 這不是驗證問題，是介面上沒有這個洞。`backend/jobs.py` 是第二道，永遠不把它傳給 `sync_apply`。
2. **只認白名單的 `kind`，payload 逐欄挑。** 這是外部唯一能觸發本機券商連線的入口。
3. **一次只領一筆。** 券商查詢要幾秒到十幾秒，連跑多筆會讓心跳停掉，雲端就誤報成「這台電腦沒有開機」。

`capabilities.remoteSync` 跟 `brokerActions` 是**兩件事**：前者是「我可以請那台電腦幫我連」，後者是「我這裡連得到券商」。雲端永遠 `brokerActions: false` —— 指令佇列不改變這一點。

### Schema 漂移（`cloud/app/schema.py` + `cloud_agent.REQUIRED_CLOUD_SCHEMA`）

雲端與本機分開部署，空窗期本機送出去的新欄位會被雲端**靜默丟掉**（回 200，欄位不見）。這件事發生過三次（`dueAckDate`、`termMonths`、405）。

現在雲端在**每一個 agent 端點**回報 `schemaVersion`（不能只有心跳 —— App 視窗開著時每輪都在推報價，心跳那條分支不會執行），本機比對後在 UI 講出來。

- `SCHEMA_VERSION`：雲端多了外面可能依賴的欄位或端點就 +1。
- `REQUIRED_CLOUD_SCHEMA`：**只跟到「少了它就會安靜掉資料」的那一版**，不是最新版。純功能（例如指令佇列）不列入 —— 否則桌面版會一直亮著一條跟自己無關的紅字，兩週後就沒人看了。
- 「版本未知」（舊映像不回報、或還沒問到）**不算漂移**，不亮警告。

既有的 workaround 都標了可移除的版本：`routers/debt.py` 的三個 `_set_local_*` 與 `portfolio.merge_liability_acks` 在**雲端 schema ≥ 2** 之後可以整段拿掉。線上跑哪一版看 `GET /api/status` 的 `cloud.cloudSchema`，或設定 → 雲端同步。

`portfolio.py` / `fees.py` / `brokers.py` / `trade_logic.py` / `fx_logic.py` / `liability_logic.py` **是跨兩個部署目標共用的**（`Dockerfile` 用 `COPY` 搬進容器，不是複製貼上）。動這幾個檔案要跑兩套測試。它們也不能再 import 別的模組 —— 容器裡只有這六個，`cloud/test_snapshot.py` 有一道 import 白名單斷言擋著，因為本機 `sys.path` 什麼都找得到，不擋的話要到部署那一刻才會炸。

### 雲端 SoT 行為（`enabled=true` 時）

| 方向 | 行為 |
|---|---|
| 本機寫入（持股／現金／目標／記帳／還款／sync apply） | 本機後端 **proxy 到雲端**；409 時不改本地 |
| Agent 推送 | 只推 `market_state`（報價／envelope）與 history；**不再整包覆蓋** stock/lot/cash/liabilities |
| Agent 拉取 | 週期 `GET /api/agent/portfolio`，把持倉＋交易＋還款寫回本地 JSON 快取 |
| 遠端瀏覽器 | session 可記帳、改持倉／負債；`capabilities.edit === true`；寫入必帶 `version` |
| 遷移 | `python tools/cloud_migrate.py --check` / `--push`；交易／還款列依 id upsert，**不 re-apply 持倉／負債餘額**；`--prune` 只動持倉／現金／負債，不 prune 交易／還款 |
| 遠端同步券商 | 建 job → agent 領取 → 本機執行 → 回報。**遠端不能移除持倉** |

## 常用指令

```bat
npm run app          :: 桌面版（Tauri dev，會自動拉起後端，debug 建置帶 MYWALLET_RELOAD=1）
npm run app:fresh    :: 先收掉還在跑的實例再啟動（撞到 "Port 1420 is already in use" 就用這個）
npm run app:stop     :: 只收掉，不啟動
npm run dev          :: 只跑前端 Vite（127.0.0.1:1420），後端要自己起
npm run typecheck    :: tsc --noEmit（含 e2e/）
npm run build        :: typecheck + vite build
npm run test:run     :: vitest（selectors、元件、hooks）
set E2E_PORT=1437 && npx playwright test   :: e2e（桌機 1440×900 ＋ 手機 390×844）
npm run app:build    :: 打包安裝檔

start-backend.bat    :: 只跑後端

cd backend && python -m unittest test_portfolio test_trades test_trade_logic test_cloud_agent test_cloud_proxy test_liability_logic test_liabilities test_dividend_logic test_fx_transfers test_price_history test_local_guard test_cash_sync_logic test_source_links test_cashsync_routes test_tdcc_client test_tdcc_logic test_tdcc_session test_secret_store test_tdcc_reconcile test_bank_routes test_esun test_cathay test_export_route test_global_quotes test_dev_reload -v
cd backend && python tools/verify_endpoints.py   :: 真的起服務打 HTTP，沙盒設定
cd cloud   && .venv/Scripts/python -m unittest test_auth test_agent_auth test_snapshot test_import test_trades test_writes test_liabilities test_jobs -v
./scripts/check-build-context.sh                 :: Docker context 體積與機密
```

**CI（`.github/workflows/ci.yml`）會跑上面全部四件事**，所以「忘記跑另一套」這個老問題不必再靠紀律守。共用模組（`portfolio.py` / `fees.py` / `brokers.py` / `trade_logic.py` / `fx_logic.py` / `liability_logic.py` / `dividend_logic.py`）改動時尤其重要。

CI 的後端相依裝的是 `backend/requirements-test.txt`（不含券商 SDK；SDK 的 import 都是 guarded 的）。加**非 SDK** 的新相依時兩份都要補。

雲端有自己的 venv（`cd cloud && python -m venv .venv && .venv/Scripts/pip install -r requirements-dev.txt`）。**要用 `.venv/Scripts/python`**，全域的 Python 沒有 fastapi。`requirements-dev.txt` 比 `requirements.txt` 多一個 `aiosqlite`，因為測試跑 SQLite；容器只裝後者。

前端的 e2e 用 `e2e/fixtures/design-data.ts`（設計稿的那組數字）＋ `mockApi` 攔截所有 `/api/**`，不碰真的後端。那組數字是由 `e2e/fixtures/backend-logic.ts` **逐行移植後端公式**算出來的 —— 改了 `portfolio.py` / `fees.py` / 各 `*_logic.py` 的公式，這份移植要跟著改，否則 e2e 會拿舊公式的數字綠燈通過。**E2E 一律指定 `E2E_PORT`**：1420 常被正在跑的 App 佔著，而 Playwright 預設不沿用現成的伺服器（刻意的，免得測到別份 checkout 的程式碼）。本機會重試 1 次：Windows 上偶爾有 `ERR_NO_BUFFER_SPACE`，每次落在不同的測試，是機器負載不是程式問題；結果裡被標成 **flaky** 的才要看 —— 同一條反覆 flaky 就是真的不穩。

改完 code 至少要跑 `npm run typecheck`；動到 `src/` 要跑 vitest 與 e2e；動到 `portfolio.py` / `fees.py` / `sync.py` / `trades.py` / `trade_logic.py` / `liability_logic.py` / `liabilities.py` 一定要跑 Python 測試。動到 `cloud/` 要跑雲端那一套（用 SQLite，不需要 Postgres）。動到 `routers/` 或 `runtime.py` 要跑 `tools/verify_endpoints.py`。

---

## 絕對不能違反的規則

### 1. 不下單

這個 App 只讀不寫。**不要新增任何下單、改單、刪單的程式路徑**，模擬模式也不行。

`trades.py` 是**記帳**，不是下單：使用者手動輸入已經在券商那邊成交的交易，這裡只更新本地的持倉數字。UI 文案也要守住這個區別（用「記錄」不用「賣出」），不要讓人以為按下去會送單。

唯一的例外是 `backend/tools/sinopac_api_test.py --order`，那是永豐開通帳務 API 的必要步驟（永豐把帳務鎖在「已完成下單測試」之後），而且是使用者自己在終端機執行的一次性工具，不由 App 呼叫。**不要代替使用者執行它。**

### 2. 機密不進版控

`config.ini` 裡有身分證字號、登入密碼、API 金鑰。券商 SDK 的 log（`backend/log/`、`backend/shioaji.log`）裡有身分證字號與 auth token。

`.gitignore` 已經擋掉這些，**不要放寬**。commit 前掃一遍 staged diff，確認沒有身分證字號、密碼、API key 的字樣。文件裡一律用佔位字串。

### 3. 同步只能動「該券商」的批次

`sync.py` 的核心不變條件：

> 跟某家券商同步時，只比對、也只替換掛在**那家券商**的 lot；其他券商與未標記的 lot 一個都不能動。

原因：同一檔股票可能分散在多家券商，而 `portfolio.json` 記的是跨券商總量。早期版本直接用券商回報的股數覆蓋，導致 009816 從 7000 股被改成 335 股。

**未標記券商的 lot 一律擋住不同步**（`action = "untagged"`），因為無法判斷它是不是該券商的部位，套用會被當成新增而重複計算。

**移除走獨立的參數。** `local-only`（本地標了這家、券商查不到）是唯一會減少持倉的路徑，所以它用 `apply_plan(remove_symbols=...)`，不跟 `symbols` 共用。就算前端把整份 `actionable` 送回來也刪不掉任何東西。四道保險：不進 `recommended`、與 `symbols` 衝突時以不刪為準、套用當下券商又查得到就不刪、有未標記批次就整檔改標 `untagged`（因為 apply 反正會略過，給勾選框只會讓人以為刪掉了）。

沒有 API 的券商連 `apply_plan` 都會 `raise ValueError` —— 國泰、凱基不該有任何自動路徑碰到它們的 lot。

### 4. 憑證密碼用本機驗證，不要試登入

要確認富邦 `.pfx` 密碼，用 `cryptography` 在本機讀檔驗證，**不要拿去試登入** —— 券商端會鎖帳號。

```python
from cryptography.hazmat.primitives.serialization import pkcs12
pkcs12.load_key_and_certificates(open(pfx, "rb").read(), password.encode())
```

### 5. 漲跌色不進主題色系，但可自訂慣例

`--up` / `--down` **不**隨主題色系（靛藍／青碧…）改變；主題只換 `--accent`、`--accent-hover`、`--accent-2`、`--canvas`、`--chart-1..8`。

使用者可在設定主畫面的「漲跌色」在「紅漲綠跌」（預設，台股）與「綠漲紅跌」（國際）之間切換；存 `localStorage`（`mywallet.trendPalette`），`applyTrendPalette` 只覆寫兩個 CSS 變數。**語意不變**：`.up` / `trendClass(正)` 永遠是上漲／獲利，只換色值。負債等中性 UI **仍不可**套 `--up` / `--down`。

### 6. 本機 API 只收自己的前端

綁 127.0.0.1 **擋不住瀏覽器**：使用者開著的任何網頁都能對 8756 發請求，而 CORS 只管讀不讀得到回應 —— 一個不帶 body 的 `POST /api/providers/fubon/login` 不需要 preflight，就能拿已存的憑證去登入券商，重複觸發會鎖帳號。`backend/local_guard.py` 有兩道：

1. **來源檢查**（永遠開）：`Origin` 必須在 `ALLOWED_ORIGINS`（Tauri 的 `http://tauri.localhost` / `tauri://localhost`、Vite dev 的 `127.0.0.1:1420`），跨站的 `<img>` 類請求與 DNS rebinding 一律 403。CORS 的 `allow_origins` 也用同一份。
2. **啟動權杖**：`lib.rs` 每次 spawn 後端時產生隨機字串 → 環境變數 `MYWALLET_API_TOKEN` 給後端、資料目錄的 `backend.token` 給「沿用現有後端」那條路、`backend_token` 指令給前端 → `api.ts` 每個請求帶 `X-MyWallet-Token`。**只送本機，不送雲端。** 環境變數沒設就不驗（`start-backend.bat`、單元測試）；`verify_endpoints.py` 是開著權杖跑的。

不要把 `allow_origins` 改回 `*`，也不要加豁免路徑（只有 `/api/health`）。改了前端來源（例如開 `useHttpsScheme` 變成 `https://tauri.localhost`）要同步加進 `ALLOWED_ORIGINS`，否則症狀是整個畫面「無法連線到後端」或 403。

`/api/status` **不回帳號、憑證路徑、金鑰原值**（`redact.py`；富邦帳號是身分證字號，慣例憑證路徑裡也有一份）。設定表單不預填，留空送出就沿用已存的值 —— 需要原值的功能請改成這種形狀，不要把原值加回來。

---

## 券商：兩種能力要分清楚

`backend/brokers.py` 把券商分成兩組，**不要混用**：

```python
API_PROVIDERS   = ("sinopac",)            # 能查庫存／餘額並同步
QUOTE_PROVIDERS = ("fubon", "sinopac")    # 能供行情
```

**這兩組現在不是子集關係**：富邦在 QUOTE 但不在 API（只做行情備援）。
不要「順手」改回 `API_PROVIDERS = QUOTE_PROVIDERS` 或把 fubon 加回 API —— 那會重開第二個庫存來源。

```python
ACCOUNT_PROVIDERS = ("sinopac",)   # runtime.py；同步端點只認這份清單

def account_client(name: str):
    if name not in ACCOUNT_PROVIDERS:
        raise ValueError(...)
    return HUB.client(name)        # 永豐在 HUB 裡；富邦只走行情路徑
```

行情走 `MarketDataHub`，帳務／同步走 `account_client()`。

沒有 API 的券商（富邦 lot、元大、國泰、凱基…）一樣可以標在 lot 上，只是靠手動維護。
`brokers.py` 的 ALIASES / LABELS / SUGGESTIONS **保留 yuanta 等字典** —— 拿掉 API 不是拿掉標籤，
否則畫面上會顯示原始代號 `yuanta` 而不是「元大」。對認不出的名稱**原樣保留**，不要「清理」掉。

### 美股與加密貨幣（`portfolio.category_of` / `global_quotes.py`）

同一份持股清單，靠 `market` 分三類：台股各板別（TSE／OTC／ESB／TIB／PSB，認不出的也算台股）→ `stock`、`US` → `usStock`、`CRYPTO` → `crypto`。目標配置是這三類加現金（`targets` 的鍵 `stock` / `usStock` / `crypto` / `cash`；`stock` 沿用舊鍵名＝台股）。

- **以 USD 計價**：`lot.cost`、報價、`avgCost`／`price`／`change`／`previousClose` 是原幣；`marketValue`／`costValue`／損益／`dayPl`／股利是台幣（`fxRate` 是 USD 匯率）。成本也用**現在的**匯率換，未實現損益不含匯差（lot 沒記買進匯率）。加密貨幣報價對 USDT，當 USD。
- **報價不是券商來的**：富邦、永豐只有台灣市場。`global_quotes.py`（本機專屬）抓 Yahoo Finance chart API 與 Binance 24hr ticker，免帳號；抓不到回 None（退回成本價），上一筆成功的沿用 30 分鐘。報價 dict 的鍵是 `portfolio.quote_key()`：台股就是代碼，其他加前綴（`US:AAPL`、`CRYPTO:BTC`）—— agent 推 `market_state` 也用這個鍵。`HUB.quotes()` 只拿台股代碼。
- **只有台股會碰券商**：`sync.py`、集保對帳（`routers/epassbook.py`）略過非台股；`trade_logic._reject_foreign` 讓記帳對美股／加密貨幣 `raise TradeError`（台股費率、台幣現金連動套不上 USD），前端記一筆的股票清單也濾掉。這些持股在持股頁直接編輯。
- 費用：`compute()` 對非台股 `sellFee`／`sellTax` 給 0、`netProceeds` = 市值；畫面上寫「不估算」，不要列 0 讓人以為免費。
- `rebalance.rows` 一定有台股與現金；美股、加密貨幣**設了目標或有持股**才出現 —— 只用台股的人看到的形狀、文字跟以前一樣。`holdings` 每列帶 `category`，股數精度台股／美股整股、加密貨幣小數六位。`trade_logic` 不能 import `portfolio`（容器白名單），市場代碼另抄一份在 `FOREIGN_MARKETS`。
- 雲端 schema 11 起才存得住 `usStock`／`crypto` 目標（`REQUIRED_CLOUD_SCHEMA = 11`）。

---

## 資料模型

```ts
interface Lot {
  shares: number;
  cost: number;
  broker?: string;   // 券商代碼。空字串 = 未指定，同步時會被保護不動
  note?: string;
}

interface Liability {
  id: string;              // lia-xxxxxxxx
  kind: 'card' | 'loan';
  institution: string;
  currency: string;        // 預設 TWD
  balance: number;         // 未償餘額，正數
  rate: number;            // 年利率 %，0 = 未填；表單可與月付互推
  monthlyPayment: number;  // 月付金，0 = 未填
  termMonths: number;      // 剩餘期數（月），0 = 未填、不互推；使用者自己維護，記還款不會改它
  dueDay: number;          // 每月繳款日 1–31，0 = 不追蹤到期
  cashId: string;          // 指定扣款帳戶，空 = 每次自己選
  note: string;
}

interface Repayment {
  id: string;              // rep-xxxxxxxx
  date: string;
  liabilityId: string;
  liabilityName: string;   // 記錄當下的快照
  cashId: string;          // 空 = 不動現金
  cashInstitution: string;
  currency: string;
  amount: number;          // 實付總額，扣現金
  interest: number;        // 其中利息，選填
  principal: number;       // amount − interest，只有這部分減負債
  note: string;
}
```

`lot.broker` 是整個多券商設計的支點。加欄位時記得同步：`portfolio.py` 的讀寫、`sync.py` 的分組、`types.ts`、`StockModal.tsx` 的表單。

`compute()`（`portfolio.py`）產出的東西比前端目前用到的多。**先確認欄位是不是已經算好了**，不要重複實作：

| 欄位 | 內容 |
|---|---|
| `sellFee` / `sellTax` / `netProceeds` / `netUnrealized` | 賣出試算（每檔與總計都有） |
| `allocation` / `holdingAllocation` / `brokerAllocation` | 類別／個股／券商的佔比（舊版圓環用的；新畫面目前在 `selectors/` 從 `totals`／`stocks` 自己算，要統一改用這三個欄位也可以） |
| `rebalance` | 目標配置（台股／美股／加密貨幣／現金）的偏離與買賣金額；`holdings` 把各股票類別那列的金額按市值攤成該類的逐檔股數（捨去、台幣毛額不含費稅；沒報價的以成本價參與並標 `hasLivePrice:false`；不送 AI 健檢） |
| `stocks[].assetPct` / `totals.{tw,us,crypto}StockMarketValue` | 每檔佔總資產 %（持股表「佔總資產」欄）；各類別的台幣市值（結構條）。`stockMarketValue` 是三類合計 |
| `unrealized` vs `totalPl` | 不含息 vs 含息 |
| `dayPl` | 今日損益 |
| `liabilities[]` / `totals.liabilities` / `totals.netWorth` | 負債列表（含 `twdValue`）、負債台幣總額、淨資產＝`total − liabilities`。**`total` 本身不含負債** |

`history.jsonl` 每筆有 `total` / `stockMarketValue` / `stockCostValue` / `cashTwd` / `unrealized` / `netUnrealized` / `dividends` / `liabilities` / `netWorth`。

走勢圖（`pages/overview/TrendChart.tsx`）的實線是**淨資產**，虛線是**成本基準 − 負債**：`stockCostValue + cashTwd − (total − netWorth)`（`selectors/history.costBaseline`）。實線已經扣掉負債，虛線不扣的話會浮在實線上方，看起來像虧錢（未實現其實是正的）；扣掉之後兩線的差距恰好＝未實現損益。還沒有 `netWorth` 的舊日子，實線退回總資產、虛線用原本的 `stockCostValue + cashTwd`，差距一樣是未實現。

**後兩個欄位是後來才加的，之前的每一天都沒有值。`null` ≠ 0。** 把缺值當成 0 會在走勢圖上畫出一段「負債從無到有」的假斜坡，而那段期間只是還沒有這個欄位而已 —— 所以淨資產線從第一筆有值的那天才開始畫（`selectors/history.trendGeometry` 斷開缺值），缺值那段改畫一條細的總資產線；整個區間都沒有淨資產時主線退回總資產。

加欄位要同步三個地方：`history.FIELDS`、`cloud/app/agent_store.HISTORY_FIELDS`、`cloud/app/models.HistoryPoint`，還有 `cloud/app/db._ADDED_COLUMNS`（`create_all` 不會 ALTER 已存在的表）。少一個的症狀是「本機的走勢圖有、遠端的沒有」。

`price_history.json`（`price_history.py`，**本機專屬**，共用模組不得 import）存每檔每個交易日一筆收盤價、留約 40 天；記錄條件跟 `history.record()` 相同（有 `activeProvider` 且該檔 `hasLivePrice`），日期取報價的 `quoteDate`、沒有才用台北今天；台北 09:00 前標著今天的報價不記（富邦盤前回的是昨收）。snapshot 頂層的 `sparklines`（`{代碼: [最近 7 點，舊→新]}`，少於 2 點不給）由它產生，掛在 `runtime.snapshot()` 而不是 `compute()`；雲端靠 `ENVELOPE_KEYS` 原樣搬。缺值＝不畫線。

台股慣例：手續費 0.1425% × 折扣（不低於 `min_fee`）；證交稅股票 0.3%、ETF 0.1%（以代碼 `00` 開頭判斷）。都在 `fees.py`。

---

## 交易紀錄（`trades.py` / `trade_logic.py`）

手動輸入的買賣流水帳。**記帳會同步扣加持倉**，不是只寫流水帳。

- **`trade_logic.py`**：純函式（parse / costs / preview / apply），**無檔案與 DB I/O**。本機與雲端共用；容器 `COPY` 它。
- **`trades.py`**：本機 JSONL 適配器；`cloud.enabled=false` 時走 `portfolio.mutate()`；`enabled=true` 時 **proxy 到雲端**，成功後刷新本地快取。
- **雲端 `trade_store.py`**：Postgres `trade` 表；session 可 list / preview / record / delete；寫入必帶 `portfolio.version`。

本機 JSON 路徑下，改持倉的入口仍是持股 CRUD、`sync.py`、與記帳——一律走 `portfolio.mutate()` 共用同一把鎖與備份。

三條不變條件（本機與雲端相同），改之前先看懂：

1. **`lot.cost` 存純成交價，手續費不進成本。** 券商回報的 `avgCost` 也是不含費的，兩邊要同一個定義 —— 否則每記一筆買進，下次同步就會被 `sync.py` 判成 `update`，再被券商的數字蓋回去。手續費另記在交易紀錄的 `fee` 欄位。
2. **賣出一定指定 lot。** 減碼是從某一批扣，不是從總池扣；攤到多批會讓 `lot.broker` 的分佈跟券商實際庫存對不上。整檔只有一批時可以自動帶入，其他情況一律 `raise TradeError`，不要猜。
3. **刪除紀錄不還原持倉。** 紀錄寫下之後那批 lot 可能已被同步收合、被手動編輯、甚至整檔移除，「反向套用」在那些情況下不是失敗就是安靜地寫錯數字。寧可讓使用者自己去持股頁改一行。UI 的確認框有義務把這件事講出來。

賣光一批就把 lot 移掉（留 0 股的批次會在同步時被誤判）；整檔清空就連 stock 一起移除，跟 `sync.py` 的移除路徑一致 —— 累計已領股利會跟著消失，所以 `record()` 回傳 `lostDividends` 讓前端說出來。

紀錄不可編輯，要修正就刪掉重記。這是刻意的：就地編輯一筆已經套用到持倉的紀錄，等於要反推它當初做了什麼。

`portfolio.py` **不 import `trades` / `trade_logic`**，依賴是單向的 —— 那個檔案會被複製進雲端容器。雲端 snapshot 宣告 `capabilities.edit: true`，前端依此顯示記帳入口；寫入一律帶 `version`，409 要提示使用者重新整理。

費用試算走後端的 `/api/trades/preview`（本機或雲端同一路徑形狀），不要在前端複製一份 0.1425% 的公式 —— 費率在本機 `config.ini`／雲端由 agent 推的 envelope 提供。

---

## 現金餘額同步（`cash_sync_logic.py` / `source_links.py` / `routers/cashsync.py`）

完整設計、各來源的協定細節、還沒做的事，見 `docs/bank-sync-design.md`。動這一區之前先讀它。

從外部來源（目前是永豐證券交割戶 `sinopac_client.bank_balance()`；集保 e 存摺接下來）把餘額寫進 `cash[]`。形狀跟券商庫存同步一樣：plan（只讀比對）→ 勾選 → apply（**本機重查**後寫入）。

- **綁定不放在 cash 列上**，放本機 sidecar `<data>/source_links.json`（`cashId → {source, key, state}`）。cash 欄位清單在十幾處逐欄寫死，加欄位漏一處就會被 agent pull 洗掉；sidecar 不上雲、不受 `PUT /api/cash/{id}` 整列替換影響。代價是刪 cash 要順手 `source_links.unlink()`。
- `runtime.CASH_SOURCES` **不是** `ACCOUNT_PROVIDERS` / `brokers.API_PROVIDERS`：後兩者是券商庫存，雲端 `job_store` 拿它們判斷可遠端觸發的券商，把銀行塞進去會誤判。
- 來源查詢失敗一律 `CashSourceError`，**不回 0**——錯誤頁當成餘額 0 寫進去，資產會憑空少一截。`bank_balance()` 為此檢查 shioaji 的 `errmsg` / `status`。
- 只動綁定到該來源的列；**沒有刪除路徑**（來源查不到只能解除綁定，不歸零）；cash id 不換（liability／trade／fx／dividend／repayment 都用 cashId 指過來）。
- 來源給的是**絕對餘額**，四本流水帳是增減量：近 3 天有流水帳連動的列標 `recentLedger`，不進 `recommended`（交割 T+2 可能還沒反映在銀行端）。
- 雲端 SoT 時走 `POST /api/portfolio/apply`：它對 cash 是整包替換，所以送**完整** cash 陣列、stocks 原樣、一次只 bump 一次 version。寫入前 `only_targets_changed()` 再確認一次。新綁定先寫 `pending`；409／400 回滾，**502／逾時標 `unknown` 不回滾**（雲端可能已寫入，回滾會留下孤兒列，下次再「新增一列」就重複計算），等 pull 看到那列才轉 active。
- `snapshot()` 的 `cashLinks` 不在 `cloud_agent.ENVELOPE_KEYS`，不上雲；前端以它是否存在決定顯示「同步帳戶」入口。
- 稽核：每次套用寫 `<data>/cash_sync_log.jsonl`（before／after）。雲端模式下 `data/backups` 只涵蓋約 10 分鐘，要還原靠這份。

### 集保 e 存摺（`tdcc_client.py` / `tdcc_logic.py` / `tdcc.py` / `routers/epassbook.py`）

第二個現金來源。一次登入拿到所有綁成證券交割戶的銀行帳戶餘額（含外幣）。移植自 all-set-tw（MIT）的逆向 Android App 協定，**這是私有協定**：`APP_INFO`／`apiVer` 寫死，集保改版就壞 —— 壞了要報錯（`TdccError` → 狀態 `broken`），不能安靜回 0。`backend/fixtures/tdcc_golden.json` 是用上游 TS 產的加密預期值，Python 版必須逐位元組對上。

- **三層**：`tdcc_client.py` 純協定（端點白名單、封包、加密；不寫檔不 log）→ `tdcc_logic.py` 純解析與遮罩（完整帳號只存在這裡）→ `tdcc.py` session／OTP 狀態機（唯一有 I/O 的一層）。
- **端點白名單只有 CM001／AU001／AU013／AU014／AU015／TR001／tsp/TSP006**。沒有 TSP007（明細）、TR002（異動）、TR087（走勢，它的 richUrl query 本身就是憑證）。要加端點先想清楚它會不會變成寫入路徑。
- **密碼不落地**（使用者選的）：`connect()` 用完就丟，之後只靠 tokenId；token 死了回 `needs_action` 請使用者重輸，**不自動重登**。帳密錯只送 1 次 AU001。
- **寄 OTP 只在使用者按鈕的請求裡**（`user_triggered=True`，client 層強制），60 秒 1 次／15 分鐘 3 次，計數落在 `tdcc_state.json`。背景與 `cash_source_accounts('tdcc')` 永遠不登入、不寄 OTP。
- 機密（身分證字號、deviceId、tokenId）在 `secret_store.py`：Windows DPAPI（`<data>/secrets/*.dpapi`）、macOS 鑰匙圈；其他平台不可用時集保功能停用。deviceId 在**第一個請求之前**落地，同一身分證沿用（否則每次都是新裝置、每次都要 OTP）。
- `cryptography` 是 guarded import；沒裝只有集保停用，status 會講。`requirements.txt` 與 `requirements-test.txt` 都有它。
- 前端：設定 › 集保 e 存摺（`TdccView`）三步（帳密 → Email OTP → 必要時簡訊 OTP）；`CashSyncModal` 的來源 Chips 選集保。需要驗證時 `cash-sync/tdcc/plan` 回 `errorCode: TDCC_NEEDS_VERIFICATION`（apply 回 **428**，不用 409 —— 前端把 409 一律當樂觀鎖衝突）。
- **庫存對帳只讀**（`GET /api/tdcc/reconcile`、`TdccReconcileModal`）：TR001 各券商股數 vs 本地 lot，六種狀態（match／diff／tdcc-only／local-only／untagged／unmapped-broker），**沒有套用端點** —— 集保沒有成本、反映 T+2 後的數量、融資借券不一定在內，硬套會破壞 lot.cost 與規則 3 對無 API 券商的保護。brokerNo → 券商代碼的對照存 `source_links.json` 的 `brokerMap`，名稱猜到的只是建議，要使用者按下儲存才生效。

### 直連銀行的共同規則（`bank_common.py` / `card_sync_logic.py` / `routers/cashsync.py`）

需要網銀密碼的來源（`runtime.CREDENTIAL_SOURCES`）共用一個介面：`runtime.bank_connector(name)` 回傳有 `fetch / snapshot / status / forget` 的 connector。

- **沒有可復用的 session，每次查詢都要密碼。** 使用者選了不記密碼，所以 `POST /api/cash-sync/{source}/query {password}` 登入一次、把存款與信用卡抓成後端快照（10 分鐘），plan 與 apply 都用那份快照，**不登入第二次**。金額仍是後端自己查的，「payload 只搬意圖」的性質不變。身分證字號與使用者代號存 `secret_store`。
- **重複登入／新裝置確認不自動按**（上游會自動按，等於踢掉使用者手機上的官方 App）。回 `*_CONFIRM_REQUIRED`，使用者按「確認並繼續」才帶 `confirm=true` 重送一次。OTP／裝置綁定做不到的回 `*_VERIFICATION`，請使用者到官方 App。**登入被拒一律不重送**。
- **信用卡 → `liabilities[]`（kind=card）**，`balance` 寫**本期剩餘應繳**。這正是 mywallet 對卡片 `balance` 的語意；`due_status` 的 `pending = not paid and balance > 0`，銀行回報已繳清時提示自然消失。只在 `dueDay == 0` 時才從繳款截止日帶入；rate／monthlyPayment／termMonths／cashId／dueAckDate／note 不碰。**不產生還款、不寫 dueAckDate**。綁定在 `source_links.json` 的 `liabilities`（跟 cash 同一套 pending／unknown／active）。
- 雲端 SoT 時負債沒有整包端點：逐筆 `PUT/POST /api/liabilities`，每筆之後 refresh 再取新 version。
- 信用卡查不到時快照給 `cards: None` ＋ `cardsError`，存款照常比對；來源的補充說明放快照 `notes`，plan 帶出去、UI 列在「套用前須知」。

**中信已移除（2026-09）。** 移植自 all-set-tw 的行動銀行 MobileFirst API；中信對部分帳號換了登入流程（登入後回 SVC 0131／0133「此功能有重要調整，請更新」，改報 iOS、改 `webVer` 都一樣，同帳號在真 App 正常），要看過新版 App 的實際請求才修得好，使用者也不常用，就整個拿掉。要重接先看上游 TedLin1993/all-set-tw#171；程式在 git 歷史裡（`backend/ctbc*.py`）。教訓：**不要拿使用者的帳號盲試版本號**，這類檢查發生在帳密驗過之後，事先探測不到。

### 玉山（`esun_portal.py` / `esun_logic.py` / `esun.py`）

直連銀行，形狀見上一節（`bank_common.py` 抽共用：`BankUserError`、狀態檔、10 分鐘快照）。**舊版行動網銀（`indexMobile.jsp`、`fms01029`、`fcm01010`）在 2026-09 關了**，舊端點都 302 到新版網銀 `/esb/`；新版是 Angular 單頁、請求帶 `uniqueKey`／`txnFlowToken`，純 HTTP 重做不划算，所以改成 **Playwright 開本機的 Edge**（`channel="msedge"`，不必 `playwright install`）：在頁面上輸入、按登入，之後在同一個頁面裡呼叫網銀自己的 API。status 仍標 `experimental: true`。

- **瀏覽器只在一條專屬執行緒上跑**（`esun_portal.WORKER`）：Playwright sync API 綁執行緒，FastAPI 的請求會落在不同的 threadpool 執行緒。測試把 `esun.SESSION_FACTORY`／`esun.RUN` 換掉，不開瀏覽器。
- **開頁面後先檢查欄位**，選擇器對不上就 `SITE_CHANGED`（狀態 `broken`），**帳密一個字都還沒送出**。路徑白名單在 `PORTAL_PATHS`／`IESC_PATHS`，只有存款與帳單的查詢。
- 登入回應 `resultCode` 9005 = 別處已登入：`ESUN_CONFIRM_REQUIRED`，**瀏覽器留著**（90 秒 TTL，逾時自動關），使用者按「確認並繼續」才去點頁面上的「確定登入」，不必再輸入密碼。其他非 0000 一律 `ESUN_LOGIN_REJECTED`，**不重送**。登入後沒進到首頁（簡訊驗證之類）→ `ESUN_VERIFICATION`。
- 存款：`ctw01002` 的 `preQueryTWTransactionDetail`／`preQueryFRTransactionDetail`，每個帳號一次；台幣必須成功，外幣查不到只在 `notes` 講一句。`account_key` 演算法跟舊版相同，已綁定的現金列不必重綁。
- 信用卡：網銀卡片總覽（盡力而為）＋ 信用卡網站 iesc 的帳單摘要 → 一筆跨卡合計的卡片負債。**新版沒有已繳金額**，只有「本期已繳清」旗標：繳清 → 0，否則 → 整期帳單金額（`remainingDueEstimated`，部分繳款看不出來；snapshot `notes` 會講，UI 列在「套用前須知」）。信用卡查不到時 `cards: None` ＋ `cardsError`，存款照常。
- **刷卡明細（唯讀）**：同一次查詢順便抓近一年明細（`creditLastYear/getFilterResult`，最多 8 頁）與未入帳即時消費（在信用卡網站畫面上點「未入帳 → 即時消費紀錄」，只讀頁面自己的 `realTime/getDetailResult` 回應）。`esun_logic.card_transactions` 解析，查詢成功後 `runtime._save_card_transactions` 存到本機 `<data>/card_transactions.json`（`card_transactions.py`，以卡片 key **整份替換**；沒抓到就保留上次的）。**不上雲、不改任何餘額、不產生消費紀錄**。畫面：負債展開列的「刷卡明細」→ `CardTransactionsModal`（`GET /api/card-sync/transactions/{liabilityId}`）。
- **匯入到收支**（`POST …/{liabilityId}/import {ids, category}`）：payload 只帶 id 與分類，金額、日期、商店從本機存的明細拿。**只匯入已入帳、金額 > 0 的列**（未入帳入帳後商店名稱會變、id 跟著變，先匯入會重複；退款在收支沒有形狀）。`card_transactions.json` 的 `imported`（txId → expenseId）跨查詢保留，那筆消費被刪掉後才可再匯入；收支已有同日同額的標 `possibleDuplicate`，月份全選不勾它。雲端 SoT 時逐筆 `cloud_write`、最後 pull 一次；中途失敗已寫入的照樣記成已匯入（重試只補剩下的）。消費紀錄不扣現金、不改負債，匯入不動任何餘額。未入帳與已入帳的去重是「同日同額一對一」，不比商店名（即時紀錄用支付通道名稱）。
- **2026-09 實測，跟上游不同的地方**：信用卡網站帳單摘要的日期是 `YYYYMMDD`（`portal_date` 要認）；網銀卡片總覽 `ccmB1001/getCardOverview` 對這個帳號回 `0999`（先開信用卡網站再叫也一樣），所以官方的下期未入帳拿不到。未入帳改用信用卡網站「未入帳 → **未入帳刷卡明細**」（`creditUnposted/getDetailResult`，點選單、讀頁面自己的回應），它的合計就是玉山 App 的「下期未入帳」（注意：9 月分組實測是同一份列串接兩遍 —— 分組裡每一種列都出現偶數次就每種留一半，有奇數次的原樣保留；不同分組間一模一樣的列只算一次；分期款的日期是原始消費月）。**近一年明細也會列還沒入帳的消費**（`statusName` 未入帳），跟未入帳刷卡明細是同一批 —— 拿得到未入帳刷卡明細時，近一年明細的未入帳列不列，否則每筆算兩次（2026-09 踩過：47,309 vs App 的 35,193）；分組結構不確定時看 `esun_state.json` 的 `diag.unbilled.groups`（只有列代號與月份）；拿不到才退回「即時消費紀錄」—— 那是**刷卡授權**（授權日、支付通道名稱、含 NT$1 驗證），要用「同金額、入帳日在授權日後 10 天內、一對一」跟明細配對掉，仍會多算。未入帳明細的退款是負數、沒有 `positiveTrans` 旗標，不能取絕對值。銀行回報的本期截止日／結帳日／下期未入帳存在 `source_links.json` 的負債綁定上（`note_card_meta`），snapshot 掛成 `bankDueDate`（待繳推算的水位線）與 `bankCard`（畫面）。欄位解析不到時看 `esun_state.json` 的 `diag`（只有鍵名與格式，沒有值）。
- 前端錯誤碼**只看後綴**（`*_NEEDS_QUERY`／`*_NEEDS_IDENTITY`／`*_CONFIRM_REQUIRED`／`*_VERIFICATION`），不看是哪家；後端 `bank_common.needs_user()` 同一套規則，之後接新銀行不必再改 `CashSyncModal`。

### 國泰世華（`cathay_portal.py` / `cathay_logic.py` / `cathay.py`）

移植自 all-set-tw 的國泰連接器（MIT）。跟玉山一樣用 Playwright 開本機 Edge（`bank_browser`：兩家共用 guarded import、找 Edge、遮罩、**同一條**專屬執行緒），在 `https://www.cathaybk.com.tw/MyBank/` 登入頁輸入、呼叫頁面的 `NormalDataCheck()`（帳密的 RSA 加密由頁面自己做）。status 標 `experimental: true`。

- **OTP 三回合，瀏覽器停在驗證頁等使用者**（`OTP_TTL` 300 秒，逾時自動關）：密碼送出 → `CATHAY_OTP_CHANNEL`（選 Email／簡訊）→ `fetch(otp_channel)` 按寄送 → `CATHAY_OTP_REQUIRED` → `fetch(otp, trust_device)`；錯了回 `CATHAY_OTP_INVALID`、瀏覽器還開著可再輸入。後兩回合不送密碼。寄送方式經 `BankUserError.extra` → `CashSourceError.extra` → plan 的 `errorExtra` 到前端。
- **信任裝置只在使用者勾了才加**（上游一律自動加入、自動命名）。勾了才把 `CUB.eBank.DeviceId` cookie 存 `secret_store`（`cathay.device`），下次登入前放回去跳過 OTP；其他 cookie 一律不留。換身分就丟掉舊的 cookie。沒勾而國泰跳出「加入信任裝置」時找「略過／下次再說」，找不到回 `CATHAY_VERIFICATION`，不替人按確定。
- 登入與 OTP 成功用**同一個** `is_authenticated_url()`（上游 #179：兩處判斷不一致，新版首頁 `/MyBank/Quicklinks/Home` 被當成 OTP 失敗）。
- **登入被拒不重送**；登入後出現「未完成正常的登出程序」也不重送（上游會重送 3 次），回 `CATHAY_LOGIN_REJECTED` 請使用者等一下。登入前出現的同一句只是提示，按「回登入頁」無妨（還沒輸入任何東西）。
- **查完一定登出**（`/OnlineBanking/Logout/Index`）再關瀏覽器，下次才不會卡在上面那句。
- 存款：`B0101_DepInq` 畫面上文字是帳號的按鈕，往上找含 `$` 的列（第一個是餘額、第二個是可用）。**只有台幣**（上游也是），`notes` 會講。讀不到金額報錯、不當 0（上游是 `|| 0`）。
- 信用卡：`C0101_BillOverview` 畫面文字（末四碼、「無需繳費」、應繳金額、繳款截止日）＋ `GetJWT` 之後打 `C_BILL_Q_HistoryBillList`／`C_BILL_Q_RecentBillDetail`（白名單 `CARD_API`）。額度各卡共用，合成一張 `cathay:card:TWD`。應繳讀不到時退回最新一期帳單金額並標 `remainingDueEstimated`，兩邊都沒有就報錯。
- 刷卡明細：各期 `twdBillDetailInfo[].tradeData[]`（略過 `LastBillAmount` 上期結轉），全是已出帳 —— **國泰沒有未入帳消費的端點**。走同一套 `card_transactions.json`／刷卡明細視窗／匯入收支。

## 負債與還款（`liabilities.py` / `liability_logic.py`）

貸款與信用卡的未償餘額 + 還款流水帳（含繳卡費）。**記還款會同時扣現金、減負債**，不是只寫流水帳。

- **`liability_logic.py`**：純函式（parse / due_status / preview / apply / reverse / replace），**無檔案與 DB I/O**，只 import 標準庫。本機與雲端共用；容器 `COPY` 它。
- **`liabilities.py`**：本機 `repayments.jsonl` 適配器；`cloud.enabled=false` 時負債 CRUD 走 `portfolio.mutate()`，還款也改現金／負債；`enabled=true` 時 **proxy 到雲端**。
- **雲端 `liability_store.py`**：Postgres `liability` / `repayment` 兩張表；寫入必帶 `portfolio.version`。

負債資料住在 `portfolio.json` 的 `liabilities`（雲端 `liability` 表）。**Agent 拉取必須把 `liabilities` 寫回**，否則每次 pull 會被清光（`_apply_portfolio_cache` 用雲端資料重建整份 portfolio）。

四條不變條件（本機與雲端相同）：

1. **`principal = amount − interest`**；`interest` 不可為負、不可 > `amount`；`principal` 不可 > 負債餘額。
2. **現金與負債在同一次 `portfolio.mutate()`／同一個 DB transaction 內改動** —— 不會出現扣了現金卻沒減負債。
3. **刪除還款紀錄不還原現金與負債**（與 trades / fx 一致）。確認框有義務講出來。
4. **扣款帳戶幣別必須等於負債幣別**，設定 `cashId` 時就擋，不做隱含換匯。

**待繳不自動扣款。** `due_status()` / `attach_due()` 只是畫面上的提示；按「記一筆還款」才走與手動記帳同一條寫入路徑。`dueDay = 0` 不追蹤到期。

**還款分配到期別**（`due_status`）：每一筆還款給它「自然那一期以前、最早還沒繳的那一期」—— 遲繳補最舊的那一期，提前繳算它自己那一期，同一期的第二筆不往後推。第一筆紀錄從**離它最近**的那一期開始算（8/11 是晚一天的 8/10，不是提早的 9/10 —— 否則之後每一筆都被推後一期）。「忽略本期」（`dueAckDate`）是**水位線**：那一期（含）以前都算處理過，不再等人補 —— 只存一個日期，只蓋那一期的話忽略過兩次之後，準時的還款又會被拉回去補舊的空期、本期永遠待繳。沒忽略、也沒記的空期會吃掉下一筆還款（本期顯示待繳），這是刻意的：那一期確實沒有紀錄。不要改回「上一個繳款日之後有沒有紀錄」：那會讓一筆遲繳同時算成兩期（10/12 補 10/10，11/10 那期就永遠不提醒）。`due.nextDueDate` 是本期起第一個還沒繳的期別，前端的「下次」直接用它（雲端 schema 10 起才有，缺它時 `liabilityNextDue` 退回舊推算）。雲端算待繳用**台北**日期。

`portfolio.py` **不 import `liability_logic`**，依賴單向 —— 待繳掛在 snapshot 層（本機 `_snapshot()`、雲端 `snapshot.build()`），不在 `compute()` 裡。`compute()` 只新增 `liabilities` / `totals.liabilities` / `totals.netWorth`，**不改** `total` / `allocation` / `rebalance`。走勢圖也不加負債欄位。

負債 UI **不套 `--up` / `--down`** —— 那是漲跌慣例，不是負債。

---

## 前端慣例

- **Radix 要用 sub-path import**：`import * as Dialog from 'radix-ui/dialog'`。統一入口會把所有 primitive 都拉進 bundle。sub-path 是具名匯出，所以要 namespace import。
- **圖示用 inline SVG**，不要用 ◎ ▤ 這類符號字元 —— Windows 的字型替補會讓它們大小不一，排起來歪歪的。
- **圖表自己畫**。走勢圖、sparkline、熱度條、分類條都是手算 SVG／CSS，沒有裝圖表套件，也不要為了一張圖裝一個。
- **禁用 localStorage 以外的持久化**。UI 偏好（主題、漲跌色、密度、目前的群組／子分頁）走 `theme.ts` / `density.ts` / `prefs.ts`；會影響後端行為的設定走 `config.ini`。
- **格式化一律用 `format.ts`**（`money` / `price` / `stockPrice` / `signed` / `pct` / `ccyAmount` / `trendClass`…），不要在元件裡自己 `toFixed`。
- **設計稿與規格**在主 checkout 根目錄的 `design_handoff_workbench_refactor/`（README ＋ 可點的原型，未進版控）。README 的數值就是規格：顏色、字級、間距、圓角都照它，`theme.ts` 的六套主題色不要改。照規格色，部分灰字與漲跌文字的對比度低於 WCAG AA —— 這是已知取捨，要改請做成可選的高對比模式，不要直接改規格色。

畫面上的三條硬規則：

- **所有金額、股數、百分比、日期用 `.num`（`--mono` ＋ `tabular-nums`）且右對齊**，數字輸入框也是（`form/NumberInput`）。
- **玻璃層次靠透明度分層**（窄軌 .26／第二層 .44／內容卡 `.wb-card` .66），不要用邊框分區。
- **表格列的上下留白用 `var(--rpy)`**，由 `density.ts`（`mywallet.density`：寬鬆 12／標準 7／緊密 4，寫在 `<html data-density>`）控制；手機固定標準。

其他：

- **`--up` / `--down` 只給價格漲跌、損益與買賣別。** 交易金額、收支淨額、「相較上月」這類錢的流向用中性墨色；負債與中性狀態一律不用（狀態燈用 `--ok`）。
- **費用不在前端算**。交易、換匯、還款的試算都打後端 preview，共用 `components/modals/usePreview.ts`（依 body 快取、換條件就中止舊請求、失敗要講出來）。
- **資料還沒回來 ≠ 0。** 流水帳沒載入或讀取失敗時顯示「—」或錯誤訊息，不要讓 selector 把 `null` 當空陣列算出 0 或「沒有紀錄」（`hooks/ledgerStatus.ts`）。snapshot 還沒回來時也一樣：殼層的檔數／帳戶數寫「—」、不說「未安裝 SDK」、不給記帳入口（`canEdit` 在沒有 snapshot 時是 false）；沒有任何一檔有報價時「今日」是「—」（`selectors/holdings.dayPlKnown`）。
- **流水帳的提示與讀取錯誤走 `components/wb/LedgerNotices`**：錯誤合成一行並寫出帳名（`ledgerErrors`、`LEDGER_LABELS`）、旁邊一顆「重試」；提示 8 秒後自己消失、離開那一頁就清掉。重抓失敗時保留上一份資料，後端回來（snapshot 又拉得到）時讀取失敗的帳自動重抓。
- **輪詢不能蓋掉寫入**：寫入端點回來的 snapshot 走 `apply`（會記一筆），輪詢在那之前發出的回應丟掉不套。讀取類請求有逾時（`api.READ_TIMEOUT_MS`），AI／券商登入／同步不套。
- **斷點 720px**（`hooks/useMediaQuery.MOBILE_QUERY`）。桌機殼 `min-width: 1320px`，更窄時外層橫捲、不壓縮欄位；Tauri 預設視窗 1440×900。

### 檔案怎麼分

```
App.tsx                    外殼：snapshot 輪詢、流水帳載入、橫幅、殼層（窄軌／清單／手機 hero）、modal 掛載
nav.ts                     群組 × 子分頁（桌機、手機兩份清單）、View、ledgerNeeds
pages/routes.tsx           群組 → pages/{overview,invest,funds,flow}/routes.tsx
pages/{group}/routes.tsx   該群組各子分頁的畫面，和手機 hero「⋯」選單
pages/{group}/*.tsx        桌機畫面；手機畫面在 pages/mobile/
pages/types.ts             Pending（modal 聯集）、PageProps、ScreenProps、Ledgers
selectors/*.ts             純函式：從 snapshot／流水帳算出畫面要的數字（都有單元測試）
components/shell/          窄軌、第二層清單、情境側欄、手機 hero／tab bar、提示
components/wb/             畫面零件（WbHero、Segmented、MoreMenu、Stepper、Table、Badge、Switch、TargetsSplit…）
components/form/           表單零件（Field、Text/Number/Select/Textarea、Chips、FormSegmented、Tabs、SummaryBlock、Disclosure）
components/record/         記一筆（交易／消費兩個分頁）
components/settings/       設定主畫面與子頁（券商連線、更新與背景、雲端同步、資料匯出）
components/Modal.tsx       modal 外殼；≤720px 自動變底部彈出（拖曳關閉、鍵盤、安全區）
components/ModalHost.tsx   所有 modal 的掛載點
hooks/useLedger.ts         流水帳共用的載入
```

判斷一個東西該住哪裡：**加一個新子分頁時要不要動到它**。要動的留在 `App.tsx` / `nav.ts`，不用動的進 `pages/{group}/`。畫面上的數字先寫成 `selectors/` 的純函式再接元件，不要在元件裡算。

容易踩到的點：

- **`Pending` 是聯集，不是一堆 `showXxx` 布林。** 同時開兩個 modal 是不存在的狀態，用布林表達會讓那個不可能的狀態變成可能，然後要靠紀律維持。
- **modal 集中在 `ModalHost`**，不散在各頁 —— 很多是跨頁開的。「記一筆」是 `{ kind: 'record', tab, preset }`，所有入口（窄軌 ＋、FAB、個股明細的加碼／賣出、帳戶頁、收支頁）都帶 preset 開同一個。
- **跨子分頁要記住的狀態**（持股排序、資金群組選中的帳戶）放 `App.tsx`，經 `ScreenProps` 傳下去；只屬於某個畫面、但切子分頁回來要保留的（走勢區間、收支月份）放模組層級的小 store（`pages/overview/useTrend.ts`、`state/flowMonth.ts`）。兩者都不進 localStorage，重開 App 回預設是刻意的。
- **流水帳按需載入**：`nav.ledgerNeeds(view, modalKind)` ＝ 子分頁要的 ∪ 群組側欄要的 ∪ 開著的 modal 要的。樂觀鎖衝突時重載的也是這一份，所以不會有一本漏掉。
- **關閉 modal 後焦點要回到開它的按鈕**（`hooks/useReturnFocus.ts`；一個 modal 接著開另一個時，要回到最早那一顆）。

`useLedger` 的 `active` 參數是布林而不是 `page === 'trades'` —— 「還要等 snapshot 回來」這個條件留在呼叫端，這個 hook 不需要知道有分頁這回事。

### 版面

桌機是三欄：58px 窄軌（四個群組、記一筆，底部是立即更新／設定）、236px 第二層清單（群組名與總額＋隱藏總資產的眼睛、子分頁與筆數、隨群組變的情境側欄、最底下是連線燈＋行情來源）、內容區。四個群組：總覽（全部／淨值走勢／持股／目標偏離／現金流／AI 健檢）、投資（持股／交易紀錄／目標配置／股息）、資金（帳戶／負債／還款紀錄；還款紀錄只有桌機，手機在負債頁下半）、收支（流水／固定收支）。

手機是 hero ＋ 子頁 segmented ＋ 底部 4 tab ＋ 中央 FAB（記一筆），子頁清單跟桌機不同（總覽是今天／結構／走勢／AI，收支多一個分類）；換斷點時 `nav.normalizeView` 對到另一份清單，但不改使用者選的位置。modal 在手機全部是底部彈出。

動畫時間都在 `motion.ts`：分頁切換是 140ms 淡入（不縮放、不等舊頁退場），modal 打開用彈簧、關閉用 160ms 補間（Radix 在關閉動畫期間會擋住頁面點擊，太長會讓人以為當掉）。`prefers-reduced-motion` 時第一格就在終點。

---

## 後端慣例

### 檔案怎麼分

```
main.py       只建 app、掛 middleware、include router。不放任何端點
dev_reload.py `MYWALLET_RELOAD=1` 的重載 supervisor（取代 uvicorn 在 Windows 上會卡死的 Ctrl+C 重啟）
runtime.py    CFG / HUB / AGENT、雲端 proxy、snapshot() 組裝、券商登入
routers/      端點：system / providers / stocks / cash / debt / ledger
jobs.py       執行從雲端領回來的指令（券商邊界的內側）
local_guard.py  本機 API 門禁（來源檢查＋啟動權杖），main.py 掛成 middleware
redact.py     往外送之前遮掉身分證字號與金鑰
```

**router 一律用 `runtime.xxx()` 屬性存取，不要 `from runtime import xxx`。** `CFG` 會被 `reload_config()` 重新綁定，`from` 綁的是 import 當下那個物件 —— 症狀是改了設定之後**部分**端點行為沒變。走屬性存取就沒有這個問題，測試也只要 patch 一個地方（`test_cloud_proxy.py` 全部 patch 在 `runtime` 上）。

檔名刻意跟 `backend/` 底下的同名模組錯開（`routers/debt.py` 不叫 `liabilities.py`、`routers/ledger.py` 不叫 `trades.py`）。Python 3 的絕對 import 不會搞混，但讀 code 的人會。

五組 CRUD 的「本機 mutate ／ 雲端 proxy」分支抽成兩個 helper，**`cloud.enabled=false` 時回 `None`，呼叫端接著走本機路徑**：

- `runtime.proxy_write()` —— 會改持倉／餘額的寫入。帶 `version` 樂觀鎖，成功後對齊本機快取，回完整 snapshot。
- `runtime.proxy_ledger_delete()` —— 刪流水帳一列。**不 bump version、不改持倉**，所以拉不到快取時可以安全降級成只刪本機那一列。這跟 `proxy_write` 失敗必須整個 502 是不同的處境，**不要合併**。

### 其他

- FastAPI 用 `lifespan` context manager，不要用已棄用的 `on_event`。
- 大部分寫入端點回傳**完整 snapshot**，前端直接 `apply()` 換掉整份狀態，不做局部 patch。
- 錯誤訊息**寫重點就好**。使用者看到的是一行字，不是 traceback。已知的券商錯誤碼要對應成人話（例：元大 `0112` → 「無此權限使用此功能，請向營業員確認 API 是否已開通」）。
- `portfolio.py` 每次存檔前輪替備份到 `data/backups/`（保留 20 份）。
- `history.py` 只在 `activeProvider` 有值時記錄（沒行情時記的是成本價估算，會汙染走勢），超過 2000 行會壓縮。

---

## 踩過的坑

### Python 不會熱重載

**這個坑我犯過一次。** 改完 Python 之後用獨立腳本驗證會載入新程式碼，但**執行中的後端還是舊的**，使用者看到的行為不會變。前端有 Vite HMR，Python 沒有。

現在 debug 建置會帶 `MYWALLET_RELOAD=1`，監看 `backend/*.py` 自動重啟。**驗證後端改動時，要打真實的 API 端點，不要只跑獨立腳本。**

**重載曾經是假的（2026-09-24 修掉）。** 原本用 `uvicorn.run(reload=True)`，它在 Windows 上重啟 worker 是送 `CTRL_C_EVENT` 再無逾時 `join()`。Tauri 用 `CREATE_NO_WINDOW` 起的後端是自己那個隱藏主控台的根行程，Ctrl+C 落在 supervisor 身上、worker 收不到；從 Git Bash 起的話整棵樹還繼承了「忽略 Ctrl+C」旗標。結果 log 印一次 `Reloading...` 之後就永遠卡住，舊 worker 繼續跑舊程式碼。跟 lifespan 的券商登出無關（空的 app 一樣卡）。

現在 reload 模式走 `backend/dev_reload.py`：用 `multiprocessing.Event` 叫 worker 自己設 `should_exit`（正常關閉，含登出），10 秒內沒結束就 `kill()`（不是 `terminate()`：Unix 上 SIGTERM 會被 uvicorn 攔下）。成功會印 `[mywallet] 後端已重新載入（舊 pid → 新 pid）`；**改了 .py 卻沒看到這行，就是沒重載**。印出「強制結束」代表關閉卡住（多半是券商登出），「這些執行緒還在跑」會點名是哪條非 daemon 執行緒。不要改回 `uvicorn.run(reload=True)`；`test_dev_reload.py` 用 `CREATE_NO_WINDOW` 起真的行程擋著。release 建置不經過 `dev_reload.py`。

### 孤兒後端佔住 port

uvicorn 重載模式會 fork 子行程。只 kill 父行程會留下孤兒佔著 8756，下次開 App 就印「port 8756 已在使用中，沿用現有後端」而跑到舊程式碼。`lib.rs` 的 `kill_tree()` 用 `taskkill /T` 收拾整棵行程樹。

沿用現有後端時，殼會從資料目錄的 `backend.token` 讀回那個後端的啟動權杖。讀不到或不符的症狀是每個請求都 403「啟動權杖不符」—— 關掉佔用者重開（`npm run app:fresh`）。

### 資料目錄在 Application Support（`MYWALLET_DATA_DIR`）

打包後 `backend/` 在 `.app` bundle 裡是唯讀的。Tauri spawn 後端時會設
`MYWALLET_DATA_DIR` 到 `app_data_dir()`（macOS：`~/Library/Application Support/com.geai.mywallet/`，
Windows：`%APPDATA%/com.geai.mywallet/`）。`portfolio.json`、各 JSONL、`config.ini` 都寫這裡。
未設定時（`start-backend` / 測試）沿用 `backend/data/` 與 `backend/config.ini`。
首次啟用會把舊 `backend/data/` 與 `config.ini` **複製**過去，舊的保留不刪。

`locate_backend()` 仍把 `CARGO_MANIFEST_DIR` 排在 `resource_dir()` 前面 —— 現在理由是
開發時要跑原始碼（熱重載監看的也是這份），不是怕資料寫進 target（資料已外移）。

### Rust 找不到 Python

pyenv / conda 裝的是 `.bat` / `.cmd` shim，Rust 的 `Command`（CreateProcess）只認 `.exe`。解法是透過 shell 執行 `python -c "import sys;print(sys.executable)"` 解析出真正路徑，Windows 上要用 `CommandExt::raw_arg`（不然 Rust 加的引號會讓 `cmd` 解析錯誤）。另有 `scan_common_python_paths()` 掃常見位置，以及 `MYWALLET_PYTHON` 覆寫。

### 別讓 `HUB.status()` 蓋掉登入訊息

```python
return {**HUB.status(), "ok": ok, "message": msg}   # 對
return {"ok": ok, "message": msg, **HUB.status()}   # 錯，message 會被 hub 的摘要蓋掉
```

### shioaji 的 `Contracts` 陷阱

`api.Contracts` 會噴 DeprecationWarning，但**不要**改成 `api.contracts` —— 那是 `ContractsApi`，只有 `get()` 且回傳沒有 `name` / `exchange` 的 `BaseContract`，會炸 `AttributeError: 'ContractsApi' object has no attribute 'Stocks'`。正確做法是照舊用 `api.Contracts.Stocks[symbol]`（見 `sinopac_client.py`），需要壓警告時包 `warnings.catch_warnings()` + `simplefilter("ignore", DeprecationWarning)`（`tools/sinopac_api_test.py` 就是這樣做）。

另外商品檔是**背景下載**的，登入後要等 `Contracts.Stocks.get("2330")` 有值才能查報價，`_wait_contracts_locked()` 在做這件事。

### 永豐帳務需要交易權限

`snapshots` 之外的帳務 API 鎖在 `signed=True`，而 `signed` 只能靠模擬下單測試觸發，所以 API Key **必須有「交易」權限**，即使完全不下單。不想開的話永豐就只當行情備援。

### `.dockerignore` 的樣式不會遞迴

**這個坑我踩過一次。** Docker 的忽略樣式跟 `.gitignore` 語意不同：`.venv/` 只擋 build context **根目錄那一層**，要 `**/.venv/` 才擋得到 `cloud/.venv`。第一版照 `.gitignore` 的直覺寫，`cloud/.venv` 的 68.8MB 整包進了 context，而且 `*.pfx` / `*.p12` 同樣只擋得到根目錄 —— 「機密掃描沒掃到東西」只是因為 repo 裡剛好沒有憑證檔，規則其實是壞的。

`cloud/Dockerfile` 的 build context 是 **repo 根目錄**（要 COPY `backend/` 的共用模組：`portfolio.py` / `fees.py` / `brokers.py` / `trade_logic.py`），所以部署指令是在 repo 根跑 `fly deploy --config cloud/fly.toml .`。**`.gitignore` 擋不住 Docker**，機密全靠那份 `.dockerignore`。加規則一律用 `**/` 開頭，而且要用量的驗證，不要用讀的：

```bash
docker build --no-cache --progress=plain \
  -f <(printf 'FROM alpine:3\nCOPY . /ctx\nRUN du -sh /ctx') .
```

正常是 2.5MB 左右（`scripts/check-build-context.sh` 的上限是 4MB）。e2e、`src-tauri/`、單元測試都不進 context。

### NODE_ENV=production 會吃掉 devDependencies

機器層級的 `NODE_ENV=production` 讓 `npm install` 略過 devDependencies，tauri CLI / vite / typescript 全沒了。根目錄 `.npmrc` 寫 `include=dev` 蓋掉，**不要刪**。

### 永豐的 ex_dividends 是累計數，日期是買進日

**做股利功能前一定要先知道這件事。** `list_position_detail` 的每筆明細都有 `ex_dividends`，看起來像配息紀錄，其實是**這批持股至今的累計除息**；而同一列的 `date` 是**買進日期**，不是除息日。

拿它去畫「配息月份分佈」的話，畫出來的其實是買進月份分佈；年度彙總也會把多年份的股利全算進買進那一年。**這個坑我踩過一次**，做出來的圖表看起來很正常，數字卻是錯的。

正確做法是把這種列標成「累計、無日期」，不要塞進任何年度或月份，只計入個股彙總與總計 —— 硬湊一個「未知」分組只會產生一根沒有標籤的柱子，還讓人以為那是某段真實期間。

順帶一提，這也表示**已賣出部位的股利查不到**（明細掛在現有持股上）。這是資料來源的限制，不是程式的問題，UI 上要講出來。

`positions()` 目前只取了 `ex_dividends` 一個欄位，但那包明細其實還有 `date`（買進日）／`price`／`quantity`／`fee`／`pnl` —— 要做交易紀錄回填的話，資料就在那裡。

### 永豐流量限制

`snapshots` 是請求式查詢且有每日上限，官方不建議高頻輪詢。走永豐時最短間隔夾在 15 秒，且所有持股併成單一請求。不要為了「即時」把間隔調小。

---

## 驗證這個 App 的畫面

`npm run app` 之後可以用截圖確認版面。這台機器上有兩個已知問題：

1. **管理員權限的視窗（如 Administrator PowerShell）會遮住 App 且無法控制** —— Windows UIPI 阻擋較低權限行程的輸入。把 App 視窗移到沒被遮住的位置，或請使用者自己關掉。
2. **滑鼠座標對映有偏移**，點擊會落在別的地方。需要驗證互動狀態（展開、hover）時，改用「暫時把預設值或 CSS 改成常駐」的方式取得確定的畫面，**確認完務必還原**。

移動視窗可以用 PowerShell 的 `SetWindowPos`（`HWND_TOPMOST = -1`，還原用 `-2`）。這只是驗證手段，收工前要把視窗放回主螢幕、取消 topmost。

注意：誤觸導覽或設定會改掉使用者記在 `localStorage` 的位置（`mywallet.view`）、密度、主題與漲跌色偏好。不影響資料，但發生了要告知。

---

## 還沒做的事

- **已實現損益與股利**：做過一版又整個拿掉了（2026/07）。拿掉的原因不是程式有問題，是**資料撐不起一個分頁** —— 富邦沒有股利 API，永豐只給累計數且沒有除息日（見上面那個坑），實際跑出來只有 3 檔、一個沒有時間軸的總額，畫面上大半篇幅在解釋數字為什麼不完整。
  要重做的話，先確認資料源夠不夠：永豐是 `list_profit_loss`；股利則需要另尋來源。
- **交割款提醒**：永豐有 `query_settlement`，做成 T+2 應收付提醒。
- **交易紀錄的自動回填**：手動輸入那一半已經做了（見上面的「交易紀錄」）。缺的是資料來源 —— 永豐的 `list_position_detail` **已經**回傳每批的買進日期、成交價與費用，只是 `positions()` 目前只取了 `ex_dividends`。做成「列出來讓使用者勾選匯入」就能省掉大部分手動輸入，但只涵蓋得到現有持股。
  另外，有了買進日期才算得出持有天數與年化報酬，目前 `Lot` 上還是沒有日期欄位（紀錄有，持倉沒有）。
- **WebSocket 推播**：`fubon_client.py` 保留了 `sdk.marketdata.websocket_client.stock`，可改寫成訂閱式取代輪詢。
- **報酬率（XIRR / 年化）**：`trades.jsonl` 有現金流時間軸、`history.jsonl` 有淨值序列，材料夠。但**前置是交易回填與 `Lot.date`** —— 沒有完整的買進時間軸，算出來的數字會騙人。要做的話開 `return_logic.py`（純函式），**不要**塞進 `compute()`（那個檔案要複製進雲端容器，依賴必須單向）。
- **現金流預測**：負債已經有 `monthlyPayment` / `dueDay` / `termMonths`，可以畫未來 12 個月的還款負擔曲線疊上現金餘額。純前端計算，`loanMath.ts` 的攤還互推可以複用。
- **409 樂觀鎖的實地體驗**：程式面處理好了，但沒驗過「桌面版與瀏覽器同時改同一筆」時使用者實際看到什麼。值得花半小時手動製造一次衝突。
- **券商層契約測試**：永豐 client 的 `positions()` / `bank_balance()` / `quote()` 與富邦 `quote()` 回傳形狀沒有統一斷言。用假資料寫一組形狀測試就好，不需要連券商。
