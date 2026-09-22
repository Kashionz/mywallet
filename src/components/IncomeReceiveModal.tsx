import { useState } from 'react';
import * as Dialog from 'radix-ui/dialog';
import type { IncomeOccurrence, RecurringIncome } from '../types';
import Modal from './Modal';

interface Props {
  rule?: RecurringIncome;
  period?: string;
  row?: IncomeOccurrence;
  onClose: () => void;
  onSave: (payload: Record<string, unknown>) => Promise<void>;
}

const today = () => {
  const now = new Date();
  now.setMinutes(now.getMinutes() - now.getTimezoneOffset());
  return now.toISOString().slice(0, 10);
};

export default function IncomeReceiveModal({ rule, period, row, onClose, onSave }: Props) {
  const [receivedDate, setReceivedDate] = useState(row?.receivedDate || today());
  const [amount, setAmount] = useState(String(row?.amount || rule?.expectedAmount || ''));
  const [note, setNote] = useState(row?.note ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const submit = async () => {
    const value = Number(amount.replace(/,/g, ''));
    if (!receivedDate) return setError('請選擇收到日期');
    if (!(value > 0)) return setError('實際收入金額必須大於 0');
    setBusy(true); setError('');
    try { await onSave({ receivedDate, amount: value, note: note.trim() }); }
    catch (e) { setError(e instanceof Error ? e.message : '儲存失敗'); }
    finally { setBusy(false); }
  };
  return <Modal
    title={row ? '編輯收入紀錄' : `確認 ${period ?? ''} 收入`}
    description={`${row?.sourceName ?? rule?.name ?? '固定收入'}；只保存流水，不會增加現金。`}
    maxWidth={500}
    onClose={onClose}
    footer={<><span className="grow" /><Dialog.Close asChild><button className="btn" disabled={busy}>取消</button></Dialog.Close><button className="btn primary" disabled={busy} onClick={submit}>{busy ? '儲存中…' : '確認收到'}</button></>}
  >
    {error && <div className="notice err">{error}</div>}
    <div className="expense-form-grid">
      <div className="field"><label htmlFor="income-received-date">收到日期</label><input id="income-received-date" type="date" value={receivedDate} onChange={(e) => setReceivedDate(e.target.value)} /></div>
      <div className="field"><label htmlFor="income-received-amount">實際金額</label><input id="income-received-amount" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} /></div>
    </div>
    <div className="field expense-note-field"><label htmlFor="income-received-note">備註</label><textarea id="income-received-note" rows={3} maxLength={300} value={note} onChange={(e) => setNote(e.target.value)} /></div>
  </Modal>;
}
