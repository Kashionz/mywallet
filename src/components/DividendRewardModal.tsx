import { useMemo, useState } from 'react';
import type { StockRow } from '../types';
import { money } from '../format';
import * as Dialog from 'radix-ui/dialog';
import Modal from './Modal';

interface Props {
  stocks: StockRow[];
  presetStockId?: string;
  onClose: () => void;
  onSave: (payload: Record<string, unknown>) => Promise<void>;
}

const num = (v: string): number => {
  const n = Number(String(v).replace(/,/g, '').trim());
  return Number.isFinite(n) ? n : 0;
};

/** 新增待領股息：只填股票與金額，入帳時再選帳戶。 */
export default function DividendRewardModal({
  stocks,
  presetStockId = '',
  onClose,
  onSave,
}: Props) {
  const [stockId, setStockId] = useState(presetStockId || stocks[0]?.id || '');
  const [amount, setAmount] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');

  const selected = useMemo(
    () => stocks.find((s) => s.id === stockId) ?? null,
    [stocks, stockId],
  );

  const submit = async () => {
    if (!stockId) {
      setErr('請選擇股票');
      return;
    }
    if (num(amount) <= 0) {
      setErr('金額要大於 0');
      return;
    }
    setBusy(true);
    setErr('');
    try {
      await onSave({
        stockId,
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
      title="新增待領"
      description="先掛進佇列，入帳時再選台幣帳戶。這是記帳，不是向券商請款。"
      maxWidth={440}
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
            {busy ? '加入中…' : '加入待領'}
          </button>
        </>
      }
    >
      {err && <div className="notice err">{err}</div>}

      <div className="field">
        <label htmlFor="dividend-reward-stock">股票</label>
        <select id="dividend-reward-stock" value={stockId} onChange={(e) => setStockId(e.target.value)}>
          <option value="">請選擇</option>
          {stocks.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name} {s.symbol} · 已領 {money(s.dividends)}
            </option>
          ))}
        </select>
      </div>

      <div className="field">
        <label htmlFor="dividend-reward-amount">金額（TWD）</label>
        <input id="dividend-reward-amount" value={amount} onChange={(e) => setAmount(e.target.value)} inputMode="decimal" />
      </div>

      <div className="field">
        <label htmlFor="dividend-reward-note">備註</label>
        <input id="dividend-reward-note" value={note} onChange={(e) => setNote(e.target.value)} placeholder="可留空" />
      </div>

      {selected && num(amount) > 0 && (
        <div className="kv">
          <span>將加入待領</span>
          <span style={{ fontWeight: 600, color: 'var(--accent)' }}>
            {selected.name} · {money(num(amount))}
          </span>
        </div>
      )}
    </Modal>
  );
}
