import { motion } from 'motion/react';
import type { FxTransfer } from '../types';
import { formatCrossRate, money } from '../format';
import { listItem, springPop, staggerDelay } from '../motion';

interface Props {
  rows: FxTransfer[];
  onEdit?: (row: FxTransfer) => void;
  onDelete?: (row: FxTransfer) => void;
}

export default function FxTable({ rows, onEdit, onDelete }: Props) {
  const canAct = Boolean(onEdit || onDelete);

  if (rows.length === 0) {
    return (
      <div className="empty">
        {canAct ? '還沒有換匯／轉帳紀錄。' : '還沒有換匯／轉帳紀錄。'}
      </div>
    );
  }

  return (
    <table className="table">
      <thead>
        <tr>
          <th>日期</th>
          <th>類型</th>
          <th>轉出</th>
          <th>轉入</th>
          <th>匯率</th>
          <th>備註</th>
          {canAct && <th style={{ width: onEdit && onDelete ? 72 : 44 }} />}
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
            <td style={{ fontFamily: 'var(--mono)', fontSize: 11.5 }}>{r.date}</td>
            <td>
              <span className="tag" style={{ marginLeft: 0 }}>
                {r.isFx ? '換匯' : '轉帳'}
              </span>
            </td>
            <td>
              <div className="sym">
                <span className="n">
                  {money(r.fromAmount)} {r.fromCurrency}
                </span>
                <span className="c">{r.fromInstitution || r.fromCashId}</span>
              </div>
            </td>
            <td>
              <div className="sym">
                <span className="n">
                  {money(r.toAmount)} {r.toCurrency}
                </span>
                <span className="c">{r.toInstitution || r.toCashId}</span>
              </div>
            </td>
            <td style={{ fontFamily: 'var(--mono)', fontSize: 11.5 }}>
              {r.isFx ? formatCrossRate(r.fromCurrency, r.toCurrency, r.rate) : '—'}
            </td>
            <td style={{ color: 'var(--ink-3)', fontSize: 12 }}>{r.note || '—'}</td>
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
        ))}
      </tbody>
    </table>
  );
}
