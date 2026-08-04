import { motion } from 'motion/react';
import type { CashRow } from '../types';
import { formatFxRateToTwd, money, money2 } from '../format';
import { listItem, springPop, staggerDelay } from '../motion';

interface Props {
  rows: CashRow[];
  total: number;
  /** 省略代表唯讀（瀏覽器版），整個動作欄不會出現 */
  onEdit?: (row: CashRow) => void;
  onDelete?: (row: CashRow) => void;
}

export default function CashTable({ rows, total, onEdit, onDelete }: Props) {
  const editable = Boolean(onEdit && onDelete);

  if (rows.length === 0) {
    return (
      <div className="empty">
        {editable ? '還沒有現金帳戶，點右上角「新增帳戶」。' : '還沒有現金帳戶。'}
      </div>
    );
  }

  return (
    <table className="table">
      <thead>
        <tr>
          <th>帳戶</th>
          <th>幣別</th>
          <th>餘額</th>
          <th title="1 外幣合幾台幣">匯率</th>
          <th>台幣價值</th>
          <th>佔比</th>
          {editable && <th style={{ width: 70 }} />}
        </tr>
      </thead>
      <tbody>
        {rows.map((r, i) => (
          <motion.tr
            key={r.id}
            variants={listItem}
            initial="initial"
            animate="animate"
            transition={{ ...springPop, delay: staggerDelay(i) }}
          >
            <td>
              <div className="sym">
                <span className="n">{r.institution}</span>
                {r.note && <span className="c">{r.note}</span>}
              </div>
            </td>
            <td>
              <span className="tag" style={{ marginLeft: 0 }}>
                {r.currency}
              </span>
            </td>
            <td>{r.currency === 'TWD' ? money(r.amount) : money2(r.amount)}</td>
            <td style={{ color: 'var(--ink-3)' }}>
              {r.currency === 'TWD' ? '—' : formatFxRateToTwd(r.currency, r.rate)}
            </td>
            <td style={{ fontWeight: 600 }}>{money(r.twdValue)}</td>
            <td>
              {total > 0 ? ((r.twdValue / total) * 100).toFixed(1) : '0.0'}%
              <div className="bar">
                <span style={{ width: `${total > 0 ? (r.twdValue / total) * 100 : 0}%` }} />
              </div>
            </td>
            {editable && (
              <td>
                <div className="row-actions">
                  <button className="btn ghost icon" title="編輯" onClick={() => onEdit?.(r)}>
                    ✎
                  </button>
                  <button className="btn ghost icon" title="刪除" onClick={() => onDelete?.(r)}>
                    ✕
                  </button>
                </div>
              </td>
            )}
          </motion.tr>
        ))}
      </tbody>
    </table>
  );
}
