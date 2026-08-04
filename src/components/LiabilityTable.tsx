import { motion } from 'motion/react';
import type { CashRow, Liability } from '../types';
import { money } from '../format';
import { listItem, springPop, staggerDelay } from '../motion';

interface Props {
  rows: Liability[];
  cash: CashRow[];
  onEdit?: (row: Liability) => void;
  onDelete?: (row: Liability) => void;
}

const KIND_LABEL: Record<Liability['kind'], string> = { card: '信用卡', loan: '貸款' };

export default function LiabilityTable({ rows, cash, onEdit, onDelete }: Props) {
  const canAct = Boolean(onEdit || onDelete);
  const cashName = (id: string) => cash.find((c) => c.id === id)?.institution ?? '';

  if (rows.length === 0) {
    return <div className="empty">還沒有負債。貸款與信用卡的未償餘額都記在這裡。</div>;
  }

  return (
    <table className="table">
      <thead>
        <tr>
          <th>名稱</th>
          <th>種類</th>
          <th className="num">餘額</th>
          <th className="num">台幣值</th>
          <th className="num">年利率</th>
          <th className="num">月付</th>
          <th className="num">期數</th>
          <th>繳款日</th>
          <th>扣款帳戶</th>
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
            <td>
              <div className="sym">
                <span className="n">{r.institution}</span>
                <span className="c">{r.currency}</span>
              </div>
            </td>
            <td>
              <span className="tag" style={{ marginLeft: 0 }}>
                {KIND_LABEL[r.kind]}
              </span>
            </td>
            {/* 負債一律中性色。--up / --down 是台股漲跌慣例，不是好壞的通用語意 */}
            <td className="num">{money(r.balance)}</td>
            <td className="num" style={{ color: 'var(--ink-2)' }}>
              {money(r.twdValue)}
            </td>
            <td className="num">{r.rate > 0 ? `${r.rate}%` : '—'}</td>
            <td className="num">{r.monthlyPayment > 0 ? money(r.monthlyPayment) : '—'}</td>
            <td className="num">{r.termMonths > 0 ? `${r.termMonths} 期` : '—'}</td>
            <td>{r.dueDay > 0 ? `每月 ${r.dueDay} 號` : '—'}</td>
            <td style={{ color: 'var(--ink-3)', fontSize: 12 }}>
              {r.cashId ? cashName(r.cashId) || r.cashId : '未指定'}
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
