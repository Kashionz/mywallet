import { useState } from 'react';
import type { Rebalance } from '../types';
import { money } from '../format';
import * as Dialog from 'radix-ui/dialog';
import Modal from './Modal';

interface Props {
  rebalance: Rebalance;
  total: number;
  onClose: () => void;
  onSave: (targets: { stock: number; cash: number }) => Promise<void>;
}

const PRESETS = [
  { stock: 80, cash: 20 },
  { stock: 70, cash: 30 },
  { stock: 60, cash: 40 },
  { stock: 50, cash: 50 },
];

const num = (v: string): number => {
  const n = Number(String(v).trim());
  return Number.isFinite(n) && n >= 0 ? n : 0;
};

export default function TargetsModal({ rebalance, total, onClose, onSave }: Props) {
  const initial = rebalance.enabled ? rebalance.targets : { stock: 70, cash: 30 };
  const [stock, setStock] = useState(String(Math.round(initial.stock)));
  const [cash, setCash] = useState(String(Math.round(initial.cash)));
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');

  const s = num(stock);
  const c = num(cash);
  const sum = s + c;
  const normStock = sum > 0 ? (s / sum) * 100 : 0;
  const normCash = sum > 0 ? (c / sum) * 100 : 0;

  const submit = async (targets: { stock: number; cash: number }) => {
    setBusy(true);
    setErr('');
    try {
      await onSave(targets);
    } catch (e) {
      setErr(e instanceof Error ? e.message : '儲存失敗');
    } finally {
      // 成功時 App 會關 modal；409 衝突處理完不關、也不 throw，要解掉 busy
      setBusy(false);
    }
  };

  return (
    <Modal
      title="目標配置"
      description="兩者不必加起來 100，會自動換算成百分比。"
      maxWidth={460}
      onClose={onClose}
      footer={
        <>
          <button
            className="btn danger"
            disabled={busy}
            onClick={() => void submit({ stock: 0, cash: 0 })}
          >
            關閉建議
          </button>
          <span className="grow" />
          <Dialog.Close asChild>
            <button className="btn" disabled={busy}>
              取消
            </button>
          </Dialog.Close>
          <button
            className="btn primary"
            disabled={busy || sum <= 0}
            onClick={() => void submit({ stock: s, cash: c })}
          >
            {busy ? '儲存中…' : '儲存'}
          </button>
        </>
      }
    >
      {err && <div className="notice err">{err}</div>}

      <div className="field">
        <div id="target-presets-label" className="field-label">
          常用比例
        </div>
        <div className="interval-grid" role="group" aria-labelledby="target-presets-label">
          {PRESETS.map((p) => (
            <button
              key={p.stock}
              aria-pressed={s === p.stock && c === p.cash}
              disabled={busy}
              onClick={() => {
                setStock(String(p.stock));
                setCash(String(p.cash));
              }}
            >
              {p.stock} / {p.cash}
            </button>
          ))}
        </div>
      </div>

      <div className="field-row">
        <div className="field">
          <label htmlFor="target-stock">台股（%）</label>
          <input id="target-stock" value={stock} onChange={(e) => setStock(e.target.value)} inputMode="numeric" />
        </div>
        <div className="field">
          <label htmlFor="target-cash">現金（%）</label>
          <input id="target-cash" value={cash} onChange={(e) => setCash(e.target.value)} inputMode="numeric" />
        </div>
      </div>

      {sum > 0 ? (
        <>
          <div className="kv">
            <span>換算後比例</span>
            <span>
              台股 {normStock.toFixed(1)}% ／ 現金 {normCash.toFixed(1)}%
            </span>
          </div>
          <div className="kv">
            <span>以目前總資產 {money(total)} 計</span>
            <span>
              台股 {money((total * normStock) / 100)} ／ 現金 {money((total * normCash) / 100)}
            </span>
          </div>
        </>
      ) : (
        <div className="notice info">兩者都是 0，儲存後會關閉再平衡建議。</div>
      )}
    </Modal>
  );
}
