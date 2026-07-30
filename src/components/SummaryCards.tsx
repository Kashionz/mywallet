import type { Totals } from '../types';
import { money, pct, signed, trendClass } from '../format';

export default function SummaryCards({ t }: { t: Totals }) {
  return (
    <div className="cards">
      <div className="card">
        <div className="k">總資產</div>
        <div className="v">{money(t.total)}</div>
        <div className="s">台股 {money(t.stockMarketValue)} ／ 現金 {money(t.cashTwd)}</div>
      </div>

      <div className="card">
        <div className="k">未實現損益</div>
        <div className={`v ${trendClass(t.unrealized)}`}>{signed(t.unrealized)}</div>
        <div className="s">
          <span className={trendClass(t.unrealized)}>{pct(t.unrealizedPct)}</span>
          {' · 扣費後 '}
          <span className={trendClass(t.netUnrealized)}>{signed(t.netUnrealized)}</span>
        </div>
      </div>

      <div className="card">
        <div className="k">今日損益</div>
        <div className={`v ${trendClass(t.dayPl)}`}>{signed(t.dayPl)}</div>
        <div className={`s ${trendClass(t.dayPl)}`}>{pct(t.dayPlPct)}</div>
      </div>

      <div className="card">
        <div className="k">含息總報酬</div>
        <div className={`v ${trendClass(t.totalPl)}`}>{signed(t.totalPl)}</div>
        <div className="s">已領股利 {money(t.dividends)}</div>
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
