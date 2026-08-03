# 雲端交易紀錄 + 持倉唯一真實來源（SoT）

狀態：**實作完成（待部署驗證）**  
日期：2026-08-03  
上游：`docs/cloud-sync-design.md`、`docs/cloud-stage-2-4-plan.md`、本機 `backend/trades.py`

## 一、目標與非目標

### 目標

1. 遠端瀏覽器（Google session）可**完整記帳**：記買進／賣出、列表、試算、刪除紀錄；賣出指定 lot、費稅規則與本機一致。
2. 記帳會**同步扣加持倉**（stock / lot），不是只寫流水帳。
3. **Postgres 為持倉與交易的唯一真實來源**；本機在 `cloud.enabled=true` 時降級為客戶端 + 離線快取。
4. 閉環完整：本機記帳、雲端記帳、本機持股／現金／目標 CRUD、券商 **sync apply** 全部寫入雲端（樂觀鎖），避免本機 agent 整包覆蓋把雲端改動蓋掉。

### 非目標（本輪不做）

- 不下單（雲端與本機皆然；UI 用「記錄」用語）。
- 遠端觸發券商同步的**指令佇列**（設計文件階段 6）。
- 多使用者、離線雙寫合併、自動 409 合併。
- 把券商 SDK／憑證放上雲。

### 決策摘要（腦力激盪結論）

| 問題 | 決定 |
|------|------|
| 雲端要什麼 | 完整記帳（非只讀同步） |
| 誰是 SoT | 雲端 Postgres |
| 第一版範圍 | 交易 + 持股／現金／目標／sync apply 皆寫雲端（交易完整閉環） |
| 路徑 | A：雲端 SoT + 本機變客戶端；`cloud.enabled=false` 完全本機 |

---

## 二、架構

```
遠端瀏覽器 ──session──▶ 雲端 FastAPI + Postgres  ◀──agent token── 本機 App
                              │ 唯一真實來源              │
                              │ stock / lot / cash        │ 行情、券商 sync 計算仍在本機
                              │ trade / portfolio.version │ 寫入：先打雲端再更新本地快取
                              │ market_state（報價）      │ portfolio.json / trades.jsonl = 快取
```

| 節點 | 負責 | 不負責 |
|------|------|--------|
| 雲端 | 持倉／交易 SoT、樂觀鎖、session 認證、用共用 `portfolio.compute` + agent 報價重算 snapshot | 下單、券商 SDK／憑證 |
| 本機（`cloud.enabled=true`） | 券商連線、行情、sync **plan** 計算；所有改持倉寫入**先走雲端 API**；本地 JSON 當快取 | 單方面用本機 portfolio 整包覆蓋雲端 stock/lot/cash |
| 本機（`cloud.enabled=false`） | 完全現況（JSON 本機 SoT） | — |

### 交易三條不變條件（與本機 `trades.py` 相同）

1. **`lot.cost` 存純成交價**，手續費不進成本（與券商 `avgCost`、sync 比對一致）。
2. **賣出一定指定 lot**；整檔只有一批可自動帶入，否則拒絕猜測。
3. **刪除紀錄不還原持倉**。

---

## 三、資料模型

### 新增表 `trade`

欄位對齊本機 `trades.jsonl` 一筆（API 層 camelCase，DB snake_case）：

| 欄位 | 型別／說明 |
|------|------------|
| `id` | text PK，沿用 `trd-…` |
| `user_id` | FK → `app_user` |
| `ts` | timestamptz，寫入時間 |
| `date` | date，交易日；**由客戶端／本機傳入，雲端不用 `date.today()` 猜** |
| `side` | `buy` / `sell` |
| `symbol`, `name` | text |
| `shares`, `price`, `amount`, `fee`, `tax`, `net` | numeric |
| `broker`, `note` | text，預設 `''` |
| `stock_id`, `lot_id` | text；記錄當下指向，之後 lot 可能被收合，**僅稽核** |
| `cost_basis`, `realized` | numeric nullable；賣出當下記住，之後不重算 |

建議索引：`(user_id, date DESC)`、`(user_id, symbol)`。

### `portfolio.version`

- 任何改 **stock / lot / cash / targets** 的寫入，以及會改持倉的 **`POST /api/trades`**，皆在同一 transaction 內 `version += 1`。
- **`DELETE /api/trades` 不改持倉、不 bump version**。

### 既有表

`stock` / `lot` / `cash_account` / `portfolio` / `history_point` / `market_state` 語意不變；agent 對持倉的寫入職責改變（見第六節）。

---

## 四、API

### 交易（session 認證；形狀對齊本機）

| 方法 | 路徑 | 行為 |
|------|------|------|
| GET | `/api/trades?limit=&symbol=` | 列表 + summary |
| POST | `/api/trades/preview` | 純試算，不寫庫；費率取雲端已知設定（見下） |
| POST | `/api/trades` | body 含交易欄位 + **`version`**；同一 transaction：寫 trade、改 lot/stock、bump version；回完整 snapshot + `tradeResult` |
| DELETE | `/api/trades/{id}` | 只刪列；不存在 → 404 |

### 持倉寫入（本輪一併做，閉環需要）

| 範圍 | 行為 |
|------|------|
| stocks / cash / targets CRUD | 語意對齊本機 `main.py`；皆帶 `version`；成功回 snapshot（或至少新 `version` + 資料，前端可重抓） |
| 衝突 | **409**，`detail` 可讀：「資料已被另一台裝置更新，請重新整理」 |
| sync apply | 本機算 plan；套用改為呼叫雲端寫入（專用 payload 或多次 CRUD 包在一 transaction 的 apply 端點）；失敗／409 不改本地快取 |

### 樂觀鎖約定

```http
POST /api/trades
{ "version": 42, "side": "buy", ... }

→ 200 { …snapshot, "version": 43, "tradeResult": { ... } }
→ 409 { "detail": "資料已被另一台裝置更新，請重新整理" }
```

前端與本機代理：**不自動合併**，提示重抓後再操作。

### 費率來源

- Preview／record 的 `fee_discount` / `min_fee` 以雲端可取得的設定為準（例如 `market_state.envelope.fees`，或後續若有使用者設定表）。
- **禁止**在瀏覽器複製 0.1425% 公式。

### Agent 相關（資料面）

| 現況 | 改成 |
|------|------|
| `POST /api/agent/state` 可整包覆寫 stock/lot | **停止**用 state 覆寫持倉；只更新 `market_state`（quotes + envelope + heartbeat） |
| 無 pull | 新增 **`GET /api/agent/portfolio`**（持倉 + version + trades）供本機刷新快取 |
| `POST /api/agent/import` | 保留首次／救災；常態不是整包蓋；可擴充 trades **只插入 trade 列** |

---

## 五、業務邏輯分層

```
純函式 apply_trade(holdings_dict, body, fee_params)
  → { holdings', trade_row, lotClosed, stockRemoved, lostDividends }
       ▲                         ▲
       │                         │
  本機 adapter              雲端 adapter
  (讀寫 JSON 快取；         (讀寫 Postgres transaction
   cloud on 時改打 API)      + version 檢查)
```

- **費用**：共用已在容器內的 `fees.py`。
- **記帳規則**：抽**純函式**模組（不碰檔案、不碰 DB、不 import 券商），本機與雲端共用，避免兩套「賣出指定 lot」規則。
- 雲端**不**把依賴 JSON 路徑的整份 `trades.py` 原樣 COPY 進容器當 SoT 實作；容器可 COPY 純函式模組 + 既有 `portfolio.py` / `fees.py` / `brokers.py`。
- `portfolio.py` **仍不 import** trades（`cloud/test_snapshot` import 白名單精神維持）。
- `cloud.enabled=false` 時本機可繼續走現有 JSONL 路徑（內部改呼叫同一純函式亦可，行為不變）。

---

## 六、本機 Agent 與寫入路徑

### `cloud.enabled = true`

**讀**

1. 啟動與定時：`GET /api/agent/portfolio` → 寫入 `portfolio.json` / `trades.jsonl` 快取。
2. UI 可仍打本機 FastAPI（含行情）；持倉內容以快取／雲端回傳為準。
3. 雲端連不上：快取**唯讀**，橫幅提示；行情照常（券商直連）。

**寫（雲端先成功，再改本地快取）**

| 動作 | 流程 |
|------|------|
| 記／刪交易 | 本機 API → HTTP 雲端同名端點（帶 version）→ 成功後刷新快取 |
| 持股／現金／目標 | 同上 |
| sync apply | 本機 `build_plan` 不變；apply 走雲端；成功後再刷新快取 |

**Agent 仍推**

- `POST /api/agent/state`：僅 `market_state`
- `POST /api/agent/history`：淨值點（日期仍由本機決定）

**Agent 不再做**

- 用本機 portfolio 整包 upsert 覆蓋雲端 `stock` / `lot` / `cash`

### `cloud.enabled = false`

完全現況：無 pull／無寫入代理；JSON 本機 SoT。

### 舊 agent 相容

- 若舊版本機仍送「含 holdings 的 state」：雲端**忽略或拒絕覆寫持倉**，只更新 market_state，避免部署空窗把雲端交易結果蓋掉。

---

## 七、前端與 capabilities

| | 雲端瀏覽器 | 本機 cloud on | 本機 cloud off |
|--|------------|---------------|----------------|
| `capabilities.edit` | `true` | `true` | `true` |
| `capabilities.brokerActions` | `false` | `true` | `true` |
| 交易分頁 | 顯示，可記／刪 | 顯示 | 顯示 |
| 持股編輯 | 開 | 開（經雲端） | 開（本機檔） |
| 券商同步 UI | 仍藏（無指令佇列前） | 開 | 開 |

- **撤銷**暫時的「雲端 `hidePages: ['trades']`」行為。
- 所有寫入帶 `version`；統一 409 提示。
- 文案：記錄 ≠ 下單；刪除確認寫明不還原持倉。

---

## 八、遷移

1. 持倉：既有 migrate／import 流程。
2. **trades.jsonl → `trade` 表**：依 `id` 幂等插入；**只寫 trade 列，不重跑 `record()`**，避免對已遷移持倉 double-apply。
3. 建議上線順序：
   1. Deploy 雲端（表、API、state 不再蓋持倉）
   2. 更新本機 agent／寫入代理
   3. 跑一次 trades 匯入（若尚未在 import 內）
4. `cloud.enabled` 預設維持可關；切 SoT 前應完成持倉已在雲端且 version 有意義。

---

## 九、測試

| 層級 | 內容 |
|------|------|
| 純函式 | 買進成本不含費、賣出指定 lot、賣光 lot、整檔移除與 `lostDividends`、刪除不還原、歧義 lot 拒絕 |
| 雲端 API | session 才能寫；version 衝突 409；preview 不寫庫；DELETE 不 bump version |
| agent | state 不改 stock 列；`GET /api/agent/portfolio` 形狀；舊 payload 不蓋持倉 |
| 共用模組 | 進容器的檔案通過 import 白名單；改 `portfolio`/`fees`/`brokers`／記帳純函式要跑本機 + 雲端測試 |
| 前端 | 可手動：雲端記一筆 → 本機 pull 後持倉一致；兩邊 version 衝突出現 409 |

---

## 十、風險與防線

| 風險 | 防線 |
|------|------|
| 舊 agent 整包蓋持倉 | 雲端忽略 state 內 holdings 覆寫；本機新版停送 |
| 遷移重複套用交易改持倉 | 遷移只插 trade，不呼叫 record |
| 兩端同時寫 | version + 409，不自動合併 |
| 本機離線以為寫成功 | 雲端失敗則 API 失敗，不快取當成功 |
| 費率兩套 | 只在後端／純函式 + 雲端 fees 來源計算 |
| sync 半套用 | 409／失敗不寫本地快取；雲端單一 transaction |

---

## 十一、建議實作切分

1. **抽出共用記帳純函式**；本機 `trades.py` 改接；既有 `test_trades` 綠燈。
2. **雲端 `trade` 表 + trades API**（list／preview／record／delete）+ version。
3. **雲端持股／現金／目標寫入 API**（+ 可選 sync apply 批次端點）。
4. **Agent**：state 只更新 market_state；`GET /api/agent/portfolio`；本機寫入代理。
5. **前端**：version／409；恢復雲端 trades UI；`capabilities.edit=true`。
6. **遷移 trades**、整合測試、deploy 與本機設定說明。

每步應可獨立驗證；步 4 完成前，雲端記帳與本機 agent 舊推送不得並存於「會蓋持倉」狀態（靠步 2–3 的服務端忽略 holdings 覆寫先上線）。

---

## 十二、與既有文件的關係

- 實質推進 `cloud-sync-design.md` **階段 5**（寫入 + 樂觀鎖），並補上設計當時尚未存在的 **交易紀錄**。
- **不做**階段 6 指令佇列；遠端 `brokerActions` 仍為 false。
- 階段 2–4 的「遠端唯讀」「agent 推持倉」敘述在本功能上線後需以本文件為準修正（實作時同步改 CLAUDE.md／README 相關段）。

---

## 十三、成功標準

1. 僅開瀏覽器登入雲端：可記一筆買／賣，snapshot 持倉與交易列表正確；刪除紀錄後持倉不變。
2. 本機 `cloud.enabled=true`：同一筆在本機列表可見（pull 後）；本機再記帳寫上雲且 version 遞增。
3. 本機 sync apply 或手動改持股後，雲端持倉一致，且**不會**無聲蓋掉僅存在於雲端的 trade 列。
4. 兩端搶寫出現 409 與可理解提示。
5. `cloud.enabled=false` 時行為與上線前本機版一致。
