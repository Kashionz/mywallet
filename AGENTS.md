# AGENTS.md

單人自用的資產配置 App：Tauri（`src-tauri/`）spawn Python FastAPI 後端（`backend/`，127.0.0.1:8756），React 前端（`src/`）只走後端 REST；`cloud/` 是另一個已上線的 FastAPI + Postgres 服務（Mac 自架、OrbStack + Tailscale），同一份前端也被打包進它的容器。使用說明在 `README.md`。程式註解、UI 文案、文件用繁體中文；commit 訊息用英文 `type(scope): ...`。

## 指令

```bash
npm run typecheck                 # tsc，含 e2e/
npm run test:run                  # vitest
E2E_PORT=1437 npx playwright test # e2e；一律指定 port，1420 常被正在跑的 App 佔著
npm run app:fresh                 # 桌面版（先收掉舊實例；撞到 port 被佔用就用這個）
cd backend && python -m unittest discover -p "test_*.py"
cd backend && python tools/verify_endpoints.py      # 真的起服務打 HTTP，沙盒設定
cd cloud && .venv/Scripts/python -m unittest test_auth test_agent_auth test_snapshot test_import test_trades test_writes test_liabilities test_jobs test_body_limit test_expenses test_incomes test_recurring_expenses test_rewards test_ai_analysis test_bot_store test_bot_tools_ledger test_bot_tools_portfolio test_bot_app
./scripts/check-build-context.sh  # Docker build context 的體積與機密
```

- 雲端測試要用 `cloud/.venv` 的 Python（全域沒有 fastapi），且不能用 `discover`：`test_ai_analysis` 與 `backend/` 同名會衝突。用 SQLite，不需要 Postgres。
- CI（`.github/workflows/ci.yml`）的 backend／cloud job 是**明列測試模組**的。新增 `test_*.py` 要把它加進對應清單，否則 CI 不會跑。
- CI 裝的是 `backend/requirements-test.txt`（不含券商 SDK，SDK import 都是 guarded）。加非 SDK 相依時 `requirements.txt` 與 `requirements-test.txt` 都要補。
- 不要刪根目錄 `.npmrc` 的 `include=dev`：這台機器設了 `NODE_ENV=production`，會讓 npm 略過 devDependencies。

## 驗證要求

- 改 `src/`：typecheck ＋ vitest ＋ e2e。
- 改 `backend/`：Python 單元測試；改 `routers/` 或 `runtime.py` 另跑 `tools/verify_endpoints.py`。
- 改 `cloud/` 或共用模組（見下）：兩套 Python 測試都跑。
- **獨立腳本驗證不代表執行中的後端已換新**：驗證後端行為要打執行中後端的真實端點。`npm run app` 的 debug 建置會用 `backend/dev_reload.py` 自動重啟，log 沒出現「後端已重新載入」就是沒重載。不要改回 `uvicorn.run(reload=True)`（Windows 上會卡死）。
- e2e 不碰真後端：`e2e/fixtures/mock-api.ts` 攔截所有 `/api/**`，數字由 `e2e/fixtures/backend-logic.ts` 逐行移植後端公式算出。改了 `fees.py`／`portfolio.py`／`*_logic.py` 的公式，要同步改這份移植（檔頭列了對照表），否則 e2e 會用舊公式綠燈。

## 絕對不能違反

1. **不下單。** 不新增任何下單／改單／刪單路徑，模擬模式也不行。`trades.py` 是記帳，UI 用「記錄」不用「賣出」。`backend/tools/sinopac_api_test.py --order` 只給使用者自己在終端機執行，不要代跑。
2. **機密不進版控、不進映像。** `backend/config.ini`、`backend/data/`、`backend/log/`、`*.log` 含身分證字號、密碼、token。不要放寬 `.gitignore`／`.dockerignore`；`.dockerignore` 規則一律用 `**/` 開頭（Docker 樣式不遞迴）。文件與測試用佔位字串。
3. **不拿使用者帳號試錯。** 券商與銀行會鎖帳號：登入被拒不重送、不自動按「重複登入／新裝置確認」、不自動重登、不盲試版本號。富邦 `.pfx` 密碼用 `cryptography` 的 `pkcs12.load_key_and_certificates` 在本機驗，不要拿去登入。
4. **同步只動該券商的 lot。** `sync.py` 只比對、替換 `lot.broker` 等於該券商的 lot；未標記券商的 lot 一律 `untagged` 不動。移除走獨立的 `remove_symbols`，不跟 `symbols` 共用；雲端指令佇列（`cloud/app/job_store.py`、`backend/jobs.py`）永遠沒有移除持倉的欄位。
5. **券商連線只從本機發出。** `cloud/requirements.txt` 不得出現 `fubon_neo`／`shioaji`／`pythonnet`；雲端 `brokerActions` 永遠是 false。
6. **本機 API 門禁不放寬**（`backend/local_guard.py`）：不要把 CORS 改成 `*`、不要新增豁免路徑（只有 `/api/health`）。前端來源改了要同步加進 `ALLOWED_ORIGINS`。`X-MyWallet-Token` 只送本機，不送雲端。`/api/status` 不回帳號、憑證路徑、金鑰原值（`redact.py`）。
7. **外部來源查詢失敗要報錯，不能回 0**（`CashSourceError`／`TdccError`／`BankUserError`）。錯誤頁當成餘額 0 寫進去，資產會憑空少一截。

## 架構不變條件

- **共用模組**：`cloud/Dockerfile` 把 `backend/` 的 `portfolio.py fees.py brokers.py trade_logic.py fx_logic.py liability_logic.py dividend_logic.py expense_logic.py income_logic.py recurring_expense_logic.py ai_analysis.py remote_sync_contract.py` COPY 進容器，所以只能 import `cloud/test_snapshot.py` `SharedModuleTest.ALLOWED` 裡的模組（本機全綠、容器啟動才炸的那種錯）。新增共用檔要同時改 Dockerfile 的 COPY、該白名單、`scripts/check-build-context.sh`。`portfolio.py` 不 import `trade_logic`／`liability_logic`：待繳、記帳掛在 snapshot 層，不進 `compute()`。
- **雲端 SoT**：`config.ini` `[cloud] enabled = true` 時 Postgres 是唯一真實來源，本機 JSON 只是快取；寫入先打雲端、帶 `version` 樂觀鎖，409 時不改本地。本機路徑的改持倉一律經 `portfolio.mutate()`。改雲端資料流、agent 同步、遠端寫入前先讀 `cloud/README.md` 與 `docs/selfhost-macos.md`。
- **Schema 漂移**：雲端與本機分開部署，舊雲端會以 200 靜默丟掉新欄位。雲端多了欄位或端點就把 `cloud/app/schema.py` 的 `SCHEMA_VERSION` +1；`backend/cloud_agent.py` 的 `REQUIRED_CLOUD_SCHEMA` 只在「少了會安靜掉資料」時才跟上。
- **history 欄位**要同步四處：`backend/history.py` `FIELDS`、`cloud/app/agent_store.py` `HISTORY_FIELDS`、`cloud/app/models.py` `HistoryPoint`、`cloud/app/db.py` `_ADDED_COLUMNS`（`create_all` 不會 ALTER 既有表）。舊資料缺值是 `null`，不是 0。
- **現金來源與券商庫存是兩件事**：`runtime.CASH_SOURCES` 不能併進 `ACCOUNT_PROVIDERS`／`brokers.API_PROVIDERS`（雲端 job_store 用後者判斷哪些券商可遠端觸發庫存同步）。
- **流水帳**（交易、還款、換匯）：刪除紀錄不還原持倉／現金；還款、換匯與交易在後端皆支援編輯（反轉舊影響後套用新值；前端目前開放還款與換匯編輯，交易編輯 UI 刻意未開放）。`lot.cost` 存不含手續費的成交價；賣出必須指定 lot。
- **收支與固定收支（收入／支出）**：獨立於現金與淨值，確認入帳／支付不調整 `cash.amount` 或 `portfolio.version`，多幣別不隱含換算；修改每月規則只影響未處理期別，不回寫已發生的歷史快照（`Occurrence`）；已有處理紀錄的規則只能停用（archive），不可實體刪除。
- router 用 `runtime.xxx` 屬性存取，不要 `from runtime import xxx`（`CFG` 會被 `reload_config()` 重新綁定）。`runtime.proxy_write()` 與 `proxy_ledger_delete()` 處境不同，不要合併。

## 前端慣例（工具沒擋的）

- 費用、試算不在前端算：打後端 preview（`src/components/modals/usePreview.ts`）。格式化一律用 `src/format.ts`，不在元件裡 `toFixed`。
- 資料還沒回來 ≠ 0：未載入或讀取失敗顯示「—」或錯誤，不讓 selector 把 `null` 當空陣列。
- `--up`／`--down` 只給價格漲跌、損益與買賣別；負債、金流、中性狀態不用。主題不改這兩個變數。
- Radix 用 sub-path namespace import（`import * as Dialog from 'radix-ui/dialog'`）。圖示用 inline SVG；圖表手寫 SVG／CSS，不裝圖表套件。
- 畫面數字先寫成 `src/selectors/` 的純函式（有單元測試）；modal 狀態用 `src/pages/types.ts` 的 `Pending` 聯集、集中在 `src/components/ModalHost.tsx`。

## 參考文件

- 正式服務部署與跨裝置遠端同步：先讀 `docs/selfhost-macos.md`；目前是 Mac 的 `~/mywallet-home`，私人網址見那台 Mac 上 `cloud/selfhost/.env` 的 `BASE_URL`。更新前備份，再重建 App 容器，保留私有設定與資料庫。部署是對外動作，需使用者授權。
- 雲端服務與對外 bot API（`cloud/app/bot_*.py`、Compose 的 `bot` 服務）：動之前先讀 `cloud/README.md` 與 `docs/bot-api-design.md`（工具、權限與錯誤碼的規則）。公網入口只能指到 bot 的連接埠（8443 → 18757），主服務（443 → 18756）不得 Funnel；bot 工具只做記帳。
- 現金／銀行／集保同步：動 `cash_sync_logic.py`、`source_links.py`、`routers/cashsync.py`、`tdcc*.py`、`esun*.py`、`cathay*.py`、`bank_*.py` 前先讀 `docs/bank-sync.md`。
- iOS 建置與個人佈建：`docs/ios-build.md`。
- 設計決策與踩過的坑的完整紀錄在 git 歷史的 `CLAUDE.md`（`git show d8b2136:CLAUDE.md`）。
