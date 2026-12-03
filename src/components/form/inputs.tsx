import type { ComponentPropsWithRef } from 'react';
import { cx } from './cx';
import DateInput from './DateInput';
import SelectInput from './SelectInput';

export interface TextInputProps extends ComponentPropsWithRef<'input'> {
  /** 等寬字（日期、代號）。數字請用 NumberInput */
  mono?: boolean;
}

/**
 * 一般輸入框：padding 8px 11px、圓角 9px、底 rgba(255,255,255,.9)、13px。
 * 其餘屬性原樣傳給 `<input>`（React 19 的 ref 也是一般 prop）。
 */
export function TextInput({ className, mono = false, type = 'text', ...rest }: TextInputProps) {
  // 日期：原生輸入框＋自己畫的月曆（系統的月曆沒辦法改樣式）。呼叫端不用改
  if (type === 'date') return <DateInput className={cx(mono && 'fm-mono', className)} {...rest} />;
  return <input type={type} className={cx('fm-input', mono && 'fm-mono', className)} {...rest} />;
}

export interface NumberInputProps extends Omit<ComponentPropsWithRef<'input'>, 'type'> {
  /** 650 字重（金額欄） */
  emphasis?: boolean;
}

/**
 * 數字輸入：右對齊、`--mono` + tabular-nums。值一律是字串（使用者可能打到一半、
 * 帶千分位），解析交給呼叫端。
 *
 * `readOnly` 會換成唯讀底（rgba(60,60,67,.05)）—— 設計稿的「手續費」那格。
 * 預設 `inputMode="decimal"`，股數這種整數欄位自己傳 `inputMode="numeric"`。
 */
export function NumberInput({ className, emphasis = false, readOnly, inputMode = 'decimal', ...rest }: NumberInputProps) {
  return (
    <input
      type="text"
      inputMode={inputMode}
      autoComplete="off"
      readOnly={readOnly}
      className={cx('fm-input', 'fm-num', emphasis && 'is-emphasis', readOnly && 'is-readonly', className)}
      {...rest}
    />
  );
}

export interface SelectProps extends ComponentPropsWithRef<'select'> {
  /** 等寬字（年月、代號這類對齊比較重要的下拉） */
  mono?: boolean;
}

/**
 * 原生下拉，套 `fm-input fm-select` 的樣式。
 *
 * 刻意包一層而不是每個呼叫端自己寫 `<select className="fm-input fm-select">`：
 * `...rest` 放在最後，`Field` 用 `cloneElement` 補上的 id／aria-describedby／
 * aria-invalid 才會一致地落在控制項上。
 */
export function Select({ className, mono = false, ...rest }: SelectProps) {
  // 原生 select ＋ 自己畫的清單（SelectInput）：系統的下拉清單沒辦法改樣式
  return <SelectInput className={cx('fm-input', 'fm-select', mono && 'fm-mono', className)} wrapClassName="is-block" {...rest} />;
}

export type TextareaProps = ComponentPropsWithRef<'textarea'>;

/** 多行輸入（備註），同樣讓 `Field` 的 aria-* 落得進來 */
export function Textarea({ className, ...rest }: TextareaProps) {
  return <textarea className={cx('fm-input', 'fm-textarea', className)} {...rest} />;
}
