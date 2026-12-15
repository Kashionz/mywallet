import { identityStyle } from '../../components/wb/identityStyle';
import { lazy, Suspense } from 'react';
import DayCandle from '../../components/wb/DayCandle';
import { OverviewSkeleton } from '../../components/wb/Skeleton';
import { HoldingMasked } from '../../components/TotalsPrivacy';
import { holdingCurrencyPrice, holdingTwdMoney, holdingTwdSigned, pct, qtyLabel, ratioPct, twdMoney, twdSigned } from '../../format';
import { useHoldingAmountsHidden } from '../../privacy';
import { monthFlow } from '../../selectors/cashflow';
import { isoMonth } from '../../selectors/dates';
import { holdingViews, sortHoldings, trendOf } from '../../selectors/holdings';
import Composition from '../overview/parts/Composition';
import KeyStats from '../overview/parts/KeyStats';
import RangeTabs from '../overview/parts/RangeTabs';
import TodoList from '../overview/parts/TodoList';
import { useTodos } from '../overview/todos';
import TrendChart from '../overview/TrendChart';
import { useTrend } from '../overview/useTrend';
import type { ScreenProps } from '../types';

const AiInsightsPanel = lazy(() => import('../../components/AiInsightsPanel'));

export type MobileOverviewSection = 'home' | 'ai';

/**
 * 手機 總覽。淨資產與今日／區間變化在殼層的 hero（App），這裡從走勢開始，
 * 順序跟桌機一樣：走勢 → 資產組成 → 待辦 → 三個數字 → 持股。單欄、靠留白與髮絲線分區。
 * 配置分析與再平衡監控搬到 投資 › 配置。
 */
export default function MobileOverview(props: ScreenProps & { section: MobileOverviewSection }) {
  if (!props.snap) return null;
  if (props.section === 'ai') {
    return (
      <div className="m-stack oh-m ov-mai">
        <Suspense fallback={<OverviewSkeleton />}>
          <AiInsightsPanel snap={props.snap} mobile />
        </Suspense>
      </div>
    );
  }
  return <Home {...props} />;
}

function Home(props: ScreenProps) {
  const { snap, flow, ledgers, canEdit, canBroker, open, goto } = props;
  const trend = useTrend({
    historyRevision: props.historyRevision,
    history90: props.history90,
    trend90: props.trend90,
    enabled: Boolean(snap),
  });
  const now = new Date();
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
  if (!snap) return null;
  const month = flow ? monthFlow(flow, isoMonth(now)) : null;

  return (
    <div className="m-stack oh-m">
      <section className="oh-m-trend" aria-label="走勢">
        <div className="oh-sec-head">
          <h2 className="oh-h">淨值走勢</h2>
          <RangeTabs value={trend.range} onChange={trend.setRange} />
        </div>
        <TrendChart variant="hero" compact trend={trend} trades={ledgers.trades.data?.trades ?? null} />
      </section>
      <Composition snap={snap} />
      <TodoList items={todos} open={open} goto={goto} all />
      <KeyStats snap={snap} month={month} notes />
      <Holdings {...props} />
    </div>
  );
}

const TOP = 5;

/** 持股前幾檔（依持股表的排序）：一列一檔，點了開個股明細 */
function Holdings({ snap, holdSort, open, goto }: ScreenProps) {
  const hideAmounts = useHoldingAmountsHidden();
  if (!snap) return null;
  const views = holdingViews(snap, sortHoldings(snap.stocks, holdSort)).slice(0, TOP);
  return (
    <section className="oh-m-hold" aria-label="持股">
      <div className="oh-sec-head">
        <h2 className="oh-h">
          持股{' '}
          <span className="oh-h-meta num">
            {snap.stocks.length > TOP ? `前 ${TOP} 檔 · 共 ${snap.stocks.length} 檔` : `共 ${snap.stocks.length} 檔`}
          </span>
        </h2>
        <button type="button" className="oh-link" onClick={() => goto({ group: 'invest', sub: 'holdings' })}>
          全部持股
        </button>
      </div>
      {views.length === 0 && <p className="oh-empty">還沒有持股。</p>}
      <ul className="oh-mh">
        {views.map((v) => {
          const r = v.row;
          return (
            <li key={r.id}>
              <button
                type="button"
                className="ov-mh-row"
                style={identityStyle(r.symbol)}
                onClick={() => open({ kind: 'stockDetail', stockId: r.id })}
                aria-label={
                  hideAmounts
                    ? `${r.symbol} ${r.name} 明細：未實現 ${r.hasLivePrice ? pct(r.unrealizedPct) : '—'}`
                    : `${r.symbol} ${r.name} 明細：市值 ${holdingTwdMoney(r.marketValue)}，未實現 ${holdingTwdSigned(r.unrealized)}`
                }
              >
                <span className="who">
                  <span className="t">
                    <span className="code num">{r.symbol}</span> <span className="n">{r.name}</span>
                  </span>
                  <span className="s num">
                    {ratioPct(v.weight)}
                    {!hideAmounts && <> · {qtyLabel(r.shares, r)}</>}
                    {' · '}
                    <span className="avg">均價 {holdingCurrencyPrice(r.avgCost, r, true)}</span>
                  </span>
                </span>
                <DayCandle row={r} />
                <span className="amt num">
                  <span className="mv">
                    <HoldingMasked>{twdMoney(r.marketValue)}</HoldingMasked>
                  </span>
                  <span className={`pl ${trendOf(r.unrealized)}`}>
                    {hideAmounts ? (r.hasLivePrice ? pct(r.unrealizedPct) : '—') : twdSigned(r.unrealized)}
                  </span>
                </span>
              </button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
