# Security Cloud 修正紀錄

掃描：`wfr_9d10a6ebbb5c9259e7027e96b04a2216d0b4fdc2719fd6a71be2d5d4b82ac5cc`。
掃描來源 commit：`70ddd4f0ef07b8f3077fada29ae5b087bcc76dc5`。
2026-10-03 已針對 7 項中風險、6 項低風險完成程式修正。

| 問題 | 修正 | 回歸驗證 |
| --- | --- | --- |
| 手動啟動本機 API 未要求權杖 | 非健康檢查端點一律要求啟動權杖；啟動腳本拒絕缺少權杖；手動前端需在分頁配對 | `backend/test_local_guard.py`、HTTP 端點檢查 |
| 整包匯入可繞過持倉版本鎖 | 與一般寫入鎖同一列；要求目前版本，成功遞增，衝突回 409；遷移工具先確認 schema 13 | `cloud/test_import.py` |
| 桌面資源可能夾帶本機機密 | 改為明列程式資源（`scripts/backend-resources.txt`），建置前重建 staging，排除資料、設定、環境、備份、log 與 vendor | `scripts/stage-backend.test.mjs` |
| 固定連接埠的陌生服務可冒充後端 | 拒絕沿用既有 listener；確認受管理的子行程，透過 nonce 與本次啟動權杖 HMAC 證明身分，驗證前不傳權杖 | Rust 後端身分驗證測試、前端安全測試、HTTP 端點檢查 |
| 認證前的 JSON 請求可耗盡資源 | 在解析前限制實際 body 為 2 MiB，限制同時緩衝 4 個請求、接收期限 15 秒，不信任 Content-Length | `cloud/test_body_limit.py` |
| 行動版自訂 scheme 暴露長效 bearer | 回呼只傳 2 分鐘有效、一次性的登入碼與 state；以 PKCE S256 綁定 verifier，HTTPS 交換 bearer | `cloud/test_auth.py`、前端安全測試 |
| 富邦登入被拒後背景持續重試 | 失敗與登出後阻止背景重登；空報價不再觸發券商登入 | `backend/test_fubon_client.py`、`backend/test_portfolio.py` |
| 裝置驗證失敗仍可進入或讀取資料 | 所有原生雲端讀取共用驗證門禁；取消、失敗、鎖定或 plugin 錯誤皆拒絕並移除 token；清理重複回呼監聽器 | 前端安全測試 |
| 資料庫健康檢查洩漏原始例外 | 對外只回固定 503 訊息 | `cloud/test_auth.py` |
| 狀態 API 回傳原始券商帳戶 | provider 遮罩，狀態 API 再以已連結帳戶標籤取代原值 | `backend/test_local_guard.py` |
| Unix 設定、資料與備份依賴環境權限 | 目錄 0700、檔案與原子寫入暫存檔 0600；修正既有資料與遷移保留副本，拒絕符號連結 | `backend/test_private_storage.py`，另在 Linux 實測 |
| CSV 可執行不受信任的公式 | 中和欄名及字串中的公式前綴、前導空白與控制字元，保留真正的負數數值 | 前端安全測試 |
| 集保與國泰 OTP 可無限嘗試 | 3 次失敗後冷卻 15 分鐘，持久化計數與期限，失效的 challenge／瀏覽器不再沿用 | `backend/test_tdcc_session.py`、`backend/test_cathay.py` |

## 未結事項

- 雲端側的修正（登入碼資料表、匯入版本門禁、請求大小限制）隨 schema 13 起的家用服務上線；iOS App 與遷移工具必須是對應版本，舊版行動登入流程會被拒絕。iOS 實機流程仍需依 `docs/ios-build.md` 驗收。
- 桌面側的修正（啟動權杖、後端身分驗證、資源白名單）要安裝新版並重新啟動 App 才會套用；建置完成不表示執行中的 App 已換新。
- Security Cloud 尚未對修正版重新掃描，遠端 finding 狀態未變更。
