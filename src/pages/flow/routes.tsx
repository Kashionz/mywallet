import { lazy } from 'react';
import type { MoreItem } from '../../components/wb/MoreMenu';
import type { ScreenProps } from '../types';

const LedgerPage = lazy(() => import('./LedgerPage'));
const FixedPage = lazy(() => import('./FixedPage'));
const CategoriesPage = lazy(() => import('./CategoriesPage'));
const CashflowPage = lazy(() => import('./CashflowPage'));

/** 收支群組的子分頁：流水／固定收支／分類／現金流（只有桌機：手機只看資產） */
export default function FlowScreen(props: ScreenProps) {
  const { sub, ledgers, flow } = props;
  const flowLedgers = {
    expenses: ledgers.expenses,
    incomes: ledgers.incomes,
    recurringExpenses: ledgers.recurringExpenses,
    repayments: ledgers.repayments,
  };
  switch (sub) {
    case 'ledger':
      return <LedgerPage {...props} flow={flow} ledgers={flowLedgers} />;
    case 'recurring':
      return <FixedPage {...props} ledgers={flowLedgers} />;
    case 'categories':
      return <CategoriesPage {...props} flow={flow} ledgers={flowLedgers} />;
    case 'cashflow':
      return <CashflowPage {...props} flow={flow} ledgers={flowLedgers} />;
    default:
      return null;
  }
}

/** 手機沒有收支群組，頁首的「⋯」不會用到這裡 */
export function flowMenu(_props: ScreenProps): MoreItem[] {
  return [];
}
