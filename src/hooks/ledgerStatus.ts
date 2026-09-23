import type { LedgerId } from '../nav';
import type { Ledger } from './useLedger';

/**
 * 「幾本流水帳合起來算一個數字」時的載入狀態。純函式。
 *
 * 規則（null ≠ 0）：**任何一本還沒有資料 —— 不管是還在讀、還是讀失敗 ——
 * 合起來的數字就是未知**，畫面顯示「—」。讀到的那幾本照樣可以列出來，但
 * 少一本的合計是錯的數字，而且錯得看不出來。
 */

type Status = Pick<Ledger<unknown>, 'data' | 'error'>;

/**
 * 每本帳在畫面上的名字（錯誤訊息「支出流水、固定收入讀取失敗：…」用）。
 * App 傳給 `useLedger` 的也是這一份，兩邊不會各寫各的。
 */
export const LEDGER_LABELS: Readonly<Record<LedgerId, string>> = {
  trades: '交易紀錄',
  expenses: '支出流水',
  incomes: '固定收入',
  recurringExpenses: '固定支出',
  fx: '換匯紀錄',
  repayments: '還款紀錄',
  dividends: '股息紀錄',
  rewards: '待領股息',
};

/** 每一本都有資料了（讀取中或讀取失敗都不算） */
export const ledgersReady = (ledgers: readonly Pick<Status, 'data'>[]): boolean =>
  ledgers.every((l) => l.data !== null && l.data !== undefined);

/**
 * 資料還沒有時的那一行字。有一本帳讀取失敗就說失敗 —— 那本帳不會自己回來，
 * 一直顯示「讀取中…」等於在騙人。錯誤內容由 LedgerNotices 講；沒有通知列的
 * 畫面（手機分類、總覽現金流）用 `detail` 把錯誤本身帶出來。
 */
export function pendingText(ledgers: readonly Pick<Ledger<unknown>, 'error'>[], detail = false): string {
  const error = ledgers.find((l) => l.error)?.error;
  if (!error) return '讀取中…';
  return detail ? `讀取失敗：${error}` : '讀取失敗，見上方訊息。';
}

/**
 * 幾本帳的讀取錯誤合成一行：同一個訊息只講一次，並說是哪幾本帳
 * （「交易紀錄、換匯紀錄讀取失敗：…」）。訊息本身已經寫了帳名（例如 404
 * 那句「交易紀錄 API 不存在…」）就不再重複。沒有錯誤 → 空字串。
 */
export function ledgerErrors(named: readonly { label: string; ledger: Pick<Ledger<unknown>, 'error'> }[]): string {
  const byMessage = new Map<string, string[]>();
  for (const { label, ledger } of named) {
    if (!ledger.error) continue;
    const labels = byMessage.get(ledger.error) ?? [];
    labels.push(label);
    byMessage.set(ledger.error, labels);
  }
  return [...byMessage.entries()]
    .map(([message, labels]) =>
      labels.every((l) => message.includes(l)) ? message : `${labels.join('、')}讀取失敗：${message}`,
    )
    .join('；');
}
