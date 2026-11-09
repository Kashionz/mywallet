# MyWallet · 資產配置管理

個人資產配置管理 App。

台股以 **永豐金 Shioaji** 與 **富邦新一代 API** 做帳務（庫存與交割戶餘額同步），行情以永豐為主、富邦備援（永豐 `snapshots` 有每日上限）。其他券商的批次可手動標記、手動維護。現金支援多幣別並自動換算台幣。

- 前端：Tauri 2 + React 19 + TypeScript 6 + Vite 8
- 後端：Python 3.10+（FastAPI），本機 `127.0.0.1:8756`

> 這是自用工具，**只讀不寫**：程式會查報價、查庫存、查餘額，但**不會下單**，也沒有任何下單路徑。

---

## 一、安裝

### 1. 必要環境

| 項目 | 版本 | 說明 |
|---|---|---|
| Node.js | 20.19+ / 22+ | 前端建置 |
| Python | 建議 3.13 | 後端服務；富邦 SDK 目前不支援 3.14。macOS 建議 Homebrew / venv。 |
| Rust | 最新穩定版 | **只有要跑桌面視窗版才需要**，見 [tauri.app/start/prerequisites](https://tauri.app/start/prerequisites/) |

### 2. 安裝套件

Windows（在專案根目錄）：

```bat
py -3.13 -m venv .venv
.venv\Scripts\python -m pip install -r backend\requirements.txt
npm install
```

macOS／Linux：

```bash
python3.13 -m venv .venv
.venv/bin/python -m pip install -r backend/requirements.txt
npm install
```

`requirements.txt` 已含永豐的 `shioaji`（Windows / macOS arm64 皆有 wheel）。
桌面版與 `start-backend.bat` 會優先使用專案根目錄的 `.venv`；如需指定其他直譯器，可設定 `MYWALLET_PYTHON`。
桌面 App 啟動時會檢查玉山／國泰共用的 Playwright；若所選 Python 尚未安裝，會自動補裝。它使用本機 Edge，不另下載瀏覽器。

### 3. 券商 SDK（都是選用）

**永豐（帳務 + 行情）** — 隨 `requirements.txt` 一起裝好了，只要填 API Key。加密貨幣現貨另見下方幣安段落。

**富邦（帳務 + 行情備援）** — `fubon_neo` 不在 PyPI 上，要到[官網下載](https://www.fbs.com.tw/TradeAPI/docs/download/download-sdk/)對應平台的 wheel：

```bat
REM Windows
.venv\Scripts\python -m pip install fubon_neo-<ver>-cp37-abi3-win_amd64.whl
.venv\Scripts\python -m pip install --no-deps pyee==13.0.1
REM macOS arm64 / x86_64 選對應檔名
```

富邦 SDK 2.3.0 的行情相依套件宣告 `pyee<12`，但玉山／國泰使用的 Playwright 需要 `pyee>=13`。本 App 的富邦行情只使用 REST；安裝富邦 wheel 後將 `pyee` 恢復為 13.0.1，才能同時保留銀行瀏覽器功能。`pip check` 仍會報富邦行情套件的版本宣告衝突；目前已驗證 SDK 載入、富邦 SDK 無帳號建構、Playwright 啟動 Edge 與後端測試，線上登入仍須由使用者親自確認。

> 沒裝任何 SDK 也能用，只是持股會以**成本價**估算市值，畫面上會顯示提示。元大／國泰／凱基等沒有 API 的券商可當 `lot.broker` 手動標記。

---

## 二、啟動

### 桌面視窗版（需要 Rust）

```bat
npm run app
```

Tauri 會**自動把 Python 後端拉起來**，結束 App 時一併關掉（含自動重載的子行程）。

關視窗只會收到系統匣，真正要結束請用系統匣選單的「結束 MyWallet」。

**Mac 遠端桌面版**：若券商連線保留在 Windows，可在 Mac 建置只讀取家用服務的原生 App：`npm ci` 後執行 `npm run app:build:remote -- --url https://你的私人服務網址`，安裝產出的 `.app`／`.dmg` 並使用 Google 登入。此模式不啟動 Python，也不需要券商憑證；行情由 Windows 同步端提供。設定與實際驗收紀錄見 [macOS 自架文件](docs/selfhost-macos.md)。

### 瀏覽器版（不需要 Rust，最快上手）

手動後端也需要隨機權杖。在 PowerShell 建立本次權杖後啟動：

```powershell
$env:MYWALLET_API_TOKEN = (& .venv/Scripts/python -c "import secrets; print(secrets.token_hex(32))")
./start-backend.bat
```

另一個視窗啟動前端：

```bat
start-web.bat         REM 前端，然後開 http://127.0.0.1:1420
```

在該瀏覽器分頁的開發者工具 Console 配對（將佔位字串換成本次 `MYWALLET_API_TOKEN`）：

```javascript
sessionStorage.setItem('mywallet.localApiToken', '<本次啟動權杖>');
location.reload();
```

權杖只留在該分頁，後端重啟換權杖時需重新配對；不放進 Vite 環境變數或打包資源。
macOS／Linux 的 `start-backend.sh` 同樣須先設定 `MYWALLET_API_TOKEN`。
桌面版由 Tauri 自動配對；兩種模式都會驗來源與權杖，見 `backend/local_guard.py`。

### 打包安裝檔

```bat
npm run app:build
```

產出在 `src-tauri/target/release/bundle/`。
後端資源由 `scripts/backend-resources.txt` 明列，只複製程式與設定範本到乾淨的 staging；新增執行期模組時也須補進白名單。設定、資料、備份、憑證、SDK 與日誌都不打包。

---

## 三、設定

桌面版的登入資訊放在系統的 MyWallet App 資料目錄（`MYWALLET_DATA_DIR/config.ini`）；`start-backend.bat` 手動啟動時則讀 `backend/config.ini`（可從 `backend/config.example.ini` 複製）。在桌面版的 **⚙ 設定 → 券商連線**填寫並勾「寫回 config.ini」，可確保存進 App 實際使用的檔案。

> ⚠️ `config.ini` 是純文字，內含登入密碼與 API 金鑰。`.gitignore` 已排除它，請勿分享這個檔案。

### AI 財務健檢（選用）

總覽頁底部的「AI 財務健檢」會依目前資產、負債與目標配置，產生風險重點及可執行建議。先在後端設定 OpenAI API Key，再重新啟動後端：

```ini
[openai]
api_key = 你的 OpenAI API Key
model = gpt-5.6-terra
```

也可以改用環境變數 `OPENAI_API_KEY` 與 `OPENAI_MODEL`。金鑰只由後端讀取，
不會放進前端；分析時會傳送彙整金額、持股代碼與比例、負債條件，以及最近 12 個月
按月份／分類／幣別彙整的消費趨勢與逐筆消費品項、備註，**不傳送**帳戶 ID、
銀行名稱、商家、券商憑證或其他投資組合自由文字。每次分析都由使用者按鈕觸發，
結果會自動保存並可在總覽切換最近 20 次紀錄，但不寫回或改動任何帳務資料。
保存內容只有模型輸出，不含送往模型前的資產與消費 payload。這是輔助整理，不是投資建議。

若要交給其他 AI 分析，可到 **⚙ 設定 → 資料匯出**，選擇持股、持有現金、
負債與消費紀錄後複製或下載 JSON。匯出前可匿名金融機構／券商、隱藏持股名稱、
精確金額、日期與自由文字；內部 ID、登入資訊與券商憑證永遠不會進入匯出檔。
檔案完全在目前裝置產生，匯出動作本身不會上傳或修改資料。

### 永豐（帳務 + 行情）／富邦（帳務 + 行情備援）／其他（手動標記）

```ini
[sinopac]
api_key    = 你的永豐 API Key
secret_key = 你的永豐 Secret Key
auto_login = true

[fubon]
account_id    = 你的身分證字號
password      = 你的登入密碼
cert_path     = C:\CAFubon\你的身分證字號   ; 填資料夾即可，程式會自己找裡面的 .pfx
cert_password =                            ; 常見為身分證字號（大寫），不一定是空白
auto_login    = true
```

各家能做的事不一樣：

| 券商 | 行情 | 庫存／餘額 | 備註 |
|---|---|---|---|
| 永豐 Shioaji | ✅ | ✅ | 帳務 API 需先完成簽署與測試流程（見常見問題） |
| 富邦 Neo | ✅ 備援 | ✅ | 需憑證。庫存＝整股＋零股，現股與融資合併；融券／借券、查不到成本的部位不同步。成本取自未實現損益。沒有股利 API。複委託（海外）不在任何富邦 API 裡，請手動維護 |
| 元大、國泰、凱基等 | ❌ | ❌ | 沒有 API，手動維護；`lot.broker` 標籤仍會正確顯示中文名 |

### 銀行與集保：把現金餘額、信用卡帳單帶進來

資金 › 帳戶右上的「同步帳戶」會先比對再套用，只改你勾選、而且**已對應**的列；來源查不到的帳戶不會被歸零，只能解除對應。來源：

| 來源 | 拿到什麼 | 憑證 |
|---|---|---|
| 永豐證券交割戶 | 交割戶台幣餘額 | 用現有的永豐 API，不需另外設定 |
| 富邦證券交割戶 | 交割戶台幣餘額與可用餘額（交割銀行是台北富邦或 LINE Bank 才查得到） | 用現有的富邦登入，不需另外設定 |
| 集保 e 存摺 | 所有綁成證券交割戶的銀行帳戶餘額（多家、含外幣）；另有投資 › 持股 ⋯「集保庫存對帳」（只看不改） | 設定 › 集保 e 存摺：身分證字號＋集保密碼，第一次收 Email（可能再加簡訊）驗證碼。**密碼不會被記住**，只保存本機的登入 token |
| 玉山銀行 | 台幣／外幣存款餘額＋信用卡本期應繳＋刷卡明細（可匯入收支） | 每次查詢輸入網銀密碼（身分證字號與網銀使用者名稱會記住）。用本機的 Edge 開網銀登入 |
| 國泰世華 | 台幣存款餘額＋信用卡本期應繳＋已出帳刷卡明細（可匯入收支） | 每次查詢輸入網銀密碼（身分證字號與用戶代號會記住）。新電腦第一次要 Email 或簡訊驗證碼；可以選擇把這台電腦加入國泰的信任裝置，之後就不用再輸入 |

信用卡寫進 資金 › 負債 的「本期應繳」，**不會自動記還款**；繳了要自己按「記一筆還款」。集保、玉山、國泰都是非公開的 App／網銀介面，改版就會壞（畫面上會講，不會安靜地回 0），而且會以一台虛擬裝置的身分登入 —— 銀行可能問你「另一處已登入，要繼續嗎？」，那是在問要不要把手機上的 App 踢掉，程式不會替你按確定。

### 行情來源切換

```ini
[app]
provider = auto         ; auto / fubon / sinopac
```

| 模式 | 行為 |
|---|---|
| `auto`（預設） | 永豐優先。永豐沒連上、或**某一檔**取不到價時，那幾檔自動改由富邦供應 |
| `sinopac` | 只用永豐 |
| `fubon` | 只用富邦，不做退路 |

**⚙ 設定**的「行情與帳務」會顯示目前生效的來源。

### 更新間隔

```ini
[app]
refresh_seconds = 1800  ; 秒。1800 = 30 分鐘，硬下限 15 秒
```

**⚙ 設定 → 更新與背景** 可直接點 15 分／30 分／1 小時，即時寫回 `config.ini`。

介面刻意不提供更短的選項：永豐的 `snapshots` 是請求式查詢且有每日流量上限，官方明確不建議高頻輪詢。走永豐時程式會把最短間隔夾在 15 秒，並把所有持股併成**單一請求**送出。

不論間隔多長，左側窄軌的「立即更新」都能立即抓取；系統匣選單也有「立即更新」。

### 手續費與匯率

```ini
[fees]                  ; 未標券商（或不是國泰／永豐／富邦）的費率
discount = 0.6          ; 台股手續費折扣，0.6 = 六折
min_fee  = 20           ; 台股每筆最低手續費
us_rate  = 0.0008       ; 美股複委託費率（0.08%）
us_etf_fee = 3          ; 美股 ETF 每筆均一價（USD）；留空 = ETF 也照費率
us_min_fee = 0
uk_rate  = 0.0015       ; 英股費率（0.15%）
uk_min_fee = 0
tw_dca_fee =            ; 台股定期定額每筆固定手續費；留空 = 照一般台股費率
us_dca_fee =            ; 美股定期定額每筆固定手續費（USD），有填就優先
us_dca_rate =           ; 美股定期定額費率（無低收）；兩個都留空 = 照一般美股費率

[fees.fubon]            ; 各券商自己的費率，欄位同上；沒寫的欄位用內建預設
discount = 0.28
min_fee  = 1

[fx]
jpy_twd  = 0.213        ; 線上匯率抓不到時的備援值
usd_twd  = 32.0
cache_minutes = 30
```

手續費**依券商**計算：每筆交易照它選的券商（賣出沒選就看賣的是哪家的批次），持股的「全部賣出」估算與美股、英股成本裡的買進手續費則照每一批的券商，全部賣出時每家券商各算一筆。台股手續費 0.1425% × 折扣（不低於 `min_fee`）；證交稅股票 0.3%、ETF 0.1%（以 `00` 開頭判斷，法定、不分券商）。

國泰、永豐、富邦內建 2026-11 查到的電子下單牌告當預設值（國泰 2.8 折、永豐 2 折、富邦 2.8 折，低收都是 1 元；美股國泰 0.08%＋ETF 3 美元、永豐 0.08%、富邦 0.25%），實際費率因人而異，可在 **設定 → 費率** 點券商修改（寫回 `config.ini`）。瀏覽器版只能看、不能改，費率跟著本機推上雲端。

**定期定額**另有費率：記一筆買進時「下單方式」選「定期定額」，手續費照那家券商的定期定額費率；美股持股在「編輯持股」把那一批勾成定期定額，成本裡的買進手續費就照定期定額費率（一批常是好幾次扣款合在一起，固定費只算一筆，會略為低估）。內建預設（多為到 2026-12-31 的優惠）：台股三家都是每筆 1 元；美股國泰每筆 0.1 美元、永豐每筆 0.01 美元、富邦 0.1%。未指定券商沒有定期定額費率，照一般費率算。

匯率走 <https://tw.rter.info/capi.php>，每 30 分鐘更新；抓不到就用備援值，畫面會標示「備援設定」。

### 外觀

**⚙ 設定** 有六套主題：靛藍、紫羅蘭、青碧、琥珀、玫瑰、石墨。

換色只覆寫 `--accent`、`--canvas` 與 `--chart-1..8` 幾個 CSS 變數，磨砂玻璃的透明度、髮絲邊、陰影全部共用，所以質感不會跑掉。圓環與 logo 都引用主題色，切換時同步變色。

漲跌色（`--up` / `--down`）刻意**不放進**主題 —— 損益顏色是讀數據的關鍵，不該隨配色改變。紅漲綠跌／綠漲紅跌是另一個獨立的偏好，表格密度（寬鬆／標準／緊密）也是。

主題、漲跌色、密度與目前分頁都存在 `localStorage`，屬於這台裝置的個人偏好，不寫進 `config.ini`。

---

## 四、介面

桌機是三欄工作台：最左的窄軌放四個群組、記一筆、立即更新與設定；第二層清單是該群組的子分頁；右側是內容區。手機是底部四個分頁＋中央記帳鈕，每組再用分段切換子頁。

| 群組 | 子分頁 |
|---|---|
| **總覽** | 全部（總資產、有負債時顯示淨資產、未實現損益、今日損益、資產配置）／淨值走勢／持股／目標偏離／現金流／AI 健檢 |
| **投資** | 持股／交易紀錄／目標配置／股息 |
| **資金** | 帳戶（各幣別餘額、匯率、台幣價值；可記換匯／轉帳）／負債／還款紀錄 |
| **收支** | 流水（收入與支出同一份明細）／固定收支（每月規則，逐月確認） |

幾個值得知道的細節：

- **持股**列出均價、現價、單日漲跌、市值、未實現損益、報酬率。未實現損益 = 今日現價 × 股數 − 買進成本總額，報酬率以買進成本為分母，不含股息與費稅；無行情顯示「—」。每一列可展開看**批次明細**與**全部賣出試算**。
- **批次明細**列出每一批在哪家券商、幾股、成本多少、佔本檔幾成。
- **報價**區塊寫明這檔的現價是哪家券商的即時報價、還是取不到報價時用平均成本估的。現價底下也有一行小字標同一件事 —— 這個差別會整個改變損益的意義。
- **全部賣出試算**把手續費、證交稅算進去，給你實收淨額與實收損益 —— 帳面獲利和真正落袋的金額不一樣。
- **記一筆**在窄軌 ＋、手機中央記帳鈕與各頁都有入口，分「交易」與「收支」兩個分頁。賣出要指定**從哪一批**扣（整檔只有一批時自動帶入），因為 `lot.broker` 的分佈必須跟券商實際庫存對得上。表單會即時試算費稅與這筆的已實現損益。這只是記帳，**不會對券商下任何單**。
- **永豐券商成交**在交易紀錄頁可按「同步紀錄」讀取已登入永豐帳戶的股票成交回報；重複同步會去重並保存，雲端模式先寫雲端再更新本機快取。永豐 API 只提供當日委託成交回報，因此未曾同步的舊日期不會自動補齊。這份券商紀錄不含實際手續費、交易稅或成本基礎，獨立於手動記帳，**不會加減持股或現金**，也不會對券商下單。
  若永豐明確回覆委託成交查詢權限不足，請確認目前使用的 API Key 是否開通「交易」權限並綁定證券帳戶；「帳務」與「交易」是不同權限。此同步功能只讀取成交回報，不提供下單功能。
- **交易紀錄可編輯**（反轉舊影響再套用）；刪除紀錄**不會還原持倉**，得自己到持股頁調整批次。
- **負債**：新增貸款或信用卡、填未償餘額與（可選）每月繳款日、指定扣款帳戶。繳款日過了而本期還沒記還款時，頂部會出現「待繳」提示 —— **不會自動扣款**，要自己按「記一筆還款」確認。還款可拆利息（選填，留空＝全額扣本金）；刪除還款紀錄**不會還原**現金或負債餘額。
- **收支流水**只保存日期、項目、分類、商家、幣別、金額與備註，可自由新增、編輯、刪除。內建常用分類，也可自行新增或移除分類選項；移除不會改寫既有紀錄。它不代表扣款，完全不會調整現金、信用卡、負債或資產走勢；多幣別摘要也會分開顯示，不做隱含換算。
- **固定收支**是每月規則（薪資、房租、訂閱…）：到期產生待確認項目，確認後才進流水；同樣不扣加現金。
- **淨值走勢**的主線是淨資產（舊資料沒有負債欄位時退回總資產），虛線是**成本基準**（股票以成本計 ＋ 現金，主線是淨資產時同樣扣掉負債），兩線的落差就是未實現損益。缺值的日子直接斷開，不補值。

配色預設沿用台股習慣：**漲紅、跌綠**（可在設定改成綠漲紅跌）。

### 多券商持股

持股常分散在多家券商，其中只有部分提供 API。每一筆批次都可以標上券商 —— 國泰、凱基這類沒有 API 的一樣能標，只是靠手動維護。

**券商同步**從券商抓庫存跟本地比對，你勾選之後才套用。核心規則：

> **同步只比對、也只替換「該券商」的批次，其他券商的部位完全不動。**

這點很重要。你的 3231 可能同時在永豐 2 張、元大 1 張、國泰 2 張；跟永豐同步時只會動永豐那 2 張，不會把總數改成 2 張。

> **未標記券商的批次不會參與同步。**
> 這是刻意的保護：如果一筆批次沒標券商，程式無法判斷它是不是該券商的部位，直接套用會被當成新增而重複計算。這種情況同步清單會標「待標記」並擋住，請先到「編輯持股」把批次標上券商。

**「已無部位」** 是指這裡標了某家券商、但那家券商查不到的持股 —— 通常代表已經賣掉了。這是同步流程裡唯一會**減少**持倉的動作，所以它跟其他項目分開處理：

- 預設**一個都不勾**，不會出現在建議清單裡。
- 勾選後套用會先跳確認框，逐檔列出要刪掉多少股、哪些是整檔移除、會一併失去多少累計股利。
- 只會拿掉**那家券商**的批次。同一檔在別家券商的部位會留著，整檔也不會消失。
- 送出前會再跟券商核對一次，如果這時候券商又查得到了就不會刪。
- 存檔前照樣會備份到 `backend/data/backups/`，刪錯了可以復原。

### 加密貨幣與幣安現貨

在「新增持股」選「加密貨幣（USD）」可手動記錄幣種與批次，公開行情來自幣安的 USDT 現貨交易對，市值再按 USD／TWD 匯率換算。沒有對應報價時，畫面會標示以成本價估算。

持股頁的「同步庫存」視窗可選擇「永豐」或「幣安現貨」，兩者預設都不勾選項目，確認差異後自行勾選再套用。幣安的首次設定與更換金鑰在「設定 › 幣安」：填入**只有讀取權限**的 Binance API Key 與 Secret Key；不要啟用交易、提領或合約權限。儲存時只更新本機設定，不會查詢現貨餘額。憑證只存在本機 `config.ini` 的 `[binance]` 段，也可直接在該段設定。雲端服務不會取得憑證，電腦關機時也無法查詢現貨帳戶。

同步會讀取現貨帳戶的可用量加鎖定量，先列差異，再套用勾選項目。新幣種必須手動輸入每單位買入成本（USD），因為餘額 API 不提供成本；既有幣安批次更新數量時會保留原平均成本。已無部位預設不移除，勾選後會再確認。其他平台和未標記來源的批次不受影響。此功能只查詢現貨帳戶，不含理財、資金帳戶與合約部位，也不會下單。

---

## 五、資料

持倉在 `backend/data/portfolio.json`，可在 App 內增刪改，也能手動編輯：

```jsonc
{
  "stocks": [
    {
      "id": "stk-2330",
      "symbol": "2330",          // 股票代碼
      "name": "台積電",
      "market": "TSE",           // TSE / OTC / ESB / TIB / PSB
      "dividends": 0,            // 累積已領股利
      "lots": [                  // 分批記錄不同成本，系統自動加權平均
        { "shares": 2000, "cost": 900, "broker": "fubon" },
        { "shares": 1000, "cost": 880, "broker": "cathay", "note": "定期定額" }
      ]
    }
  ],
  "cash": [
    { "id": "cash-1", "institution": "某某銀行", "currency": "TWD", "amount": 100000 },
    { "id": "cash-2", "institution": "某某銀行", "currency": "JPY", "amount": 50000 }
  ]
}
```

`broker` 可填代碼（`fubon` / `sinopac` / `yuanta` / `cathay` / `kgi`）或中文（`富邦`、`永豐`、`國泰`…），程式會自己正規化；留空就是「未指定」。

每次存檔前會自動輪替備份到 `backend/data/backups/`（保留 20 份）。每日淨值記在 `backend/data/history.jsonl`，交易流水帳記在 `backend/data/trades.jsonl`，消費流水帳記在 `backend/data/expenses.jsonl`，自訂消費分類記在 `backend/data/expense_categories.json`。

`portfolio.example.json` 是可直接複製的範本。`config.ini`、`portfolio.json`、`history.jsonl`、各種 `*.jsonl`、`backups/` 都在 `.gitignore` 裡。

---

## 六、常見問題

### 行情相關

**行情一直顯示「未登入」**
先確認 `pip show fubon_neo` 有裝，再到 ⚙ 設定看「使用的憑證檔」是否指到正確的 `.pfx`。富邦憑證需在有效期內，且同一組帳號同時只能有一個連線。

**訊息顯示「無簽署完成 API 使用風險暨聲明書帳號」**
憑證與帳密都正確、連線也成功了，只是券商端的 API 權限還沒開通。要向營業員完成「API 使用風險暨聲明書」簽署，通常次日生效。在那之前 App 會以成本價估算市值。

**certificate key error**
憑證密碼錯誤。富邦的 `.pfx` 密碼常見為身分證字號（大寫），不一定是空白。可以在本機驗證，**不會觸發券商端登入、不會鎖帳號**：

```bat
pip install cryptography
python -c "from cryptography.hazmat.primitives.serialization import pkcs12; pkcs12.load_key_and_certificates(open(r'C:\CAFubon\你的ID\你的ID.pfx','rb').read(), b'你要測的密碼')"
```

**盤後看到的價格是收盤價**
正常。`intraday.quote` 盤後回傳當日收盤，資料裡的 `isClose` 為 true。

### 券商同步

**永豐的同步一直說「尚未通過 API 測試」**
永豐把帳務類 API（庫存、餘額）鎖在 `signed=True` 之後，而 `signed` 只能靠「模擬模式送出一筆委託」的測試報告觸發 —— 也就是說 **API Key 必須具備「交易」權限，即使你完全不打算下單**。

不想開放交易權限的話，永豐就只能當行情來源用（備援報價完全不受影響）。要開通：

1. 到[簽署中心](https://www.sinotrade.com.tw/newweb/signCenter/S_openAPI/)完成證券 API 簽署（**必須早於**測試時間）
2. 到 [API 管理頁面](https://www.sinotrade.com.tw/newweb/PythonAPIKey/)確認 Key 有勾「交易」與「帳務」
3. 平日 08:00–20:00 執行 `python backend/tools/sinopac_api_test.py --order`
4. 約 5 分鐘後 `python backend/tools/sinopac_api_test.py --check`

> T4 測試不需要做 —— 官方文件明載，僅使用 shioaji 者不必做 T4 測試。

**永豐顯示「登入失敗」**
Shioaji 每 24 小時要重新登入，且同時連線數有限。出現 `Sign data is timeout` 通常是系統時間與伺服器差太多，校時即可。

**永豐回 406 Account Not Acceptable**
帳號未簽署。同上流程。

**同步查到的庫存是空的**
代表這檔不是在該券商買的。同步只列出該券商查到的部位，其他券商的持股會標成「僅本地」而不做任何處理。

### 啟動與環境

**`npm install` 之後 `npm run app` 說找不到 tauri**
系統若設了 `NODE_ENV=production`，npm 會自動略過 devDependencies，把 tauri CLI、vite、typescript 一併移除。根目錄的 `.npmrc` 已寫 `include=dev` 蓋掉這個行為；若刪掉該檔就會再遇到，臨時解法是 `npm install --include=dev`。

**後端沒被自動啟動**
Tauri 找 Python 的順序：環境變數 `MYWALLET_PYTHON`（設了就直接用）→ 專案根目錄的 `.venv` → Python 3.13 → 其他系統 Python，並解析出真正的 `python.exe`（支援 pyenv、conda 這類 `.bat` shim）。若還是找不到或找錯版本，設 `MYWALLET_PYTHON` 指向 python.exe 完整路徑。

**啟動時印「port 8756 已在使用中，拒絕沿用未受管理的後端」**
App 不沿用其他行程的服務。先列出佔用者並確認身分：

```powershell
Get-NetTCPConnection -LocalPort 8756 -State Listen | ForEach-Object { Get-Process -Id $_.OwningProcess }
```

**畫面顯示「本機後端拒絕請求（啟動權杖不符）」**
先確認上面列出的佔用行程，再關閉自己先前開啟的 MyWallet 或手動後端。App 只連線到自己啟動、通過本次權杖簽章驗證的後端，不沿用權杖檔；開發時可用 `npm run app:fresh`。

**改了 Python 但行為沒變**
`npm run app`（debug）會帶 `MYWALLET_RELOAD=1`，監看 `backend/*.py` 自動重啟；成功時終端機會印 `[mywallet] 後端已重新載入（舊 pid → 新 pid）`，沒看到這行就是沒重載，`npm run app:fresh`。改 `config.ini` 不算（不是 .py），一樣要重啟。若用 `start-backend.bat` 手動啟動，要自己 `set MYWALLET_RELOAD=1`，否則得重啟後端才生效。前端由 Vite 熱更新，不受影響。

---

## 七、專案結構

```
mywallet/
├── src/                      React 前端
│   ├── App.tsx               外殼：輪詢、橫幅、導覽、modal 掛載
│   ├── nav.ts                兩層導覽（4 群組 × 子分頁）與每頁需要的流水帳
│   ├── pages/                overview／invest／funds／flow 各群組的畫面，mobile/ 是手機版
│   ├── selectors/            畫面數字的純函式（有單元測試）
│   ├── hooks/                流水帳載入、走勢、媒體查詢等共用 hook
│   ├── components/
│   │   ├── shell/            窄軌、第二層清單、手機分頁列
│   │   ├── wb/               工作台共用元件（表格、分段、sparkline…手寫 SVG／CSS）
│   │   ├── record/           記一筆（交易／收支）
│   │   ├── settings/         設定與各鑽入頁
│   │   ├── modals/           modal 共用零件與後端 preview hook
│   │   └── ModalHost.tsx     所有 modal 的掛載點
│   ├── api.ts                後端 REST 客戶端
│   ├── remoteSync.ts         遠端請本機同步（指令佇列的前端側）
│   ├── remoteClient.ts       Mac 遠端桌面版的原生 HTTPS 客戶端
│   ├── format.ts             數字與漲跌顏色格式化
│   ├── theme.ts / prefs.ts   主題色系、localStorage 偏好
│   └── styles.css            設計系統（CSS 變數＋語意化 class）
├── e2e/                      Playwright；fixtures/ 攔截所有 /api/** 並移植後端公式
├── src-tauri/                Tauri 殼層：拉起後端、系統匣、開機自啟、遠端／iOS 殼
├── scripts/
│   ├── check-build-context.sh   Docker build context 的體積與機密驗證
│   ├── selfhost.py              自架服務的初始化、啟動、備份、還原
│   ├── stage-backend.mjs        桌面安裝檔的後端資源白名單（backend-resources.txt）
│   └── build-remote-client.mjs  Mac 遠端桌面版建置
├── design_handoff_workbench_refactor/   工作台介面的設計規格與可互動原型
├── docs/                     設計文件與部署說明（見文末）
├── cloud/                    雲端服務（FastAPI + Postgres，見第八章）
│   ├── app/                  端點、模型、schema 版本、指令佇列
│   └── selfhost/             Docker Compose 與私有設定範本
└── backend/
    ├── main.py               只建 app 與掛 router
    ├── runtime.py            設定、券商連線、雲端 proxy、snapshot 組裝
    ├── routers/              端點（system / providers / stocks / cash / cashsync / debt / ledger / epassbook / insights / export）
    ├── local_guard.py        本機 API 門禁（來源＋啟動權杖）
    ├── market_data.py        行情調度（永豐優先、富邦備援、自動重連）
    ├── sinopac_client.py / fubon_client.py   券商 SDK 封裝
    ├── sync.py               庫存比對與套用（按券商）、已無部位的移除
    ├── portfolio.py / fees.py / brokers.py / *_logic.py   計算與記帳純函式（與雲端共用）
    ├── trades.py、expenses.py、incomes.py…   各流水帳適配器（JSONL 或 proxy 雲端）
    ├── tdcc*.py / esun*.py / cathay*.py / bank_*.py   集保與銀行同步
    ├── cloud_agent.py / jobs.py / remote_sync_jobs.py   推行情、拉快取、執行遠端指令
    ├── tools/                cloud_migrate／verify_endpoints／sinopac_api_test
    └── test_*.py             單元測試
```

### 測試

推上 GitHub 會自動跑（`.github/workflows/ci.yml`）。本機的完整指令與「改了哪裡要跑哪些」列在 [`AGENTS.md`](AGENTS.md)，最常用的：

```bat
npm run typecheck
npm run test:run
cd backend && python -m unittest discover -p "test_*.py"
cd backend && python tools/verify_endpoints.py
```

`verify_endpoints.py` 會**真的起一個服務、用 HTTP 打完所有端點**（沙盒設定，
不連券商、不動你的資料）。單元測試直接呼叫 handler 函式，繞過了路由註冊 ——
「某個端點沒掛上」只有真的發請求才抓得到。

想深入改程式的話，[`AGENTS.md`](AGENTS.md) 還有不變條件與不能違反的規則。

---

## 八、雲端同步

為了能從另一台電腦或手機查看與**管理**，`cloud/` 是一個獨立的 FastAPI + Postgres 服務，用 Google 帳號登入（單一 email 白名單）。正式服務跑在家用 Mac，透過 Tailscale 私人網路連線。

- 服務的設定、建置與驗證：[`cloud/README.md`](cloud/README.md)
- 部署、備份、更新與復原：[`docs/selfhost-macos.md`](docs/selfhost-macos.md)
- Mac／手機請 Windows 同步行情、庫存、銀行與集保：[`docs/remote-sync-tools.md`](docs/remote-sync-tools.md)
- 設計與不變條件：[`docs/cloud-sync-design.md`](docs/cloud-sync-design.md)

`[cloud] enabled = true` 時 Postgres 是持倉、現金、目標與各流水帳的唯一真實來源：本機寫入先代理到雲端（帶 `version`，衝突回 409），本機 JSON 只是 agent 拉回來的快取。`enabled = false` 時行為與純本機一致：JSON 仍是 SoT，完全不碰雲端。出事時這就是退路，見下面「出事怎麼退回本機」。

兩條不會改變的原則：

> **憑證與密碼永遠不離開你自己那台電腦。** 雲端服務不安裝任何券商 SDK，
> `config.ini` 與 `.pfx` 都不同步、不上傳。

> **券商連線只能從持有憑證的機器發出。** 遠端的「請本機同步」是**下指令**：
> 雲端存一筆 job，本機 agent 每 30 秒領一次、用本地憑證執行、把結果寫回來。
> 佇列搬的是意圖，不是憑證。**遠端沒有移除持倉的路徑** —— 移除是唯一會讓
> 股數變少的操作，只能在那台電腦上做。

### 怎麼確認服務正常

```bash
curl https://<服務網址>/api/health      # {"ok":true,...,"schemaVersion":N}
curl https://<服務網址>/api/health/db   # {"ok":true}
```

`schemaVersion` 是雲端與本機的版本協商用的。**本機那一側查這裡**：
設定 → 雲端同步，會顯示「雲端 N ／ 本機需要 M」。雲端落後時 App 上會跳一條
紅色橫幅講出要更新服務 —— 不會安靜地把欄位丟掉。

agent 心跳正不正常也在同一個面板：「最後一次成功推送」應該在一分鐘內
（心跳每 30 秒一次）。連續失敗超過 30 分鐘設定圖示才會點紅點 —— 短暫抖動
會自己重試，那顆燈幾乎不會亮，所以亮起來就一定要看。

### 出事怎麼退回本機

雲端掛了、資料看起來不對、或更新到一半，都可以直接退回：

1. `config.ini` 的 `[cloud] enabled = false`
2. `npm run app:fresh`（Python 不會熱重載，一定要重啟後端）

退回之後 `portfolio.json` / `trades.jsonl` 等本機 JSON 就變回 SoT。
**那份快取是 agent 每 30 秒從雲端拉下來的**，所以內容是最後一次成功同步的
狀態，不會是空的。之後在本機做的改動要再同步回雲端的話，用
`python tools/cloud_migrate.py --push`（依 id upsert，重跑安全）。

---

## 參考

專案文件：

- [`AGENTS.md`](AGENTS.md)：指令、驗證要求、不能違反的規則
- [`docs/cloud-sync-design.md`](docs/cloud-sync-design.md)、[`docs/selfhost-macos.md`](docs/selfhost-macos.md)、[`docs/remote-sync-tools.md`](docs/remote-sync-tools.md)：雲端同步、自架部署、遠端同步
- [`docs/bank-sync-design.md`](docs/bank-sync-design.md)：銀行與集保同步
- [`docs/cashflow-ledger-design.md`](docs/cashflow-ledger-design.md)、[`docs/recurring-expenses-design.md`](docs/recurring-expenses-design.md)：收支流水與固定收支
- [`docs/ios-build.md`](docs/ios-build.md)：iOS 建置與個人佈建
- [`docs/security-cloud-remediation.md`](docs/security-cloud-remediation.md)：安全掃描的修正對照

外部：

- [富邦新一代 API 文件](https://www.fbs.com.tw/TradeAPI/docs/welcome/) ／ [SDK 下載](https://www.fbs.com.tw/TradeAPI/docs/download/download-sdk/)
- [永豐 Shioaji 文件](https://sinotrade.github.io/) ／ [Snapshot](https://sinotrade.github.io/tutor/market_data/snapshot/) ／ [使用限制](https://sinotrade.github.io/tutor/limit/)
- [EyeTrading — 富邦新 API 操作記錄](https://eyetrading.github.io/tutor/fb_api_login/)
