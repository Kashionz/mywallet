import { hasOtherYears, stepYear } from '../../../selectors/trades';

interface Props {
  /** 有資料的年份（新到舊，今年一定在裡面） */
  years: readonly string[];
  year: string;
  onChange: (year: string) => void;
}

/**
 * ‹ 2026 ›：只在有資料的年份之間跳。設計稿只畫了「今年」—— 只有一個年份
 * 可看時整個不顯示，版面跟設計稿一模一樣；有去年的紀錄才長出來。
 */
export default function YearStepper({ years, year, onChange }: Props) {
  if (!hasOtherYears(years, year)) return null;
  const earlier = stepYear(years, year, -1);
  const later = stepYear(years, year, 1);
  return (
    <span className="iv-year" role="group" aria-label="年份">
      <button
        type="button"
        className="iv-step"
        aria-label="上一年"
        disabled={!earlier}
        onClick={() => earlier && onChange(earlier)}
      >
        ‹
      </button>
      <span className="num">{year}</span>
      <button
        type="button"
        className="iv-step"
        aria-label="下一年"
        disabled={!later}
        onClick={() => later && onChange(later)}
      >
        ›
      </button>
    </span>
  );
}
