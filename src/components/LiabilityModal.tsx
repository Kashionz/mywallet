import { useId, useMemo, useState, type FormEvent } from 'react';
import type { CashRow, Liability, LiabilityKind } from '../types';
import {
  annualRateFromPayment,
  formatCalcNumber,
  monthlyPaymentFromRate,
} from '../loanMath';
import { ccyAmount, formatFxRateToTwd, twdMoney } from '../format';
import Modal from './Modal';
import { Disclosure, Field, FormSegmented, NumberInput, Select, TextInput } from './form';
import { CURRENCIES } from './modals/constants';
import { FormError, FormFooter, PickField } from './modals/parts';
import { groupDigits, num } from './record/recordUtils';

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
  // `field` 有值 = 這則錯誤屬於某一格；空字串 = 整張表單的錯，畫在最下面
  const [err, setErr] = useState<{ field: string; message: string } | null>(null);

  const errorFor = (field: string) => (err?.field === field ? err.message : undefined);
  /** 改動某一格就把那一格的錯誤收掉 */
  const clearErr = (field: string) => setErr((cur) => (cur?.field === field ? null : cur));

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
  const fxRate = rates[currency] ?? 1;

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
      setErr({ field: 'institution', message: '請填寫負債名稱' });
      return;
    }
    const day = Math.trunc(num(dueDay));
    if (day < 0 || day > 31) {
      setErr({ field: 'dueDay', message: '繳款日要在 1–31 之間，留空代表不追蹤到期' });
      return;
    }
    const term = Math.trunc(num(termMonths));
    if (term < 0 || term > 600) {
      setErr({ field: 'termMonths', message: '剩餘期數要在 1–600 個月之間，留空代表不互推' });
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
      setErr({ field: '', message: e2 instanceof Error ? e2.message : '儲存失敗' });
    } finally {
      // 成功時 App 會關 modal；409 衝突處理完不關、也不 throw，要解掉 busy
      setBusy(false);
    }
  };

  const calcOn = balanceValue > 0 && termValue > 0 && !calcHint && (num(rate) > 0 || num(monthly) > 0);

  return (
    <Modal
      title={row ? '編輯債務' : '新增債務'}
      description="餘額手動維護。負債不計入總資產，而是另外算出淨資產。"
      maxWidth={560}
      className="mf-modal"
      onClose={onClose}
      footer={<FormFooter formId={formId} busy={busy} label="儲存" />}
    >
      <form id={formId} className="rec-form" onSubmit={submit} noValidate aria-label="負債">
        <div className="rec-grid-2">
          <Field label="種類" kind="group">
            <FormSegmented<LiabilityKind>
              options={[
                { value: 'card', label: '信用卡' },
                { value: 'loan', label: '貸款' },
              ]}
              value={kind}
              onChange={setKind}
            />
          </Field>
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
        </div>
        {!row && (
          <datalist id={SUGGEST_LIST_ID}>
            {nameSuggestions.map((name) => (
              <option key={name} value={name} />
            ))}
          </datalist>
        )}

        <div className="rec-grid-2">
          <Field label="幣別">
            <Select value={currency} onChange={(e) => changeCurrency(e.target.value)}>
              {CURRENCIES.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </Select>
          </Field>
          <Field
            label={kind === 'card' ? '本期應繳' : '剩餘本金'}
            hint={
              currency !== 'TWD' ? (
                <>
                  匯率 <span className="num">{formatFxRateToTwd(currency, fxRate)}</span>，約合台幣{' '}
                  <span className="num">{twdMoney(balanceValue * fxRate)}</span>
                </>
              ) : undefined
            }
          >
            <NumberInput
              emphasis
              value={balance}
              onChange={(e) => onBalanceChange(e.target.value)}
              onBlur={() => setBalance(groupDigits)}
              placeholder="0"
            />
          </Field>
        </div>

        {/* 互推三欄排在同一列：改任一格，另一格跟著變 */}
        <div className="mf-calc">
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
              {calcOn ? (
                <>
                  年利率與月付依<strong>本息平均攤還</strong>互推（需餘額與剩餘期數）。改一邊會重算另一邊。
                </>
              ) : (
                '都可留空。填了餘額與剩餘期數，年利率與月付會依本息平均攤還互推。'
              )}
            </p>
          )}
        </div>

        <div className="mf-due-row">
          <Field label="繳款日" error={errorFor('dueDay')}>
            <NumberInput
              inputMode="numeric"
              value={dueDay}
              onChange={(e) => {
                setDueDay(e.target.value);
                clearErr('dueDay');
              }}
              placeholder="每月幾號"
            />
          </Field>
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
                  : undefined
            }
          />
        </div>
        <p className="fm-hint mf-row-hint">
          繳款日留空＝不提醒。利率與月付金用來顯示、預填與互推，<strong>不會自動扣款</strong> ——
          繳款日到了會在負債頁提示，由你按下確認才記一筆還款。
        </p>

        <Disclosure summary={note.trim() ? '備註（已填）' : '備註'} defaultOpen={Boolean(row?.note)}>
          <Field label="備註（選填）">
            <TextInput value={note} onChange={(e) => setNote(e.target.value)} />
          </Field>
        </Disclosure>

        <FormError>{err && !err.field ? err.message : ''}</FormError>
      </form>
    </Modal>
  );
}
