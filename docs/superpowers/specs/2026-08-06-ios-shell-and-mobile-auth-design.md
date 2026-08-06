# iOS 殼 + Mobile 授權（C-2 / C-3 / C-4）

日期：2026-08-06  
狀態：**C-2 程式 + 雲端煙測已過**（見 `docs/deploy-checklist-c2-ios.md` 驗收紀錄 2026-08-06）；§3.3 瀏覽器手動回歸與 **C-3／C-4 實體機**未結  
前置：C-1 手機版面已完成；母文件 `2026-08-05-broker-consolidation-and-apple-platforms.md` Part C

---

## 目標

| 期 | 交付 |
|---|---|
| **C-2** | 雲端接受 `Authorization: Bearer`；mobile OAuth 以 deep link 回傳 token（不依賴 WKWebView cookie） |
| **C-3** | Tauri iOS 殼：連雲端、不 bundle Python、deep link 接 callback、個人佈建可裝機 |
| **C-4** | Face ID 解鎖 token、負債待繳本地通知、記帳成功觸覺（可降級） |

**不做：** App Store 上架、本機券商連線、下單。

---

## C-2 · Mobile 授權

### 問題

1. Google 封鎖嵌入式 WebView OAuth（`disallowed_useragent`）  
2. 現有 session 是簽章 cookie，不會從系統 Safari 進 App WKWebView  

### 流程

```
App 產生 state ──▶ 系統瀏覽器 / ASWebAuthenticationSession
                         │
              GET /auth/mobile/login?state=...
                         │
                   Google OAuth
                         │
              GET /auth/mobile/callback
                         │
         白名單通過後簽發 opaque bearer
                         │
     303 → mywallet://auth/callback?token=...&state=...
                         │
              App 驗證 state、存 token
                         │
         之後 API 帶 Authorization: Bearer
```

瀏覽器版**維持 cookie**，不改。Bearer 與 cookie 並存於 `current_user()`。

### Token

- 表 `session_token`：`id`, `user_id`, `token_hash`（sha256）, `expires_at`, `revoked_at`, `created_at`, `label`
- 明文只出現一次（deep link）；伺服器只存 hash  
- 期限：`SESSION_DAYS`（與 cookie 一致）  
- 登出：撤銷該 token + 清 cookie（若有）  
- **白名單**在 `authenticate_google` 與 `current_user` 各守一次（與 cookie 路徑同一函式）

### API

| 方法 | 路徑 | 說明 |
|---|---|---|
| GET | `/auth/mobile/login?state=` | 啟動 OAuth，redirect_uri = `{BASE_URL}/auth/mobile/callback` |
| GET | `/auth/mobile/callback` | OAuth 回呼；成功 redirect deep link |
| POST | `/auth/logout` | 撤銷 Bearer（若有）+ 清 session |

Google Console 需新增 redirect URI：  
`https://wallet.kashionzarchive.com/auth/mobile/callback`

### 前端

- `authToken.ts`：讀寫 token（localStorage；iOS 之後可換 Keychain）  
- `api.ts`：有 token 則帶 `Authorization`；credentials 仍 include（cookie 路徑）  
- `LoginScreen`：`app_mode === 'cloud'` 時走 mobile login URL + 等 deep link  
- Deep link：`state` 必須與送出時一致  

---

## C-3 · Tauri iOS 殼

| 項目 | 行為 |
|---|---|
| `backend_base_url` | iOS → `https://wallet.kashionzarchive.com`（或 `MYWALLET_CLOUD_URL`） |
| `app_mode` | iOS → `"cloud"`；桌面 → `"local"` |
| spawn 後端 | iOS **不** spawn |
| tray / autostart | iOS 略過 |
| `tauri.ios.conf.json` | 無 `backend/` resources；CSP `connect-src` 含雲端 HTTPS |
| Deep link scheme | `mywallet` |

建置（Mac）：`rustup target add aarch64-apple-ios`、Xcode、`npm run tauri ios init`（若尚未）、個人 team 簽章。

---

## C-4 · 原生能力

| 能力 | 行為 | 降級 |
|---|---|---|
| Biometric | 冷啟若有 token，先 Face ID 再進 App | 無硬體則跳過 |
| Notification | 負債 `due` pending 時排程本地通知 | 無權限則靜默 |
| Haptics | 記帳／還款成功輕觸 | 非 iOS 略過 |

v1 以「能編譯、有權限請求、核心路徑可測」為準；推播文案可簡。

---

## 安全紅線

1. 非白名單 email **不建 user、不發 token**  
2. Bearer 查表 + 過期 + 撤銷 + 再驗白名單  
3. Deep link `state` 必須一致  
4. Agent token（`/api/agent/*`）與 session bearer **分表分依賴**，不可混用  
5. 雲端 `requirements.txt` 仍無券商 SDK  

---

## 驗收

**C-2（本機 unittest + 可選 curl）** — 詳見 `docs/deploy-checklist-c2-ios.md`

- [x] 白名單 mobile callback 得 token；非白名單 403 且無列（`test_auth` 2026-08-06）  
- [x] Bearer 可打 `/api/me`；過期／撤銷 401（unittest）；線上 `/auth/mobile/login` 302  
- [ ] Cookie 路徑回歸仍綠（§3.3 無痕手動，待做）  

**C-3 / C-4（Mac + 裝置）** — 未做

- [ ] App 開系統登入 → 回 App 有 snapshot  
- [ ] 無本機後端、無 backend 資源  
- [ ] Face ID 鎖（有硬體時）  
