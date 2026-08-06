import { motion } from 'motion/react';
import type { CashRow, Liability } from '../types';
import { money } from '../format';
import { useIsMobile } from '../hooks/useMediaQuery';
import { listItem, listTween, staggerDelay } from '../motion';
import CardList from './list/CardList';
import CardMeta from './list/CardMeta';
import CardRow from './list/CardRow';
import LiabilityKindBadge from './LiabilityKindBadge';

interface Props {
  rows: Liability[];
  cash: CashRow[];
  onEdit?: (row: Liability) => void;
  onDelete?: (row: Liability) => void;
}

export default function LiabilityTable({ rows, cash, onEdit, onDelete }: Props) {
  const isMobile = useIsMobile();
  const canAct = Boolean(onEdit || onDelete);
  const cashName = (id: string) => cash.find((c) => c.id === id)?.institution ?? '';

  if (rows.length === 0) {
    return <div className="empty">還沒有負債。貸款與信用卡的未償餘額都記在這裡。</div>;
  }

  if (isMobile) {
    return (
      <CardList>
        {rows.map((r, i) => (
          <CardRow
            key={r.id}
            index={i}
            title={r.institution}
            subtitle={
              <>
                <LiabilityKindBadge kind={r.kind} /> {r.currency}
              </>
            }
            primary={money(r.balance)}
            secondary={r.currency === 'TWD' ? undefined : money(r.twdValue)}
            meta={
              <CardMeta
                items={[
                  { label: '年利率', value: r.rate > 0 ? `${r.rate}%` : '—' },
                  { label: '月付', value: r.monthlyPayment > 0 ? money(r.monthlyPayment) : '—' },
                  { label: '期數', value: r.termMonths > 0 ? `${r.termMonths} 期` : '—' },
                  { label: '繳款日', value: r.dueDay > 0 ? `每月 ${r.dueDay} 號` : '—' },
                  {
                    label: '扣款',
                    value: r.cashId ? cashName(r.cashId) || r.cashId : '未指定',
                  },
                  { label: '備註', value: r.note || '—' },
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
        ))}
      </CardList>
    );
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
            transition={{ ...listTween, delay: staggerDelay(i) }}
          >
            <td>
              <div className="sym">
                <span className="n">{r.institution}</span>
                <span className="c">{r.currency}</span>
              </div>
            </td>
            <td>
              <LiabilityKindBadge kind={r.kind} />
            </td>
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
