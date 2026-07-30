# MyWallet · 資產配置管理

macOS 磨砂玻璃風格的個人資產配置管理 App。台股報價支援兩家券商 —— **富邦新一代 API（Fubon Neo）** 為主、**永豐金 Shioaji** 為備援，任一家可用就有即時價；現金支援多幣別並自動換算台幣。

- 前端：Tauri 2 + React 19 + TypeScript 6 + Vite 8
- 後端：Python（FastAPI）+ `fubon_neo` SDK

---

## 一、安裝

### 1. 必要環境

| 項目 | 版本 | 說明 |
|---|---|---|
| Node.js | 20.19+ / 22+ | 前端建置 |
| Python | 3.10+ | 後端服務 |
| Rust + MSVC Build Tools | 最新穩定版 | **只有要跑桌面視窗版才需要**，見 [tauri.app/start/prerequisites](https://tauri.app/start/prerequisites/) |

### 2. 安裝 Python 套件

```bat
cd backend
pip install -r requirements.txt
```

`requirements.txt` 已含永豐的 `shioaji`，不需另外安裝。

### 3. 安裝富邦 SDK（選用）

`fubon_neo` 不在 PyPI 上，要先到官網下載對應作業系統的 wheel：
<https://www.fbs.com.tw/TradeAPI/docs/download/download-sdk/>

```bat
pip install fubon_neo-2.2.8-cp37-abi3-win_amd64.whl
```

> 沒裝 SDK 也能開啟 App，只是持股會以**成本價**估算市值，介面上方會顯示提示。

### 4. 安裝前端套件

```bat
npm install
```

---

## 二、啟動

### 桌面視窗版（需要 Rust）

```bat
npm run app
```

Tauri 啟動時會**自動幫你把 Python 後端拉起來**，關閉視窗時一併結束。

### 瀏覽器版（不需要 Rust，最快上手）

開兩個視窗：

```bat
start-backend.bat     REM 後端
start-web.bat         REM 前端，然後開 http://127.0.0.1:1420
```

### 打包安裝檔

```bat
npm run app:build
```

產出的安裝檔在 `src-tauri/target/release/bundle/`。

---

## 三、設定

### 登入資訊：`backend/config.ini`

```ini
[fubon]
account_id  = 你的身分證字號
password    = 你的登入密碼
cert_path   = C:\CAFubon\你的身分證字號  ; 可填資料夾，程式會自動找裡面的 .pfx
cert_password =                        ; 富邦的 .pfx 密碼常見為身分證字號（大寫），不一定是空白

[sinopac]
api_key    = 你的永豐 API Key
secret_key = 你的永豐 Secret Key
simulation = false
```

也可以直接在側邊欄下方的 **⚙ 設定**裡填寫並登入，勾選「寫回 config.ini」即會存檔。設定面板有富邦與永豐兩個分頁。

> ⚠️ `config.ini` 是純文字，內含你的登入密碼與 API 金鑰。`.gitignore` 已排除它，請勿分享這個檔案。

### 行情來源切換

```ini
[app]
provider = auto         ; auto / fubon / sinopac
```

| 模式 | 行為 |
|---|---|
| `auto`（預設） | 富邦優先。富邦沒連上、或**某一檔**取不到價時，那幾檔自動改由永豐供應 |
| `fubon` | 只用富邦，不做退路 |
| `sinopac` | 只用永豐 |

側邊欄下方的狀態燈顯示目前生效的來源。

### 其他設定

```ini
[app]
refresh_seconds = 1800  ; 自動更新間隔（秒），1800 = 30 分鐘，下限 15 秒

[fx]
jpy_twd = 0.213         ; 線上匯率抓不到時的備援值
```

也可以在 **⚙ 設定 → 更新與資料** 直接點選 15 分 / 30 分 / 1 小時，會即時寫回 `config.ini`。介面刻意不提供更短的選項（永豐流量限制），真的需要可以手改 `refresh_seconds`，程式仍會守住 15 秒的硬下限。不論間隔多長，側邊欄的「更新」都能立即抓取。

### 外觀

**⚙ 設定 → 外觀** 提供六套主題色系：靛藍、紫羅蘭、青碧、琥珀、玫瑰、石墨。

換色只覆寫 `--accent`、`--canvas` 與 `--chart-1..8` 幾個 CSS 變數，磨砂玻璃的透明度、髮絲邊、陰影全部共用，所以質感不會跑掉。圓環直接引用 `var(--chart-N)`，切換時同步變色。

漲紅跌綠（`--up` / `--down`）刻意不放進主題 —— 損益顏色是讀數據的關鍵，不該隨配色改變。

主題選擇存在瀏覽器的 `localStorage`（鍵名 `mywallet.theme`），屬於這台電腦的個人偏好，不寫進 `config.ini`。

> 永豐的 `snapshots` 是請求式查詢且有每日流量上限，官方明確不建議拿來高頻輪詢。所以走永豐時，程式會把最短間隔夾在 **15 秒**，並把所有持股併成**單一請求**送出。介面上顯示的秒數是實際生效值。

匯率預設走 <https://tw.rter.info/capi.php>，每 30 分鐘更新一次；抓不到就用備援值，介面會標示「備援設定」。

---

## 四、資料

持倉存在 `backend/data/portfolio.json`，可在 App 內直接增刪改，也能手動編輯：

```jsonc
{
  "stocks": [
    {
      "id": "stk-2330",
      "symbol": "2330",          // 股票代碼
      "name": "台積電",
      "market": "TSE",           // TSE / OTC / ESB / TIB / PSB
      "dividends": 0,            // 累積已領股利
      "lots": [                  // 可分批記錄不同成本，系統自動加權平均
        { "shares": 2000, "cost": 900 },
        { "shares": 1000, "cost": 880 }
      ]
    }
  ],
  "cash": [
    { "id": "cash-1", "institution": "某某銀行", "currency": "TWD", "amount": 100000 },
    { "id": "cash-2", "institution": "某某銀行", "currency": "JPY", "amount": 50000 }
  ]
}
```

`backend/data/portfolio.example.json` 是可直接複製的範本。這個檔案與 `config.ini` 都已列入 `.gitignore` —— 裡面是個人持倉與登入資訊，不會進版控。

---

## 五、介面說明

版面是左側導覽欄 ＋ 右側單一內容區。導覽欄放總資產、五個分頁、行情連線狀態、手動更新與連線設定；點左上角的箭頭可以收合成只有圖示的窄條，視窗寬度低於 1040px 時會自動收起。目前分頁與收合狀態記在這台電腦上。

| 分頁 | 內容 |
|---|---|
| 總覽 | 摘要卡（總資產、未實現損益、今日損益、投入成本）＋ 資產配置圓環，圓環可切換「類別」／「個別」／「券商」 |
| 台股持股 | 均價、現價、漲跌、市值、未實現損益、報酬率；「券商同步」從券商抓庫存與本地比對，勾選後才套用（**只替換該券商的批次**） |
| 現金帳戶 | 各幣別餘額、匯率、台幣價值、佔比 |
| 目標配置 | 設定台股／現金目標比例，顯示偏離與要買賣多少；另附全部賣出的實收淨額試算 |
| 資產走勢 | 每日總資產折線圖，可切 30 天／90 天／1 年／全部，游標可查每日數字 |

### 多券商持股

持股常分散在多家券商，其中只有部分提供 API（目前是富邦與永豐）。每一筆批次都可以標上券商 —— 國泰、元大這類沒有 API 的一樣能標，只是靠手動維護。

同步時只比對、也只替換「該券商」的批次，其他券商的部位完全不動。圓環圖的「券商」檢視可以看到錢分佈在哪幾家。

> **未標記券商的批次不會參與同步。**
> 這是刻意的保護：如果一筆批次沒標券商，程式無法判斷它是不是就是該券商的部位，直接套用會被當成新增而重複計算。這種情況同步清單會標「待標記」並擋住，請先到「編輯持股」把批次標上券商。

配色沿用台股習慣：**漲紅、跌綠**。

---

## 六、專案結構

```
mywallet/
├── src/                  React 前端
│   ├── App.tsx           主畫面與輪詢邏輯
│   ├── api.ts            後端 REST 客戶端
│   ├── theme.ts          主題色系定義與套用
│   ├── format.ts         數字／漲跌顏色格式化
│   ├── styles.css        磨砂玻璃設計系統
│   └── components/       圓環圖、表格、Radix 對話框、設定側邊欄
├── src-tauri/            Tauri 殼層（含自動啟動 Python 後端的邏輯）
└── backend/
    ├── main.py            FastAPI 路由
    ├── market_data.py     行情來源調度（富邦優先、永豐備援）
    ├── fubon_client.py    富邦 Neo SDK 封裝、報價快取
    ├── sinopac_client.py  永豐 Shioaji 封裝、批次 snapshots、流量保護
    ├── sync.py            券商庫存比對與套用
    ├── history.py         每日淨值歷史（JSONL）
    ├── fees.py            手續費與證交稅
    ├── portfolio.py       持倉存取、損益與再平衡計算
    ├── fx.py              匯率
    ├── settings.py        config.ini 讀寫
    └── test_portfolio.py  計算與來源切換的單元測試
```

### 測試

```bat
cd backend && python -m unittest test_portfolio -v
npm run typecheck
```

### 開發時的熱重載

前端由 Vite 熱更新。後端在 `npm run app`（debug 建置）下會帶 `MYWALLET_RELOAD=1`，uvicorn 會監看 `backend/*.py` 自動重啟 —— 改 Python 不需要重建整個 App。

> 若用 `start-backend.bat` 手動啟動後端，記得自己設 `set MYWALLET_RELOAD=1`，否則改完 Python 要重啟才生效。

---

## 七、常見問題

**行情一直顯示「未登入」**
先確認 `pip show fubon_neo` 有裝，再到 ⚙ 設定裡看「使用的憑證檔」是否指到正確的 `.pfx`。富邦憑證需在有效期內，且同一組帳號同時只能有一個連線。

**訊息顯示「無簽署完成 API 使用風險暨聲明書帳號」**
這代表憑證與帳密都正確、連線測試成功，只是券商端的 API 使用權限還沒開通。要向營業員完成「API 使用風險暨聲明書」簽署，權限通常次日生效。在那之前 App 會以成本價估算市值。

**certificate key error**
憑證密碼錯誤。富邦的 `.pfx` 密碼常見為身分證字號（大寫），不一定是空白。可用以下指令在本機驗證，不會觸發券商端登入：

```bat
pip install cryptography
python -c "from cryptography.hazmat.primitives.serialization import pkcs12; pkcs12.load_key_and_certificates(open(r'C:\CAFubon\你的ID\你的ID.pfx','rb').read(), b'你要測的密碼')"
```

**`npm install` 之後 `npm run app` 說找不到 tauri**
系統若設了 `NODE_ENV=production`，npm 會自動略過 devDependencies，把 tauri CLI、vite、typescript 一併移除。專案根目錄的 `.npmrc` 已寫入 `include=dev` 蓋掉這個行為；若你把該檔刪掉就會再遇到，臨時解法是 `npm install --include=dev`。

**後端沒被自動啟動**
Tauri 會依序用 `python` / `python3` / `py -3` 找直譯器，並解析出真正的 `python.exe`（支援 pyenv、conda 這類 `.bat` shim）。若還是找不到，可設環境變數 `MYWALLET_PYTHON` 指向 python.exe 完整路徑。

**盤後看到的價格是收盤價**
是正常的。`intraday.quote` 盤後回傳當日收盤，`isClose` 為 true。

**永豐的券商同步一直說「尚未通過 API 測試」**
永豐把帳務類 API（庫存、餘額）鎖在 `signed=True` 之後，而 `signed` 只能靠「模擬模式送出一筆委託」的測試報告觸發 —— 也就是說 **API Key 必須具備「交易」權限**，即使你完全不打算下單。

如果不想開放交易權限，永豐就只能當行情來源用（備援報價完全不受影響）。想開通的話：

1. 到 [簽署中心](https://www.sinotrade.com.tw/newweb/signCenter/S_openAPI/) 完成證券 API 簽署（**必須早於**測試時間）
2. 到 [API 管理頁面](https://www.sinotrade.com.tw/newweb/PythonAPIKey/) 確認 Key 有勾「交易」與「帳務」
3. 平日 08:00–20:00 執行 `python backend/tools/sinopac_api_test.py --order`
4. 等約 5 分鐘後 `python backend/tools/sinopac_api_test.py --check`

> T4 測試不需要完成 —— 官方文件明載，僅使用 shioaji 者不必做 T4 測試。

**券商同步查到的庫存是空的**
代表這檔不是在該券商買的。同步只會列出該券商查到的部位，其他券商的持股會標成「僅本地」而不做任何處理。

**永豐顯示「登入失敗」**
Shioaji 每 24 小時要重新登入一次，且同時連線數有限制。若出現 `Sign data is timeout`，通常是系統時間與伺服器差太多，校時即可。API Key 需先在永豐後台完成簽署與測試流程。

**想改成即時推播而不是輪詢**
後端已保留 `sdk.marketdata.websocket_client.stock`，可在 `fubon_client.py` 內接 `subscribe({'channel': 'trades', 'symbol': [...]})` 改寫成 WebSocket 推播。

---

## 參考

- [富邦新一代 API 官方文件](https://www.fbs.com.tw/TradeAPI/docs/welcome/)
- [富邦 SDK 下載](https://www.fbs.com.tw/TradeAPI/docs/download/download-sdk/)
- [EyeTrading — 富邦新 API 操作記錄](https://eyetrading.github.io/tutor/fb_api_login/)
- [永豐 Shioaji 官方文件](https://sinotrade.github.io/)
- [Shioaji Snapshot 說明](https://sinotrade.github.io/tutor/market_data/snapshot/)
- [Shioaji 使用限制](https://sinotrade.github.io/tutor/limit/)
