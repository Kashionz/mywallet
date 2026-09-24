import { lazy, Suspense } from 'react';
import { useBrokerLabel } from '../../brokers';
import HoldingsTable from '../../components/HoldingsTable';
import TargetsSplit from '../../components/wb/TargetsSplit';
import { monthFlow } from '../../selectors/cashflow';
import { isoMonth } from '../../selectors/dates';
import { holdingViews, sortHoldings } from '../../selectors/holdings';
import type { Snapshot } from '../../types';
import type { ScreenProps } from '../types';
import { overviewActions } from './actions';
import OverviewHero from './OverviewHero';
import CashflowCards from './parts/CashflowCards';
import TrendChart from './TrendChart';
import { useTrend } from './useTrend';

const AiInsightsPanel = lazy(() => import('../../components/AiInsightsPanel'));

/**
 * 總覽（桌機）：每個子分頁都是同一個 hero ＋ 下面換內容。
 * 全部＝走勢卡 ＋ 持股卡；淨值走勢＝全高走勢圖；持股＝全高 8 欄表；
 * 目標偏離＝目標條 ＋ 再平衡建議；現金流＝本月收支 ＋ 分類佔比；AI 健檢。
 */
export default function DesktopOverview(props: ScreenProps) {
  const { snap, sub, flow } = props;
  const trend = useTrend({
    historyRevision: props.historyRevision,
    history90: props.history90,
    trend90: props.trend90,
    enabled: Boolean(snap),
  });
  if (!snap) return null;

  const now = new Date();
  const month = flow ? monthFlow(flow, isoMonth(now)) : null;

  return (
    <div className="wb-page ov-page">
      <OverviewHero
        snap={snap}
        month={month}
        series={trend.series}
        seriesRange={trend.seriesRange}
        menu={overviewActions(props, now)}
      />
      {sub === 'all' && (
        <>
          <TrendChart variant="card" trend={trend} />
          <OverviewHoldings {...props} snap={snap} variant="overview" />
        </>
      )}
      {sub === 'trend' && <TrendChart variant="full" trend={trend} />}
      {sub === 'holdings' && <OverviewHoldings {...props} snap={snap} variant="overviewFull" />}
      {sub === 'drift' && (
        <TargetsSplit
          rebalance={snap.rebalance}
          title="目標偏離"
          onEditTargets={props.canEdit ? () => props.open({ kind: 'targets' }) : undefined}
        />
      )}
      {sub === 'cashflow' && (
        <CashflowCards
          flow={flow}
          books={[props.ledgers.expenses, props.ledgers.incomes, props.ledgers.recurringExpenses, props.ledgers.repayments]}
          now={now}
        />
      )}
      {sub === 'ai' && (
        <div className="ov-ai">
          <Suspense fallback={<div className="wb-empty">載入中…</div>}>
            <AiInsightsPanel snap={snap} />
          </Suspense>
        </div>
      )}
    </div>
  );
}

/** 總覽的持股卡：表頭上方多一列「持股 · N 檔」＋ 到投資頁的連結；唯讀 */
function OverviewHoldings({
  snap,
  holdSort,
  onHoldSort,
  goto,
  open,
  variant,
}: ScreenProps & { snap: Snapshot; variant: 'overview' | 'overviewFull' }) {
  const brokerLabel = useBrokerLabel();
  const views = holdingViews(snap, sortHoldings(snap.stocks, holdSort));
  return (
    <HoldingsTable
      snap={snap}
      views={views}
      sort={holdSort}
      onSort={onHoldSort}
      brokerLabel={brokerLabel}
      variant={variant}
      // 卡片太矮，就地展開會被裁掉：改開個股明細視窗（跟手機同一個）
      onOpenRow={(id) => open({ kind: 'stockDetail', stockId: id })}
      head={
        <div className="ov-ht-head" role="caption">
          <h2 className="wb-card-title">
            持股 · <span className="num">{snap.stocks.length}</span> 檔
          </h2>
          <button type="button" className="ov-link" onClick={() => goto({ group: 'invest', sub: 'holdings' })}>
            {variant === 'overview' ? '看明細 →' : '到投資分頁 →'}
          </button>
        </div>
      }
    />
  );
}
