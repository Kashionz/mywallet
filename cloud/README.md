# MyWallet 雲端服務與對外 Bot API 指南

`cloud/` 是獨立的 FastAPI + PostgreSQL 雲端同步服務，讓你能從另一台電腦或手機查看與管理資產配置。同一份 React 前端在映像建置時直接打包進容器。

- **macOS 家用主機自架、備份還原、遠端同步與 Bot 上線 SOP**：請見 [`docs/selfhost-macos.md`](../docs/selfhost-macos.md)
- **對外 Bot API 的規則（工具、權限、OAuth、錯誤碼、呼叫 log）**：請見 [`docs/bot-api-design.md`](../docs/bot-api-design.md)
- **銀行與集保同步設計**：請見 [`docs/bank-sync.md`](../docs/bank-sync.md)
- **iOS 建置指南**：請見 [`docs/ios-build.md`](../docs/ios-build.md)

> **核心安全邊界：這個服務不碰券商，也不存任何憑證。**
> `cloud/requirements.txt` 裡永遠不會出現任何券商 SDK —— 券商、幣安、銀行與集保連線只能從持有憑證的那台本機電腦發出。

---

## 一、架構與資料切分

```text
┌────────────────┐         ┌──────────────────────┐         ┌────────────────────┐
│  遠端瀏覽器     │  HTTPS  │   雲端服務            │  HTTPS  │  這台電腦的 App     │
│  / 原生遠端殼   │────────▶│   FastAPI + Postgres │◀────────│                    │
│  Google 登入   │  session│   家用 Mac（自架）   │  agent  │  Tauri + 本機後端   │
│  看／編輯      │         │                      │  token  │  唯一持有憑證       │
└────────────────┘         └──────────────────────┘         └─────────┬──────────┘
                                    ▲                                  │
                                    │ 指令佇列 (Job Queue)             ▼
                                    └──────────────────────────  券商／銀行／集保
```

### 1.1 什麼上雲、什麼絕不上雲

| 類別 | 包含項目 | 說明 |
|---|---|---|
| **會上雲（SoT）** | 持股與批次（含 `lot.broker` 標記）、現金帳戶、負債、目標比例、淨值歷史（`history`）、各類流水帳（交易、股息、換匯、還款、收支、固定收支）、AI 健檢輸出紀錄 | 當 `[cloud] enabled = true` 時，PostgreSQL 是這些資料的**唯一真實來源（SoT）**，本機 JSON 轉為每 30 秒拉取的唯讀快取。 |
| **絕不上雲** | `config.ini`（身分證字號、密碼、永豐／幣安 API Key）、富邦 `.pfx` 憑證檔、`backend/log/`、`source_links.json`、DPAPI／鑰匙圈機密 | 永遠留在 Windows 本機；雲端同步白名單與 `.dockerignore` 雙重排除。 |

### 1.2 樂觀鎖、離線行為與 Schema 版本協商

- **樂觀鎖（Optimistic Locking）**：所有持倉與現金寫入必帶 `version`，版本不符一律回傳 **409 Conflict**（中文錯誤說明），前端提示重新整理，**絕不自動合併或靜默覆蓋**。
- **離線與斷點行為**：
  - **雲端連不上時**：本機 App 以本地 JSON 快取唯讀顯示並跳橫幅提示；券商即時報價照常運作。
  - **Windows 本機未開機時**：遠端網頁與手機仍可正常讀寫記帳，但遠端同步指令會排隊等待；沒開機的日子不會有淨值歷史點，走勢圖自然斷開，**不補值、不內插**。
  - **退回純本機模式**：將本機 `config.ini` 設為 `[cloud] enabled = false` 並執行 `npm run app:fresh`，本機 JSON 立即恢復為真實來源。
- **Schema 版本協商（`app/schema.py`）**：雲端在每個 agent 端點與 `/api/health` 回報 `schemaVersion`，本機比對 `cloud_agent.REQUIRED_CLOUD_SCHEMA`，若雲端落後會在 UI 頂部顯示紅色橫幅提醒更新服務，防止舊版雲端靜默丟失新欄位。

```bash
curl https://<服務網址>/api/health     # {"ok":true,...,"schemaVersion":N}
```

---

## 二、Google OAuth 用戶端設定

到 [Google Cloud Console](https://console.cloud.google.com/apis/credentials) 建立專案，選擇「建立憑證 → OAuth 用戶端 ID → 網頁應用程式」：

| 欄位 | 設定值 |
|---|---|
| **已授權的 JavaScript 來源** | `https://<服務網址>` |
| **已授權的重新導向 URI（網頁）** | `https://<服務網址>/auth/callback` |
| **已授權的重新導向 URI（原生 App）** | `https://<服務網址>/auth/mobile/callback` |

- 第二條 URI 供 iOS 與 Mac 遠端原生 App 的 mobile OAuth 使用（系統瀏覽器完成驗證後產生 2 分鐘有效的一次性登入碼，透過 deep link `mywallet://auth/callback` 與 PKCE S256 兌換 bearer）。URI 必須與 `BASE_URL` 完全一致。
- OAuth 同意畫面設為「外部」，**發布狀態留在「測試中」**，並將自己的 Google 帳號加入測試使用者（與後端 `ALLOWED_EMAIL` 白名單形成雙重防護）。

---

## 三、環境變數與 Agent Token

自架主機的環境變數放在 `cloud/selfhost/.env`（由 `scripts/selfhost.py init` 建立，權限 `0600`），本機開發放在 `cloud/.env`。

**缺少任何一項必要變數，服務會直接拒絕啟動**（避免少設 `SESSION_SECRET` 或 `AGENT_TOKEN_HASH` 導致半殘運行）：

| 變數名稱 | 必要性 | 用途說明 |
|---|---|---|
| `DATABASE_URL` | 必要 | PostgreSQL 連線字串（自架時由 Compose 自動組合） |
| `SESSION_SECRET` | 必要 | Session Cookie 的簽章金鑰 |
| `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` | 必要 | Google OAuth 憑證 |
| `ALLOWED_EMAIL` | 必要 | 單一帳號白名單，只有這個 Email 能登入（建立使用者前即攔截） |
| `AGENT_TOKEN_HASH` | 必要 | 本機 `agent_token` 的 SHA-256 雜湊（**雲端只存雜湊，不存明文**） |
| `BASE_URL` | 必要 | 對外 HTTPS 網址，用於 OAuth 導回與 CORS 單一來源白名單 |
| `OPENAI_API_KEY` / `OPENAI_MODEL` | 選用 | AI 財務健檢金鑰（僅留在雲端後端，未設定時僅停用 AI 健檢按鈕） |
| `BOT_BASE_URL` / `BOT_OAUTH_REDIRECT_HOSTS` | 選用 | 對外記帳 Bot API 的 OAuth 設定（見第六節） |

### 產生 Agent Token

本機 Agent 用此 Token 推送行情與領取遠端同步指令。請在終端機執行一次，將明文與雜湊分別貼入本機與雲端設定：

```bash
python -c "import secrets,hashlib;t=secrets.token_urlsafe(32);print('明文 (貼入本機 config.ini):',t);print('雜湊 (貼入雲端 AGENT_TOKEN_HASH):',hashlib.sha256(t.encode()).hexdigest())"
```

---

## 四、建置、部署與本機開發

### 4.1 容器建置與部署

Docker build context 是 **repo 根目錄**（而非 `cloud/`）：`cloud/Dockerfile` 會將 `backend/` 底下的純函式計算模組（`portfolio.py`、`fees.py`、`brokers.py`、`*_logic.py`）`COPY` 進容器，並在容器內建置 React 前端，確保雲端與本機共用同一份計算邏輯。

建置前請先執行檢查腳本（驗證 build context 體積上限、確保無任何機密或 `.pfx` 混入、確認共用模組齊全）：

```bash
./scripts/check-build-context.sh
```

在自架主機上執行備份與部署（完整流程見 [`docs/selfhost-macos.md`](../docs/selfhost-macos.md)）：

```bash
python3 scripts/selfhost.py backup
python3 scripts/selfhost.py up        # 重建並啟動 app 與 bot，保留 PostgreSQL volume
```

### 4.2 雲端服務本機開發與測試

```bash
cd cloud
python -m venv .venv && .venv/Scripts/activate     # Windows（macOS/Linux 用 source .venv/bin/activate）
pip install -r requirements-dev.txt                # 含測試用的 aiosqlite
cp .env.example .env                               # 填入測試值並設 DEV=true（放寬 http://127.0.0.1 Cookie Secure 旗標）
uvicorn app.main:app --reload --port 8080
```

執行雲端單元測試（使用 SQLite 記憶體資料庫，無需安裝 PostgreSQL；**注意須明列模組，不可用 `discover`** 以免與 `backend/test_ai_analysis.py` 衝突）：

```bash
cd cloud && .venv/Scripts/python -m unittest test_auth test_agent_auth test_snapshot test_import test_trades test_writes test_liabilities test_jobs test_body_limit test_expenses test_incomes test_recurring_expenses test_rewards test_ai_analysis test_bot_store test_bot_tools_ledger test_bot_tools_portfolio test_bot_app
```

> **資料庫 Schema 修改注意**：雲端啟動時透過 SQLAlchemy `create_all` 建表，但 **`create_all` 不會 ALTER 既有資料表**。若在 `cloud/app/models.py` 新增欄位，必須同步在 `cloud/app/db.py` 的 `_ADDED_COLUMNS` 補上對應定義，否則正式環境的 PostgreSQL 會拋出 `UndefinedColumn`。

---

## 五、端點認證與遠端指令佇列（Job Queue）

### 5.1 三套憑證隔離

系統共有三套憑證，**彼此嚴格隔離、互不相通**（由 `CredentialIsolationTest` 驗證）：
1. **使用者憑證**：瀏覽器走 `HttpOnly` Session Cookie；原生 App 走 `/auth/mobile/*` PKCE 兌換 Bearer Token。
2. **本機 Agent 憑證**：`/api/agent/*` 只認 `Authorization: Bearer <agent_token>`（本機開啟 `cloud.enabled=true` 時亦以此 Token 呼叫寫入 API）。
3. **外部 Bot 憑證**：`mwb_` 開頭的專用 Token，只能存取獨立的 `bot_app`（見第六節），打主服務 `/api/*` 一律回 `401`。

### 5.2 遠端同步指令佇列規則

遠端裝置無法直接連券商或銀行，點擊同步時會透過 `/api/jobs` 建立指令：
1. 遠端送出 `POST /api/jobs`（如 `quotes.refresh`、`sync.plan`、`cash.plan`）取得 Job ID。
2. Windows 本機 Agent 每 30 秒呼叫 `POST /api/agent/jobs/claim`（帶上該本機支援的 `kinds` 清單），領取後以本地憑證執行，再透過 `POST /api/agent/jobs/{id}/result` 回報。
3. **逾時與並行限制**：Job 超過 **10 分鐘**未領取自動標為 `expired`；執行中超過 **3 分鐘**未回報標為 `failed`（逾時不代表未寫入，前端會提示重新讀取確認）。同類型同步指令同時只允許 1 筆未完成，全部未完成指令上限為 5 筆。
4. **無移除持倉路徑**：指令佇列永遠拒絕 `removeSymbols`，移除持倉只能在 Windows 本機操作。

---

## 六、對外記帳 Bot API（`app.bot_app`）

為了讓 Grok 等外部 AI 機器人能直接幫忙記帳，系統提供了一個**完全獨立的 FastAPI 應用程式**（`cloud/app/bot_app.py`，在 Docker Compose 中為獨立的 `bot` 服務，預設綁定 `127.0.0.1:18757`）。

### 6.1 安全邊界與 Dispatcher 規則

- **獨立入口**：這是唯一可透過 Tailscale Funnel（連接埠 `8443`）放上公網的服務。它只有 `/healthz`、`/mcp`（無狀態 JSON-RPC Streamable HTTP）、`/v1/*`（REST 版）與選配的 `/oauth/*`，**沒有網頁前端、沒有 `/api/*`、也沒有拿到 Google OAuth Secret 或 Session Secret**。
- **只做記帳、所有權隔離（`bot_record`）**：沒有下單、沒有移除持倉、不能派發同步 Job、不能改目標配置。**Bot 只能修改或刪除它自己建立的紀錄**（即使遭受 Prompt Injection，損害也僅限於該 Bot 自己記的那幾筆）。
- **寫入限流、冪等與稽核**：
  - 每把 Token 每分鐘最多 **30 次寫入**（超過回 `429 rate_limited`），同一把 Token 的寫入在行程內依序排隊執行。
  - 支援冪等鍵（MCP 傳 `idempotencyKey` 參數、REST 帶 `Idempotency-Key` Header），重送相同鍵直接回傳首次結果，不重複入帳。
  - 每次成功寫入皆記錄於 `bot_action` 稽核表並更新 `last_used_at`。

### 6.2 簽發與管理 Bot Token

Bot Token 不提供任何 HTTP 簽發端點，必須在自架主機上透過 CLI 簽發（資料庫只存 SHA-256，`mwb_` 明文只印出一次）：

```bash
# 簽發一把僅限讀寫收支流水的 Token
docker compose exec app python -m app.bot_tokens issue --label grok --scopes ledger:read,ledger:write

# 列出所有 Token 與最後使用時間
docker compose exec app python -m app.bot_tokens list

# 立即撤銷指定 Token
docker compose exec app python -m app.bot_tokens revoke bot-xxxxxxxx
```

### 6.3 權限 Scope 與可用工具清單

| Scope | 允許的操作範圍 |
|---|---|
| `ledger:read` | 讀取收支流水、分類清單、固定收支規則與待確認期別 |
| `ledger:write` | 新增收支與分類、建立固定收支規則、標記某期已收／已付／略過、刪改自己建立的紀錄 |
| `summary:read` | 讀取淨資產、總資產、總負債與各資產類別佔比（**不含**逐筆持股與帳戶名稱） |
| `portfolio:read` | 讀取持股（含 lot ID）、現金、負債、交易／股息／換匯／還款紀錄，以及執行各項費用試算 |
| `portfolio:write` | 記錄買賣交易（賣出必指定 `lotId`）、股息、換匯、還款；新增持股／現金／負債；刪改自己建立的項目 |

**帳務與收支工具（`bot_tools_ledger.py`）：**
- `list_categories` / `add_category`（不提供刪除分類）
- `list_ledger_entries` / `add_ledger_entry` / `update_ledger_entry` / `delete_ledger_entry`
- `list_recurring` / `create_recurring_rule` / `update_recurring_rule` / `archive_recurring_rule`
- `resolve_recurring_period` / `update_recurring_occurrence` / `delete_recurring_occurrence`
- `get_summary`

**投資組合與流水工具（`bot_tools_portfolio.py`，寫入均須帶 `version`）：**
- `get_portfolio`
- `list_trades` / `list_dividends` / `list_fx_transfers` / `list_repayments`
- `preview_trade` / `preview_dividend` / `preview_fx_transfer` / `preview_repayment`
- `record_trade` / `record_dividend` / `record_fx_transfer` / `record_repayment`
- `delete_trade` / `delete_dividend` / `delete_fx_transfer` / `delete_repayment`（刪除紀錄不還原持倉與現金）
- `add_stock_holding` / `update_stock_holding`（僅能新增或修改批次，不能移除批次或改股票代碼）
- `add_cash_account` / `update_cash_account`
- `add_liability` / `update_liability` / `delete_liability`

### 6.4 選配 OAuth 端點（供 Grok 等連接器使用）

像 `grok.com` 的自訂 MCP 連接器只支援 OAuth 授權碼流程。當 `.env` 設定了 `BOT_BASE_URL` 時，`bot_app` 會啟用 `/oauth/authorize`、`/oauth/token` 與 `/.well-known/*`：
- **不引入第四套憑證**：OAuth 的 `client_id` 即為 Token ID（`bot-xxxxxxxx`），`client_secret` 即為 `mwb_…` 明文，兌換出的 Access Token 就是同一把 `mwb_` Token（撤銷即同步失效）。
- **防任意轉址白名單**：`/oauth/authorize` 僅允許轉址至 `BOT_OAUTH_REDIRECT_HOSTS` 內的主機（預設為 `grok.com,x.ai`，只收 HTTPS），且強制要求 PKCE `S256` 與攜帶 `client_secret`。詳細設定步驟請見 [`docs/selfhost-macos.md`](../docs/selfhost-macos.md) 第 8 節。

---

## 七、資料遷移（本機搬上雲端）

首次將純本機資料匯入新建的雲端服務時，請在**持有 `backend/data/portfolio.json` 的本機電腦**執行：

```bat
cd backend
python tools/cloud_migrate.py --check
python tools/cloud_migrate.py --push
python tools/cloud_migrate.py --check
```

- `--check`：僅比對本機與雲端的持倉／現金／流水帳 ID，不執行寫入。
- `--push`：依 ID 執行 upsert（重跑安全，且帶樂觀鎖 `version`；拒絕匯入 Schema 13 以下的舊雲端）。
- `--push --prune`：額外刪除雲端多出來的持倉與現金列（**不會**刪除交易流水）。

完成後，將本機 `config.ini` 的 `[cloud] enabled` 設為 `true` 並重啟 App 即可。
