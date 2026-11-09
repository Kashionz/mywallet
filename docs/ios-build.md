# iOS 建置與個人佈建指南（macOS）

本文件說明如何在 macOS 上使用 Xcode 與 Tauri 2 為個人 iPhone 建置並部署原生 iOS 版的 MyWallet。

## 一、前置條件與架構說明

- **雲端服務需求**：iOS 版不啟動 Python 後端（無本機 `8756`），而是透過 Tailscale 私人網路直連家用雲端服務（Schema 13 以上，需支援 `/auth/mobile/login`、`/auth/mobile/callback` 與 `/auth/mobile/exchange`）。
- **Google OAuth 設定**：請確認 Google Cloud Console 已登記重新導向 URI `https://<服務網址>/auth/mobile/callback`（詳見 [`cloud/README.md`](../cloud/README.md)）。
- **服務網址**：程式碼裡不寫死網址，建置時用 `--url`（或環境變數 `MYWALLET_CLOUD_URL`）指定。`scripts/build-ios.mjs` 會把它編進 App，並加進 CSP 的 `connect-src`。私人網址變更時，帶新網址重新建置即可。
- **PKCE 行動登入與裝置驗證**：系統瀏覽器完成 Google 登入後，透過自訂 scheme（`mywallet://auth/callback`）回傳 2 分鐘有效的一次性登入碼，App 再以本次 PKCE S256 verifier 與 state 兌換 Session Bearer。冷啟動若已有儲存的權杖，必須先通過 Face ID／裝置密碼驗證才會發出資料請求；若取消、鎖定或驗證失敗，系統會清除權杖並要求重新登入。

---

## 二、首次開發環境初始化

在 Mac 終端機執行以下指令安裝必要工具並初始化 Xcode 專案：

```bash
# 1. 安裝 Xcode Command Line Tools 與 Rust iOS targets
xcode-select --install
rustup target add aarch64-apple-ios aarch64-apple-ios-sim

# 2. 安裝 CocoaPods（若 tauri ios init 需要）
sudo gem install cocoapods

# 3. 安裝前端依賴並產生 Xcode 專案（產出於 src-tauri/gen/apple）
cd /path/to/mywallet
npm install
npx tauri ios init
```

接著在 `src-tauri/tauri.ios.conf.json` 中填入你的 Apple Development Team ID：

```json
"iOS": { "developmentTeam": "XXXXXXXXXX" }
```

開啟 Xcode 專案，於 **Signing & Capabilities** 選擇你的個人 Team 並勾選 **Automatic Signing**（Deep link scheme `mywallet` 已在設定檔與 plugin 中配置完成）。

---

## 三、啟動模擬器與實機安裝

```bash
# 在 iOS 模擬器中啟動開發模式
npm run app:ios -- --url https://<服務網址>

# 安裝並啟動於實體 iPhone（需接上傳輸線並在手機上選擇「信任這部電腦」）
npm run app:ios -- --url https://<服務網址> --device

# 建置正式版
npm run app:ios:build -- --url https://<服務網址>
```

> **個人佈建有效期提醒**：個人免費／開發者佈建描述檔（Provisioning Profile）不送交 App Store 審核；憑證到期時只需接上 Mac 透過 Xcode 重新簽章安裝即可。

---

## 四、部署與實機驗收清單

1. **確認雲端 Mobile OAuth 路由在線**：
   ```bash
   curl -sI "https://<服務網址>/auth/mobile/login" | head -5
   # 預期應回傳 302 或 307 轉址至 accounts.google.com
   ```
2. **首次登入流程**：開啟手機 Tailscale VPN → 打開 MyWallet App 顯示登入畫面 → 點擊 Google 登入跳轉至**系統瀏覽器（Safari）**完成驗證 → 自動跳回 App 並正常載入總覽資料。
3. **生物辨識門禁測試**：徹底關閉 App 後重新開啟（此時已有 Token），確認必須通過 Face ID 或裝置密碼驗證才能進入畫面；測試取消驗證時應拒絕載入資料並退回登入畫面。
4. **權限提示檢查**：確認 Face ID／裝置密碼提示正常運作，並可選擇性開啟負債到期通知權限。
