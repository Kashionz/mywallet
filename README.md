<p align="center">
  <img src="src-tauri/icons/icon-source.svg" width="96" alt="MyWallet 圖示">
</p>

<h1 align="center">MyWallet</h1>

<p align="center">在自己電腦上執行的資產配置和記帳工具，只查帳、不下單</p>

---

## 這是什麼

MyWallet 會把你在各家券商、銀行、集保和幣安的持股與餘額整理到同一個畫面，算出淨資產、損益，以及跟目標配置差了多少。

如果你在好幾家券商和銀行都有帳戶，平常得一家一家打開 App 才湊得出全部資產。MyWallet 就是為了省掉這件事。它只會查詢和記帳，程式裡沒有下單、改單或刪單的功能。憑證、API 金鑰和網銀密碼都只存在你自己的電腦上。

| 桌機版總覽 | 手機版總覽 |
|---|---|
| <img src="docs/images/overview-desktop.png" alt="桌機版總覽畫面" width="640"> | <img src="docs/images/overview-mobile.png" alt="手機版總覽畫面" width="220"> |

<sub>截圖裡的數字是測試用的假資料。</sub>

### 可以做什麼

- 抓台股報價。預設用永豐 Shioaji，抓不到時改用富邦 Neo。兩家 SDK 都沒裝的話，市值會先用買進成本估。
- 從券商同步庫存。同步永豐時只會更新標成永豐的持股，其他券商和沒標券商的不會被動到。券商那邊已經沒有的持股，要你自己勾選、再確認一次才會刪掉。
- 同步銀行和交割戶餘額，目前支援永豐和富邦交割戶、集保 e 存摺、玉山、國泰世華。玉山和國泰會用你電腦上的 Edge 登入網銀。
- 用唯讀的 API Key 同步幣安現貨餘額，按 USDT 報價換成台幣。
- 記帳：買賣、多幣別現金、換匯和轉帳、貸款和信用卡、日常收支，還有薪水、房租這類每月固定的收支。
- AI 財務健檢（選用）：把彙總後的數字送給 OpenAI 分析，不會送出帳號、商家名稱或憑證。
- 雲端同步（選用）：自己架一台 FastAPI + PostgreSQL 伺服器，就能在手機或另一台電腦上看帳和記帳。

畫面分成「總覽」、「投資」、「資金」、「收支」四大區。桌機版是三欄排版，手機版用底部分頁切換，中間的「＋」按鈕用來記帳。

---

## 安裝

### 需求

| 項目 | 版本 | 用途 |
|---|---|---|
| Node.js | `^20.19` 或 `>=22.12` | 必裝，Vite 8 要求這個版本 |
| Python | 3.13（CI 用的版本） | 必裝，跑本機後端 |
| Rust | `1.77.2` 以上 | 只有桌面視窗版和打包安裝檔才需要，安裝方式見 [Tauri 環境指南](https://tauri.app/start/prerequisites/) |
| Microsoft Edge | Windows 內建 | 只有同步玉山、國泰網銀時才需要 |

### 步驟

前端用 npm 安裝，後端用 pip 裝在 venv 裡。

**Windows**

```bat
py -3.13 -m venv .venv
.venv\Scripts\python -m pip install -r backend\requirements.txt
npm install
```

**macOS / Linux**

```bash
python3.13 -m venv .venv
.venv/bin/python -m pip install -r backend/requirements.txt
npm install
```

- `requirements.txt` 會一起裝好 FastAPI、Playwright 和永豐的 `shioaji`。
- 請保留根目錄的 `.npmrc`，裡面寫了 `include=dev`。如果系統設了 `NODE_ENV=production`，少了這個檔案，`npm install` 就不會裝 Vite 和 Tauri CLI。

### 富邦 SDK（選用）

`fubon_neo` 沒有上架 PyPI，要先到[富邦 SDK 下載頁](https://www.fbs.com.tw/TradeAPI/docs/download/download-sdk/)下載你平台的 `.whl` 檔，再執行：

```bat
.venv\Scripts\python -m pip install fubon_neo-<版本>-cp37-abi3-win_amd64.whl
.venv\Scripts\python -m pip install --no-deps pyee==13.0.1
```

第二行不能省。富邦 SDK 會把 `pyee` 降到 12 以下，可是 Playwright 需要 13 以上。之後跑 `pip check` 看到版本衝突的警告是正常的，不用理它。

---

## 快速開始

### 方法 A：桌面視窗版（要裝 Rust）

```bash
npm run app
```

- 會開出 MyWallet 視窗，同時在背景啟動 Python 後端（`127.0.0.1:8756`），啟動權杖也會自動產生。
- 終端機會印出 `[mywallet] 資料目錄：...`，你的 `config.ini` 和帳務資料都放在這個資料夾。
- 如果出現 `8756` 或 `1420` 連接埠被占用，通常是舊的程式還沒關，改用這個指令：

```bash
npm run app:fresh
```

- 按視窗的關閉鈕只會把它縮到系統匣。要完全關掉，請在系統匣圖示上按右鍵，選「結束 MyWallet」。

### 方法 B：瀏覽器版（不用裝 Rust）

本機後端要有啟動權杖才會回應，所以自己啟動後端時，要先設好 `MYWALLET_API_TOKEN`。

1. 產生一組權杖，然後啟動後端（PowerShell）：

   ```powershell
   $env:MYWALLET_API_TOKEN = (& .venv/Scripts/python -c "import secrets; print(secrets.token_hex(32))")
   Write-Host $env:MYWALLET_API_TOKEN
   ./start-backend.bat
   ```

   macOS / Linux：

   ```bash
   export MYWALLET_API_TOKEN=$(.venv/bin/python -c "import secrets; print(secrets.token_hex(32))")
   echo $MYWALLET_API_TOKEN
   ./start-backend.sh
   ```

2. 再開一個終端機，啟動前端：

   ```bash
   npm run dev
   ```

3. 用瀏覽器打開 `http://127.0.0.1:1420`，按 F12 打開開發者工具，在 Console 貼上下面兩行（把權杖換成第 1 步印出來的那串）：

   ```javascript
   sessionStorage.setItem('mywallet.localApiToken', '<第 1 步的權杖>');
   location.reload();
   ```

權杖只記在這個瀏覽器分頁裡。後端重開、權杖換了，就要再做一次第 3 步。

### 加入第一筆資料

持股和帳戶可以直接在 App 裡新增。想先用範本試試看的話，可以複製一份（方法 B 的後端會讀 `backend/data/`）：

```bat
copy backend\data\portfolio.example.json backend\data\portfolio.json
```

範本 `backend/data/portfolio.example.json` 的內容：

```json
{
  "version": 1,
  "stocks": [
    {
      "id": "stk-2330",
      "symbol": "2330",
      "name": "台積電",
      "market": "TSE",
      "dividends": 0,
      "lots": [
        { "id": "lot-2330-1", "shares": 2000, "cost": 900, "note": "2 張" },
        { "id": "lot-2330-2", "shares": 1000, "cost": 880, "note": "1 張" }
      ]
    }
  ],
  "cash": [
    { "id": "cash-twd", "institution": "某某銀行", "currency": "TWD", "amount": 100000 },
    { "id": "cash-jpy", "institution": "某某銀行", "currency": "JPY", "amount": 50000 }
  ]
}
```

- 同一檔股票如果分好幾次買，每次各寫成一筆 `lots`，平均成本會自動算。
- 每筆 `lots` 可以加上 `"broker"`（例如 `sinopac`、`fubon`、`cathay`），同步庫存時就知道這筆是哪家券商的。
- `backend/data/` 已經列在 `.gitignore`，不會被提交到 git。

### 打包安裝檔

```bash
npm run app:build
```

安裝檔會放在 `src-tauri/target/release/bundle/`。打包時只會複製 `scripts/backend-resources.txt` 裡列出的檔案，你的 `config.ini` 和 `data/` 不會被包進去。

> TODO：目前還沒有提供現成安裝檔的下載位置。

---

## 設定

### `config.ini`

| 啟動方式 | 檔案位置 |
|---|---|
| 桌面版（`npm run app`） | 資料目錄下的 `config.ini`（就是啟動時印出來的那個資料夾） |
| 自己啟動後端（`start-backend.*`） | `backend/config.ini` |

建議直接在 App 的「⚙ 設定 → 券商連線」填寫，勾選「將這些設定寫回 config.ini」，檔案就會存到正確的位置。想手動編輯的話，先從範本複製一份：

```bat
copy backend\config.example.ini backend\config.ini
```

`config.ini` 是純文字檔，裡面有密碼和金鑰。它已經被 `.gitignore` 和 `.dockerignore` 排除了，請不要提交或傳給別人。

| 區段 | 設定什麼 | 主要欄位 |
|---|---|---|
| `[app]` | 後端和報價 | `port`（預設 `8756`）、`refresh_seconds`（範本設 1800 秒）、`provider`（`auto`、`sinopac` 或 `fubon`） |
| `[sinopac]` | 永豐 Shioaji | `api_key`、`secret_key` |
| `[fubon]` | 富邦 Neo | `account_id`、`password`、`cert_path`（放 `.pfx` 的資料夾）、`cert_password` |
| `[binance]` | 幣安現貨 | `api_key`、`secret_key`（只開「讀取」權限就好） |
| `[fees]`、`[fees.<券商>]` | 手續費 | `discount`、`min_fee`、美股和英股費率、定期定額費率。也可以在 App 的「設定 → 費率」改 |
| `[fx]` | 連不上匯率網站時用的備用匯率 | `usd_twd`、`jpy_twd`、`cache_minutes` |
| `[openai]` | AI 財務健檢 | `api_key`、`model` |
| `[cloud]` | 雲端同步 | `enabled`（預設 `false`）、`base_url`、`agent_token` |

改了 `config.ini` 之後要重開後端才會生效（`npm run app:fresh`）。

### 環境變數

| 變數 | 說明 |
|---|---|
| `MYWALLET_API_TOKEN` | 本機後端的啟動權杖。自己啟動後端時一定要設；桌面版會自動產生。 |
| `MYWALLET_DATA_DIR` | 放 `config.ini` 和帳務資料的資料夾。桌面版會自動設定；沒設的話用 `backend/` 和 `backend/data/`。 |
| `MYWALLET_PYTHON` | 指定要用哪個 Python。沒設的話先找根目錄的 `.venv`。 |
| `MYWALLET_RELOAD` | 設成 `1`，改了 `backend/*.py` 後端就會自動重開。用 `npm run app` 開發時會自動設成 `1`。 |
| `MYWALLET_BACKEND` | 指定桌面版要去哪裡找後端程式。 |
| `MYWALLET_CLOUD_URL` | iOS 版和 Mac 遠端版要連的家用服務網址，建置時讀取，也可以用 `--url` 指定。 |
| `OPENAI_API_KEY`、`OPENAI_MODEL` | 可以用來取代 `config.ini` 裡 `[openai]` 的設定。 |

### 連接券商前要知道的事

- 永豐：如果要查庫存和交割戶餘額，API Key 要勾「交易」和「帳務」兩個權限，還要自己在終端機跑一次測試。只用永豐抓報價的話不需要。

  ```bat
  .venv\Scripts\python backend\tools\sinopac_api_test.py --order
  .venv\Scripts\python backend\tools\sinopac_api_test.py --check
  ```

  `--order` 會送出一筆模擬委託來完成開通，請自己執行。大約 5 分鐘後再跑 `--check` 確認有沒有過。
- 富邦：`.pfx` 憑證密碼常常是大寫的身分證字號，不一定是空白。不確定的話先用 `cryptography` 在本機驗證，不要一直拿去登入試，帳號會被鎖。
- 集保、玉山、國泰：登入時如果跳出「另一處已登入，是否繼續？」，程式不會幫你按，請自己決定要不要繼續。

### 外觀

在「⚙ 設定」可以換主題顏色、選紅漲綠跌或綠漲紅跌，還有調整表格的疏密。這些設定只存在目前這台裝置上，不會寫進 `config.ini`。

---

## 其他文件

| 文件 | 內容 |
|---|---|
| [`cloud/README.md`](cloud/README.md) | 架設雲端同步服務、設定 Google 登入、記帳機器人 API、搬移資料 |
| [`docs/selfhost-macos.md`](docs/selfhost-macos.md) | 在家裡的 Mac 架伺服器、Tailscale、備份與還原、打包 Mac 遠端版（`npm run app:build:remote`） |
| [`docs/bank-sync.md`](docs/bank-sync.md) | 銀行、交割戶和集保同步是怎麼運作的 |
| [`docs/ios-build.md`](docs/ios-build.md) | 建置 iOS 版、裝到自己的手機上 |
| [`docs/bot-api-design.md`](docs/bot-api-design.md) | 記帳機器人 API 有哪些功能、權限和錯誤代碼 |
| [`AGENTS.md`](AGENTS.md) | 給開發者：測試指令、架構上不能改的規則、安全規範 |

券商官方文件：

- [永豐 Shioaji](https://sinotrade.github.io/)
- [富邦新一代 API](https://www.fbs.com.tw/TradeAPI/docs/welcome/)

> TODO：授權條款（repo 目前沒有 `LICENSE` 檔）。
