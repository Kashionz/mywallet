import { lazy, Suspense } from 'react';
import AnimatedNumber from '../../components/AnimatedNumber';
import HoldingsTable from '../../components/HoldingsTable';
import { Masked } from '../../components/TotalsPrivacy';
import MoreMenu from '../../components/wb/MoreMenu';
import { OverviewSkeleton } from '../../components/wb/Skeleton';
import { monthFlow } from '../../selectors/cashflow';
import { isoMonth } from '../../selectors/dates';
import { holdingViews, sortHoldings, toneClass } from '../../selectors/holdings';
import { dayKpi, rangeKpi, type HeroKpi } from '../../selectors/overview';
import type { Snapshot } from '../../types';
import type { ScreenProps } from '../types';
import { overviewActions } from './actions';
import Composition from './parts/Composition';
import KeyStats from './parts/KeyStats';
import RangeTabs from './parts/RangeTabs';
import SinceLastVisit from './parts/SinceLastVisit';
import TodoList from './parts/TodoList';
import { useTodos } from './todos';
import TrendChart from './TrendChart';
import { useTrend } from './useTrend';

const AiInsightsPanel = lazy(() => import('../../components/AiInsightsPanel'));

/** 總覽的子分頁：首頁、AI 健檢（2026-12 改版：配置搬到投資、現金流搬到收支） */
export type OverviewSection = 'home' | 'ai';

export default function DesktopOverview(props: ScreenProps & { section: OverviewSection }) {
  if (!props.snap) return null;
  if (props.section === 'ai') {
    return (
      <div className="oh-page ov-ai">
        <Suspense fallback={<OverviewSkeleton />}>
          <AiInsightsPanel snap={props.snap} />
        </Suspense>
      </div>
    );
  }
  return <Home {...props} snap={props.snap} />;
}

/** 淨資產旁的變化：金額跟著隱藏總資產遮，百分比照常 */
export function Delta({ k, name }: { k: HeroKpi; name: string }) {
  return (
    <div className="oh-delta" title={k.title} data-kpi={name}>
      <span className="k">{k.label}</span>
      <b className={`num${toneClass(k.tone)}`}>
        {k.value === '—' ? '—' : <Masked>{k.value}</Masked>}
        {k.pct && <em>{k.pct}</em>}
      </b>
    </div>
  );
}

/**
 * 首頁（桌機）：照 docs/redesign-2026-12-reference.html 的構圖 ——
 * 左邊淨資產 → 走勢圖（區間鈕在右上）→ 資產組成；右邊 336px 是待辦 ＋ 三個數字；
 * 持股表在第一屏就開始。整頁往下捲（不是一屏塞滿）。
 */
function Home(props: ScreenProps & { snap: Snapshot }) {
  const { snap, flow, ledgers, canEdit, canBroker, open, goto } = props;
  const trend = useTrend({
    historyRevision: props.historyRevision,
    history90: props.history90,
    trend90: props.trend90,
    enabled: true,
  });
  const now = new Date();
  const month = flow ? monthFlow(flow, isoMonth(now)) : null;
  const todos = useTodos({
    snap,
    ledgers: {
      incomes: ledgers.incomes.data,
      failed: { incomes: Boolean(ledgers.incomes.error) },
    },
    now,
    canEdit,
    canBroker,
  });
  const menu = overviewActions(props, now);
  const t = snap.totals;

  return (
    <div className="oh-page">
      <div className="oh-grid">
        <div className="oh-main">
          <section className="oh-hero" aria-label="淨資產">
            <div className="oh-hero-num">
              <h2 className="oh-lbl">淨資產</h2>
              <div className="oh-big ov-big num" title={t.liabilities > 0 ? '總資產 − 負債' : undefined}>
                <Masked>
                  <AnimatedNumber value={t.netWorth} delta />
                </Masked>
              </div>
              <div className="oh-deltas">
                <Delta k={dayKpi(snap)} name="day" />
                <Delta k={rangeKpi(trend.series, trend.seriesRange)} name="range" />
              </div>
              <SinceLastVisit netWorth={t.netWorth} />
            </div>
            <div className="oh-hero-tools">
              <RangeTabs value={trend.range} onChange={trend.setRange} />
              <MoreMenu items={menu} />
            </div>
          </section>
          <TrendChart variant="hero" trend={trend} trades={ledgers.trades.data?.trades ?? null} />
          <Composition snap={snap} />
        </div>

        <aside className="oh-side" aria-label="待辦與關鍵數字">
          <TodoList items={todos} open={open} goto={goto} />
          <KeyStats snap={snap} month={month} />
        </aside>
      </div>

      <OverviewHoldings {...props} snap={snap} />
    </div>
  );
}

/** 首頁的持股：標題列「持股 · N 檔」＋ 到投資頁的連結；表格是投資群組的 `HoldingsTable`（唯讀版） */
function OverviewHoldings({ snap, holdSort, onHoldSort, goto, open }: ScreenProps & { snap: Snapshot }) {
  const views = holdingViews(snap, sortHoldings(snap.stocks, holdSort));
  return (
    <section className="oh-hold" aria-label="持股">
      <HoldingsTable
        snap={snap}
        views={views}
        sort={holdSort}
        onSort={onHoldSort}
        variant="overview"
        onOpenRow={(id) => open({ kind: 'stockDetail', stockId: id })}
        head={
          <div className="oh-sec-head ov-ht-head" role="caption">
            <h2 className="oh-h">
              持股 <span className="oh-h-meta num">共 {snap.stocks.length} 檔</span>
            </h2>
            <button type="button" className="oh-link" onClick={() => goto({ group: 'invest', sub: 'holdings' })}>
              全部持股
            </button>
          </div>
        }
      />
    </section>
  );
}
