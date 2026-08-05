import { motion } from 'motion/react';
import type { Dividend } from '../types';
import { money } from '../format';
import { listItem, listTween, staggerDelay } from '../motion';

interface Props {
  rows: Dividend[];
  onDelete?: (row: Dividend) => void;
}

export default function DividendsTable({ rows, onDelete }: Props) {
  if (rows.length === 0) {
    return (
      <div className="empty">
        還沒有股息紀錄。配息入帳時按「記一筆股息」，會自動加到現金與該檔已領股利。
      </div>
    );
  }

  return (
    <table className="table">
      <thead>
        <tr>
          <th>日期</th>
          <th>股票</th>
          <th>入帳帳戶</th>
          <th className="num">實領</th>
          <th>備註</th>
          {onDelete && <th style={{ width: 44 }} />}
        </tr>
      </thead>
      <tbody>
        {rows.map((r, i) => (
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
                <span className="n">{r.name || r.symbol}</span>
                <span className="c">{r.symbol}</span>
              </div>
            </td>
            <td style={{ color: 'var(--ink-3)', fontSize: 12 }}>
              {r.cashInstitution || r.cashId}
            </td>
            <td className="num">{money(r.amount)}</td>
            <td style={{ color: 'var(--ink-3)', fontSize: 12 }}>{r.note || '—'}</td>
            {onDelete && (
              <td>
                <div className="row-actions">
                  <button className="btn ghost icon" title="刪除" onClick={() => onDelete(r)}>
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
