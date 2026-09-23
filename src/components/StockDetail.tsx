import type { StockRow } from '../types';
import { money, pctParen, price, sheetLabel, signed } from '../format';
import { trendOf } from '../selectors/holdings';

/** 報價時間戳。券商回的格式不一，能當日期解析就格式化，不行就原樣顯示。 */
function quoteTime(raw: string | null): string {
  if (!raw) return '—';
  const d = new Date(raw);
  if (Number.isNaN(d.getTime())) return raw;
  const dateOnly = /^\d{4}-\d{2}-\d{2}$/.test(raw.trim());
  return dateOnly
    ? d.toLocaleDateString('zh-TW')
    : d.toLocaleString('zh-TW', { hour12: false });
}

export default function StockDetail({
  r,
  brokerLabel,
}: {
  r: StockRow;
  brokerLabel: (b?: string) => string;
}) {
  return (
    <div className="detail">
      <div className="detail-block">
        <h4>批次明細</h4>
        <table className="mini">
          <thead>
            <tr>
              <th>券商</th>
              <th>股數</th>
              <th>成本</th>
              <th>投入</th>
              <th>佔本檔</th>
            </tr>
          </thead>
          <tbody>
            {r.lots.map((l, i) => (
              <tr key={l.id ?? i}>
                <td>
                  {brokerLabel(l.broker)}
                  {!l.broker?.trim() && <span className="tag warn">不同步</span>}
                  {l.note && !/^\d{4}-\d{2}-\d{2}\s*買進$/.test(l.note.trim()) && (
                    <div className="note">{l.note}</div>
                  )}
                </td>
                <td>{sheetLabel(l.shares)}</td>
                <td>{price(l.cost)}</td>
                <td>{money(l.shares * l.cost)}</td>
                <td>{r.shares > 0 ? `${((l.shares / r.shares) * 100).toFixed(1)}%` : '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className="detail-block">
        <h4>報價</h4>
        <dl className="kv-list">
          <div>
            <dt>來源</dt>
            <dd className={r.hasLivePrice ? undefined : 'warn-text'}>
              {r.hasLivePrice
                ? r.priceSourceLabel || r.priceSource
                : '無即時報價，以成本價估算'}
            </dd>
          </div>
          <div>
            <dt>狀態</dt>
            <dd>
              {!r.hasLivePrice ? '—' : r.isClose === null ? '未提供' : r.isClose ? '已收盤' : '盤中'}
            </dd>
          </div>
          <div>
            <dt>昨收</dt>
            <dd>{r.previousClose === null ? '—' : price(r.previousClose)}</dd>
          </div>
          <div>
            <dt>報價時間</dt>
            <dd>{quoteTime(r.quoteDate)}</dd>
          </div>
          <div>
            <dt>市場</dt>
            <dd>{r.market || '—'}</dd>
          </div>
        </dl>
      </div>

      <div className="detail-block">
        <h4>全部賣出試算</h4>
        <dl className="kv-list">
          <div>
            <dt>市值</dt>
            <dd>{money(r.marketValue)}</dd>
          </div>
          <div>
            <dt>手續費</dt>
            <dd>−{money(r.sellFee)}</dd>
          </div>
          <div>
            <dt>證交稅{r.isEtf && ' · ETF 0.1%'}</dt>
            <dd>−{money(r.sellTax)}</dd>
          </div>
          <div className="strong">
            <dt>實收淨額</dt>
            <dd>{money(r.netProceeds)}</dd>
          </div>
          <div>
            <dt>實收損益</dt>
            <dd className={trendOf(r.netUnrealized)}>
              {signed(r.netUnrealized)}{' '}
              <span className="pct-in">{pctParen(r.netUnrealizedPct)}</span>
            </dd>
          </div>
        </dl>
      </div>
    </div>
  );
}
