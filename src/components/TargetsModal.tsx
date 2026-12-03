import { useId, useState, type FormEvent } from 'react';
import type { Rebalance, TargetKey } from '../types';
import { fixedNum, ratePct, twdMoney } from '../format';
import { TARGET_KEYS, TARGET_LABELS } from '../selectors/rebalance';
import Modal from './Modal';
import { Chips, Field, NumberInput, SummaryBlock } from './form';
import { FormError, FormFooter } from './modals/parts';

type Targets = Record<TargetKey, number>;

interface Props {
  rebalance: Rebalance;
  total: number;
  onClose: () => void;
  onSave: (targets: Targets) => Promise<void>;
}

/** 常用比例只有台股／現金兩類（設了美股或加密貨幣就不顯示 —— 套用會把它們歸零） */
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

const ZERO: Targets = { stock: 0, usStock: 0, crypto: 0, cash: 0 };

/**
 * 目標配置（台股／美股／加密貨幣／現金）。440px：常用比例 chips → 四格 % →
 * 換算後比例（彙總塊）。「關閉建議」是左下的次要動作（全部送 0）。
 */
export default function TargetsModal({ rebalance, total, onClose, onSave }: Props) {
  const formId = `targets-${useId().replace(/:/g, '')}`;
  const t = rebalance.targets;
  const initial: Targets = rebalance.enabled
    ? { stock: t.stock, usStock: t.usStock ?? 0, crypto: t.crypto ?? 0, cash: t.cash }
    : { stock: 70, usStock: 0, crypto: 0, cash: 30 };
  const [raw, setRaw] = useState<Record<TargetKey, string>>(() => ({
    stock: String(Math.round(initial.stock)),
    usStock: String(Math.round(initial.usStock)),
    crypto: String(Math.round(initial.crypto)),
    cash: String(Math.round(initial.cash)),
  }));
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');

  const values: Targets = {
    stock: num(raw.stock),
    usStock: num(raw.usStock),
    crypto: num(raw.crypto),
    cash: num(raw.cash),
  };
  const sum = TARGET_KEYS.reduce((a, k) => a + values[k], 0);
  const norm = (k: TargetKey) => (sum > 0 ? (values[k] / sum) * 100 : 0);
  const hasForeign = values.usStock > 0 || values.crypto > 0;
  const preset = hasForeign ? undefined : PRESETS.find((p) => p.stock === values.stock && p.cash === values.cash);
  // 彙總塊：台股與現金一定列；美股、加密貨幣有填才列
  const shown = TARGET_KEYS.filter((k) => k === 'stock' || k === 'cash' || values[k] > 0);

  const set = (k: TargetKey, v: string) => setRaw((cur) => ({ ...cur, [k]: v }));
  // 每一類現在佔多少（欄名右邊的小字）：設目標時要知道離現況多遠
  const nowPct = (k: TargetKey) => rebalance.rows.find((r) => r.key === k)?.currentPct;

  const save = async (targets: Targets) => {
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
    void save(values);
  };

  return (
    <Modal
      title="目標配置"
      description="各類不必加起來 100，會自動換算成百分比。"
      maxWidth={460}
      className="mf-modal sy-modal sy-form"
      onClose={onClose}
      footer={
        <FormFooter
          formId={formId}
          busy={busy}
          disabled={sum <= 0}
          label="儲存"
          start={
            <button type="button" className="btn danger mf-start" disabled={busy} onClick={() => void save(ZERO)}>
              關閉建議
            </button>
          }
        />
      }
    >
      <form id={formId} className="rec-form" onSubmit={submit} noValidate aria-label="目標配置">
        {!hasForeign && (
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
                setRaw((cur) => ({ ...cur, stock: String(p.stock), cash: String(p.cash) }));
              }}
            />
          </Field>
        )}

        <div className="rec-grid-2">
          {TARGET_KEYS.map((k) => (
            <Field
              key={k}
              label={`${TARGET_LABELS[k]}（%）`}
              aside={
                nowPct(k) != null ? (
                  <>
                    目前 <span className="num">{fixedNum(nowPct(k)!, 1)}</span>
                  </>
                ) : undefined
              }
            >
              <NumberInput inputMode="numeric" emphasis value={raw[k]} onChange={(e) => set(k, e.target.value)} />
            </Field>
          ))}
        </div>

        {sum > 0 ? (
          <SummaryBlock
            label="換算後比例"
            value={shown.map((k) => fixedNum(norm(k), 1)).join(' / ')}
            detail={
              <>
                以目前總資產 <span className="num">{twdMoney(total)}</span> 計
              </>
            }
          >
            {shown.map((k) => (
              <div key={k} className="fm-summary-row">
                <span>{TARGET_LABELS[k]}</span>
                <span className="num fm-summary-num">
                  {ratePct(norm(k), 1)} · {twdMoney((total * norm(k)) / 100)}
                </span>
              </div>
            ))}
          </SummaryBlock>
        ) : (
          <div className="notice info">全部都是 0 —— 要關閉再平衡建議，請按左下的「關閉建議」。</div>
        )}

        <FormError>{err}</FormError>
      </form>
    </Modal>
  );
}
