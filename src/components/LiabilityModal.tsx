import { useMemo, useState } from 'react';
import type { CashRow, Liability, LiabilityKind } from '../types';
import {
  annualRateFromPayment,
  formatCalcNumber,
  monthlyPaymentFromRate,
} from '../loanMath';
import { formatFxRateToTwd, money } from '../format';
import * as Dialog from 'radix-ui/dialog';
import Modal from './Modal';
import LiabilityKindBadge from './LiabilityKindBadge';

const CURRENCIES = ['TWD', 'JPY', 'USD', 'EUR', 'CNY', 'HKD', 'GBP', 'AUD'];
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

const num = (raw: string) => Number(String(raw).replace(/,/g, '')) || 0;

export default function LiabilityModal({
  row,
  liabilities,
  cash,
  rates,
  onClose,
  onSave,
}: Props) {
  const [kind, setKind] = useState<LiabilityKind>(row?.kind ?? 'card');
  const [institution, setInstitution] = useState(row?.institution ?? '');
  const [currency, setCurrency] = useState(row?.currency ?? 'TWD');
  const [balance, setBalance] = useState(String(row?.balance ?? ''));
  const [rate, setRate] = useState(row?.rate ? String(row.rate) : '');
  const [monthly, setMonthly] = useState(row?.monthlyPayment ? String(row.monthlyPayment) : '');
  const [termMonths, setTermMonths] = useState(row?.termMonths ? String(row.termMonths) : '');
  const [dueDay, setDueDay] = useState(row?.dueDay ? String(row.dueDay) : '');
  const [cashId, setCashId] = useState(row?.cashId ?? '');
  const [note, setNote] = useState(row?.note ?? '');
  const [driver, setDriver] = useState<Driver>(null);
  const [calcHint, setCalcHint] = useState('');
  const [cleared, setCleared] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');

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
      return { rate: rateStr, monthly: formatCalcNumber(pmt, 2), hint: '' };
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
    setMonthly(formatCalcNumber(pmt, 2));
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

  const submit = async () => {
    if (!institution.trim()) {
      setErr('請填寫負債名稱');
      return;
    }
    const day = Math.trunc(num(dueDay));
    if (day < 0 || day > 31) {
      setErr('繳款日要在 1–31 之間，留空代表不追蹤到期');
      return;
    }
    const term = Math.trunc(num(termMonths));
    if (term < 0 || term > 600) {
      setErr('剩餘期數要在 1–600 個月之間，留空代表不互推');
      return;
    }
    setBusy(true);
    setErr('');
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
    } catch (e) {
      setErr(e instanceof Error ? e.message : '儲存失敗');
    } finally {
      // 成功時 App 會關 modal；409 衝突處理完不關、也不 throw，要解掉 busy
      setBusy(false);
    }
  };

  return (
    <Modal
      title={row ? '編輯負債' : '新增負債'}
      description="餘額手動維護。負債不計入總資產，而是另外算出淨資產。"
      maxWidth={520}
      onClose={onClose}
      footer={
        <>
          <span className="grow" />
          <Dialog.Close asChild>
            <button className="btn" disabled={busy}>
              取消
            </button>
          </Dialog.Close>
          <button className="btn primary" onClick={submit} disabled={busy}>
            {busy ? '儲存中…' : '儲存'}
          </button>
        </>
      }
    >
      {err && <div className="notice err">{err}</div>}

      <div className="field">
        <div id="liability-kind-label" className="field-label">
          種類
        </div>
        <div className="kind-toggle" role="group" aria-labelledby="liability-kind-label">
          <button
            type="button"
            className="kind-toggle-btn is-card"
            aria-pressed={kind === 'card'}
            onClick={() => setKind('card')}
          >
            <LiabilityKindBadge kind="card" size="md" />
          </button>
          <button
            type="button"
            className="kind-toggle-btn is-loan"
            aria-pressed={kind === 'loan'}
            onClick={() => setKind('loan')}
          >
            <LiabilityKindBadge kind="loan" size="md" />
          </button>
        </div>
      </div>

      <div className="field">
        <label htmlFor="liability-institution">名稱</label>
        <input
          id="liability-institution"
          value={institution}
          onChange={(e) => setInstitution(e.target.value)}
          placeholder={kind === 'card' ? '例如 國泰 CUBE 卡' : '例如 房貸、信貸'}
          autoFocus={!row}
          list={!row ? SUGGEST_LIST_ID : undefined}
        />
        {!row && (
          <datalist id={SUGGEST_LIST_ID}>
            {nameSuggestions.map((name) => (
              <option key={name} value={name} />
            ))}
          </datalist>
        )}
      </div>

      <div className="field-row">
        <div className="field">
          <label htmlFor="liability-currency">幣別</label>
          <select id="liability-currency" value={currency} onChange={(e) => changeCurrency(e.target.value)}>
            {CURRENCIES.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </select>
        </div>
        <div className="field">
          <label htmlFor="liability-balance">{kind === 'card' ? '本期應繳' : '剩餘本金'}</label>
          <input
            id="liability-balance"
            value={balance}
            onChange={(e) => onBalanceChange(e.target.value)}
            inputMode="decimal"
          />
        </div>
      </div>

      <div className="field-row">
        <div className="field">
          <label htmlFor="liability-term">剩餘期數（月，選填）</label>
          <input
            id="liability-term"
            value={termMonths}
            onChange={(e) => onTermChange(e.target.value)}
            inputMode="numeric"
            placeholder="例如 240；留空 = 不互推"
          />
        </div>
        <div className="field">
          <label htmlFor="liability-rate">年利率 %（選填）</label>
          <input id="liability-rate" value={rate} onChange={(e) => onRateChange(e.target.value)} inputMode="decimal" />
        </div>
      </div>

      <div className="field-row">
        <div className="field">
          <label htmlFor="liability-monthly">月付金（選填）</label>
          <input
            id="liability-monthly"
            value={monthly}
            onChange={(e) => onMonthlyChange(e.target.value)}
            inputMode="decimal"
            placeholder={kind === 'card' ? '卡費每月不同，可留空' : ''}
          />
        </div>
        <div className="field">
          <label htmlFor="liability-due-day">繳款日（選填）</label>
          <input
            id="liability-due-day"
            value={dueDay}
            onChange={(e) => setDueDay(e.target.value)}
            inputMode="numeric"
            placeholder="每月幾號，留空 = 不提醒"
          />
        </div>
      </div>

      <div className="field">
        <label htmlFor="liability-cash">扣款帳戶（選填）</label>
        <select id="liability-cash" value={cashId} onChange={(e) => setCashId(e.target.value)}>
          <option value="">不指定</option>
          {options.map((c) => (
            <option key={c.id} value={c.id}>
              {c.institution} {c.currency}
            </option>
          ))}
        </select>
      </div>

      <div className="field">
        <label htmlFor="liability-note">備註（選填）</label>
        <input id="liability-note" value={note} onChange={(e) => setNote(e.target.value)} />
      </div>

      {calcHint && <div className="notice err">{calcHint}</div>}

      {balanceValue > 0 && termValue > 0 && !calcHint && (num(rate) > 0 || num(monthly) > 0) && (
        <div className="notice info">
          年利率與月付依<strong>本息平均攤還</strong>互推（需餘額與剩餘期數）。改一邊會重算另一邊。
        </div>
      )}

      {cleared && (
        <div className="notice info">幣別改了，原本的扣款帳戶幣別不符已清空，請重選。</div>
      )}

      {currency !== 'TWD' && (
        <div className="notice info">
          匯率 {formatFxRateToTwd(currency, fxRate)}，約合台幣 {money(balanceValue * fxRate)}
        </div>
      )}

      <div className="notice info">
        利率與月付金用來顯示、預填與互推，<strong>不會自動扣款</strong> —— 繳款日到了會在這一頁
        提示，由你按下確認才記一筆還款。
      </div>
    </Modal>
  );
}
