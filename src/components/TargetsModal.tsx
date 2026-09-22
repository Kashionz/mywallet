import { useId, useState, type FormEvent } from 'react';
import type { Rebalance } from '../types';
import { money } from '../format';
import Modal from './Modal';
import { Chips, Field, NumberInput, SummaryBlock } from './form';
import { FormError, FormFooter } from './modals/parts';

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

const presetKey = (p: { stock: number; cash: number }) => `${p.stock}/${p.cash}`;

const num = (v: string): number => {
  const n = Number(String(v).trim());
  return Number.isFinite(n) && n >= 0 ? n : 0;
};

/**
 * 目標配置（台股／現金）。440px：常用比例 chips → 台股 %｜現金 % → 換算後比例（彙總塊）。
 * 「關閉建議」是左下的次要動作（送 0／0）。
 */
export default function TargetsModal({ rebalance, total, onClose, onSave }: Props) {
  const formId = `targets-${useId().replace(/:/g, '')}`;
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
  const preset = PRESETS.find((p) => p.stock === s && p.cash === c);

  const save = async (targets: { stock: number; cash: number }) => {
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

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (busy || sum <= 0) return;
    void save({ stock: s, cash: c });
  };

  return (
    <Modal
      title="目標配置"
      description="兩者不必加起來 100，會自動換算成百分比。"
      maxWidth={440}
      className="mf-modal"
      onClose={onClose}
      footer={
        <FormFooter
          formId={formId}
          busy={busy}
          disabled={sum <= 0}
          label="儲存"
          start={
            <button
              type="button"
              className="btn danger mf-start"
              disabled={busy}
              onClick={() => void save({ stock: 0, cash: 0 })}
            >
              關閉建議
            </button>
          }
        />
      }
    >
      <form id={formId} className="rec-form" onSubmit={submit} noValidate aria-label="目標配置">
        <Field label="常用比例" kind="group">
          <Chips
            options={PRESETS.map((p) => ({
              value: presetKey(p),
              label: <span className="num">{`${p.stock} / ${p.cash}`}</span>,
              ariaLabel: `${p.stock} / ${p.cash}`,
            }))}
            value={preset ? presetKey(preset) : ''}
            disabled={busy}
            onChange={(v) => {
              const p = PRESETS.find((x) => presetKey(x) === v);
              if (!p) return;
              setStock(String(p.stock));
              setCash(String(p.cash));
            }}
          />
        </Field>

        <div className="rec-grid-2">
          <Field label="台股（%）">
            <NumberInput inputMode="numeric" emphasis value={stock} onChange={(e) => setStock(e.target.value)} />
          </Field>
          <Field label="現金（%）">
            <NumberInput inputMode="numeric" emphasis value={cash} onChange={(e) => setCash(e.target.value)} />
          </Field>
        </div>

        {sum > 0 ? (
          <SummaryBlock
            label="換算後比例"
            value={`${normStock.toFixed(1)} / ${normCash.toFixed(1)}`}
            detail={
              <>
                以目前總資產 <span className="num">{money(total)}</span> 計
              </>
            }
          >
            <div className="fm-summary-row">
              <span>台股</span>
              <span className="num fm-summary-num">
                {normStock.toFixed(1)}% · {money((total * normStock) / 100)}
              </span>
            </div>
            <div className="fm-summary-row">
              <span>現金</span>
              <span className="num fm-summary-num">
                {normCash.toFixed(1)}% · {money((total * normCash) / 100)}
              </span>
            </div>
          </SummaryBlock>
        ) : (
          <div className="notice info">兩者都是 0 —— 要關閉再平衡建議，請按左下的「關閉建議」。</div>
        )}

        <FormError>{err}</FormError>
      </form>
    </Modal>
  );
}
