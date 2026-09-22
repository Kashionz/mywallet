import { lazy } from 'react';
import type { MoreItem } from '../../components/wb/MoreMenu';
import { holdingsMenu, syncItem } from '../pageActions';
import type { ScreenProps } from '../types';

const HoldingsPage = lazy(() => import('./HoldingsPage'));
const MobileHoldings = lazy(() => import('../mobile/MobileHoldings'));
const StocksPage = lazy(() => import('../StocksPage'));
const TargetsPage = lazy(() => import('../TargetsPage'));
const TradesPage = lazy(() => import('../TradesPage'));

/** 投資群組的子分頁：持股／交易紀錄（手機「交易」）／目標配置／股息 */
export default function InvestScreen(props: ScreenProps) {
  const { sub, isMobile, ledgers } = props;
  switch (sub) {
    case 'holdings':
      return isMobile ? (
        <MobileHoldings {...props} sort={props.holdSort} />
      ) : (
        <HoldingsPage {...props} sort={props.holdSort} onSort={props.onHoldSort} />
      );
    case 'trades':
      return <TradesPage {...props} trades={ledgers.trades} />;
    case 'targets':
      return <TargetsPage {...props} />;
    case 'dividends':
      return <StocksPage {...props} dividends={ledgers.dividends} rewards={ledgers.rewards} section="dividends" />;
    default:
      return null;
  }
}

/** 手機 hero 右上「⋯」 */
export function investMenu(props: ScreenProps): MoreItem[] {
  if (props.sub === 'holdings') {
    const sync = syncItem(props);
    return holdingsMenu(props, sync ? [sync] : []);
  }
  return [];
}
