import { motion } from 'motion/react';
import type { CashRow } from '../types';
import { formatFxRateToTwd, money, money2 } from '../format';
import { useIsMobile } from '../hooks/useMediaQuery';
import { listItem, listTween, staggerDelay } from '../motion';
import CardList from './list/CardList';
import CardMeta from './list/CardMeta';
import CardRow from './list/CardRow';

interface Props {
  rows: CashRow[];
  total: number;
  onEdit?: (row: CashRow) => void;
  onDelete?: (row: CashRow) => void;
}

export default function CashTable({ rows, total, onEdit, onDelete }: Props) {
  const isMobile = useIsMobile();
  const editable = Boolean(onEdit && onDelete);

  if (rows.length === 0) {
    return (
      <div className="empty">
        {editable ? '還沒有現金帳戶，點右上角「新增帳戶」。' : '還沒有現金帳戶。'}
      </div>
    );
  }

  if (isMobile) {
    return (
      <CardList>
        {rows.map((r, i) => (
          <CardRow
            key={r.id}
            index={i}
            title={r.institution}
            subtitle={r.note || r.currency}
            primary={money(r.twdValue)}
            secondary={`${total > 0 ? ((r.twdValue / total) * 100).toFixed(1) : '0.0'}%`}
            meta={
              <CardMeta
                items={[
                  {
                    label: '餘額',
                    value:
                      r.currency === 'TWD' ? money(r.amount) : `${money2(r.amount)} ${r.currency}`,
                  },
                  {
                    label: '匯率',
                    value:
                      r.currency === 'TWD' ? '—' : formatFxRateToTwd(r.currency, r.rate),
                  },
                ]}
              />
            }
            actions={
              editable ? (
                <div className="row-actions">
                  <button className="btn ghost icon" title="編輯" onClick={() => onEdit?.(r)}>
                    ✎
                  </button>
                  <button className="btn ghost icon" title="刪除" onClick={() => onDelete?.(r)}>
                    ✕
                  </button>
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
            transition={{ ...listTween, delay: staggerDelay(i) }}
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
