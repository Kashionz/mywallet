# 雲端同步與 Google 登入 — 設計文件

狀態：**設計仍有效，已全部上線**（正式服務在家用 Mac，見 `docs/selfhost-macos.md`）　　日期：2026/07/31　　最後更新：2026/10/11

目的是讓使用者能從另一台電腦查看與管理資產配置，同時**券商憑證與密碼永遠不離開現在這台機器**。

上線後追加的兩項（細節在各自的文件與程式）：

- **匯入與行動登入加固（schema 13）**：`/api/agent/import` 必帶剛讀到的 `version`，與一般寫入共用 Portfolio 列鎖，整包成功後遞增一次；遷移工具拒絕將資料匯入 schema 13 以下的雲端。原生 App 的自訂網址只回傳兩分鐘有效的一次性登入碼，App 以本次 PKCE S256 verifier 與 state 經 `/auth/mobile/exchange` 兌換 bearer；驗證失敗、過期、重用都拒絕。JSON 請求在解析前限制為 2 MiB，同時最多處理四份 body，接收期限十五秒；過大的遷移檔須先整理，不能關掉限制。健康檢查只回固定的不可用訊息。
- **遠端同步擴充（schema 14）**：Mac 原生 App 與手機瀏覽器可請 Windows 同步行情、銀行快照與信用卡、集保對帳、幣安及成交紀錄。雲端只搬白名單意圖，不收密碼／OTP；Windows 執行前拉最新 SoT，預覽版本固定到套用。舊 agent 只領原有指令，新增指令需要能力協商且同類不得重送。見 `docs/remote-sync-tools.md`。

---

## 一、目標與非目標

### 目標

1. 用 Google 帳號登入，從任何一台電腦的瀏覽器查看資產配置、持股、現金、走勢。
2. 從遠端新增／修改／刪除持股與現金、調整目標比例。
3. 從遠端「觸發」券商同步，實際執行仍在本機。

### 非目標

- **不下單。** 這條規則不因為上雲而放寬，雲端服務一樣不會有任何下單路徑。
- 不支援多使用者。只有一個 Google 帳號能登入，白名單寫死。
- 不做離線編輯合併。斷線時遠端唯讀（見第六節）。

### 一個無法迴避的限制

> **遠端要跟券商同步時，這台電腦必須開著。**

券商連線只能從持有憑證的機器發出：富邦要 `.pfx`、永豐要 API Key。這些若複製到雲端或另一台電腦，就違反「機密不離開這台」。所以本機是唯一的券商代理人，它沒開機，遠端就只能看到上次同步的結果。

---

## 二、架構

```
┌────────────────┐         ┌──────────────────────┐         ┌────────────────────┐
│  遠端瀏覽器     │  HTTPS  │   雲端服務            │  HTTPS  │  這台電腦的 App     │
│                │────────▶│   FastAPI + Postgres │◀────────│                    │
│  Google 登入   │  session│   家用 Mac（自架）   │  agent  │  Tauri + 本機後端   │
│  看／編輯      │         │                      │  token  │  唯一持有憑證       │
└────────────────┘         └──────────────────────┘         └─────────┬──────────┘
                                    ▲                                  │
                                    │ 指令佇列                          ▼
                                    └──────────────────────────  券商 API
                                                                （永豐／富邦）
```

三個節點的職責：

| 節點 | 負責 | 不負責 |
|---|---|---|
| 雲端服務 | 資料的**唯一真實來源**、認證、指令佇列 | 不碰券商、不存任何憑證 |
| 本機 App | 券商連線、行情、執行指令佇列 | 不再是資料的真實來源 |
| 遠端瀏覽器 | 顯示與編輯 | 不直接連券商 |

---

## 三、資料切分：什麼上雲、什麼絕不上雲

### 會上雲

| 資料 | 目前位置 | 說明 |
|---|---|---|
| 持股（含每批的券商標記） | `backend/data/portfolio.json` | |
| 現金帳戶 | 同上 | |
| 目標比例 | 同上 | |
| 淨值歷史 | `backend/data/history.jsonl` | |
| 券商回報的部位數量與成本 | 同步時暫存 | 這是資產資訊，不是憑證 |

### 絕不上雲

| 資料 | 目前位置 | 為什麼 |
|---|---|---|
| 身分證字號、券商登入密碼 | `config.ini` | 明文機密 |
| 永豐 API Key / Secret | `config.ini` | 同上 |
| 富邦憑證路徑與憑證密碼 | `config.ini` | 同上 |
| `.pfx` 憑證檔本身 | `C:\CAFubon\…` | 同上 |
| 券商 SDK log | `backend/log/`、`backend/shioaji.log` | 內含身分證字號與 auth token |

`.gitignore` 已經擋掉這些，**雲端同步的白名單要獨立再寫一次**，不要靠 `.gitignore` 當唯一防線。

---

## 四、資料模型（Postgres）

目前是單一 JSON 檔。上雲後拆成關聯表，才有辦法做樂觀鎖與逐筆稽核。

```sql
-- 只會有一列，但還是留 user 維度，之後要多帳號不用改結構
create table app_user (
  id           bigserial primary key,
  email        text not null unique,
  created_at   timestamptz not null default now()
);

create table portfolio (
  user_id      bigint primary key references app_user(id),
  targets      jsonb not null default '{"stock":0,"cash":0}',
  -- 樂觀鎖：任何寫入都要帶上讀到的 version，不符就拒絕
  version      bigint not null default 1,
  updated_at   timestamptz not null default now()
);

create table stock (
  id           text primary key,          -- 沿用現有的 stk-xxxx
  user_id      bigint not null references app_user(id),
  symbol       text not null,
  name         text not null default '',
  market       text not null default 'TSE',
  dividends    numeric not null default 0,
  sort_order   int  not null default 0,
  unique (user_id, symbol)
);

create table lot (
  id           text primary key,          -- 沿用現有的 lot-xxxx
  stock_id     text not null references stock(id) on delete cascade,
  shares       numeric not null,
  cost         numeric not null,
  broker       text not null default '',  -- 空字串＝未指定，同步時受保護
  note         text not null default ''
);

create table cash_account (
  id           text primary key,          -- 沿用現有的 cash-xxxx
  user_id      bigint not null references app_user(id),
  institution  text not null default '',
  currency     text not null default 'TWD',
  amount       numeric not null default 0,
  note         text not null default ''
);

create table history_point (
  user_id            bigint not null references app_user(id),
  date               date   not null,
  ts                 timestamptz,
  source             text,
  total              numeric,
  stock_market_value numeric,
  stock_cost_value   numeric,
  cash_twd           numeric,
  unrealized         numeric,
  net_unrealized     numeric,
  dividends          numeric,
  primary key (user_id, date)     -- 同一天只留最後一筆，與現行行為一致
);
```

欄位名稱刻意對齊現有的 `normalize_stock()` / `normalize_cash()` / `history.FIELDS`，遷移腳本才單純。API 對外仍用 camelCase，維持前端不用改型別。

---

## 五、認證

### 使用者（瀏覽器）

Google OAuth 2.0 authorization code flow：

1. `GET /auth/login` → 轉去 Google
2. `GET /auth/callback` → 換 token、驗證 email
3. **白名單檢查**：`email != ALLOWED_EMAIL` 一律拒絕，不自動建帳號
4. 發 session cookie：`HttpOnly`、`Secure`、`SameSite=Lax`、有效期 30 天
5. `POST /auth/logout` 清除

不自己存密碼，不做註冊流程。

### 本機 agent

Agent 沒有瀏覽器，走不了 OAuth。改用長期 token：

- 使用者在終端機產生一次 token：雲端只存 SHA-256（`AGENT_TOKEN_HASH`），明文貼進本機 `config.ini` 的 `[cloud] agent_token`。
- Agent 每個請求帶 `Authorization: Bearer <token>`。
- Token 只能存取 agent 專用端點（拉指令、回報結果、上傳快照），**不能**呼叫使用者端點。
- Token 存在 `config.ini`，屬於本機機密，不上雲、不進版控。

### 端點權限矩陣

| 端點群 | 瀏覽器 session | Agent token |
|---|---|---|
| `/api/portfolio/*`（讀寫持股現金） | ✅ | ❌ |
| `/api/history` | ✅ | ❌ |
| `/api/jobs`（建立同步指令） | ✅ | ❌ |
| `/api/agent/jobs/next`（領取指令） | ❌ | ✅ |
| `/api/agent/jobs/{id}/result` | ❌ | ✅ |
| `/api/agent/history`（回報淨值） | ❌ | ✅ |

---

## 六、真實來源與衝突處理

### 決定：雲端是唯一真實來源

本機 App 從「資料的擁有者」降級成「雲端的另一個客戶端」。`portfolio.json` 保留，但角色變成**離線唯讀快取**。

為什麼不做雙主寫入：目前整份持倉是單一 JSON 檔，兩邊同時寫的結果是後寫的整份蓋掉先寫的，而且**不會有任何錯誤訊息**。這個專案已經被靜默覆蓋咬過一次（009816 從 7000 股被改成 335 股），同樣的失敗模式不應該再引進來一次。

### 樂觀鎖

所有寫入都要帶 `version`：

```
PUT /api/portfolio/stocks/{id}
{ "version": 42, "symbol": "3231", ... }

→ 200 { "version": 43, ... }
→ 409 { "error": "資料已被另一台裝置更新，請重新整理" }
```

前端收到 409 就重抓並提示使用者，**不自動合併**。

### 離線行為

| 狀況 | 本機 App | 遠端瀏覽器 |
|---|---|---|
| 雲端連得上 | 正常讀寫 | 正常讀寫 |
| 雲端連不上 | 用 `portfolio.json` 快取**唯讀**顯示，橫幅提示；行情照常（券商是直連的） | 完全不能用 |
| 本機沒開機 | — | 可讀寫，但券商同步的指令會排隊等待 |

---

## 七、券商同步的指令佇列

遠端不能直接連券商，改成下指令：

```sql
create table job (
  id           uuid primary key,
  user_id      bigint not null references app_user(id),
  kind         text not null,          -- 'sync_plan' | 'sync_apply' | 'refresh_quotes'
  payload      jsonb not null default '{}',
  status       text not null default 'pending',  -- pending|running|done|failed|expired
  result       jsonb,
  error        text,
  created_at   timestamptz not null default now(),
  started_at   timestamptz,
  finished_at  timestamptz
);
```

流程：

1. 遠端 `POST /api/jobs {kind:"sync.plan", payload:{provider:"sinopac"}}` → 回 `id`
2. 本機 agent 每 30 秒 `POST /api/agent/jobs/claim`，新版帶支援的 `kinds`
3. Agent 用本地憑證執行現有的 `sync.build_plan()` / `apply_plan()`
4. Agent `POST /api/agent/jobs/{id}/result`
5. 遠端輪詢 `GET /api/jobs/{id}` 拿結果

規則：

- Job 超過 **10 分鐘**沒被領走 → `expired`；超過 **3 分鐘**未回報的 running job → `failed`。逾時無法證明沒有寫入，須重新讀取確認。
- 新增的同步 kind 同時只允許一個 pending／running；全部指令最多五筆未完成。
- **佇列沒有移除持倉的欄位。** `removeSymbols` 在雲端拒絕，本機執行器也不轉送；移除只能在 Windows 的本機介面操作。

---

## 八、本機 App 的改造

新增 `backend/cloud_agent.py`，在既有 lifespan 裡起一個背景執行緒：

- 長輪詢指令佇列，執行後回報。
- 定期把 snapshot 的淨值推到 `/api/agent/history`（取代目前直接寫 `history.jsonl`；本地仍保留一份當快取）。本機沒開機的日子不會有資料點，走勢圖直接斷開，**不補值也不內插** —— 補出來的點會讓人以為那天真的有記錄。
- 從雲端拉 portfolio 更新本地快取。

`config.ini` 新增：

```ini
[cloud]
enabled     = true
base_url    = https://mywallet.example.com
agent_token = <agent token，本機機密>
```

`enabled = false` 時完全維持現在的行為，**這條退路要一直留著**。

---

## 九、前端改造

- `api.ts` 的 `resolveBase()` 已經有 Tauri／瀏覽器分支，擴充成三種模式：本機直連、雲端、離線。
- 新增登入畫面與 401 處理（導去 `/auth/login`）。
- 所有寫入端點帶上 `version`，加 409 的處理與提示。
- 桌面版預設仍直連本機後端，雲端當備援；瀏覽器版一律走雲端。
- 版面已經有 1040px 斷點會強制收合側邊欄，手機瀏覽器堪用，但沒有特別為觸控最佳化。

---

## 十、部署

- **平台**：家用 Mac 上的 Docker Compose（app ＋ PostgreSQL），只經 Tailscale 私人網路以 HTTPS 提供；步驟、備份與復原見 `docs/selfhost-macos.md`。
- **容器**：只裝 `cloud/requirements.txt`，沒有任何券商 SDK；`cloud/Dockerfile` 以 repo 根為 build context，COPY `backend/` 的共用純函式模組並在容器裡建置前端。
- **環境變數**：`DATABASE_URL`、`BASE_URL`、`GOOGLE_CLIENT_ID`、`GOOGLE_CLIENT_SECRET`、`SESSION_SECRET`、`ALLOWED_EMAIL`、`AGENT_TOKEN_HASH`；缺一個就拒絕啟動。
- **備份**：`scripts/selfhost.py backup` 的 PostgreSQL custom 備份；本機另保留 `data/backups/` 輪替當第二層。
- **沒有 rate limiting**：靠私人網路、單一 email 白名單、請求大小限制與佇列的未完成上限擋量。服務若改成對公網開放，要先補上（尤其是 `/api/jobs`，別讓人把永豐流量打爆）。

### 與本機共用的程式

`portfolio.py`（計算）、`fees.py`（手續費與證交稅）、`brokers.py`（券商代碼）與各 `*_logic.py` 都是純函式，不碰 SDK，雲端直接重用同一份檔案（清單見 `cloud/Dockerfile`）。`market_data.py`、`fubon_client.py`、`sinopac_client.py`、`sync.py` 與銀行／集保模組**不上雲**。

---

## 十一、已確認的決定

1. **離線行為**：本機離線時**唯讀**。不引進欄位級合併同步 —— 那需要每個實體帶 `updated_at` 做逐欄比對，複雜度與出錯風險都高一個量級，對單人使用不划算。
2. **走勢圖斷點**：接受。本機沒開機的日子就沒有資料點，走勢圖本來就支援斷點（線會自然斷開），不補值、不內插 —— 補出來的點會讓人以為那天真的有記錄。
3. **純本機模式**：保留。`config.ini` 的 `[cloud] enabled = false` 會完全維持純本機的行為，雲端出事時仍然可用。這條退路不因為任何理由拿掉。

---

## 十二、風險

| 風險 | 影響 | 緩解 |
|---|---|---|
| 雲端有一份完整資產配置且永久連網 | 外洩等於財務隱私全失 | 單一 email 白名單、HttpOnly cookie、rate limit、不存任何憑證 |
| 兩台同時編輯造成靜默覆蓋 | 持倉數字錯誤且不易察覺 | 雲端為單一真實來源＋樂觀鎖，衝突回 409 不自動合併 |
| 本機沒開機時遠端無法同步券商 | 功能受限 | 明確顯示「這台電腦目前沒有開機」，而不是無聲失敗 |
| 長期維護成本 | 家用主機要開著、相依更新、OAuth 憑證輪替 | 保留純本機模式當退路 |
| 雲端與本機的計算邏輯分岔 | 同一份資料兩邊數字不同 | `portfolio.py`／`fees.py` 只有一份，雲端與本機共用同一個模組 |
