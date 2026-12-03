import { lazy } from 'react';
import type { MoreItem } from '../../components/wb/MoreMenu';
import type { ScreenProps } from '../types';
import { mobileFlowMenu } from './actions';

const LedgerPage = lazy(() => import('./LedgerPage'));
const FixedPage = lazy(() => import('./FixedPage'));
const MobileFlowLedger = lazy(() => import('../mobile/MobileFlowLedger'));
const MobileFlowRecurring = lazy(() => import('../mobile/MobileFlowRecurring'));
const CategoriesPage = lazy(() => import('./CategoriesPage'));
const CashflowPage = lazy(() => import('./CashflowPage'));
const MobileFlowCategories = lazy(() => import('../mobile/MobileFlowCategories'));
const MobileFlowCashflow = lazy(() => import('../mobile/MobileFlowCashflow'));

/** 收支群組的子分頁：流水／固定收支／分類／現金流（桌機手機同一份） */
export default function FlowScreen(props: ScreenProps) {
  const { sub, isMobile, ledgers, flow } = props;
  const flowLedgers = {
    expenses: ledgers.expenses,
    incomes: ledgers.incomes,
    recurringExpenses: ledgers.recurringExpenses,
    repayments: ledgers.repayments,
  };
  switch (sub) {
    case 'ledger':
      return isMobile ? (
        <MobileFlowLedger {...props} flow={flow} ledgers={flowLedgers} />
      ) : (
        <LedgerPage {...props} flow={flow} ledgers={flowLedgers} />
      );
    case 'recurring':
      return isMobile ? (
        <MobileFlowRecurring {...props} ledgers={flowLedgers} />
      ) : (
        <FixedPage {...props} ledgers={flowLedgers} />
      );
    case 'categories':
      return isMobile ? (
        <MobileFlowCategories {...props} flow={flow} ledgers={flowLedgers} />
      ) : (
        <CategoriesPage {...props} flow={flow} ledgers={flowLedgers} />
      );
    case 'cashflow':
      return isMobile ? (
        <MobileFlowCashflow {...props} flow={flow} ledgers={flowLedgers} />
      ) : (
        <CashflowPage {...props} flow={flow} ledgers={flowLedgers} />
      );
    default:
      return null;
  }
}

/** 手機 hero 右上「⋯」 */
export function flowMenu(props: ScreenProps): MoreItem[] {
  return mobileFlowMenu(props, props.sub);
}
