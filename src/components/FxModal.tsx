import { useEffect, useMemo, useState } from 'react';
import { api } from '../api';
import type { CashRow, FxPreview, FxTransfer } from '../types';
import { formatCrossRate, money } from '../format';
import * as Dialog from 'radix-ui/dialog';
import Modal from './Modal';

/**
 * 記一筆換匯或同幣轉帳。
 * 轉出／轉入金額都由使用者填（真實成交匯差各行不同，不代填猜匯率）。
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

const label = (c: CashRow) =>
  `${c.institution} · ${c.currency} ${money(c.amount)}`;

export default function FxModal({ cash, rates, editing, onClose, onSave }: Props) {
  const [date, setDate] = useState(editing?.date || today());
  const [fromCashId, setFromCashId] = useState(editing?.fromCashId || '');
  const [toCashId, setToCashId] = useState(editing?.toCashId || '');
  const [fromAmount, setFromAmount] = useState(
    editing ? String(editing.fromAmount) : '',
  );
  const [toAmount, setToAmount] = useState(editing ? String(editing.toAmount) : '');
  const [note, setNote] = useState(editing?.note || '');
  const [pv, setPv] = useState<FxPreview | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');

  const fromAcc = useMemo(
    () => cash.find((c) => c.id === fromCashId) ?? null,
    [cash, fromCashId],
  );
  const toAcc = useMemo(
    () => cash.find((c) => c.id === toCashId) ?? null,
    [cash, toCashId],
  );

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

  const submit = async () => {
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
    } catch (e) {
      setErr(e instanceof Error ? e.message : '儲存失敗');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      title={isEdit ? '編輯換匯／轉帳' : '記一筆換匯／轉帳'}
      description="會同時加減兩個現金帳戶餘額。編輯會先還原舊影響再套用；刪除紀錄不還原餘額。"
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
          <button className="btn primary" onClick={submit} disabled={busy || Boolean(pv?.warning)}>
            {busy ? '儲存中…' : isEdit ? '儲存修改' : '記錄'}
          </button>
        </>
      }
    >
      {err && <div className="notice err">{err}</div>}

      <div className="field">
        <label htmlFor="fx-date">日期</label>
        <input id="fx-date" type="date" value={date} onChange={(e) => setDate(e.target.value)} />
      </div>

      <div className="field">
        <label htmlFor="fx-from-cash">轉出帳戶</label>
        <select id="fx-from-cash" value={fromCashId} onChange={(e) => setFromCashId(e.target.value)}>
          <option value="">請選擇</option>
          {cash.map((c) => (
            <option key={c.id} value={c.id} disabled={c.id === toCashId}>
              {label(c)}
            </option>
          ))}
        </select>
      </div>

      <div className="field">
        <label htmlFor="fx-to-cash">轉入帳戶</label>
        <select id="fx-to-cash" value={toCashId} onChange={(e) => setToCashId(e.target.value)}>
          <option value="">請選擇</option>
          {cash.map((c) => (
            <option key={c.id} value={c.id} disabled={c.id === fromCashId}>
              {label(c)}
            </option>
          ))}
        </select>
      </div>

      <div className="field-row">
        <div className="field">
          <label htmlFor="fx-from-amount">轉出金額{fromAcc ? `（${fromAcc.currency}）` : ''}</label>
          <input
            id="fx-from-amount"
            value={fromAmount}
            onChange={(e) => setFromAmount(e.target.value)}
            inputMode="decimal"
            placeholder="例如 10000"
          />
        </div>
        <div className="field">
          <label htmlFor="fx-to-amount">轉入金額{toAcc ? `（${toAcc.currency}）` : ''}</label>
          <input
            id="fx-to-amount"
            value={toAmount}
            onChange={(e) => setToAmount(e.target.value)}
            inputMode="decimal"
            placeholder="例如 45000"
          />
        </div>
      </div>

      {fromAcc && toAcc && fromAcc.currency !== toAcc.currency && (
        <button className="btn" style={{ marginBottom: 12 }} type="button" onClick={suggestTo}>
          用目前匯率粗估轉入金額
        </button>
      )}

      <div className="field">
        <label htmlFor="fx-note">備註</label>
        <input id="fx-note" value={note} onChange={(e) => setNote(e.target.value)} placeholder="可留空" />
      </div>

      {pv?.warning && <div className="notice err">{pv.warning}</div>}
      {pv && !pv.warning && (
        <>
          <div className="kv">
            <span>類型</span>
            <span>{pv.isFx ? '換匯' : '同幣轉帳'}</span>
          </div>
          <div className="kv">
            <span>成交匯率</span>
            <span>{formatCrossRate(pv.fromCurrency, pv.toCurrency, pv.rate)}</span>
          </div>
          <div className="kv">
            <span>轉出後餘額</span>
            <span>
              {money(pv.fromBalance - pv.fromAmount)} {pv.fromCurrency}
            </span>
          </div>
          <div className="kv">
            <span>轉入後餘額</span>
            <span>
              {money(pv.toBalance + pv.toAmount)} {pv.toCurrency}
            </span>
          </div>
        </>
      )}
    </Modal>
  );
}
