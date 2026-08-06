# 股息待領佇列與一鍵領取

狀態：已實作（本機 + 雲端 schema 5；上線順序：先 deploy 雲端再更新桌面）  
日期：2026-08-06

## 目標

把「記一筆股息」改成遊戲領獎勵的心智：

1. **先建立待領**：知道會領多少、哪一檔 → 進佇列（不動現金）。
2. **再點領取**：只選入帳的台幣帳戶 → 全額入帳、累加該檔已領股利、寫流水、清掉待領。
3. 丟棄待領只刪佇列；已入帳流水刪除仍不還原現金／累計（與 trades / repayments 一致）。

不做：部分領取、改領取金額／日期、券商自動生待領、編輯待領、粒子特效。

## 背景

既有流程（`DividendModal`）一次填日期、股票、金額、帳戶。使用者要的是：

- 配息「進口袋」前可以先掛著；
- 入帳當下只決定**分到哪個帳戶**。

既有 `Dividend` 流水與 `dividend_logic.apply` 語意正確，**入帳公式不重寫**；多一層待領佇列即可。

## 資料模型

### 待領 `DividendReward`（新）

```ts
interface DividendReward {
  id: string;      // dvr-xxxxxxxx
  ts: number;      // 建立時間（unix 秒）
  stockId: string;
  symbol: string;  // 建立時快照
  name: string;    // 建立時快照
  amount: number;  // > 0，台幣
  note: string;    // 可空
}
```

| 存放 | 路徑／表 |
|---|---|
| 本機 | `backend/data/dividend_rewards.jsonl`（`MYWALLET_DATA_DIR` 下同名） |
| 雲端 | 表 `dividend_reward`（與 `dividend` 分開） |

### 已入帳 `Dividend`（既有，不變）

```ts
interface Dividend {
  id: string;           // div-xxxxxxxx
  ts: number;
  date: string;         // YYYY-MM-DD
  stockId: string;
  symbol: string;
  name: string;
  cashId: string;
  cashInstitution: string;
  amount: number;
  note: string;
}
```

### 兩種東西不要混

| | 待領 `DividendReward` | 已入帳 `Dividend` |
|---|---|---|
| 動現金 / `stock.dividends` | **否** | 建立當下已加過 |
| 刪除 | 只從佇列移除 | 只刪流水，**不還原** |
| 編輯 | 不可；丟棄重加 | 不可；刪掉重記 |

## 不變條件

1. **建立待領**：股票必須找得到、`amount > 0`；不寫 `portfolio`、不 bump `version`。
2. **領取**：`date = 今天`、`amount = 待領全額`、必選台幣 `cashId` → 既有 `dividend_logic.apply_to_data` → append `Dividend` → 從佇列移除該 id。同一 `portfolio.mutate`（本機）／同一 DB transaction（雲端）內改持倉；流水與佇列在 mutate 成功後更新（與現有 `dividends.record` 一致，JSONL 無真 transaction）。
3. **丟棄待領**：只刪佇列；不動現金與累計。
4. **待領不可編輯**。
5. **直接記帳** `POST /api/dividends` 後端保留（相容／工具）；**UI 主路徑不再暴露**。

## 架構

| 檔 | 職責 |
|---|---|
| `dividend_logic.py` | 擴充：待領 parse／validate；claim 仍走 `apply_to_data` |
| `dividend_rewards.py`（新） | 本機 JSONL：list／create／discard／claim；`cloud.enabled` 時 proxy |
| `cloud/app/reward_store.py`（新） | Postgres 適配；claim 同 transaction |
| `dividends.py` / `dividend_store.py` | 已入帳語意不變 |
| 前端 | 待領區 + 新增／領取 modal；已入帳表保留 |

`portfolio.py` **不 import** 股息／待領模組（依賴單向，容器共用模組白名單不變）。

## API

本機與雲端路徑同形。

| 方法 | 路徑 | 行為 | version |
|---|---|---|---|
| `GET` | `/api/dividend-rewards` | 待領列表（新→舊） | 不 bump |
| `POST` | `/api/dividend-rewards` | body：`{ stockId \| symbol, amount, note? }` → `{ reward }` | 不 bump |
| `DELETE` | `/api/dividend-rewards/{id}` | 丟棄 | 不 bump |
| `POST` | `/api/dividend-rewards/{id}/claim` | body：`{ cashId, version }` → 完整 snapshot（可含 `dividendResult`） | **+1** |

既有：

- `GET/POST/DELETE /api/dividends`、`POST /api/dividends/preview` — 保留。

### Claim 本機順序

```
1. 讀 reward by id；沒有 → 400
2. portfolio.mutate → apply_to_data({
     stockId, amount: reward.amount, cashId,
     date: today, note: reward.note
   })
3. append Dividend 到 dividends.jsonl
4. 從 dividend_rewards.jsonl 移除 id
5. 回傳 snapshot
```

mutate 失敗則不寫流水、不刪待領。

### 雲端 proxy

- create／discard：不改 version；成功後前端 reload 待領列表（或等 agent pull）。
- claim：`proxy_write`（帶 version、對齊本地快取、回 snapshot）。
- agent pull：payload 加 `dividendRewards[]`；缺欄位當 `[]`（舊雲端相容）。本機 `replace_all` 寫入 JSONL 快取。
- migrate `--push`：待領依 id upsert；**不** re-apply 入帳。`--check` 比對筆數。

### 錯誤（一行人話）

找不到待領／找不到股票／找不到帳戶／非台幣／金額 ≤ 0；409 與其他寫入相同提示。

## 前端

### 主路徑

持股頁「已領股息」**上方**「待領股息」區：

- 空狀態：還沒有待領；配息進來時按＋新增。
- 卡：股票名／代號 · 金額（醒目）· 備註；`[領取]` `[丟棄]`。
- 右上／表頭：`＋ 新增待領`（取代「＋ 記一筆股息」主按鈕）。

**領取 modal**（極簡）：標題含股票名、大字金額、台幣帳戶下拉（可顯示餘額前後）、`[取消][領取]`。日期固定今天、金額固定全額、不開放改。

**新增待領 modal**：股票、金額、備註；不選帳戶、不填日期。

**丟棄**：`ConfirmDialog` 說明只從佇列移除、不動現金。

### 狀態

```ts
// Pending 聯集新增
| { kind: 'dividendReward'; stockId?: string }
| { kind: 'dividendClaim'; rewardId: string }
```

- `ModalHost` 掛新增／領取 modal。
- 待領列表：`useLedger` 或同等小 hook；claim 成功 `apply(snapshot)` + reload 已入帳 + reload 待領。
- 成功 notice：`已領取 xxx 元 → 帳戶名稱`。
- 金額樣式可用 accent／字重；**不用** `--up` / `--down`。
- `canEdit === false`：只讀。
- 雲端尚無端點：待領當空；已入帳照舊。

### 不做（前端）

多選批次領取、拖曳分配、獨立分頁、音效。

## Schema 與部署

| 項目 | 值 |
|---|---|
| `SCHEMA_VERSION` | **5**（表 `dividend_reward` + session／agent 相關端點） |
| `REQUIRED_CLOUD_SCHEMA` | **不跟**——沒有會安靜掉既有欄位的變更 |

上線順序：先部署雲端 schema 5 → 再更新桌面版。既有 `dividends.jsonl` 無需轉換。

## 測試

| 範圍 | 內容 |
|---|---|
| `test_dividend_logic.py` | 待領 parse；既有 apply 回歸 |
| `test_dividend_rewards.py`（新） | create／list；claim 加現金＋dividends＋流水＋清佇列；discard 不動 portfolio；錯誤路徑 |
| 雲端 reward 測試 | create／discard 不 bump version；claim 同 transaction、version+1、409 |
| `verify_endpoints.py` | rewards CRUD + claim |
| agent pull | 含 `dividendRewards`；缺則 `[]` |
| 前端 | `npm run typecheck`；手動走一輪新增→領取→丟棄 |

## 明確不在範圍

- 券商／除息資料自動產生待領
- 部分領取、編輯待領、改領取日
- 直接記帳 UI 入口（API 保留）
- 改變 `stock.dividends` 語意或同步匯入股利行為

## 實作順序建議

1. `dividend_logic` 待領 validate + 本機 `dividend_rewards` + 測試  
2. router／proxy／claim 接線  
3. 雲端 model／store／端點／agent pull／migrate；`SCHEMA_VERSION = 5`  
4. 前端待領區 + modal；拿掉主路徑「記一筆股息」  
5. typecheck + 後端／雲端測試 + verify_endpoints  
