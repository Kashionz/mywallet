# MyWallet · 個人資產配置與財務管理工作台

MyWallet 是一套專為個人設計的跨平台資產配置與財務管理應用程式。

系統整合了台股券商 API（**永豐金 Shioaji** 與 **富邦新一代 API**）、加密貨幣（**幣安現貨**）、銀行與集保 e 存摺帳務同步，並提供多幣別現金管理、負債追蹤、收支流水帳與 AI 財務健檢功能。未提供 API 的券商（如元大、國泰、凱基等）亦支援手動分批標記與維護。

### 技術架構

- **前端與桌面殼層**：Tauri 2 + React 19 + TypeScript 6 + Vite 8（支援桌面視窗版、純瀏覽器開發模式、macOS 遠端桌面版與 iOS 建置）
- **本機後端**：Python 3.10+（FastAPI），預設監聽本機 `127.0.0.1:8756`，受啟動權杖與來源門禁保護
- **雲端同步服務（選用）**：FastAPI + PostgreSQL + Docker（可自架於家用 Mac / Linux，透過 Tailscale 私人網路與 Google OAuth 白名單存取）

> **核心安全承諾：只讀不寫、絕不下單**
> 本專案是純粹的資產檢視與記帳工具。程式僅會查詢報價、查詢庫存與帳戶餘額，**絕不會執行任何委託下單、改單或刪單**（程式碼中完全沒有任何下單路徑，連模擬下單也沒有）。所有券商憑證（`.pfx`）、API 金鑰與銀行密碼永遠只留在你自己的本機電腦上，不會上傳至雲端。

---

## 目錄

1. [功能特色](#一功能特色)
2. [環境需求](#二環境需求)
3. [安裝方式](#三安裝方式)
4. [快速開始](#四快速開始)
5. [使用範例與核心工作流](#五使用範例與核心工作流)
6. [設定說明](#六設定說明)
7. [專案結構與開發驗證](#七專案結構與開發驗證)
8. [雲端同步架構（選用）](#八雲端同步架構選用)
9. [常見問題與故障排除 (FAQ)](#九常見問題與故障排除-faq)
10. [進階文件與參考資源](#十進階文件與參考資源)

---

## 一、功能特色

- **雙引擎台股行情與多券商庫存同步**
  - **行情調度**：預設以永豐 Shioaji 為主、富邦 Neo 為備援（解決永豐 `snapshots` 每日流量上限問題）；未安裝任何券商 SDK 時，自動退回以成本價估算市值。
  - **安全庫存同步**：按券商（`lot.broker`）獨立比對與替換批次，絕不影響其他券商或未標記券商的部位。
  - **永豐當日成交回報同步**：可讀取已登入永豐帳戶的當日股票成交回報並自動去重保存（獨立於手動記帳，不影響持股與現金）。
- **加密貨幣與幣安現貨整合**
  - 支援手動記錄加密貨幣（USD）批次，自動抓取幣安 USDT 現貨交易對公開行情並依 USD/TWD 即時匯率換算台幣市值。
  - 支援以「唯讀 API Key」同步幣安現貨帳戶餘額（可用量＋鎖定量）。
- **銀行、交割戶與集保 e 存摺同步**
  - 支援**永豐證券交割戶**、**富邦證券交割戶**、**集保 e 存摺**（跨行交割戶餘額與集保庫存對帳）、**玉山銀行**與**國泰世華銀行**（透過本機 Edge 瀏覽器登入抓取台外幣存款餘額、信用卡本期應繳與刷卡明細匯入）。
  - 外部來源查詢失敗時明確報錯，**絕不將錯誤頁面當成餘額 0 寫入**，保障淨值走勢準確。
- **全方位帳務、負債與收支流水**
  - **多幣別現金帳戶**：支援 TWD、USD、JPY 等多幣別，每 30 分鐘自動更新即時匯率，支援換匯與轉帳紀錄。
  - **負債與待繳提醒**：管理貸款與信用卡未償餘額、設定每月繳款日；逾期未記還款時自動於頂部顯示「待繳」提示。
  - **收支流水與固定收支**：支援多幣別收入／支出明細、自訂分類，以及每月固定收支規則（薪資、房租、訂閱等逐月確認入帳）。
  - **全部賣出試算**：展開持股即可試算扣除券商手續費折扣與證交稅（股票 0.3%、ETF 0.1%）後的實收淨額與實收損益。
- **AI 財務健檢與匿名資料匯出**
  - 整合 OpenAI 模型，依據目前資產、負債、目標配置與近 12 個月消費趨勢產生風險重點與可執行建議（僅傳送彙整數據，不傳送帳號、商家或憑證）。
  - 提供「資料匯出」工具，可一鍵匿名化金融機構名稱、隱藏精確金額或自由文字後匯出 JSON，方便交由其他 AI 工具分析。
- **跨裝置雲端同步與遠端指令佇列（選用）**
  - 支援將 PostgreSQL 設為唯一真實來源（SoT），在手機或另一台 Mac 查看與記帳，並透過指令佇列（Job Queue）遠端請家中的 Windows 主機執行同步。
  - 內建獨立的對外記帳 Bot API（支援 MCP 與 REST），可安全授權給外部 AI 機器人進行日常記帳。

---

## 二、環境需求

在開始安裝前，請確認開發環境符合以下要求：

| 項目 | 版本需求 | 說明與注意事項 |
|---|---|---|
| **Node.js** | `20.19+` 或 `22+` | 用於建置 React 前端與執行開發腳本。 |
| **Python** | 建議 **`3.13`** | 本機 FastAPI 後端服務（最低 `3.10+`）。**注意：富邦 SDK 目前尚不支援 Python 3.14**。macOS 建議透過 Homebrew 建立虛擬環境。 |
| **Rust** | 最新穩定版 (`1.77.2+`) | **僅在需要執行桌面視窗版或打包安裝檔時才需要**。純瀏覽器開發模式可免安裝。安裝方式見 [Tauri 官方環境指南](https://tauri.app/start/prerequisites/)。 |
| **Microsoft Edge** | 系統內建 | 僅在使用玉山／國泰網銀同步功能時需要（Playwright 直接調用系統已有的 Edge，不另下載 Chromium）。 |

---

## 三、安裝方式

### 1. 建立 Python 虛擬環境並安裝依賴

請在專案根目錄下執行對應作業系統的指令：

**Windows（Command Prompt 或 PowerShell）：**

```bat
py -3.13 -m venv .venv
.venv\Scripts\python -m pip install -r backend\requirements.txt
npm install
```

**macOS ／ Linux：**

```bash
python3.13 -m venv .venv
.venv/bin/python -m pip install -r backend/requirements.txt
npm install
```

**預期結果與注意事項：**
- `backend/requirements.txt` 會自動安裝 FastAPI、Uvicorn、Playwright 以及永豐的 `shioaji`（Windows 與 macOS arm64 皆有 PyPI wheel）。
- 桌面版與啟動腳本會優先尋找專案根目錄的 `.venv`；若想指定其他 Python 直譯器路徑，可設定環境變數 `MYWALLET_PYTHON`。
- **請勿刪除根目錄的 `.npmrc`**：裡面的 `include=dev` 可確保即使系統環境設了 `NODE_ENV=production`，`npm install` 仍會正確安裝 Vite、TypeScript 與 Tauri CLI 等開發套件。

### 2. 安裝券商 SDK（選用）

> **提示**：即使不安裝任何券商 SDK，MyWallet 依然可以正常啟動並使用所有記帳、預算與配置功能，此時持股會以**買入成本價**估算市值，並在畫面上明確提示。

- **永豐金（Shioaji — 帳務 + 行情）**：已隨上一步驟的 `requirements.txt` 自動安裝完成，只需在設定中填入 API Key 即可。
- **富邦證券（`fubon_neo` — 帳務 + 行情備援）**：`fubon_neo` 不在 PyPI 上，請先至[富邦新一代 API 官網下載頁面](https://www.fbs.com.tw/TradeAPI/docs/download/download-sdk/)下載對應平台的 `.whl` 檔案，接著執行以下指令安裝：

**Windows 安裝富邦 SDK 範例：**

```bat
.venv\Scripts\python -m pip install fubon_neo-<版本號>-cp37-abi3-win_amd64.whl
.venv\Scripts\python -m pip install --no-deps pyee==13.0.1
```

**macOS 安裝富邦 SDK 範例（依架構選擇 arm64 或 x86_64 檔名）：**

```bash
.venv/bin/python -m pip install fubon_neo-<版本號>-cp37-abi3-macosx_<架構>.whl
.venv/bin/python -m pip install --no-deps pyee==13.0.1
```

**為什麼需要補跑 `pyee==13.0.1`？**
富邦 SDK 2.3.0 的行情相依套件宣告了 `pyee<12`，但玉山／國泰網銀同步所使用的 Playwright 需要 `pyee>=13`。由於本專案的富邦行情只使用 REST API，安裝富邦 wheel 後強制將 `pyee` 恢復為 `13.0.1`，即可同時保留富邦 API 與銀行瀏覽器自動化功能（執行 `pip check` 時若看到版本宣告衝突警告屬正常現象）。

---

## 四、快速開始

你可以依照使用情境選擇「桌面視窗版」或「純瀏覽器版」啟動專案。

### 方式 A：啟動桌面視窗版（推薦，需安裝 Rust）

在專案根目錄執行：

```bat
npm run app
```

若先前有殘留的舊程序或遇到連接埠 `8756` / `1420` 被佔用，請改用：

```bat
npm run app:fresh
```

**預期結果與注意事項：**
- Tauri 會編譯桌面殼層並開啟 MyWallet 視窗，同時在背景**自動產生單次啟動權杖（Token）並拉起 Python 後端**（監聽 `127.0.0.1:8756`）。
- 開發模式下預設啟用 `MYWALLET_RELOAD=1`，當你修改 `backend/*.py` 檔案並存檔時，後端會自動重啟並印出 `[mywallet] 後端已重新載入`。
- 點擊視窗右上角的「關閉」只會將程式最小化至系統匣（System Tray）；若要徹底關閉程式與後端，請右鍵點擊系統匣圖示選擇「**結束 MyWallet**」。

---

### 方式 B：啟動純瀏覽器版（免安裝 Rust，最快體驗）

因為本機後端設有安全門禁（`backend/local_guard.py`），手動啟動後端時必須先在環境變數設定一組隨機的 `MYWALLET_API_TOKEN`，並在瀏覽器分頁完成配對。

**步驟 1：產生隨機權杖並啟動後端（以 Windows PowerShell 為例）**

```powershell
$env:MYWALLET_API_TOKEN = (& .venv/Scripts/python -c "import secrets; print(secrets.token_hex(32))")
Write-Host "本次啟動權杖: $env:MYWALLET_API_TOKEN"
./start-backend.bat
```

*(macOS / Linux 請先 `export MYWALLET_API_TOKEN=$(.venv/bin/python -c "import secrets; print(secrets.token_hex(32))")`，再執行 `./start-backend.sh`)*

**預期結果**：終端機顯示 `[mywallet] 後端啟動於 http://127.0.0.1:8756`。

**步驟 2：開啟另一個終端機視窗啟動前端**

```bat
./start-web.bat
```

*(macOS / Linux 可直接執行 `npm run dev`)*

**預期結果**：Vite 開發伺服器啟動於 `http://127.0.0.1:1420`。

**步驟 3：在瀏覽器配對啟動權杖**

用瀏覽器打開 `http://127.0.0.1:1420`，按 `F12` 開啟開發者工具（Console），貼上以下指令（將 `<本次啟動權杖>` 替換為步驟 1 印出的字串）：

```javascript
sessionStorage.setItem('mywallet.localApiToken', '<本次啟動權杖>');
location.reload();
```

**預期結果**：頁面重新整理後即可正常載入資產快照。此權杖僅保存在該瀏覽器分頁的 `sessionStorage`，若重啟後端更換了權杖，請重新執行步驟 3。

---

### 方式 C：打包桌面版安裝檔

**1. 打包完整本機桌面版（含 Python 後端原始碼白名單）：**

```bat
npm run app:build
```

- **預期結果**：安裝檔會產出於 `src-tauri/target/release/bundle/`。
- **安全保證**：打包腳本（`scripts/stage-backend.mjs`）只會依據 `scripts/backend-resources.txt` 白名單複製程式碼與範本檔；你的 `config.ini`、`data/` 個人帳務資料、備份檔、憑證與 log **絕對不會被打包進安裝檔**。

**2. 打包 Mac 遠端桌面版（不啟動 Python、純連家用雲端服務）：**

若你的券商連線保留在 Windows 主機，想在 Mac 上打包一個只連自家雲端服務的原生 App：

```bash
npm ci
npm run app:build:remote -- --url https://你的私人服務網址
```

- **預期結果**：產出 `.app` 與 `.dmg` 安裝檔，開啟後透過 Google 登入即可查看與記帳，Mac 端不需要安裝 Python 或券商憑證。詳見 [`docs/selfhost-macos.md`](docs/selfhost-macos.md)。

---

## 五、使用範例與核心工作流

### 1. 介面導覽架構

MyWallet 採用**四群組 × 子分頁**的雙層導覽設計（桌機為三欄工作台，手機為底部四分頁＋中央「＋」記帳鈕）：

| 群組 | 包含子分頁 | 核心用途 |
|---|---|---|
| **總覽** | 全部 ／ 淨值走勢 ／ 持股 ／ 目標偏離 ／ 現金流 ／ AI 健檢 | 檢視總資產、淨資產（扣除負債）、未實現損益、今日損益、成本基準對比走勢與 AI 財務分析。 |
| **投資** | 持股 ／ 交易紀錄 ／ 目標配置 ／ 股息 | 檢視各檔持股均價、現價來源、展開批次明細與全部賣出稅費試算、設定目標配置比例、同步券商庫存。 |
| **資金** | 帳戶 ／ 負債 ／ 還款紀錄 | 管理台外幣銀行與交割戶餘額、記錄換匯／轉帳、管理信用卡與貸款待繳金額、執行銀行與集保同步。 |
| **收支** | 流水 ／ 固定收支 | 記錄日常收入與支出明細、管理自訂分類、設定每月固定收支規則（如薪資、房租、訂閱）並逐月確認。 |

---

### 2. 資料格式與初始化範例

本機模式下，所有資料皆存放在 `backend/data/` 目錄下（已加入 `.gitignore`）。初次使用時，你可以直接在 App 介面新增，或將 `backend/data/portfolio.example.json` 複製為 `backend/data/portfolio.json` 手動編輯：

```bat
copy backend\data\portfolio.example.json backend\data\portfolio.json
```

`backend/data/portfolio.json` 結構範例：

```jsonc
{
  "stocks": [
    {
      "id": "stk-2330",
      "symbol": "2330",          // 股票代碼
      "name": "台積電",
      "market": "TSE",           // 市場別：TSE / OTC / ESB / TIB / PSB / CRYPTO
      "dividends": 0,            // 累積已領股利
      "lots": [                  // 支援分批記錄不同買進成本與所屬券商，系統自動算加權平均
        { "shares": 2000, "cost": 900, "broker": "fubon" },
        { "shares": 1000, "cost": 880, "broker": "cathay", "note": "定期定額" }
      ]
    }
  ],
  "cash": [
    { "id": "cash-1", "institution": "永豐交割戶", "currency": "TWD", "amount": 100000 },
    { "id": "cash-2", "institution": "玉山外幣帳戶", "currency": "JPY", "amount": 50000 }
  ]
}
```

- **券商代碼正規化**：`broker` 欄位可填代碼（`fubon` / `sinopac` / `yuanta` / `cathay` / `kgi` / `binance`）或中文（`富邦`、`永豐`、`國泰`…），留空則視為「未指定（untagged）」。
- **自動輪替備份**：每次修改存檔前，系統會自動將舊檔備份至 `backend/data/backups/`（最多保留最近 20 份）。
- **其他帳本檔案**：
  - `backend/data/history.jsonl`：每日淨值與成本基準歷史紀錄
  - `backend/data/trades.jsonl`：買賣交易流水帳
  - `backend/data/expenses.jsonl` ／ `incomes.jsonl`：收支流水帳
  - `backend/data/expense_categories.json`：自訂收支分類

---

### 3. 多券商持股同步與安全保護規則

當你的持股分散在多家券商（例如同一檔 `3231` 在永豐有 2 張、元大 1 張、國泰 2 張）時，點擊「投資 › 持股」右上角的「**同步庫存**」會遵循以下三條鐵律：

1. **只動該券商的批次**：與永豐同步時，只會比對並替換 `lot.broker == "sinopac"` 的那 2 張，元大與國泰的部位完全不動。
2. **未標記券商的批次（Untagged）保護**：若某個批次未標記券商，系統無法判斷它是否屬於永豐，同步清單會標示「待標記」並擋下，避免重複計算。請先至「編輯持股」為批次標上券商。
3. **「已無部位」獨立確認機制**：若本地標記了某券商、但該券商 API 查無此持股（通常代表已賣出），屬於唯一會**減少持倉**的操作：
   - 預設**絕不勾選**，也不會放進自動建議。
   - 手動勾選並套用時，會跳出二次確認對話框，逐檔列出將移除的股數與影響。
   - 送出前會再次向券商 API 核對，並於存檔前寫入 `backend/data/backups/` 備份。

---

### 4. 銀行、交割戶與集保同步對照表

在「資金 › 帳戶」點擊右上角「**同步帳戶**」，系統會先列出差異供你勾選，**只會更新已對應且勾選的帳戶**（來源查不到的帳戶不會被歸零）：

| 同步來源 | 取得的資料內容 | 憑證與驗證方式 |
|---|---|---|
| **永豐證券交割戶** | 交割戶台幣餘額 | 直接沿用永豐 Shioaji API 連線，不需額外設定。 |
| **富邦證券交割戶** | 交割戶台幣餘額與可用餘額（限台北富邦或 LINE Bank 交割戶） | 直接沿用富邦 Neo 登入連線，不需額外設定。 |
| **集保 e 存摺** | 所有綁定為證券交割戶的銀行餘額（含外幣）＋「集保庫存對帳」（唯讀比對） | 於「⚙ 設定 › 集保 e 存摺」輸入身分證字號與集保密碼，首次需收 Email／簡訊驗證碼。**系統不儲存密碼**，僅保存本機登入 Token。 |
| **玉山銀行** | 台外幣存款餘額 ＋ 信用卡本期應繳 ＋ 刷卡明細（可匯入收支） | 每次查詢時輸入網銀密碼（記住身分證與使用者名稱），由本機 Edge 開啟網銀登入。 |
| **國泰世華銀行** | 台幣存款餘額 ＋ 信用卡本期應繳 ＋ 已出帳刷卡明細（可匯入收支） | 每次查詢時輸入網銀密碼。新電腦首次需收驗證碼，可選擇加入國泰信任裝置。 |

> **注意**：集保、玉山与國泰使用的是非公開 App／網銀介面，登入時銀行可能會詢問「另一處已登入，是否繼續？」，程式**絕不會自動代按確認**，以免將你手機上的 App 踢下線或觸發風控鎖帳。

---

### 5. 日常記帳邏輯（交易、負債、收支）

- **買賣記帳（不連動下單）**：點擊左側窄軌「＋」可記錄買進或賣出。賣出時必須指定**從哪一個批次（lot）扣除**，並即時試算手續費、證交稅與已實現損益。交易紀錄支援事後編輯（反轉舊影響後套用新值），但**刪除交易紀錄不會自動還原持倉或現金**。
- **負債與還款**：信用卡同步進來的金額會寫入「本期應繳」，繳費後請點擊「記一筆還款」（可拆本金與利息）。刪除還款紀錄同樣不自動還原餘額。
- **收支流水與固定收支**：收支流水與現金帳戶餘額是**分離設計**（記一筆消費不會自動扣減銀行存款餘額，避免與銀行餘額同步衝突）。多幣別消費摘要會按幣別分開顯示，不做隱含換算。

---

## 六、設定說明

### 設定檔位置

- **桌面視窗版（`npm run app` 或安裝版）**：讀取系統 App 資料目錄下的 `MYWALLET_DATA_DIR/config.ini`。建議直接在 App 內的「**⚙ 設定 → 券商連線**」填寫並勾選「寫回 config.ini」，即可確保存入正確路徑。
- **手動啟動後端（`start-backend.bat` / `start-backend.sh`）**：讀取 `backend/config.ini`。可先從範本複製一份：

```bat
copy backend\config.example.ini backend\config.ini
```

> ⚠️ **安全警告**：`config.ini` 為純文字檔，內含密碼與 API 金鑰。`.gitignore` 與 `.dockerignore` 皆已排除此檔案，**請勿將它提交至版控或分享給他人**。

### `config.ini` 完整參數說明

```ini
[app]
host = 127.0.0.1
port = 8756
; 自動更新行情間隔（秒），1800 = 30 分鐘，硬下限為 15 秒（避免觸發永豐 snapshots 流量上限）
refresh_seconds = 1800
; 行情來源模式：
; auto = 永豐優先，未連上或單檔取不到價時自動由富邦備援
; sinopac = 只用永豐
; fubon = 只用富邦
provider = auto
auto_login = true

[sinopac]
api_key = 你的永豐 API Key
secret_key = 你的永豐 Secret Key
auto_login = true

[fubon]
account_id = 你的身分證字號
password = 你的登入密碼
; 填寫憑證所在資料夾即可，程式會自動尋找裡面的 .pfx 檔
cert_path = C:\CAFubon\你的身分證字號
; 富邦 .pfx 憑證密碼常見為身分證字號（英文大寫），不一定是空白
cert_password =
auto_login = true

[binance]
; 僅需啟用「讀取」權限，切勿勾選現貨交易、提領或合約權限
api_key =
secret_key =

[fees]
; 未標券商（或不是國泰／永豐／富邦）的費率
; 台股手續費公式：成交金額 × 0.1425% × discount（不低於 min_fee）
; 證交稅公式：一般股票 0.3%、ETF（代碼 00 開頭）0.1%（法定、不分券商）
discount = 0.6
min_fee = 20
; 美股複委託費率（0.08%）、ETF 每筆均一價（USD；留空 = ETF 也照費率）、每筆最低
us_rate = 0.0008
us_etf_fee = 3
us_min_fee = 0
; 英股費率（0.15%）與每筆最低
uk_rate = 0.0015
uk_min_fee = 0
; 定期定額：台股每筆固定手續費；美股每筆固定費（USD，有填就優先）或費率（無低收）
; 留空 = 照一般費率
tw_dca_fee =
us_dca_fee =
us_dca_rate =

[fees.fubon]
; 各券商自己的費率（fees.cathay／fees.sinopac／fees.fubon），欄位同上；沒寫的欄位用內建預設
discount = 0.28
min_fee = 1

[fx]
; 當線上匯率 API (tw.rter.info) 無法連線時的離線備援匯率與快取時間（分鐘）
jpy_twd = 0.213
usd_twd = 32.0
cache_minutes = 30

[openai]
; 選用：用於總覽頁「AI 財務健檢」，金鑰僅由後端讀取，不會傳至前端
; 亦可透過環境變數 OPENAI_API_KEY 與 OPENAI_MODEL 設定
api_key =
model = gpt-5.6-terra

[cloud]
; 選用：跨裝置雲端同步設定（預設 false，純本機運作完全不依賴雲端）
enabled = false
base_url = https://wallet.example.com
; 本機 agent 的明文 token（雲端資料庫只存其 SHA-256 雜湊）
agent_token =
```

### 手續費依券商計算

每筆交易照它選的券商計算手續費（賣出沒選就看賣的是哪家的批次）；持股的「全部賣出」估算與美股、英股成本裡的買進手續費則照每一批的券商，全部賣出時每家券商各算一筆。

國泰、永豐、富邦內建 2026-11 查到的電子下單牌告當預設值（國泰 2.8 折、永豐 2 折、富邦 2.8 折，低收都是 1 元；美股國泰 0.08%＋ETF 3 美元、永豐 0.08%、富邦 0.25%），實際費率因人而異，可在 **設定 → 費率** 點券商修改（寫回 `config.ini`）。瀏覽器版只能看、不能改，費率跟著本機推上雲端。

**定期定額**另有費率：記一筆買進時「下單方式」選「定期定額」，手續費照那家券商的定期定額費率；美股持股在「編輯持股」把那一批勾成定期定額，成本裡的買進手續費就照定期定額費率（一批常是好幾次扣款合在一起，固定費只算一筆，會略為低估）。內建預設（多為到 2026-12-31 的優惠）：台股三家都是每筆 1 元；美股國泰每筆 0.1 美元、永豐每筆 0.01 美元、富邦 0.1%。未指定券商沒有定期定額費率，照一般費率算。

### 外觀與個人偏好設定

在 App 左下角點擊「**⚙ 設定**」可調整以下視覺偏好（儲存於該裝置的 `localStorage`，不寫入 `config.ini`）：
- **六套主題色系**：靛藍、紫羅蘭、青碧、琥珀、玫瑰、石墨。
- **漲跌配色習慣**：預設為台股習慣的**紅漲綠跌**，可切換為歐美習慣的**綠漲紅跌**（獨立於主題色，確保損益判讀清晰）。
- **表格密度**：支援寬鬆、標準、緊密三種模式。

---

## 七、專案結構與開發驗證

### 目錄結構

```text
mywallet/
├── src/                        # React 19 前端原始碼
│   ├── App.tsx                 # 外殼：snapshot 輪詢、兩層導覽、狀態橫幅、Modal 掛載
│   ├── nav.ts                  # 四群組 × 子分頁導覽定義與各頁所需的流水帳映射
│   ├── pages/                  # overview / invest / funds / flow 各群組桌面與手機畫面
│   ├── selectors/              # 畫面統計數字與圖表資料的純函式（附單元測試）
│   ├── hooks/                  # 流水帳載入 (useLedger)、歷史走勢、RWD 斷點等共用 Hook
│   ├── components/             # UI 元件（shell 導覽殼、wb 工作台元件、record 記帳、settings、modals）
│   ├── api.ts                  # 後端 REST API 客戶端
│   ├── remoteSync.ts           # 遠端同步指令佇列前端邏輯
│   ├── remoteClient.ts         # Mac 遠端桌面版的原生 HTTPS 客戶端
│   ├── format.ts               # 金額、百分比與漲跌顏色統一格式化工具
│   └── styles.css              # 設計系統（CSS 變數與語意化樣式）
├── backend/                    # Python FastAPI 本機後端
│   ├── main.py                 # FastAPI 應用程式入口與 Middleware 掛載
│   ├── runtime.py              # 設定管理、券商連線 Hub、雲端 Proxy 與 Snapshot 組裝
│   ├── routers/                # REST 端點（system / providers / stocks / cash / cashsync / debt / ledger 等）
│   ├── local_guard.py          # 本機 API 安全門禁（Origin 白名單與啟動權杖驗證）
│   ├── market_data.py          # 行情調度器（永豐優先、富邦備援、斷線重連）
│   ├── sinopac_client.py       # 永豐 Shioaji SDK 封裝
│   ├── fubon_client.py         # 富邦 Neo SDK 封裝
│   ├── sync.py                 # 券商庫存比對、按券商批次替換與已無部位移除邏輯
│   ├── *_logic.py / portfolio.py / fees.py / brokers.py  # 核心計算與記帳純函式（與雲端容器共用）
│   ├── tdcc*.py / esun*.py / cathay*.py / bank_*.py      # 集保 e 存摺與玉山／國泰網銀同步模組
│   ├── cloud_agent.py / jobs.py / remote_sync_jobs.py    # 雲端推送、快取拉取與遠端指令佇列執行器
│   ├── tools/                  # 端點驗證 (verify_endpoints.py)、雲端遷移、永豐 API 簽署測試工具
│   └── test_*.py               # 後端單元測試
├── cloud/                      # 跨裝置雲端服務（FastAPI + PostgreSQL）
│   ├── app/                    # 雲端 API、OAuth 認證、Schema 版本協商、指令佇列與對外 Bot API
│   └── selfhost/               # Docker Compose 部署設定與範本
├── src-tauri/                  # Tauri 2 Rust 殼層（負責拉起 Python 後端、系統匣、開機自啟、iOS 支援）
├── e2e/                        # Playwright 端對端測試（攔截 /api/** 並以 backend-logic.ts 驗證）
├── scripts/                    # 自架管理腳本 (selfhost.py)、Docker context 檢查與打包腳本
└── docs/                       # 架構與功能設計文件
```

### 開發與自動化測試指令

修改程式碼後，請執行對應的驗證指令（CI 流程定義於 [`.github/workflows/ci.yml`](.github/workflows/ci.yml)）：

```bash
# 1. 前端與 E2E 型別檢查
npm run typecheck

# 2. 前端單元測試（Vitest）
npm run test:run

# 3. 前端 Playwright E2E 測試（指定 1437 port 避免與執行中的 App 1420 port 衝突）
E2E_PORT=1437 npx playwright test

# 4. 本機後端單元測試
cd backend && python -m unittest discover -p "test_*.py"

# 5. 本機後端真實 HTTP 端點驗證（使用沙盒設定啟動真實服務測試所有路由，不連券商、不動真實資料）
cd backend && python tools/verify_endpoints.py
```

---

## 八、雲端同步架構（選用）

若希望在手機或另一台電腦查看與管理帳務，`cloud/` 提供了獨立的 FastAPI + PostgreSQL 容器服務（支援 Google OAuth 單一 Email 白名單登入，並可搭配 Tailscale 私人網路部署於家用 Mac 或伺服器）。

- **資料真實來源（SoT）切換**：當本機 `config.ini` 設定 `[cloud] enabled = true` 時，PostgreSQL 成為持倉、現金、目標與各流水帳的唯一真實來源；本機寫入會帶 `version` 樂觀鎖先打往雲端（衝突時回傳 `409`），本機 `backend/data/*.json(l)` 則轉為每 30 秒從雲端拉回的本地快取。
- **憑證零外洩與遠端指令佇列**：雲端容器**不安裝任何券商 SDK，也不儲存任何憑證**。在手機或遠端 Mac 點擊「請本機同步」時，雲端只會寫入一筆待辦指令（Job），由家中開著的 Windows 本機 Agent 領取並以本地憑證執行後寫回結果。**遠端指令佇列永遠沒有「移除持倉」的路徑**。

### 檢查雲端服務健康狀態

```bash
curl https://<你的服務網址>/api/health      # 預期回傳 {"ok":true,...,"schemaVersion":N}
curl https://<你的服務網址>/api/health/db   # 預期回傳 {"ok":true}
```

### 雲端故障時如何安全退回純本機模式

若雲端服務維護中或網路中斷，只需兩步即可無縫切回純本機模式：

1. 將本機 `config.ini` 中的 `[cloud] enabled` 改為 `false`。
2. 執行 `npm run app:fresh` 重啟後端。

退回後，本機的 `portfolio.json` 與 `*.jsonl` 會立即恢復為真實來源（內容為最後一次每 30 秒同步成功的快取，不會是空的）。待雲端恢復後，可執行 `cd backend && python tools/cloud_migrate.py --push` 將期間的變更安全地 upsert 回雲端。完整建置與部署步驟請參閱 [`cloud/README.md`](cloud/README.md) 與 [`docs/selfhost-macos.md`](docs/selfhost-macos.md)。

---

## 九、常見問題與故障排除 (FAQ)

### 1. 行情與富邦憑證相關

**Q：行情一直顯示「未登入」？**
- 請先確認虛擬環境已安裝富邦 SDK（`.venv\Scripts\python -m pip show fubon_neo`），並到「⚙ 設定 → 券商連線」確認憑證路徑指到有效的 `.pfx` 檔案。富邦憑證需在有效期限內，且同一帳號同時僅允許一個連線。

**Q：出現 `certificate key error`（憑證密碼錯誤）？**
- 富邦 `.pfx` 預設密碼常見為你的**身分證字號（英文大寫）**，不一定是空白。為避免重複嘗試觸發券商鎖帳號，請在終端機用 `cryptography` 進行**本機離線驗證**（完全不會發送網路請求）：

```bat
.venv\Scripts\python -m pip install cryptography
.venv\Scripts\python -c "from cryptography.hazmat.primitives.serialization import pkcs12; pkcs12.load_key_and_certificates(open(r'C:\CAFubon\你的ID\你的ID.pfx','rb').read(), b'你要測試的密碼'); print('密碼正確！')"
```

**Q：訊息顯示「無簽署完成 API 使用風險暨聲明書帳號」？**
- 代表帳密與憑證皆正確，但尚未向營業員完成「API 使用風險暨聲明書」簽署（通常簽署後次日生效）。生效前系統會自動以成本價估算市值。

---

### 2. 永豐 Shioaji 簽署與帳務權限

**Q：永豐同步一直提示「尚未通過 API 測試」或回傳 `406 Account Not Acceptable`？**
- 永豐將帳務類 API（查庫存、查交割戶餘額）鎖在 `signed=True` 之後，而觸發 `signed=True` 必須在模擬模式送出一筆委託測試。這代表即使本程式完全不下單，你的 **永豐 API Key 仍需勾選「交易」與「帳務」權限**才能完成首次開通（若只拿永豐當行情來源則不需開通）。
- **開通步驟**：
  1. 前往[永豐簽署中心](https://www.sinotrade.com.tw/newweb/signCenter/S_openAPI/)完成證券 API 簽署（**必須早於**步驟 3 的測試時間）。
  2. 前往[永豐 API 管理頁面](https://www.sinotrade.com.tw/newweb/PythonAPIKey/)確認 API Key 已勾選「交易」與「帳務」。
  3. 於平日 08:00–20:00 在終端機親自執行測試工具：
     ```bat
     .venv\Scripts\python backend\tools\sinopac_api_test.py --order
     ```
  4. 等待約 5 分鐘後檢查是否通過：
     ```bat
     .venv\Scripts\python backend\tools\sinopac_api_test.py --check
     ```

**Q：永豐出現 `Sign data is timeout` 登入失敗？**
- 這通常是因為電腦系統時間與永豐伺服器時間誤差過大，請至作業系統設定進行網路時間校正（NTP 同步）。

---

### 3. 啟動、連接埠與開發環境問題

**Q：啟動時印出「`port 8756 已在使用中，拒絕沿用未受管理的後端`」或「`本機後端拒絕請求（啟動權杖不符）`」？**
- 為確保安全，桌面 App 只會連線到自己親手啟動、且通過本次權杖簽章驗證的後端，不會沿用背景殘留的舊行程。
- 你可以直接執行 `npm run app:fresh` 自動清理舊程序並重啟，或用以下 PowerShell 指令查詢佔用 Port `8756` 的行程：

```powershell
Get-NetTCPConnection -LocalPort 8756 -State Listen | ForEach-Object { Get-Process -Id $_.OwningProcess }
```

**Q：`npm install` 後執行 `npm run app` 卻提示找不到 `tauri`？**
- 若你的系統環境變數設定了 `NODE_ENV=production`，npm 預設會跳過 `devDependencies`。請確認根目錄的 `.npmrc`（內含 `include=dev`）未被刪除，或手動執行：

```bat
npm install --include=dev
```

**Q：修改了 Python 後端程式碼或 `config.ini`，但畫面行為沒變？**
- `npm run app` 預設會監看 `backend/*.py` 並自動重載後端（終端機印出 `[mywallet] 後端已重新載入`）。但若你是修改 `config.ini`，或是使用 `start-backend.bat` 手動啟動且未設定 `MYWALLET_RELOAD=1`，請執行 `npm run app:fresh` 或手動重啟後端以套用變更。

---

## 十、進階文件與參考資源

### 專案內部設計與運維文件

- [`AGENTS.md`](AGENTS.md)：開發驗證要求、架構不變條件與安全鐵律
- [`cloud/README.md`](cloud/README.md)：雲端同步服務建置、Google OAuth 設定、對外記帳 Bot API 規格與資料遷移指南
- [`docs/selfhost-macos.md`](docs/selfhost-macos.md)：macOS 家用主機自架、Tailscale Serve/Funnel、備份還原、三端更新與跨裝置遠端同步 SOP
- [`docs/bank-sync.md`](docs/bank-sync.md)：銀行網銀與集保 e 存摺同步架構與維護指南
- [`docs/ios-build.md`](docs/ios-build.md)：iOS 建置與個人裝置佈建說明

### 外部官方文件

- [永豐金 Shioaji 官方文件](https://sinotrade.github.io/) ／ [Snapshot 報價說明](https://sinotrade.github.io/tutor/market_data/snapshot/) ／ [API 流量與連線限制](https://sinotrade.github.io/tutor/limit/)
- [富邦新一代 API 官方文件](https://www.fbs.com.tw/TradeAPI/docs/welcome/) ／ [SDK 下載專區](https://www.fbs.com.tw/TradeAPI/docs/download/download-sdk/)
