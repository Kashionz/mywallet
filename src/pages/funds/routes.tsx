import { lazy } from 'react';
import type { MoreItem } from '../../components/wb/MoreMenu';
import { accountsMenu } from '../pageActions';
import type { ScreenProps } from '../types';

const AccountsPage = lazy(() => import('./AccountsPage'));
const MobileAccounts = lazy(() => import('../mobile/MobileAccounts'));
const LiabilitiesPage = lazy(() => import('../LiabilitiesPage'));

/** 資金群組的子分頁：帳戶／負債 */
export default function FundsScreen(props: ScreenProps) {
  const { sub, isMobile, ledgers, cashId } = props;
  const accountLedgers = {
    trades: ledgers.trades,
    dividends: ledgers.dividends,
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
      return (
        <LiabilitiesPage
          {...props}
          repayments={ledgers.repayments}
          reloadSnapshot={props.reloadSnapshot}
          onError={props.onError}
        />
      );
    default:
      return null;
  }
}

/** 手機 hero 右上「⋯」 */
export function fundsMenu(props: ScreenProps): MoreItem[] {
  if (props.sub === 'accounts') {
    const account = props.snap?.cash.find((c) => c.id === props.cashId) ?? null;
    return accountsMenu(props, account);
  }
  return [];
}
