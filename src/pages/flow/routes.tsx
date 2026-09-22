import { lazy } from 'react';
import type { MoreItem } from '../../components/wb/MoreMenu';
import type { ScreenProps } from '../types';
import { pendingScreen } from '../pendingScreen';

const IncomesPage = lazy(() => import('../IncomesPage'));

/** 收支群組的子分頁：流水／固定收支（手機「固定」）／分類（只有手機） */
export default function FlowScreen(props: ScreenProps) {
  const { sub, ledgers } = props;
  switch (sub) {
    case 'ledger':
    case 'recurring':
      return (
        <IncomesPage
          {...props}
          incomes={ledgers.incomes}
          expenses={ledgers.expenses}
          recurringExpenses={ledgers.recurringExpenses}
          section={sub}
        />
      );
    case 'categories':
      return pendingScreen('分類');
    default:
      return null;
  }
}

/** 手機 hero 右上「⋯」 */
export function flowMenu(_props: ScreenProps): MoreItem[] {
  return [];
}
