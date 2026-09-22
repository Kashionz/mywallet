import type { ReactNode } from 'react';
import { shiftMonth } from '../../selectors/dates';
import { hasOtherYears, stepYear } from '../../selectors/trades';

interface StepperProps {
  /** 整組的無障礙名稱（「月份」「年份」） */
  label: string;
  prevLabel: string;
  nextLabel: string;
  canPrev: boolean;
  canNext: boolean;
  onPrev: () => void;
  onNext: () => void;
  className?: string;
  children: ReactNode;
}

/**
 * 「‹ 標籤 ›」：前後一步的切換（收支與帳戶的月份、交易紀錄與股息的年份）。
 * 到頭的那一邊 disabled，不會翻進沒有資料的地方。
 */
export default function Stepper({
  label,
  prevLabel,
  nextLabel,
  canPrev,
  canNext,
  onPrev,
  onNext,
  className = '',
  children,
}: StepperProps) {
  return (
    <span className={`wb-stepper ${className}`.trim()} role="group" aria-label={label}>
      <button type="button" className="wb-step" aria-label={prevLabel} disabled={!canPrev} onClick={onPrev}>
        ‹
      </button>
      <span>{children}</span>
      <button type="button" className="wb-step" aria-label={nextLabel} disabled={!canNext} onClick={onNext}>
        ›
      </button>
    </span>
  );
}

interface MonthProps {
  /** YYYY-MM */
  month: string;
  /** 最早可以翻到的月（通常是最早有紀錄的月） */
  min: string;
  /** 最晚可以翻到的月（通常是本月） */
  max: string;
  onChange: (month: string) => void;
  className?: string;
  children: ReactNode;
}

/**
 * 「‹ 9 月 ›」：往前翻到最早有紀錄的月、往後到本月（或更晚有紀錄的月）。
 * 一次看一個月，跟 hero 的月合計對得上。收支 › 流水與資金 › 帳戶共用。
 */
export function MonthStepper({ month, min, max, onChange, className, children }: MonthProps) {
  return (
    <Stepper
      label="月份"
      prevLabel="上個月"
      nextLabel="下個月"
      canPrev={month > min}
      canNext={month < max}
      onPrev={() => onChange(shiftMonth(month, -1))}
      onNext={() => onChange(shiftMonth(month, 1))}
      className={className}
    >
      {children}
    </Stepper>
  );
}

interface YearProps {
  /** 有資料的年份（新到舊，今年一定在裡面） */
  years: readonly string[];
  year: string;
  onChange: (year: string) => void;
}

/**
 * ‹ 2026 ›：只在有資料的年份之間跳。設計稿只畫了「今年」—— 只有一個年份
 * 可看時整個不顯示，版面跟設計稿一模一樣；有去年的紀錄才長出來。
 */
export function YearStepper({ years, year, onChange }: YearProps) {
  if (!hasOtherYears(years, year)) return null;
  const earlier = stepYear(years, year, -1);
  const later = stepYear(years, year, 1);
  return (
    <Stepper
      label="年份"
      prevLabel="上一年"
      nextLabel="下一年"
      canPrev={Boolean(earlier)}
      canNext={Boolean(later)}
      onPrev={() => earlier && onChange(earlier)}
      onNext={() => later && onChange(later)}
      className="wb-stepper-year"
    >
      <span className="num">{year}</span>
    </Stepper>
  );
}
