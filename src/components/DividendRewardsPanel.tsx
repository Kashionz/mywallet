import { motion } from 'motion/react';
import type { DividendReward } from '../types';
import { money } from '../format';
import { useIsMobile } from '../hooks/useMediaQuery';
import { listItem, listTween, staggerDelay } from '../motion';
import CardList from './list/CardList';
import CardMeta from './list/CardMeta';
import CardRow from './list/CardRow';

interface Props {
  rows: DividendReward[];
  canEdit: boolean;
  onClaim?: (row: DividendReward) => void;
  onDiscard?: (row: DividendReward) => void;
}

export default function DividendRewardsPanel({ rows, canEdit, onClaim, onDiscard }: Props) {
  const isMobile = useIsMobile();

  if (rows.length === 0) {
    return (
      <div className="empty">
        還沒有待領。按「＋ 新增」掛進佇列，再點領取選帳戶。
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
            subtitle={r.symbol}
            primary={
              <span style={{ color: 'var(--accent)', fontWeight: 700 }}>{money(r.amount)}</span>
            }
            meta={
              r.note ? (
                <CardMeta items={[{ label: '備註', value: r.note }]} />
              ) : null
            }
            actions={
              canEdit ? (
                <div className="row-actions">
                  {onClaim && (
                    <button className="btn primary" onClick={() => onClaim(r)}>
                      領取
                    </button>
                  )}
                  {onDiscard && (
                    <button className="btn ghost icon" title="丟棄" onClick={() => onDiscard(r)}>
                      <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden>
                        <path
                          d="M4 4l8 8M12 4l-8 8"
                          stroke="currentColor"
                          strokeWidth="1.6"
                          strokeLinecap="round"
                        />
                      </svg>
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

  // 半寬並排：備註併進副標，操作欄收窄
  return (
    <table className="table">
      <thead>
        <tr>
          <th>股票</th>
          <th className="num">金額</th>
          {canEdit && <th style={{ width: 100 }} />}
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
                  {r.symbol}
                  {r.note ? ` · ${r.note}` : ''}
                </span>
              </div>
            </td>
            <td className="num" style={{ color: 'var(--accent)', fontWeight: 700 }}>
              {money(r.amount)}
            </td>
            {canEdit && (
              <td>
                <div className="row-actions">
                  {onClaim && (
                    <button className="btn primary" onClick={() => onClaim(r)}>
                      領取
                    </button>
                  )}
                  {onDiscard && (
                    <button className="btn ghost icon" title="丟棄" onClick={() => onDiscard(r)}>
                      <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden>
                        <path
                          d="M4 4l8 8M12 4l-8 8"
                          stroke="currentColor"
                          strokeWidth="1.6"
                          strokeLinecap="round"
                        />
                      </svg>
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
