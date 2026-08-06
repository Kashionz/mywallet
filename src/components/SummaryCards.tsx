import { useState } from 'react';
import { motion } from 'motion/react';
import type { StockRow, Totals } from '../types';
import { money, pctParen, signed, trendClass } from '../format';
import { loadIncludeDividends, saveIncludeDividends } from '../prefs';
import { hoverLift, listItem, listTween, staggerDelay, tapPress } from '../motion';
import AnimatedNumber from './AnimatedNumber';

interface Props {
  t: Totals;
  rows: StockRow[];
}

export default function SummaryCards({ t, rows }: Props) {
  // 只影響這張卡的顯示基準，存這台電腦
  const [withDividends, setWithDividends] = useState(loadIncludeDividends);

  const toggle = () => {
    const next = !withDividends;
    setWithDividends(next);
    saveIncludeDividends(next);
  };

  const value = withDividends ? t.totalPl : t.unrealized;
  const ratio = withDividends ? t.totalPlPct : t.unrealizedPct;

  // 今日損益主要是哪一檔造成的。沒有即時報價的檔位 dayPl 是 null，跳過。
  const mover = rows
    .filter((r): r is StockRow & { dayPl: number } => typeof r.dayPl === 'number' && r.dayPl !== 0)
    .sort((a, b) => Math.abs(b.dayPl) - Math.abs(a.dayPl))[0];

  let cardIndex = 0;
  const cardMotion = (i: number) => ({
    variants: listItem,
    initial: 'initial' as const,
    animate: 'animate' as const,
    transition: { ...listTween, delay: staggerDelay(i) },
    whileHover: hoverLift,
  });

  return (
    <div className="cards">
      <motion.div className="card" {...cardMotion(cardIndex++)}>
        <div className="k">總資產</div>
        <div className="v">
          <AnimatedNumber value={t.total} />
        </div>
        <div className="s">台股 {money(t.stockMarketValue)} ／ 現金 {money(t.cashTwd)}</div>
      </motion.div>

      {/* 負債為 0 時整張卡不顯示 —— 沒有負債的人不需要看到一行 0 */}
      {t.liabilities > 0 && (
        <motion.div className="card" {...cardMotion(cardIndex++)}>
          <div className="k">淨資產</div>
          <div className="v">
            <AnimatedNumber value={t.netWorth} />
          </div>
          <div className="s">
            總資產 {money(t.total)} ／ 負債 {money(t.liabilities)}
          </div>
        </motion.div>
      )}

      <motion.div className="card" {...cardMotion(cardIndex++)}>
        <div className="k">
          {withDividends ? '含息報酬' : '未實現損益'}
          <motion.button
            type="button"
            className="card-toggle"
            aria-pressed={withDividends}
            title={withDividends ? '切回不含息的未實現損益' : '切換為含已領股利的報酬'}
            onClick={toggle}
            whileTap={tapPress}
          >
            含息
          </motion.button>
        </div>
        <div className={`v ${trendClass(value)}`}>
          <span className="v-main">
            <AnimatedNumber value={value} signed />
            <span className="pct-in">{pctParen(ratio)}</span>
          </span>
        </div>
        <div className="s">
          {withDividends ? (
            <>股利 {money(t.dividends)}</>
          ) : (
            <>
              扣費後{' '}
              <span className={trendClass(t.netUnrealized)}>{signed(t.netUnrealized)}</span>
            </>
          )}
        </div>
      </motion.div>

      <motion.div className="card" {...cardMotion(cardIndex++)}>
        <div className="k">今日損益</div>
        <div className={`v ${trendClass(t.dayPl)}`}>
          <span className="v-main">
            <AnimatedNumber value={t.dayPl} signed />
            <span className="pct-in">{pctParen(t.dayPlPct)}</span>
          </span>
        </div>
        <div className="s">
          {mover ? (
            <>
              主要來自 {mover.name}{' '}
              <span className={trendClass(mover.dayPl)}>{signed(mover.dayPl)}</span>
            </>
          ) : (
            <>昨收 {money(t.total - t.dayPl)}</>
          )}
        </div>
      </motion.div>

      <motion.div className="card" {...cardMotion(cardIndex++)}>
        <div className="k">投入成本</div>
        <div className="v">
          <AnimatedNumber value={t.stockCostValue} />
        </div>
        <div className="s">
          持股比重 {t.total > 0 ? ((t.stockMarketValue / t.total) * 100).toFixed(1) : '0.0'}%
        </div>
      </motion.div>
    </div>
  );
}
