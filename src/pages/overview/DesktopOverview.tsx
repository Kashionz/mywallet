import { lazy, Suspense } from 'react';
import HoldingsTable from '../../components/HoldingsTable';
import TargetsSplit from '../../components/wb/TargetsSplit';
import { monthFlow } from '../../selectors/cashflow';
import { isoMonth } from '../../selectors/dates';
import { holdingViews, sortHoldings } from '../../selectors/holdings';
import type { Snapshot } from '../../types';
import type { ScreenProps } from '../types';
import { overviewActions } from './actions';
import AllocationWidget from './AllocationWidget';
import RebalancingMonitor, { fixedExpense } from './RebalancingMonitor';
import OverviewHero from './OverviewHero';
import CashflowCards from './parts/CashflowCards';
import TrendChart from './TrendChart';
import { useTrend } from './useTrend';

const AiInsightsPanel = lazy(() => import('../../components/AiInsightsPanel'));

/**
 * 總覽（桌機）：每個子分頁都是同一個 hero ＋ 下面換內容。
 * 全部＝走勢卡 ＋ 持股卡；淨值走勢＝全高走勢圖；持股＝全高 9 欄表；
 * 目標偏離＝目標條 ＋ 再平衡建議；現金流＝本月收支 ＋ 分類佔比；AI 健檢。
 */
/** 總覽的區塊。2026-12 改版：首頁＝all，投資 › 配置＝allocation，收支 › 現金流＝cashflow */
export type OverviewSection = 'all' | 'trend' | 'allocation' | 'cashflow' | 'ai';

export default function DesktopOverview(props: ScreenProps & { section: OverviewSection }) {
  const { snap, section: sub, flow } = props;
  const trend = useTrend({
    historyRevision: props.historyRevision,
    history90: props.history90,
    trend90: props.trend90,
    enabled: Boolean(snap),
  });
  if (!snap) return null;

  const now = new Date();
  const month = flow ? monthFlow(flow, isoMonth(now)) : null;

  // 資產配置是好幾張卡往下排（整頁捲），其他子頁是一屏
  return (
    <div className={`wb-page ov-page${sub === 'allocation' ? ' is-stacked' : ''}`}>
      {/* 資產配置不放淨資產 hero：那一頁看的是配置本身，⋯ 移到目標偏離卡的標題列 */}
      {sub !== 'allocation' && (
        <OverviewHero
          snap={snap}
          month={month}
          series={trend.series}
          seriesRange={trend.seriesRange}
          menu={overviewActions(props, now)}
        />
      )}
      {sub === 'all' && (
        <>
          <TrendChart variant="card" trend={trend} />
          <OverviewHoldings {...props} snap={snap} variant="overview" />
        </>
      )}
      {sub === 'trend' && <TrendChart variant="full" trend={trend} />}
      {sub === 'allocation' && (
        <>
          <AllocationWidget snap={snap} />
          <TargetsSplit
            rebalance={snap.rebalance}
            title="目標偏離"
            onEditTargets={props.canEdit ? () => props.open({ kind: 'targets' }) : undefined}
            menu={overviewActions(props, now)}
          />
          <RebalancingMonitor
            snap={snap}
            fixedMonthlyExpense={fixedExpense(props)}
            fixedLoaded={props.ledgers.recurringExpenses.data !== null}
          />
        </>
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
  const views = holdingViews(snap, sortHoldings(snap.stocks, holdSort));
  return (
    <HoldingsTable
      snap={snap}
      views={views}
      sort={holdSort}
      onSort={onHoldSort}
      variant={variant}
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
