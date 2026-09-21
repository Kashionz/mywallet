# 大筆消費紀錄設計規格

狀態：**已實作**
日期：2026-09-21
上游：`backend/trades.py`、`backend/dividends.py`、`src/hooks/useLedger.ts`

## 一、定位

這個功能是獨立的消費流水帳，用來留下買車、旅遊、醫療、3C、裝修等**較大筆、值得回顧的消費**，不是每天逐筆記餐費的預算 App。

消費紀錄只保存資料：

- 不扣現金帳戶。
- 不增加信用卡或其他負債。
- 不改持倉、淨資產、資產配置或資產走勢。
- 不與還款、換匯、股票交易互相套用。

第一版要做到：

1. 記錄消費日期、項目、分類、商家、幣別、金額與備註。
2. 可新增、編輯與刪除紀錄。
3. 顯示年度筆數、各幣別總額、最大單筆與分類分布。
4. 可依年度、分類及關鍵字篩選。
5. 本機與雲端行為一致；`cloud.enabled=true` 時 Postgres 是消費紀錄的唯一真實來源。

第一版不做：

- 任何「入帳方式」或付款來源欄位。
- 現金或負債餘額連動。
- 每月預算、超支提醒或每日小額記帳。
- 銀行／信用卡帳單匯入、OCR、收據附件。
- 分期、自動扣款、週期性支出或到期提醒。
- 回寫 `history.jsonl` 或雲端 `history_point`。

## 二、核心決策

### 1. 消費紀錄與資產資料完全解耦

新增、編輯、刪除消費時都不呼叫 `portfolio.mutate()`，也不改 `portfolio.version`。因此：

- 不需要樂觀鎖。
- 不會因為補登過去的消費改動今天的淨資產。
- 不存在刪除後是否還原現金或負債的問題。
- 消費資料可以獨立匯入、匯出與同步。

### 2. 多幣別不做隱含換算

每筆保留原始幣別與金額。年度摘要按幣別分組，例如：

```text
TWD 128,000
JPY 42,000
USD 799
```

第一版不保存匯率，也不把不同幣別加成一個台幣總額，避免報表出現無法追溯的估值。若未來確實需要跨幣別比較，再獨立加入「記錄當下換算金額」。

### 3. 分類採自由文字

`category` 使用自由文字，新增時以既有紀錄提供 datalist 建議；不新增分類資料表與分類 CRUD。預設建議可包含：居家、交通、醫療、教育、旅遊、3C、保險稅費、家庭、禮物、其他。

### 4. 可以安全編輯

因為紀錄不會連動任何餘額，所有欄位都可以直接編輯。`PUT` 只覆寫同一筆消費列，不需反轉其他資料。

## 三、資料模型

### `Expense`

```ts
interface Expense {
  id: string;        // exp-xxxxxxxx
  ts: number;        // 最後寫入時間
  date: string;      // 實際消費日 YYYY-MM-DD
  title: string;     // 必填，例如「MacBook Pro」
  category: string;  // 必填，預設「其他」
  merchant: string;  // 選填，例如「Apple 信義 A13」
  currency: string;  // 預設 TWD
  amount: number;    // 原幣金額，必須 > 0
  note: string;
}
```

設計理由：

- `title` 是買了什麼，`merchant` 是在哪裡買，兩者分開保存。
- 不存 `cashId`、`liabilityId`、付款工具或帳戶名稱。
- 不存台幣估值，跨幣別統計按幣別分組。
- `ts` 在編輯時更新；`id` 保持不變。

本機存 `backend/data/expenses.jsonl`；雲端新增 `expense` 表，索引建議為 `(user_id, date DESC)` 與 `(user_id, category)`。

## 四、不變條件

1. `amount > 0`。
2. `date` 必須是合法的 `YYYY-MM-DD`。
3. `title` 與 `category` 不可空白；`category` 空白時可正規化為「其他」。
4. `currency` 正規化為大寫，空白時使用 `TWD`。
5. 新增、編輯、刪除都只改消費流水帳，不得碰 portfolio、history 或其他流水帳。
6. 本機 JSONL 寫入使用鎖與暫存檔替換，避免半寫檔案。
7. 雲端所有查詢與寫入都必須依 `user_id` 隔離。
8. 雲端匯入依 `id` upsert；不在匯入時衍生任何資產變動。

## 五、後端分層

新增：

```text
backend/expense_logic.py  純函式：parse / normalize / summarize / filter
backend/expenses.py       expenses.jsonl 的 load / record / update / delete / replace_all
```

`expense_logic.py` 只 import 標準庫，不做檔案或 DB I/O，供本機與雲端共用。這可確保日期、幣別、金額、排序與摘要規則只有一份。

它會成為雲端容器 COPY 的共用模組，因此要同步更新：

- `cloud/Dockerfile`
- `cloud/test_snapshot.py` 的共用模組 import 白名單
- AGENTS.md 的共用模組清單與測試規則

`expenses.py` 的公開介面：

```python
load(limit=0, year=0, category="", query="")
record(payload)
update(expense_id, payload)
delete(expense_id)
replace_all(rows)  # agent pull 快取
```

## 六、API

本機與雲端維持相同形狀：

| 方法 | 路徑 | 行為 |
|---|---|---|
| GET | `/api/expenses?limit=&year=&category=&q=` | 列表、分類建議與摘要 |
| POST | `/api/expenses` | 新增一筆，回傳建立後的 Expense |
| PUT | `/api/expenses/{id}` | 編輯一筆，回傳更新後的 Expense |
| DELETE | `/api/expenses/{id}` | 刪除一筆，回 `{ ok, removed }` |

不需要 preview API，也不需要在 body 夾帶 `portfolio.version`。

`GET` 回傳形狀：

```ts
interface ExpensesResponse {
  expenses: Expense[];
  categories: string[];
  summary: {
    count: number;
    byCurrency: { currency: string; amount: number; count: number }[];
    largestByCurrency: { currency: string; expense: Expense }[];
    byCategory: {
      category: string;
      byCurrency: { currency: string; amount: number; count: number }[];
    }[];
  };
}
```

`summary` 以篩選後、套用 `limit` 前的完整資料計算。不同幣別不得直接相加或互相比大小。

## 七、本機與雲端 SoT

### `cloud.enabled=false`

本機 API 直接讀寫 `expenses.jsonl`。

### `cloud.enabled=true`

本機 API 把新增、編輯、刪除轉送到雲端，成功後更新本機快取。因為這些操作不改 portfolio，不應使用 `runtime.proxy_write()`；建議新增專用 helper：

```python
runtime.proxy_ledger_write(path, method, body, local_apply)
```

這個 helper：

1. 不加 `version`。
2. 不重抓 snapshot。
3. 雲端成功後嘗試 agent pull；pull 失敗時以雲端回傳列更新本機 `expenses.jsonl`。
4. 回傳雲端建立／更新後的 Expense。

既有 `proxy_ledger_delete()` 可沿用刪除路徑；pull 失敗時只刪本機快取列。

## 八、雲端 schema 與遷移

新增：

- `cloud/app/models.py`：`Expense`
- `cloud/app/expense_store.py`：list / record / update / delete
- `cloud/app/main.py`：session 與 agent 端點
- `cloud/app/agent_store.py`：import、export、portfolio pull 加 `expenses`
- `backend/cloud_agent.py`：pull 後 `expenses.replace_all()`
- `backend/tools/cloud_migrate.py`：push / check 加消費紀錄

雲端 `SCHEMA_VERSION` 從 5 升到 6。`REQUIRED_CLOUD_SCHEMA` 不跟到 6，因為這是新增功能，不會讓既有 portfolio 欄位被靜默丟掉；但 migration 在送 `expenses` 前必須檢查雲端 schema ≥ 6。

部署順序：

1. 先部署雲端表、store、API、agent export/import（消費流水 schema 6；自訂分類 schema 7）。
2. 再發布本機後端與前端。
3. 若已有 cloud-off 的 `expenses.jsonl`，最後執行 `cloud_migrate.py --push`。

## 九、前端體驗

### 導覽與頁面

新增獨立 `expenses` 分頁，桌面側邊欄放在「負債」之後、「目標配置」之前，名稱「消費紀錄」。

手機底部目前已有七個入口，直接加第八個會太擠。實作時將次要頁面收進「更多」入口，建議底部保留：總覽、持股、現金、負債、更多；消費、目標、交易、走勢放入更多選單。

### 消費頁

- 頂部：年度、分類、關鍵字篩選，以及「新增消費」按鈕。
- 摘要：各幣別總額、筆數、各幣別最大單筆。
- 分類分布：依目前選取的幣別顯示簡單橫條，不跨幣別相加。
- 桌面用表格，手機用既有 `CardList` primitive。
- 金額是中性資訊，不套 `--up` / `--down`。

### 新增／編輯 modal

欄位順序：

1. 日期。
2. 項目名稱。
3. 分類（datalist 顯示預設及歷史分類）。
4. 商家。
5. 幣別、金額。
6. 備註。

表單不顯示現金帳戶、信用卡、負債或任何入帳方式。

前端檔案影響：

- `src/types.ts`：`Page`、Expense types
- `src/api.ts`：expenses API
- `src/navIcons.tsx`：消費 SVG 圖示與導覽項
- `src/App.tsx`：`useLedger`、lazy page
- `src/pages/ExpensesPage.tsx`
- `src/components/ExpenseModal.tsx`、`ExpenseTable.tsx`
- `src/pages/types.ts`、`src/components/ModalHost.tsx`
- `src/components/shell/BottomTabBar.tsx`：更多入口

## 十、測試

### 純邏輯／本機

- 日期、項目、分類、幣別與正數金額驗證。
- 新增、完整欄位編輯、刪除與排序。
- 年度、分類、關鍵字篩選。
- 各幣別總額、最大單筆與分類摘要正確。
- 不同幣別不相加。
- 任一操作後 portfolio 與 history 檔案都完全不變。
- `replace_all` 是整份替換且不產生其他副作用。

### 雲端

- session 與 agent 認證、跨使用者隔離。
- 新增、編輯、刪除不改 `portfolio.version`。
- agent import 依 id upsert；pull 包含完整 expenses。
- schemaVersion=7 出現在所有 agent 端點；分類設定會隨 agent pull 同步。

### 前端

- 新增與編輯送出正確欄位，不出現付款來源欄位。
- 年度／分類／關鍵字篩選可組合使用。
- 多幣別摘要分開顯示。
- 刪除後只移除該列。
- 桌面表格與手機卡片皆可讀；「更多」導覽可到消費頁。

最低驗證指令：

```bat
npm run typecheck
npm test
cd backend && python -m unittest test_expense_logic test_expenses test_cloud_agent test_cloud_proxy -v
cd backend && python tools/verify_endpoints.py
cd cloud && .venv/Scripts/python -m unittest test_expenses test_import test_snapshot -v
./scripts/check-build-context.sh
```

## 十一、建議實作切分

1. `feat(expenses): 新增消費純邏輯與本機 JSONL 流水帳`
2. `feat(cloud): 新增消費資料表與雲端 CRUD`
3. `feat(cloud): 同步與遷移支援消費紀錄`
4. `feat(ui): 新增消費頁與記錄表單`
5. `refactor(ui): 手機次要分頁收進更多導覽`
6. `docs: 補充消費紀錄使用方式與開發規則`

每個 commit 都要維持可測；雲端必須先部署 schema 7，再讓 `cloud.enabled=true` 的桌面版管理自訂消費分類。

## 後續增補：分類管理

- 預設提供 19 種適合大筆消費的分類。
- 使用者可新增或刪除分類選項；刪除不改寫任何既有消費列。
- 本機分類存在 `expense_categories.json`，雲端存在獨立的 `expense_category_config` 表。
- 備註欄使用與整體 UI 一致的圓角、focus ring、柔和底色與字數提示。

## 十二、驗收標準

1. 可新增日期、項目、分類、商家、幣別、金額與備註。
2. 可編輯完整欄位且維持同一筆 id；可刪除紀錄。
3. 新增、編輯、刪除前後的現金、負債、持倉、淨資產、version 與 history 完全不變。
4. 年度、分類與關鍵字篩選正確，各幣別摘要不混算。
5. 本機 cloud-off、cloud-on、遠端瀏覽器三條路徑結果一致。
