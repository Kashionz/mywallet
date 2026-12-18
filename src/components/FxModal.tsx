import { useId, useMemo, useState, type FormEvent, type ReactNode } from 'react';
import { api } from '../api';
import type { CashRow, FxPreview, FxTransfer } from '../types';
import { ccyAmount, formatCrossRate } from '../format';
import Modal from './Modal';
import { Field, NumberInput, SummaryBlock, TextInput, useDirty, useFieldError } from './form';
import { AmountInput, Cells, DateCell, fxSentence, rateOf } from './modals/mobile';
import { FormError, FormFooter, PickField, type PickOption } from './modals/parts';
import { Icon } from './mx/icons';
import { usePreview } from './modals/usePreview';
import { groupDigits, localToday, num } from './record/recordUtils';
import { useIsMobile } from '../hooks/useMediaQuery';

/**
 * 記一筆換匯或同幣轉帳。
 * 轉出／轉入金額都由使用者填（真實成交匯差各行不同，不代填猜匯率）。
 *
 * 560px：轉出帳戶 → 轉入帳戶（帳戶少時是 chips）→ 轉出金額｜轉入金額（同一件事才並排）
 * → 日期 → 備註 → 試算（後端 `/api/fx-transfers/preview`：類型、成交匯率、兩邊的餘額，
 * 在操作列正上方）。「刪除紀錄不還原餘額」是這個動作**不會**做的事，放在操作列左邊。
 *
 * 手機把同一件事排成兩張面板：上面是錢從哪裡出去、出去多少，下面是進到哪裡、進來
 * 多少，中間的圓鈕把兩邊整組對調。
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
  const { err, setErr, errorFor, clearErr } = useFieldError();
  const mobile = useIsMobile();
  const dirty = useDirty([fromAmount, toAmount, note]);

  const fromAcc = useMemo(() => cash.find((c) => c.id === fromCashId) ?? null, [cash, fromCashId]);
  const toAcc = useMemo(() => cash.find((c) => c.id === toCashId) ?? null, [cash, toCashId]);

  const isEdit = Boolean(editing?.id);

  /**
   * 依市價匯率粗估轉入金額，可再改。
   *
   * 走 `groupDigits`：粗估鈕在欄名旁邊（`aside`），按下去焦點留在鈕上，輸入框的
   * `onBlur` 補千分位永遠不會觸發 —— 不自己補的話同一列會一個 10,000 一個 45454.5455。
   *
   * 手機：沒有匯率就不給這顆鈕（拿 1 去乘是編一個數字），並照轉入幣別取位 —— 台幣、
   * 日圓帳戶沒有小數。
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
    const digits = mobile ? (['TWD', 'JPY'].includes(toAcc.currency) ? 0 : 2) : 4;
    setToAmount(groupDigits(String(Math.round(est * 10 ** digits) / 10 ** digits)));
    if (mobile) clearErr('toAmount');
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
      // 編輯既有紀錄：後端試算要先把這一筆的舊影響還原，否則餘額會被重複扣一次，
      // 轉出帳戶餘額已降低時還會被誤判成「餘額不足」而鎖死儲存鈕。
      ...(editing?.id ? { excludeId: editing.id } : {}),
    };
  }, [date, fromCashId, toCashId, fromAmount, toAmount, editing?.id]);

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
        message: '轉出與轉入金額都要大於 0（換匯請填實際成交的兩邊金額）',
      });
      return;
    }
    if (mobile && !date) {
      setErr({ field: 'date', message: '請選擇日期' });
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
  const crossing = Boolean(fromAcc && toAcc && fromAcc.currency !== toAcc.currency);
  const missingRate = !mobile || !crossing ? null : ([fromAcc!.currency, toAcc!.currency].find((c) => rateOf(rates, c) === null) ?? null);
  const showSuggest = crossing && !missingRate;

  /** 兩邊整組對調（帳戶與金額）；錯誤跟著欄位走，對調後重新檢查 */
  const swap = () => {
    setFromCashId(toCashId);
    setToCashId(fromCashId);
    setFromAmount(toAmount);
    setToAmount(fromAmount);
    setErr(null);
  };

  const fromField = (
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
  );
  const toField = (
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
  );
  const fromAmountField = (
    <Field label={`轉出金額${fromAcc ? `（${fromAcc.currency}）` : ''}`} error={errorFor('fromAmount')}>
      {mobile ? (
        <AmountInput
          value={fromAmount}
          onText={(v) => {
            setFromAmount(v);
            clearErr('fromAmount');
          }}
          placeholder="0"
        />
      ) : (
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
      )}
    </Field>
  );
  const toAmountField = (
    <Field
      label={`轉入金額${toAcc ? `（${toAcc.currency}）` : ''}`}
      error={errorFor('toAmount')}
      hint={missingRate ? `目前沒有 ${missingRate} 匯率，請填實際成交金額` : undefined}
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
      {mobile ? (
        <AmountInput
          value={toAmount}
          onText={(v) => {
            setToAmount(v);
            clearErr('toAmount');
          }}
          placeholder="0"
        />
      ) : (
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
      )}
    </Field>
  );

  return (
    <Modal
      title={isEdit ? '編輯換匯／轉帳' : '記一筆換匯／轉帳'}
      description={isEdit ? '會先還原這一筆原本的影響，再套用新的帳戶與金額。' : '會同時加減兩個現金帳戶的餘額。'}
      maxWidth={560}
      className="mf-modal rx-fx"
      dirty={dirty}
      busy={busy}
      onClose={onClose}
      footer={
        <FormFooter
          formId={formId}
          busy={busy}
          disabled={Boolean(pv?.warning)}
          label={isEdit ? '儲存修改' : '記錄'}
          note="刪除紀錄不會還原餘額"
        />
      }
    >
      <form id={formId} className="rec-form" onSubmit={submit} noValidate aria-label="換匯／轉帳">
        {mobile ? (
          <div className="mx-fx">
            <div className="mx-fx-side">
              {fromField}
              {fromAmountField}
            </div>
            <button type="button" className="mx-fx-swap" aria-label="對調轉出與轉入" title="對調轉出與轉入" onClick={swap}>
              <Icon name="sort" />
            </button>
            <div className="mx-fx-side">
              {toField}
              {toAmountField}
            </div>
          </div>
        ) : (
          <>
            {fromField}
            {toField}

            <div className="rec-grid-2">
              {fromAmountField}
              {toAmountField}
            </div>
          </>
        )}

        <Cells>
          {mobile ? (
            <DateCell
              value={date}
              error={errorFor('date')}
              onChange={(v) => {
                setDate(v);
                clearErr('date');
              }}
            />
          ) : (
            <Field label="日期" className="rx-half">
              <TextInput type="date" mono value={date} onChange={(e) => setDate(e.target.value)} />
            </Field>
          )}
          <Field label="備註">
            <TextInput value={note} onChange={(e) => setNote(e.target.value)} placeholder="例如 補交割款；可留空" />
          </Field>
        </Cells>

        <SummaryBlock
          className={mobile && pv?.isFx ? 'is-rate' : undefined}
          label={pv ? (pv.isFx ? (mobile ? '成交匯率' : '換匯 · 成交匯率') : '同幣轉帳') : '試算結果'}
          value={
            pv && !pv.warning
              ? !pv.isFx
                ? ccyAmount(pv.toAmount, pv.toCurrency, { code: false })
                : mobile
                  ? fxSentence(pv.fromCurrency, pv.toCurrency, pv.rate)
                  : formatCrossRate(pv.fromCurrency, pv.toCurrency, pv.rate)
              : '—'
          }
          alert={pv?.warning}
          detail={
            pv
              ? pv.isFx
                ? mobile
                  ? undefined
                  : `${pv.fromCurrency} → ${pv.toCurrency}`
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
          {mobile && pvPending && (
            // 試算中先把兩列佔好，數字回來時整張單子不會跳高
            <>
              <div className="fm-summary-row">
                <span>轉出後餘額</span>
                <span className="fm-summary-num">—</span>
              </div>
              <div className="fm-summary-row">
                <span>轉入後餘額</span>
                <span className="fm-summary-num">—</span>
              </div>
            </>
          )}
        </SummaryBlock>

        <FormError>{err && !err.field ? err.message : ''}</FormError>
      </form>
    </Modal>
  );
}
