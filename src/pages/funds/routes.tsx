import { lazy } from 'react';
import type { MoreItem } from '../../components/wb/MoreMenu';
import { accountsMenu } from '../pageActions';
import type { ScreenProps } from '../types';
import { liabilitiesMenu } from './LiabilitiesParts';

const AccountsPage = lazy(() => import('./AccountsPage'));
const MobileAccounts = lazy(() => import('../mobile/MobileAccounts'));
const LiabilitiesPage = lazy(() => import('./LiabilitiesPage'));

/** 帳戶群組的子分頁：帳戶與同步（清單＋明細）／負債與還款。手機只有一頁，負債接在帳戶下面 */
export default function FundsScreen(props: ScreenProps) {
  const { sub, isMobile, ledgers, cashId } = props;
  const accountLedgers = {
    trades: ledgers.trades,
    repayments: ledgers.repayments,
    fx: ledgers.fx,
  };
  switch (sub) {
    case 'accounts':
      return isMobile ? (
        <MobileAccounts {...props} {...accountLedgers} cashId={cashId} onSelect={props.onCashId} />
      ) : (
        <AccountsPage {...props} {...accountLedgers} cashId={cashId} />
      );
    case 'liabilities':
      return <LiabilitiesPage {...props} repayments={ledgers.repayments} />;
    default:
      return null;
  }
}

/**
 * 手機頁首的「⋯」：帳戶頁也放了負債，兩邊的動作都在這裡（頁面上沒有按鈕）。
 * 刪除這個帳戶是危險動作，排最後。
 */
export function fundsMenu(props: ScreenProps): MoreItem[] {
  const account = props.snap?.cash.find((c) => c.id === props.cashId) ?? props.snap?.cash[0] ?? null;
  const items = [
    ...accountsMenu(props, account, { withSync: true }),
    ...liabilitiesMenu(props, new Date(), { withPay: true, withSync: true }).map((i) => ({ ...i, key: `lia-${i.key}` })),
  ];
  return [...items.filter((i) => !i.danger), ...items.filter((i) => i.danger)];
}
