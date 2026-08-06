# iOS 建置與個人佈建（Mac）

前置：C-2 已部署（含 `/auth/mobile/*`）、Google Console 已登記  
`https://wallet.kashionzarchive.com/auth/mobile/callback`。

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
3. 關 App 再開（有 token）可進；登出後需再登  
4. 無 Python 後端、無本機 8756  
5. （可選）Face ID 提示、負債通知權限  

## 不上架

個人佈建 profile 約一年；到期在 Xcode 重簽即可。  
不送 App Store（白名單財務 App 易卡 4.2）。

## 部署雲端後必做

```bash
# 確認 mobile 路由在線上
curl -sI "https://wallet.kashionzarchive.com/auth/mobile/login" | head -5
# 應 302/307 往 accounts.google.com
```

重部署 cloud 映像後 `session_token` 表會由 `create_all` 建立。
