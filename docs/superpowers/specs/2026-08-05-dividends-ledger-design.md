# 已領股息流水帳

狀態：實作完成  
日期：2026-08-05

## 目標

1. 每次配息**記一筆**（日期、股票、實領金額、台幣現金帳戶）。
2. 寫入時：`stock.dividends += 實領`、`cash.amount += 實領`（必選台幣帳戶）。
3. 不用自己重算「累積已領股利」總額。
4. 刪除只刪流水，**不還原**現金與累計（與 trades / repayments 一致）。
5. 不可編輯；要改就刪掉重記。

## 資料

```ts
interface Dividend {
  id: string;           // div-xxxxxxxx
  ts: number;
  date: string;         // YYYY-MM-DD
  stockId: string;
  symbol: string;
  name: string;         // 記錄當下快照
  cashId: string;       // 必填，台幣帳戶
  cashInstitution: string;
  amount: number;       // 實領入帳
  note: string;
}
```

本機：`backend/data/dividends.jsonl`  
雲端：`dividend` 表；agent pull 一併帶回。

## 架構

| 檔 | 職責 |
|---|---|
| `dividend_logic.py` | 純函式 parse / preview / apply / summarize |
| `dividends.py` | JSONL + portfolio.mutate；cloud proxy |
| `cloud/app/dividend_store.py` | Postgres 適配 |
| 前端 | 持股頁「記一筆股息」＋列表 |

既有編輯持股的「累積已領股利」保留，供校正／遷移。
