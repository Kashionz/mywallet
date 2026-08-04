import type { StockRow, Totals } from '../types';
import { money, pctParen, signed, trendClass } from '../format';
import MotionPanel from './MotionPanel';

/**
 * 損益與賣出試算。
 *
 * 帳面獲利跟真正落袋的金額不一樣，這裡把手續費與證交稅攤開。
 * 每檔的 sellFee / sellTax 後端都算好了，總計在這裡加總（Totals 只有合併後的
 * sellCosts，拆不開手續費與證交稅）。
 */

interface Props {
  t: Totals;
  rows: StockRow[];
}

export default function SellEstimate({ t, rows }: Props) {
  const fee = rows.reduce((a, r) => a + r.sellFee, 0);
  const tax = rows.reduce((a, r) => a + r.sellTax, 0);

  return (
    <MotionPanel index={1}>
      <div className="panel-head">
        <h2>損益與賣出試算</h2>
        <span className="sub">全部賣出</span>
      </div>

      <dl className="kv-list lg">
        <div>
          <dt>投入成本</dt>
          <dd>{money(t.stockCostValue)}</dd>
        </div>
        <div>
          <dt>市值</dt>
          <dd>{money(t.stockMarketValue)}</dd>
        </div>
        <div>
          <dt>未實現損益</dt>
          <dd className={trendClass(t.unrealized)}>
            {signed(t.unrealized)} <span className="pct-in">{pctParen(t.unrealizedPct)}</span>
          </dd>
        </div>

        <div className="sep">
          <dt>手續費</dt>
          <dd>−{money(fee)}</dd>
        </div>
        <div>
          <dt>證交稅</dt>
          <dd>−{money(tax)}</dd>
        </div>

        <div className="strong">
          <dt>實收淨額</dt>
          <dd>{money(t.netProceeds)}</dd>
        </div>
        <div>
          <dt>實收損益</dt>
          <dd className={trendClass(t.netUnrealized)}>
            {signed(t.netUnrealized)}{' '}
            <span className="pct-in">{pctParen(t.netUnrealizedPct)}</span>
          </dd>
        </div>
      </dl>
    </MotionPanel>
  );
}
