# macOS 家用主機自架與跨裝置運維 SOP

網頁與 PostgreSQL 資料庫運行於家用 Mac；手機與桌面電腦透過 Tailscale 私人 VPN 連線。`[cloud] enabled = true` 代表以這台集中式 PostgreSQL 為唯一真實來源（SoT）。券商、幣安、銀行與集保的憑證及實際連線仍留在原本的 Windows 桌面 App，不放入自架容器。

```text
手機 Safari／桌面 App → Tailscale 私人網路 → Mac 的 HTTPS Serve (443)
                                             ↓
                                     127.0.0.1:18756
                                             ↓
                                FastAPI＋React → PostgreSQL volume
                                             ↑
機器人（Grok 等）→ 公網 → Tailscale Funnel (8443) → 127.0.0.1:18757（bot API，選用，見第 8 節）
```

## 目前的正式部署環境

- **自架服務目錄**：Mac 的 `~/mywallet-home`（僅放明列的原始檔與私有設定，不含券商設定、憑證、資產快取或 Git 歷史）。Mac 遠端桌面版的建置目錄為 `~/mywallet-desktop`。
- **私人網址**：`https://<主機名稱>.<私人網路名稱>.ts.net`（實際值見 `cloud/selfhost/.env` 的 `BASE_URL`），由 Tailscale Serve（443）轉發至 `127.0.0.1:18756`。容器環境為 OrbStack，資料庫為 PostgreSQL 18。
- **對外 Bot API**：`https://<主機名稱>.<私人網路名稱>.ts.net:8443`，由 Tailscale Funnel（8443）轉發至 `127.0.0.1:18757`（見第 8 節）。`.env` 已設定 `BOT_BASE_URL` 啟用 OAuth 端點供 Grok 連接器使用。
- **備份位置**：資料庫備份於 `~/mywallet-home/cloud/selfhost/backups/`（目錄 `0700`、檔案 `0600`）；更新前另存的程式碼備份於 `~/mywallet-home-code-backups/`（置於專案目錄外，避免進入 Docker build context）。
- **Windows 同步端**：Windows 桌面版的兩份 `config.ini`（`backend/config.ini` 與 Tauri AppData）`[cloud] base_url` 均指向此私人網址。

---

## 1. Mac 主機環境準備

- 啟動可執行 Docker Compose 的容器環境（OrbStack 實測可用，或安裝 [Docker Desktop for Mac](https://docs.docker.com/desktop/setup/install/mac-install/)）。
- 安裝 [Tailscale for macOS](https://tailscale.com/download/mac)，手機與桌面電腦亦安裝 Tailscale 並登入同一個私人網路（tailnet）。確認 ACL 規則僅允許自己的裝置連線。
- Mac 需有 `python3`（部署腳本 `scripts/selfhost.py` 僅使用標準庫）。將專案帶到 Mac 時，**切勿複製**桌面版的 `backend/config.ini`、`backend/data/`、憑證與券商 log。
- 設定容器環境與 Tailscale 於登入時自動啟動，並設定 Mac 接電時不進入睡眠。
- PostgreSQL 的 Docker volume 位於容器虛擬磁碟內：重建 `app` 容器不會刪除資料，但重設容器環境、移除 volume 或執行 `down --volumes` 會清空資料庫，請定期將備份加密複製到外部磁碟。

---

## 2. 設定 Tailscale 私人 HTTPS 網址（Serve）

在 Mac 終端機執行（若找不到 `tailscale` 指令，可改用 `/Applications/Tailscale.app/Contents/MacOS/Tailscale`）：

```bash
tailscale serve --bg --https=443 http://127.0.0.1:18756
tailscale serve status
```

- 記下顯示的 `https://<主機名稱>.<私人網路名稱>.ts.net`。
- **安全鐵律：主服務（18756 / 443）絕對不得開啟 Funnel**。網頁、`/api/*` 與 `/api/agent/*` 只能留在私人網路內；唯一能用 Funnel 公開的是第 8 節的 Bot API（連接埠 `18757`，掛載於 HTTPS `8443`）。

---

## 3. 初始化私有設定（`.env` 與 OAuth）

在 Mac 的專案根目錄執行：

```bash
python3 scripts/selfhost.py init
python3 scripts/selfhost.py check
```

- `init` 會以不顯示明文的方式詢問 HTTPS 網址、白名單 Email、Google OAuth Client ID／Secret 與 `AGENT_TOKEN_HASH`（產生方式見 [`cloud/README.md`](../cloud/README.md)），並自動產生 PostgreSQL 密碼與 `SESSION_SECRET`，以 `0600` 權限建立 `cloud/selfhost/.env`。
- **切勿執行會印出全部機密的 `docker compose config`**，請一律使用 `python3 scripts/selfhost.py check`。
- 在 Google Cloud Console 的 OAuth 用戶端登記以下重新導向 URI（必須與 `.env` 的 `BASE_URL` 完全一致）：
  ```text
  https://<主機名稱>.<私人網路名稱>.ts.net/auth/callback
  https://<主機名稱>.<私人網路名稱>.ts.net/auth/mobile/callback
  ```

---

## 4. 首次啟動：新建空資料庫或還原備份

### 方式 A：新建空資料庫

```bash
python3 scripts/selfhost.py up
```

### 方式 B：從既有 PostgreSQL 備份還原

還原或遷移資料庫時，請使用 PostgreSQL custom 格式的完整備份（能完整保留使用者 ID、流水帳、版本號、Session 與 Bot Token），不要從本機 JSON 快取倒推。

1. 在來源端停止所有寫入（關閉桌面 App 與 Agent），執行 `pg_dump`：
   ```bash
   umask 077
   pg_dump --format=custom --no-owner --no-privileges --file=mywallet-source.dump
   ```
2. 將 `.dump` 放入 Mac 的 `cloud/selfhost/backups/`（目錄 `0700`、檔案 `0600`），先單獨啟動空白資料庫並執行還原：
   ```bash
   docker compose --env-file cloud/selfhost/.env -f cloud/selfhost/compose.yaml up -d --wait db
   python3 scripts/selfhost.py restore cloud/selfhost/backups/mywallet-source.dump --confirm-restore
   python3 scripts/selfhost.py up
   ```
   *(註：還原工具要求 `app` 與 `bot` 未執行且目標資料庫無資料表，絕不覆蓋非空資料庫。)*

---

## 5. 部署驗收清單

```bash
curl --fail http://127.0.0.1:18756/api/health
curl --fail http://127.0.0.1:18756/api/health/db
curl --fail https://<主機名稱>.<私人網路名稱>.ts.net/api/health
```

1. `schemaVersion` 與 `cloud/app/schema.py` 的 `SCHEMA_VERSION` 一致，資料庫健康檢查回 `{"ok":true}`。
2. 未登入呼叫 `/api/me` 與未帶憑證呼叫 `/api/agent/*` 均應回傳 `401`。
3. 開啟 Tailscale 時，Mac 與手機 Safari 可透過白名單 Google 帳號登入（非白名單帳號應回 `403`）；手機關閉 Tailscale VPN 後應無法連線。
4. Windows 桌面 App 的 `config.ini` 設定 `[cloud] enabled = true` 與對應的 `base_url`、`agent_token`，重啟後能正常推送行情與拉取快取。

---

## 6. 日常備份、三端更新與災後復原 SOP

### 6.1 資料庫備份与沙盒驗證

```bash
# 建立正式資料庫備份（寫入 0600 暫存檔，成功後才改名為 .dump）
python3 scripts/selfhost.py backup

# 開發環境沙盒驗證（使用隨機隔離專案與佔位資料測試啟動、門禁與備份還原，不碰正式資料庫）
python3 scripts/verify_selfhost.py
python3 scripts/verify_remote_sync.py
```

### 6.2 三端更新 SOP（家用服務、Mac 遠端版、Windows 同步端）

系統更新涉及三個獨立產物：**家用服務容器映像**、**Mac 原生遠端 App**、**Windows 同步端桌面版**。部署屬對外動作，執行前須經使用者授權：

1. **更新家用服務（於 Mac 的 `~/mywallet-home`）**：
   - 先將原映像另標一個 rollback tag，備份原程式碼至 `~/mywallet-home-code-backups/`，並執行 `python3 scripts/selfhost.py backup` 備份正式資料庫。
   - 同步公開原始碼後執行 `python3 scripts/selfhost.py up`（只重建 `app` 與 `bot` 容器，保留私有 `.env` 與 PostgreSQL volume，**嚴禁使用 `down --volumes`**）。
   - 切換前後可逐表比對筆數與內容雜湊（`market_state.agent_seen_at` 為 Agent 心跳時間，變動屬正常現象）。
   - 驗證 `/api/health` 回報新 `schemaVersion`，且快照宣告 `remoteSyncTools=true`、`brokerActions=false`。
2. **更新 Mac 原生遠端桌面版（於 Mac 的 `~/mywallet-desktop`）**：
   - 結束舊行程，將舊版移至 `~/Applications/MyWallet Backups/`。
   - 從建置產出的 DMG 安裝至 `~/Applications/MyWallet.app`，執行 `codesign --verify --deep --strict` 通過後再開啟並重新以 Google 登入。
3. **更新 Windows 同步端**：
   - 執行 `npm run app:build` 產出安裝檔（資源白名單由 `scripts/backend-resources.txt` 控制），安裝後重新啟動 App 才會套用新邏輯。

### 6.3 災後復原演練

若需從備份檔復原，請以新的 `--project-name` 建立全新空資料庫容器，驗證無誤後再切換，避免直接刪除舊 volume：

```bash
docker compose --project-name mywallet-home-recovery --env-file cloud/selfhost/.env -f cloud/selfhost/compose.yaml up -d --wait db
python3 scripts/selfhost.py --project-name mywallet-home-recovery restore cloud/selfhost/backups/<備份檔名>.dump --confirm-restore
```

---

## 7. Mac 原生遠端桌面版與遠端同步權責

### 7.1 建置 Mac 原生遠端桌面版

Mac 遠端桌面版內嵌同一份前端，透過原生 HTTPS 客戶端直連家用服務（不啟動 Python、不包券商憑證）。在 `~/mywallet-desktop` 執行：

```bash
npm ci
npm run app:build:remote -- --url https://<主機名稱>.<私人網路名稱>.ts.net
```

- 產出 `.app` 與 `.dmg`（ad-hoc 簽章）。開啟後點擊「使用 Google 登入」，透過系統瀏覽器與 PKCE S256 完成驗證；Session Bearer 僅留存於記憶體，完全結束 App 後會自動清除。

### 7.2 遠端操作 vs Windows 本機權責對照表

Mac 原生 App 與手機瀏覽器共用同一套遠端同步介面（透過雲端 Job Queue 轉交 Windows 本機執行，Windows 需保持開機並開啟 MyWallet 與 Tailscale）：

| 功能項目 | 遠端（Mac ／ 手機）可執行的操作 | 必須留在 Windows 本機執行的步驟 |
|---|---|---|
| **即時行情** | 點擊「立即更新」請 Windows 重抓並推送 | 券商登入與行情來源設定 |
| **永豐／富邦庫存** | 預覽差異、勾選套用、匯入永豐股息 | **移除「已無部位」的批次**（遠端佇列無移除路徑） |
| **永豐當日成交** | 點擊「同步紀錄」保存當日成交回報 | 券商登入 |
| **幣安現貨** | 預覽差異、填寫新幣種買入成本（USD）並套用 | 唯讀 API Key 設定、移除已無部位批次 |
| **銀行現金／信用卡** | 「同步帳戶／負債」查詢差異並更新已綁定列 | 首次綁定、新增／解除對應、輸入網銀密碼與 OTP |
| **集保 e 存摺庫存** | 庫存對帳、確認集保券商代號對應 | 集保首次登入與 OTP 驗證 |
| **信用卡刷卡明細** | 讀取已保存的刷卡明細、勾選匯入收支流水 | 銀行首次登入、抓取最新一期網銀明細 |

> **遠端同步安全限制**：
> - 永豐／富邦交割戶與有效的集保 Token 可由遠端直接觸發查詢；**玉山與國泰網銀僅讀取 Windows 最近一次查詢且尚未過期（10 分鐘內）的記憶體快照**，過期後須回 Windows 輸入密碼重查。遠端佇列參數白名單拒絕任何密碼或 OTP 欄位。
> - 同類同步指令未完成前拒絕重送；現金、幣安與刷卡明細皆鎖定開始比對時的 `version` 樂觀鎖。

---

## 8. 對外記帳 Bot API 與 Grok 連接器設定（選用）

對外 Bot API（`app.bot_app`，預設綁定 `127.0.0.1:18757`）是整套系統**唯一可透過 Tailscale Funnel 放上公網的入口**，供 Grok 等 AI 機器人進行日常記帳（詳細權限與工具清單見 [`cloud/README.md`](../cloud/README.md) 第六節）。

### 8.1 驗證本機 Bot 容器狀態

執行 `python3 scripts/selfhost.py up` 時，`bot` 容器會隨 `app` 一起啟動：

```bash
curl --fail http://127.0.0.1:18757/healthz      # {"ok":true}
curl -i http://127.0.0.1:18757/v1/tools         # 401（未帶 token）
curl -i http://127.0.0.1:18757/api/health       # 404（主服務路徑在此不存在）
```

### 8.2 使用 Tailscale Funnel 公開 8443 連接埠

**切勿在 443 開啟 Funnel**（443 為私人主服務）。請將 Funnel 開在 **8443** 並指向 `127.0.0.1:18757`：

```bash
tailscale funnel --bg --https=8443 http://127.0.0.1:18757
tailscale funnel status
```

檢查 `tailscale funnel status` 輸出：確認 **8443 為 `(Funnel on)` → `127.0.0.1:18757`**，且 **443 維持 `(tailnet only)` → `127.0.0.1:18756`**。若設定有誤，立即執行 `tailscale funnel --https=8443 off` 關閉。

### 8.3 簽發 Bot Token

在 Mac 專案根目錄執行（遵循最小權限原則，只記日常收支僅需給 `ledger:read,ledger:write`）：

```bash
docker compose --project-name mywallet-home --env-file cloud/selfhost/.env -f cloud/selfhost/compose.yaml \
  exec app python -m app.bot_tokens issue --label grok --scopes ledger:read,ledger:write
```

記下印出的 **Token ID（`bot-xxxxxxxx`）** 與 **明文 Token（`mwb_…`，只顯示這一次）**。

### 8.4 設定 OAuth 並連接 Grok

由於 `grok.com` 自訂連接器強制要求走 OAuth 流程：

1. 在 Mac 的 `cloud/selfhost/.env` 加上 `BOT_BASE_URL` 後執行 `up`：
   ```bash
   BOT_BASE_URL='https://<主機名稱>.<私人網路名稱>.ts.net:8443'
   ```
   ```bash
   python3 scripts/selfhost.py up
   curl --fail http://127.0.0.1:18757/.well-known/oauth-authorization-server
   ```
2. 前往 `grok.com/connectors` → **New Connector → Custom**，伺服器網址填 `https://<主機名稱>.<私人網路名稱>.ts.net:8443/mcp`，並在 OAuth 表單填入：
   - **客戶端 ID**：`bot-xxxxxxxx`（8.3 印出的 Token ID）
   - **客戶端密鑰**：`mwb_…`（8.3 印出的明文 Token）
   - **授權端點**：`https://<主機名稱>.<私人網路名稱>.ts.net:8443/oauth/authorize`
   - **Token 端點**：`https://<主機名稱>.<私人網路名稱>.ts.net:8443/oauth/token`
   - **範圍（Scope）**：留空（由伺服器依 Token 本身權限決定）
   - **權杖驗證方法**：選擇 `client_secret_post` 或 `client_secret_basic`（**不可選 `none`**）

### 8.5 公網安全隔離驗收与停用方式

請使用**未連上 Tailscale 的外部網路**（如關閉 VPN 的手機行動網路）執行以下測試：

```bash
curl --fail https://<主機名稱>.<私人網路名稱>.ts.net:8443/healthz        # 應回 {"ok":true}
curl -i -X POST https://<主機名稱>.<私人網路名稱>.ts.net:8443/mcp        # 應回 401
curl -i https://<主機名稱>.<私人網路名稱>.ts.net:8443/api/health         # 應回 404
curl -m 10 https://<主機名稱>.<私人網路名稱>.ts.net/api/health           # 必須連線失敗或逾時（443 不對公網開放）
```

- **緊急停用階層**（由小到大，皆不影響主網頁與桌面同步）：
  1. 撤銷單一 Token：`exec app python -m app.bot_tokens revoke bot-xxxxxxxx`
  2. 關閉公網 Funnel：`tailscale funnel --https=8443 off`
  3. 停止 Bot 容器：`docker compose ... stop bot`
