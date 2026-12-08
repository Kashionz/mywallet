import { motion, useReducedMotion } from 'motion/react';
import { useLastVisit } from '../../../lastVisit';
import { easeOutSoft } from '../../../motion';
import { useTotalsHidden } from '../../../privacy';
import { sinceLastVisit } from '../../../selectors/sinceLastVisit';

const ENTER = { duration: 0.4, ease: easeOutSoft };

/**
 * 淨資產底下的「自上次查看 +NT$12,345 · 12/07 21:30」（桌機總覽 hero、手機 hero）。
 *
 * - 中性色：淨資產的變化不是損益（記一筆支出、還款也會動），不套 `--up`／`--down`；
 * - 隱藏總資產時整行不出現（差額一樣洩漏金額）；
 * - 出現時淡入 ＋ 往上 4px 一次；輪詢換數字只換字，不重播。
 */
export default function SinceLastVisit({ netWorth, className }: { netWorth: number | null; className?: string }) {
  const prev = useLastVisit(netWorth);
  const hidden = useTotalsHidden();
  const reduce = useReducedMotion();
  const info = hidden ? null : sinceLastVisit(prev, netWorth, new Date());
  if (!info) return null;
  const still = import.meta.env.MODE === 'test';
  return (
    <motion.p
      className={`slv${className ? ` ${className}` : ''}`}
      title={`跟這台裝置上次看總覽時（${info.when}）的淨資產相比`}
      initial={still ? false : reduce ? { opacity: 0 } : { opacity: 0, y: 4 }}
      animate={{ opacity: 1, y: 0 }}
      transition={ENTER}
    >
      自上次查看 <span className="num">{info.amount}</span>
      {' · '}
      <span className="num">{info.when}</span>
    </motion.p>
  );
}
