import { holdingCurrencyPrice, pct } from '../../format';
import { dailyCandle, trendOf } from '../../selectors/holdings';
import type { StockRow } from '../../types';

/** 持股表的單日 K 棒：影線是當日高低，實體是開盤到現價。 */
export default function DayCandle({ row }: { row: StockRow }) {
  const candle = dailyCandle(row);
  if (!candle) return <span className="day-candle empty">—</span>;

  const range = candle.high - candle.low;
  const y = (price: number) => range === 0 ? 11 : 2 + ((candle.high - price) / range) * 18;
  const top = Math.min(y(candle.open), y(candle.close));
  const bodyHeight = Math.max(2, Math.abs(y(candle.open) - y(candle.close)));

  return (
    <span className={`day-candle ${candle.trend}`} title={`開 ${holdingCurrencyPrice(candle.open, row)} · 高 ${holdingCurrencyPrice(candle.high, row)} · 低 ${holdingCurrencyPrice(candle.low, row)} · 現 ${holdingCurrencyPrice(candle.close, row)}`}>
      <svg viewBox="0 0 18 22" width="18" height="22" aria-hidden="true" focusable="false">
        <line x1="9" x2="9" y1={y(candle.high)} y2={y(candle.low)} stroke="currentColor" strokeWidth="1.5" />
        <rect x="5" y={top} width="8" height={bodyHeight} rx="1" fill="currentColor" />
      </svg>
      <span className={`day-candle-pct ${trendOf(candle.changePct)}`}>{pct(candle.changePct)}</span>
    </span>
  );
}
