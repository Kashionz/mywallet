# CLAUDE.md

給 AI 助理的開發參考。使用說明看 `README.md`，這裡只寫**為什麼這樣寫**、**哪些地方不能亂改**、以及**踩過的坑**。

---

## 這是什麼

單人自用的資產配置管理桌面 App。三層：

```
Tauri 殼層 (Rust)  ──spawn──▶  Python 後端 (FastAPI, 127.0.0.1:8756)
      │                              │
      └── WebView ──▶ React 前端 ──REST──┘
```

- 前端不直接碰券商 SDK，一律走後端 REST。
- 後端是**唯一**的資料來源與計算處，前端只負責顯示與格式化。
- 沒有資料庫。持倉是 `backend/data/portfolio.json`，歷史是 JSONL，設定是 `config.ini`。

## 常用指令

```bat
npm run app          :: 桌面版（Tauri dev，會自動拉起後端，debug 建置帶 MYWALLET_RELOAD=1）
npm run dev          :: 只跑前端 Vite（127.0.0.1:1420），後端要自己起
npm run typecheck    :: tsc --noEmit
npm run build        :: typecheck + vite build
npm run app:build    :: 打包安裝檔

start-backend.bat    :: 只跑後端
cd backend && python -m unittest test_portfolio -v
```

改完 code 至少要跑 `npm run typecheck`；動到 `portfolio.py` / `fees.py` / `sync.py` 一定要跑 Python 測試。

---

## 絕對不能違反的規則

### 1. 不下單

這個 App 只讀不寫。**不要新增任何下單、改單、刪單的程式路徑**，模擬模式也不行。

唯一的例外是 `backend/tools/sinopac_api_test.py --order`，那是永豐開通帳務 API 的必要步驟（永豐把帳務鎖在「已完成下單測試」之後），而且是使用者自己在終端機執行的一次性工具，不由 App 呼叫。**不要代替使用者執行它。**

### 2. 機密不進版控

`config.ini` 裡有身分證字號、登入密碼、API 金鑰。券商 SDK 的 log（`backend/log/`、`backend/shioaji.log`）裡有身分證字號與 auth token。

`.gitignore` 已經擋掉這些，**不要放寬**。commit 前掃一遍 staged diff，確認沒有身分證字號、密碼、API key 的字樣。文件裡一律用佔位字串。

### 3. 同步只能動「該券商」的批次

`sync.py` 的核心不變條件：

> 跟某家券商同步時，只比對、也只替換掛在**那家券商**的 lot；其他券商與未標記的 lot 一個都不能動。

原因：同一檔股票可能分散在多家券商，而 `portfolio.json` 記的是跨券商總量。早期版本直接用券商回報的股數覆蓋，導致 009816 從 7000 股被改成 335 股。

**未標記券商的 lot 一律擋住不同步**（`action = "untagged"`），因為無法判斷它是不是該券商的部位，套用會被當成新增而重複計算。

### 4. 憑證密碼用本機驗證，不要試登入

要確認富邦 `.pfx` 密碼，用 `cryptography` 在本機讀檔驗證，**不要拿去試登入** —— 券商端會鎖帳號。

```python
from cryptography.hazmat.primitives.serialization import pkcs12
pkcs12.load_key_and_certificates(open(pfx, "rb").read(), password.encode())
```

### 5. 漲紅跌綠不進主題

`--up` / `--down` 是台股慣例，也是讀數據的關鍵，**不可以**隨主題色改變。主題只換 `--accent`、`--accent-hover`、`--accent-2`、`--canvas`、`--chart-1..8`。

---

## 券商：兩種能力要分清楚

`backend/brokers.py` 把券商分成兩組，**不要混用**：

```python
API_PROVIDERS   = ("fubon", "sinopac", "yuanta")   # 能查庫存／餘額
QUOTE_PROVIDERS = ("fubon", "sinopac")             # 能供行情
```

元大**只做帳務**，不供行情。所以 `main.py` 裡：

```python
def account_client(name: str):
    if name == "yuanta":
        return YUANTA          # 獨立的 client
    return HUB.client(name)    # 行情 hub 底下的 client
```

行情走 `MarketDataHub`，帳務走 `account_client()`。把元大塞進 hub 會壞事。

沒有 API 的券商（國泰、凱基…）一樣可以標在 lot 上，只是靠手動維護。`brokers.py` 對認不出的名稱**原樣保留**，不要「清理」掉。

---

## 資料模型

```ts
interface Lot {
  shares: number;
  cost: number;
  broker?: string;   // 券商代碼。空字串 = 未指定，同步時會被保護不動
  note?: string;
}
```

`lot.broker` 是整個多券商設計的支點。加欄位時記得同步：`portfolio.py` 的讀寫、`sync.py` 的分組、`types.ts`、`StockModal.tsx` 的表單。

`compute()`（`portfolio.py`）產出的東西比前端目前用到的多。**先確認欄位是不是已經算好了**，不要重複實作：

| 欄位 | 內容 |
|---|---|
| `sellFee` / `sellTax` / `netProceeds` / `netUnrealized` | 賣出試算（每檔與總計都有） |
| `allocation` / `holdingAllocation` / `brokerAllocation` | 圓環的三種檢視 |
| `rebalance` | 目標配置的偏離與買賣金額 |
| `unrealized` vs `totalPl` | 不含息 vs 含息 |
| `dayPl` | 今日損益 |

`history.jsonl` 每筆有 `total` / `stockMarketValue` / `stockCostValue` / `cashTwd` / `unrealized` / `netUnrealized` / `dividends`。走勢圖的「成本基準」＝ `stockCostValue + cashTwd`。

台股慣例：手續費 0.1425% × 折扣（不低於 `min_fee`）；證交稅股票 0.3%、ETF 0.1%（以代碼 `00` 開頭判斷）。都在 `fees.py`。

---

## 前端慣例

- **Radix 要用 sub-path import**：`import * as Dialog from 'radix-ui/dialog'`。統一入口會把所有 primitive 都拉進 bundle。sub-path 是具名匯出，所以要 namespace import。
- **圖示用 inline SVG**，不要用 ◎ ▤ 這類符號字元 —— Windows 的字型替補會讓它們大小不一，排起來歪歪的。
- **圖表自己畫**。圓環是 `stroke-dasharray`，走勢圖是手算 path，沒有裝圖表套件，也不要為了一張圖裝一個。
- **禁用 localStorage 以外的持久化**。UI 偏好（主題、分頁、收合、含息）走 `prefs.ts` / `theme.ts`；會影響後端行為的設定走 `config.ini`。
- **內容寬度上限**用 `.scroll` 的 `padding: 22px max(26px, calc((100% - 1180px) / 2))`，不要包一層 `max-width` 容器，否則捲軸會離開視窗邊緣。
- **格式化一律用 `format.ts`**（`money` / `price` / `signed` / `pct` / `trendClass` / `sheetLabel`），不要在元件裡自己 `toFixed`。

### 版面

側邊欄（`Sidebar.tsx`）＋ 單一內容區，一次顯示一個分頁：`overview` / `stocks` / `cash` / `targets` / `history`。

收合成 64px 圖示條時，logo 本身就是展開鈕（hover 換成箭頭）—— 因為沒空間再擺一顆獨立按鈕。視窗 < 1040px 由 `matchMedia` 強制收合，但**不覆寫**使用者記住的偏好：

```tsx
collapsed={narrow || collapsed}
canToggle={!narrow}
```

---

## 後端慣例

- FastAPI 用 `lifespan` context manager，不要用已棄用的 `on_event`。
- 大部分寫入端點回傳**完整 snapshot**，前端直接 `apply()` 換掉整份狀態，不做局部 patch。
- 錯誤訊息**寫重點就好**。使用者看到的是一行字，不是 traceback。已知的券商錯誤碼要對應成人話（例：元大 `0112` → 「無此權限使用此功能，請向營業員確認 API 是否已開通」）。
- `portfolio.py` 每次存檔前輪替備份到 `data/backups/`（保留 20 份）。
- `history.py` 只在 `activeProvider` 有值時記錄（沒行情時記的是成本價估算，會汙染走勢），超過 2000 行會壓縮。

---

## 踩過的坑

### Python 不會熱重載

**這個坑我犯過一次。** 改完 Python 之後用獨立腳本驗證會載入新程式碼，但**執行中的後端還是舊的**，使用者看到的行為不會變。前端有 Vite HMR，Python 沒有。

現在 debug 建置會帶 `MYWALLET_RELOAD=1`，uvicorn 監看 `backend/*.py` 自動重啟。**驗證後端改動時，要打真實的 API 端點，不要只跑獨立腳本。**

### 孤兒後端佔住 port

uvicorn 重載模式會 fork 子行程。只 kill 父行程會留下孤兒佔著 8756，下次開 App 就印「port 8756 已在使用中，沿用現有後端」而跑到舊程式碼。`lib.rs` 的 `kill_tree()` 用 `taskkill /T` 收拾整棵行程樹。

### Tauri 資源複本會蓋掉原始資料

Tauri 會把 `backend/` 當資源複製到 `target/debug/backend/`。如果 `locate_backend()` 先找到那份複本，使用者在 App 裡改的持倉與設定就寫到 `target/` 底下，下次建置被覆蓋。所以候選路徑順序是**先 `CARGO_MANIFEST_DIR` 相對路徑**，再 `resource_dir()`。

### Rust 找不到 Python

pyenv / conda 裝的是 `.bat` / `.cmd` shim，Rust 的 `Command`（CreateProcess）只認 `.exe`。解法是透過 shell 執行 `python -c "import sys;print(sys.executable)"` 解析出真正路徑，Windows 上要用 `CommandExt::raw_arg`（不然 Rust 加的引號會讓 `cmd` 解析錯誤）。另有 `scan_common_python_paths()` 掃常見位置，以及 `MYWALLET_PYTHON` 覆寫。

### 元大 SDK 必須隔離在子行程

`YuantaSparkAPI.dll` 是 .NET 8 元件，走 `pythonnet`，而且是**事件式**的：`Open()` → `Login()` → 結果從 `OnResponse` 回來。

兩個問題：callback 在 uvicorn 的 threadpool 裡收不到（會逾時），而且 CLR 掛掉會拖垮整個後端。所以整個 SDK 隔離在 `yuanta_worker.py` 子行程，用 JSON over stdout 通訊，結束時 `os._exit()` 避免 daemon thread 的關閉錯誤。

子行程要強制 UTF-8（worker 裡 `reconfigure(encoding="utf-8")`，父行程給 `PYTHONIOENCODING` / `PYTHONUTF8`），否則 Windows 預設 codepage 會讓 JSON 解析失敗。

`Login()` 回傳 `False` **不代表失敗** —— `LoginResult` 還是會從 `OnResponse` 送來，要繼續等，才拿得到真正的錯誤碼。

`os.add_dll_directory()` 只吃絕對路徑，相對路徑要先對 `BASE_DIR` 解析。

### 別讓 `HUB.status()` 蓋掉登入訊息

```python
return {**HUB.status(), "ok": ok, "message": msg}   # 對
return {"ok": ok, "message": msg, **HUB.status()}   # 錯，message 會被 hub 的摘要蓋掉
```

### shioaji 的 `Contracts` 陷阱

`api.Contracts` 會噴 DeprecationWarning，但**不要**改成 `api.contracts` —— 那是 `ContractsApi`，只有 `get()` 且回傳沒有 `name` / `exchange` 的 `BaseContract`，會炸 `AttributeError: 'ContractsApi' object has no attribute 'Stocks'`。正確做法是照舊用 `api.Contracts.Stocks[symbol]`（見 `sinopac_client.py`），需要壓警告時包 `warnings.catch_warnings()` + `simplefilter("ignore", DeprecationWarning)`（`tools/sinopac_api_test.py` 就是這樣做）。

另外商品檔是**背景下載**的，登入後要等 `Contracts.Stocks.get("2330")` 有值才能查報價，`_wait_contracts_locked()` 在做這件事。

### 永豐帳務需要交易權限

`snapshots` 之外的帳務 API 鎖在 `signed=True`，而 `signed` 只能靠模擬下單測試觸發，所以 API Key **必須有「交易」權限**，即使完全不下單。不想開的話永豐就只當行情備援。

### NODE_ENV=production 會吃掉 devDependencies

機器層級的 `NODE_ENV=production` 讓 `npm install` 略過 devDependencies，tauri CLI / vite / typescript 全沒了。根目錄 `.npmrc` 寫 `include=dev` 蓋掉，**不要刪**。

### 永豐流量限制

`snapshots` 是請求式查詢且有每日上限，官方不建議高頻輪詢。走永豐時最短間隔夾在 15 秒，且所有持股併成單一請求。不要為了「即時」把間隔調小。

---

## 驗證這個 App 的畫面

`npm run app` 之後可以用截圖確認版面。這台機器上有兩個已知問題：

1. **管理員權限的視窗（如 Administrator PowerShell）會遮住 App 且無法控制** —— Windows UIPI 阻擋較低權限行程的輸入。把 App 視窗移到沒被遮住的位置，或請使用者自己關掉。
2. **滑鼠座標對映有偏移**，點擊會落在別的地方。需要驗證互動狀態（展開、hover）時，改用「暫時把預設值或 CSS 改成常駐」的方式取得確定的畫面，**確認完務必還原**。

移動視窗可以用 PowerShell 的 `SetWindowPos`（`HWND_TOPMOST = -1`，還原用 `-2`）。這只是驗證手段，收工前要把視窗放回主螢幕、取消 topmost。

注意：誤觸側邊欄會改掉使用者記在 `localStorage` 的分頁與收合偏好。不影響資料，但發生了要告知。

---

## 還沒做的事

- **已實現損益**：富邦與永豐都有 `realized_gains_and_loses`，尚未接。
- **交割款提醒**：兩家都有 `query_settlement`，做成 T+2 應收付提醒。
- **股利明細**：目前只有一個累計數字，拆成明細才能算殖利率與配息月份分佈。
- **交易紀錄**（買賣日期與價格）：資料模型最大的缺口。有了它才能算持有天數、年化報酬與真正的加權平均成本。工作量也最大。
- **元大 API 權限**：帳號的 `0112` 尚未開通，程式碼這端已就緒，等營業員開權限。
- **WebSocket 推播**：`fubon_client.py` 保留了 `sdk.marketdata.websocket_client.stock`，可改寫成訂閱式取代輪詢。
