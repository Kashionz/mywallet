# MyWallet 雲端服務

**目前正式服務已遷移至 Mac 自架（OrbStack + Tailscale），Fly.io 已停用。** 更新流程與既有服務位置見 [`docs/selfhost-macos.md`](../docs/selfhost-macos.md) 與 [`docs/remote-sync-tools.md`](../docs/remote-sync-tools.md)。下方 Fly.io 部署章節保留作歷史參考，重新部署應以 Mac 為目標。

讓你從另一台電腦查看與**管理**資產配置。設計見
[`../docs/cloud-sync-design.md`](../docs/cloud-sync-design.md)。

> **這個服務不碰券商，也不存任何憑證。** `requirements.txt` 裡不會出現任何券商
> SDK —— 券商連線只能從持有憑證的那台電腦發出。這是刻意的限制，不要為了方便而放寬。

**已部署上線。** 本機 `config.ini` 的 `[cloud] enabled = true`、`base_url` 指向自有網域。

| 能力 | 狀態 |
|---|---|
| 身分（Google、email 白名單）、健康檢查 | 已上線 |
| 持倉／現金／目標／交易／負債／消費紀錄（Postgres SoT） | 已上線；自訂消費分類需 schema 7 |
| Snapshot 重算、agent 推 market／history、agent 拉 portfolio | 已上線 |
| 遠端記帳與持股寫入（`version` 樂觀鎖、`capabilities.edit=true`） | 已上線 |
| 遷移 `cloud_migrate.py`（含交易列 upsert，不 re-apply 持倉） | 已上線 |
| 遠端請本機同步券商的指令佇列（階段 6） | 已實作，**要部署新版才會出現** |

## Schema 版本

`app/schema.py` 的 `SCHEMA_VERSION` 是雲端與本機的版本協商：雲端在**每一個
agent 端點**回報它，本機比對 `cloud_agent.REQUIRED_CLOUD_SCHEMA`，落後時在 UI
上講出來。這是為了取代「發現欄位被丟掉之後在本機補一個 workaround」那個模式
—— 已經發生過三次（`dueAckDate`、`termMonths`、舊映像對 POST 回 405）。

部署後確認實際上線的是哪一版：

```bash
curl https://<你的網域>/api/health     # {"ok":true,...,"schemaVersion":N}
```

**加欄位或端點時記得 +1**，版本紀錄就寫在 `app/schema.py` 的 docstring 裡。

---

## 一、Google OAuth 用戶端

到 [Google Cloud Console](https://console.cloud.google.com/apis/credentials) 建一個專案，
然後「建立憑證 → OAuth 用戶端 ID → 網頁應用程式」：

| 欄位 | 值 |
|---|---|
| 已授權的 JavaScript 來源 | `https://wallet.kashionzarchive.com` |
| 已授權的重新導向 URI | `https://wallet.kashionzarchive.com/auth/callback` |
| 已授權的重新導向 URI（iOS 殼） | `https://wallet.kashionzarchive.com/auth/mobile/callback` |

第二條 URI 給原生殼的 mobile OAuth（系統瀏覽器 → deep link `mywallet://auth/callback`）。  
只做瀏覽器版可以不登記，但一裝 iOS App 就會 400。

同意畫面設成「外部」但**發布狀態留在「測試中」**，並把自己的 Google 帳號加進測試使用者。
這樣就算白名單哪天出包，Google 那一關也還擋著 —— 兩道鎖比一道好。

拿到 Client ID 與 Client Secret。**Secret 不要貼進任何檔案或對話**，等一下直接設成 Fly 的 secret。

---

## 二、部署

```bash
cd cloud
fly launch --no-deploy --name mywallet-cloud    # 已有 fly.toml，選擇沿用
fly postgres create --name mywallet-db --region nrt
fly postgres attach mywallet-db                  # 會自動注入 DATABASE_URL
```

設定機密（這幾個值不會進版控，也不會出現在 `fly.toml`）：

```bash
fly secrets set \
  ALLOWED_EMAIL="你的@gmail.com" \
  GOOGLE_CLIENT_ID="xxxx.apps.googleusercontent.com" \
  GOOGLE_CLIENT_SECRET="貼在這裡" \
  SESSION_SECRET="$(python -c 'import secrets;print(secrets.token_urlsafe(48))')"
```

### agent token

本機 agent 用它推送行情與歷史。**雲端只存 sha256，明文只存在本機的 `config.ini`。**
沒有任何介面會顯示它 —— 自己在終端機產一次，兩個值各貼一個地方：

```bash
python -c "import secrets,hashlib;t=secrets.token_urlsafe(32);print('明文:',t);print('雜湊:',hashlib.sha256(t.encode()).hexdigest())"

fly secrets set AGENT_TOKEN_HASH="上面印出來的雜湊"
```

明文貼進本機 `backend/config.ini` 的 `[cloud] agent_token`。弄丟了就重產一次，
兩邊一起換 —— 沒有找回明文的方法，這是刻意的。

`AGENT_TOKEN_HASH` 列在啟動檢查的必要項目裡，所以**要先 `fly secrets set` 再
`fly deploy`**，否則服務會拒絕啟動。少了它 agent 端點會全數 401，而遠端顯示的
數字會停在最後一次成功推送 —— 那正是「半殘地跑起來」。

### AI 財務健檢（選用）

瀏覽器版要啟用總覽頁的 AI 健檢，再加上 OpenAI 金鑰：

```bash
fly secrets set OPENAI_API_KEY="你的 OpenAI API Key" OPENAI_MODEL="gpt-5.6-terra"
```

`OPENAI_API_KEY` 不是服務啟動的必要條件；未設定時只有 AI 健檢按鈕會提示尚未啟用，
帳務、行情與同步仍正常運作。金鑰只留在雲端後端，不會傳到瀏覽器。成功結果會保存
在 `ai_analysis_record`，每位使用者最多保留 20 份；分析輸入包含最近 12 個月的消費
品項與備註，但不包含商家，只保存模型輸出而不保存分析輸入。

自訂網域與憑證：

```bash
fly certs add wallet.kashionzarchive.com
fly certs show wallet.kashionzarchive.com   # 照指示到 DNS 加 A / AAAA / CNAME
```

### 部署指令（注意：在 repo 根執行，不是在 cloud/）

```bash
cd ..                                    # repo 根
fly deploy --config cloud/fly.toml .
```

build context 是 **repo 根目錄**，因為 `Dockerfile` 要 `COPY` 本機 `backend/`
底下的共用模組（`portfolio.py` / `fees.py` / `brokers.py` / `trade_logic.py`）——
雲端與本機用同一份計算／記帳邏輯，不是複製貼上兩份。在 `cloud/` 底下直接
`fly deploy` 會找不到 `backend/`，那是預期行為，所以結尾那個 `.` 不能省。

兩個路徑的解析基準**不一樣**，這裡踩過一次：

| 東西 | 相對誰 |
|---|---|
| `fly deploy` 的位置參數（build context） | 你執行指令的位置 |
| `fly.toml` 的 `build.dockerfile` | **`fly.toml` 所在的目錄** |

所以 `fly.toml` 裡要寫 `dockerfile = 'Dockerfile'`（＝`cloud/Dockerfile`）。寫成
`'cloud/Dockerfile'` 會被解析成 `cloud/cloud/Dockerfile`，`fly deploy` 直接報
「dockerfile not found」。

context 變大意味著 repo 根的 **`.dockerignore` 是必要的**，不是最佳化：沒有它，
`node_modules`、`src-tauri/target`（好幾 GB）、以及 `backend/config.ini` 與券商
log 裡的身分證字號都會被打包進 build context。**`.gitignore` 擋不住 Docker。**

---

## 三、部署後的驗證

```bash
curl https://wallet.kashionzarchive.com/api/health
curl https://wallet.kashionzarchive.com/api/health/db     # 資料庫連得上嗎
curl -i https://wallet.kashionzarchive.com/api/me         # 應為 401
```

然後用瀏覽器開 `https://wallet.kashionzarchive.com/auth/login`：

1. 用白名單那個 Google 帳號登入 → 應該導回首頁，`/api/me` 回你的 email。
2. **用另一個 Google 帳號登入 → 應該看到 403「這個帳號沒有存取權限」**，而且資料庫裡不會多出任何一列。這一項一定要親自試過。

---

## 四、本機開發

```bash
cd cloud
python -m venv .venv && .venv/Scripts/activate     # Windows
pip install -r requirements-dev.txt                # 注意是 -dev
cp .env.example .env        # 填上自己的值，DEV=true
uvicorn app.main:app --reload --port 8080
```

`requirements-dev.txt` 比 `requirements.txt` 多一個 `aiosqlite` —— 測試跑 SQLite
而不是 Postgres。**容器只裝 `requirements.txt`**，那份不會有測試用的東西。

跑測試：

```bash
.venv/Scripts/python -m unittest test_auth test_agent_auth test_snapshot test_import test_trades test_writes -v
```

共用模組（`portfolio.py` / `fees.py` / `brokers.py` / `trade_logic.py`）在容器裡靠
`PYTHONPATH=/srv/shared` 解析，本機直接跑 uvicorn 時由 `app/__init__.py` 把
`../backend` 插進 `sys.path`。兩邊是**同一份檔案**，不是複本 —— 不要為了方便在
`cloud/` 底下複製一份。

`DEV=true` 只放寬 session cookie 的 `Secure` 旗標，讓 `http://127.0.0.1` 測得起來。
**正式環境不要打開。**

本機開發若要真的跑 OAuth，Google Console 要另外加一組重新導向 URI
`http://127.0.0.1:8080/auth/callback`，並把 `.env` 的 `BASE_URL` 改成同一個位址。

---

## 五、目前的端點

| 方法 | 路徑 | 說明 |
|---|---|---|
| GET | `/api/health` | 服務活著嗎 |
| GET | `/api/health/db` | 資料庫連得上嗎 |
| GET | `/auth/login` | 導去 Google（瀏覽器 cookie） |
| GET | `/auth/callback` | Google 回呼，驗白名單後發 session cookie |
| GET | `/auth/mobile/login` | 原生殼 OAuth 起點（`?state=`） |
| GET | `/auth/mobile/callback` | 簽發 bearer，303 → `mywallet://auth/callback` |
| POST | `/auth/logout` | 清除 cookie；若有 Bearer 則撤銷 |
| GET | `/api/me` | 目前登入者（未登入回 401） |
| GET | `/api/snapshot` | 與本機形狀相同，多 `version` / `freshness` / `capabilities`（`edit: true`） |
| GET | `/api/history?days=` | 對齊本機 `history.load()` |
| GET | `/api/brokers` | 共用 `brokers.py` 的清單 |
| GET | `/api/trades` | 交易列表 |
| POST | `/api/trades/preview` | 記帳試算（不寫入） |
| POST | `/api/trades` | 記帳（扣加持倉；body 含 `version`） |
| DELETE | `/api/trades/{id}` | 刪除紀錄（**不**還原持倉） |
| POST | `/api/targets` | 目標比例（`version`） |
| POST/PUT/DELETE | `/api/stocks…` | 持股 CRUD（`version`） |
| POST/PUT/DELETE | `/api/cash…` | 現金 CRUD（`version`） |
| POST | `/api/portfolio/apply` | 券商 sync apply 批次寫入（`version`） |
| POST | `/api/agent/heartbeat` | 心跳 |
| POST | `/api/agent/state` | 整批替換報價與 envelope（**不**覆寫持倉） |
| POST | `/api/agent/history` | 每日淨值，同一天覆蓋 |
| POST | `/api/agent/import` | 持倉＋可選 `trades` 遷移（交易只 upsert，不 re-apply；`prune` 只動持倉） |
| GET | `/api/agent/export` | 原始持倉＋交易，給 `cloud_migrate --check` |
| GET | `/api/agent/portfolio` | agent 拉快取：portfolio + version + trades |

寫入端點版本不符回 **409**（中文 detail）。`/api/agent/*` 只認
`Authorization: Bearer <agent token>`；瀏覽器端點認 session cookie。本機 App 在
`cloud.enabled=true` 時以 agent token 呼叫寫入 API（雙重認證）。**兩個方向都擋**，
見 `test_agent_auth.py` / `test_writes.py` / `test_trades.py`。

手動戳一下（把 `<TOKEN>` 換成明文）：

```bash
curl -X POST https://wallet.kashionzarchive.com/api/agent/heartbeat \
  -H "Authorization: Bearer <TOKEN>"
```

---

## 六、部署後：資料遷移（ops）

服務起來且 agent token 設好之後，在**本機後端目錄**（有 `config.ini` 與
`data/portfolio.json` / `trades.jsonl` 的那台）跑一次：

```bat
cd backend
python tools/cloud_migrate.py --check
python tools/cloud_migrate.py --push
python tools/cloud_migrate.py --check
```

- `--check`：只比對持倉／現金／交易 id，不寫入。
- `--push`：upsert 持倉與交易；交易**不會**對持倉再跑一次 `apply`（流水帳已反映在 portfolio）。
- `--push --prune`：額外刪掉雲端多出來的**持倉／現金**；**不 prune 交易**。

然後在本機 `config.ini`：

```ini
[cloud]
enabled = true
base_url = https://wallet.kashionzarchive.com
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

首次建置仍須：`fly launch` / Postgres / secrets / Google OAuth / DNS 憑證 ——
見上方「二、部署」。部署指令（repo 根）：

```bash
fly deploy --config cloud/fly.toml .
```

## 七、安全備忘

- 白名單擋在**建立使用者之前**，非白名單帳號不會在資料庫留下任何東西。
- `current_user` 每次都會重驗一次 email，改掉 `ALLOWED_EMAIL` 後舊 cookie 立刻失效。
- CORS 只允許 `BASE_URL` 一個來源，且 `allow_credentials=True`（cookie 需要）。
  本機後端那份只收 App 自己的前端（Tauri／Vite dev），身分靠啟動權杖標頭而不是
  cookie（`backend/local_guard.py`），兩邊的威脅模型不同，不要照抄。
- 缺任何一個必要環境變數，服務會**直接拒絕啟動**而不是半殘地跑 —— 少一個
  `SESSION_SECRET` 就等於 cookie 可以被偽造。
- 樂觀鎖：持倉／交易寫入必帶 `version`，衝突不自動合併。
