import { useState } from 'react';
import type { StockRow } from '../types';
import { money, pct, pctParen, price, sheetLabel, signed, trendClass } from '../format';
import { useBrokerLabel } from '../brokers';

interface Props {
  rows: StockRow[];
  total: number;
  onEdit: (row: StockRow) => void;
  onDelete: (row: StockRow) => void;
}

const COLS = 9;

export default function StockTable({ rows, total, onEdit, onDelete }: Props) {
  const brokerLabel = useBrokerLabel();
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());

  const toggle = (id: string) => {
    setOpen((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  if (rows.length === 0) {
    return <div className="empty">還沒有持股，點右上角「新增持股」。</div>;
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
          <th>未實現</th>
          <th>報酬率</th>
          <th style={{ width: 70 }} />
        </tr>
      </thead>
      <tbody>
        {rows.map((r) => {
          const expanded = open.has(r.id);
          return [
            <tr key={r.id}>
              <td>
                <div className="sym-row">
                  <button
                    className="row-toggle"
                    aria-expanded={expanded}
                    title={expanded ? '收起批次明細' : '展開批次明細'}
                    onClick={() => toggle(r.id)}
                  >
                    <svg
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      aria-hidden="true"
                    >
                      <path d="M9 6l6 6-6 6" />
                    </svg>
                  </button>
                  <div className="sym">
                    <span className="n">
                      {r.name}
                      {!r.hasLivePrice && <span className="tag warn">無報價</span>}
                    </span>
                    <span className="c">
                      {r.symbol}
                      {r.lots.length > 1 && ` · ${r.lots.length} 批`}
                    </span>
                  </div>
                </div>
                <div className="bar">
                  <span style={{ width: `${total > 0 ? (r.marketValue / total) * 100 : 0}%` }} />
                </div>
              </td>
              <td>{sheetLabel(r.shares)}</td>
              <td>{price(r.avgCost)}</td>
              <td style={{ fontWeight: 600 }}>{price(r.price)}</td>
              <td className={trendClass(r.change)}>
                {r.change === null ? '—' : `${r.change > 0 ? '+' : ''}${r.change.toFixed(2)}`}
                <div style={{ fontSize: 10.5, opacity: 0.8 }}>{pct(r.changePercent)}</div>
              </td>
              <td>{money(r.marketValue)}</td>
              <td className={trendClass(r.unrealized)}>{signed(r.unrealized)}</td>
              <td className={trendClass(r.unrealizedPct)}>
                {pct(r.unrealizedPct)}
                {r.dividends > 0 && (
                  <div style={{ fontSize: 10.5, opacity: 0.8 }}>含息 {pct(r.totalPlPct)}</div>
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
            </tr>,

            expanded && (
              <tr key={`${r.id}-detail`} className="detail-row">
                <td colSpan={COLS}>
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
                                {l.note && <div className="note">{l.note}</div>}
                              </td>
                              <td>{sheetLabel(l.shares)}</td>
                              <td>{price(l.cost)}</td>
                              <td>{money(l.shares * l.cost)}</td>
                              <td>
                                {r.shares > 0
                                  ? `${((l.shares / r.shares) * 100).toFixed(1)}%`
                                  : '—'}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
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
                          <dd className={trendClass(r.netUnrealized)}>
                            {signed(r.netUnrealized)}{' '}
                            <span className="pct-in">{pctParen(r.netUnrealizedPct)}</span>
                          </dd>
                        </div>
                      </dl>
                    </div>
                  </div>
                </td>
              </tr>
            ),
          ];
        })}
      </tbody>
    </table>
  );
}
