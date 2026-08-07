import { useMemo, useState } from 'react';
import type { CashRow, DividendReward } from '../types';
import { money } from '../format';
import * as Dialog from 'radix-ui/dialog';
import Modal from './Modal';

interface Props {
  reward: DividendReward;
  cash: CashRow[];
  onClose: () => void;
  onClaim: (cashId: string) => Promise<void>;
}

/** 領取待領：只選台幣帳戶，金額與日期固定。 */
export default function DividendClaimModal({ reward, cash, onClose, onClaim }: Props) {
  const twdCash = useMemo(() => cash.filter((c) => c.currency === 'TWD'), [cash]);
  const [cashId, setCashId] = useState(twdCash[0]?.id || '');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');

  const selected = useMemo(
    () => twdCash.find((c) => c.id === cashId) ?? null,
    [twdCash, cashId],
  );

  const submit = async () => {
    if (!cashId) {
      setErr('請指定入帳的台幣現金帳戶');
      return;
    }
    setBusy(true);
    setErr('');
    try {
      await onClaim(cashId);
    } catch (e) {
      setErr(e instanceof Error ? e.message : '領取失敗');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      title={`領取「${reward.name || reward.symbol}」`}
      description="全額入指定台幣帳戶，並累加該檔已領股利。日期為今天。"
      maxWidth={420}
      onClose={onClose}
      footer={
        <>
          <span className="grow" />
          <Dialog.Close asChild>
            <button className="btn" disabled={busy}>
              取消
            </button>
          </Dialog.Close>
          <button className="btn primary" onClick={submit} disabled={busy || !cashId}>
            {busy ? '領取中…' : '領取'}
          </button>
        </>
      }
    >
      {err && <div className="notice err">{err}</div>}

      <div
        style={{
          textAlign: 'center',
          padding: '12px 0 18px',
          fontSize: 28,
          fontWeight: 700,
          color: 'var(--accent)',
          fontFamily: 'var(--mono)',
          letterSpacing: '-0.02em',
        }}
      >
        {money(reward.amount)}
      </div>
      <div
        style={{
          textAlign: 'center',
          color: 'var(--ink-3)',
          fontSize: 13,
          marginTop: -10,
          marginBottom: 16,
        }}
      >
        {reward.symbol}
        {reward.note ? ` · ${reward.note}` : ''}
      </div>

      <div className="field">
        <label htmlFor="dividend-claim-cash">入帳現金帳戶</label>
        <select id="dividend-claim-cash" value={cashId} onChange={(e) => setCashId(e.target.value)}>
          <option value="">請選擇台幣帳戶</option>
          {twdCash.map((c) => (
            <option key={c.id} value={c.id}>
              {c.institution} · {money(c.amount)}
            </option>
          ))}
        </select>
      </div>

      {selected && (
        <div className="kv">
          <span>帳戶餘額</span>
          <span>
            {money(selected.amount)} → {money(selected.amount + reward.amount)}
          </span>
        </div>
      )}
    </Modal>
  );
}
