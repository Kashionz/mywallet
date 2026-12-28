import { useId, useMemo, useState, type FormEvent } from 'react';
import type { CashRow, Liability, LiabilityKind } from '../types';
import {
  annualRateFromPayment,
  formatCalcNumber,
  monthlyPaymentFromRate,
} from '../loanMath';
import { ccyAmount, formatFxRateToTwd, twdMoney } from '../format';
import Modal from './Modal';
import { Disclosure, Field, FormSegmented, NumberInput, SummaryBlock, TextInput, useDirty, useFieldError } from './form';
import { CURRENCIES } from './modals/constants';
import { Cells, StageAmount, rateOf } from './modals/mobile';
import { CurrencyAmount, FormError, FormFooter, PickField } from './modals/parts';
import { groupDigits, num } from './record/recordUtils';
import { useIsMobile } from '../hooks/useMediaQuery';

const SUGGEST_LIST_ID = 'liability-institution-suggestions';

type Driver = 'rate' | 'payment' | null;

interface Props {
  row: Liability | null;
  /** 現有負債；新增時名稱 datalist 從此取同 kind 的 institution */
  liabilities: Liability[];
  cash: CashRow[];
  rates: Record<string, number>;
  onClose: () => void;
  onSave: (payload: Record<string, unknown>) => Promise<void>;
}

/**
 * 互推算出來的月付金也要補千分位 —— 同一個欄位打開時是「1,500」、動了年利率
 * 之後變成「1500」的話，看起來像換了一種數字。年利率不套（不會到四位數）。
 */
const pmtText = (value: number) => groupDigits(formatCalcNumber(value, 2));

export default function LiabilityModal({
  row,
  liabilities,
  cash,
  rates,
  onClose,
  onSave,
}: Props) {
  const formId = `liability-${useId().replace(/:/g, '')}`;
  const [kind, setKind] = useState<LiabilityKind>(row?.kind ?? 'card');
  const [institution, setInstitution] = useState(row?.institution ?? '');
  const [currency, setCurrency] = useState(row?.currency ?? 'TWD');
  const [balance, setBalance] = useState(groupDigits(String(row?.balance ?? '')));
  const [rate, setRate] = useState(row?.rate ? String(row.rate) : '');
  const [monthly, setMonthly] = useState(row?.monthlyPayment ? groupDigits(String(row.monthlyPayment)) : '');
  const [termMonths, setTermMonths] = useState(row?.termMonths ? String(row.termMonths) : '');
  const [dueDay, setDueDay] = useState(row?.dueDay ? String(row.dueDay) : '');
  const [cashId, setCashId] = useState(row?.cashId ?? '');
  const [note, setNote] = useState(row?.note ?? '');
  const [driver, setDriver] = useState<Driver>(null);
  const [calcHint, setCalcHint] = useState('');
  const [cleared, setCleared] = useState(false);
  const [busy, setBusy] = useState(false);
  // 「更多」受控：錯誤落在收起來的欄位（信用卡的剩餘期數）時要自己打開
  const [moreOpen, setMoreOpen] = useState(
    Boolean(row?.note) || (row?.kind === 'card' && Boolean(row.rate || row.monthlyPayment || row.termMonths)),
  );
  const { err, setErr, errorFor, clearErr } = useFieldError();
  const mobile = useIsMobile();
  const dirty = useDirty([institution, balance, rate, monthly, termMonths, dueDay, note]);

  // 新增模式：同 kind 既有名稱去重後當 datalist 建議（只帶名稱，見 spec）。
  const nameSuggestions = useMemo(() => {
    const seen = new Set<string>();
    const names: string[] = [];
    for (const l of liabilities) {
      if (l.kind !== kind) continue;
      const name = l.institution.trim();
      if (!name || seen.has(name)) continue;
      seen.add(name);
      names.push(name);
    }
    names.sort((a, b) => a.localeCompare(b, 'zh-Hant'));
    return names;
  }, [liabilities, kind]);

  // 扣款帳戶只能選同幣別的 —— 後端 check_cash_link 也會擋，但不要讓使用者
  // 按下儲存才發現（不變條件 4）。
  const options = cash.filter((c) => c.currency === currency);

  const changeCurrency = (next: string) => {
    setCurrency(next);
    const stillValid = cash.some((c) => c.id === cashId && c.currency === next);
    if (cashId && !stillValid) {
      setCashId('');
      setCleared(true);
    }
  };

  const balanceValue = num(balance);
  const termValue = Math.trunc(num(termMonths));
  // 手機：沒有這個幣別的匯率就講沒有，不拿 1 去乘出一個假的台幣金額
  const fxRate = mobile ? rateOf(rates, currency) : (rates[currency] ?? 1);

  /** 依 driver 與目前數字互推；回傳下一組 rate/monthly 字串。 */
  const recompute = (
    nextDriver: Driver,
    bal: number,
    term: number,
    rateStr: string,
    monthlyStr: string,
  ): { rate: string; monthly: string; hint: string } => {
    if (!(bal > 0) || !(term > 0)) {
      return { rate: rateStr, monthly: monthlyStr, hint: '' };
    }

    // 有 driver 用 driver；null 時優先用年利率推月付，否則用月付推年利率
    let mode: 'rate' | 'payment' | null = nextDriver;
    if (mode === null) {
      if (rateStr.trim() !== '') mode = 'rate';
      else if (monthlyStr.trim() !== '') mode = 'payment';
    }

    if (mode === 'rate' && rateStr.trim() !== '') {
      const pmt = monthlyPaymentFromRate(bal, num(rateStr), term);
      if (pmt == null) {
        return {
          rate: rateStr,
          monthly: monthlyStr,
          hint: '無法由年利率推算月付，請檢查餘額與期數。',
        };
      }
      return { rate: rateStr, monthly: pmtText(pmt), hint: '' };
    }

    if (mode === 'payment' && monthlyStr.trim() !== '') {
      const solved = annualRateFromPayment(bal, num(monthlyStr), term);
      if (solved == null) {
        return {
          rate: rateStr,
          monthly: monthlyStr,
          hint: '以這筆月付在期數內還不完本金（連零利率都不夠），無法推算年利率。',
        };
      }
      return { rate: formatCalcNumber(solved, 3), monthly: monthlyStr, hint: '' };
    }

    return { rate: rateStr, monthly: monthlyStr, hint: '' };
  };

  const onBalanceChange = (raw: string) => {
    setBalance(raw);
    const bal = num(raw);
    const term = Math.trunc(num(termMonths));
    const next = recompute(driver, bal, term, rate, monthly);
    setRate(next.rate);
    setMonthly(next.monthly);
    setCalcHint(next.hint);
  };

  const onTermChange = (raw: string) => {
    setTermMonths(raw);
    const bal = num(balance);
    const term = Math.trunc(num(raw));
    const next = recompute(driver, bal, term, rate, monthly);
    setRate(next.rate);
    setMonthly(next.monthly);
    setCalcHint(next.hint);
  };

  const onRateChange = (raw: string) => {
    setRate(raw);
    setDriver('rate');
    const bal = num(balance);
    const term = Math.trunc(num(termMonths));
    if (!(bal > 0) || !(term > 0)) {
      setCalcHint('');
      return;
    }
    if (!raw.trim()) {
      setCalcHint('');
      return;
    }
    const pmt = monthlyPaymentFromRate(bal, num(raw), term);
    if (pmt == null) {
      setCalcHint('無法由年利率推算月付，請檢查餘額與期數。');
      return;
    }
    setMonthly(pmtText(pmt));
    setCalcHint('');
  };

  const onMonthlyChange = (raw: string) => {
    setMonthly(raw);
    setDriver('payment');
    const bal = num(balance);
    const term = Math.trunc(num(termMonths));
    if (!(bal > 0) || !(term > 0)) {
      setCalcHint('');
      return;
    }
    if (!raw.trim()) {
      setCalcHint('');
      return;
    }
    const solved = annualRateFromPayment(bal, num(raw), term);
    if (solved == null) {
      setCalcHint('以這筆月付在期數內還不完本金（連零利率都不夠），無法推算年利率。');
      return;
    }
    setRate(formatCalcNumber(solved, 3));
    setCalcHint('');
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    if (!institution.trim()) {
      setErr({ field: 'institution', message: '還沒填名稱。寫上卡片或貸款的名字，例如「國泰 CUBE 卡」「房貸」。' });
      return;
    }
    const day = Math.trunc(num(dueDay));
    if (day < 0 || day > 31) {
      setErr({ field: 'dueDay', message: '繳款日要填每月的 1–31 號；不想被提醒就留空。' });
      return;
    }
    const term = Math.trunc(num(termMonths));
    if (term < 0 || term > 600) {
      setMoreOpen(true);
      setErr({ field: 'termMonths', message: '剩餘期數要在 1–600 個月之間；不需要互推年利率與月付就留空。' });
      return;
    }
    setBusy(true);
    setErr(null);
    try {
      await onSave({
        kind,
        institution: institution.trim(),
        currency,
        balance: balanceValue,
        rate: num(rate),
        monthlyPayment: num(monthly),
        termMonths: term,
        dueDay: day,
        cashId,
        // 編輯時保留「忽略本期」狀態，避免儲存表單把 dueAckDate 清掉
        dueAckDate: row?.dueAckDate ?? '',
        note: note.trim(),
      });
    } catch (e2) {
      setErr({ field: '', message: e2 instanceof Error ? e2.message : '儲存失敗，請再按一次儲存。' });
    } finally {
      // 成功時 App 會關 modal；409 衝突處理完不關、也不 throw，要解掉 busy
      setBusy(false);
    }
  };


  const calcOn = balanceValue > 0 && termValue > 0 && !calcHint && (num(rate) > 0 || num(monthly) > 0);
  const monthlyValue = num(monthly);
  /** 本息平均攤還：月付 × 期數 − 本金 = 總利息（只是顯示，不存） */
  const totalInterest = calcOn && monthlyValue > 0 ? monthlyValue * termValue - balanceValue : 0;
  const amt = (n: number) => ccyAmount(n, currency, { code: false });

  // 信用卡的年利率／期數／月付很少用（循環利息另計），收進「更多」；貸款的是主角
  const calcFilled = Boolean(rate.trim() || monthly.trim() || termMonths.trim());
  const calcInMore = kind === 'card';

  const calcBlock = (
    <div className="mf-calc lg-calc">
      <div className="rec-grid-3">
        <Field label="剩餘期數（月）" error={errorFor('termMonths')}>
          <NumberInput
            inputMode="numeric"
            value={termMonths}
            onChange={(e) => {
              onTermChange(e.target.value);
              clearErr('termMonths');
            }}
            placeholder="例如 240"
          />
        </Field>
        <Field label="年利率 %">
          <NumberInput value={rate} onChange={(e) => onRateChange(e.target.value)} placeholder="選填" />
        </Field>
        <Field label="月付金">
          <NumberInput
            value={monthly}
            onChange={(e) => onMonthlyChange(e.target.value)}
            onBlur={() => setMonthly(groupDigits)}
            placeholder={kind === 'card' ? '可留空' : '選填'}
          />
        </Field>
      </div>
      {calcHint ? (
        <p className="fm-error mf-row-hint" role="alert">
          {calcHint}
        </p>
      ) : (
        <p className="fm-hint mf-row-hint">
          {calcOn
            ? '年利率與月付依本息平均攤還互推，改一邊會重算另一邊。'
            : '都可留空。填了金額與剩餘期數，年利率與月付會依本息平均攤還互推。'}
        </p>
      )}
    </div>
  );

  const moreSummary = [
    calcInMore ? `利率與月付${calcFilled ? '（已填）' : ''}` : null,
    `備註${note.trim() ? '（已填）' : ''}`,
  ]
    .filter(Boolean)
    .join(' · ');

  const balanceLabel = kind === 'card' ? '本期應繳' : '剩餘本金';
  const balanceHint =
    currency === 'TWD' ? undefined : fxRate === null ? (
      `目前沒有 ${currency} 匯率，淨資產暫時換算不了這一筆`
    ) : (
      <>
        匯率 <span className="num">{formatFxRateToTwd(currency, fxRate)}</span>，約合台幣{' '}
        <span className="num">{twdMoney(balanceValue * fxRate)}</span>
      </>
    );
  // 離開欄位只是補千分位（數字沒變）就不重算互推 —— 打開舊資料時點一下再離開，
  // 不該把存好的月付換成算出來的
  const changeBalance = (text: string) => (num(text) === num(balance) ? setBalance(text) : onBalanceChange(text));

  const dueField = (
    <Field label="繳款日" error={errorFor('dueDay')} hint={mobile ? undefined : '留空＝不提醒'}>
      <NumberInput
        inputMode="numeric"
        value={dueDay}
        onChange={(e) => {
          setDueDay(e.target.value);
          clearErr('dueDay');
        }}
        placeholder={mobile ? '每月幾號，留空不提醒' : '每月幾號'}
      />
    </Field>
  );

  return (
    <Modal
      title={row ? '編輯債務' : '新增債務'}
      description={mobile ? '餘額手動維護，不計入總資產，另外算出淨資產。' : '餘額手動維護。負債不計入總資產，而是另外算出淨資產。'}
      maxWidth={560}
      className="mf-modal lg-modal lg-liability"
      dirty={dirty}
      busy={busy}
      onClose={onClose}
      footer={<FormFooter formId={formId} busy={busy} label="儲存" />}
    >
      <form id={formId} className="rec-form" onSubmit={submit} noValidate aria-label="負債">
        <Field label="種類" kind="group" className="lg-kind">
          <FormSegmented<LiabilityKind>
            options={[
              { value: 'card', label: '信用卡' },
              { value: 'loan', label: '貸款' },
            ]}
            value={kind}
            onChange={setKind}
          />
        </Field>

        <Cells>
          <Field label="名稱" error={errorFor('institution')}>
            <TextInput
              value={institution}
              onChange={(e) => {
                setInstitution(e.target.value);
                clearErr('institution');
              }}
              placeholder={kind === 'card' ? '例如 國泰 CUBE 卡' : '例如 房貸、信貸'}
              autoFocus={!row}
              list={!row ? SUGGEST_LIST_ID : undefined}
            />
          </Field>
        </Cells>
        {!row && (
          <datalist id={SUGGEST_LIST_ID}>
            {nameSuggestions.map((name) => (
              <option key={name} value={name} />
            ))}
          </datalist>
        )}

        {/* 金額與繳款日是同一張帳單的兩個數字：並排，金額寬、日子窄 */}
        {mobile ? (
          <StageAmount
            label={balanceLabel}
            hint={balanceHint}
            amount={balance}
            onAmount={changeBalance}
            currency={currency}
            onCurrency={changeCurrency}
            currencies={CURRENCIES}
          />
        ) : (
          <div className="lg-pair">
            <Field
              label={balanceLabel}
              hint={balanceHint}
            >
              <CurrencyAmount
                amount={balance}
                onAmount={changeBalance}
                currency={currency}
                onCurrency={changeCurrency}
                currencies={CURRENCIES}
              />
            </Field>
            {dueField}
          </div>
        )}

        <Cells>
          {mobile && dueField}
          {!calcInMore && calcBlock}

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
            noneLabel="不指定"
            noneTitle="每次記還款時自己選"
            hint={
              cleared
                ? '幣別改了，原本的扣款帳戶幣別不符已清空，請重選。'
                : options.length === 0
                  ? `沒有 ${currency} 的現金帳戶；扣款帳戶必須跟負債同幣別。`
                  : mobile
                    ? '只用來預填還款，到期會提醒，不會自動扣款。'
                    : '只用來預填還款。繳款日到了會在負債頁提醒，由你確認才記一筆還款，不會自動扣款。'
            }
          />

          <Disclosure summary={moreSummary} open={moreOpen} onOpenChange={setMoreOpen}>
            {calcInMore && calcBlock}
            <Field label="備註（選填）">
              <TextInput value={note} onChange={(e) => setNote(e.target.value)} />
            </Field>
          </Disclosure>
        </Cells>

        {calcOn && monthlyValue > 0 && (
          <SummaryBlock
            label="每月還款"
            detail={`共 ${termValue} 期 · 本息平均攤還`}
            value={
              <>
                {amt(monthlyValue)} <span className="lg-ccy">{currency}</span>
              </>
            }
          >
            {totalInterest >= 0.5 && (
              <div className="fm-summary-row">
                <span>預估總利息</span>
                <span className="fm-summary-num">
                  <span className="num">{amt(totalInterest)}</span> {currency}
                </span>
              </div>
            )}
          </SummaryBlock>
        )}

        <FormError>{err && !err.field ? err.message : ''}</FormError>
      </form>
    </Modal>
  );
}
