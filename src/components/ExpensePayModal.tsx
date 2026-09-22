import { useState } from 'react';
import * as Dialog from 'radix-ui/dialog';
import type { ExpenseOccurrence, RecurringExpense } from '../types';
import Modal from './Modal';

interface Props {
  rule?: RecurringExpense;
  period?: string;
  row?: ExpenseOccurrence;
  onClose: () => void;
  onSave: (payload: Record<string, unknown>) => Promise<void>;
}

const today = () => {
  const now = new Date();
  now.setMinutes(now.getMinutes() - now.getTimezoneOffset());
  return now.toISOString().slice(0, 10);
};

export default function ExpensePayModal({ rule, period, row, onClose, onSave }: Props) {
  const [paidDate, setPaidDate] = useState(row?.paidDate || today());
  const [amount, setAmount] = useState(String(row?.amount || rule?.expectedAmount || ''));
  const [merchant, setMerchant] = useState(row?.merchant ?? rule?.merchant ?? '');
  const [note, setNote] = useState(row?.note ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const submit = async () => {
    const value = Number(amount.replace(/,/g, ''));
    if (!paidDate) return setError('請選擇支付日期');
    if (!(value > 0)) return setError('實際支出金額必須大於 0');
    setBusy(true); setError('');
    try { await onSave({ paidDate, amount: value, merchant: merchant.trim(), note: note.trim() }); }
    catch (e) { setError(e instanceof Error ? e.message : '儲存失敗'); }
    finally { setBusy(false); }
  };
  return <Modal
    title={row ? '編輯固定支出紀錄' : `確認 ${period ?? ''} 支出`}
    description={`${row?.itemName ?? rule?.name ?? '固定支出'}；只保存流水，不會扣除現金。`}
    maxWidth={520}
    onClose={onClose}
    footer={<><span className="grow" /><Dialog.Close asChild><button className="btn" disabled={busy}>取消</button></Dialog.Close><button className="btn primary" disabled={busy} onClick={submit}>{busy ? '儲存中…' : '確認支付'}</button></>}
  >
    {error && <div className="notice err">{error}</div>}
    <div className="expense-form-grid">
      <div className="field"><label htmlFor="expense-paid-date">支付日期</label><input id="expense-paid-date" type="date" value={paidDate} onChange={(e) => setPaidDate(e.target.value)} /></div>
      <div className="field"><label htmlFor="expense-paid-amount">實際金額</label><input id="expense-paid-amount" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} /></div>
      <div className="field"><label htmlFor="expense-paid-merchant">收款對象</label><input id="expense-paid-merchant" value={merchant} onChange={(e) => setMerchant(e.target.value)} /></div>
    </div>
    <div className="field expense-note-field"><label htmlFor="expense-paid-note">備註</label><textarea id="expense-paid-note" rows={3} maxLength={300} value={note} onChange={(e) => setNote(e.target.value)} /></div>
  </Modal>;
}
