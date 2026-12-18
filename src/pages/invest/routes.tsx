import { lazy } from 'react';
import type { MoreItem } from '../../components/wb/MoreMenu';
import { holdingsMenu, syncItem } from '../pageActions';
import type { ScreenProps } from '../types';

const HoldingsPage = lazy(() => import('./HoldingsPage'));
const MobileHoldings = lazy(() => import('../mobile/MobileHoldings'));
const TradesPage = lazy(() => import('./TradesPage'));
const AllocationPage = lazy(() => import('./AllocationPage'));
const SimulatePage = lazy(() => import('./SimulatePage'));

/** 投資群組的子分頁：持股／交易／配置／模擬。手機只有持股 */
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
    case 'allocation':
      return <AllocationPage {...props} />;
    case 'simulate':
      return <SimulatePage {...props} />;
    default:
      return null;
  }
}

/** 手機頁首的「⋯」 */
export function investMenu(props: ScreenProps): MoreItem[] {
  if (props.sub !== 'holdings') return [];
  const sync = syncItem(props);
  // 全部賣出試算：桌機是 TOTAL 列展開的那一條，手機開一張唯讀的彈出（唯讀也看得到）
  const sell: MoreItem | null =
    props.snap && props.snap.stocks.length > 0
      ? { key: 'sell', label: '全部賣出試算', onSelect: () => props.open({ kind: 'sellEstimate' }) }
      : null;
  return holdingsMenu(props, [...(sell ? [sell] : []), ...(sync ? [sync] : [])]);
}
