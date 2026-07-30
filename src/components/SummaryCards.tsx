import type { Totals } from '../types';
import { money, pct, signed, trendClass } from '../format';

interface Props {
  t: Totals;
  /** 損益是否含已領股利 */
  withDividends: boolean;
}

export default function SummaryCards({ t, withDividends }: Props) {
  // 含息模式下，主要顯示的是含息損益，未實現退到後面那張卡
  const primary = withDividends
    ? { label: '含息損益', value: t.totalPl, pct: t.totalPlPct }
    : { label: '未實現損益', value: t.unrealized, pct: t.unrealizedPct };

  const secondary = withDividends
    ? { label: '未實現損益', value: t.unrealized, pct: t.unrealizedPct }
    : { label: '含息總報酬', value: t.totalPl, pct: t.totalPlPct };

  return (
    <div className="cards">
      <div className="card">
        <div className="k">總資產</div>
        <div className="v">{money(t.total)}</div>
        <div className="s">台股 {money(t.stockMarketValue)} ／ 現金 {money(t.cashTwd)}</div>
      </div>

      <div className="card">
        <div className="k">{primary.label}</div>
        <div className={`v ${trendClass(primary.value)}`}>{signed(primary.value)}</div>
        <div className="s">
          <span className={trendClass(primary.pct)}>{pct(primary.pct)}</span>
          {withDividends ? (
            <>
              {' · 其中股利 '}
              {money(t.dividends)}
            </>
          ) : (
            <>
              {' · 扣費後 '}
              <span className={trendClass(t.netUnrealized)}>{signed(t.netUnrealized)}</span>
            </>
          )}
        </div>
      </div>

      <div className="card">
        <div className="k">今日損益</div>
        <div className={`v ${trendClass(t.dayPl)}`}>{signed(t.dayPl)}</div>
        <div className={`s ${trendClass(t.dayPl)}`}>{pct(t.dayPlPct)}</div>
      </div>

      <div className="card">
        <div className="k">{secondary.label}</div>
        <div className={`v ${trendClass(secondary.value)}`}>{signed(secondary.value)}</div>
        <div className="s">
          {withDividends ? (
            <span className={trendClass(secondary.pct)}>{pct(secondary.pct)}</span>
          ) : (
            <>已領股利 {money(t.dividends)}</>
          )}
        </div>
      </div>

      <div className="card">
        <div className="k">投入成本</div>
        <div className="v">{money(t.stockCostValue)}</div>
        <div className="s">
          持股比重 {t.total > 0 ? ((t.stockMarketValue / t.total) * 100).toFixed(1) : '0.0'}%
        </div>
      </div>
    </div>
  );
}
