# macOS 家用主機自架（私人 VPN）

網頁與 PostgreSQL 都在家用 Mac；手機、桌面電腦透過私人 VPN 連線。`[cloud] enabled = true` 仍表示使用集中式資料庫，只是資料庫放在家裡。券商、銀行與集保連線仍留在原本的 Windows 桌面 App，不放入自架容器。

```text
手機 Safari／桌面 App → Tailscale 私人網路 → Mac 的 HTTPS Serve
                                             ↓
                                     127.0.0.1:18756
                                             ↓
                                FastAPI＋React → PostgreSQL volume
                                             ↑
機器人（Grok 等）→ 公網 → Tailscale Funnel → 127.0.0.1:18757（bot API，選用，見第 8 節）
```

## 目前的部署

- 自架專案在 Mac 的 `~/mywallet-home`：只放明列的原始檔與私有設定，沒有券商設定、憑證、資產快取或 Git 歷史。Mac 桌面版的建置目錄是 `~/mywallet-desktop`。
- 私人網址 `https://kashionzmac-mini.tail46e601.ts.net`，由 Tailscale Serve 轉到 `127.0.0.1:18756`。容器環境是 OrbStack，資料庫是 PostgreSQL 18。
- 對外 bot API 在 `https://kashionzmac-mini.tail46e601.ts.net:8443`，由 Tailscale Funnel 轉到 `127.0.0.1:18757`（第 8 節）。`.env` 設了 `BOT_BASE_URL`，所以 OAuth 端點是開的；Grok 的自訂連接器已用它連上。
- 備份在 `~/mywallet-home/cloud/selfhost/backups/`（目錄 0700、檔案 0600）。更新前另存的程式碼在 `~/mywallet-home-code-backups/`（刻意放在專案目錄外，才不會進 Docker build context）。
- Windows 桌面版的兩份 `config.ini`（`backend/config.ini` 與 Tauri AppData）`[cloud] base_url` 都指向這個網址。

## 1. Mac 準備

- 啟動可正常執行 Docker Compose 的容器環境（OrbStack 實測可用；也可安裝 [Docker Desktop for Mac](https://docs.docker.com/desktop/setup/install/mac-install/)）。
- 安裝 [Tailscale for macOS](https://tailscale.com/download/mac)，手機與桌面電腦也安裝 Tailscale，登入同一個私人網路。確認網路存取規則只允許自己的裝置；未加入 VPN 的裝置不應能連線。
- Mac 需有 `python3`，部署工具只使用 Python 標準庫。把專案完整帶到 Mac，但不要複製桌面版 `backend/config.ini`、`backend/data/`、憑證與券商 log。
- SSH 協助需要在「系統設定 → 一般 → 共享 → 遠端登入」開啟。使用既有 SSH 金鑰或由自己在終端機授權，不在對話傳送密碼、私鑰或 OAuth secret。Tailscale 的登入與 macOS 網路延伸模組核准需由使用者在 Mac 完成。
- 設定容器環境與 Tailscale 在登入時啟動；Mac 接電時避免自動睡眠。容器環境通常需要使用者登入後才啟動，不能只依靠容器的 restart policy。
- PostgreSQL 的 Docker volume 在容器環境的虛擬磁碟內。重建 app 不會刪除它；重設容器環境、移除 volume 或 `down --volumes` 會刪資料。另存備份到其他磁碟。

若不知道 SSH 使用者與主機名稱，可在 Mac 終端機執行 `whoami` 與 `scutil --get LocalHostName`，組成 `<使用者>@<主機名稱>.local`。跨網路連線需另外確認可達位址。

## 2. 確認私人 HTTPS 網址

在 Mac 終端機執行（此時目標服務還未啟動亦可先設定）：

```bash
tailscale serve --bg --https=443 http://127.0.0.1:18756
tailscale serve status
```

若找不到 `tailscale` 指令，可改用 `/Applications/Tailscale.app/Contents/MacOS/Tailscale`。
依指令提示啟用 tailnet HTTPS，記下實際顯示的 `https://<主機名稱>.<私人網路名稱>.ts.net`，下方均使用此網址。這裡使用的是私人 **Serve**。**主服務（18756）不得 Funnel**：網頁、`/api/*` 與 `/api/agent/*` 只留在私人網路；唯一可以用 Funnel 公開的是 bot API 的連接埠（18757，見第 8 節），而且要用另一個 HTTPS 連接埠，不能跟這裡的 443 共用。HTTPS 憑證由 Tailscale 配置，`--bg` 使 Serve 設定在重啟後延續；macOS GUI 版本可分享連接埠。
參考：[Serve 官方說明](https://tailscale.com/docs/reference/tailscale-cli/serve)。

## 3. 初始化私有設定

在 Mac 的專案根目錄：

```bash
python3 scripts/selfhost.py init
python3 scripts/selfhost.py check
```

初始化會詢問實際 HTTPS 網址、登入 email、Google OAuth Client ID／Secret、`AGENT_TOKEN_HASH` 與選用的既有 `SESSION_SECRET`。機密輸入不顯示，不需貼到對話；PostgreSQL 密碼與 session 金鑰會自動產生，設定檔以 0600 建立，已有檔案不會覆寫。

`cloud/selfhost/.env` 僅存於家用主機，Git 與 Docker context 都排除它。不要執行會印出全部機密的 `docker compose config`，使用工具的 `check` 或 `config --quiet`。

在 Google Cloud Console 的 OAuth 用戶端登記以下重新導向 URI：

```text
https://<主機名稱>.<私人網路名稱>.ts.net/auth/callback
https://<主機名稱>.<私人網路名稱>.ts.net/auth/mobile/callback
```

如 Console 要求 JavaScript 來源，也加上相同的 HTTPS origin。保持 Google email 白名單與測試使用者設定。URI 必須與 `.env` 的 `BASE_URL` 完全一致。OAuth 用戶端與 agent token 的建立方式見 [`cloud/README.md`](../cloud/README.md)。

## 4. 啟動：新建空資料或還原備份

**新建空資料**可以直接執行：

```bash
python3 scripts/selfhost.py up
```

**還原既有備份**（從別的 PostgreSQL 搬入、或災後重建）要用 custom 格式的完整資料庫備份，不從本機 JSON 快取推回去；完整備份能保留使用者 ID、流水帳、版本、session token 與其他資料表。從別的資料庫搬入時，先停止來源端所有寫入（桌面 App／agent 關閉，不再從瀏覽器或手機編輯），再用與來源相容的 `pg_dump`：

```bash
# 連線參數放在自己的私有環境或 .pgpass，不把密碼寫在指令中。
umask 077
pg_dump --format=custom --no-owner --no-privileges --file=mywallet-source.dump
```

Compose 使用 PostgreSQL 18；volume 掛在 `/var/lib/postgresql`，資料由映像存於 `18/docker` 子目錄。來源主版本若高於 18，先調整並驗證目標版本與 volume 掛載，不能使用舊版 `pg_dump` 讀新版來源。已有舊主版本 volume 的部署不能只修改 image；請用新專案與空 volume，透過備份還原升級。官方：[pg_dump](https://www.postgresql.org/docs/18/app-pgdump.html)、[Postgres Docker image](https://hub.docker.com/_/postgres)。

將備份放入 Mac 的 `cloud/selfhost/backups/`（0700 目錄、0600 檔案），只啟動空資料庫：

```bash
docker compose --env-file cloud/selfhost/.env -f cloud/selfhost/compose.yaml up -d --wait db
python3 scripts/selfhost.py restore cloud/selfhost/backups/mywallet-source.dump --confirm-restore
python3 scripts/selfhost.py up
```

還原工具要求 app 未執行、目標 public schema 沒有資料表、備份為 custom 格式，並使用單一交易；不覆蓋非空資料庫。若已誤先啟動 app，保留該資料庫，用新的 `--project-name mywallet-home-restored` 建立另一個空 volume，再還原，不用刪除舊 volume。

## 5. 驗收

```bash
curl --fail http://127.0.0.1:18756/api/health
curl --fail http://127.0.0.1:18756/api/health/db
curl --fail https://<主機名稱>.<私人網路名稱>.ts.net/api/health
```

- `schemaVersion` 與 `cloud/app/schema.py` 的 `SCHEMA_VERSION` 一致，資料庫健康檢查成功；未登入的 `/api/me` 與未帶憑證的 agent 端點應回 401。
- Mac 與手機 Safari（開啟 Tailscale）實際 Google 登入成功；手機關閉 VPN 後應無法連線。
- 還原備份後，比對持倉、現金、負債、歷史與所有流水帳的筆數、最新紀錄與持倉 version，先唯讀驗證再開始編輯。
- 桌面 App 的 `config.ini` 保留 `[cloud] enabled = true`，`base_url` 填私人 HTTPS 網址，agent token 與服務的 `AGENT_TOKEN_HASH` 相符，重新啟動 App。不要改本機 `8756` 的 API 門禁。
- 原生 iOS App 的 Rust 預設 URL（`src-tauri/src/lib.rs` 的 `CLOUD_URL_DEFAULT`）與 `tauri.ios.conf.json` 的 CSP 已指向私人網址，但尚未以它重建與實機驗收；要用 iOS App 需重建後再做 PKCE／裝置驗證的驗收（見 [`ios-build.md`](ios-build.md)）。手機 Safari 不受影響。

## 6. 備份、更新與復原

```bash
python3 scripts/selfhost.py backup
```

備份以二進位 custom 格式寫入 0600 的暫存檔，成功才改成 `.dump`；失敗不留看似完整的備份。密碼不出現在備份命令參數。定期把備份與私有設定以加密方式複製到其他磁碟，備份本身也含資產資料與登入憑證。

開發驗證可執行 `python3 scripts/verify_selfhost.py`：使用隨機隔離專案與佔位資料，實測啟動、HTTP 門禁、重啟持久化及備份還原，只清理自己建立的測試容器與 volume，不碰正式自架專案。

更新前先備份，再帶入新程式並執行 `python3 scripts/selfhost.py up`（只重建 app，沿用 PostgreSQL volume 與私有設定）。不使用 `down --volumes`。更新時的保留與比對做法見 [`remote-sync-tools.md`](remote-sync-tools.md) 的「更新」。部署是對外動作，需使用者授權。

復原時用新專案建立空資料庫，例如：

```bash
docker compose --project-name mywallet-home-recovery --env-file cloud/selfhost/.env -f cloud/selfhost/compose.yaml up -d --wait db
python3 scripts/selfhost.py --project-name mywallet-home-recovery restore cloud/selfhost/backups/<備份檔名>.dump --confirm-restore
```

驗證還原完成後，先停止原 app 與 bot，再啟動 recovery 專案，避免 `18756`／`18757` 連接埠衝突。還原工具在 app 或 bot 仍在執行時會拒絕動作。資料寫入家中的 PostgreSQL；Google 登入仍使用 Google，選用的 AI 分析仍會傳送分析輸入給 AI 服務。

## 7. Mac 原生遠端桌面版

Mac 桌面 App 可作為遠端客戶端：內嵌同一份前端，透過原生 HTTPS 客戶端連到家用服務，取得 Windows 桌面同步端提供的行情。Mac 不啟動 Python、不讀券商設定、不推送行情或 agent 心跳，券商憑證仍留在 Windows。Windows 關機或同步 App 未執行時，Mac 與手機都會顯示最後一次行情，並提示「桌面同步目前離線，行情最後更新於…」。可用的遠端同步操作見 [`remote-sync-tools.md`](remote-sync-tools.md)。

在含最新程式與鎖定套件的完整桌面原始碼目錄（`~/mywallet-desktop`）建置：

```bash
npm ci
npm run app:build:remote -- --url https://kashionzmac-mini.tail46e601.ts.net
```

建置工具一起設定 Rust 的 `remote-client` feature、服務網址與前端遠端模式，產出 `.app` 與 `.dmg`。安裝資源為空，不包 Python、設定、資料或備份；原生 HTTP 權限只准指定 HTTPS 來源的 `/api/**` 與 `/auth/mobile/exchange`，禁止跨來源重新導向，沒有放寬本機或伺服器 CORS。DMG 由原生 `hdiutil` 製作與驗證，避免 SSH 建置要求 Finder 自動化權限。產物是自行建置的 ad-hoc 簽章，未經 Apple Developer 帳號公證。

開啟 App，按「使用 Google 登入」，系統瀏覽器完成驗證後允許返回 MyWallet。回呼只含短效一次性碼，App 以本次 PKCE verifier 兌換 session bearer；遠端桌面 bearer 只留在記憶體，完全結束 App 後需重新登入，關閉視窗收到系統匣則保留本次登入。Mac 與 Windows 均需保持 Tailscale 連線，Windows MyWallet 需執行才會提供新的券商行情。

## 8. 對外 bot API（選用）

讓 Grok 之類的機器人直接記帳。設計與工具清單見 [`bot-api-design.md`](bot-api-design.md)。這是整套服務裡**唯一放上公網的入口**，所以它是另一個容器、另一個連接埠、另一套憑證：

- Compose 的 `bot` 服務與 app 用同一個映像，但跑的是 `app.bot_app`：只有 `/healthz`、`/mcp`、`/v1/*` 與選配的 OAuth 端點（8.4），沒有網頁、沒有 Google 登入、沒有 `/api/*`。它只拿到資料庫連線、`ALLOWED_EMAIL` 與兩個不是機密的 OAuth 設定，沒有 Google OAuth secret、session 金鑰、agent token 雜湊與 AI 金鑰。
- 只綁 `127.0.0.1:18757`（可用 `.env` 的 `BOT_PORT` 改；不可與 `SELFHOST_PORT` 相同）。
- 只認 `mwb_` 開頭的 bot token。session、agent token 打不進來；bot token 也打不到主服務。
- 只做記帳：沒有下單、沒有移除持倉、不派指令給桌面 App。bot 只能刪改它自己建立的紀錄。

> 以下步驟已在那台 Mac 上實際走過一遍（2026-10-13，Tailscale 1.102.4）：Funnel 開在 8443、Grok 連接器以 OAuth 連上並記了一筆。還沒驗的只有 8.5 最後一項（重新開機後 Funnel 與 Serve 的範圍不變）。照做時仍然每一步都先看 `tailscale funnel status` 的輸出再往下，結果與這裡寫的不同就停下來，不要猜。

### 8.1 啟動 bot 服務

更新程式後照第 6 節的流程（先備份）執行 `python3 scripts/selfhost.py up`，`bot` 會跟著 app 一起啟動。既有的 `.env` 不必改，沒有 `BOT_PORT` 就用 18757。

```bash
curl --fail http://127.0.0.1:18757/healthz      # {"ok":true}
curl -i http://127.0.0.1:18757/v1/tools         # 401
curl -i http://127.0.0.1:18757/api/health       # 404：主服務的路徑在這裡不存在
```

還沒簽發任何 token 之前，這個服務除了 `/healthz` 一律回 401；沒有設定 Funnel 之前，它只在這台 Mac 的 loopback 上。

### 8.2 用 Funnel 公開 bot 連接埠

Funnel 需要 tailnet 已啟用 HTTPS 與 MagicDNS，且存取控制政策授予這台 Mac `funnel` 節點屬性；第一次執行時依指令提示在管理後台核准。Funnel 只能用 443、8443、10000 三個連接埠。**443 已經是主服務的私人 Serve，不能拿來開 Funnel** —— Funnel 是整個連接埠一起公開的，開在 443 等於把網頁與 agent 端點放上公網。bot 用 8443：

```bash
tailscale funnel --bg --https=8443 http://127.0.0.1:18757
tailscale funnel status
```

`status` 應該顯示 8443 是 `(Funnel on)`、轉到 `127.0.0.1:18757`，而 443 仍然是 `(tailnet only)`、轉到 `127.0.0.1:18756`。只要 443 出現 Funnel 字樣、或 8443 指到 18756，立刻關掉再查原因：

```bash
tailscale funnel --https=8443 off
```

開啟後公網 DNS 要一段時間才會有這個主機名稱的紀錄，而且各家解析器不同步：實測時權威 DNS 與 Cloudflare 先有，Google 的 8.8.8.8 過了半小時還回「網域不存在」。先別急著判定失敗，用 `nslookup <主機名稱> ns1.dnsimple.com` 直接問權威 DNS。

參考：[Funnel 官方說明](https://tailscale.com/kb/1223/funnel)、[funnel 指令](https://tailscale.com/docs/reference/tailscale-cli/funnel)。

### 8.3 簽發 token

在 Mac 的專案根目錄執行。token 存在資料庫裡（只存 SHA-256），明文**只印這一次**：

```bash
docker compose --project-name mywallet-home --env-file cloud/selfhost/.env -f cloud/selfhost/compose.yaml \
  exec app python -m app.bot_tokens issue --label grok --scopes ledger:read,ledger:write
```

- 權限只給用得到的。只記收支就給 `ledger:read,ledger:write`；要讓它記交易、還款才加 `portfolio:read,portfolio:write`；`summary:read` 會讓 bot 讀到淨資產。讀出去的資料會進 bot 供應商那邊。
- 明文直接貼進 bot 的設定畫面，不要存檔、不要貼到對話或筆記。弄丟就撤銷重簽，沒有找回明文的方法。
- 一個 bot 一把 token，才能單獨撤銷。把上面指令的 `issue …` 換成 `list` 可以看每一把的權限與最後使用時間，換成 `revoke bot-xxxxxxxx` 立刻讓它失效。

### 8.4 在 Grok 設定

grok.com 的自訂連接器**沒有貼 bearer token 的欄位，只走 OAuth**，所以要先打開 bot API 的 OAuth 端點（設計與取捨見 [`bot-api-design.md`](bot-api-design.md) 的「OAuth」）。在 Mac 的 `cloud/selfhost/.env` 加一行 bot 對外的網址（含連接埠、不含路徑；不是機密），再重建：

```bash
BOT_BASE_URL='https://<主機名稱>.<私人網路名稱>.ts.net:8443'
```

```bash
python3 scripts/selfhost.py up
curl --fail http://127.0.0.1:18757/.well-known/oauth-authorization-server
```

沒有這一行時 `/oauth/*` 與 `/.well-known/*` 全部是 404。

在 grok.com/connectors 按 New Connector → Custom，網址填 `https://<主機名稱>.<私人網路名稱>.ts.net:8443/mcp`，接著在「需要 OAuth 憑證」的表單填：

| 欄位 | 值 |
|---|---|
| 客戶端 ID | 8.3 印出的 token id，`bot-xxxxxxxx` |
| 客戶端密鑰 | 8.3 印出的 `mwb_…` 明文 |
| 授權端點 | `https://<主機名稱>.<私人網路名稱>.ts.net:8443/oauth/authorize` |
| Token 端點 | `https://<主機名稱>.<私人網路名稱>.ts.net:8443/oauth/token` |
| 範圍 | 留空（權限照 token 本身） |
| 權杖驗證方法 | `client_secret_post` 或 `client_secret_basic`，伺服器兩種都收。**不要用預設的 `none`**，那樣 Grok 不送密鑰，換 token 會回 `invalid_client` |

授權碼只會轉址到 `BOT_OAUTH_REDIRECT_HOSTS` 列的主機（預設 `grok.com,x.ai`，含子網域）。Grok 實際的回呼網址是 `https://grok.com/connectors-oauth-exchange-code/`，預設值就涵蓋，不必另外設定。如果按下連接後看到「回呼網址的主機 … 不在允許清單」，把訊息裡的主機加進 `.env` 的 `BOT_OAUTH_REDIRECT_HOSTS`（逗號分隔、不加空白）再 `up` 一次；只加你認得的主機。

表單儲存成功只代表 OAuth 換到了 token；Grok 要等到對話裡第一次用到連接器才會打 `/mcp`。連上後 Grok 會列出這把 token 的權限用得到的工具。先請它記一筆小額支出，再到網頁確認真的出現、而且只出現一筆。

如果連接器不接受帶連接埠的網址，**不要把 bot 改到 443**；先停在這裡，另外安排一個獨立的公開入口再說。

不走 MCP 的機器人可以用 REST：`GET /v1/tools` 列工具、`POST /v1/tools/<工具名稱>`（body 是工具參數，寫入時可帶 `Idempotency-Key` 標頭避免重送重複記帳）、`GET /v1/openapi.json` 取得規格。三個都要同一把 Bearer token。

### 8.5 驗收

用**不在 tailnet 裡**的裝置測（例如手機關掉 Tailscale、改用行動網路）。在 tailnet 裡的電腦上直接 curl 走的是私人路徑，443 一定通，測不出東西；要從這種電腦測公網路徑，先查出公網的 A 紀錄，再用 `curl --resolve <主機名稱>:443:<公網 IP> --resolve <主機名稱>:8443:<公網 IP> …` 強制經過 Funnel 的入口：

```bash
curl --fail https://<主機名稱>.<私人網路名稱>.ts.net:8443/healthz        # {"ok":true}
curl -i -X POST https://<主機名稱>.<私人網路名稱>.ts.net:8443/mcp        # 401
curl -i https://<主機名稱>.<私人網路名稱>.ts.net:8443/api/health         # 404
curl -i https://<主機名稱>.<私人網路名稱>.ts.net:8443/                   # 404，沒有網頁
curl -m 10 https://<主機名稱>.<私人網路名稱>.ts.net/api/health           # 必須連不上
```

- 公網打得到 bot 的 `/healthz` 與 `/mcp`（沒帶 token 是 401，帶了才有回應）。
- **公網打不到主服務**：最後一行必須是連線失敗或逾時，不能拿到任何 HTTP 回應。拿得到就代表 443 被公開了，立刻 `tailscale funnel --https=443 off` 並檢查 `tailscale serve status`。
- 把 bot token 拿去打主服務（在 tailnet 內 `curl -H "Authorization: Bearer mwb_…" https://<主機名稱>.<私人網路名稱>.ts.net/api/snapshot`）應為 401；把 agent token 拿去打 bot 的 `/v1/tools` 也應為 401。
- 開了 OAuth 的話：`/.well-known/oauth-authorization-server` 回 200；`/oauth/authorize` 帶不在允許清單的 `redirect_uri` 回 400 而且**沒有 `Location`**；`/oauth/token` 沒帶密鑰回 `invalid_client`；主服務（18756）上這些路徑都是 404。
- 讓 bot 記一筆之後對帳：`bot_action` 多一列（含冪等鍵）、`bot_record` 登記了那筆的 id、`api_token.last_used_at` 有更新，收支只多一筆。順便看那筆的 `kind`——bot 可能把支出記成收入。
- 重新開機後再看一次 `tailscale funnel status` 與 `tailscale serve status`，兩者都還在、範圍沒有變。

### 8.6 停用

依影響範圍由小到大：撤銷那一把 token（`revoke`）；關掉公開入口（`tailscale funnel --https=8443 off`）；停掉服務（上面的 `docker compose …` 指令把 `exec app …` 換成 `stop bot`）。三者互不影響網頁與桌面同步。bot 寫過的每一筆都留在 `bot_action` 表，可以對帳。
