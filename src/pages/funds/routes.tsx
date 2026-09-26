import { lazy } from 'react';
import type { MoreItem } from '../../components/wb/MoreMenu';
import { accountsMenu } from '../pageActions';
import type { ScreenProps } from '../types';
import { liabilitiesMenu } from './LiabilitiesParts';

const AccountsPage = lazy(() => import('./AccountsPage'));
const MobileAccounts = lazy(() => import('../mobile/MobileAccounts'));
const LiabilitiesPage = lazy(() => import('./LiabilitiesPage'));
const MobileLiabilities = lazy(() => import('../mobile/MobileLiabilities'));
const RepaymentsPage = lazy(() => import('./RepaymentsPage'));

/** 資金群組的子分頁：帳戶／負債／還款紀錄（還款紀錄只有桌機；手機在負債頁下半） */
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
      return isMobile ? (
        <MobileLiabilities {...props} repayments={ledgers.repayments} />
      ) : (
        <LiabilitiesPage {...props} repayments={ledgers.repayments} />
      );
    case 'repayments':
      // 手機清單沒有這一頁（normalizeView 會帶到負債）；保險起見手機一樣給負債頁
      return isMobile ? (
        <MobileLiabilities {...props} repayments={ledgers.repayments} />
      ) : (
        <RepaymentsPage {...props} repayments={ledgers.repayments} />
      );
    default:
      return null;
  }
}

/** 手機 hero 右上「⋯」 */
export function fundsMenu(props: ScreenProps): MoreItem[] {
  if (props.sub === 'accounts') {
    const account = props.snap?.cash.find((c) => c.id === props.cashId) ?? null;
    // 手機帳戶頁沒有「同步帳戶」鈕，放在選單
    return accountsMenu(props, account, { withSync: true });
  }
  if (props.sub === 'liabilities') {
    // 手機沒有主鈕，「新增還款」排第一，「同步負債」也放這裡
    return liabilitiesMenu(props, new Date(), { withPay: true, withSync: true });
  }
  return [];
}
