import type { ReactNode } from 'react';
import { shiftMonth } from '../../../selectors/dates';

interface Props {
  month: string;
  min: string;
  max: string;
  onChange: (month: string) => void;
  children: ReactNode;
  className?: string;
}

/**
 * 「‹ 9 月 ›」：往前翻到最早有紀錄的月、往後到本月（或更晚有紀錄的月）。
 * 取代舊流水頁的年度下拉 —— 一次看一個月，跟 hero 的月合計對得上。
 * 樣式沿用資金 › 帳戶的月份切換（.af-month / .af-step）。
 */
export default function MonthStepper({ month, min, max, onChange, children, className = '' }: Props) {
  return (
    <span className={`af-month ${className}`.trim()}>
      <button
        type="button"
        className="af-step"
        aria-label="上個月"
        disabled={month <= min}
        onClick={() => onChange(shiftMonth(month, -1))}
      >
        ‹
      </button>
      <span>{children}</span>
      <button
        type="button"
        className="af-step"
        aria-label="下個月"
        disabled={month >= max}
        onClick={() => onChange(shiftMonth(month, 1))}
      >
        ›
      </button>
    </span>
  );
}
