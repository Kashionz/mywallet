import { useEffect, useId, useMemo, useState, type FormEvent, type ReactNode } from 'react';
import { api } from '../api';
import type { CashRow, FxPreview, FxTransfer } from '../types';
import { formatCrossRate, money } from '../format';
import Modal from './Modal';
import { Field, NumberInput, SummaryBlock, TextInput } from './form';
import { FormError, FormFooter, PickField, type PickOption } from './modals/parts';
import { groupDigits } from './record/recordUtils';

/**
 * 記一筆換匯或同幣轉帳。
 * 轉出／轉入金額都由使用者填（真實成交匯差各行不同，不代填猜匯率）。
 *
 * 560px：轉出帳戶 → 轉入帳戶（帳戶少時是 chips）→ 轉出金額｜轉入金額 → 日期｜備註
 * → 試算（後端 `/api/fx-transfers/preview`：類型、成交匯率、兩邊的餘額）。
 */

interface Props {
  cash: CashRow[];
  rates: Record<string, number>;
  editing?: FxTransfer | null;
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

export default function FxModal({ cash, rates, editing, onClose, onSave }: Props) {
  const formId = `fx-${useId().replace(/:/g, '')}`;
  const [date, setDate] = useState(editing?.date || today());
  const [fromCashId, setFromCashId] = useState(editing?.fromCashId || '');
  const [toCashId, setToCashId] = useState(editing?.toCashId || '');
  const [fromAmount, setFromAmount] = useState(editing ? groupDigits(String(editing.fromAmount)) : '');
  const [toAmount, setToAmount] = useState(editing ? groupDigits(String(editing.toAmount)) : '');
  const [note, setNote] = useState(editing?.note || '');
  const [pv, setPv] = useState<FxPreview | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');

  const fromAcc = useMemo(() => cash.find((c) => c.id === fromCashId) ?? null, [cash, fromCashId]);
  const toAcc = useMemo(() => cash.find((c) => c.id === toCashId) ?? null, [cash, toCashId]);

  const isEdit = Boolean(editing?.id);

  /** 依市價匯率粗估轉入金額，可再改 */
  const suggestTo = () => {
    if (!fromAcc || !toAcc) return;
    const fa = num(fromAmount);
    if (fa <= 0) return;
    const fromRate = rates[fromAcc.currency] ?? 1;
    const toRate = rates[toAcc.currency] ?? 1;
    if (toRate <= 0) return;
    // amount_from * fromRate(TWD) / toRate = amount_to
    const est = (fa * fromRate) / toRate;
    setToAmount(String(Math.round(est * 10000) / 10000));
  };

  useEffect(() => {
    if (!fromCashId || !toCashId || num(fromAmount) <= 0 || num(toAmount) <= 0) {
      setPv(null);
      return;
    }
    let alive = true;
    const id = window.setTimeout(() => {
      void api
        .previewFx({
          date,
          fromCashId,
          toCashId,
          fromAmount: num(fromAmount),
          toAmount: num(toAmount),
          note,
        })
        .then((r) => {
          if (alive) setPv(r);
        })
        .catch(() => {
          if (alive) setPv(null);
        });
    }, 220);
    return () => {
      alive = false;
      window.clearTimeout(id);
    };
  }, [date, fromCashId, toCashId, fromAmount, toAmount, note]);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy || pv?.warning) return;
    if (!fromCashId || !toCashId) {
      setErr('請選擇轉出與轉入帳戶');
      return;
    }
    if (num(fromAmount) <= 0 || num(toAmount) <= 0) {
      setErr('轉出／轉入金額都要大於 0');
      return;
    }
    setBusy(true);
    setErr('');
    try {
      await onSave({
        date,
        fromCashId,
        toCashId,
        fromAmount: num(fromAmount),
        toAmount: num(toAmount),
        note: note.trim(),
      });
    } catch (e2) {
      setErr(e2 instanceof Error ? e2.message : '儲存失敗');
    } finally {
      setBusy(false);
    }
  };

  // 帳戶都同一個幣別時 chips 只寫名稱；混了外幣才把幣別接在後面
  const mixed = new Set(cash.map((c) => c.currency)).size > 1;
  const accountOptions = (other: string): PickOption[] =>
    cash.map((c) => ({
      value: c.id,
      label: mixed ? `${c.institution} ${c.currency}` : c.institution,
      title: `${c.currency} ${money(c.amount)}`,
      disabled: c.id === other,
    }));
  const balanceHint = (acc: CashRow | null): ReactNode =>
    acc ? (
      <>
        {acc.institution} 目前 <span className="num">{money(acc.amount)}</span> {acc.currency}
      </>
    ) : undefined;
  const showSuggest = Boolean(fromAcc && toAcc && fromAcc.currency !== toAcc.currency);

  return (
    <Modal
      title={isEdit ? '編輯換匯／轉帳' : '記一筆換匯／轉帳'}
      description="會同時加減兩個現金帳戶餘額。編輯會先還原舊影響再套用；刪除紀錄不還原餘額。"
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
      <form id={formId} className="rec-form" onSubmit={submit} noValidate aria-label="換匯／轉帳">
        <PickField
          label="轉出帳戶"
          variant="accent2"
          options={accountOptions(toCashId)}
          value={fromCashId}
          onChange={setFromCashId}
          placeholder="請選擇"
          hint={balanceHint(fromAcc)}
        />
        <PickField
          label="轉入帳戶"
          variant="accent2"
          options={accountOptions(fromCashId)}
          value={toCashId}
          onChange={setToCashId}
          placeholder="請選擇"
          hint={balanceHint(toAcc)}
        />

        <div className="rec-grid-2">
          <Field label={`轉出金額${fromAcc ? `（${fromAcc.currency}）` : ''}`}>
            <NumberInput
              emphasis
              value={fromAmount}
              onChange={(e) => setFromAmount(e.target.value)}
              onBlur={() => setFromAmount(groupDigits)}
              placeholder="例如 10,000"
            />
          </Field>
          <Field
            label={`轉入金額${toAcc ? `（${toAcc.currency}）` : ''}`}
            aside={
              showSuggest ? (
                <button
                  type="button"
                  className="fm-link"
                  aria-label="用目前匯率粗估轉入"
                  title="用目前匯率粗估轉入金額（可再改）"
                  onClick={suggestTo}
                >
                  粗估
                </button>
              ) : undefined
            }
          >
            <NumberInput
              emphasis
              value={toAmount}
              onChange={(e) => setToAmount(e.target.value)}
              onBlur={() => setToAmount(groupDigits)}
              placeholder="例如 45,000"
            />
          </Field>
        </div>

        <div className="rec-grid-2">
          <Field label="日期">
            <TextInput type="date" mono value={date} onChange={(e) => setDate(e.target.value)} />
          </Field>
          <Field label="備註">
            <TextInput value={note} onChange={(e) => setNote(e.target.value)} placeholder="可留空" />
          </Field>
        </div>

        <SummaryBlock
          label={pv ? (pv.isFx ? '換匯 · 成交匯率' : '同幣轉帳') : '試算'}
          value={pv && !pv.warning ? (pv.isFx ? formatCrossRate(pv.fromCurrency, pv.toCurrency, pv.rate) : money(pv.toAmount)) : '—'}
          detail={
            pv
              ? pv.isFx
                ? `${pv.fromCurrency} → ${pv.toCurrency}`
                : pv.toCurrency
              : '選好兩個帳戶、填好金額後試算'
          }
        >
          {pv && !pv.warning && (
            <>
              <div className="fm-summary-row">
                <span>轉出後餘額</span>
                <span className="fm-summary-num">
                  <span className="num">{money(pv.fromBalance - pv.fromAmount)}</span> {pv.fromCurrency}
                </span>
              </div>
              <div className="fm-summary-row">
                <span>轉入後餘額</span>
                <span className="fm-summary-num">
                  <span className="num">{money(pv.toBalance + pv.toAmount)}</span> {pv.toCurrency}
                </span>
              </div>
            </>
          )}
          {pv?.warning ? (
            <div className="fm-summary-warn" role="alert">
              {pv.warning}
            </div>
          ) : null}
        </SummaryBlock>

        <FormError>{err}</FormError>
      </form>
    </Modal>
  );
}
