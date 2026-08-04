import { useEffect, useMemo, useState } from 'react';
import { api } from '../api';
import type { CashRow, Liability, Repayment, RepaymentPreview } from '../types';
import { money } from '../format';
import * as Dialog from 'radix-ui/dialog';
import Modal from './Modal';

/**
 * 記一筆還款（含繳卡費）。
 *
 * 實付總額扣現金，只有「實付 − 利息」減負債餘額 —— 利息是純支出，不還本。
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

export default function RepaymentModal({
  liabilities,
  cash,
  editing,
  preset,
  onClose,
  onSave,
}: Props) {
  const initialLiability = editing?.liabilityId || preset?.liabilityId || '';
  const initialAmount = editing
    ? String(editing.amount)
    : preset?.amount
      ? String(preset.amount)
      : '';

  const [date, setDate] = useState(editing?.date || today());
  const [liabilityId, setLiabilityId] = useState(initialLiability);
  const [amount, setAmount] = useState(initialAmount);
  const [interest, setInterest] = useState(editing?.interest ? String(editing.interest) : '');
  const [cashId, setCashId] = useState(
    editing?.cashId ?? liabilities.find((l) => l.id === initialLiability)?.cashId ?? '',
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
          interest: num(interest),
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
  }, [date, liabilityId, cashId, amount, interest, note]);

  const isEdit = Boolean(editing?.id);

  const submit = async () => {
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
        interest: num(interest),
        note: note.trim(),
      });
    } catch (e) {
      setErr(e instanceof Error ? e.message : '儲存失敗');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      title={isEdit ? '編輯還款紀錄' : '記一筆還款'}
      description="扣現金帳戶並減負債餘額。編輯會先還原舊影響再套用；刪除紀錄不還原任何一邊。"
      maxWidth={560}
      onClose={onClose}
      footer={
        <>
          <span className="grow" />
          <Dialog.Close asChild>
            <button className="btn" disabled={busy}>
              取消
            </button>
          </Dialog.Close>
          <button
            className="btn primary"
            onClick={submit}
            disabled={busy || Boolean(pv?.warning)}
          >
            {busy ? '儲存中…' : isEdit ? '儲存修改' : '記錄'}
          </button>
        </>
      }
    >
      {err && <div className="notice err">{err}</div>}

      <div className="field">
        <label>日期</label>
        <input type="date" value={date} onChange={(e) => setDate(e.target.value)} />
      </div>

      <div className="field">
        <label>負債</label>
        <select value={liabilityId} onChange={(e) => changeLiability(e.target.value)}>
          <option value="">請選擇</option>
          {liabilities.map((l) => (
            <option key={l.id} value={l.id}>
              {l.institution} · 餘額 {money(l.balance)} {l.currency}
            </option>
          ))}
        </select>
      </div>

      <div className="field-row">
        <div className="field">
          <label>實付金額{liability ? `（${liability.currency}）` : ''}</label>
          <input
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
            inputMode="decimal"
          />
        </div>
        <div className="field">
          <label>其中利息（選填）</label>
          <input
            value={interest}
            onChange={(e) => setInterest(e.target.value)}
            inputMode="decimal"
            placeholder="留空 = 全額扣本金"
          />
        </div>
      </div>

      <div className="field">
        <label>扣款帳戶</label>
        <select value={cashId} onChange={(e) => setCashId(e.target.value)}>
          <option value="">不動現金</option>
          {options.map((c) => (
            <option key={c.id} value={c.id}>
              {c.institution} · {c.currency} {money(c.amount)}
            </option>
          ))}
        </select>
      </div>

      <div className="field">
        <label>備註</label>
        <input value={note} onChange={(e) => setNote(e.target.value)} placeholder="可留空" />
      </div>

      {pv?.warning && <div className="notice err">{pv.warning}</div>}
      {pv && !pv.warning && (
        <>
          <div className="kv">
            <span>減本金</span>
            <span>
              {money(pv.principal)} {pv.currency}
            </span>
          </div>
          <div className="kv">
            <span>還款後負債餘額</span>
            <span>
              {money(pv.balanceAfter)} {pv.currency}
            </span>
          </div>
          {pv.cashId && (
            <div className="kv">
              <span>扣款後帳戶餘額</span>
              <span>
                {money(pv.cashAfter)} {pv.currency}
              </span>
            </div>
          )}
        </>
      )}
    </Modal>
  );
}
