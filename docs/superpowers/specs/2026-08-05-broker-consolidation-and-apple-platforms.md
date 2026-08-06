# 券商收斂 + macOS / iOS 版本

日期：2026-08-05
狀態：A + B1/B2 + C-1 已上 main；**C-2 程式與雲端煙測已過**（`docs/deploy-checklist-c2-ios.md`，2026-08-06）；C-3／C-4 實體機與 C-2 §3.3 手動回歸見同 checklist / `2026-08-06-ios-shell-and-mobile-auth-design.md`
決策前提：**下單功能暫不做**；券商收斂到永豐；macOS 要能跑券商同步的完整版；iOS 走 Tauri 原生殼。

> **實作時路徑修正（規劃與現況漂移）**  
> - `account_client` / 登入在 `runtime.py` + `routers/providers.py`，不是 `main.py`  
> - 資料路徑除 `portfolio`/`settings` 外還有 `history`/`trades`/`liabilities`/`dividends`/`fx_transfers`/`cloud_agent`  
> - 遠端指令佇列（C0 寫「哪天做了」）**已上線**（`jobs.py` + `job_store.py`）

---

## 事實查證（動手前先讀）

| 項目 | 結論 | 來源 |
|---|---|---|
| `shioaji` macOS | **有** arm64 wheel（`shioaji-1.2.5-cp311-cp311-macosx_11_0_arm64.whl`，最新 1.7.1） | PyPI 實測下載 |
| `fubon_neo` macOS | **有** arm64 與 x86_64（v2.2.8） | 富邦 SDK 下載頁 |
| 元大 SPARK API | **僅 Windows**（.NET 8 + pythonnet + `YuantaSparkAPI.dll`） | `backend/vendor/yuanta/` |
| `sync.py` 對券商的耦合 | **只有第 182 行 `brokers.has_api(provider)`**，無硬編碼名稱 | grep 全檔 |
| 測試對元大的耦合 | **只有 `test_portfolio.py:904`**（`normalize("元大證券") == "yuanta"`，要保留） | grep 三個測試檔 |
| Tauri 2 iOS | 官方支援，需 macOS + Xcode + `rustup target add aarch64-apple-ios` + Cocoapods | Tauri v2 docs |

**綜效**：元大是唯一綁死 Windows 的東西,而它正好要被拿掉。先做收斂,macOS 的路就通了。

---

## Part A · 券商收斂

### A0. 決策邊界（先講清楚不做什麼）

| 對象 | 處置 | 理由 |
|---|---|---|
| 元大 API | **整組刪除** | 登入自 07/31 起壞掉（元大伺服器端），467 行 + CLR 隔離，收益零 |
| 富邦**帳務** | **刪除** | 已收斂到永豐,不再需要第二個庫存來源 |
| 富邦**行情** | **保留** | `46d5d62` 才剛設為備援;永豐 `snapshots` 有每日上限與 15 秒下限,不能沒有退路 |
| `lot.broker` 欄位 | **完全不動** | 資料模型層,與「支援幾家 API」無關 |
| `brokers.py` 的 ALIASES / LABELS / SUGGESTIONS | **完全保留**（含 yuanta / cathay / kgi） | 見下方警告 |

> **最容易做錯的一步**：`portfolio.json` 裡**現在就有** `broker: "yuanta"` 的 lot。
> 拿掉 API 支援後它們變成手動維護的批次 —— 如果順手把 `LABELS["yuanta"]` 也刪了,
> 畫面上會顯示成原始代號 `yuanta` 而不是「元大」。`brokers.py` 的註解已經寫明
> 「broker 是自由欄位,不限於有 API 的券商」,**這次改動只動 `API_PROVIDERS`,不動字典**。

### A1. 階段一：拆掉元大（約 1 天）

**刪除**

```
backend/yuanta_client.py          152 行
backend/yuanta_worker.py          315 行
backend/vendor/yuanta/            整個目錄（.NET DLL）
```

**修改**

| 檔案 | 改什麼 |
|---|---|
| `backend/brokers.py` | `API_PROVIDERS = ("fubon", "sinopac")` —— **只拿掉 yuanta**,富邦留到階段二再處理 |
| `backend/main.py` | `account_client()` 拿掉 `if name == "yuanta"` 分支（第 585 行附近註解一併更新）、刪 `/api/providers/yuanta/login` |
| `backend/settings.py` | 拿掉 `[yuanta]` 區段的讀寫 |
| `backend/config.example.ini` | 刪 `[yuanta]` 整段 |
| `src/types.ts` / `src/api.ts` | 拿掉 yuanta 的 provider 型別與呼叫 |
| `SettingsModal.tsx` / `Sidebar.tsx` / `SyncModal.tsx` | 拿掉元大登入區塊與同步入口 |
| `CLAUDE.md` / `README.md` | 刪「元大 SDK 必須隔離在子行程」「元大登入」兩個坑、更新券商能力表 |

**不要改**：`test_portfolio.py:904` 的 alias 斷言、`brokers.py` 的三個字典、`sync.py`。

**驗證**

1. `npm run typecheck`
2. `cd backend && python -m unittest test_portfolio test_trades test_trade_logic test_cloud_agent test_liability_logic test_liabilities -v`
3. **打真實端點**（Python 不熱重載,獨立腳本會騙人）：`GET /api/status`、`GET /api/brokers`
4. 開 App 確認持股頁上原本標「元大」的批次**仍顯示「元大」**,而且同步計畫裡它被標成 untagged / 不可同步

**使用者可見的行為變化**：元大部位從「有 API 但登入壞掉」變成「手動維護」。功能上沒有損失(反正登入是壞的),但 UI 文案要說得通。

### A2. 階段二：富邦降級成純行情（約 1 天）

**修改**

| 檔案 | 改什麼 |
|---|---|
| `backend/brokers.py` | `API_PROVIDERS = ("sinopac",)`；`QUOTE_PROVIDERS = ("fubon", "sinopac")` **維持不變** |
| `backend/fubon_client.py` | 刪 `positions()`、`bank_balance()`,以及**整組** `_pick_num` / `_pick_str` 候選鍵機制(約 200 行)。保留登入、憑證、報價、`websocket_client` |
| `backend/main.py` | `account_client()` 退化成只回永豐；`/api/debug/fubon/{kind}` 只留行情類 |
| `backend/sync.py` | **不用改**（第 182 行的 `has_api()` 自動生效） |
| `config.ini` `[fubon]` | **保留**（行情仍需憑證登入） |

**這一步的關鍵驗證**：`sync.py` 的四道保險必須原封不動地還在。特別是——

- 未標記券商的 lot 仍然 `action = "untagged"` 且被擋
- 沒有 API 的券商呼叫 `apply_plan` 仍然 `raise ValueError`（現在包含 fubon 了）
- `local-only` 移除仍走獨立的 `remove_symbols=` 參數

**收斂之後這些保險更重要,不是更不重要** —— 只剩一家能同步,代表未標記與其他券商的 lot 佔比更高。009816 從 7000 股變 335 股就是這條路上出的事。

補一個測試：`apply_plan("fubon", ...)` 必須 raise。

### A3. 階段三：收尾（半天）

- `requirements.txt` 移除 pythonnet 相關說明；富邦 SDK 的安裝說明改成**多平台**（Windows / macOS arm64 / macOS x86_64 三個 wheel 連結）
- `README.md` 第三章「三家券商」改成「永豐（帳務 + 行情）／富邦（僅行情備援）／其他（手動標記）」
- `CLAUDE.md` 的「券商：兩種能力要分清楚」改寫：`API_PROVIDERS` 與 `QUOTE_PROVIDERS` 現在**不再是子集關係**,富邦在 QUOTE 但不在 API。這個反轉值得寫一句,否則以後會有人「順手修正」

**淨效果**：刪約 750 行,`backend/` 的券商層從 1830 行降到約 1050 行,且**不再有任何 Windows-only 相依**。

---

## Part B · macOS 完整版

前置：Part A 完成（元大是唯一的硬阻擋）。

### B1. 三個真正的阻擋（不是「順手改一改」）

#### ① 資料目錄寫在程式旁邊 —— macOS 會直接壞掉 ★ 最重要

```python
# backend/portfolio.py:16-18
BASE_DIR   = Path(__file__).resolve().parent
DATA_PATH  = BASE_DIR / "data" / "portfolio.json"
BACKUP_DIR = BASE_DIR / "data" / "backups"
# backend/settings.py:10-11
CONFIG_PATH = BASE_DIR / "config.ini"
```

打包後 `backend/` 會落在 `MyWallet.app/Contents/Resources/backend/`。
macOS 的 `.app` bundle 一旦簽章就是**唯讀**的 —— 往裡面寫 `portfolio.json` 會破壞簽章,
Gatekeeper 會擋,或者寫入直接失敗。Windows 沒有這個限制,所以現在的寫法一直沒出事。

**做法**：引入 `MYWALLET_DATA_DIR` 環境變數,Tauri 殼層在 spawn 後端時帶入平台正確的路徑：

| 平台 | 路徑 |
|---|---|
| macOS | `~/Library/Application Support/com.geai.mywallet/` |
| Windows | `%APPDATA%/com.geai.mywallet/`（或維持現狀,見下） |
| 未設定（純 CLI / `start-backend`） | 沿用 `BASE_DIR / "data"` |

**順帶解掉一個老坑**：`locate_backend()` 之所以要把 `CARGO_MANIFEST_DIR` 排在 `resource_dir()` 前面,
就是為了避免使用者的資料寫進 `target/debug/backend/`。資料目錄外移之後,**那個排序的理由消失了**
（程式碼從哪裡載入不再影響資料寫到哪裡）。可以保留排序,但註解要更新,不然會誤導。

**遷移**：Windows 既有使用者的 `backend/data/` 要不要搬?建議**首次啟動時偵測到舊路徑有資料就複製過去**,
舊的保留不刪（單人自用,寧可多一份）。

#### ② `kill_tree` 的非 Windows 分支殺不乾淨

```rust
// src-tauri/src/lib.rs:154-161
#[cfg(not(windows))]
fn kill_tree(pid: u32) {
    let mut cmd = Command::new("pkill");
    cmd.args(["-P", &pid.to_string()])   // ← 只殺 pid 的「子」行程
    ...
}
```

`pkill -P <pid>` 殺的是子行程,**父行程自己活著**。Windows 的 `taskkill /T /F` 是連自己一起殺。
uvicorn 在 `MYWALLET_RELOAD=1` 下會 fork 子行程,所以 macOS 上收掉 App 之後
**uvicorn 父行程會留下來佔著 8756** —— 就是你在 Windows 上踩過、並且寫進 CLAUDE.md 的那個坑,
只是這次是程式碼本身把它帶到 macOS。

**做法**：spawn 時用 `CommandExt::process_group(0)` 自己開一個 process group,
收掉時 `kill(-pgid, SIGTERM)`,逾時再 `SIGKILL`。比 `pkill` 可靠得多。

#### ③ `find_python()` 只認得 Windows

`lib.rs:104` / `:110` 硬寫 `python.exe`。macOS 要掃的是：

```
/opt/homebrew/bin/python3        # Apple Silicon Homebrew
/usr/local/bin/python3           # Intel Homebrew
~/.pyenv/versions/*/bin/python   # pyenv
/usr/bin/python3                 # 系統內建（版本可能太舊,放最後）
```

`spawn_shell()` 的 `#[cfg(not(windows))]` 分支已經存在,`MYWALLET_PYTHON` 覆寫也已經有了 —— 這一項只是補掃描清單。

> **注意**：macOS 系統 Python（`/usr/bin/python3`）裝不了東西（externally-managed）。
> 文件要明講建議用 Homebrew Python 或 venv,不然使用者會卡在 `pip install` 那一步。

### B2. 其餘工作（都是小事）

- **腳本跨平台**：`stop-app.ps1` → 加一份 `stop-app.sh`；`start-backend.bat` → `start-backend.sh`；
  `package.json` 的 `app:stop` 目前寫死 PowerShell,改成偵測平台或拆成 `app:stop:win` / `app:stop:mac`
- **`main.rs:2` 的 `windows_subsystem = "windows"`** 已經有 `cfg_attr` 保護,不用動
- **簽章與公證**：自用不上架的話,`codesign --deep --sign -`（ad-hoc）就能跑,但每次下載都要
  右鍵開啟。有 Apple 開發者帳號的話走 Developer ID + notarize 比較舒服
- **Tauri bundle**：`targets` 已經含 `dmg` / `app`,不用改
- **icon**：`icons/icon.icns` 已經在清單裡,確認它是真的 icns 不是改副檔名的 png

### B3. 驗收清單

1. `npm run app` 在 macOS 起得來,後端被正確 spawn
2. 關掉 App 之後 `lsof -i :8756` **沒有殘留**
3. 永豐登入成功、報價正常、同步計畫產得出來
4. `npm run app:build` 產出 `.dmg`,安裝後**改持倉能存檔**（驗證資料目錄外移生效）
5. 重新開啟 App,剛才的改動還在
6. agent 推送到雲端正常（`enabled = true` 時）

**工作量**：約 1–1.5 週,其中 B1① 佔一半。

---

## Part C · iOS 原生殼

前置：Part B 完成（iOS 開發只能在 macOS + Xcode 上做）。

### C0. 架構上被決定的事

iOS **不可能**跑本機 Python 後端 —— 不能 spawn 子行程,沒有可用的 Python runtime,
App Store 規範也不允許。所以 iOS 版的定位是**雲端客戶端**：

```
iOS App（Tauri + WKWebView）──HTTPS──▶ wallet.kashionzarchive.com
                                              │
                            本機 Windows/macOS agent ──推送──┘
```

能做：看資產、記帳、改持倉／負債、記還款（雲端 `capabilities.edit === true` 已經支援）。
不能做:**跟券商同步**。券商連線只能從本機發出,這條紅線不因為換平台而改變。
(如果哪天做了路線圖 #11 的指令佇列,iOS 才可能「請求本機去同步」——但那是另一個題目。)

好消息:**這個雲端前端已經在跑了**。`cloud/app/main.py:756-760` 已經 mount `dist/`,
Dockerfile 的 ui 階段會把前端建進映像。iOS 版要做的不是「重寫一個 App」,
而是「把同一份 React 前端包進原生殼、並讓它在手機上好用」。

### C1. 四個真正的阻擋

#### ① Google OAuth 在 WKWebView 會被 Google 拒絕 ★ 最容易漏掉

`cloud/app/auth.py:117` 走 `authorize_redirect` → `accounts.google.com`。
Google 明確封鎖**嵌入式 webview** 的 OAuth 登入（回 `disallowed_useragent`）。
Tauri iOS 用的就是 WKWebView,所以**目前的登入流程在 iOS 原生殼裡直接不會動**。

更麻煩的是 session 形式：現在是 **Starlette 簽章 cookie**（`auth.py` 檔頭寫明「伺服器端不需要 session store」）。
就算用 `ASWebAuthenticationSession` 在 Safari 環境完成 OAuth,那個 cookie 也**不會**進到 App 的 WKWebView cookie store。

**做法**（這是 iOS 最大的一塊工作）：

1. 雲端 `auth.py` 新增一條 **mobile 授權路徑**：OAuth 成功後不種 cookie,改簽發一個 bearer token,
   透過自訂 URL scheme deep link 交回 App（`mywallet://auth/callback?token=...`）
2. token 要有到期時間與撤銷機制。**白名單檢查必須在發 token 之前**,與現有 cookie 路徑同一個守門邏輯
   —— 不要複製一份,複製的那份遲早會漏改
3. App 端用 `tauri-plugin-deep-link` 接 callback,token 存進 iOS Keychain
   （`tauri-plugin-stronghold`,或寫一個薄的 Keychain plugin）
4. 所有 API 請求改帶 `Authorization: Bearer`；雲端 `current_user()` 要同時接受 cookie 與 bearer
5. deep link 的 `state` 參數必須驗證,否則任何 App 都能餵一個假的 callback 進來

**這一項會動到雲端的身分層,而身分層是整個雲端最敏感的地方。** 建議獨立一個 spec,
並且在本機 `enabled=false` 的情況下先把雲端測試（`cloud/test_auth.py`）補齊再動。

#### ② CSP 與 bundle 設定要分平台

```json
// 現在的 tauri.conf.json
"csp": "... connect-src 'self' http://127.0.0.1:8756 ws://127.0.0.1:8756 ..."
"resources": { "../backend/": "backend/" }
```

- iOS 的 `connect-src` 要放 `https://wallet.kashionzarchive.com`,而 `127.0.0.1:8756` 應該**拿掉**
- `resources` 的 `backend/` **絕對不能**進 iOS bundle（幾十 MB 的 Python 程式碼 + 券商 SDK,而且完全跑不到）

**做法**：拆 `tauri.ios.conf.json`（Tauri 2 支援 per-platform config 合併）。

#### ③ 版面是桌面優先的

- `tauri.conf.json` 的 `minWidth: 980`
- `styles.css` 的 media query 最窄到 720px,但 `.scroll` 的 `padding: 22px max(26px, calc((100% - 1180px) / 2))` 是為寬螢幕設計的
- `App.tsx:206` 的 `matchMedia('(max-width: 1040px)')` 是「窄視窗收合側邊欄」,不是手機版面
- `AllocationDonut` / `HistoryChart` 全靠 `hover` 顯示細節 —— **手機沒有 hover**,要改成 tap / 拖曳

手機版面不是縮小,是重排:側邊欄要變成底部 tab bar,表格要變成卡片列,Modal 要變成 bottom sheet。
這是**設計工作,不只是 CSS**,而且量不小。

#### ④ 上架不切實際,走個人佈建

一個只服務白名單 Google 帳號的財務 App,送 App Store 審核大機率被 4.2（最低功能性）
與「必須提供 demo 帳號」卡住。

**建議路徑**：Apple Developer Program（US$99/年）→ 用自己的憑證簽章 → 裝到自己的裝置,
provisioning profile 一年效期,到期重簽即可。**不送審。**
（免費 Apple ID 也能側載,但只有 7 天效期,每週重裝不現實。）

### C2. 值得順手拿的原生能力

既然做了原生殼,這些 Tauri 官方 plugin 幾乎是免費的：

- `tauri-plugin-biometric` — Face ID 解鎖。財務 App 值得
- `tauri-plugin-notification` — 負債待繳提醒（`due_status()` 已經算好了,只差推播）
- `tauri-plugin-haptics` — 記帳成功的觸覺回饋

### C3. 分期

| 期 | 內容 | 工作量 |
|---|---|---|
| C-1 | **手機版面**（純前端,先在 Safari 開雲端網址驗收） | 4–5 天 |
| C-2 | **雲端 mobile 授權**（bearer token + deep link,獨立 spec） | 3–4 天 |
| C-3 | **Tauri iOS 殼**（per-platform conf、Xcode 專案、簽章、裝機） | 2–3 天 |
| C-4 | Face ID + 推播 | 2 天 |

**C-1 有獨立價值** —— 做完就算不包 App,用 Safari 開也已經好用了。
建議先做 C-1 放著用一陣子,確認手機上真的會用,再投入 C-2 之後的部分。

---

## 建議順序

```
A1 拆元大 ────────── 1 天   ← 立刻可做,無前置
A2 富邦降級 ──────── 1 天
A3 收尾文件 ──────── 0.5 天
   ↓（此時 backend 已無 Windows-only 相依）
B1 macOS 三個阻擋 ── 1 週    ← ①資料目錄 ②kill_tree ③find_python
B2 腳本與打包 ────── 2 天
   ↓（此時有 Xcode 環境）
C1 手機版面 ──────── 4–5 天  ← 獨立價值,做完先用 Safari
C2 雲端 mobile 授權 ─ 3–4 天  ← 動身分層,獨立 spec
C3 iOS 殼 ────────── 2–3 天
C4 Face ID / 推播 ── 2 天
```

**總計約 5–6 週**（單人、非全職）。

其中 **A1 + A2 + A3 是完全獨立的**,做完就有價值（少 750 行、少一個壞掉的登入路徑),
就算後面 macOS / iOS 都不做也不虧。

---

## 不變條件檢查表（每個階段都要過）

- [ ] 沒有新增任何下單、改單、刪單的程式路徑
- [ ] `sync.py` 只替換「該券商」的 lot；未標記的一律擋住
- [ ] 沒有 API 的券商呼叫 `apply_plan` 仍然 `raise ValueError`（現在包含 fubon）
- [ ] `lot.cost` 仍是純成交價,手續費不進成本
- [ ] 雲端 `requirements.txt` 不出現 `fubon_neo` / `shioaji` / `pythonnet`
- [ ] 券商連線只從本機發出（iOS 不例外）
- [ ] `config.ini`、`.pfx`、SDK log 沒有進版控；`.dockerignore` 規則一律 `**/` 開頭
- [ ] 共用模組（`portfolio.py` / `fees.py` / `brokers.py` / `trade_logic.py` / `fx_logic.py` / `liability_logic.py`）改動後兩套測試都跑過
- [ ] 驗證後端改動時打了真實 API 端點,不是只跑獨立腳本
