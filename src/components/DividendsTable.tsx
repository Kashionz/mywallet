import { motion } from 'motion/react';
import type { Dividend } from '../types';
import { money } from '../format';
import { useIsMobile } from '../hooks/useMediaQuery';
import { listItem, listTween, staggerDelay } from '../motion';
import CardList from './list/CardList';
import CardMeta from './list/CardMeta';
import CardRow from './list/CardRow';

interface Props {
  rows: Dividend[];
  onDelete?: (row: Dividend) => void;
}

export default function DividendsTable({ rows, onDelete }: Props) {
  const isMobile = useIsMobile();

  if (rows.length === 0) {
    return (
      <div className="empty">
        還沒有股息紀錄。從「待領股息」領取後會出現在這裡。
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
            title={r.name || r.symbol}
            subtitle={`${r.date} · ${r.symbol}`}
            primary={money(r.amount)}
            meta={
              <CardMeta
                items={[
                  { label: '入帳', value: r.cashInstitution || r.cashId },
                  { label: '備註', value: r.note || '—' },
                ]}
              />
            }
            actions={
              onDelete ? (
                <div className="row-actions">
                  <button className="btn ghost icon" title="刪除" onClick={() => onDelete(r)}>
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

  // 與待領並排時半寬，欄位收斂：日期併進股票副標，備註省略（卡片列仍有）
  return (
    <table className="table">
      <thead>
        <tr>
          <th>股票</th>
          <th>入帳</th>
          <th className="num">實領</th>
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
            <td>
              <div className="sym">
                <span className="n">{r.name || r.symbol}</span>
                <span className="c">
                  {r.date} · {r.symbol}
                </span>
              </div>
            </td>
            <td style={{ color: 'var(--ink-3)', fontSize: 12 }}>
              {r.cashInstitution || r.cashId}
            </td>
            <td className="num">{money(r.amount)}</td>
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
