import type { Ledger } from '../../../hooks/useLedger';

/**
 * 資料還沒有時的那一行字。有一本帳讀取失敗就說失敗 —— 那本帳不會自己回來，
 * 一直顯示「讀取中…」等於在騙人。錯誤內容由 FlowNotices 講；沒有通知列的
 * 畫面（手機分類）用 `detail` 把錯誤本身帶出來。
 */
export function pendingText(ledgers: readonly Pick<Ledger<unknown>, 'error'>[], detail = false): string {
  const error = ledgers.find((l) => l.error)?.error;
  if (!error) return '讀取中…';
  return detail ? `讀取失敗：${error}` : '讀取失敗，見上方訊息。';
}
