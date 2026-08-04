import { motion } from 'motion/react';
import type { Repayment } from '../types';
import { money } from '../format';
import { listItem, springPop, staggerDelay } from '../motion';

interface Props {
  rows: Repayment[];
  onEdit?: (row: Repayment) => void;
  onDelete?: (row: Repayment) => void;
}

export default function RepaymentTable({ rows, onEdit, onDelete }: Props) {
  const canAct = Boolean(onEdit || onDelete);

  if (rows.length === 0) {
    return <div className="empty">還沒有還款紀錄。</div>;
  }

  return (
    <table className="table">
      <thead>
        <tr>
          <th>日期</th>
          <th>負債</th>
          <th>扣款帳戶</th>
          <th className="num">實付</th>
          <th className="num">其中利息</th>
          <th className="num">減本金</th>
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
              <div className="sym">
                <span className="n">{r.liabilityName || r.liabilityId}</span>
                <span className="c">{r.currency}</span>
              </div>
            </td>
            <td style={{ color: 'var(--ink-3)', fontSize: 12 }}>
              {r.cashId ? r.cashInstitution || r.cashId : '不動現金'}
            </td>
            {/* 還款金額不套 trendClass —— 這不是損益，沒有漲跌語意 */}
            <td className="num">{money(r.amount)}</td>
            <td className="num" style={{ color: 'var(--ink-3)' }}>
              {r.interest > 0 ? money(r.interest) : '—'}
            </td>
            <td className="num">{money(r.principal)}</td>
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
