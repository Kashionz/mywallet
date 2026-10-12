# MyWallet 雲端服務

讓你從另一台電腦或手機查看與**管理**資產配置：FastAPI + Postgres，同一份 React 前端在映像建置時打包進容器。Postgres 是持倉、現金、目標、各種流水帳的唯一真實來源；本機 App 以 agent token 推行情、拉快取、領遠端指令。

正式服務跑在家用 Mac（OrbStack + Tailscale 私人網路）：

- 部署、備份、更新與復原：[`docs/selfhost-macos.md`](../docs/selfhost-macos.md)
- Mac／手機的遠端同步：[`docs/remote-sync-tools.md`](../docs/remote-sync-tools.md)
- 設計與不變條件：[`docs/cloud-sync-design.md`](../docs/cloud-sync-design.md)
- 對外 bot API（讓 Grok 等機器人記帳）：[`docs/bot-api-design.md`](../docs/bot-api-design.md)

> **這個服務不碰券商，也不存任何憑證。** `requirements.txt` 裡不會出現任何券商
> SDK —— 券商連線只能從持有憑證的那台電腦發出。這是刻意的限制，不要為了方便而放寬。

## Schema 版本

`app/schema.py` 的 `SCHEMA_VERSION` 是雲端與本機的版本協商：雲端在**每一個
agent 端點**回報它，本機比對 `cloud_agent.REQUIRED_CLOUD_SCHEMA`，落後時在 UI
上講出來。這是為了取代「發現欄位被丟掉之後在本機補一個 workaround」那個模式
—— 已經發生過三次（`dueAckDate`、`termMonths`、舊映像對 POST 回 405）。

確認實際上線的是哪一版：

```bash
curl https://<服務網址>/api/health     # {"ok":true,...,"schemaVersion":N}
```

**加欄位或端點時記得 +1**，版本紀錄就寫在 `app/schema.py` 的 docstring 裡。

---

## 一、Google OAuth 用戶端

到 [Google Cloud Console](https://console.cloud.google.com/apis/credentials) 建一個專案，
然後「建立憑證 → OAuth 用戶端 ID → 網頁應用程式」：

| 欄位 | 值 |
|---|---|
| 已授權的 JavaScript 來源 | `https://<服務網址>` |
| 已授權的重新導向 URI | `https://<服務網址>/auth/callback` |
| 已授權的重新導向 URI（原生 App） | `https://<服務網址>/auth/mobile/callback` |

第二條 URI 給原生殼的 mobile OAuth（系統瀏覽器 → deep link `mywallet://auth/callback`）。
只用瀏覽器可以不登記，但原生 App 一登入就會 400。URI 必須與 `BASE_URL` 完全一致。

同意畫面設成「外部」但**發布狀態留在「測試中」**，並把自己的 Google 帳號加進測試使用者。
這樣就算白名單哪天出包，Google 那一關也還擋著 —— 兩道鎖比一道好。

拿到 Client ID 與 Client Secret。**Secret 不要貼進任何檔案或對話**，
`scripts/selfhost.py init` 會以不顯示的方式詢問並寫進私有設定。

---

## 二、設定

全部從環境變數讀。自架主機放在 `cloud/selfhost/.env`（由 `scripts/selfhost.py init`
建立、權限 0600），本機開發放在 `cloud/.env`；兩者都被 `.gitignore` 與 `.dockerignore` 擋掉。

少任何一項必要變數，服務會**拒絕啟動**（而不是半殘地跑起來）：

| 變數 | 用途 |
|---|---|
| `DATABASE_URL` | Postgres 連線字串（自架時由 Compose 組出來） |
| `SESSION_SECRET` | session cookie 的簽章金鑰 |
| `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` | Google OAuth |
| `ALLOWED_EMAIL` | 白名單，只有這個 email 登得進來 |
| `AGENT_TOKEN_HASH` | 本機 `agent_token` 的 SHA-256（**存 hash，不存 token**） |
| `BASE_URL` | 對外網址，OAuth 導回用 |

### agent token

本機 agent 用它推送行情與歷史。**雲端只存 sha256，明文只存在本機的 `config.ini`。**
沒有任何介面會顯示它 —— 自己在終端機產一次，兩個值各貼一個地方：

```bash
python -c "import secrets,hashlib;t=secrets.token_urlsafe(32);print('明文:',t);print('雜湊:',hashlib.sha256(t.encode()).hexdigest())"
```

雜湊填進服務的 `AGENT_TOKEN_HASH`，明文貼進本機 `config.ini` 的 `[cloud] agent_token`。
弄丟了就重產一次，兩邊一起換 —— 沒有找回明文的方法，這是刻意的。

少了 `AGENT_TOKEN_HASH`，agent 端點會全數 401，而遠端顯示的數字會停在最後一次
成功推送 —— 那正是「半殘地跑起來」，所以它列在啟動檢查的必要項目裡。

### AI 財務健檢（選用）

`OPENAI_API_KEY`（與可覆寫預設模型的 `OPENAI_MODEL`）不是服務啟動的必要條件；
未設定時只有 AI 健檢按鈕會提示尚未啟用，帳務、行情與同步仍正常運作。金鑰只留在
雲端後端，不會傳到瀏覽器。成功結果會保存在 `ai_analysis_record`，每位使用者最多
保留 20 份；分析輸入包含最近 12 個月的消費品項與備註，但不包含商家，只保存模型
輸出而不保存分析輸入。

---

## 三、建置與部署

build context 是 **repo 根目錄**，不是 `cloud/`：`Dockerfile` 要 `COPY` 本機 `backend/`
底下的共用模組（清單明列在 `Dockerfile`），前端也在容器裡建置 —— 雲端與本機用同一份
計算／記帳邏輯，不是複製貼上兩份。

context 是整個 repo，所以根目錄的 **`.dockerignore` 是必要的**，不是最佳化：沒有它，
`node_modules`、`src-tauri/target`（好幾 GB）、以及 `backend/config.ini` 與券商
log 裡的身分證字號都會被打包進 build context。**`.gitignore` 擋不住 Docker。**
建置前先驗證：

```bash
./scripts/check-build-context.sh      # 體積上限、禁入清單、必要共用模組
```

部署在服務主機上執行（先備份，細節見 [`docs/selfhost-macos.md`](../docs/selfhost-macos.md)）：

```bash
python3 scripts/selfhost.py backup
python3 scripts/selfhost.py up        # 重建並啟動 app，不動 PostgreSQL volume
```

---

## 四、部署後的驗證

```bash
curl https://<服務網址>/api/health
curl https://<服務網址>/api/health/db     # 資料庫連得上嗎
curl -i https://<服務網址>/api/me         # 應為 401
```

然後用瀏覽器開 `https://<服務網址>/auth/login`：

1. 用白名單那個 Google 帳號登入 → 應該導回首頁，`/api/me` 回你的 email。
2. **用另一個 Google 帳號登入 → 應該看到 403「這個帳號沒有存取權限」**，而且資料庫裡不會多出任何一列。這一項一定要親自試過。

---

## 五、本機開發

```bash
cd cloud
python -m venv .venv && .venv/Scripts/activate     # Windows
pip install -r requirements-dev.txt                # 注意是 -dev
cp .env.example .env        # 填上自己的值，DEV=true
uvicorn app.main:app --reload --port 8080
```

`requirements-dev.txt` 比 `requirements.txt` 多一個 `aiosqlite` —— 測試跑 SQLite
而不是 Postgres。**容器只裝 `requirements.txt`**，那份不會有測試用的東西。

測試指令（明列模組，不能用 `discover`）見根目錄 [`AGENTS.md`](../AGENTS.md) 的「指令」。

共用模組在容器裡靠 `PYTHONPATH=/srv/shared` 解析，本機直接跑 uvicorn 時由
`app/__init__.py` 把 `../backend` 插進 `sys.path`。兩邊是**同一份檔案**，不是複本
—— 不要為了方便在 `cloud/` 底下複製一份。

`DEV=true` 只放寬 session cookie 的 `Secure` 旗標，讓 `http://127.0.0.1` 測得起來。
**正式環境不要打開。**

本機開發若要真的跑 OAuth，Google Console 要另外加一組重新導向 URI
`http://127.0.0.1:8080/auth/callback`，並把 `.env` 的 `BASE_URL` 改成同一個位址。

---

## 六、端點與認證

端點都定義在 `app/main.py`，形狀對齊本機後端（`/api/snapshot` 多 `version` /
`freshness` / `capabilities`）。三種身分：

- 瀏覽器端點認 session cookie；原生 App 走 `/auth/mobile/*`，以一次性登入碼＋PKCE 兌換 bearer。
- `/api/agent/*` 只認 `Authorization: Bearer <agent token>`。
- 本機 App 在 `cloud.enabled=true` 時以 agent token 呼叫寫入 API（雙重認證）。

**兩個方向都擋**，見 `test_agent_auth.py` / `test_writes.py` / `test_trades.py`。
寫入端點版本不符回 **409**（中文 detail）。

手動戳一下（把 `<TOKEN>` 換成明文）：

```bash
curl -X POST https://<服務網址>/api/agent/heartbeat \
  -H "Authorization: Bearer <TOKEN>"
```

### 對外 bot API

`app/bot_app.py` 是**另一個** FastAPI app（`uvicorn app.bot_app:app`，Compose 的 `bot`
服務、另一個連接埠），給 Grok 之類的機器人記帳用，也是唯一可以放上公網的入口。
它只有 `/healthz`、`/mcp`（MCP，無狀態 JSON-RPC）與 `/v1/*`（同一批工具的 REST 版），
不掛前端、沒有登入流程、沒有 `/api/*`。設了 `BOT_BASE_URL` 才多出 `/oauth/*` 與
`/.well-known/*`，給只能走 OAuth 的 bot 用（client_id 是 token id、client_secret 是
`mwb_` 明文，換到的 access token 就是同一把 token）。

- 第三套憑證：`mwb_` 開頭的 bot token，資料庫只存 SHA-256，每把有自己的 scope，
  可單獨撤銷。**三套憑證互不相通**（`test_bot_app.py` 的 `CredentialIsolationTest`）：
  bot token 打主服務的 `/api/*` 一律 401，session 與 agent token 打 bot app 也一律 401。
- 簽發沒有 HTTP 端點，只能在主機上跑 CLI，明文只印一次：

  ```bash
  docker compose exec app python -m app.bot_tokens issue --label grok --scopes ledger:read,ledger:write
  docker compose exec app python -m app.bot_tokens list
  docker compose exec app python -m app.bot_tokens revoke bot-xxxxxxxx
  ```

- 只做記帳：沒有下單、移除持倉、派 job 的工具。寫入有限流（每把 token 每分鐘 30 次）、
  冪等鍵與稽核列（`bot_action`）；bot 只能刪改自己建立的紀錄（`bot_record`）。
- 工具用 `bot_registry.tool` 登記在 `bot_tools_*.py`；傳輸層只透過 `bot_dispatch` 呼叫。

設計見 [`docs/bot-api-design.md`](../docs/bot-api-design.md)，啟用、Funnel 與驗收步驟見
[`docs/selfhost-macos.md`](../docs/selfhost-macos.md) 第 8 節。

---

## 七、資料遷移

把純本機的資料搬上一個新建的服務時，在**本機後端目錄**（有 `config.ini` 與
`data/portfolio.json` / `trades.jsonl` 的那台）跑一次：

```bat
cd backend
python tools/cloud_migrate.py --check
python tools/cloud_migrate.py --push
python tools/cloud_migrate.py --check
```

- `--check`：只比對持倉／現金／交易 id，不寫入。
- `--push`：upsert 持倉與交易；交易**不會**對持倉再跑一次 `apply`（流水帳已反映在 portfolio）。匯入帶剛讀到的 `version`，工具拒絕匯入 schema 13 以下的服務。
- `--push --prune`：額外刪掉雲端多出來的**持倉／現金**；**不 prune 交易**。

然後在本機 `config.ini`：

```ini
[cloud]
enabled = true
base_url = https://<服務網址>
agent_token = <明文 token>
```

重啟本機 App／後端：agent 會推行情、拉 portfolio 快取；本機寫入會 proxy 到雲端。

Schema 由服務啟動時的 SQLAlchemy `create_all` 建立；沒有獨立 Alembic 步驟。
**`create_all` 只會建還不存在的表，永遠不會 ALTER 已存在的表** —— 所以在
`models.py` 加欄位時，`db.py` 的 `_ADDED_COLUMNS` 也要補一行，否則正式
Postgres 上那一欄不存在，第一個 SELECT 就 `UndefinedColumn`（而測試每次重建
SQLite，全綠）。

出事要退回純本機的話：`enabled = false` ＋ `npm run app:fresh`。本機 JSON
是 agent 每 30 秒拉下來的快取，不會是空的。細節見根目錄 `README.md` 第八章。

## 八、安全備忘

- 白名單擋在**建立使用者之前**，非白名單帳號不會在資料庫留下任何東西。
- `current_user` 每次都會重驗一次 email，改掉 `ALLOWED_EMAIL` 後舊 cookie 立刻失效。
- CORS 只允許 `BASE_URL` 一個來源，且 `allow_credentials=True`（cookie 需要）。
  本機後端那份只收 App 自己的前端（Tauri／Vite dev），身分靠啟動權杖標頭而不是
  cookie（`backend/local_guard.py`），兩邊的威脅模型不同，不要照抄。
- 缺任何一個必要環境變數，服務會**直接拒絕啟動**而不是半殘地跑 —— 少一個
  `SESSION_SECRET` 就等於 cookie 可以被偽造。
- 樂觀鎖：持倉／交易寫入必帶 `version`，衝突不自動合併。
- JSON 請求在解析前限制為 2 MiB（`app/body_limit.py`）；健康檢查對外只回固定訊息。
