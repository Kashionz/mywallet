import LedgerNotices from '../../../components/wb/LedgerNotices';
import { LEDGER_LABELS } from '../../../hooks/ledgerStatus';
import type { Ledgers } from '../../types';

type FlowBook = 'expenses' | 'incomes' | 'recurringExpenses' | 'repayments';

interface Props {
  /** 這張卡用到的幾本收支帳（鍵就是帳名，錯誤訊息靠它講是哪一本） */
  ledgers: Partial<Pick<Ledgers, FlowBook>>;
}

const ORDER: readonly FlowBook[] = ['expenses', 'incomes', 'recurringExpenses', 'repayments'];

/**
 * 收支卡片的提示與讀取錯誤（記完一筆、刪掉一列、略過一期之後的那一行字）。
 * 同一張卡會用到好幾本帳：提示各自講，錯誤合成一行並標出帳名（`LedgerNotices`）。
 */
export default function FlowNotices({ ledgers }: Props) {
  const books = ORDER.flatMap((id) => {
    const ledger = ledgers[id];
    return ledger ? [{ label: LEDGER_LABELS[id], ledger }] : [];
  });
  return <LedgerNotices books={books} />;
}
