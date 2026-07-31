# MyWallet 雲端服務

讓你從另一台電腦查看與管理資產配置。設計見 [`../docs/cloud-sync-design.md`](../docs/cloud-sync-design.md)。

> **這個服務不碰券商，也不存任何憑證。** `requirements.txt` 裡不會出現任何券商
> SDK —— 券商連線只能從持有憑證的那台電腦發出。這是刻意的限制，不要為了方便而放寬。

目前是**第一階段：只做身分**。Google 登入、單一 email 白名單、健康檢查。
持股／現金／指令佇列在後續階段。

---

## 一、Google OAuth 用戶端

到 [Google Cloud Console](https://console.cloud.google.com/apis/credentials) 建一個專案，
然後「建立憑證 → OAuth 用戶端 ID → 網頁應用程式」：

| 欄位 | 值 |
|---|---|
| 已授權的 JavaScript 來源 | `https://wallet.kashionzarchive.com` |
| 已授權的重新導向 URI | `https://wallet.kashionzarchive.com/auth/callback` |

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

自訂網域與憑證：

```bash
fly certs add wallet.kashionzarchive.com
fly certs show wallet.kashionzarchive.com   # 照指示到 DNS 加 A / AAAA / CNAME
fly deploy
```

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
pip install -r requirements.txt
cp .env.example .env        # 填上自己的值，DEV=true
uvicorn app.main:app --reload --port 8080
```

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
| GET | `/auth/login` | 導去 Google |
| GET | `/auth/callback` | Google 回呼，驗白名單後發 session |
| POST | `/auth/logout` | 清除 session |
| GET | `/api/me` | 目前登入者（未登入回 401） |

---

## 六、安全備忘

- 白名單擋在**建立使用者之前**，非白名單帳號不會在資料庫留下任何東西。
- `current_user` 每次都會重驗一次 email，改掉 `ALLOWED_EMAIL` 後舊 cookie 立刻失效。
- CORS 只允許 `BASE_URL` 一個來源，且 `allow_credentials=True`（cookie 需要）。
  本機後端那份 `allow_origins=["*"]` 是因為它只綁 127.0.0.1，不要照抄過來。
- 缺任何一個必要環境變數，服務會**直接拒絕啟動**而不是半殘地跑 —— 少一個
  `SESSION_SECRET` 就等於 cookie 可以被偽造。
