import type { ComponentPropsWithRef } from 'react';
import { cx } from './cx';

export interface TextInputProps extends ComponentPropsWithRef<'input'> {
  /** 等寬字（日期、代號）。數字請用 NumberInput */
  mono?: boolean;
}

/**
 * 一般輸入框：padding 8px 11px、圓角 9px、底 rgba(255,255,255,.9)、13px。
 * 其餘屬性原樣傳給 `<input>`（React 19 的 ref 也是一般 prop）。
 */
export function TextInput({ className, mono = false, type = 'text', ...rest }: TextInputProps) {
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
