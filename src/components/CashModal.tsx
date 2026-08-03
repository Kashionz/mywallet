import { useState } from 'react';
import type { CashRow } from '../types';
import { formatFxRateToTwdLabel } from '../format';
import Modal from './Modal';

const CURRENCIES = ['TWD', 'JPY', 'USD', 'EUR', 'CNY', 'HKD', 'GBP', 'AUD'];

interface Props {
  row: CashRow | null;
  rates: Record<string, number>;
  onClose: () => void;
  onSave: (payload: Record<string, unknown>) => Promise<void>;
}

export default function CashModal({ row, rates, onClose, onSave }: Props) {
  const [institution, setInstitution] = useState(row?.institution ?? '');
  const [currency, setCurrency] = useState(row?.currency ?? 'TWD');
  const [amount, setAmount] = useState(String(row?.amount ?? ''));
  const [note, setNote] = useState(row?.note ?? '');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');

  const value = Number(String(amount).replace(/,/g, '')) || 0;
  const rate = rates[currency] ?? 1;

  const submit = async () => {
    if (!institution.trim()) {
      setErr('請填寫帳戶名稱');
      return;
    }
    setBusy(true);
    setErr('');
    try {
      await onSave({
        institution: institution.trim(),
        currency,
        amount: value,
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
      title={row ? '編輯現金帳戶' : '新增現金帳戶'}
      description="外幣會依即時匯率換算成台幣計入總資產。"
      maxWidth={440}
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

      <div className="field">
        <label>帳戶名稱</label>
        <input
          value={institution}
          onChange={(e) => setInstitution(e.target.value)}
          placeholder="例如 國泰、中信、臺銀"
          autoFocus={!row}
        />
      </div>

      <div className="field-row">
        <div className="field">
          <label>幣別</label>
          <select value={currency} onChange={(e) => setCurrency(e.target.value)}>
            {CURRENCIES.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </select>
        </div>
        <div className="field">
          <label>餘額</label>
          <input value={amount} onChange={(e) => setAmount(e.target.value)} inputMode="decimal" />
        </div>
      </div>

      <div className="field">
        <label>備註（選填）</label>
        <input value={note} onChange={(e) => setNote(e.target.value)} />
      </div>

      {currency !== 'TWD' && (
        <div className="notice info">
          以 {formatFxRateToTwdLabel(currency, rate)} 換算，約合台幣{' '}
          {Math.round(value * rate).toLocaleString('zh-TW')} 元
          {currency === 'JPY' && '（日圓以每 100 圓報價）'}
        </div>
      )}

    </Modal>
  );
}
