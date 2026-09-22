import { useId, useState, type FormEvent } from 'react';
import type { RecurringExpense } from '../types';
import Modal from './Modal';
import { Disclosure, Field, NumberInput, TextInput } from './form';
import { CurrencyAmount, FormError, FormFooter } from './modals/parts';
import { PeriodFields } from './modals/recurring';
import { groupDigits } from './record/recordUtils';

const CURRENCIES = ['TWD', 'JPY', 'USD', 'EUR', 'CNY', 'HKD', 'GBP', 'AUD'];
const NOTE_MAX = 300;

interface Props {
  row?: RecurringExpense | null;
  categories: string[];
  onClose: () => void;
  onSave: (payload: Record<string, unknown>) => Promise<void>;
}

const currentMonth = () => {
  const now = new Date();
  now.setMinutes(now.getMinutes() - now.getTimezoneOffset());
  return now.toISOString().slice(0, 7);
};

/**
 * 新增／編輯固定支出規則。560px：支出名稱 → 分類（可自由輸入）｜收款對象 →
 * 每月預期金額（幣別在欄內）｜每月付款日 → 執行期間 → 更多（備註）。
 */
export default function RecurringExpenseModal({ row, categories, onClose, onSave }: Props) {
  const base = useId().replace(/:/g, '');
  const formId = `expense-rule-${base}`;
  const listId = `${formId}-categories`;
  const [name, setName] = useState(row?.name ?? '');
  const [category, setCategory] = useState(row?.category ?? categories[0] ?? '房租居住');
  const [merchant, setMerchant] = useState(row?.merchant ?? '');
  const [currency, setCurrency] = useState(row?.currency ?? 'TWD');
  const [amount, setAmount] = useState(row ? groupDigits(String(row.expectedAmount)) : '');
  const [day, setDay] = useState(row ? String(row.dayOfMonth) : '5');
  const [startMonth, setStartMonth] = useState(row?.startMonth ?? currentMonth());
  const [endMonth, setEndMonth] = useState(row?.endMonth ?? '');
  const [note, setNote] = useState(row?.note ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    const expectedAmount = Number(amount.replace(/,/g, ''));
    const dayOfMonth = Number(day);
    if (!name.trim()) return setError('請輸入支出名稱');
    if (!(expectedAmount > 0)) return setError('預期金額必須大於 0');
    if (!Number.isInteger(dayOfMonth) || dayOfMonth < 1 || dayOfMonth > 31) return setError('每月付款日必須是 1 到 31');
    if (!startMonth) return setError('請選擇開始月份');
    if (endMonth && endMonth < startMonth) return setError('結束月份不可早於開始月份');
    setBusy(true);
    setError('');
    try {
      await onSave({ name: name.trim(), category, merchant: merchant.trim(), currency, expectedAmount, dayOfMonth, startMonth, endMonth, active: row?.active ?? true, note: note.trim() });
    } catch (e2) {
      setError(e2 instanceof Error ? e2.message : '儲存失敗');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      title={row ? '編輯固定支出' : '新增固定支出'}
      description="建立每月待確認項目；確認支付後只寫入流水，不會扣除現金。"
      maxWidth={560}
      className="mf-modal"
      onClose={onClose}
      footer={<FormFooter formId={formId} busy={busy} label="儲存" />}
    >
      <form id={formId} className="rec-form" onSubmit={submit} noValidate aria-label="固定支出">
        <Field label="支出名稱">
          <TextInput autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder="例如：每月房租" />
        </Field>

        <div className="rec-grid-2">
          {/* 分類可以自由輸入，建議清單（二十個）用 datalist —— 排成 chips 會是一整面牆 */}
          <Field label="分類">
            <TextInput list={listId} value={category} onChange={(e) => setCategory(e.target.value)} />
          </Field>
          <Field label="收款對象">
            <TextInput value={merchant} onChange={(e) => setMerchant(e.target.value)} placeholder="例如：房東" />
          </Field>
        </div>
        <datalist id={listId}>
          {categories.map((value) => (
            <option key={value} value={value} />
          ))}
        </datalist>

        <div className="rec-grid-2">
          <Field label="每月預期金額">
            <CurrencyAmount
              amount={amount}
              onAmount={setAmount}
              currency={currency}
              onCurrency={setCurrency}
              currencies={CURRENCIES}
            />
          </Field>
          <Field label="每月付款日" hint="1–31，小月自動算月底">
            <NumberInput inputMode="numeric" value={day} onChange={(e) => setDay(e.target.value)} />
          </Field>
        </div>

        <PeriodFields startMonth={startMonth} onStart={setStartMonth} endMonth={endMonth} onEnd={setEndMonth} />

        <Disclosure summary={note.trim() ? '備註（已填）' : '備註'} defaultOpen={Boolean(row?.note)}>
          <Field label="備註" aside={<span className="num">{note.length} / {NOTE_MAX}</span>}>
            <textarea
              className="fm-input fm-textarea"
              rows={3}
              maxLength={NOTE_MAX}
              value={note}
              onChange={(e) => setNote(e.target.value)}
            />
          </Field>
        </Disclosure>

        <FormError>{error}</FormError>
      </form>
    </Modal>
  );
}
