import { lazy } from 'react';
import type { MoreItem } from '../../components/wb/MoreMenu';
import type { ScreenProps } from '../types';
import { mobileFlowMenu } from './actions';

const LedgerPage = lazy(() => import('./LedgerPage'));
const FixedPage = lazy(() => import('./FixedPage'));
const MobileFlowLedger = lazy(() => import('../mobile/MobileFlowLedger'));
const MobileFlowRecurring = lazy(() => import('../mobile/MobileFlowRecurring'));
const MobileFlowCategories = lazy(() => import('../mobile/MobileFlowCategories'));
const CashflowCards = lazy(() => import('../overview/parts/CashflowCards'));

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
      return <MobileFlowCategories {...props} flow={flow} />;
    case 'cashflow':
      return (
        <div className="wb-page flow-cashflow">
          <CashflowCards
            flow={flow}
            books={[ledgers.expenses, ledgers.incomes, ledgers.recurringExpenses, ledgers.repayments]}
            now={new Date()}
          />
        </div>
      );
    default:
      return null;
  }
}

/** 手機 hero 右上「⋯」 */
export function flowMenu(props: ScreenProps): MoreItem[] {
  return mobileFlowMenu(props, props.sub);
}
