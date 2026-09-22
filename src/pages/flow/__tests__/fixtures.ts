import { vi } from 'vitest';
import { designData } from '../../../../e2e/fixtures/design-data';
import type { Ledger } from '../../../hooks/useLedger';
import { flowRows } from '../../../selectors/cashflow';
import type {
  ExpensesResponse,
  IncomesResponse,
  RecurringExpensesResponse,
  RepaymentsResponse,
} from '../../../types';

/** 測試時間：跟 e2e 一樣是設計稿的「今天」 */
export const NOW = new Date('2026-09-22T12:00:00+08:00');

export function ledger<T>(data: T | null, over: Partial<Ledger<T>> = {}): Ledger<T> {
  return {
    data,
    error: '',
    notice: '',
    setNotice: vi.fn(),
    reload: vi.fn().mockResolvedValue(undefined),
    ...over,
  };
}

/** 設計稿資料集（README 畫面 12／13）的四本收支帳 */
export function designLedgers(over: {
  expenses?: ExpensesResponse | null;
  incomes?: IncomesResponse | null;
  recurringExpenses?: RecurringExpensesResponse | null;
  repayments?: RepaymentsResponse | null;
} = {}) {
  return {
    expenses: ledger<ExpensesResponse>(over.expenses === undefined ? designData.expenses! : over.expenses),
    incomes: ledger<IncomesResponse>(over.incomes === undefined ? designData.incomes! : over.incomes),
    recurringExpenses: ledger<RecurringExpensesResponse>(
      over.recurringExpenses === undefined ? designData.recurringExpenses! : over.recurringExpenses,
    ),
    repayments: ledger<RepaymentsResponse>(over.repayments === undefined ? designData.repayments! : over.repayments),
  };
}

export const designFlow = () =>
  flowRows(
    {
      expenses: designData.expenses,
      incomes: designData.incomes,
      recurringExpenses: designData.recurringExpenses,
      repayments: designData.repayments,
    },
    designData.snapshot.fx.rates,
  );

export function pageProps(over: Record<string, unknown> = {}) {
  return {
    snap: designData.snapshot,
    canEdit: true,
    canBroker: true,
    canRemoteSync: false,
    apply: vi.fn(),
    open: vi.fn(),
    ask: vi.fn(),
    handleConflict: vi.fn().mockResolvedValue(false),
    goto: vi.fn(),
    ...over,
  };
}
