import { useId, useState, type FormEvent } from 'react';
import type { IncomeOccurrence, RecurringIncome } from '../types';
import Modal from './Modal';
import { Disclosure, Field, NumberInput, Textarea, TextInput, useDirty, useFieldError } from './form';
import { NOTE_MAX } from './modals/constants';
import { OccurrenceSummary, expectedDiff } from './modals/occurrence';
import { Cells, DateCell, StageAmount } from './modals/mobile';
import { FormError, FormFooter } from './modals/parts';
import { groupDigits, localToday, num } from './record/recordUtils';
import { useIsMobile } from '../hooks/useMediaQuery';

interface Props {
  rule?: RecurringIncome;
  period?: string;
  row?: IncomeOccurrence;
  onClose: () => void;
  onSave: (payload: Record<string, unknown>) => Promise<void>;
}

type FieldKey = 'date' | 'amount';

/**
 * 確認收到一期固定收入（或編輯那筆收入流水）。
 * 440px：實際金額｜收到日期 → 更多（備註）→ 彙總塊（記多少、跟預期差多少、不加現金）
 */
export default function IncomeReceiveModal({ rule, period, row, onClose, onSave }: Props) {
  const formId = `income-rcv-${useId().replace(/:/g, '')}`;
  const [receivedDate, setReceivedDate] = useState(row?.receivedDate || localToday());
  const [amount, setAmount] = useState(groupDigits(String(row?.amount || rule?.expectedAmount || '')));
  const [note, setNote] = useState(row?.note ?? '');
  const [busy, setBusy] = useState(false);
  const { err, setErr, errorFor, clearErr } = useFieldError<FieldKey>();
  const currency = row?.currency || rule?.currency || 'TWD';
  const mobile = useIsMobile();
  const dirty = useDirty([amount, note]);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    const value = Number(amount.replace(/,/g, ''));
    if (!receivedDate) return setErr({ field: 'date', message: '還沒選收到日期。' });
    if (!(value > 0)) return setErr({ field: 'amount', message: '實際收入金額必須大於 0：填這期真正入帳的錢。' });
    setBusy(true);
    setErr(null);
    try {
      await onSave({ receivedDate, amount: value, note: note.trim() });
    } catch (e2) {
      setErr({ field: '', message: e2 instanceof Error ? e2.message : '儲存失敗，請再按一次。' });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      title={row ? '編輯收入紀錄' : `確認 ${period ?? ''} 收入`}
      description={`${row?.sourceName ?? rule?.name ?? '固定收入'}；只保存流水，不會增加現金。`}
      maxWidth={440}
      className="mf-modal lg-modal lg-occ"
      dirty={dirty}
      busy={busy}
      onClose={onClose}
      footer={<FormFooter formId={formId} busy={busy} label="確認收到" />}
    >
      <form id={formId} className="rec-form" onSubmit={submit} noValidate aria-label="收入紀錄">
        {mobile ? (
          <StageAmount
            label="實際金額"
            error={errorFor('amount')}
            hint={expectedDiff(num(amount), rule?.expectedAmount, currency)}
            amount={amount}
            onAmount={(v) => {
              setAmount(v);
              clearErr('amount');
            }}
            currency={currency}
          />
        ) : (
          <div className="lg-pair lg-pair--even">
            <Field label="實際金額" error={errorFor('amount')}>
              <NumberInput
                emphasis
                value={amount}
                onChange={(e) => {
                  setAmount(e.target.value);
                  clearErr('amount');
                }}
                onBlur={() => setAmount(groupDigits)}
                placeholder="0"
              />
            </Field>
            <Field label="收到日期" error={errorFor('date')}>
              <TextInput
                type="date"
                mono
                value={receivedDate}
                onChange={(e) => {
                  setReceivedDate(e.target.value);
                  clearErr('date');
                }}
              />
            </Field>
          </div>
        )}

        <Cells>
          {mobile && (
            <DateCell
              label="收到日期"
              value={receivedDate}
              error={errorFor('date')}
              onChange={(v) => {
                setReceivedDate(v);
                clearErr('date');
              }}
            />
          )}
          <Disclosure summary={note.trim() ? '備註（已填）' : '備註'} defaultOpen={Boolean(row?.note)}>
            <Field label="備註" aside={<span className="num">{note.length} / {NOTE_MAX}</span>}>
              <Textarea rows={3} maxLength={NOTE_MAX} value={note} onChange={(e) => setNote(e.target.value)} />
            </Field>
          </Disclosure>
        </Cells>

        {/* 手機的金額已經是整張的主角，差額寫在它下面；再放一張彙總塊只是把同一個數字抄一次 */}
        {!mobile && (
          <OccurrenceSummary
            label={row ? '這筆收入改成' : '記入本期收入'}
            amount={num(amount)}
            currency={currency}
            expected={rule?.expectedAmount}
            effect="只寫進收支流水，現金帳戶餘額不變。"
          />
        )}

        <FormError>{err && !err.field ? err.message : ''}</FormError>
      </form>
    </Modal>
  );
}
