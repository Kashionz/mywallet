# 雲端階段 2–4 實作計畫

狀態：**階段 2–4 程式完成，未上線**（第 1–7 步做完，第 8 步待辦）　　日期：2026/08/03　　上游文件：`cloud-sync-design.md`

階段 1（FastAPI + Postgres + Google 登入 + 白名單）已完成於 `f6e0373`。這份文件只寫階段 2、3、4 要動什麼、為什麼這樣切、以及哪裡會出錯。

**後續（不在本文件範圍）**：交易紀錄 + 持倉 SoT、遠端寫入與樂觀鎖已在 `docs/superpowers/specs/2026-08-03-cloud-trades-sot-design.md` 實作完成（待部署驗證）。**階段 6 指令佇列仍未做。** 本文件第 8 步（Fly 首次建置）仍待 ops。

**已查證**：Fly 上還沒有 `mywallet-cloud` 這個 app —— 階段 1 從來沒有部署過，只在本機跑。所以第 8 步不只是「部署」，而是整套首次建置（Postgres、Google OAuth 用戶端、DNS 與憑證）。這也是把第 2 步的驗證改成本機 `docker build` 的原因。

---

## 這輪的兩個決定

### 1. 遠端的市值由**雲端重算**，不是本機算好推整包

雲端沒有行情來源（`market_data.py`、各家 client **不上雲**），但 `portfolio.compute()` 需要 `quotes` 與 `rates`。三個選項裡選了重算：

| 做法 | 為什麼不選 |
|---|---|
| agent 推整份算好的 snapshot，雲端純轉發 | 雲端變成純快取，那階段 2 遷進去的 `stock` / `lot` / `cash_account` 在階段 5 之前是**只寫不讀的死重** —— 寫進去卻沒有任何東西讀它，等階段 5 才第一次讀，那時發現遷移有問題就太晚了 |
| 階段 3 先不算市值（退回成本價） | `compute()` 沒報價時本來就退回成本價，畫面不會壞，但中間那段時間數字是錯的而且沒有標示 |
| **agent 推「最後已知報價 + 匯率 + 費率」，雲端用同一份 `portfolio.py` 重算** ← | — |

**理由不是「遠端即時」。** 這輪遠端唯讀，遠端改不了持股，重算與推整包算出來的數字完全一樣，即時性在這輪兌現不了。重算的真正價值是**讓階段 2 的遷移結果現在就被讀取、被驗證**；順帶也確實兌現了設計文件第十四節「只有一份計算邏輯」。

代價是 `portfolio.py` / `fees.py` / `brokers.py` 要進雲端容器。

**推論出來的規則：改 `portfolio.py` / `fees.py` / `brokers.py` 之後，除了 `test_portfolio`，還要跑雲端的 snapshot 測試。** 這三個檔案現在是跨兩個部署目標共用的。

### 2. 這輪遠端仍然是**唯讀**

寫入 API 與樂觀鎖是階段 5。這輪做完的狀態是：另一台電腦能用 Google 登入、看到正確的總覽／持股／現金／走勢，編輯還是要回本機 App。先把資料流打通再開寫入口，衝突處理才有東西可測。

---

## 這份計畫真正在防的東西：靜默失敗

下面一半的設計是同一個形狀的變體 —— **數字看起來正常、其實是錯的、而且沒有任何東西會主動說**。這跟 CLAUDE.md 記的永豐 `ex_dividends` 那個坑同族：圖表正常、數字錯誤、沒人發現。

已知的五個來源，每個都在下面有對應的防線：

| 來源 | 症狀 | 防線 |
|---|---|---|
| `compute()` 沒報價時退回成本價（`portfolio.py:233`） | 市值 ≈ 成本、未實現損益 ≈ 0，畫面完全正常 | `freshness.basis` + 橫幅 |
| `rate = rates.get(currency, 1.0)`（`portfolio.py:302`） | 一筆 10,000 USD 現金被算成 10,000 台幣，總資產少三十幾萬 | 推 `fx.source` 上雲 + 匯率橫幅 |
| `history.record()` 用本機時區的 `date.today()` | 早上 08:00 前的紀錄會蓋掉前一天已收盤的正確淨值 | 日期一律由本機決定，雲端不得自算 |
| agent 推送安靜失敗 | 本機一切正常，遠端顯示「這台電腦沒開機」但它明明開著 | 設定頁狀態 + 連續失敗 30 分鐘的紅點 |
| `Numeric(18,4)` 在 SQLite 回 `float`、Postgres 回 `Decimal` | 測試永遠綠，正式環境形狀不同 | 組 dict 時明確 `float()` + 斷言無 `Decimal` |

**設計新東西時先問：它壞掉的時候，畫面上看得出來嗎？**

---

## 新增的資料模型：`market_state`

現有七張表（`app_user` / `portfolio` / `stock` / `lot` / `cash_account` / `history_point` / `job`）不動，新增一張：

```python
class MarketState(Base):
    """agent 推上來的行情快照。每個使用者一列，整批替換。

    刻意用單列 JSONB 而不是 quote 表：報價永遠是整批推、整批換，
    從來不會單獨查一檔，拆成一列一檔只是多一次 join。
    """
    __tablename__ = "market_state"

    user_id: Mapped[int]            # PK, FK app_user
    quotes: Mapped[dict]            # {symbol: {price, name, prevClose, ...}}，compute() 要吃
    envelope: Mapped[dict]          # 本機 _snapshot() 疊上去的四個區塊，原樣搬
    ts: Mapped[datetime]            # 這批報價的時間（帶時區）
    agent_seen_at: Mapped[datetime] # 心跳：agent 最後一次出現
```

### 為什麼是 envelope 而不是逐欄

本機 `_snapshot()`（`main.py:102-115`）在 `compute()` 的輸出之外還疊了四個區塊：

```python
result["fx"] = rate_info            # {rates, source, updatedAt}
result["fees"] = {...}
result["connection"] = conn         # HUB.status()
result["refreshSeconds"] = effective
```

階段 3 的硬要求是「形狀與本機完全相同」，少任何一個前端就得改。逐欄補的問題是**這輪補完，下次本機在 `_snapshot()` 多疊一個 key 時還是會漏**，而那時症狀是遠端某個畫面空白，沒有任何測試會擋。原樣搬整包，讓「本機疊什麼、雲端就有什麼」變成結構保證而不是紀律問題。

`fee_discount` / `min_fee` 因此不再需要獨立欄位，它們本來就在 `envelope["fees"]` 裡。

雲端的流程：

```
compute(data, quotes, envelope["fx"]["rates"],
        envelope["fees"]["discount"], envelope["fees"]["minFee"])
  → 把 envelope 的四個 key 疊回結果
  → 加上 version、freshness、capabilities
```

`connection` 整包推（含各家券商登入狀態，不含帳密）。瀏覽器版靠 `capabilities` 藏掉入口，內容在、入口沒有。

`config.ini` 其他段（身分證字號、密碼、API key、憑證路徑）一律不上雲。

---

## 通用寫法：不用 `ON CONFLICT`

`market_state`、`history_point`、遷移的 `stock` / `lot` / `cash_account` 都要 upsert。**一律不用方言專屬的 `ON CONFLICT`**：

```
existing = {key: row for row in (一次 SELECT 撈回既有的鍵)}
for item in payload:
    row = existing.get(key)
    if row: 更新欄位
    else:   session.add(...)
```

理由：SQLAlchemy 的 upsert 沒有方言中立寫法，`postgresql.insert().on_conflict_do_update()` 在 SQLite 上直接炸。寫成 `if dialect == "postgresql"` 的分支，**測試永遠只走 SQLite 那半邊，Postgres 那半邊第一次執行是在正式環境**。

而這裡沒有併發可解 —— 單一使用者，`market_state` / `history` 的唯一寫入者是 agent，遷移是手動跑的一次性動作。階段 5 開放遠端寫入後擋衝突的是 `portfolio.version` 樂觀鎖，也不是 upsert。

關鍵是「一次 SELECT 撈回整組既有鍵」而不是逐筆 `session.get()`，兩千筆 history 是一次查詢加一次 flush。順帶：差集在 Python 裡已經算出來了，直接就是 `--prune` 要刪的清單。

---

## 階段 2：遷移

### `backend/tools/cloud_migrate.py`（本機一次性 CLI）

```
python -m backend.tools.cloud_migrate --check           :: 只比對，不寫入
python -m backend.tools.cloud_migrate --push            :: 只 upsert，永不刪
python -m backend.tools.cloud_migrate --push --prune    :: 額外刪除雲端多出來的
```

- 讀本機 `data/portfolio.json` 與 `data/history.jsonl`，用 agent token 打 `POST /api/agent/import`。
- **不從瀏覽器上傳**，也不讓雲端讀本機檔 —— 整份資產配置不該多走一條路徑。
- `stk-xxxx` / `lot-xxxx` / `cash-xxxx` 的 id 原樣沿用（`models.py` 的欄位命名本來就是為了這個對齊的），重跑是冪等的。

### 刪除走獨立旗標

CLAUDE.md 規則 3 對 `sync.py` 定的原則是「移除走獨立的參數」，因為那是唯一會讓持倉變少的路徑。遷移面對同一類風險，套同一條原則：

- `--push` **只 upsert，永遠不刪**。跑幾次都安全。
- `--prune` 才刪除差集，執行前把要刪的逐筆印出來（`stk-xxxx 2330 台積電 3 個 lot`），不是印「將刪除 4 列」。
- `--check` 會發現差集，報告裡直接寫「雲端多出這些，要 `--prune` 才會消失」，讓它成為 `--prune` 的前置閱讀。

**這輪不做備份表。** `--prune` 刪掉的必然是本機已經沒有的資料，而本機 `data/backups/` 有 20 份輪替，那才是真正的來源。多一張這輪永遠不會被讀的表，只是多一條沒被驗證過的路徑。

### history 的遷移

- 去重後的 `load()` 結果**單次 POST 送整包**（兩千筆約幾百 KB），雲端一個 transaction 內寫完。不分批 —— 分批需要斷點續傳與部分失敗處理，而這是一次性動作，失敗重跑即可。真的撞到 Fly 的請求大小限制再退回每 500 筆一批。
- 每行的 `date` **原樣沿用**，理由見下面〈日期一律由本機決定〉。

### 驗證：兩個各自確定性的檢查

原本的想法是「`--check` 比對兩邊 `/api/snapshot` 的 `totals` 到小數第 2 位」。**那個靶是錯的** —— `totals.total` 的輸入裡有一個會自己動的變數（報價），本機打 API 與雲端算出結果之間隔著幾秒，盤中價格就變了；`cashTwd` 依賴匯率，同樣浮動。拿含浮動輸入的數字當驗收標準，只會得到一個時紅時綠、兩週後被關掉的檢查。

拆成兩個：

**其一，`--check` 只比原始持倉，完全不碰報價與市值。** 對雲端新增 `GET /api/agent/export`，逐筆 id 對 id 比：

- 每檔的 `symbol` / `name` / `market` / `dividends` / `sortOrder`
- 每個 lot 的 `shares` / `cost` / `broker` / `note`（含 `lot-xxxx` 的 id）
- 每筆現金的 `institution` / `currency` / `amount` / `note`
- `targets`

沒有一個會隨時間變，重跑一定同樣結果。而且比原方案**更嚴格**：比 `totals` 只能發現總額對不上，兩個 lot 的股數互換而總數相同它抓不到，逐筆比抓得到。也因此 `--check` 不依賴 agent 或雲端 snapshot，可以直接排在 `--push` 旁邊。

**其二，「兩邊算得一樣」交給 `cloud/test_snapshot.py`，用固定 fixture 不走網路。** 同一份 `portfolio.example.json` ＋ 一組寫死的 quotes / rates → 比對雲端組出的結果與本機 `compute()` 逐欄相同。

它真正在驗的不是 `compute()`（同一份 code，不可能分岔），而是**雲端從 DB 組出來的 `data` dict 跟本機 `portfolio.load()` 是不是同一個形狀**。會出錯的具體有三處：

- `Numeric(18,4)` 讀回來的型別（Postgres 是 `Decimal`，SQLite 退成 `float`）
- DB 是 snake_case，`compute()` 吃的是本機 JSON 的 camelCase
- `lots` 排序：`models.py:84` 是 `order_by="Lot.id"`，本機是 JSON 陣列的原始順序 —— 這兩個會不一樣，而 lot 順序直接影響 `StockModal` 裡的排列

**型別問題不要靠部署去發現**：組 data dict 那一層對每個數值欄位明確 `float()`，不依賴 DB 回什麼；`test_snapshot.py` 斷言組出來的 dict 裡沒有任何 `Decimal`。這樣 SQLite 與 Postgres 才真的等價。

注意：`data/portfolio.json` 與 `history.jsonl` 被 `.gitignore` 擋著，開發沙盒裡看不到。遷移腳本只能在本機實跑，寫測試時用 `portfolio.example.json`。

---

## 階段 3：唯讀 API 與遠端顯示

### 雲端

新增 `cloud/app/snapshot.py`：

```
DB（stock/lot/cash/portfolio.targets）+ market_state
    → 組成 portfolio.py 認得的 data dict（數值明確 float()）
    → portfolio.compute(...)
    → 疊回 envelope 的四個 key
    → 回傳與本機 /api/snapshot 形狀完全相同的 JSON
```

形狀相同是硬要求 —— 前端 `types.ts` 一個字都不用改。差別只在多三個欄位：

- `version`：`portfolio.version`，階段 5 的樂觀鎖要用，現在先回傳讓前端習慣帶著。
- `freshness`：見下。
- `capabilities`：見下。

端點（全部走 session，agent token 進不來）：

| 端點 | 內容 |
|---|---|
| `GET /api/snapshot` | 上面那份 |
| `GET /api/history?days=` | 對齊本機 `history.load()` 的回傳形狀 |
| `GET /api/brokers` | 共用 `brokers.py` 的清單 |

### `freshness`：三個獨立事實，不是一個布林

```
freshness: {
  quotesAt, agentSeenAt,          // 原始時間戳，照顯示
  agent:  'online' | 'offline',   // agentSeenAt 距今 > 2 分鐘
  basis:  'quote'  | 'cost',      // envelope.connection.activeProvider 為空 → 'cost'
}
```

**為什麼不是布林 `stale`**：台股 09:00–13:30 收盤，晚上十點看到「20 小時前的報價」是完全正常的。如果那也亮警告，你每天晚上都會看到它，兩週後就學會無視 —— 而這個警告是整份架構防靜默出錯的唯一防線，被訓練成無視等於沒做。

**為什麼不需要台股行事曆**：直覺解法是讓雲端判斷「現在是不是交易時段」，但雲端沒有假日／颱風假／補班日的資料，硬寫「週一到五 09:00–13:30」在連假會天天誤報。有了獨立心跳就繞開了整個問題 —— **agent 在線就代表本機也拿不到更新的價**，收盤後報價停在 13:30 而心跳還在跳，那顯示的是收盤價，是對的。stale 的語意從「報價舊了」變成「聯絡不上本機」。

畫面上兩條橫幅，`basis` 優先：

- `basis === 'cost'` →「本機目前沒有行情來源，市值以成本價估算」
- `agent === 'offline'` →「這台電腦目前沒有開機，數字停在 08/01 13:30」
- 另有一條獨立判定：`envelope.fx.source === 'fallback'`，或有現金幣別不在 `rates` 裡 →「匯率為離線備援值，外幣現金僅供參考」。因為 `rates.get(currency, 1.0)` 是共用 code 不能為雲端改，只能在外面標示。

報價年齡只當資訊顯示（「報價時間 08/01 13:30」），不觸發警告。判定全在雲端，前端只挑文案。

### `capabilities`：能力由後端宣告，不是前端偵測環境

```
capabilities: { brokerActions: bool }   // 本機恆 true，雲端恆 false
```

前端據此隱藏同步、券商登入、行情連線設定。

**不要用「`import('@tauri-apps/api/core')` 失敗就是瀏覽器版」來猜。** 「這個介面能不能同步」是後端的事實不是前端的環境：本機有券商 SDK 所以 `true`，雲端 `requirements.txt` 永遠不會有券商 SDK 所以 `false`。這也把 CLAUDE.md 那條界線變成可執行的宣告而不只是紀律。階段 6 若真做指令佇列，雲端翻成 `true`，前端一個字不用改。

**隱藏 UI 不是安全機制。** 真正的保證是雲端根本不存在那些端點。權限矩陣的測試（session 打不到 `/api/agent/*`、agent token 打不到 `/api/*`）不能因為 UI 藏起來就省。

### 共用程式碼怎麼進容器

`backend/` **不是 package**（`main.py` 用 `import brokers` 這種扁平 import，靠 `cd backend && python main.py` 讓 cwd 進 `sys.path`），`cloud/app/` 則是真 package。兩邊 import 模型不同，所以：

```dockerfile
COPY backend/portfolio.py backend/fees.py backend/brokers.py /srv/shared/
ENV PYTHONPATH=/srv/shared
```

（`WORKDIR` 是 `/srv`，不是 `/app`。）雲端照樣 `import portfolio`，`backend/` 一個字都不用改。

不選「把 `backend/` 改成真 package」或「抽 repo 根目錄的 `shared/`」的理由：那兩條都要動 Tauri 的 `locate_backend()` 與 spawn 指令、`start-backend.bat`、測試跑法 —— 全是 CLAUDE.md 明文記載被咬過的地方。這輪的風險預算該花在資料正確性，不是重構本機 import 結構。等階段 5/6 真的有第三個消費者再抽。

**build context 要改成 repo 根目錄**，所以：

- `Dockerfile` 現有的 `COPY requirements.txt` / `COPY app ./app` 全部要加 `cloud/` 前綴
- `fly.toml` 的 `dockerfile` 改成 `cloud/Dockerfile`
- **必須先寫 `.dockerignore`** —— 否則 Docker 會把 `node_modules/`、`src-tauri/target/`（好幾 GB）、`backend/data/`、`backend/log/` 全送進 daemon。不只是慢，是會把 `config.ini` 與券商 log 裡的身分證字號打包進 build context。**`.gitignore` 擋不住 Docker。**

**不要用複製貼上的方式搬檔案。** 分岔了不會有人發現。

再加一道守門員：`cloud/test_snapshot.py` 斷言 `portfolio.py` 的 import 集合是白名單子集（`json` / `shutil` / `threading` / `time` / `uuid` / `pathlib` / `typing` / `brokers` / `fees`）。因為在**本機**跑測試時 `sys.path` 什麼都找得到，有人給 `portfolio.py` 加一行 `import market_data` 本機測試照樣全綠，**要到部署那一刻容器才炸**。這是唯一能在本機就抓到共用檔被污染的方法。

`portfolio.py` 同時含有 `load()` / `save()` / `mutate()` 這些會寫磁碟的函式，雲端會 import 到但絕不呼叫。不包 facade —— 多一層只是多一個會分岔的地方。

### 前端：只有兩模式

- 桌面版 → **一律本機**。連不上就顯示現有那句「無法連線到後端，請確認後端已啟動」（`api.ts:43`），不做 fallback。
- 瀏覽器版 → **一律雲端、同源**。

**砍掉「桌面版本機連不上就退雲端」。** 桌面版的 origin 是 `tauri://localhost`，打雲端是跨站，而 `cloud/app/main.py:59` 的 session cookie 是 `same_site="lax"` —— 跨站不會送出。要讓那個模式成立就得降成 `none`，而 cookie 只有一份，**瀏覽器版也一起變弱**。等於用整個服務的 CSRF 防線去換一個 fallback，而那個 fallback 換到的是：本機後端掛掉時 agent 也掛了，雲端那份就是同一台電腦幾分鐘前的舊快照，使用者人就坐在那台電腦前面。價值接近零。

附帶還省下：CORS 可以真的關掉（同源）、不必試 Google 對 embedded webview 的 OAuth 封鎖政策、少一組權限組合要測。

`resolveBase()` 因此只有兩分支：Tauri 環境用 invoke 拿到的 URL，否則同源空字串。**`VITE_CLOUD_BASE` 不需要了**，少一個建置期設定。

其餘：

- 401 導去 `${cloud}/auth/login`。
- 新增 `LoginScreen.tsx`（Google 登入一顆按鈕）與頂部橫幅。橫幅文案照現有慣例，一行字，不是 traceback。

### 靜態檔怎麼發

`dist/` 由**同一個 Fly 容器**用 `StaticFiles` 掛在 `/`。同源之後 CORS 可以整個關掉，cookie 維持 `same_site="lax"` —— 少一個會出錯的地方。`main.py` 現有的 `CORSMiddleware` 保留但 origin 清單留空即可。

---

## 階段 4：agent 推送

### `backend/cloud_agent.py`

在 `main.py` 既有的 lifespan 裡起背景執行緒（不是 asyncio task —— 現有的 client 都是同步阻塞的）。

**注意：後端沒有定時刷新迴圈可以搭便車。** `backend/main.py` 裡唯一的背景 thread 是 `_auto_login`（一次性）；真正在定時的是**前端** `App.tsx:86` 的 `setInterval` 打 `/api/snapshot`，後端只是被動回應。所以「每次刷新後推送」實際等於「只有 App 視窗開著才推」，而後端在跑但視窗關著（`start-backend.bat` 就是這種狀態）會被雲端看成跟關機一樣。

所以**分兩層**：

| 層 | 觸發 | 內容 |
|---|---|---|
| 心跳 | 獨立 timer，**30 秒**，完全不碰券商 | `agent_seen_at` + `activeProvider` |
| 報價 | 搭 `_snapshot()` 便車（跟 `history.record()` 同位置） | `quotes` + `envelope` |

這樣「電腦開著沒開窗」與「電腦關機」可以區分，而且一次都不會多打券商 —— 自己排程的那條路徑根本碰不到券商，「15 秒下限不動、不自己排程」的規則完整保住。心跳成本近乎零（幾十 bytes 的 POST 加單列 UPDATE），Fly 那台機器本來就 `min_machines_running = 1` 常駐著。

離線門檻 **2 分鐘**（心跳 30 秒，容連掉 3 次）。偏短是刻意的：誤報 offline 只是橫幅多顯示一分鐘且會自癒，漏報則是「盯著凍住的數字以為是活的」，正是整份架構要防的失敗。

### 推送必須非阻塞

`_snapshot()` 只把最新結果放進一個**單槽**暫存（後到的直接蓋掉先到的，不排隊），背景 thread 負責送出與重試。

兩個理由：使用者按重新整理不該等雲端；用一般 queue 的話，雲端斷線期間會堆積一串過期報價，恢復連線後全部補送 —— 那些舊價一個都沒有意義，只有最後一筆有。

### 端點與規則

| 端點 | 何時 | 內容 |
|---|---|---|
| `POST /api/agent/heartbeat` | 每 30 秒 | `agent_seen_at`、`activeProvider` |
| `POST /api/agent/state` | 每次本機刷新報價之後 | `quotes` + `envelope` + `ts` |
| `POST /api/agent/history` | 同上，但沿用 `history.record()` 的判定 | 當日淨值，`(user_id, date)` 寫入 |
| `POST /api/agent/import` | `cloud_migrate` 呼叫 | 整份持倉 + history |
| `GET /api/agent/export` | `cloud_migrate --check` 呼叫 | 原始持倉，供逐筆比對 |

規則：

- **`activeProvider` 是空的就不推 history。** 跟本機現行規則一致 —— 沒行情時記的是成本價估算，會汙染走勢。
- **不得為了「雲端即時」縮短刷新間隔。** 永豐 `snapshots` 有每日上限，15 秒下限是硬的。
- 本機仍然照寫 `history.jsonl`。它從「唯一真實來源」降級成離線唯讀快取，但不能拿掉 —— 雲端出事時那是唯一還看得到的東西。

### 日期一律由本機決定

`history.record()` 寫的是 `date.today()`（`history.py:85`），**本機時區**。雲端容器與 Postgres 是 UTC，`HistoryPoint.date` 是 `sa.Date`，`(user_id, date)` 又是寫入的鍵。台灣快 8 小時，所以每天 **08:00 之前**兩邊的「今天」不是同一天。

具體會怎麼壞：你早上 07:30 開 App（或前一晚沒關、跨過午夜），本機記 08/02，雲端若自己算日期會記成 08/01 —— **蓋掉 08/01 那筆已經收盤的正確淨值**，而且救不回來，本機 `jsonl` 還是對的，兩邊從此永久不一致。這個錯只在早上 08:00 前發生，測試時大概率遇不到，上線幾週後才被發現。

所以：

- `POST /api/agent/history` 的 payload 直接帶 `date` 與 `ts`，雲端只負責寫入。
- 雲端**不得**從 `ts` 反推日期，也**不得**用 `now()` 補預設值。這件事要寫在 `models.py` 的 `HistoryPoint.date` 註解上，因為那是唯一會被看到的地方。
- `market_state.ts` 送**帶時區的 ISO 字串**，不要送 `time.time()` 的裸秒數或無時區字串，否則 Postgres 當成 UTC 存，`freshness.quotesAt` 會早 8 小時。

### 失敗要可見，但不打擾

「安靜重試」如果推到極端，會變成：token 打錯或 Fly 掛了，**推送連續失敗兩週**，你人在本機什麼都不知道；等你出門打開瀏覽器，看到兩週前的數字加一條「這台電腦目前沒有開機」—— 但那台電腦明明開著，連原因都是錯的。這條規則本身就在製造靜默失敗。

所以區分「打擾」與「可見」：

- 不跳任何錯誤對話框，不阻塞任何本機操作。
- `SettingsModal` 已有「行情連線」分頁（`SettingsModal.tsx:23`），旁邊加「**雲端同步**」：啟用與否、**最後一次成功推送的時間**、最近一次失敗的原因（一行人話）。
- 連續失敗超過 **30 分鐘**（心跳 30 秒 × 約 60 次），在側邊欄設定圖示上加小紅點。不擋操作、不跳窗，開 App 就看得到。第一次推送成功自己消失，不需要手動關掉。
- `[cloud] enabled = false` 時整個分頁與紅點都不存在，維持「完全不知道有雲端這回事」。

安靜重試會吸收掉所有短暫抖動，所以這顆紅點**幾乎永遠不會亮** —— 而一個幾乎不會亮的指示燈，亮起來時一定會被看見。

### agent 認證

- 雲端存 `AGENT_TOKEN_HASH`（sha256）。產生方式寫進 `cloud/README.md`，沒有 UI：

  ```
  python -c "import secrets,hashlib;t=secrets.token_urlsafe(32);print(t);print(hashlib.sha256(t.encode()).hexdigest())"
  fly secrets set AGENT_TOKEN_HASH=<hash>
  ```

  明文貼進本機 `config.ini` 的 `[cloud] agent_token`。**`config.ini` 本來就有機密且已被 `.gitignore` 擋住，不要為了這個新欄位放寬任何規則。**
- `cloud/app/agent_auth.py` 的 `require_agent()` 用 `secrets.compare_digest` 比對，失敗回 401 且不說明原因。
- **`user_id` 從哪來**：認證通過後對 `cfg.allowed_email` 做 **get-or-create**。`app_user` 那列目前只在 Google 登入成功時才建立（`auth.py:117-123`），若不這樣做，動工第 1 步（curl 灌假資料）就得先手寫 SQL 造一列 user，而手造的那列跟真登入造出來的不保證一樣。把 `finish_login` 裡建 user + `Portfolio` 那段抽成 `get_or_create_user(session, email)`，兩條路徑共用。權限擴張是零 —— agent 能建的 user 只有 `ALLOWED_EMAIL` 那一個。
- 權限矩陣照設計文件第五節：agent token **只能**打 `/api/agent/*`，session **不能**打 `/api/agent/*`。兩邊都要有測試。

---

## 動工順序

每一步都能獨立驗證，不要跳。**第 2 步就要驗證容器**（不是留到最後）—— build context 的改動是部署管線的改動，留到「功能全做完、只差上線」才第一次驗，那是最容易為了推進而放寬規則的時刻。

驗證方式是本機 `docker build`，**不是 `fly deploy`**。2026/08/02 查證：Fly 上還沒有 `mywallet-cloud` 這個 app（階段 1 只在本機跑過），真的部署要先開 Postgres、建 Google OAuth 用戶端、設 DNS 與憑證 —— 那是一整件獨立的事，步驟 3–7 完全用不到。而第 2 步真正要證明的三件事（context 大小合理、`.dockerignore` 擋住機密、共用模組在容器裡 import 得起來）本機 build 就驗得完，一毛錢基礎設施都不用開。Fly 的建置與首次部署因此移到第 8 步。

1. `market_state` 模型 + agent token 認證 + `get_or_create_user` + 心跳／state／history 三個端點（先不接本機，用 curl 灌假資料）
2. `.dockerignore` → `Dockerfile` 改 build context → 把三個共用模組搬進去 → **本機 `docker build` 驗證**：context 大小、機密掃描、容器內 `import portfolio` 與 `import app.main`
3. `cloud/test_snapshot.py`（SQLite + 固定 fixture + 無 `Decimal` 斷言 + import 白名單斷言）
4. 雲端 `GET /api/snapshot` / `/api/history` / `/api/brokers`，含 `freshness` 與 `capabilities`
5. `cloud_migrate.py` 的 `--check` / `--push` / `--prune` 與 `GET /api/agent/export`，本機實跑一次
6. 前端兩模式 + 登入畫面 + 401 + 三種橫幅 + 依 `capabilities` 藏入口
7. `cloud_agent.py` 接上去（心跳 + 報價兩層 + 單槽暫存 + 設定頁狀態 + 紅點），觀察雲端走勢圖連續兩天有點
8. 上線：Fly 的首次建置（`fly launch` / Postgres / 五個 secret / Google OAuth 用戶端 / DNS 與憑證）、掛 `dist/`、關 CORS、跑一次設計文件第十一節的安全檢查清單

### `.dockerignore` 的樣式不會遞迴

**這個坑踩過一次。** Docker 的忽略樣式跟 `.gitignore` 語意不同：

```
.venv/      只擋 context 根目錄那一層
**/.venv/   才會擋到 cloud/.venv
```

第一版照 `.gitignore` 的直覺寫，`cloud/.venv` 的 68.8MB 整包進了 context，而且
`*.pfx` / `*.p12` 同樣只擋得到根目錄 —— 「機密掃描沒掃到東西」只是因為 repo 裡
剛好沒有憑證檔，規則其實是壞的。**加新規則一律用 `**/` 開頭**，除非是指定確切路徑。

不要用讀的相信它，要量：

```bash
docker build --no-cache --progress=plain \
  -f <(printf 'FROM alpine:3\nCOPY . /ctx\nRUN du -sh /ctx && find /ctx -name "config.ini" -o -name "*.pfx"') .
```

修好之後是 1.0MB，機密掃描乾淨。

## 測試

- `cloud/test_snapshot.py`：組 data → compute → 形狀與本機一致（`portfolio.example.json` 當 fixture）；斷言無 `Decimal`；斷言 `portfolio.py` 的 import 白名單
- `cloud/test_agent_auth.py`：權限矩陣兩個方向都要擋
- `cloud/test_import.py`：`--push` 冪等、`--push` 不刪東西、`--prune` 才刪且刪對
- `cloud/test_freshness.py`：`basis` / `agent` 的四種組合，含「心跳新但報價舊」（收盤）與「心跳舊」（關機）
- `backend/test_cloud_agent.py`：不打網路，只測「什麼時候該推、什麼時候不該推」與單槽暫存的覆蓋行為
- 既有的 `test_portfolio` / `test_auth` 要全綠

## 守住的界線

這輪不放寬任何一條：

- `cloud/requirements.txt` 不得出現 `fubon_neo` / `shioaji` / `pythonnet`
- 不新增任何下單路徑
- `config.ini` 的身分證字號、密碼、API key、憑證路徑不上雲（**含 build context** —— 見 `.dockerignore`）
- `[cloud] enabled = false` 完全維持現在的本機行為
- 券商連線只從本機發出

## 已知風險

| 風險 | 緩解 |
|---|---|
| `portfolio.py` 現在跨兩個部署目標，改壞會同時壞兩邊 | 動它就跑兩套測試；`Dockerfile` 是 COPY 不是複製貼上；import 白名單斷言 |
| 遠端看到舊報價卻不自知 | `freshness` 的三個事實 + 三條橫幅，判定由雲端不由前端猜 |
| 外幣現金用 fallback 匯率或 `1.0` 靜默算錯 | 推 `fx.source` 上雲 + 獨立橫幅 |
| 早上 08:00 前的 history 覆蓋掉前一天 | 日期一律由本機決定，雲端不得自算 |
| agent 安靜失敗數週沒人發現 | 設定頁狀態 + 連續失敗 30 分鐘的紅點 |
| SQLite 測試綠、Postgres 炸 | 不用 `ON CONFLICT`；明確 `float()` + 無 `Decimal` 斷言；第 2 步就開始部署 |
| `--prune` 刪錯東西 | 與 `--push` 分家、逐筆列印、`--check` 當前置閱讀；本機 `data/backups/` 是真正的來源 |
| build context 擴大把機密打包進去 | `.dockerignore` 先寫，且第 2 步就實際 deploy 驗證 |
| 階段 4 推送頻率打爆永豐額度 | 心跳不碰券商；報價搭便車不自己排程；15 秒下限不動 |
