import { useId, useMemo } from 'react';
import { Chips, Field, Select } from '../form';
import { CATEGORY_CHIP_MAX } from './constants';

/*
 * 固定收入／固定支出兩個規則視窗共用的欄位：分類 chips、執行期間（年＋月下拉）。
 */

interface MonthSelectsProps {
  /** 年份下拉的 id（欄名 `<label for>` 指向它） */
  id: string;
  /** 欄名；也拿來組兩個下拉的無障礙名稱（「開始月份年份」「開始月份月份」） */
  label: string;
  value: string;
  onChange: (value: string) => void;
  invalid?: boolean;
}

/**
 * 年＋月兩個下拉。刻意不用 `<input type="month">`：Safari／Firefox 的月份選擇器
 * 長得不一樣（或根本沒有），而這裡只需要「哪一年哪個月」。
 */
function MonthSelects({ id, label, value, onChange, invalid }: MonthSelectsProps) {
  const [selectedYear, selectedMonth] = value.split('-');
  const thisYear = new Date().getFullYear();
  const valueYear = Number(selectedYear) || thisYear;
  const firstYear = Math.min(thisYear - 10, valueYear);
  const lastYear = Math.max(thisYear + 20, valueYear);
  const years = Array.from({ length: lastYear - firstYear + 1 }, (_, index) => firstYear + index);
  const month = selectedMonth || '01';

  return (
    <div className="mf-month">
      <Select
        mono
        id={`${id}-year`}
        aria-label={`${label}年份`}
        aria-invalid={invalid || undefined}
        value={selectedYear}
        onChange={(event) => onChange(`${event.target.value}-${month}`)}
      >
        {years.map((year) => (
          <option key={year} value={year}>
            {year} 年
          </option>
        ))}
      </Select>
      <Select
        mono
        aria-label={`${label}月份`}
        aria-invalid={invalid || undefined}
        value={month}
        onChange={(event) => onChange(`${selectedYear}-${event.target.value}`)}
      >
        {Array.from({ length: 12 }, (_, index) => String(index + 1).padStart(2, '0')).map((m) => (
          <option key={m} value={m}>
            {Number(m)} 月
          </option>
        ))}
      </Select>
    </div>
  );
}

interface PeriodProps {
  startMonth: string;
  onStart: (value: string) => void;
  /** '' = 無期限 */
  endMonth: string;
  onEnd: (value: string) => void;
  /** 期間的錯誤（結束早於開始）：畫在兩格下面，結束月份那組下拉標成 aria-invalid */
  error?: string;
}

/** 執行期間：開始月份｜結束月份（「無期限」勾著時是一行說明，不是下拉） */
export function PeriodFields({ startMonth, onStart, endMonth, onEnd, error }: PeriodProps) {
  const base = `mf-period-${useId().replace(/:/g, '')}`;
  const openEnded = !endMonth;
  const errorId = error ? `${base}-error` : undefined;
  return (
    <fieldset className={error ? 'mf-period has-error' : 'mf-period'} aria-describedby={errorId}>
      <legend className="fm-label">執行期間</legend>
      <div className="rec-grid-2">
        <div className="fm-field">
          <div className="fm-label-row">
            <label className="fm-label" htmlFor={`${base}-start-year`}>
              開始月份
            </label>
          </div>
          <MonthSelects id={`${base}-start`} label="開始月份" value={startMonth} onChange={onStart} />
        </div>
        <div className="fm-field">
          <div className="fm-label-row">
            {openEnded ? (
              <span className="fm-label">結束月份</span>
            ) : (
              <label className="fm-label" htmlFor={`${base}-end-year`}>
                結束月份
              </label>
            )}
            <label className="mf-check mf-check-sm" htmlFor={`${base}-no-end`}>
              <input
                id={`${base}-no-end`}
                type="checkbox"
                className="mf-checkbox"
                checked={openEnded}
                onChange={(event) => onEnd(event.target.checked ? '' : startMonth)}
              />
              <span>無期限</span>
            </label>
          </div>
          {openEnded ? (
            <div className="mf-open-ended">持續執行，直到手動停用</div>
          ) : (
            <MonthSelects id={`${base}-end`} label="結束月份" value={endMonth} onChange={onEnd} invalid={Boolean(error)} />
          )}
        </div>
      </div>
      {error && (
        <div id={errorId} className="fm-error" role="alert">
          {error}
        </div>
      )}
    </fieldset>
  );
}

interface CategoryProps {
  categories: readonly string[];
  value: string;
  onChange: (value: string) => void;
}

/**
 * 固定收入的分類（只能從清單選）。`value` 不在清單裡（編輯一條用了舊分類的規則）
 * 時也會列出來，不會被悄悄換掉。
 *
 * 固定支出不用這個：它的分類可以自由輸入、後端給的建議清單有二十個，
 * 維持「輸入框 ＋ 建議清單」。
 */
export function CategoryField({ categories, value, onChange }: CategoryProps) {
  const listed = useMemo(() => {
    const options = Array.from(new Set(categories.map((c) => c.trim()).filter(Boolean)));
    const v = value.trim();
    return v && !options.includes(v) ? [...options, v] : options;
  }, [categories, value]);

  if (listed.length <= CATEGORY_CHIP_MAX) {
    return (
      <Field label="分類" kind="group" className="rec-field-chips">
        <Chips
          options={listed.map((c) => ({ value: c, label: c }))}
          value={value}
          onChange={(v) => {
            if (v) onChange(v);
          }}
        />
      </Field>
    );
  }

  return (
    <Field label="分類">
      <Select value={value} onChange={(e) => onChange(e.target.value)}>
        {listed.map((c) => (
          <option key={c} value={c}>
            {c}
          </option>
        ))}
      </Select>
    </Field>
  );
}
