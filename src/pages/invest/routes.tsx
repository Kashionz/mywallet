import { lazy } from 'react';
import type { MoreItem } from '../../components/wb/MoreMenu';
import { holdingsMenu, syncItem } from '../pageActions';
import type { ScreenProps } from '../types';
import { dividendsMenu, targetsMenu, tradesMenu } from './menus';

const HoldingsPage = lazy(() => import('./HoldingsPage'));
const MobileHoldings = lazy(() => import('../mobile/MobileHoldings'));
const TradesPage = lazy(() => import('./TradesPage'));
const MobileTrades = lazy(() => import('../mobile/MobileTrades'));
const TargetsPage = lazy(() => import('./TargetsPage'));
const MobileTargets = lazy(() => import('../mobile/MobileTargets'));
const DividendsPage = lazy(() => import('./DividendsPage'));
const MobileDividends = lazy(() => import('../mobile/MobileDividends'));
const SimulatePage = lazy(() => import('./SimulatePage'));

/** 投資群組的子分頁：持股／交易紀錄（手機「交易」）／目標配置／股息／成長模擬（手機「模擬」） */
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
      return isMobile ? (
        <MobileTrades {...props} trades={ledgers.trades} />
      ) : (
        <TradesPage {...props} trades={ledgers.trades} />
      );
    case 'targets':
      return isMobile ? <MobileTargets {...props} /> : <TargetsPage {...props} />;
    case 'dividends':
      return isMobile ? (
        <MobileDividends {...props} dividends={ledgers.dividends} rewards={ledgers.rewards} />
      ) : (
        <DividendsPage {...props} dividends={ledgers.dividends} rewards={ledgers.rewards} />
      );
    case 'simulate':
      return <SimulatePage {...props} />;
    default:
      return null;
  }
}

/** 手機 hero 右上「⋯」 */
export function investMenu(props: ScreenProps): MoreItem[] {
  switch (props.sub) {
    case 'holdings': {
      const sync = syncItem(props);
      // 全部賣出試算：桌機是 TOTAL 列展開的那一條，手機開一張唯讀的彈出（唯讀也看得到）
      const sell: MoreItem | null =
        props.snap && props.snap.stocks.length > 0
          ? { key: 'sell', label: '全部賣出試算', onSelect: () => props.open({ kind: 'sellEstimate' }) }
          : null;
      return holdingsMenu(props, [...(sell ? [sell] : []), ...(sync ? [sync] : [])]);
    }
    case 'trades':
      return tradesMenu(props.open, (props.ledgers.trades.data?.trades.length ?? 0) > 0);
    case 'targets':
      return targetsMenu(props.open, props.canEdit, props.snap?.rebalance, true);
    case 'dividends':
      return dividendsMenu(props.open, props.canEdit, true);
    default:
      return [];
  }
}
