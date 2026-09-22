import { useId, useState, type FormEvent } from 'react';
import type { IncomeOccurrence, RecurringIncome } from '../types';
import Modal from './Modal';
import { Disclosure, Field, NumberInput, TextInput } from './form';
import { FormError, FormFooter } from './modals/parts';
import { groupDigits } from './record/recordUtils';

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

const NOTE_MAX = 300;

/** 確認收到一期固定收入（或編輯那筆收入流水）。440px：收到日期｜實際金額 → 更多（備註） */
export default function IncomeReceiveModal({ rule, period, row, onClose, onSave }: Props) {
  const formId = `income-rcv-${useId().replace(/:/g, '')}`;
  const [receivedDate, setReceivedDate] = useState(row?.receivedDate || today());
  const [amount, setAmount] = useState(groupDigits(String(row?.amount || rule?.expectedAmount || '')));
  const [note, setNote] = useState(row?.note ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    const value = Number(amount.replace(/,/g, ''));
    if (!receivedDate) return setError('請選擇收到日期');
    if (!(value > 0)) return setError('實際收入金額必須大於 0');
    setBusy(true);
    setError('');
    try {
      await onSave({ receivedDate, amount: value, note: note.trim() });
    } catch (e2) {
      setError(e2 instanceof Error ? e2.message : '儲存失敗');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      title={row ? '編輯收入紀錄' : `確認 ${period ?? ''} 收入`}
      description={`${row?.sourceName ?? rule?.name ?? '固定收入'}；只保存流水，不會增加現金。`}
      maxWidth={440}
      className="mf-modal"
      onClose={onClose}
      footer={<FormFooter formId={formId} busy={busy} label="確認收到" />}
    >
      <form id={formId} className="rec-form" onSubmit={submit} noValidate aria-label="收入紀錄">
        <div className="rec-grid-2">
          <Field label="收到日期">
            <TextInput type="date" mono value={receivedDate} onChange={(e) => setReceivedDate(e.target.value)} />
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
