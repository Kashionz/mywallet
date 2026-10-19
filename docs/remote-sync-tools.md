# Mac 與手機的遠端同步

Mac 原生 App 與手機瀏覽器共用同一份同步介面；家用 Mac 的服務只搬運指令與結果，券商、幣安、銀行及集保的實際存取由 Windows MyWallet 執行。Windows 需安裝新版並保持 App 與 Tailscale 開啟。

| 功能 | 遠端操作 | 留在 Windows 的步驟 |
| --- | --- | --- |
| 行情 | 「立即更新」請 Windows 重抓並推送 | 券商登入與行情來源設定 |
| 永豐庫存 | 預覽差異、勾選套用與股息匯入 | 移除已無部位的批次 |
| 富邦庫存 | 預覽差異、勾選套用（富邦沒有股利資料） | 移除已無部位的批次 |
| 永豐成交 | 「同步紀錄」，保存當日成交 | 券商登入 |
| 幣安現貨 | 切換同步來源、預覽、填新增幣種成本並套用 | 唯讀金鑰設定、移除批次 |
| 銀行現金／信用卡 | 「同步帳戶／負債」查詢差異並更新已綁定列 | 首次綁定、新增、解除、密碼與 OTP |
| 集保庫存 | 對帳、確認券商代號對應 | 集保登入與 OTP |
| 刷卡明細 | 讀取已保存明細、勾選匯入收支 | 銀行首次登入、查回新的明細 |

永豐、富邦交割戶與有效的集保 token 可直接查詢（券商要已登入，或開著該券商的自動登入）。玉山與國泰只使用 Windows 最近取得、尚未過期的記憶體快照；過期後回 Windows 重新查詢。遠端介面不收密碼或 OTP，佇列的參數白名單會再次拒絕這些欄位。

## 相容性與資料保護

- 家用服務 schema 14 宣告 `remoteSyncTools`，`brokerActions` 維持 false；舊服務不顯示新增入口，沒有放寬 CORS 或本機 API 門禁。
- 新 Windows agent 用 `kinds` 宣告可執行的指令，舊 agent 只領原有庫存指令。尚未更新 Windows 或同步端離線時，新增指令直接回明確錯誤。
- 同類新指令未完成時拒絕重送；前端也共用正在等待的查詢，避免掛載 effect 重跑造成兩筆銀行／券商查詢。完成結果不快取。
- 新指令先拉最新雲端 SoT，再執行。現金、幣安與明細查詢回傳開始比對時的 version，套用固定帶該版，不跟著背景 snapshot 升版；版本不同先中止，現金與持倉寫入仍有服務端樂觀鎖。
- 現金與信用卡只更新已綁定的來源列，移除持倉的參數仍不存在。金額由 Windows 查回的資料決定。
- 信用卡逐筆寫入與收支匯入可能部分完成；指令逾時只表示未收到回報，必須重新讀取資料，不能宣稱沒有寫入或直接重送。

## 驗證

離線 Python 測試使用替身，E2E 攔截所有 API；不以真實券商／銀行帳號驗證。`scripts/verify_remote_sync.py` 用隨機隔離的 PostgreSQL 18 與待驗證的 `mywallet-home-app:sync-review` 映像檢查 schema、新增的同步指令、角色門禁、防重送與憑證拒絕；不使用正式資料庫，測試容器與網路會清理。真實銀行登入、OTP 與券商同步只能由使用者在 Windows 驗收。

## 更新

更新需要三個產物：Windows 同步端安裝檔、Mac 原生 App／DMG、家用服務映像。手機使用私人網址，更新服務後重新整理即可，不需重建手機 App。三者各自需要使用者授權，更新其中一個不代表其他兩個已換新。

家用服務（在 Mac 的 `~/mywallet-home`，基本指令見 [`selfhost-macos.md`](selfhost-macos.md) 第 6 節）：

1. 把原映像另標一個 rollback tag、保留原程式碼，再停止 app 並備份正式資料庫（`pg_restore --list` 可驗封存格式，但不等同還原演練）。
2. 只同步公開原始碼並重建 app；私有設定、資料庫容器與 PostgreSQL volume 都不動。
3. 切換前後逐表比對筆數與內容雜湊。`market_state.agent_seen_at` 是 agent 心跳時間，Windows 同步端在線時本來就會變 —— 只有它不同不算資料差異。
4. 從私人 VPN 驗證：健康檢查回新的 `schemaVersion`、資料庫正常；未登入的 snapshot、jobs、agent portfolio 都是 401；快照宣告 `remoteSyncTools=true`、`brokerActions=false`。

Mac 桌面 App：結束舊行程，從雜湊相符的 DMG 安裝到 `~/Applications/MyWallet.app`，舊版先移到 `~/Applications/MyWallet Backups/`；`codesign --verify --deep --strict` 通過後再開啟。bearer 只在記憶體，更新後需重新 Google 登入。

Windows 同步端：`npm run app:build` 產出安裝檔（資源白名單見 `scripts/backend-resources.txt`）。安裝並重新啟動 App 才會套用，建置完成不表示執行中的 App 已換新。
