import { useState } from 'react';
import { isoYear, shownYear } from '../selectors/dates';

/**
 * 交易紀錄與股息（桌機、手機）的年份切換：預設今年；選的那一年已經沒有資料了
 * （往年唯一一筆被刪掉）就退回今年（`shownYear`）。
 *
 * `yearsOf(今年)` 回有資料的年份（新到舊，今年一定在 —— `yearsWithData`）。
 */
export function useYearPicker(yearsOf: (currentYear: string) => string[]) {
  const current = isoYear(new Date());
  const [picked, setYear] = useState(current);
  const years = yearsOf(current);
  return { current, years, year: shownYear(years, picked, current), setYear };
}
