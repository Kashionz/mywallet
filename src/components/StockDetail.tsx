import type { StockRow } from '../types';
import { money, pctParen, ratioPct, sheetLabel, signed, stockPrice } from '../format';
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

/**
 * 一檔的全部賣出試算（市值、手續費、證交稅、實收淨額、實收損益）。費用都是後端
 * `compute()` 算好的 —— 前端不算費率。桌機展開列與手機個股明細共用這一份。
 */
export function SellEstimateList({ r, className = 'kv-list' }: { r: StockRow; className?: string }) {
  return (
    <dl className={className}>
      <div>
        <dt>市值</dt>
        <dd className="num">{money(r.marketValue)}</dd>
      </div>
      <div>
        <dt>手續費</dt>
        <dd className="num">−{money(r.sellFee)}</dd>
      </div>
      <div>
        <dt>證交稅{r.isEtf && ' · ETF 0.1%'}</dt>
        <dd className="num">−{money(r.sellTax)}</dd>
      </div>
      <div className="strong">
        <dt>實收淨額</dt>
        <dd className="num">{money(r.netProceeds)}</dd>
      </div>
      <div>
        <dt>實收損益</dt>
        <dd className={`num ${trendOf(r.netUnrealized)}`}>
          {signed(r.netUnrealized)} <span className="pct-in">{pctParen(r.netUnrealizedPct)}</span>
        </dd>
      </div>
    </dl>
  );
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
                <td className="num">{sheetLabel(l.shares)}</td>
                {/* 跟持股表的均價／現價同一個精度（台股跳動單位），不是一律兩位 */}
                <td className="num">{stockPrice(l.cost, r.isEtf)}</td>
                <td className="num">{money(l.shares * l.cost)}</td>
                <td className="num">{r.shares > 0 ? ratioPct(l.shares / r.shares) : '—'}</td>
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
            <dd className="num">{stockPrice(r.previousClose, r.isEtf)}</dd>
          </div>
          <div>
            <dt>報價時間</dt>
            <dd className="num">{quoteTime(r.quoteDate)}</dd>
          </div>
          <div>
            <dt>市場</dt>
            <dd>{r.market || '—'}</dd>
          </div>
        </dl>
      </div>

      <div className="detail-block">
        <h4>全部賣出試算</h4>
        <SellEstimateList r={r} />
      </div>
    </div>
  );
}
