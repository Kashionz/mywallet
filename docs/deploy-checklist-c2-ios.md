# Deploy checklist · C-2 mobile 授權 + iOS 殼

日期：2026-08-06  
相關：`docs/superpowers/specs/2026-08-06-ios-shell-and-mobile-auth-design.md`、`docs/ios-build.md`  
Commit：`9b13f72`（及更早的 A/B/C-1）

本清單分兩段：**先在任意機器部署雲端**，再在 **macOS + 實體 iPhone** 驗 App。

---

## 驗收紀錄

| 日期 | 範圍 | 結果 | 備註 |
|---|---|---|---|
| 2026-08-06 | **C-2 雲端** §0–§2、§3.1/3.2/3.4、§4 | **通過** | HEAD `7314914`（含 `9b13f72`）；Fly **v29** started；`schemaVersion` 5；本機 agent 心跳綠 |
| 2026-08-06 | §3.3 瀏覽器登入／登出回歸 | **未做** | 需無痕手動點一次 Google |
| — | **C-3 / §5** iOS 實體機 | **未做** | 需 macOS + Xcode + Team ID |

### 2026-08-06 雲端煙測摘要

| 檢查 | 結果 |
|---|---|
| `GET /api/health` | `ok`，`version` 0.2.0，`schemaVersion` 5 |
| `GET /api/health/db` | `ok` |
| `GET /auth/mobile/login?state=…` | **302** → `accounts.google.com`；`redirect_uri=…/auth/mobile/callback` |
| `GET /auth/mobile/callback`（無 code） | **400**（非 404，路由存在） |
| `GET /auth/callback`（無 code） | **400**（非 404） |
| Google OAuth 頁（兩條 redirect） | 未見 `redirect_uri_mismatch`（推斷 Console 已登記） |
| `GET /api/me` 未登入 | **401** |
| `GET /` | **200**，前端有掛 |
| `cd cloud && .venv/Scripts/python -m unittest test_auth -v` | **26 tests OK**（含 mobile bearer / deep link / 撤銷） |
| 本機 `GET /api/status` → `cloud` | `enabled`、pull 約 9s 內、`lastError` 空、`alert=false`、`cloudSchema=5` |
| Fly | `mywallet-cloud` nrt machine started；release **v29** |

---

## 0. 版控

```bash
git pull
git log -1 --oneline   # 應含 feat: iOS 雲端殼與 mobile bearer…
```

確認 `main` 已含：

- [x] `cloud/app/auth.py` mobile 路徑 + `session_token` 表  
- [x] `src-tauri/tauri.ios.conf.json`  
- [x] 前端 `authToken.ts` / `LoginScreen` deep link  

**驗收：** 2026-08-06 — `9b13f72` 為 HEAD 祖先；上述檔案均在。

---

## 1. Google Cloud Console（必做，部署前後皆可，建議先做）

OAuth 用戶端（網頁應用程式）→ **已授權的重新導向 URI** 必須有**兩條**：

| URI | 用途 | 2026-08-06 |
|---|---|---|
| `https://wallet.kashionzarchive.com/auth/callback` | 瀏覽器 cookie 登入（既有） | [x] 探測無 `redirect_uri_mismatch` |
| `https://wallet.kashionzarchive.com/auth/mobile/callback` | **iOS 殼** mobile OAuth | [x] 同上；OAuth start 帶此 `redirect_uri` |

少第二條時：App 走系統瀏覽器登入會在 Google 回呼 400。  
JavaScript 來源維持：`https://wallet.kashionzarchive.com`。

測試使用者名單仍要包含白名單 Google 帳號（同意畫面若在「測試中」）。

> 探測無法取代 Console 目視。若之後 App 登入出現 `redirect_uri_mismatch`，到 Google Cloud 再核一次兩條 URI。

---

## 2. 部署雲端（Fly）

在 **repo 根目錄**（Dockerfile context 是根，不是 `cloud/`  alone）：

```bash
# 機密：若已設過 ALLOWED_EMAIL / GOOGLE_* / SESSION_SECRET / AGENT_TOKEN_HASH
# 不必重設。這次 C-2 沒有新的 secret 名稱。
# 可選：MOBILE_DEEP_LINK_SCHEME（預設 mywallet）

fly deploy --config cloud/fly.toml .
```

**驗收：** 2026-08-06 — 無需為 C-2 重 deploy；線上已是 **v29**（machine started、checks passing），mobile 路由與 `schemaVersion` 5 已在映像內。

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

### 3.1 健康 — [x] 2026-08-06

```bash
curl -sS "https://wallet.kashionzarchive.com/api/health"
# {"ok":true,...}

curl -sS "https://wallet.kashionzarchive.com/api/health/db"
# {"ok":true}
```

### 3.2 Mobile 登入路由已掛上 — [x] 2026-08-06

```bash
curl -sSI "https://wallet.kashionzarchive.com/auth/mobile/login?state=smoke" | head -20
```

預期：

- HTTP `302` 或 `307`  
- `Location:` 含 `accounts.google.com`  

若 `404`：映像未更新或路由未進映像。  
若 `500`：查 `fly logs`（常見：secret／DB）。

### 3.3 瀏覽器路徑回歸 — [ ] 待手動

1. 無痕開 `https://wallet.kashionzarchive.com/`  
2. Google 白名單帳號登入 → 總覽有資料  
3. 登出後 `/api/me` 應 401  

### 3.4 Bearer（unittest）— [x] 2026-08-06

完整 OAuth 在 CI 外較難自動化；單元測試：

```bash
cd cloud
.venv/Scripts/python -m unittest test_auth -v   # Windows
# .venv/bin/python -m unittest test_auth -v     # macOS/Linux
```

重點 case：`test_mobile_callback_issues_bearer_deep_link`、`test_bearer_logout_revokes_token`。  
**結果：** 26 tests OK。

---

## 4. 本機 agent 與桌面版 — [x] 2026-08-06

- [x] 桌面後端仍走本機 8756（`app_mode` local；**不**走 mobile OAuth）  
- [x] `config.ini` `[cloud]`：agent 心跳綠（`lastError` 空、pull 新鮮、`cloudSchema=5`）  
- [x] 遠端同步指令佇列不因 C-2 改變（程式面未改契約；未另測 job 端到端）  

無需為 C-2 改 agent token，除非你順便輪替機密。

---

## 5. macOS → iOS 驗證（你後續在 Mac 做）— 全部 [ ]

詳細步驟見 **`docs/ios-build.md`**。摘要：

| # | 動作 | 通過標準 | 狀態 |
|---|---|---|---|
| 1 | `git pull && npm install` | 依賴乾淨 | [ ] |
| 2 | `rustup target add aarch64-apple-ios …`；Xcode；必要時 `npx tauri ios init` | 專案可開 | [ ]（尚無 `gen/apple`） |
| 3 | `tauri.ios.conf.json` → `developmentTeam` | Signing 綠 | [ ]（目前空字串） |
| 4 | 確認 **§1 Google URI** 與 **§2 deploy** 已完成 | 否則 App 登入必掛 | [x] 雲端側已就緒 |
| 5 | `npx tauri ios dev --device` | App 裝上手機 | [ ] |
| 6 | 按「使用 Google 登入」 | **系統瀏覽器**（非卡在 WebView） | [ ] |
| 7 | 登入後回 App | deep link `mywallet://`；總覽有 snapshot | [ ] |
| 8 | 殺 App 再開 | 仍登入（localStorage token）；可選 Face ID 提示 | [ ] |
| 9 | 確認無 8756／無本機券商 | 設定無券商登入或不可用屬預期 | [ ] |
| 10 | （可選）負債待繳通知權限、記帳觸覺 | C-4 骨架；失敗不擋主路徑 | [ ] |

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

- [x] `main` 已含 C-2 程式（`9b13f72`+）— 2026-08-06  
- [x] Google 兩條 redirect URI — 2026-08-06（OAuth 探測；Console 目視可再確認）  
- [x] `fly deploy` 成功／映像在線 — 2026-08-06（**v29**）  
- [x] `/auth/mobile/login` → 302 Google — 2026-08-06  
- [ ] 瀏覽器登入／登出正常 — **待 §3.3 手動**  
- [x] agent 心跳正常 — 2026-08-06  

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
