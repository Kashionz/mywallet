# iOS 建置與個人佈建（Mac）

前置：雲端服務是 schema 13 以上（含 `/auth/mobile/login`、`/auth/mobile/callback`、`/auth/mobile/exchange`），Google Console 已登記 `https://<服務網址>/auth/mobile/callback`。

App 連線的服務網址寫在 `src-tauri/src/lib.rs` 的 `CLOUD_URL_DEFAULT` 與 `src-tauri/tauri.ios.conf.json` 的 CSP，預設是家用服務的私人網址（見 [`selfhost-macos.md`](selfhost-macos.md)）；服務網址換了，這兩處要一起改再重建。手機要開著 Tailscale 才連得到。

登入流程：自訂網址只帶兩分鐘有效的一次性登入碼，App 用本次 PKCE S256 verifier 與 state 兌換 bearer；舊版 `?token=` 回呼不再接受。冷啟已有權杖時，裝置驗證須成功才發出資料請求；取消、鎖定、驗證失敗或元件不可用都會要求重新登入。

## 一次設定

```bash
# 工具
xcode-select --install   # 若尚未
rustup target add aarch64-apple-ios aarch64-apple-ios-sim
# CocoaPods（若 tauri ios init 需要）
sudo gem install cocoapods

cd /path/to/mywallet
npm install
# 第一次：產生 Xcode 專案（gen/apple）
npx tauri ios init
```

在 `src-tauri/tauri.ios.conf.json` 填入你的 Apple Development Team ID：

```json
"iOS": { "developmentTeam": "XXXXXXXXXX" }
```

Xcode → Signing & Capabilities：選個人 team、Automatic signing。  
Deep link scheme `mywallet` 已在 conf／plugin 設定。

## 開發 / 裝機

```bash
# 模擬器
npm run app:ios

# 實體裝置（線接、信任電腦）
npx tauri ios dev --device
```

## 驗收清單

1. App 開啟出現登入 → 按 Google → **系統瀏覽器**完成  
2. 自動回 App，總覽有資料  
3. 關 App 再開（有 token）通過裝置驗證才可進；取消驗證與登出後需再登
4. 無 Python 後端、無本機 8756  
5. Face ID／裝置密碼提示與取消拒絕；（可選）負債通知權限

## 不上架

個人佈建 profile 約一年；到期在 Xcode 重簽即可。  
不送 App Store（白名單財務 App 易卡 4.2）。

## 確認 mobile 路由在線上

```bash
curl -sI "https://<服務網址>/auth/mobile/login" | head -5
# 應 302/307 往 accounts.google.com
```
