import { motion } from 'motion/react';
import type { Trade } from '../types';
import { money, pctParen, price, sheetLabel, signed, trendClass } from '../format';
import { useBrokerLabel } from '../brokers';
import { useIsMobile } from '../hooks/useMediaQuery';
import { listItem, listTween, staggerDelay } from '../motion';
import CardList from './list/CardList';
import CardMeta from './list/CardMeta';
import CardRow from './list/CardRow';

/** 單筆賣出報酬率：已實現 / (股數 × 成本價) */
function realizedPctOf(r: Trade): number | null {
  if (r.realized === null || r.costBasis === null || r.shares <= 0 || r.costBasis < 0) {
    return null;
  }
  const cost = r.shares * r.costBasis;
  if (cost <= 0) return null;
  return (r.realized / cost) * 100;
}

/**
 * 買進＝上漲色、賣出＝下跌色。
 * 色值走 --up / --down，與設定裡的「紅漲綠跌／綠漲紅跌」同一組變數。
 */
function SideTag({ side }: { side: 'buy' | 'sell' }) {
  const buy = side === 'buy';
  return (
    <span className={`tag trade-side ${buy ? 'up' : 'down'}`}>{buy ? '買進' : '賣出'}</span>
  );
}

interface Props {
  rows: Trade[];
  onEdit?: (row: Trade) => void;
  onDelete?: (row: Trade) => void;
}

export default function TradesTable({ rows, onEdit, onDelete }: Props) {
  const brokerLabel = useBrokerLabel();
  const isMobile = useIsMobile();
  const canAct = Boolean(onEdit || onDelete);

  if (rows.length === 0) {
    return (
      <div className="empty">
        {canAct ? '還沒有交易紀錄，點右上角「記一筆交易」。' : '還沒有交易紀錄。'}
      </div>
    );
  }

  if (isMobile) {
    return (
      <CardList>
        {rows.map((r, i) => {
          const rPct = realizedPctOf(r);
          return (
            <CardRow
              key={r.id}
              index={i}
              title={r.name}
              subtitle={`${r.date} · ${r.symbol}${r.broker ? ` · ${brokerLabel(r.broker)}` : ''}`}
              primary={money(r.net)}
              secondary={
                r.realized === null ? (
                  <SideTag side={r.side} />
                ) : (
                  <span className={trendClass(r.realized)}>
                    {signed(r.realized)}
                    {rPct != null && <span className="pct-in"> {pctParen(rPct)}</span>}
                  </span>
                )
              }
              meta={
                <CardMeta
                  items={[
                    { label: '方向', value: <SideTag side={r.side} /> },
                    { label: '股數', value: sheetLabel(r.shares) },
                    { label: '成交價', value: price(r.price) },
                    { label: '成交金額', value: money(r.amount) },
                    { label: '費用', value: money(r.fee + r.tax) },
                  ]}
                />
              }
              actions={
                canAct ? (
                  <div className="row-actions">
                    {onEdit && (
                      <button className="btn ghost icon" title="編輯" onClick={() => onEdit(r)}>
                        ✎
                      </button>
                    )}
                    {onDelete && (
                      <button className="btn ghost icon" title="刪除" onClick={() => onDelete(r)}>
                        ✕
                      </button>
                    )}
                  </div>
                ) : null
              }
            />
          );
        })}
      </CardList>
    );
  }

  return (
    <table className="table">
      <thead>
        <tr>
          <th>日期</th>
          <th>商品</th>
          <th>買賣</th>
          <th>股數</th>
          <th>成交價</th>
          <th>成交金額</th>
          <th>費用</th>
          <th>實付／實收</th>
          <th>已實現</th>
          {canAct && <th style={{ width: onEdit && onDelete ? 72 : 44 }} />}
        </tr>
      </thead>
      <tbody>
        {rows.map((r, i) => {
          const rPct = realizedPctOf(r);
          return (
            <motion.tr
              key={r.id}
              variants={listItem}
              initial="initial"
              animate="animate"
              transition={{ ...listTween, delay: staggerDelay(i) }}
            >
              <td style={{ fontFamily: 'var(--mono)', fontSize: 11.5 }}>{r.date}</td>
              <td>
                <div className="sym">
                  <span className="n">{r.name}</span>
                  <span className="c">
                    {r.symbol}
                    {r.broker && ` · ${brokerLabel(r.broker)}`}
                  </span>
                </div>
              </td>
              <td>
                <SideTag side={r.side} />
              </td>
              <td>{sheetLabel(r.shares)}</td>
              <td>{price(r.price)}</td>
              <td>{money(r.amount)}</td>
              <td style={{ color: 'var(--ink-3)' }}>
                {money(r.fee + r.tax)}
                {r.tax > 0 && (
                  <div style={{ fontSize: 10.5 }}>
                    費 {money(r.fee)} ／ 稅 {money(r.tax)}
                  </div>
                )}
              </td>
              <td style={{ fontWeight: 600 }}>{money(r.net)}</td>
              <td className={r.realized === null ? undefined : trendClass(r.realized)}>
                {r.realized === null ? (
                  <span style={{ color: 'var(--ink-3)' }}>—</span>
                ) : (
                  <>
                    {signed(r.realized)}
                    {rPct != null && <span className="pct-in"> {pctParen(rPct)}</span>}
                    {r.costBasis !== null && (
                      <div style={{ fontSize: 10.5, color: 'var(--ink-3)' }}>
                        成本 {price(r.costBasis)}
                      </div>
                    )}
                  </>
                )}
              </td>
              {canAct && (
                <td>
                  <div className="row-actions">
                    {onEdit && (
                      <button className="btn ghost icon" title="編輯" onClick={() => onEdit(r)}>
                        ✎
                      </button>
                    )}
                    {onDelete && (
                      <button className="btn ghost icon" title="刪除" onClick={() => onDelete(r)}>
                        ✕
                      </button>
                    )}
                  </div>
                </td>
              )}
            </motion.tr>
          );
        })}
      </tbody>
    </table>
  );
}
