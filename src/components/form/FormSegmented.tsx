import type { ReactNode } from 'react';
import SegThumb from '../wb/SegThumb';
import { cx } from './cx';
import { onRadioKey, tabStop } from './roving';

export interface SegmentOption<T extends string = string> {
  value: T;
  label: ReactNode;
  /** 第二行小字（設定的「台股慣例」「國際慣例」） */
  sub?: ReactNode;
  /**
   * 選中時的字色：`'up'`／`'down'` 只給買賣別（漲跌慣例色），`'accent'` 給其他要強調的。
   * 省略 = 主文字色。
   */
  tone?: 'up' | 'down' | 'accent';
  disabled?: boolean;
  title?: string;
}

export interface FormSegmentedProps<T extends string = string> {
  options: readonly SegmentOption<T>[];
  value: T;
  onChange: (value: T) => void;
  disabled?: boolean;
  id?: string;
  'aria-label'?: string;
  'aria-labelledby'?: string;
  'aria-describedby'?: string;
  'aria-invalid'?: boolean;
  className?: string;
}

/**
 * 表單裡的兩／三段切換（買進／賣出、紅漲綠跌／綠漲紅跌）。
 *
 * 底 rgba(60,60,67,.07)、padding 2px、圓角 9px；選中片白底 ＋ 一點陰影、650。
 * 跟頁面上的 `wb/Segmented`（藥丸、篩選用、aria-pressed）不同：這是表單的**值**，
 * 所以是 radiogroup，方向鍵移動並選取。
 */
export default function FormSegmented<T extends string = string>({
  options,
  value,
  onChange,
  disabled = false,
  id,
  className,
  ...aria
}: FormSegmentedProps<T>) {
  const values = options.map((o) => o.value);
  const enabled = (v: T) => !disabled && !options.find((o) => o.value === v)?.disabled;
  const stop = tabStop(values, value, enabled);
  const twoLine = options.some((o) => o.sub != null);

  return (
    <div
      id={id}
      role="radiogroup"
      className={cx('fm-seg', twoLine && 'is-two-line', className)}
      aria-disabled={disabled || undefined}
      onKeyDown={(e) => onRadioKey(e, values, value, enabled, onChange)}
      {...aria}
    >
      <SegThumb activeSelector=".fm-seg-opt.is-on" dep={value} />
      {options.map((o) => {
        const on = o.value === value;
        return (
          <button
            key={o.value}
            type="button"
            role="radio"
            aria-checked={on}
            data-value={o.value}
            title={o.title}
            className={cx('fm-seg-opt', on && 'is-on', o.tone && `tone-${o.tone}`)}
            tabIndex={o.value === stop ? 0 : -1}
            disabled={disabled || o.disabled}
            onClick={() => {
              if (!on) onChange(o.value);
            }}
          >
            <span className="fm-seg-label">{o.label}</span>
            {o.sub != null && <span className="fm-seg-sub">{o.sub}</span>}
          </button>
        );
      })}
    </div>
  );
}
