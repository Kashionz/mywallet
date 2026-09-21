import { useMemo, useState } from 'react';
import * as Dialog from 'radix-ui/dialog';
import type { Expense } from '../types';
import Modal from './Modal';

const CURRENCIES = ['TWD', 'JPY', 'USD', 'EUR', 'CNY', 'HKD', 'GBP', 'AUD'];
interface Props {
  row?: Expense | null;
  categories: string[];
  onClose: () => void;
  onSave: (payload: Record<string, unknown>) => Promise<void>;
}

function today(): string {
  const now = new Date();
  now.setMinutes(now.getMinutes() - now.getTimezoneOffset());
  return now.toISOString().slice(0, 10);
}

export default function ExpenseModal({ row, categories, onClose, onSave }: Props) {
  const [date, setDate] = useState(row?.date ?? today());
  const [title, setTitle] = useState(row?.title ?? '');
  const [category, setCategory] = useState(row?.category ?? categories[0] ?? '其他');
  const [merchant, setMerchant] = useState(row?.merchant ?? '');
  const [currency, setCurrency] = useState(row?.currency ?? 'TWD');
  const [amount, setAmount] = useState(row?.amount ? String(row.amount) : '');
  const [note, setNote] = useState(row?.note ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const suggestions = useMemo(
    () =>
      Array.from(new Set([...categories, row?.category ?? ''].map((v) => v.trim()).filter(Boolean))),
    [categories, row?.category],
  );

  const submit = async () => {
    const value = Number(amount.replace(/,/g, '').trim());
    if (!date) return setError('請選擇消費日期');
    if (!title.trim()) return setError('請輸入消費項目');
    if (!(value > 0)) return setError('消費金額必須大於 0');
    setBusy(true);
    setError('');
    try {
      await onSave({
        date,
        title: title.trim(),
        category: category.trim() || '其他',
        merchant: merchant.trim(),
        currency,
        amount: value,
        note: note.trim(),
      });
    } catch (e) {
      setError(e instanceof Error ? e.message : '儲存失敗');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      title={row ? '編輯消費紀錄' : '新增消費紀錄'}
      description="只保存消費資料，不會調整現金、負債或淨資產。"
      maxWidth={560}
      onClose={onClose}
      footer={
        <>
          <span className="grow" />
          <Dialog.Close asChild>
            <button className="btn" disabled={busy}>取消</button>
          </Dialog.Close>
          <button className="btn primary" onClick={submit} disabled={busy}>
            {busy ? '儲存中…' : row ? '儲存變更' : '新增紀錄'}
          </button>
        </>
      }
    >
      {error && <div className="notice err">{error}</div>}
      <div className="expense-form-grid">
        <div className="field">
          <label htmlFor="expense-date">日期</label>
          <input id="expense-date" type="date" value={date} onChange={(e) => setDate(e.target.value)} />
        </div>
        <div className="field">
          <label htmlFor="expense-title">項目</label>
          <input id="expense-title" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="例如：MacBook Pro" autoFocus />
        </div>
        <div className="field">
          <label htmlFor="expense-category">分類</label>
          <select id="expense-category" value={category} onChange={(e) => setCategory(e.target.value)}>
            {!suggestions.includes(category) && <option value={category}>{category}</option>}
            {suggestions.map((value) => <option key={value} value={value}>{value}</option>)}
          </select>
        </div>
        <div className="field">
          <label htmlFor="expense-merchant">商家</label>
          <input id="expense-merchant" value={merchant} onChange={(e) => setMerchant(e.target.value)} placeholder="可留空" />
        </div>
        <div className="field">
          <label htmlFor="expense-currency">幣別</label>
          <select id="expense-currency" value={currency} onChange={(e) => setCurrency(e.target.value)}>
            {CURRENCIES.map((value) => <option key={value} value={value}>{value}</option>)}
          </select>
        </div>
        <div className="field">
          <label htmlFor="expense-amount">金額</label>
          <input id="expense-amount" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="0" />
        </div>
      </div>
      <div className="field expense-note-field">
        <div className="expense-note-label">
          <label htmlFor="expense-note">備註</label>
          <span>{note.length} / 300</span>
        </div>
        <textarea id="expense-note" value={note} onChange={(e) => setNote(e.target.value)} placeholder="補充保固、用途或其他細節…" rows={4} maxLength={300} />
      </div>
    </Modal>
  );
}
