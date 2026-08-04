import { motion } from 'motion/react';
import type { Trade } from '../types';
import { money, price, sheetLabel, signed, trendClass } from '../format';
import { useBrokerLabel } from '../brokers';
import { listItem, listTween, staggerDelay } from '../motion';

/**
 * 交易流水帳。新的在上面。
 *
 * 編輯會反轉舊影響再套用新內容（後端可能因持股已變而拒絕）；
 * 刪除仍不還原持倉／現金。
 */

interface Props {
  rows: Trade[];
  onEdit?: (row: Trade) => void;
  /** 省略代表唯讀，整個動作欄不會出現 */
  onDelete?: (row: Trade) => void;
}

export default function TradesTable({ rows, onEdit, onDelete }: Props) {
  const brokerLabel = useBrokerLabel();
  const canAct = Boolean(onEdit || onDelete);

  if (rows.length === 0) {
    return (
      <div className="empty">
        {canAct ? '還沒有交易紀錄，點右上角「記一筆交易」。' : '還沒有交易紀錄。'}
      </div>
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
          const buy = r.side === 'buy';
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
                {/* 買賣別用漲紅跌綠以外的顏色 —— 這裡講的是方向不是損益，
                    借用 --up / --down 會讓人誤讀成賺賠 */}
                <span className="tag" style={{ marginLeft: 0 }}>
                  {buy ? '買進' : '賣出'}
                </span>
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
