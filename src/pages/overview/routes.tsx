import { lazy } from 'react';
import type { MoreItem } from '../../components/wb/MoreMenu';
import HistoryChart from '../../components/HistoryChart';
import OverviewPage from '../OverviewPage';
import type { ScreenProps } from '../types';
import { pendingScreen } from '../pendingScreen';

const AiInsightsPanel = lazy(() => import('../../components/AiInsightsPanel'));
const StocksPage = lazy(() => import('../StocksPage'));
const TargetsPage = lazy(() => import('../TargetsPage'));

/**
 * 總覽群組的子分頁。桌機：全部／淨值走勢／持股／目標偏離／現金流／AI 健檢；
 * 手機：今天／結構／走勢／AI。
 */
export default function OverviewScreen(props: ScreenProps) {
  const { sub, snap, ledgers } = props;
  switch (sub) {
    case 'all':
    case 'today':
    case 'structure':
      return (
        <OverviewPage
          {...props}
          historyRevision={props.historyRevision}
          mode={props.donutMode}
          onMode={props.onDonutMode}
        />
      );
    case 'trend':
      return <HistoryChart revision={props.historyRevision} />;
    case 'holdings':
      return <StocksPage {...props} dividends={ledgers.dividends} rewards={ledgers.rewards} section="holdings" />;
    case 'drift':
      return <TargetsPage {...props} />;
    case 'cashflow':
      return pendingScreen('現金流');
    case 'ai':
      return snap ? <AiInsightsPanel snap={snap} /> : null;
    default:
      return null;
  }
}

/** 手機 hero 右上「⋯」：設計稿沒畫、但這個子分頁需要的既有入口 */
export function overviewMenu(_props: ScreenProps): MoreItem[] {
  return [];
}
