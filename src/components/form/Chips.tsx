import type { ReactNode } from 'react';
import { cx } from './cx';
import { onRadioKey, tabStop } from './roving';

export interface ChipOption<T extends string = string> {
  value: T;
  label: ReactNode;
  /** 滑過時的說明（例如帳戶餘額） */
  title?: string;
  /** label 不是純文字時的無障礙名稱 */
  ariaLabel?: string;
  disabled?: boolean;
}

export interface ChipsProps<T extends string = string> {
  options: readonly ChipOption<T>[];
  /** 選中的值；`''`／null = 沒有選 */
  value: T | '' | null | undefined;
  onChange: (value: T | '') => void;
  /**
   * `'accent'`（預設）：選中 = --accent 12% 底 ＋ --accent 字。
   * `'accent2'`：用 --accent-2（設計稿的帳戶那排）。
   */
  variant?: 'accent' | 'accent2';
  /** 再點一次選中的那顆 = 取消選取（onChange('')）。選填欄位用 */
  deselectable?: boolean;
  disabled?: boolean;
  id?: string;
  'aria-label'?: string;
  'aria-labelledby'?: string;
  'aria-describedby'?: string;
  'aria-invalid'?: boolean;
  className?: string;
  /**
   * 接在 chips 後面、同一列（會換行）的東西 —— 「＋」鈕、自由輸入框。
   * 放在 radiogroup **外面**：radiogroup 裡只該有 radio。
   */
  children?: ReactNode;
}

/**
 * 單選 chip 組（藥丸，999px）。role=radiogroup，方向鍵移動並選取。
 *
 * 選中：`color-mix(in srgb, var(--accent) 12%, transparent)` 底 ＋ --accent 字 ＋ 600；
 * 未選：rgba(60,60,67,.06) 底 ＋ ink-3。
 */
export default function Chips<T extends string = string>({
  options,
  value,
  onChange,
  variant = 'accent',
  deselectable = false,
  disabled = false,
  id,
  className,
  children,
  ...aria
}: ChipsProps<T>) {
  const values = options.map((o) => o.value);
  const enabled = (v: T) => !disabled && !options.find((o) => o.value === v)?.disabled;
  const stop = tabStop(values, value, enabled);

  const group = (
    <div
      id={id}
      role="radiogroup"
      className={cx('fm-chips', variant === 'accent2' && 'is-accent2', children ? null : className)}
      aria-disabled={disabled || undefined}
      onKeyDown={(e) => onRadioKey(e, values, value, enabled, (v) => onChange(v))}
      {...aria}
    >
      {options.map((o) => {
        const on = o.value === value;
        return (
          <button
            key={o.value}
            type="button"
            role="radio"
            aria-checked={on}
            aria-label={o.ariaLabel}
            title={o.title}
            data-value={o.value}
            className={cx('fm-chip', on && 'is-on')}
            tabIndex={o.value === stop ? 0 : -1}
            disabled={disabled || o.disabled}
            onClick={() => {
              if (on) {
                if (deselectable) onChange('');
                return;
              }
              onChange(o.value);
            }}
          >
            {o.label}
          </button>
        );
      })}
    </div>
  );

  if (!children) return group;
  return (
    <div className={cx('fm-chips-line', className)}>
      {group}
      {children}
    </div>
  );
}
