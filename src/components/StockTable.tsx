import type { StockRow } from '../types';
import { money, pct, price, sheetLabel, signed, trendClass } from '../format';

interface Props {
  rows: StockRow[];
  total: number;
  /** 損益是否含已領股利 */
  withDividends: boolean;
  onEdit: (row: StockRow) => void;
  onDelete: (row: StockRow) => void;
}

export default function StockTable({ rows, total, withDividends, onEdit, onDelete }: Props) {
  if (rows.length === 0) {
    return <div className="empty">還沒有任何持股，點右上角「新增持股」開始建立。</div>;
  }

  return (
    <table className="table">
      <thead>
        <tr>
          <th>商品</th>
          <th>持有</th>
          <th>均價</th>
          <th>現價</th>
          <th>漲跌</th>
          <th>市值</th>
          <th>{withDividends ? '含息損益' : '未實現'}</th>
          <th>報酬率</th>
          <th style={{ width: 70 }} />
        </tr>
      </thead>
      <tbody>
        {rows.map((r) => (
          <tr key={r.id}>
            <td>
              <div className="sym">
                <span className="n">
                  {r.name}
                  {!r.hasLivePrice && <span className="tag warn">無報價</span>}
                  {r.dividends > 0 && <span className="tag">息 {money(r.dividends)}</span>}
                </span>
                <span className="c">{r.symbol}</span>
              </div>
              <div className="bar">
                <span style={{ width: `${total > 0 ? (r.marketValue / total) * 100 : 0}%` }} />
              </div>
            </td>
            <td>{sheetLabel(r.shares)}</td>
            <td>{price(r.avgCost)}</td>
            <td style={{ fontWeight: 600 }}>
              {price(r.price)}
              {r.hasLivePrice && r.priceSourceLabel && (
                <div style={{ fontSize: 10, color: 'var(--ink-3)', fontWeight: 400 }}>
                  {r.priceSourceLabel}
                </div>
              )}
            </td>
            <td className={trendClass(r.change)}>
              {r.change === null ? '—' : `${r.change > 0 ? '+' : ''}${r.change.toFixed(2)}`}
              <div style={{ fontSize: 10.5, opacity: 0.8 }}>{pct(r.changePercent)}</div>
            </td>
            <td>{money(r.marketValue)}</td>
            <td className={trendClass(withDividends ? r.totalPl : r.unrealized)}>
              {signed(withDividends ? r.totalPl : r.unrealized)}
              {r.dividends > 0 && (
                <div style={{ fontSize: 10.5, opacity: 0.75 }}>
                  {withDividends
                    ? `未實現 ${signed(r.unrealized)}`
                    : `含息 ${signed(r.totalPl)}`}
                </div>
              )}
            </td>
            <td className={trendClass(withDividends ? r.totalPlPct : r.unrealizedPct)}>
              {pct(withDividends ? r.totalPlPct : r.unrealizedPct)}
              {r.dividends > 0 && (
                <div style={{ fontSize: 10.5, opacity: 0.75 }}>
                  {withDividends ? `未實現 ${pct(r.unrealizedPct)}` : `含息 ${pct(r.totalPlPct)}`}
                </div>
              )}
            </td>
            <td>
              <div className="row-actions">
                <button className="btn ghost icon" title="編輯" onClick={() => onEdit(r)}>
                  ✎
                </button>
                <button className="btn ghost icon" title="刪除" onClick={() => onDelete(r)}>
                  ✕
                </button>
              </div>
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
