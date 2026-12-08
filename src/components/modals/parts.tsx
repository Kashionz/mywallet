import { useEffect, useRef, type ReactNode } from 'react';
import * as Dialog from 'radix-ui/dialog';
import { Chips, Field, NumberInput, Select, cx } from '../form';
import { groupDigits } from '../record/recordUtils';
import SelectInput from '../form/SelectInput';
import Button from '../Button';

/*
 * 記一筆以外的 Modal 共用的幾個小零件（樣式在 styles.css 的
 * `/* ===== phase4:modals ===== *\/` 區塊，class 一律 `mf-` 開頭；其餘沿用
 * 記一筆的 `fm-*`／`rec-*`）。
 */

/** 資料決定的選項（帳戶、負債）幾個以內用 chips；再多就換回原生下拉，免得一排排不完 */
export const CHIP_MAX = 6;

/** chips 裡代表「空值」那一顆的值（Chips 把 '' 當成「沒有選」） */
const NONE = '__none__';

export interface PickOption {
  value: string;
  label: string;
  /** 滑過時的說明（例如帳戶餘額）；下拉模式會接在選項文字後面 */
  title?: string;
  disabled?: boolean;
}

export interface PickFieldProps {
  label: ReactNode;
  options: readonly PickOption[];
  value: string;
  onChange: (value: string) => void;
  /** 空值也是一個選項（「不指定」「不動現金」）：chips 排第一顆、下拉是第一個選項 */
  noneLabel?: string;
  noneTitle?: string;
  /** 下拉模式、沒有 noneLabel 時的空選項（「請選擇」） */
  placeholder?: string;
  /** 選中色：帳戶用 `accent2`（跟記一筆的現金帳戶那排一樣） */
  variant?: 'accent' | 'accent2';
  /** 幾個以內用 chips（預設 CHIP_MAX） */
  max?: number;
  id?: string;
  hint?: ReactNode;
  error?: ReactNode;
  aside?: ReactNode;
  className?: string;
}

/**
 * 單選欄位：選項少（≤ `max`）是 chips（radiogroup），多了是原生下拉。
 *
 * 兩種模式送出去的值完全一樣（選項的 value，空值是 `''`），只有外觀不同 ——
 * 帳戶、負債的數量是使用者資料決定的，四、五個的時候一排 chips 最好選，
 * 二十個的時候下拉比較好找。
 */
export function PickField({
  label,
  options,
  value,
  onChange,
  noneLabel,
  noneTitle,
  placeholder,
  variant = 'accent',
  max = CHIP_MAX,
  id,
  hint,
  error,
  aside,
  className,
}: PickFieldProps) {
  const count = options.length + (noneLabel ? 1 : 0);

  if (count <= max) {
    const chips = [
      ...(noneLabel ? [{ value: NONE, label: noneLabel, title: noneTitle }] : []),
      ...options.map((o) => ({ value: o.value, label: o.label, title: o.title, disabled: o.disabled })),
    ];
    return (
      <Field label={label} kind="group" id={id} hint={hint} error={error} aside={aside} className={cx('mf-pick', className)}>
        <Chips
          variant={variant}
          options={chips}
          value={value ? value : noneLabel ? NONE : ''}
          onChange={(v) => onChange(v === NONE ? '' : v)}
        />
      </Field>
    );
  }

  return (
    <Field label={label} id={id} hint={hint} error={error} aside={aside} className={className}>
      <Select value={value} onChange={(e) => onChange(e.target.value)}>
        {noneLabel ? (
          <option value="">{noneLabel}</option>
        ) : placeholder ? (
          <option value="">{placeholder}</option>
        ) : null}
        {options.map((o) => (
          <option key={o.value} value={o.value} disabled={o.disabled}>
            {o.title ? `${o.label} · ${o.title}` : o.label}
          </option>
        ))}
      </Select>
    </Field>
  );
}

interface FooterProps {
  /** 送出的 `<form id>` —— 主鈕是 `type=submit form=`，Enter 也會送 */
  formId: string;
  busy: boolean;
  /** 主鈕停用（沒填完、試算有警告）。busy 時一律停用 */
  disabled?: boolean;
  /** 主鈕的字（「儲存」「記錄」「領取」） */
  label: string;
  /** busy 時的字，預設「儲存中…」 */
  busyLabel?: string;
  /** 左邊的一句話（這個動作**不會**做什麼） */
  note?: ReactNode;
  /** 放在左邊的次要動作（例如目標配置的「關閉建議」） */
  start?: ReactNode;
}

/** 操作列：左邊一句話或次要動作，右邊 取消（白）＋ 主鈕（--accent） */
export function FormFooter({ formId, busy, disabled = false, label, busyLabel = '儲存中…', note, start }: FooterProps) {
  return (
    <>
      {note && <span className="footer-note">{note}</span>}
      {start}
      <Dialog.Close asChild>
        <button type="button" className="btn" disabled={busy}>
          取消
        </button>
      </Dialog.Close>
      {/* busy：字不換（寬度不變）、轉圈置中，busyLabel 是報讀器念的名稱 */}
      <Button type="submit" form={formId} className="btn primary" disabled={busy || disabled} busy={busy} busyLabel={busyLabel}>
        {label}
      </Button>
    </>
  );
}

/**
 * 送出失敗的錯誤（表單最下面、操作列上方，跟記一筆同一個位置）。出現時捲進可見範圍 ——
 * 長表單捲在最上面時，不能讓人按了儲存卻看不到為什麼沒反應。
 */
export function FormError({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (children) ref.current?.scrollIntoView?.({ block: 'nearest' });
  }, [children]);
  if (!children) return null;
  return (
    <div ref={ref} className="notice err rec-error" role="alert">
      {children}
    </div>
  );
}

interface AmountProps {
  id?: string;
  'aria-describedby'?: string;
  'aria-invalid'?: boolean;
  amount: string;
  onAmount: (text: string) => void;
  currency: string;
  onCurrency: (ccy: string) => void;
  currencies: readonly string[];
  placeholder?: string;
  autoFocus?: boolean;
  /** 設計稿手機記一筆消費那格：26px/650 的大輸入框 */
  big?: boolean;
}

/**
 * 金額欄：左邊一個小小的幣別選單、右邊右對齊的等寬金額（記一筆消費的同一個樣子，
 * 沿用 `rec-amount` 的樣式）。離開時補千分位。
 */
export function CurrencyAmount({
  id,
  amount,
  onAmount,
  currency,
  onCurrency,
  currencies,
  placeholder = '0',
  autoFocus,
  big = false,
  ...aria
}: AmountProps) {
  return (
    <div className={cx('rec-amount', big && 'rec-amount--big')}>
      <SelectInput className="rec-ccy" aria-label="幣別" value={currency} onChange={(e) => onCurrency(e.target.value)}>
        {currencies.map((c) => (
          <option key={c} value={c}>
            {c}
          </option>
        ))}
      </SelectInput>
      <NumberInput
        id={id}
        {...aria}
        emphasis
        className="rec-amount-input"
        value={amount}
        onChange={(e) => onAmount(e.target.value)}
        onBlur={() => onAmount(groupDigits(amount))}
        placeholder={placeholder}
        autoFocus={autoFocus}
      />
    </div>
  );
}

interface UnitAmountProps {
  id?: string;
  'aria-describedby'?: string;
  'aria-invalid'?: boolean;
  /** 右邊的單位（「TWD」） */
  unit: string;
  value: string;
  onChange: (text: string) => void;
  inputMode?: 'numeric' | 'decimal';
  placeholder?: string;
  className?: string;
}

/** 大一號的金額欄，右邊跟著單位（再平衡試算）。`Field` 給的 id 落在輸入框上 */
export function UnitAmount({ unit, value, onChange, inputMode = 'decimal', placeholder = '0', className, ...rest }: UnitAmountProps) {
  return (
    <div className={cx('rec-amount mf-unit-amount', className)}>
      <NumberInput
        {...rest}
        emphasis
        inputMode={inputMode}
        className="rec-amount-input"
        value={value}
        placeholder={placeholder}
        onChange={(e) => onChange(e.target.value)}
      />
      <span className="mf-unit" aria-hidden="true">
        {unit}
      </span>
    </div>
  );
}
