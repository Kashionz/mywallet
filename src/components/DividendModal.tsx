import { useEffect, useMemo, useState } from 'react';
import { api } from '../api';
import type { CashRow, DividendPreview, StockRow } from '../types';
import { money } from '../format';
import * as Dialog from 'radix-ui/dialog';
import Modal from './Modal';

interface Props {
  stocks: StockRow[];
  cash: CashRow[];
  presetStockId?: string;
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

/**
 * 記一筆已領股息：實領入台幣帳戶，並加到該檔累積已領股利。
 */
export default function DividendModal({
  stocks,
  cash,
  presetStockId = '',
  onClose,
  onSave,
}: Props) {
  const twdCash = useMemo(() => cash.filter((c) => c.currency === 'TWD'), [cash]);
  const [date, setDate] = useState(today());
  const [stockId, setStockId] = useState(presetStockId || stocks[0]?.id || '');
  const [cashId, setCashId] = useState(twdCash[0]?.id || '');
  const [amount, setAmount] = useState('');
  const [note, setNote] = useState('');
  const [pv, setPv] = useState<DividendPreview | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');

  useEffect(() => {
    if (!stockId || !cashId || num(amount) <= 0) {
      setPv(null);
      return;
    }
    let alive = true;
    const id = window.setTimeout(() => {
      void api
        .previewDividend({
          date,
          stockId,
          cashId,
          amount: num(amount),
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
  }, [date, stockId, cashId, amount, note]);

  const submit = async () => {
    if (!stockId) {
      setErr('請選擇股票');
      return;
    }
    if (!cashId) {
      setErr('請指定入帳的台幣現金帳戶');
      return;
    }
    if (num(amount) <= 0) {
      setErr('實領金額要大於 0');
      return;
    }
    setBusy(true);
    setErr('');
    try {
      await onSave({
        date,
        stockId,
        cashId,
        amount: num(amount),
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
      title="記一筆股息"
      description="實領金額會加進指定台幣帳戶，並累加到該檔「已領股利」。這是記帳，不是向券商請款。"
      maxWidth={480}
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
            {busy ? '儲存中…' : '記錄'}
          </button>
        </>
      }
    >
      {err && <div className="notice err">{err}</div>}

      <div className="field">
        <label htmlFor="dividend-date">日期</label>
        <input id="dividend-date" type="date" value={date} onChange={(e) => setDate(e.target.value)} />
      </div>

      <div className="field">
        <label htmlFor="dividend-stock">股票</label>
        <select id="dividend-stock" value={stockId} onChange={(e) => setStockId(e.target.value)}>
          <option value="">請選擇</option>
          {stocks.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name} {s.symbol} · 已領 {money(s.dividends)}
            </option>
          ))}
        </select>
      </div>

      <div className="field">
        <label htmlFor="dividend-amount">實領金額（TWD）</label>
        <input id="dividend-amount" value={amount} onChange={(e) => setAmount(e.target.value)} inputMode="decimal" />
      </div>

      <div className="field">
        <label htmlFor="dividend-cash">入帳現金帳戶</label>
        <select id="dividend-cash" value={cashId} onChange={(e) => setCashId(e.target.value)}>
          <option value="">請選擇台幣帳戶</option>
          {twdCash.map((c) => (
            <option key={c.id} value={c.id}>
              {c.institution} · {money(c.amount)}
            </option>
          ))}
        </select>
      </div>

      <div className="field">
        <label htmlFor="dividend-note">備註</label>
        <input id="dividend-note" value={note} onChange={(e) => setNote(e.target.value)} placeholder="可留空" />
      </div>

      {pv?.warning && <div className="notice err">{pv.warning}</div>}
      {pv && !pv.warning && (
        <>
          <div className="kv">
            <span>該檔已領股利</span>
            <span>
              {money(pv.dividendsBefore)} → {money(pv.dividendsAfter)}
            </span>
          </div>
          <div className="kv">
            <span>帳戶餘額</span>
            <span>
              {money(pv.cashBefore)} → {money(pv.cashAfter)}
            </span>
          </div>
        </>
      )}
    </Modal>
  );
}
