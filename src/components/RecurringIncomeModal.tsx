import { useId, useState, type FormEvent } from 'react';
import type { RecurringIncome } from '../types';
import Modal from './Modal';
import { Disclosure, Field, NumberInput, Textarea, TextInput, useDirty, useFieldError } from './form';
import { CURRENCIES, NOTE_MAX } from './modals/constants';
import { Cells, StageAmount } from './modals/mobile';
import { CurrencyAmount, FormError, FormFooter } from './modals/parts';
import { CategoryField, PeriodFields } from './modals/recurring';
import { currentMonth, groupDigits } from './record/recordUtils';
import { useIsMobile } from '../hooks/useMediaQuery';

interface Props {
  row?: RecurringIncome | null;
  categories: string[];
  onClose: () => void;
  onSave: (payload: Record<string, unknown>) => Promise<void>;
}

type FieldKey = 'name' | 'amount' | 'day' | 'period';

/**
 * 新增／編輯固定收入規則。照填寫順序一列一個問題：名稱 → 每月預期金額（幣別在欄內）｜
 * 每月入帳日 → 分類 chips → 執行期間 → 更多（備註）。
 */
export default function RecurringIncomeModal({ row, categories, onClose, onSave }: Props) {
  const formId = `income-rule-${useId().replace(/:/g, '')}`;
  const [name, setName] = useState(row?.name ?? '');
  const [category, setCategory] = useState(row?.category ?? categories[0] ?? '薪資');
  const [currency, setCurrency] = useState(row?.currency ?? 'TWD');
  const [amount, setAmount] = useState(row ? groupDigits(String(row.expectedAmount)) : '');
  const [day, setDay] = useState(row ? String(row.dayOfMonth) : '5');
  const [startMonth, setStartMonth] = useState(row?.startMonth ?? currentMonth());
  const [endMonth, setEndMonth] = useState(row?.endMonth ?? '');
  const [note, setNote] = useState(row?.note ?? '');
  const [busy, setBusy] = useState(false);
  const { err, setErr, errorFor, clearErr } = useFieldError<FieldKey>();
  const mobile = useIsMobile();
  const dirty = useDirty([name, amount, day, note]);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    const expectedAmount = Number(amount.replace(/,/g, ''));
    const dayOfMonth = Number(day);
    if (!name.trim()) return setErr({ field: 'name', message: '還沒填名稱，例如「每月薪資」。' });
    if (!(expectedAmount > 0))
      return setErr({ field: 'amount', message: '每月預期金額要大於 0；每期實際收到多少，確認收到時可以再改。' });
    if (!Number.isInteger(dayOfMonth) || dayOfMonth < 1 || dayOfMonth > 31)
      return setErr({ field: 'day', message: '每月入帳日要填 1–31 的整數；小月會自動算到月底。' });
    if (!startMonth) return setErr({ field: 'period', message: '請選開始月份。' });
    if (endMonth && endMonth < startMonth)
      return setErr({ field: 'period', message: '結束月份比開始月份早：把結束月份往後調，或勾「無期限」。' });
    setBusy(true);
    setErr(null);
    try {
      await onSave({ name: name.trim(), category, currency, expectedAmount, dayOfMonth, startMonth, endMonth, active: row?.active ?? true, note: note.trim() });
    } catch (e2) {
      setErr({ field: '', message: e2 instanceof Error ? e2.message : '儲存失敗，請再按一次儲存。' });
    } finally {
      setBusy(false);
    }
  };

  const dayField = (
    <Field label="每月入帳日" error={errorFor('day')}>
      <NumberInput
        inputMode="numeric"
        value={day}
        onChange={(e) => {
          setDay(e.target.value);
          clearErr('day');
        }}
      />
    </Field>
  );

  return (
    <Modal
      title={row ? '編輯固定收入' : '新增固定收入'}
      description="只建立收入流水，不會增加現金或改變淨資產。"
      maxWidth={560}
      className="mf-modal lg-modal lg-rule"
      dirty={dirty}
      busy={busy}
      onClose={onClose}
      footer={<FormFooter formId={formId} busy={busy} label="儲存" />}
    >
      <form id={formId} className="rec-form" onSubmit={submit} noValidate aria-label="固定收入">
        <Cells>
          <Field label="名稱" error={errorFor('name')}>
            <TextInput
              autoFocus
              value={name}
              onChange={(e) => {
                setName(e.target.value);
                clearErr('name');
              }}
              placeholder="例如：每月薪資"
            />
          </Field>
        </Cells>

        {mobile ? (
          <StageAmount
            label="每月預期金額"
            error={errorFor('amount')}
            amount={amount}
            onAmount={(text) => {
              setAmount(text);
              clearErr('amount');
            }}
            currency={currency}
            onCurrency={setCurrency}
            currencies={CURRENCIES}
          />
        ) : (
          <div className="lg-pair">
            <Field label="每月預期金額" error={errorFor('amount')}>
              <CurrencyAmount
                amount={amount}
                onAmount={(text) => {
                  setAmount(text);
                  clearErr('amount');
                }}
                currency={currency}
                onCurrency={setCurrency}
                currencies={CURRENCIES}
              />
            </Field>
            {dayField}
          </div>
        )}

        <Cells>
          {mobile && dayField}
          <CategoryField categories={categories} value={category} onChange={setCategory} />

          <PeriodFields
            startMonth={startMonth}
            onStart={(v) => {
              setStartMonth(v);
              clearErr('period');
            }}
            endMonth={endMonth}
            onEnd={(v) => {
              setEndMonth(v);
              clearErr('period');
            }}
            error={errorFor('period')}
          />

          <Disclosure summary={note.trim() ? '備註（已填）' : '備註'} defaultOpen={Boolean(row?.note)}>
            <Field label="備註" aside={<span className="num">{note.length} / {NOTE_MAX}</span>}>
              <Textarea rows={3} maxLength={NOTE_MAX} value={note} onChange={(e) => setNote(e.target.value)} />
            </Field>
          </Disclosure>
        </Cells>

        <FormError>{err && !err.field ? err.message : ''}</FormError>
      </form>
    </Modal>
  );
}
