import { motion } from 'motion/react';
import type { StockRow } from '../types';
import { money, pctParen, signed, trendClass } from '../format';
import { listItem, listTween, staggerDelay } from '../motion';
import MotionPanel from './MotionPanel';

/**
 * 總覽用的持股概覽。
 *
 * 只給「哪幾檔、佔多少、賺賠多少」，明細留在台股持股頁。按市值排序，
 * 超過 MAX 檔就收起來，避免總覽被單一面板吃掉。
 */

const MAX = 6;

interface Props {
  rows: StockRow[];
  total: number;
  onOpen: () => void;
}

export default function HoldingsBrief({ rows, total, onOpen }: Props) {
  const sorted = [...rows].sort((a, b) => b.marketValue - a.marketValue);
  const shown = sorted.slice(0, MAX);
  const rest = sorted.length - shown.length;

  return (
    <MotionPanel index={2}>
      <div className="panel-head">
        <h2>持股概覽</h2>
        <span className="sub">{rows.length} 檔</span>
        <span className="grow" />
        <button className="btn" onClick={onOpen}>
          明細
        </button>
      </div>

      {shown.length === 0 ? (
        <div className="empty">還沒有持股。</div>
      ) : (
        <div className="brief">
          {shown.map((r, i) => (
            <motion.div
              className="brief-row"
              key={r.id}
              variants={listItem}
              initial="initial"
              animate="animate"
              transition={{ ...listTween, delay: staggerDelay(i) }}
            >
              <div className="brief-name">
                <span className="n">{r.name}</span>
                <span className="c">{r.symbol}</span>
              </div>

              <div className="brief-bar" aria-hidden="true">
                <span
                  style={{ width: `${total > 0 ? (r.marketValue / total) * 100 : 0}%` }}
                />
              </div>

              <div className="brief-value">
                <span className="v">{money(r.marketValue)}</span>
                <span className="p">
                  {total > 0 ? ((r.marketValue / total) * 100).toFixed(1) : '0.0'}%
                </span>
              </div>

              <div className={`brief-pl ${trendClass(r.unrealized)}`}>
                {signed(r.unrealized)} <span className="pct-in">{pctParen(r.unrealizedPct)}</span>
              </div>
            </motion.div>
          ))}

          {rest > 0 && <div className="brief-more">另有 {rest} 檔</div>}
        </div>
      )}
    </MotionPanel>
  );
}
