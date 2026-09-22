# 固定支出功能設計規格

狀態：核准實作

## 1. 目標

在既有「收支流水」加入房租、保險、訂閱等每月固定支出規則。系統依規則產生待確認項目；使用者確認支付後，該筆才成為流水明細。

## 2. 核心不變條件

- 固定支出是獨立流水帳，不扣除現金、不建立負債，也不改變淨資產或 `portfolio.version`。
- 規則只描述未來應付款項；已處理月份保存名稱、分類、幣別與金額快照，後續修改規則不得回寫歷史。
- 同一固定支出規則、同一月份只能有一筆處理紀錄。
- 刪除處理紀錄後，該月份重新出現在待確認清單。
- 每月日期超過當月天數時，以當月最後一天為到期日。

## 3. 資料模型

### 3.1 固定支出規則 `RecurringExpense`

- `id`, `ts`
- `name`, `category`, `merchant`
- `currency`, `expectedAmount`
- `dayOfMonth`, `startMonth`, `endMonth`
- `active`, `note`

### 3.2 固定支出處理紀錄 `ExpenseOccurrence`

- `id`, `ts`, `recurringExpenseId`, `period`
- `status`: `paid` 或 `skipped`
- `paidDate`, `amount`
- `itemName`, `category`, `merchant`, `currency`, `note`

## 4. API

- `GET /api/recurring-expenses`
- `POST /api/recurring-expenses`
- `PUT /api/recurring-expenses/{id}`
- `POST /api/recurring-expenses/{id}/archive`
- `POST /api/recurring-expenses/{id}/periods/{period}/pay`
- `POST /api/recurring-expenses/{id}/periods/{period}/skip`
- `PUT /api/expense-occurrences/{id}`
- `DELETE /api/expense-occurrences/{id}`

本機與雲端必須提供相同語意；雲端 schema 提升一版，agent export／pull 與遷移工具需包含規則及處理紀錄。

## 5. 介面

- 原「固定收入」工作區改名為「固定收支」，以鍵盤可操作的分段控制切換「固定收入／固定支出」。
- 每次只顯示一種類型的待確認與規則，避免頁面垂直膨脹。
- 固定支出待確認項目顯示到期狀態、名稱、分類、預期金額，以及「確認支付／略過」操作。
- 「新增固定支出」表單預設適合房租：支出名稱、分類、收款對象、幣別、預期金額、每月付款日、開始／結束月份與備註。
- 確認支付時可修正實際日期、金額、收款對象及備註。
- 已支付紀錄以支出列進入既有流水；略過紀錄顯示「略過／本期未入帳」，金額留空。
- 桌面、窄版與手機版沿用現有設計 token、44px 觸控目標與文字狀態提示，不只依賴顏色。

## 6. 不在本次範圍

- 不自動扣款或調整現金帳戶。
- 不建立週、季、年或自訂週期；本次僅支援每月。
- 不提供預算、帳單通知推播或自動產生負債。

## 7. 驗收條件

- 可新增房租規則，並在有效月份看到待確認項目。
- 確認支付後待確認消失，流水出現支出；現金與資產版本不變。
- 同月份不可重複支付或略過。
- 可編輯、停用規則；歷史流水不隨規則修改。
- 可編輯或刪除支付紀錄；刪除後月份重新待確認。
- 本機與雲端 API、同步資料形狀一致。
- 前端 typecheck、build、相關前後端測試通過，並完成桌面與手機視覺檢查。
