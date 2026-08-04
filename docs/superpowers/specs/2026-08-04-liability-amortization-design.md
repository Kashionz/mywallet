# 負債本息攤還：年利率 ↔ 月付互推

狀態：實作完成
日期：2026-08-04
上游：`docs/superpowers/specs/2026-08-04-liabilities-design.md`

## 一、目標與非目標

### 目標

1. 負債新增可選欄位 **剩餘期數（月）** `termMonths`。
2. 有餘額與期數時，表單上 **年利率與月付金依本息平均攤還互推**。
3. 最後編輯的欄位驅動另一端；改餘額／期數時依上次驅動方向重算。
4. 算出的值寫進欄位並存檔；列表顯示期數。

### 非目標

- 不做總利息、還清日曆、攤還表。
- 不自動改餘額、不自動扣款。
- 後端**不算**利率／月付（只存使用者／表單送出的值）。
- 不強制信用卡或貸款一定填期數；`termMonths = 0` 時不互推。

## 二、資料模型

```ts
interface Liability {
  // ...既有欄位
  /** 剩餘期數（月）。0 = 未填，不互推 */
  termMonths: number;
}
```

| 層 | 改動 |
|---|---|
| 本機 JSON | `normalize_liability` 讀寫 `termMonths`（整數，clamp 0–600） |
| `compute()` 輸出 | 負債列帶出 `termMonths` |
| 雲端 `liability` 表 | 欄位 `term_months` INTEGER NOT NULL DEFAULT 0 |
| 既有 DB | `create_all` 後 `_ensure_liability_term_months` ALTER 補欄 |
| agent / write / snapshot / export | 讀寫對齊 camelCase `termMonths` |
| 前端 `types.ts` / 表單 / 表格 | 同上 |

`rate` / `monthlyPayment` 語意不變：仍可為 0（未填）；`due_status` 仍只拿 `monthlyPayment` 當貸款待繳預填。

## 三、公式

標準本息平均攤還。\(P\)＝餘額，\(n\)＝期數（月），年利率 % 為 \(R\)，月利率 \(r = R/100/12\)：

**月付**（已知 \(P,n,R\)）：

- \(R = 0\)：\(P / n\)
- 否則：\(P \cdot r (1+r)^n / ((1+r)^n - 1)\)

**年利率**（已知 \(P,n,\) 月付 \(M\)）：

- 若 \(M \cdot n < P\)（連零利率都還不完）：無解
- 若 \(M \cdot n = P\)：\(R = 0\)
- 否則對 \(R\) 做二分搜尋（合理上界如 1000%），使算出的月付等於 \(M\)

純函式放在前端 `src/loanMath.ts`；表單即時呼叫。

## 四、表單行為

狀態 `driver: 'rate' | 'payment' | null`。

| 使用者編輯 | 行為 |
|---|---|
| 年利率 | `driver = rate`；若 \(P>0,n>0\) 重算月付並填入 |
| 月付 | `driver = payment`；若 \(P>0,n>0\) 重算年利率；無解則提示、不覆蓋年利率 |
| 餘額或期數 | 若 `driver===rate`（或 null 且年利率有值）重算月付；若 `driver===payment`（或 null 且僅月付有值）重算年利率 |
| 清空驅動欄 | 不強制清空另一端 |

顯示格式：年利率約 2–3 位小數；月付與金額欄一致（去尾多餘 0 或固定合理精度）。

提示文案（小字）：需餘額與期數才互推；無解時 notice。

## 五、列表

`LiabilityTable` 增「期數」欄：`termMonths > 0` 顯示 `N 期`，否則 `—`。

## 六、測試

- `backend/test_portfolio.py`：`normalize_liability` 預設 `termMonths=0`、clamp；`compute` 輸出帶欄位
- 雲端：既有 liabilities 測試不炸；可補一筆 create 帶 `termMonths`
- 前端：`npm run typecheck`；`loanMath` 以手動／小型 node 斷言驗證一組已知 PMT 數字

## 七、決策摘要

| 議題 | 決定 |
|---|---|
| 公式 | 本息平均攤還 |
| 期數 | 存檔 `termMonths`，0–600 |
| 互推 UX | 最後編輯驅動 |
| 計算位置 | 僅前端表單 |
| 列表 | 顯示期數 |
