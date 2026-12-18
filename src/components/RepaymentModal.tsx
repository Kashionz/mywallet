import { useId, useMemo, useState, type FormEvent } from 'react';
import { api } from '../api';
import type { CashRow, Liability, Repayment, RepaymentPreview } from '../types';
import { ccyAmount } from '../format';
import Modal from './Modal';
import { Disclosure, Field, NumberInput, SummaryBlock, TextInput, useDirty, useFieldError } from './form';
import { Cells, DateCell, StageAmount } from './modals/mobile';
import { FormError, FormFooter, PickField } from './modals/parts';
import { usePreview } from './modals/usePreview';
import { groupDigits, localToday, num } from './record/recordUtils';
import { useIsMobile } from '../hooks/useMediaQuery';

/**
 * 記一筆還款（含繳卡費）。
 *
 * 實付總額扣現金並減負債餘額。新增的紀錄不拆利息（全額減負債）；**編輯**舊紀錄時
 * 沿用它原本記的利息 —— 那一部分當初沒有減負債，存檔時把它當 0 送出去的話，後端
 * 會把「沒改任何東西」算成多還了那筆利息的本金。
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

  const [date, setDate] = useState(editing?.date || localToday());
  const [liabilityId, setLiabilityId] = useState(initialLiability);
  const [amount, setAmount] = useState(groupDigits(initialAmount));
  const [cashId, setCashId] = useState(
    editing?.cashId ?? initialTarget?.cashId ?? '',
  );
  const [note, setNote] = useState(editing?.note || '');
  const [busy, setBusy] = useState(false);
  const { err, setErr, errorFor, clearErr } = useFieldError();
  const mobile = useIsMobile();
  const noteDirty = useDirty([note]);

  const liability = useMemo(
    () => liabilities.find((l) => l.id === liabilityId) ?? null,
    [liabilities, liabilityId],
  );

  /** 幫使用者帶進來的金額：待繳提示的、或這筆負債的應繳。編輯舊紀錄時是原本那一筆 */
  const suggested = editing
    ? String(editing.amount)
    : preset && preset.liabilityId === liabilityId && Number(preset.amount) > 0
      ? String(preset.amount)
      : liability
        ? suggestedPayAmount(liability)
        : '';
  const amountChanged = amount !== '' && num(amount) !== num(suggested);

  // 編輯：沿用原紀錄的利息（不可為負、不可大於實付；後端的不變條件 1）。新增一律 0
  const interest = editing ? Math.min(Math.max(editing.interest ?? 0, 0), Math.max(num(amount), 0)) : 0;
  /** 負債與帳戶的原幣金額（外幣兩位小數），幣別另外寫在後面 */
  const amt = (n: number, ccy: string | undefined) => ccyAmount(n, ccy, { code: false });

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

  // 備註不影響 balanceAfter／cashAfter／warning，所以不進 body —— 進去的話
  // 每打一段備註就會多送一次試算（雲端路徑還多一次 proxy 來回）。
  const previewBody = useMemo((): Record<string, unknown> | null => {
    if (!liabilityId || num(amount) <= 0) return null;
    return {
      date,
      liabilityId,
      cashId,
      amount: num(amount),
      // 新增：0 = 全額減負債；編輯：沿用原紀錄的利息（只有本金減負債）
      interest,
      // 編輯既有紀錄：後端試算先還原這一筆的舊影響（已繳清的負債才不會被誤判超額而鎖死）
      ...(editing?.id ? { excludeId: editing.id } : {}),
    };
  }, [date, liabilityId, cashId, amount, interest, editing?.id]);

  const { pv, pvErr, pending: pvPending } = usePreview<RepaymentPreview>(
    previewBody,
    (body, signal) => api.previewRepayment(body, signal),
    250,
  );

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy || pv?.warning) return;
    if (!liabilityId) {
      setErr({ field: 'liability', message: '還沒選負債：點上面要還的那一筆。' });
      return;
    }
    if (num(amount) <= 0) {
      setErr({ field: 'amount', message: '實付金額要大於 0：填這次實際繳出去的錢。' });
      return;
    }
    if (mobile && !date) {
      setErr({ field: 'date', message: '請選擇還款日期' });
      return;
    }
    setBusy(true);
    setErr(null);
    try {
      await onSave({
        date,
        liabilityId,
        cashId,
        amount: num(amount),
        interest,
        note: note.trim(),
      });
    } catch (e2) {
      setErr({ field: '', message: e2 instanceof Error ? e2.message : '儲存失敗，請再按一次。' });
    } finally {
      setBusy(false);
    }
  };

  const payLabel = `實付金額${liability ? `（${liability.currency}）` : ''}`;
  const payHint = mobile ? (
    // 金額本身就是帶進來的，不用再寫一次；改過之後才給一顆帶回來的鈕
    !isEdit && suggested && amountChanged ? (
      <button
        type="button"
        className="fm-link"
        onClick={() => {
          setAmount(groupDigits(suggested));
          clearErr('amount');
        }}
      >
        帶回{liability?.kind === 'card' ? '本期應繳' : '應繳金額'} <span className="num">{amt(num(suggested), liability?.currency)}</span>
      </button>
    ) : undefined
  ) : !isEdit && liability?.kind === 'card' && liability.balance > 0 ? (
      <>
        已帶入本期餘額 <span className="num">{amt(liability.balance, liability.currency)}</span>{' '}
        {liability.currency}，可再改。
      </>
    ) : undefined;

  return (
    <Modal
      title={isEdit ? '編輯還款紀錄' : '記一筆還款'}
      description={
        !mobile
          ? '扣現金帳戶並減負債餘額。編輯會先還原舊影響再套用；刪除紀錄不還原任何一邊。'
          : isEdit
            ? '先還原這一筆原本的影響，再套用新的。'
            : '扣現金帳戶並減負債餘額。'
      }
      maxWidth={560}
      className="mf-modal lg-modal lg-repay"
      dirty={noteDirty || amountChanged}
      busy={busy}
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
        <Cells>
          <PickField
            label="負債"
            options={liabilities.map((l) => ({
              value: l.id,
              label: l.institution,
              title: `餘額 ${ccyAmount(l.balance, l.currency)}`,
            }))}
            value={liabilityId}
            onChange={(v) => {
              changeLiability(v);
              clearErr('liability');
            }}
            error={errorFor('liability')}
            placeholder="請選擇"
            hint={
              liability && !mobile ? (
                <>
                  目前餘額 <span className="num">{amt(liability.balance, liability.currency)}</span> {liability.currency}
                </>
              ) : undefined
            }
          />
        </Cells>

        {/* 金額先（要想的那一格），日期後（多半就是今天） */}
        {mobile ? (
          <StageAmount
            label={payLabel}
            error={errorFor('amount')}
            hint={payHint}
            amount={amount}
            onAmount={(v) => {
              setAmount(v);
              clearErr('amount');
            }}
            currency=""
          />
        ) : (
          <div className="lg-pair lg-pair--even">
            <Field
              label={payLabel}
              error={errorFor('amount')}
              hint={payHint}
            >
              <NumberInput
                emphasis
                value={amount}
                onChange={(e) => {
                  setAmount(e.target.value);
                  clearErr('amount');
                }}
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
            <Field label="日期">
              <TextInput type="date" mono value={date} onChange={(e) => setDate(e.target.value)} />
            </Field>
          </div>
        )}

        <Cells>
          {mobile && (
            <DateCell
              value={date}
              error={errorFor('date')}
              onChange={(v) => {
                setDate(v);
                clearErr('date');
              }}
            />
          )}
          <PickField
            label="扣款帳戶"
            variant="accent2"
            options={options.map((c) => ({
              value: c.id,
              label: c.institution,
              title: ccyAmount(c.amount, c.currency),
            }))}
            value={cashId}
            onChange={setCashId}
            noneLabel="不動現金"
            noneTitle="只減負債餘額，不扣任何現金帳戶"
            hint={
              liability && options.length === 0
                ? `沒有 ${liability.currency} 的現金帳戶；扣款帳戶必須跟負債同幣別。`
                : !cashId && liability
                  ? '只減負債餘額，不扣任何現金帳戶。'
                  : undefined
            }
          />

          <Disclosure summary={note.trim() ? '備註（已填）' : '備註'} defaultOpen={Boolean(editing?.note)}>
            <Field label="備註">
              <TextInput value={note} onChange={(e) => setNote(e.target.value)} placeholder="可留空" />
            </Field>
          </Disclosure>
        </Cells>

        <SummaryBlock
          label="還款後負債餘額"
          alert={pv?.warning}
          value={
            pv && !pv.warning ? (
              <>
                {amt(pv.balanceAfter, pv.currency)} <span className="lg-ccy">{pv.currency}</span>
              </>
            ) : (
              '—'
            )
          }
          detail={
            pv && !pv.warning
              ? mobile
                ? `目前 ${amt(pv.balanceBefore, pv.currency)}`
                : `目前 ${amt(pv.balanceBefore, pv.currency)}，這次減少 ${amt(pv.principal, pv.currency)}`
              : pvErr
                ? `試算失敗：${pvErr}。改一下金額或日期會再試一次。`
                : pvPending
                  ? '試算中…'
                  : pv?.warning
                    ? mobile
                      ? undefined
                      : '這筆還款存不了，看下面的原因'
                    : '選好負債、填好金額後試算'
          }
        >
          {pv && !pv.warning && interest > 0 && (
            <div className="fm-summary-row">
              <span>本金（減負債）</span>
              <span className="fm-summary-num">
                <span className="num">{amt(pv.principal, pv.currency)}</span> {pv.currency}
              </span>
            </div>
          )}
          {interest > 0 && (
            <div className="fm-summary-row">
              <span>其中利息（沿用原紀錄，只有本金減負債）</span>
              <span className="fm-summary-num">
                <span className="num">{amt(interest, liability?.currency)}</span> {liability?.currency}
              </span>
            </div>
          )}
          {pv && !pv.warning && pv.cashId && (
            <div className="fm-summary-row">
              <span>扣款後帳戶餘額</span>
              <span className="fm-summary-num">
                <span className="num">{amt(pv.cashAfter, pv.currency)}</span> {pv.currency}
              </span>
            </div>
          )}
          {mobile && pvPending && cashId && (
            // 試算中先把這一列佔好，數字回來時整張單子不會跳高
            <div className="fm-summary-row">
              <span>扣款後帳戶餘額</span>
              <span className="fm-summary-num">—</span>
            </div>
          )}
        </SummaryBlock>

        <FormError>{err && !err.field ? err.message : ''}</FormError>
      </form>
    </Modal>
  );
}
