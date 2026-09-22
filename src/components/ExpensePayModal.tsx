import { useId, useState, type FormEvent } from 'react';
import type { ExpenseOccurrence, RecurringExpense } from '../types';
import Modal from './Modal';
import { Disclosure, Field, NumberInput, TextInput } from './form';
import { FormError, FormFooter } from './modals/parts';
import { groupDigits } from './record/recordUtils';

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

const NOTE_MAX = 300;

/**
 * 確認支付一期固定支出（或編輯那筆支出流水）。
 * 440px：支付日期｜實際金額 → 收款對象 → 更多（備註）
 */
export default function ExpensePayModal({ rule, period, row, onClose, onSave }: Props) {
  const formId = `expense-pay-${useId().replace(/:/g, '')}`;
  const [paidDate, setPaidDate] = useState(row?.paidDate || today());
  const [amount, setAmount] = useState(groupDigits(String(row?.amount || rule?.expectedAmount || '')));
  const [merchant, setMerchant] = useState(row?.merchant ?? rule?.merchant ?? '');
  const [note, setNote] = useState(row?.note ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    const value = Number(amount.replace(/,/g, ''));
    if (!paidDate) return setError('請選擇支付日期');
    if (!(value > 0)) return setError('實際支出金額必須大於 0');
    setBusy(true);
    setError('');
    try {
      await onSave({ paidDate, amount: value, merchant: merchant.trim(), note: note.trim() });
    } catch (e2) {
      setError(e2 instanceof Error ? e2.message : '儲存失敗');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      title={row ? '編輯固定支出紀錄' : `確認 ${period ?? ''} 支出`}
      description={`${row?.itemName ?? rule?.name ?? '固定支出'}；只保存流水，不會扣除現金。`}
      maxWidth={440}
      className="mf-modal"
      onClose={onClose}
      footer={<FormFooter formId={formId} busy={busy} label="確認支付" />}
    >
      <form id={formId} className="rec-form" onSubmit={submit} noValidate aria-label="支出紀錄">
        <div className="rec-grid-2">
          <Field label="支付日期">
            <TextInput type="date" mono value={paidDate} onChange={(e) => setPaidDate(e.target.value)} />
          </Field>
          <Field label="實際金額">
            <NumberInput
              emphasis
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              onBlur={() => setAmount(groupDigits)}
              placeholder="0"
            />
          </Field>
        </div>

        <Field label="收款對象">
          <TextInput value={merchant} onChange={(e) => setMerchant(e.target.value)} placeholder="可留空" />
        </Field>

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
