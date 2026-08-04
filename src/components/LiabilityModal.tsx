import { useMemo, useState } from 'react';
import type { CashRow, Liability, LiabilityKind } from '../types';
import { formatFxRateToTwd, money } from '../format';
import Modal from './Modal';

const CURRENCIES = ['TWD', 'JPY', 'USD', 'EUR', 'CNY', 'HKD', 'GBP', 'AUD'];
const SUGGEST_LIST_ID = 'liability-institution-suggestions';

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
  const [dueDay, setDueDay] = useState(row?.dueDay ? String(row.dueDay) : '');
  const [cashId, setCashId] = useState(row?.cashId ?? '');
  const [note, setNote] = useState(row?.note ?? '');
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
  const fxRate = rates[currency] ?? 1;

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
          <button className="btn" onClick={onClose} disabled={busy}>
            取消
          </button>
          <button className="btn primary" onClick={submit} disabled={busy}>
            {busy ? '儲存中…' : '儲存'}
          </button>
        </>
      }
    >
      {err && <div className="notice err">{err}</div>}

      <div className="field-row">
        <div className="field">
          <label>種類</label>
          <select value={kind} onChange={(e) => setKind(e.target.value as LiabilityKind)}>
            <option value="card">信用卡</option>
            <option value="loan">貸款</option>
          </select>
        </div>
        <div className="field">
          <label>名稱</label>
          <input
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
      </div>

      <div className="field-row">
        <div className="field">
          <label>幣別</label>
          <select value={currency} onChange={(e) => changeCurrency(e.target.value)}>
            {CURRENCIES.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </select>
        </div>
        <div className="field">
          <label>{kind === 'card' ? '本期應繳' : '剩餘本金'}</label>
          <input
            value={balance}
            onChange={(e) => setBalance(e.target.value)}
            inputMode="decimal"
          />
        </div>
      </div>

      <div className="field-row">
        <div className="field">
          <label>年利率 %（選填）</label>
          <input value={rate} onChange={(e) => setRate(e.target.value)} inputMode="decimal" />
        </div>
        <div className="field">
          <label>月付金（選填）</label>
          <input
            value={monthly}
            onChange={(e) => setMonthly(e.target.value)}
            inputMode="decimal"
            placeholder={kind === 'card' ? '卡費每月不同，可留空' : ''}
          />
        </div>
      </div>

      <div className="field-row">
        <div className="field">
          <label>繳款日（選填）</label>
          <input
            value={dueDay}
            onChange={(e) => setDueDay(e.target.value)}
            inputMode="numeric"
            placeholder="每月幾號，留空 = 不提醒"
          />
        </div>
        <div className="field">
          <label>扣款帳戶（選填）</label>
          <select value={cashId} onChange={(e) => setCashId(e.target.value)}>
            <option value="">不指定</option>
            {options.map((c) => (
              <option key={c.id} value={c.id}>
                {c.institution} {c.currency}
              </option>
            ))}
          </select>
        </div>
      </div>

      <div className="field">
        <label>備註（選填）</label>
        <input value={note} onChange={(e) => setNote(e.target.value)} />
      </div>

      {cleared && (
        <div className="notice info">幣別改了，原本的扣款帳戶幣別不符已清空，請重選。</div>
      )}

      {currency !== 'TWD' && (
        <div className="notice info">
          匯率 {formatFxRateToTwd(currency, fxRate)}，約合台幣 {money(balanceValue * fxRate)}
        </div>
      )}

      <div className="notice info">
        利率與月付金只用來顯示與預填，<strong>不會自動扣款</strong> —— 繳款日到了會在這一頁
        提示，由你按下確認才記一筆還款。
      </div>
    </Modal>
  );
}
