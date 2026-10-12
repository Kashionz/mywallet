# macOS 家用主機自架（私人 VPN）

網頁與 PostgreSQL 都在家用 Mac；手機、桌面電腦透過私人 VPN 連線。`[cloud] enabled = true` 仍表示使用集中式資料庫，只是資料庫放在家裡。券商、銀行與集保連線仍留在原本的 Windows 桌面 App，不放入自架容器。

```text
手機 Safari／桌面 App → Tailscale 私人網路 → Mac 的 HTTPS Serve
                                             ↓
                                     127.0.0.1:18756
                                             ↓
                                FastAPI＋React → PostgreSQL volume
```

## 目前的部署

- 自架專案在 Mac 的 `~/mywallet-home`：只放明列的原始檔與私有設定，沒有券商設定、憑證、資產快取或 Git 歷史。Mac 桌面版的建置目錄是 `~/mywallet-desktop`。
- 私人網址 `https://kashionzmac-mini.tail46e601.ts.net`，由 Tailscale Serve 轉到 `127.0.0.1:18756`。容器環境是 OrbStack，資料庫是 PostgreSQL 18。
- 備份在 `~/mywallet-home/cloud/selfhost/backups/`（目錄 0700、檔案 0600）。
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
依指令提示啟用 tailnet HTTPS，記下實際顯示的 `https://<主機名稱>.<私人網路名稱>.ts.net`，下方均使用此網址。這裡使用的是私人 **Serve**，不要改成公開的 Funnel。HTTPS 憑證由 Tailscale 配置，`--bg` 使 Serve 設定在重啟後延續；macOS GUI 版本可分享連接埠。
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

驗證還原完成後，先停止原 app，再啟動 recovery app，避免 `18756` 連接埠衝突。資料寫入家中的 PostgreSQL；Google 登入仍使用 Google，選用的 AI 分析仍會傳送分析輸入給 AI 服務。

## 7. Mac 原生遠端桌面版

Mac 桌面 App 可作為遠端客戶端：內嵌同一份前端，透過原生 HTTPS 客戶端連到家用服務，取得 Windows 桌面同步端提供的行情。Mac 不啟動 Python、不讀券商設定、不推送行情或 agent 心跳，券商憑證仍留在 Windows。Windows 關機或同步 App 未執行時，Mac 與手機都會顯示最後一次行情，並提示「桌面同步目前離線，行情最後更新於…」。可用的遠端同步操作見 [`remote-sync-tools.md`](remote-sync-tools.md)。

在含最新程式與鎖定套件的完整桌面原始碼目錄（`~/mywallet-desktop`）建置：

```bash
npm ci
npm run app:build:remote -- --url https://kashionzmac-mini.tail46e601.ts.net
```

建置工具一起設定 Rust 的 `remote-client` feature、服務網址與前端遠端模式，產出 `.app` 與 `.dmg`。安裝資源為空，不包 Python、設定、資料或備份；原生 HTTP 權限只准指定 HTTPS 來源的 `/api/**` 與 `/auth/mobile/exchange`，禁止跨來源重新導向，沒有放寬本機或伺服器 CORS。DMG 由原生 `hdiutil` 製作與驗證，避免 SSH 建置要求 Finder 自動化權限。產物是自行建置的 ad-hoc 簽章，未經 Apple Developer 帳號公證。

開啟 App，按「使用 Google 登入」，系統瀏覽器完成驗證後允許返回 MyWallet。回呼只含短效一次性碼，App 以本次 PKCE verifier 兌換 session bearer；遠端桌面 bearer 只留在記憶體，完全結束 App 後需重新登入，關閉視窗收到系統匣則保留本次登入。Mac 與 Windows 均需保持 Tailscale 連線，Windows MyWallet 需執行才會提供新的券商行情。

## 未結：舊 Fly.io 資源

服務原本部署在 Fly.io，已於 2026-10-03 搬到家用 Mac 並停機。以下是當時的狀態，處理完就刪掉這一節：

- 舊的 `mywallet-cloud` 與 `mywallet-db` 已停機並關閉自動喚醒與重啟，但 App、機器與資料磁碟 `vol_4m39x566zq3wd9zv`（另有保留期 5 天的快照）尚未刪除 —— 那仍是一份留在雲端的資產資料副本。
- 遷移時舊資料庫的內部 SSH 私鑰曾回顯於工具輸出，尚未輪替。舊資料庫不能直接重新啟動：要嘛永久刪除，要嘛先輪替金鑰。
