import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import type { Expense } from '../../types';
import { Chips, Disclosure, Field, NumberInput, TextInput } from '../form';
import type { FormState } from './TradeForm';
import { groupDigits, localToday, num, topMerchants } from './recordUtils';

const CURRENCIES = ['TWD', 'JPY', 'USD', 'EUR', 'CNY', 'HKD', 'GBP', 'AUD'];
const NOTE_MAX = 300;

interface Props {
  formId: string;
  /** 有值 = 編輯這一筆 */
  row?: Expense | null;
  /** 消費分類（expense_categories.json；「管理分類」維護的那份） */
  categories: string[];
  /** 最近的消費，用來挑「對象」的常用 chips */
  expenses: readonly Expense[];
  autoFocus?: boolean;
  onSave: (payload: Record<string, unknown>) => Promise<void>;
  onState: (state: FormState) => void;
}

/**
 * 記一筆 › 消費（也是「編輯消費」的表單）。
 *
 * 設計稿：日期／金額 → 項目 → 分類 chips → 付款帳戶 chips。
 * 消費流水帳**沒有帳戶欄位、也不動現金**，所以設計稿的「付款帳戶」那排換成
 * 「對象」（商家）：最近最常用的 4 個 ＋ 自由輸入（已核可的偏離）。
 * 分類的「＋」打開一格輸入框記一個清單外的分類（只用在這一筆，不會加進分類清單）。
 * 幣別收在金額欄左邊，備註收在「更多」。
 */
export default function ExpenseForm({ formId, row, categories, expenses, autoFocus, onSave, onState }: Props) {
  const [date, setDate] = useState(row?.date ?? localToday());
  const [title, setTitle] = useState(row?.title ?? '');
  const [category, setCategory] = useState(row?.category ?? '');
  const [adding, setAdding] = useState(false);
  const [newCategory, setNewCategory] = useState('');
  const [merchant, setMerchant] = useState(row?.merchant ?? '');
  const [currency, setCurrency] = useState(row?.currency ?? 'TWD');
  const [amount, setAmount] = useState(row?.amount ? groupDigits(String(row.amount)) : '');
  const [note, setNote] = useState(row?.note ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const newCategoryInput = useRef<HTMLInputElement>(null);

  const categoryOptions = useMemo(
    () => Array.from(new Set([...categories, row?.category ?? ''].map((v) => v.trim()).filter(Boolean))),
    [categories, row?.category],
  );
  // 還沒選過就是清單第一個（分類清單可能比表單晚到，所以不在 useState 裡定死）
  const pickedCategory = category || categoryOptions[0] || '';
  const effectiveCategory = adding ? newCategory.trim() : pickedCategory;

  const merchants = useMemo(() => topMerchants(expenses, 4), [expenses]);
  const merchantIsChip = merchants.includes(merchant.trim());

  useEffect(() => {
    if (adding) newCategoryInput.current?.focus();
  }, [adding]);

  useEffect(() => {
    onState({ canSubmit: !busy, busy });
  }, [busy, onState]);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    const value = num(amount);
    if (!date) return setError('請選擇消費日期');
    if (!title.trim()) return setError('請輸入消費項目');
    if (!(value > 0)) return setError('消費金額必須大於 0');
    setBusy(true);
    setError('');
    try {
      await onSave({
        date,
        title: title.trim(),
        category: effectiveCategory || '其他',
        merchant: merchant.trim(),
        currency,
        amount: value,
        note: note.trim(),
      });
    } catch (e2) {
      setError(e2 instanceof Error ? e2.message : '儲存失敗');
    } finally {
      setBusy(false);
    }
  };

  return (
    <form id={formId} className="rec-form" onSubmit={submit} noValidate aria-label="消費">
      <div className="rec-grid-2">
        <Field label="日期">
          <TextInput type="date" mono value={date} onChange={(e) => setDate(e.target.value)} />
        </Field>
        <Field label="金額">
          <AmountInput
            amount={amount}
            onAmount={setAmount}
            currency={currency}
            onCurrency={setCurrency}
            autoFocus={autoFocus}
          />
        </Field>
      </div>

      <Field label="項目">
        <TextInput value={title} onChange={(e) => setTitle(e.target.value)} placeholder="例如：晚餐 · 拉麵" />
      </Field>

      <Field
        label="分類"
        kind="group"
        className="rec-field-chips"
        hint={adding ? '只用在這一筆；要加進分類清單，請到收支 › ⋯ › 管理分類。' : undefined}
      >
        <Chips
          options={categoryOptions.map((c) => ({ value: c, label: c }))}
          value={adding ? '' : pickedCategory}
          onChange={(v) => {
            if (!v) return;
            setCategory(v);
            setAdding(false);
          }}
        >
          {adding ? (
            <TextInput
              ref={newCategoryInput}
              className="rec-inline-input"
              aria-label="新分類名稱"
              value={newCategory}
              onChange={(e) => setNewCategory(e.target.value)}
              placeholder="新分類"
            />
          ) : (
            <button
              type="button"
              className="fm-chip fm-chip-add"
              aria-label="其他分類"
              title="清單外的分類（點任一個分類可收回）"
              onClick={() => setAdding(true)}
            >
              ＋
            </button>
          )}
        </Chips>
      </Field>

      <Field label="對象" kind="group" className="rec-field-chips">
        <Chips
          variant="accent2"
          deselectable
          options={merchants.map((m) => ({ value: m, label: m }))}
          value={merchantIsChip ? merchant.trim() : ''}
          onChange={(v) => setMerchant(v)}
        >
          <TextInput
            className="rec-inline-input"
            aria-label="其他對象"
            value={merchantIsChip ? '' : merchant}
            onChange={(e) => setMerchant(e.target.value)}
            placeholder={merchants.length ? '其他對象' : '商家、收款人；可留空'}
          />
        </Chips>
      </Field>

      <Disclosure summary={note.trim() ? '備註（已填）' : '備註'} defaultOpen={Boolean(row?.note)}>
        <Field label="備註" aside={<span className="num">{note.length} / {NOTE_MAX}</span>}>
          <textarea
            className="fm-input fm-textarea"
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder="補充保固、用途或其他細節…"
            rows={3}
            maxLength={NOTE_MAX}
          />
        </Field>
      </Disclosure>

      {error && (
        <div className="notice err rec-error" role="alert">
          {error}
        </div>
      )}
    </form>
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
  autoFocus?: boolean;
}

/** 金額欄：左邊一個小小的幣別選單，右邊是右對齊的等寬金額 */
function AmountInput({ id, amount, onAmount, currency, onCurrency, autoFocus, ...aria }: AmountProps) {
  return (
    <div className="rec-amount">
      <select
        className="rec-ccy"
        aria-label="幣別"
        value={currency}
        onChange={(e) => onCurrency(e.target.value)}
      >
        {CURRENCIES.map((c) => (
          <option key={c} value={c}>
            {c}
          </option>
        ))}
      </select>
      <NumberInput
        id={id}
        {...aria}
        emphasis
        className="rec-amount-input"
        value={amount}
        onChange={(e) => onAmount(e.target.value)}
        onBlur={() => onAmount(groupDigits(amount))}
        placeholder="0"
        autoFocus={autoFocus}
      />
    </div>
  );
}
