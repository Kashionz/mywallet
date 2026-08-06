# Deploy checklist · C-2 mobile 授權 + iOS 殼

日期：2026-08-06  
相關：`docs/superpowers/specs/2026-08-06-ios-shell-and-mobile-auth-design.md`、`docs/ios-build.md`  
Commit：`9b13f72`（及更早的 A/B/C-1）

本清單分兩段：**先在任意機器部署雲端**，再在 **macOS + 實體 iPhone** 驗 App。

---

## 0. 版控

```bash
git pull
git log -1 --oneline   # 應含 feat: iOS 雲端殼與 mobile bearer…
```

確認 `main` 已含：

- `cloud/app/auth.py` mobile 路徑 + `session_token` 表  
- `src-tauri/tauri.ios.conf.json`  
- 前端 `authToken.ts` / `LoginScreen` deep link  

---

## 1. Google Cloud Console（必做，部署前後皆可，建議先做）

OAuth 用戶端（網頁應用程式）→ **已授權的重新導向 URI** 必須有**兩條**：

| URI | 用途 |
|---|---|
| `https://wallet.kashionzarchive.com/auth/callback` | 瀏覽器 cookie 登入（既有） |
| `https://wallet.kashionzarchive.com/auth/mobile/callback` | **iOS 殼** mobile OAuth |

少第二條時：App 走系統瀏覽器登入會在 Google 回呼 400。  
JavaScript 來源維持：`https://wallet.kashionzarchive.com`。

測試使用者名單仍要包含白名單 Google 帳號（同意畫面若在「測試中」）。

---

## 2. 部署雲端（Fly）

在 **repo 根目錄**（Dockerfile context 是根，不是 `cloud/`  alone）：

```bash
# 機密：若已設過 ALLOWED_EMAIL / GOOGLE_* / SESSION_SECRET / AGENT_TOKEN_HASH
# 不必重設。這次 C-2 沒有新的 secret 名稱。
# 可選：MOBILE_DEEP_LINK_SCHEME（預設 mywallet）

fly deploy --config cloud/fly.toml .
```

### 部署後自動會發生

- `create_all` 建出 **`session_token`** 表（若不存在）  
- 新映像含 `/auth/mobile/login`、`/auth/mobile/callback`  
- 瀏覽器 cookie 路徑行為應與部署前相同  

### 若 deploy 失敗

| 症狀 | 處理 |
|---|---|
| 缺 secret 啟動失敗 | `fly secrets list`；對齊 `cloud/README.md` 第二章 |
| build context 過大 | `./scripts/check-build-context.sh`；`.dockerignore` 用 `**/` |
| 要退回舊版 | 前一版 release：`fly releases` → `fly deploy --image …` 或暫時不開 iOS App |

`[cloud] enabled=false` 本機桌面版**不依賴**這次 deploy；只有瀏覽器／iOS 殼與 agent 連雲端才需要。

---

## 3. 線上煙測（部署後立刻做）

### 3.1 健康

```bash
curl -sS "https://wallet.kashionzarchive.com/api/health"
# {"ok":true,...}

curl -sS "https://wallet.kashionzarchive.com/api/health/db"
# {"ok":true}
```

### 3.2 Mobile 登入路由已掛上

```bash
curl -sSI "https://wallet.kashionzarchive.com/auth/mobile/login?state=smoke" | head -20
```

預期：

- HTTP `302` 或 `307`  
- `Location:` 含 `accounts.google.com`  

若 `404`：映像未更新或路由未進映像。  
若 `500`：查 `fly logs`（常見：secret／DB）。

### 3.3 瀏覽器路徑回歸

1. 無痕開 `https://wallet.kashionzarchive.com/`  
2. Google 白名單帳號登入 → 總覽有資料  
3. 登出後 `/api/me` 應 401  

### 3.4 Bearer（可選，本機 unittest 已覆蓋）

完整 OAuth 在 CI 外較難自動化；單元測試：

```bash
cd cloud
.venv/Scripts/python -m unittest test_auth -v   # Windows
# .venv/bin/python -m unittest test_auth -v     # macOS/Linux
```

重點 case：`test_mobile_callback_issues_bearer_deep_link`、`test_bearer_logout_revokes_token`。

---

## 4. 本機 agent 與桌面版

- 桌面 `npm run app`：仍走本機 8756，**不**走 mobile OAuth  
- `config.ini` `[cloud]`：deploy 後確認 agent 心跳仍綠（設定 → 雲端同步）  
- 遠端同步指令佇列不因 C-2 改變  

無需為 C-2 改 agent token，除非你順便輪替機密。

---

## 5. macOS → iOS 驗證（你後續在 Mac 做）

詳細步驟見 **`docs/ios-build.md`**。摘要：

| # | 動作 | 通過標準 |
|---|---|---|
| 1 | `git pull && npm install` | 依賴乾淨 |
| 2 | `rustup target add aarch64-apple-ios …`；Xcode；必要時 `npx tauri ios init` | 專案可開 |
| 3 | `tauri.ios.conf.json` → `developmentTeam` | Signing 綠 |
| 4 | 確認 **§1 Google URI** 與 **§2 deploy** 已完成 | 否則 App 登入必掛 |
| 5 | `npx tauri ios dev --device` | App 裝上手機 |
| 6 | 按「使用 Google 登入」 | **系統瀏覽器**（非卡在 WebView） |
| 7 | 登入後回 App | deep link `mywallet://`；總覽有 snapshot |
| 8 | 殺 App 再開 | 仍登入（localStorage token）；可選 Face ID 提示 |
| 9 | 確認無 8756／無本機券商 | 設定無券商登入或不可用屬預期 |
| 10 | （可選）負債待繳通知權限、記帳觸覺 | C-4 骨架；失敗不擋主路徑 |

### 失敗排查（Mac）

| 症狀 | 可能原因 |
|---|---|
| Google `redirect_uri_mismatch` | Console 未加 `/auth/mobile/callback` |
| 登入後不回 App | deep link scheme／Associated 未設好；查 Xcode URL Types `mywallet` |
| 回 App 仍 401 | state 不符、token 未寫入、或 API 打到錯 host |
| 一直連 127.0.0.1 | 非 iOS target 建置；確認 `app_mode` 為 `cloud` |
| 空白／CSP | `tauri.ios.conf.json` 的 `connect-src` 是否含雲端 HTTPS |

---

## 6. 完成定義（Definition of Done）

**雲端（這份 checklist §1–3）**

- [ ] `main` 已 push  
- [ ] Google 兩條 redirect URI  
- [ ] `fly deploy` 成功  
- [ ] `/auth/mobile/login` → 302 Google  
- [ ] 瀏覽器登入／登出正常  
- [ ] agent 心跳正常  

**iOS（Mac §5）**

- [ ] 實體機裝得上  
- [ ] Google → deep link → 有資產畫面  
- [ ] 重開 App 仍可用  
- [ ] 無本機後端依賴  

---

## 7. 出事退路

| 層級 | 做法 |
|---|---|
| iOS App 壞了 | 停用 App；繼續用瀏覽器 + 桌面，不影響 SoT |
| mobile 路由有 bug | 修程式 redeploy；瀏覽器 cookie 路徑獨立 |
| 整包雲端要退 | 上一 release 映像；本機可暫 `enabled=false`（見 README 第八章） |

---

## 參考

- 雲端操作總覽：`cloud/README.md`  
- iOS 建置細節：`docs/ios-build.md`  
- 設計：`docs/superpowers/specs/2026-08-06-ios-shell-and-mobile-auth-design.md`  
- 母文件進度：`docs/superpowers/specs/2026-08-05-broker-consolidation-and-apple-platforms.md`  
