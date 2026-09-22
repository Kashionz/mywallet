import { useEffect, useId, useMemo, useState, type FormEvent } from 'react';
import { api } from '../api';
import type { CashRow, Liability, Repayment, RepaymentPreview } from '../types';
import { money } from '../format';
import Modal from './Modal';
import { Disclosure, Field, NumberInput, SummaryBlock, TextInput } from './form';
import { FormError, FormFooter, PickField } from './modals/parts';
import { groupDigits } from './record/recordUtils';

/**
 * 記一筆還款（含繳卡費）。
 *
 * 實付總額扣現金並等額減負債餘額（不再拆利息／本金欄位）。
 * 這是**記帳**，不會對任何金融機構送出指令。
 */

interface Props {
  liabilities: Liability[];
  cash: CashRow[];
  editing?: Repayment | null;
  /** 從待繳提示進來時預填的負債與金額 */
  preset?: { liabilityId: string; amount: number } | null;
  onClose: () => void;
  onSave: (payload: Record<string, unknown>) => Promise<void>;
}

const today = (): string => {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};

const num = (v: string): number => {
  const n = Number(String(v).replace(/,/g, '').trim());
  return Number.isFinite(n) ? n : 0;
};

/**
 * 預填實付：信用卡 → 本期餘額（應繳）；貸款 → 待繳建議／月付／餘額。
 * 沒有可用數字就回空字串，讓使用者自己填。
 */
function suggestedPayAmount(l: Liability): string {
  if (l.kind === 'card') {
    return l.balance > 0 ? String(l.balance) : '';
  }
  const dueSug = l.due?.suggested ?? 0;
  if (dueSug > 0) return String(dueSug);
  if (l.monthlyPayment > 0) return String(l.monthlyPayment);
  return l.balance > 0 ? String(l.balance) : '';
}

export default function RepaymentModal({
  liabilities,
  cash,
  editing,
  preset,
  onClose,
  onSave,
}: Props) {
  const formId = `repayment-${useId().replace(/:/g, '')}`;
  const isEdit = Boolean(editing?.id);
  const initialLiability = editing?.liabilityId || preset?.liabilityId || '';
  const initialTarget = liabilities.find((l) => l.id === initialLiability);

  const initialAmount = (() => {
    if (editing) return String(editing.amount);
    // 待繳進來：用 suggested（可能是 0 以外的值）
    if (preset != null && Number(preset.amount) > 0) return String(preset.amount);
    if (initialTarget) return suggestedPayAmount(initialTarget);
    return '';
  })();

  const [date, setDate] = useState(editing?.date || today());
  const [liabilityId, setLiabilityId] = useState(initialLiability);
  const [amount, setAmount] = useState(groupDigits(initialAmount));
  const [cashId, setCashId] = useState(
    editing?.cashId ?? initialTarget?.cashId ?? '',
  );
  const [note, setNote] = useState(editing?.note || '');
  const [pv, setPv] = useState<RepaymentPreview | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');

  const liability = useMemo(
    () => liabilities.find((l) => l.id === liabilityId) ?? null,
    [liabilities, liabilityId],
  );

  // 扣款帳戶只能是同幣別的（不變條件 4）
  const options = useMemo(
    () => (liability ? cash.filter((c) => c.currency === liability.currency) : []),
    [cash, liability],
  );

  const changeLiability = (next: string) => {
    setLiabilityId(next);
    const target = liabilities.find((l) => l.id === next);
    setCashId(target?.cashId ?? '');
    // 新增／從待繳開：換負債時帶入應繳；編輯舊紀錄不覆蓋使用者已填金額
    if (!isEdit && target) {
      const sug = suggestedPayAmount(target);
      if (sug) setAmount(groupDigits(sug));
    }
  };

  useEffect(() => {
    if (!liabilityId || num(amount) <= 0) {
      setPv(null);
      return;
    }
    let alive = true;
    const id = window.setTimeout(() => {
      void api
        .previewRepayment({
          date,
          liabilityId,
          cashId,
          amount: num(amount),
          // UI 不再拆利息；一律 0 = 全額減負債
          interest: 0,
          note,
        })
        .then((r) => {
          if (alive) setPv(r);
        })
        .catch(() => {
          if (alive) setPv(null);
        });
    }, 250);
    return () => {
      alive = false;
      window.clearTimeout(id);
    };
  }, [date, liabilityId, cashId, amount, note]);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy || pv?.warning) return;
    if (!liabilityId) {
      setErr('請選擇要還款的負債');
      return;
    }
    if (num(amount) <= 0) {
      setErr('實付金額要大於 0');
      return;
    }
    setBusy(true);
    setErr('');
    try {
      await onSave({
        date,
        liabilityId,
        cashId,
        amount: num(amount),
        interest: 0,
        note: note.trim(),
      });
    } catch (e2) {
      setErr(e2 instanceof Error ? e2.message : '儲存失敗');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      title={isEdit ? '編輯還款紀錄' : '記一筆還款'}
      description="扣現金帳戶並減負債餘額。編輯會先還原舊影響再套用；刪除紀錄不還原任何一邊。"
      maxWidth={560}
      className="mf-modal"
      onClose={onClose}
      footer={
        <FormFooter
          formId={formId}
          busy={busy}
          disabled={Boolean(pv?.warning)}
          label={isEdit ? '儲存修改' : '記錄'}
        />
      }
    >
      <form id={formId} className="rec-form" onSubmit={submit} noValidate aria-label="還款">
        <PickField
          label="負債"
          options={liabilities.map((l) => ({
            value: l.id,
            label: l.institution,
            title: `餘額 ${money(l.balance)} ${l.currency}`,
          }))}
          value={liabilityId}
          onChange={changeLiability}
          placeholder="請選擇"
          hint={
            liability ? (
              <>
                目前餘額 <span className="num">{money(liability.balance)}</span> {liability.currency}
              </>
            ) : undefined
          }
        />

        <div className="rec-grid-2">
          <Field label="日期">
            <TextInput type="date" mono value={date} onChange={(e) => setDate(e.target.value)} />
          </Field>
          <Field
            label={`實付金額${liability ? `（${liability.currency}）` : ''}`}
            hint={
              !isEdit && liability?.kind === 'card' && liability.balance > 0 ? (
                <>
                  已帶入本期餘額 <span className="num">{money(liability.balance)}</span>
                  {liability.currency}，可再改。
                </>
              ) : undefined
            }
          >
            <NumberInput
              emphasis
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              onBlur={() => setAmount(groupDigits)}
              placeholder={
                liability?.kind === 'card'
                  ? '選信用卡後會帶入餘額'
                  : liability
                    ? '選貸款後會帶入月付'
                    : '0'
              }
            />
          </Field>
        </div>

        <PickField
          label="扣款帳戶"
          variant="accent2"
          options={options.map((c) => ({
            value: c.id,
            label: c.institution,
            title: `${c.currency} ${money(c.amount)}`,
          }))}
          value={cashId}
          onChange={setCashId}
          noneLabel="不動現金"
          noneTitle="只減負債餘額，不扣任何現金帳戶"
          hint={
            liability && options.length === 0
              ? `沒有 ${liability.currency} 的現金帳戶；扣款帳戶必須跟負債同幣別。`
              : undefined
          }
        />

        <SummaryBlock
          label="還款後負債餘額"
          value={pv && !pv.warning ? money(pv.balanceAfter) : '—'}
          detail={pv ? pv.currency : '選好負債、填好金額後試算'}
        >
          {pv && !pv.warning && pv.cashId && (
            <div className="fm-summary-row">
              <span>扣款後帳戶餘額</span>
              <span className="fm-summary-num">
                <span className="num">{money(pv.cashAfter)}</span> {pv.currency}
              </span>
            </div>
          )}
          {pv?.warning ? (
            <div className="fm-summary-warn" role="alert">
              {pv.warning}
            </div>
          ) : null}
        </SummaryBlock>

        <Disclosure summary={note.trim() ? '備註（已填）' : '備註'} defaultOpen={Boolean(editing?.note)}>
          <Field label="備註">
            <TextInput value={note} onChange={(e) => setNote(e.target.value)} placeholder="可留空" />
          </Field>
        </Disclosure>

        <FormError>{err}</FormError>
      </form>
    </Modal>
  );
}
