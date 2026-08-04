# 負債（貸款／信用卡）與還款紀錄

狀態：**實作完成**（本機 + 雲端程式與測試；雲端服務仍待部署上線驗證）
日期：2026-08-04
上游：`docs/superpowers/specs/2026-08-03-cloud-trades-sot-design.md`、本機 `backend/fx_logic.py` / `backend/fx_transfers.py`、`cloud/app/fx_store.py`
計畫：`docs/superpowers/plans/2026-08-04-liabilities.md`

## 一、目標與非目標

### 目標

1. 記錄貸款與信用卡的**未償餘額**，總覽看得到「淨資產 = 總資產 − 負債」。
2. 記錄**還款流水帳**（含繳卡費），一筆還款同時扣指定現金帳戶、減負債餘額。
3. 每個負債可指定**扣款帳戶**與**每月繳款日**；繳款日過了而本期尚未記帳時，畫面主動提示「待繳」並預填金額。
4. 本機與雲端行為一致；`cloud.enabled = true` 時 Postgres 是負債與還款的唯一真實來源，遠端瀏覽器也能編輯。

### 非目標（本輪不做）

- **不動資產走勢圖。** `history.jsonl` 與雲端 `history_point` 都不加負債欄位。雲端 `create_all` 不會 ALTER 既有表，加欄位得手動對 Postgres 下 DDL；而且既有歷史點永遠是 null，畫出來的「淨資產線」在舊區間等於總資產，是假的。淨資產只呈現即時值。
- **不做自動扣款。** 待繳只是畫面上的一列，一定要人按確認才寫入。
- **不做每筆刷卡消費記帳。** 信用卡餘額由使用者收到帳單時自己更新，這個 App 不是日常記帳工具。
- **不做攤還試算表。** 利率與月付金只顯示，不推算還清月份或總利息。
- **不做隱含換匯。** 扣款帳戶幣別必須等於負債幣別。

### 決策摘要（腦力激盪結論）

| 議題 | 決定 |
|---|---|
| 負債怎麼進總計 | `total` 不變（仍是股票 + 現金），另加 `totals.liabilities` 與 `totals.netWorth` |
| 信用卡怎麼建模 | 與貸款共用同一個資料型別（`kind: card / loan`），餘額手動維護 |
| 還款拆本金／利息 | 利息欄位**選填**，留空即全額扣本金 |
| 版面 | 新增「負債」分頁，排在「現金帳戶」之後 |
| 雲端範圍 | 一次做到雲端：Postgres 新表 + 遠端可編 |
| 走勢圖 | 這輪不動 |
| 負債欄位 | 基本欄位 + 年利率、月付金、繳款日、指定扣款帳戶 |
| 到期扣款 | 到期跳「待繳」，按確認才扣 |
| 補期 | 只列最近一期，旁邊標「已過 N 期未記」 |

## 二、架構

三層切法照 `fx_logic` / `fx_transfers` / `fx_store` 的既有慣例：

```
backend/liability_logic.py   純函式，無 I/O          ──COPY──▶ 容器 /srv/shared/
backend/liabilities.py       本機 JSONL 適配器 / 雲端 proxy
cloud/app/liability_store.py Postgres 適配器
```

`liability_logic.py` 是**第六個**跨兩個部署目標共用的檔案（前五個是 `portfolio.py` / `fees.py` / `brokers.py` / `trade_logic.py` / `fx_logic.py`，見 `cloud/Dockerfile:55`）。兩處硬性連動：

- `cloud/Dockerfile:55` 的 COPY 清單要加 `backend/liability_logic.py`。
- `cloud/test_snapshot.py` 的 import 白名單（`ALLOWED` 集合與其下逐檔檢查的迴圈）要加 `liability_logic`。

漏了任何一處，本機測試全綠，錯誤在部署那一刻才出現。

### 四條不變條件

1. **`principal = amount − interest`。** `interest` 不可為負、不可大於 `amount`。只有 `principal` 減負債餘額，`amount` 全額扣現金 —— 利息是純支出，不是還本。
2. **現金與負債在同一次寫入內改動。** 本機是同一次 `portfolio.mutate()`，雲端是同一個 DB transaction。不能出現扣了現金卻沒減負債的中間狀態。
3. **刪除還款紀錄不還原現金與負債。** 與 `trades` / `fx_transfers` 相同，理由也相同：紀錄寫下之後餘額可能已被手動改過、負債可能已刪除，「反向套用」不是失敗就是安靜地寫錯數字。UI 確認框有義務把這件事講出來。
4. **扣款帳戶幣別必須等於負債幣別。** 而且在**設定負債的 `cashId` 時**就先擋下，不要等到按下確認扣款才失敗。要跨幣別就先去換匯紀錄記一筆，否則等於在兩個地方各有一套匯率。

## 三、資料模型

### `Liability`

```ts
interface Liability {
  id: string;              // lia-xxxxxxxx
  kind: 'card' | 'loan';
  institution: string;     // 「國泰 CUBE 卡」/「房貸」
  currency: string;        // 預設 TWD
  balance: number;         // 未償餘額，正數
  rate: number;            // 年利率 %，0 = 未填
  monthlyPayment: number;  // 月付金，0 = 未填
  dueDay: number;          // 每月繳款日 1–31，0 = 不追蹤到期
  cashId: string;          // 指定扣款帳戶，空 = 每次自己選
  note: string;
}
```

住在 `portfolio.json` 的 `liabilities` 陣列，與 `cash` 平行；雲端是 `liability` 表。

`rate` / `monthlyPayment` 只顯示，不參與任何自動計算 —— 唯一的用途是 `due_status()` 拿 `monthlyPayment` 當貸款待繳的預填金額。

### `Repayment`

```ts
interface Repayment {
  id: string;              // rep-xxxxxxxx
  ts: number;
  date: string;            // YYYY-MM-DD
  liabilityId: string;
  liabilityName: string;   // 記錄當下的名稱快照
  cashId: string;          // 實際扣款帳戶（預設帶入負債的 cashId，仍可改）；空 = 不動現金
  cashInstitution: string; // 同上，名稱快照
  currency: string;
  amount: number;          // 實付總額，扣現金
  interest: number;        // 其中利息，選填，預設 0
  principal: number;       // amount − interest，只有這部分減負債
  note: string;
}
```

本機存 `backend/data/repayments.jsonl`；雲端是 `repayment` 表。

`liabilityName` / `cashInstitution` 是**記錄當下的快照**，跟 `Trade.name` 同樣的理由：負債或現金帳戶刪掉之後，這筆紀錄仍然讀得懂。

### 雲端新表

`cloud/app/models.py` 新增 `Liability` 與 `Repayment` 兩個 model，欄位對齊上面（API camelCase、資料表 snake_case，照 `Trade` / `FxTransfer` 的慣例）。兩張都是**新表**，`db.create_all()` 會自動建，不需要手動 ALTER。

`Repayment.liability_id` / `cash_id` 只是記錄當下的指向，**不是 FK** —— 負債刪掉時還款紀錄還要在。

日期一律由客戶端／本機傳入，雲端不用 `date.today()` 猜（容器是 UTC，與 `HistoryPoint.date` 同一個坑）。

## 四、待繳判定

`liability_logic.due_status(liability, repayments, today)`，**純函式，不寫任何資料**。

| 輸出 | 規則 |
|---|---|
| `dueDate` | 最近一個**已過**的繳款日。`dueDay` 超過該月天數時 clamp 到月底（31 號遇 2 月 → 28/29 號） |
| `paid` | 該負債最近一筆還款紀錄的日期 **>** 上一期繳款日 → 本期算已繳（提前繳也認得） |
| `suggested` | 貸款 = `monthlyPayment`；卡片 = `balance`。為 0 就留空讓使用者填 |
| `overduePeriods` | 從最近一筆還款之後、到今天為止已過的繳款日數 − 1。沒有任何還款紀錄時為 0（無從得知） |

`dueDay = 0` 的負債不參與判定，回傳 `{ tracked: false }`。

`paid` 刻意用「上一期繳款日之後有沒有紀錄」判斷，而不是比對金額 —— 實付金額本來就常常跟月付金不同（多還、少還、卡費變動），拿金額當條件只會產生假的未繳提示。

**待繳為什麼不自動寫入：** 待繳是純計算，本機與遠端瀏覽器各自算各自的，兩邊看到的結果一致，而且不會有「兩邊都自動扣一次」的重複寫入問題。按下確認之後走的是**跟手動記帳完全同一條**寫入路徑，沒有第二條分支要維護。

`overduePeriods` 只標示、不自動補記：卡費每月金額不同，補記舊期的金額系統猜不出來；使用者要補就自己記一筆並改日期。

## 五、`compute()` 的改動

`backend/portfolio.py`（共用檔案，改它要跑本機與雲端兩套測試）：

- `load()` 加 `data.setdefault("liabilities", [])`
- 新增 `normalize_liability(payload, existing_id)`
- `compute()` **只新增輸出，不改既有數字**：

| 新欄位 | 內容 |
|---|---|
| `liabilities[]` | 每筆含 `twdValue`（外幣用既有 `rates` 換算）與 `due` 區塊 |
| `totals.liabilities` | 負債台幣總額 |
| `totals.netWorth` | `total − liabilities` |

`total`、`allocation`、`holdingAllocation`、`brokerAllocation`、`cashByCurrency`、`rebalance` **一律不動**。目標配置仍然只在資產之間分配 —— 貸款不該讓「台股佔比」失真，也不該讓 rebalance 建議去追一個被負債壓低的分母。

## 六、API

本機與雲端**同一形狀**，前端不分岔：

```
GET    /api/liabilities        → { liabilities[], repayments[], summary }
POST   /api/liabilities                            → snapshot
PUT    /api/liabilities/{id}                       → snapshot
DELETE /api/liabilities/{id}                       → snapshot
POST   /api/repayments/preview                     → 試算，不寫入
POST   /api/repayments                             → { snapshot, repayment }
PUT    /api/repayments/{id}                        → 反轉舊影響再套用新的
DELETE /api/repayments/{id}                        → 只刪紀錄
```

- 寫入一律帶 `version` 樂觀鎖，409 提示使用者重新整理 —— 與 `trades` / `fx` 相同。
- `DELETE /api/liabilities/{id}` **保留**該負債既有的還款紀錄（靠 `liabilityName` 快照仍讀得懂），與刪股票不刪交易紀錄一致。
- 還款可編輯（`PUT`）：反轉舊紀錄對現金與負債的影響，再套用新的，與 `fx_logic.replace_transfer()` 同一個做法。

## 七、本機與雲端的連動

| 方向 | 行為 |
|---|---|
| 本機寫入（`cloud.enabled=false`） | `liabilities.py` 走 `portfolio.mutate()` + 追加 `repayments.jsonl` |
| 本機寫入（`enabled=true`） | proxy 到雲端，成功後刷新本地快取，照 `trades.py` / `fx_transfers.py` |
| Agent 拉取 | `GET /api/agent/portfolio` 回傳 liabilities + repayments |
| 遠端瀏覽器 | session 可新增／編輯負債與還款，寫入必帶 `version` |
| 遷移 | `tools/cloud_migrate.py --push` 帶上負債與還款；`--prune` 不動還款（與 trades 一致） |

**`cloud_agent.py` 的必改處：** `_apply_remote_portfolio()`（約 `backend/cloud_agent.py:263-272`）目前用 `stocks` / `cash` / `targets` **重建整份** `portfolio.json`。不把 `liabilities` 加進去的話，每次雲端拉取都會把負債清光。還款則走 `liabilities.replace_all()`，與 `trades.replace_all()` / `fx_transfers.replace_all()` 並列。

**`cloud/app/snapshot.py` 的必改處：** `load_data()` 要帶出 liabilities，`compute()` 才算得出 `netWorth`。

## 八、前端

新分頁 `liabilities`，側邊欄排在「現金帳戶」之後、「目標配置」之前，badge 顯示負債筆數。`prefs.ts` 的分頁列舉要一併加。

版面由上而下：

1. **待繳提示列**（有待繳才顯示）—— 每列一個負債，顯示 `dueDate`、預填金額、`overduePeriods > 0` 時標「已過 N 期未記」，按鈕開預填好的還款對話框。
2. **負債帳戶表**（`LiabilityTable`）—— 名稱、種類、餘額、台幣值、利率、月付、繳款日、扣款帳戶。
3. **還款紀錄面板**（`RepaymentTable`）—— 日期、負債、扣款帳戶、實付、其中利息、減本金、備註；可編輯、可刪除。

`SummaryCards` 在 `totals.liabilities > 0` 時多一張「淨資產」卡；為 0 時不顯示，不打擾沒有負債的狀態。

新元件：`LiabilityTable.tsx` / `LiabilityModal.tsx` / `RepaymentTable.tsx` / `RepaymentModal.tsx`。

**顏色：負債用中性色，不套 `--up` / `--down`。** 那兩個是台股漲紅跌綠慣例，不是「好／壞」的通用語意，拿來標負債會讓讀數據的人誤判（見 CLAUDE.md 規則五）。

其他照既有慣例：Radix sub-path import、inline SVG 圖示、格式化一律走 `format.ts`、費用與金額試算走後端 `/api/repayments/preview` 不在前端複製公式。

`types.ts` 加 `Liability` / `Repayment` / `DueStatus`，`Snapshot` 加 `liabilities`、`totals.liabilities`、`totals.netWorth`。

## 九、測試

| 範圍 | 檔案 | 重點 |
|---|---|---|
| 純函式 | `backend/test_liability_logic.py` **新** | 利息拆分、`interest > amount` 報錯、餘額不足、幣別不符、`due_status` 邊界（31 號遇小月 clamp、提前繳、`overduePeriods`、`dueDay=0`）、編輯反轉 |
| 本機適配器 | `backend/test_liabilities.py` **新** | JSONL 讀寫、與 `portfolio.mutate()` 的連動、刪除不還原、刪負債保留紀錄 |
| proxy | `backend/test_cloud_proxy.py` | 加負債與還款的 proxy 案例 |
| 共用計算 | `backend/test_portfolio.py` | `netWorth`、`total` 未被改動 |
| 雲端 | `cloud/test_liabilities.py` **新** | CRUD、還款寫入、409 樂觀鎖、待繳計算 |
| 雲端邊界 | `cloud/test_snapshot.py` | import 白名單加 `liability_logic`；snapshot 含 liabilities |
| 前端 | — | `npm run typecheck` |

指令：

```bat
cd backend && python -m unittest test_portfolio test_trades test_trade_logic test_cloud_agent test_cloud_proxy test_fx_transfers test_liability_logic test_liabilities -v
cd cloud   && .venv/Scripts/python -m unittest test_auth test_agent_auth test_snapshot test_import test_trades test_writes test_liabilities -v
npm run typecheck
```

## 十、風險與防線

| 風險 | 防線 |
|---|---|
| 雲端拉取清光負債 | `cloud_agent._apply_remote_portfolio()` 加 `liabilities`；`test_cloud_agent.py` 加斷言 |
| 共用檔案漏加進容器 | `Dockerfile` COPY 清單 + `cloud/test_snapshot.py` 白名單，兩處都要改，白名單測試會擋 |
| 扣了現金沒減負債 | 同一次 `mutate()` / transaction；測試明確覆蓋失敗路徑不留半套 |
| 誤以為待繳會自動扣 | 待繳列的按鈕文案用「記一筆還款」不用「扣款」；確認框寫明會扣哪個帳戶多少錢 |
| 誤以為刪紀錄會還原 | 確認框明文寫「現金餘額與負債餘額不會跟著還原」，與 `fx` 現行文案一致 |
| 負債改變 rebalance 建議 | `compute()` 的 `_rebalance()` 完全不碰；`test_portfolio.py` 斷言有負債時 rebalance 輸出不變 |

## 十一、建議實作切分

1. `liability_logic.py` + 測試（純函式，可獨立完成）
2. `portfolio.py` 的 `normalize_liability` / `compute` 輸出 + 測試
3. `liabilities.py` 本機適配器 + 端點 + 測試（`cloud.enabled=false` 下完整可用）
4. 前端分頁、元件、待繳列（此時本機已能端到端驗證）
5. 雲端 models / `liability_store` / 端點 + 測試
6. `cloud_agent` 拉取、`liabilities.py` 的 proxy 分支、`cloud_migrate --push`
7. `Dockerfile` COPY 與 `test_snapshot` 白名單（第 5 步就要一起改，避免忘記）

## 十二、成功標準

- `cloud.enabled=false`：新增一張卡與一筆房貸，記一筆還款，現金與負債同時變動，總覽出現淨資產卡。
- `cloud.enabled=true`：同樣的操作透過雲端完成；agent 拉取後本機 `portfolio.json` 的 `liabilities` 與雲端一致，且**不會被清空**。
- 設定繳款日為昨天且本期未記帳時，負債分頁出現待繳列，金額已預填；按下確認後待繳消失、紀錄出現。
- 兩套 Python 測試與 `npm run typecheck` 全綠。
