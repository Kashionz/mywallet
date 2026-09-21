import { motion } from 'motion/react';
import type { Expense } from '../types';
import { money2 } from '../format';
import { useIsMobile } from '../hooks/useMediaQuery';
import { listItem, listTween, staggerDelay } from '../motion';
import CardList from './list/CardList';
import CardMeta from './list/CardMeta';
import CardRow from './list/CardRow';
import IconButton from './IconButton';

interface Props {
  rows: Expense[];
  onEdit?: (row: Expense) => void;
  onDelete?: (row: Expense) => void;
}

export default function ExpenseTable({ rows, onEdit, onDelete }: Props) {
  const isMobile = useIsMobile();
  const canAct = Boolean(onEdit || onDelete);

  if (!rows.length) return <div className="empty">還沒有符合條件的消費紀錄。</div>;

  if (isMobile) {
    return (
      <CardList>
        {rows.map((row, index) => (
          <CardRow
            key={row.id}
            index={index}
            title={<span className="expense-card-title">{row.title}</span>}
            subtitle={`${row.date} · ${row.category}`}
            primary={money2(row.amount)}
            secondary={row.currency}
            meta={<CardMeta items={[
              { label: '商家', value: row.merchant || '—' },
              { label: '備註', value: row.note || '—' },
            ]} />}
            actions={canAct ? <div className="row-actions">
              {onEdit && <IconButton label="編輯" icon="edit" onClick={() => onEdit(row)} />}
              {onDelete && <IconButton label="刪除" icon="trash" onClick={() => onDelete(row)} />}
            </div> : null}
          />
        ))}
      </CardList>
    );
  }

  return (
    <table className="table expense-table">
      <colgroup>
        <col className="expense-col-date" />
        <col className="expense-col-title" />
        <col className="expense-col-category" />
        <col className="expense-col-merchant" />
        <col className="expense-col-amount" />
        <col className="expense-col-note" />
        {canAct && <col className="expense-col-actions" />}
      </colgroup>
      <thead><tr>
        <th>日期</th><th>項目</th><th>分類</th><th>商家</th><th className="num">金額</th><th>備註</th>
        {canAct && <th style={{ width: onEdit && onDelete ? 72 : 44 }} />}
      </tr></thead>
      <tbody>
        {rows.map((row, index) => (
          <motion.tr key={row.id} variants={listItem} initial="initial" animate="animate" transition={{ ...listTween, delay: staggerDelay(index) }}>
            <td style={{ fontFamily: 'var(--mono)', fontSize: 11.5 }}>{row.date}</td>
            <td className="expense-title-cell" title={row.title}>
              <div className="sym"><span className="n">{row.title}</span></div>
            </td>
            <td><span className="tag" style={{ marginLeft: 0 }}>{row.category}</span></td>
            <td className="expense-compact-cell" title={row.merchant || undefined}>{row.merchant || '—'}</td>
            <td className="num">{money2(row.amount)} <span className="sub">{row.currency}</span></td>
            <td className="expense-compact-cell" title={row.note || undefined}>{row.note || '—'}</td>
            {canAct && <td><div className="row-actions">
              {onEdit && <IconButton label="編輯" icon="edit" onClick={() => onEdit(row)} />}
              {onDelete && <IconButton label="刪除" icon="trash" onClick={() => onDelete(row)} />}
            </div></td>}
          </motion.tr>
        ))}
      </tbody>
    </table>
  );
}
