import { useId, useMemo, useState, type FormEvent, type ReactNode } from 'react';
import { api } from '../api';
import type { CashRow, FxPreview, FxTransfer } from '../types';
import { ccyAmount, formatCrossRate } from '../format';
import Modal from './Modal';
import { Field, NumberInput, SummaryBlock, TextInput } from './form';
import { FormError, FormFooter, PickField, type PickOption } from './modals/parts';
import { usePreview } from './modals/usePreview';
import { groupDigits, localToday, num } from './record/recordUtils';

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

export default function FxModal({ cash, rates, editing, onClose, onSave }: Props) {
  const formId = `fx-${useId().replace(/:/g, '')}`;
  const [date, setDate] = useState(editing?.date || localToday());
  const [fromCashId, setFromCashId] = useState(editing?.fromCashId || '');
  const [toCashId, setToCashId] = useState(editing?.toCashId || '');
  const [fromAmount, setFromAmount] = useState(editing ? groupDigits(String(editing.fromAmount)) : '');
  const [toAmount, setToAmount] = useState(editing ? groupDigits(String(editing.toAmount)) : '');
  const [note, setNote] = useState(editing?.note || '');
  const [busy, setBusy] = useState(false);
  // `field` 有值 = 這則錯誤屬於某一格；空字串 = 整張表單的錯，畫在最下面
  const [err, setErr] = useState<{ field: string; message: string } | null>(null);

  const errorFor = (field: string) => (err?.field === field ? err.message : undefined);
  /** 改動某一格就把那一格的錯誤收掉 */
  const clearErr = (field: string) => setErr((cur) => (cur?.field === field ? null : cur));

  const fromAcc = useMemo(() => cash.find((c) => c.id === fromCashId) ?? null, [cash, fromCashId]);
  const toAcc = useMemo(() => cash.find((c) => c.id === toCashId) ?? null, [cash, toCashId]);

  const isEdit = Boolean(editing?.id);

  /**
   * 依市價匯率粗估轉入金額，可再改。
   *
   * 走 `groupDigits`：粗估鈕在欄名旁邊（`aside`），按下去焦點留在鈕上，輸入框的
   * `onBlur` 補千分位永遠不會觸發 —— 不自己補的話同一列會一個 10,000 一個 45454.5455。
   */
  const suggestTo = () => {
    if (!fromAcc || !toAcc) return;
    const fa = num(fromAmount);
    if (fa <= 0) return;
    const fromRate = rates[fromAcc.currency] ?? 1;
    const toRate = rates[toAcc.currency] ?? 1;
    if (toRate <= 0) return;
    // amount_from * fromRate(TWD) / toRate = amount_to
    const est = (fa * fromRate) / toRate;
    setToAmount(groupDigits(String(Math.round(est * 10000) / 10000)));
  };

  // 備註不影響任何試算結果，所以不進 body —— 進去的話打備註就會重送一次。
  const previewBody = useMemo((): Record<string, unknown> | null => {
    if (!fromCashId || !toCashId || num(fromAmount) <= 0 || num(toAmount) <= 0) return null;
    return {
      date,
      fromCashId,
      toCashId,
      fromAmount: num(fromAmount),
      toAmount: num(toAmount),
    };
  }, [date, fromCashId, toCashId, fromAmount, toAmount]);

  const { pv, pvErr, pending: pvPending } = usePreview<FxPreview>(previewBody, (body, signal) =>
    api.previewFx(body, signal),
  );

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy || pv?.warning) return;
    if (!fromCashId || !toCashId) {
      setErr({ field: fromCashId ? 'toCash' : 'fromCash', message: '請選擇轉出與轉入帳戶' });
      return;
    }
    if (num(fromAmount) <= 0 || num(toAmount) <= 0) {
      setErr({
        field: num(fromAmount) > 0 ? 'toAmount' : 'fromAmount',
        message: '轉出／轉入金額都要大於 0',
      });
      return;
    }
    setBusy(true);
    setErr(null);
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
      setErr({ field: '', message: e2 instanceof Error ? e2.message : '儲存失敗' });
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
      title: ccyAmount(c.amount, c.currency),
      disabled: c.id === other,
    }));
  const balanceHint = (acc: CashRow | null): ReactNode =>
    acc ? (
      <>
        {acc.institution} 目前 <span className="num">{ccyAmount(acc.amount, acc.currency, { code: false })}</span> {acc.currency}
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
          onChange={(v) => {
            setFromCashId(v);
            clearErr('fromCash');
          }}
          placeholder="請選擇"
          hint={balanceHint(fromAcc)}
          error={errorFor('fromCash')}
        />
        <PickField
          label="轉入帳戶"
          variant="accent2"
          options={accountOptions(fromCashId)}
          value={toCashId}
          onChange={(v) => {
            setToCashId(v);
            clearErr('toCash');
          }}
          placeholder="請選擇"
          hint={balanceHint(toAcc)}
          error={errorFor('toCash')}
        />

        <div className="rec-grid-2">
          <Field label={`轉出金額${fromAcc ? `（${fromAcc.currency}）` : ''}`} error={errorFor('fromAmount')}>
            <NumberInput
              emphasis
              value={fromAmount}
              onChange={(e) => {
                setFromAmount(e.target.value);
                clearErr('fromAmount');
              }}
              onBlur={() => setFromAmount(groupDigits)}
              placeholder="例如 10,000"
            />
          </Field>
          <Field
            label={`轉入金額${toAcc ? `（${toAcc.currency}）` : ''}`}
            error={errorFor('toAmount')}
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
              onChange={(e) => {
                setToAmount(e.target.value);
                clearErr('toAmount');
              }}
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
          value={pv && !pv.warning ? (pv.isFx ? formatCrossRate(pv.fromCurrency, pv.toCurrency, pv.rate) : ccyAmount(pv.toAmount, pv.toCurrency, { code: false })) : '—'}
          detail={
            pv
              ? pv.isFx
                ? `${pv.fromCurrency} → ${pv.toCurrency}`
                : pv.toCurrency
              : pvErr
                ? `試算失敗：${pvErr}`
                : pvPending
                  ? '試算中…'
                  : '選好兩個帳戶、填好金額後試算'
          }
        >
          {pv && !pv.warning && (
            <>
              <div className="fm-summary-row">
                <span>轉出後餘額</span>
                <span className="fm-summary-num">
                  <span className="num">{ccyAmount(pv.fromBalance - pv.fromAmount, pv.fromCurrency, { code: false })}</span> {pv.fromCurrency}
                </span>
              </div>
              <div className="fm-summary-row">
                <span>轉入後餘額</span>
                <span className="fm-summary-num">
                  <span className="num">{ccyAmount(pv.toBalance + pv.toAmount, pv.toCurrency, { code: false })}</span> {pv.toCurrency}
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

        <FormError>{err && !err.field ? err.message : ''}</FormError>
      </form>
    </Modal>
  );
}
