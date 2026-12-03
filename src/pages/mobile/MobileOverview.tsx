import { lazy, Suspense } from 'react';
import DayCandle from '../../components/wb/DayCandle';
import { holdingCurrencyPrice, holdingTwdMoney, holdingTwdSigned, twdMoney, pct, qtyLabel, ratioPct, twdSigned } from '../../format';
import { monthFlow } from '../../selectors/cashflow';
import { isoMonth } from '../../selectors/dates';
import { rangeDef } from '../../selectors/history';
import { holdingViews, sortHoldings, toneClass, trendOf } from '../../selectors/holdings';
import { accountBars, structureSplit, todayRows, type TodayRow } from '../../selectors/overview';
import { TARGET_COLORS } from '../../selectors/rebalance';
import { setFlowMonth } from '../../state/flowMonth';
import { dueLiabilities, openRepayment } from '../overview/actions';
import AllocationWidget from '../overview/AllocationWidget';
import RebalancingMonitor, { fixedExpense } from '../overview/RebalancingMonitor';
import StructureBar from '../overview/parts/StructureBar';
import TrendChart from '../overview/TrendChart';
import { useTrend } from '../overview/useTrend';
import type { ScreenProps } from '../types';
import { HoldingMasked } from '../../components/TotalsPrivacy';
import { useHoldingAmountsHidden } from '../../privacy';

const AiInsightsPanel = lazy(() => import('../../components/AiInsightsPanel'));

export type MobileOverviewSection = 'home' | 'today' | 'structure' | 'trend' | 'ai';

/** 手機 總覽：首頁＝今天＋走勢＋結構；AI（殼層的 hero 與子頁 segmented 在 App） */
export default function MobileOverview(props: ScreenProps & { section: MobileOverviewSection }) {
  switch (props.section) {
    case 'home':
      return (
        <div className="m-stack m-home">
          <Today {...props} />
          <Trend {...props} />
          <Structure {...props} />
        </div>
      );
    case 'today':
      return <Today {...props} />;
    case 'structure':
      return <Structure {...props} />;
    case 'trend':
      return <Trend {...props} />;
    case 'ai':
      return props.snap ? (
        <div className="m-stack ov-mai">
          <Suspense fallback={<div className="wb-empty">載入中…</div>}>
            <AiInsightsPanel snap={props.snap} mobile />
          </Suspense>
        </div>
      ) : null;
    default:
      return null;
  }
}

/* ---------- 今天 ---------- */

const TOP = 4;

function Today(props: ScreenProps) {
  const { snap, ledgers, flow, canEdit, open, goto, holdSort } = props;
  const hideAmounts = useHoldingAmountsHidden();
  if (!snap) return null;
  const now = new Date();
  const month = flow ? monthFlow(flow, isoMonth(now)) : null;
  const rows = todayRows(snap, dueLiabilities(props, now), ledgers.rewards.data, month);
  const views = holdingViews(snap, sortHoldings(snap.stocks, holdSort)).slice(0, TOP);

  /** 每一列點下去去哪：待繳開「記一筆還款」（唯讀時去負債頁），其他跳到對應的分頁 */
  const onRow = (r: TodayRow) => {
    switch (r.kind) {
      case 'due':
        if (canEdit && r.liability) openRepayment(props, { liability: r.liability, amount: r.amount ?? 0 });
        else goto({ group: 'funds', sub: 'liabilities' });
        return;
      case 'rewards':
        goto({ group: 'invest', sub: 'dividends' });
        return;
      case 'monthNet':
        // 點的是「本月」淨流入：之前在流水翻到別的月的話要翻回本月
        setFlowMonth(null);
        goto({ group: 'flow', sub: 'ledger' });
        return;
      case 'drift':
        goto({ group: 'invest', sub: 'allocation' });
        return;
    }
  };
  const hint: Record<TodayRow['kind'], string> = {
    due: canEdit ? '記一筆還款' : '看負債',
    rewards: '看股息',
    monthNet: '看收支流水',
    drift: '看目標配置',
  };

  return (
    <div className="m-stack">
      <section className="m-card ov-today" aria-label="今天">
        <div className="m-card-title">今天</div>
        {rows.map((r) => (
          <button key={r.key} type="button" className="ov-trow" title={hint[r.kind]} onClick={() => onRow(r)}>
            <span className="k">{r.label}</span>
            <span className={`v num${toneClass(r.tone)}`}>{r.value}</span>
          </button>
        ))}
      </section>

      <section className="m-card ov-mh" aria-label="持股">
        <div className="m-card-title">
          <span>
            持股 · {snap.stocks.length > TOP ? `前 ${TOP}` : snap.stocks.length} 檔
          </span>
          <button type="button" className="m-link" onClick={() => goto({ group: 'invest', sub: 'holdings' })}>
            看全部
          </button>
        </div>
        <div className="ov-mh-head" aria-hidden="true">
          <span>股票</span>
          <span>單日漲跌</span>
          <span className="r">市值 · 未實現</span>
        </div>
        {views.length === 0 && <div className="wb-empty">還沒有持股。</div>}
        {views.map((v) => {
          const r = v.row;
          return (
            <button
              key={r.id}
              type="button"
              className="ov-mh-row"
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
                </span>
                <span className="avg num">均價 {holdingCurrencyPrice(r.avgCost, r, true)}</span>
              </span>
              <DayCandle row={r} />
              <span className="amt num">
                <span className="mv"><HoldingMasked>{twdMoney(r.marketValue)}</HoldingMasked></span>
                <span className={`pl ${trendOf(r.unrealized)}`}>
                  {hideAmounts ? (r.hasLivePrice ? pct(r.unrealizedPct) : '—') : twdSigned(r.unrealized)}
                </span>
              </span>
            </button>
          );
        })}
      </section>
    </div>
  );
}

/* ---------- 結構 ---------- */

function Structure({ snap, goto, onCashId, ledgers }: ScreenProps) {
  if (!snap) return null;
  const t = snap.totals;
  const bars = accountBars(snap);
  const split = structureSplit(t);
  // 總資產是 0 時沒有 split，圖例照舊列台股／現金兩列（都是 0）
  const legend = split?.segments ?? [
    { key: 'stock' as const, label: '台股', value: t.stockMarketValue },
    { key: 'cash' as const, label: '現金', value: t.cashTwd },
  ];
  return (
    <div className="m-stack">
      <section className="m-card ov-mstruct" aria-label="資產結構">
        <div className="ov-mtitle">資產結構</div>
        <StructureBar split={split} size="sm" />
        <div className="ov-lrows">
          {legend.map((s) => (
            <div key={s.key} className="lr">
              <i className={`sw ${s.key}`} style={{ background: TARGET_COLORS[s.key] }} aria-hidden="true" />
              <span className="k">{s.label}</span>
              <span className="v num">
                {s.key === 'cash' ? twdMoney(s.value) : <HoldingMasked>{twdMoney(s.value)}</HoldingMasked>}
              </span>
            </div>
          ))}
          <div className="sep" />
          {t.liabilities > 0 && (
            <div className="lr">
              <i className="sw lia" aria-hidden="true" />
              <span className="k">負債</span>
              <span className="v num">−{twdMoney(t.liabilities)}</span>
            </div>
          )}
          <div className="lr net">
            <span className="k">淨資產</span>
            <span className="v num">{twdMoney(t.netWorth)}</span>
          </div>
        </div>
      </section>

      <section className="m-card ov-maccts" aria-label="帳戶分佈">
        <div className="ov-mtitle">帳戶分佈</div>
        {bars.length === 0 && <div className="wb-empty">還沒有現金帳戶。</div>}
        {bars.map((a) => (
          <button
            key={a.key}
            type="button"
            className="ov-abar"
            title="看這個帳戶"
            onClick={() => {
              onCashId(a.key);
              goto({ group: 'funds', sub: 'accounts' });
            }}
          >
            <span className="row">
              <span className="n">{a.name}</span>
              {/* 外幣帳戶的台幣約當值：桌機掛在 title 上，手機沒有 hover，畫出來 */}
              <span className="v num">
                {a.amount}
                {a.title && <span className="s">{a.title}</span>}
              </span>
            </span>
            <span className="track">
              <span className="fill" style={{ width: `${(a.ratio * 100).toFixed(1)}%` }} />
            </span>
          </button>
        ))}
      </section>

      {/* 資產配置分析器（桌機是 總覽 › 資產配置）：放最後，原本一屏的結構／帳戶分佈不被往下推 */}
      <div className="m-card">
        <AllocationWidget snap={snap} mobile />
      </div>
      <div className="m-card">
        <RebalancingMonitor
          snap={snap}
          fixedMonthlyExpense={fixedExpense({ snap, ledgers })}
          fixedLoaded={ledgers.recurringExpenses.data !== null}
          mobile
        />
      </div>
    </div>
  );
}

/* ---------- 走勢 ---------- */

function Trend(props: ScreenProps) {
  const trend = useTrend({
    historyRevision: props.historyRevision,
    history90: props.history90,
    trend90: props.trend90,
    enabled: Boolean(props.snap),
  });
  const s = trend.series;
  const name = rangeDef(trend.seriesRange).name;
  const basisNote = s?.basis === 'total' ? '（總資產）' : '';
  const cost = props.snap?.totals.stockCostValue;

  return (
    <div className="m-stack">
      <TrendChart variant="mobile" trend={trend} />
      <section className="m-card ov-msum" aria-label="區間摘要">
        <div className="ov-trow static">
          <span className="k">
            {name}變化{basisNote}
          </span>
          <span className={`v num${toneClass(trendOf(s?.delta))}`}>{s ? twdSigned(s.delta) : '—'}</span>
        </div>
        <div className="ov-trow static">
          <span className="k">報酬率</span>
          <span className={`v num${toneClass(trendOf(s?.pct))}`}>{s ? pct(s.pct) : '—'}</span>
        </div>
        {/* 手機沒有 hover，`title` 等於沒寫 —— 這句話直接畫出來 */}
        <div className="ov-trow static">
          <span className="k">
            投入成本<span className="s">以成交價計，不含現金與手續費</span>
          </span>
          <span className="v num">{twdMoney(cost)}</span>
        </div>
      </section>
    </div>
  );
}
