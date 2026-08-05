# 雲端同步與 Google 登入 — 設計文件

狀態：**設計仍有效；階段 1–5 已上線；階段 6 指令佇列已實作，待部署新版雲端才會生效**（見 `cloud/app/job_store.py`）　　日期：2026/07/31　　最後更新：2026/08/06

目的是讓使用者能從另一台電腦查看與管理資產配置，同時**券商憑證與密碼永遠不離開現在這台機器**。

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

券商連線只能從持有憑證的機器發出：富邦要 `.pfx`、元大要憑證裝在 Windows 憑證存放區加 .NET 8、永豐要 API Key。這些若複製到雲端或另一台電腦，就違反「機密不離開這台」。所以本機是唯一的券商代理人，它沒開機，遠端就只能看到上次同步的結果。

---

## 二、架構

```
┌────────────────┐         ┌──────────────────────┐         ┌────────────────────┐
│  遠端瀏覽器     │  HTTPS  │   雲端服務            │  HTTPS  │  這台電腦的 App     │
│                │────────▶│   FastAPI + Postgres │◀────────│                    │
│  Google 登入   │  session│   Fly.io / Railway   │  agent  │  Tauri + 本機後端   │
│  看／編輯      │         │                      │  token  │  唯一持有憑證       │
└────────────────┘         └──────────────────────┘         └─────────┬──────────┘
                                    ▲                                  │
                                    │ 指令佇列                          ▼
                                    └──────────────────────────  券商 API
                                                                （富邦／永豐／元大）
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
| `.pfx` 憑證檔本身 | `C:\CAFubon\…`、Windows 憑證存放區 | 同上 |
| 券商 SDK log | `backend/log/`、`backend/shioaji.log`、`C:\Yuanta\…` | 內含身分證字號與 auth token |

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

- 雲端產生一次性的 `AGENT_TOKEN`，使用者手動貼進本機 `config.ini` 的 `[cloud]` 段。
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

1. 遠端 `POST /api/jobs {kind:"sync_plan", payload:{provider:"sinopac"}}` → 回 `job_id`
2. 本機 agent 長輪詢 `GET /api/agent/jobs/next`（30 秒 long-poll）
3. Agent 用本地憑證執行現有的 `sync.build_plan()` / `apply_plan()`
4. Agent `POST /api/agent/jobs/{id}/result`
5. 遠端輪詢 `GET /api/jobs/{id}` 拿結果

規則：

- Job 超過 **2 分鐘**沒被領走 → `expired`，前端顯示「這台電腦目前沒有開機」。
- Job `running` 超過 **5 分鐘** → `failed`（元大登入本身就可能耗到 20 秒以上）。
- 同一 `kind` 同時只允許一個 `pending`，避免連點產生一堆重複請求（永豐 snapshots 有每日上限）。
- **`sync_apply` 的移除路徑照現行規則走**：`remove_symbols` 獨立參數、預設不勾、套用當下券商查得到就不刪、有未標記批次就整檔略過。上雲不改變這四道保險。

---

## 八、本機 App 的改造

新增 `backend/cloud_agent.py`，在既有 lifespan 裡起一個背景執行緒：

- 長輪詢指令佇列，執行後回報。
- 定期把 snapshot 的淨值推到 `/api/agent/history`（取代目前直接寫 `history.jsonl`；本地仍保留一份當快取）。本機沒開機的日子不會有資料點，走勢圖直接斷開，**不補值也不內插** —— 補出來的點會讓人以為那天真的有記錄。
- 從雲端拉 portfolio 更新本地快取。

`config.ini` 新增：

```ini
[cloud]
enabled   = true
base_url  = https://mywallet.example.com
token     = <agent token，本機機密>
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

- **平台**：Fly.io（或 Railway），Postgres 用平台的 managed addon。
- **容器**：現有 `backend/requirements.txt` 去掉 `shioaji`（雲端不需要券商 SDK，也不該有）。
- **環境變數**：`DATABASE_URL`、`GOOGLE_CLIENT_ID`、`GOOGLE_CLIENT_SECRET`、`SESSION_SECRET`、`ALLOWED_EMAIL`、`AGENT_TOKEN_HASH`。
- **HTTPS 強制**，HSTS 開啟。
- **備份**：Postgres 每日自動備份；另外保留現行的 `data/backups/` 輪替當第二層。
- **成本**：預估每月 5～10 美元。

### 可以整包搬上去的現有程式

`portfolio.py`（計算）、`fees.py`（手續費與證交稅）、`brokers.py`（券商代碼）、`sync.py` 的 `build_plan()` 都是純函式，不碰 SDK，可以直接重用。`market_data.py`、`fubon_client.py`、`sinopac_client.py`、`yuanta_*` **不上雲**。

---

## 十一、安全檢查清單

上線前必須全部完成：

- [ ] CORS 從 `allow_origins=["*"]` 收成單一 origin
- [ ] 移除或用 agent token 保護 `/api/debug/*`（目前完全公開，只靠綁 127.0.0.1）
- [ ] 所有寫入端點驗證 session
- [ ] Email 白名單硬性檢查，不自動建帳號
- [ ] Agent token 以雜湊儲存，不存明文
- [ ] Rate limiting（尤其是 `/api/jobs`，別讓人把永豐流量打爆）
- [ ] 雲端不得出現任何券商 SDK 相依
- [ ] 部署前掃一次 commit，確認沒有身分證字號、密碼、API key
- [ ] 資料庫備份與還原演練過一次

---

## 十二、分階段

即使決定一次做完，建議還是照這個順序，每一階段都能獨立驗證：

| 階段 | 內容 | 驗證方式 |
|---|---|---|
| 1 | 雲端骨架：FastAPI + Postgres + Google 登入 + 白名單 | 能登入，非白名單被擋 |
| 2 | Schema 與遷移腳本：把現有 `portfolio.json` / `history.jsonl` 匯入 | 匯入後數字與本機一致 |
| 3 | 唯讀 API 與遠端顯示 | 另一台電腦看得到正確的總覽與持股 |
| 4 | Agent 推送淨值 | 走勢圖在雲端持續更新 |
| 5 | 寫入 API＋樂觀鎖＋前端 409 處理 | 兩台同時改，後者被擋且有提示 |
| 6 | 指令佇列與遠端觸發同步 | 遠端按同步，本機執行，結果回到遠端 |
| 7 | 安全檢查清單、部署、備份演練 | 清單全綠 |

---

## 十三、已確認的決定

以下五項在 2026/07/31 確認：

1. **網域**：使用自有網域（實際位址待提供）。OAuth redirect URI、CORS 白名單、Fly.io 憑證都綁在它上面，動工前要先定。
2. **離線行為**：本機離線時**唯讀**。不引進欄位級合併同步 —— 那需要每個實體帶 `updated_at` 做逐欄比對，複雜度與出錯風險都高一個量級，對單人使用不划算。
3. **走勢圖斷點**：接受。本機沒開機的日子就沒有資料點，`HistoryChart` 本來就支援斷點（虛線會自然斷開），不補值、不內插 —— 補出來的點會讓人以為那天真的有記錄。
4. **元大**：維持現狀。API 登入目前是壞的（見 `CLAUDE.md` 的「元大登入」），指令佇列先支援富邦與永豐，元大的 `kind` 保留但會直接回報「登入失敗」。修好之後不用改佇列結構。
5. **純本機模式**：保留。`config.ini` 的 `[cloud] enabled = false` 會完全維持現在的行為，雲端出事時仍然可用。這條退路不因為任何理由拿掉。

### 唯一還缺的輸入

- 網域名稱（或要用的子網域）。第一階段設定 OAuth 時就會需要。

---

## 十四、風險

| 風險 | 影響 | 緩解 |
|---|---|---|
| 雲端有一份完整資產配置且永久連網 | 外洩等於財務隱私全失 | 單一 email 白名單、HttpOnly cookie、rate limit、不存任何憑證 |
| 兩台同時編輯造成靜默覆蓋 | 持倉數字錯誤且不易察覺 | 雲端為單一真實來源＋樂觀鎖，衝突回 409 不自動合併 |
| 本機沒開機時遠端無法同步券商 | 功能受限 | 明確顯示「這台電腦目前沒有開機」，而不是無聲失敗 |
| 長期維護成本 | 主機費、相依更新、OAuth 憑證輪替 | 保留純本機模式當退路 |
| 雲端與本機的計算邏輯分岔 | 同一份資料兩邊數字不同 | `portfolio.py`／`fees.py` 只有一份，雲端與本機共用同一個模組 |
