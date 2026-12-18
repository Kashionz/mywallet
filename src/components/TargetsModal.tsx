import { useId, useState, type FocusEvent, type FormEvent } from 'react';
import type { Rebalance, TargetKey } from '../types';
import { fixedNum, ratePct, twdMoney } from '../format';
import { TARGET_KEYS, TARGET_LABELS, currentLabels } from '../selectors/rebalance';
import ConfirmDialog from './ConfirmDialog';
import Modal from './Modal';
import { Chips, Field, NumberInput, SummaryBlock } from './form';
import { FormError, FormFooter } from './modals/parts';
import { ENTITY, TickDial } from './mx/Kit';
import { Masked } from './TotalsPrivacy';
import { useIsMobile } from '../hooks/useMediaQuery';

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

/** 點進來就整格選起來，直接打新的數字。iOS 會在 focus 之後自己放游標，所以晚一格再選 */
const selectAll = (e: FocusEvent<HTMLInputElement>) => {
  const el = e.currentTarget;
  requestAnimationFrame(() => {
    if (document.activeElement === el) el.select();
  });
};

const ZERO: Targets = { stock: 0, usStock: 0, crypto: 0, cash: 0 };

/**
 * 目標配置（台股／美股／加密貨幣／現金）。440px：常用比例 chips → 四格 % →
 * 換算後比例（彙總塊）。「關閉建議」是左下的次要動作（全部送 0）。
 * 手機把彙總塊換成刻度盤：改一格數字，圈上的格數跟著變。「關閉建議」放在四格下面、
 * 按了先確認 —— 它會把目標清成 0，不該跟「儲存」擠在一起。
 */
export default function TargetsModal({ rebalance, total, onClose, onSave }: Props) {
  const mobile = useIsMobile();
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
  const [closing, setClosing] = useState(false);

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

  // 手機那一欄跟配置頁寫同一個數字（從金額算、四類合計 100.0%），不拿捨入過的再捨入一次
  const nowText = currentLabels(rebalance.rows);

  // 現在各類的分界（累計 %），畫在刻度盤外圈。持有但目標是 0 的類別也佔一段，
  // 所以照全部類別累加，不能只算圈上有的；只剩一類時沒有分界
  const nowMarks = (() => {
    const now = (k: TargetKey) => rebalance.rows.find((r) => r.key === k)?.current ?? 0;
    const all = TARGET_KEYS.reduce((a, k) => a + now(k), 0);
    if (all <= 0) return [];
    let at = 0;
    const cuts = TARGET_KEYS.filter((k) => now(k) > 0).map((k) => (at += (now(k) / all) * 100)).filter((v) => v > 0.5 && v < 99.5);
    return cuts.length ? [0, ...cuts] : [];
  })();

  /** `rethrow`：確認框自己會把錯誤講出來、留著讓人再按一次 */
  const save = async (targets: Targets, rethrow = false) => {
    setBusy(true);
    setErr('');
    try {
      await onSave(targets);
    } catch (e) {
      if (rethrow) throw e;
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
    <>
    <Modal
      title="目標配置"
      description="各類不必加起來 100，會自動換算成百分比。"
      maxWidth={440}
      className={mobile ? 'mx-targets-sheet' : 'mf-modal sy-modal sy-form'}
      onClose={onClose}
      footer={
        <FormFooter
          formId={formId}
          busy={busy}
          disabled={sum <= 0}
          label="儲存"
          start={mobile ? undefined :
            <button type="button" className="btn danger mf-start" disabled={busy} onClick={() => void save(ZERO)}>
              關閉建議
            </button>
          }
        />
      }
    >
      <form id={formId} className={mobile ? 'mx-tg' : 'rec-form'} onSubmit={submit} noValidate aria-label="目標配置">
        {mobile && (
          <div className="mx-tg-dial">
            <TickDial
              parts={shown.map((k) => ({ key: k, label: TARGET_LABELS[k], value: norm(k), color: ENTITY[k].color }))}
              marks={nowMarks}
              label={sum > 0 ? `目標配置：${shown.map((k) => `${TARGET_LABELS[k]} ${ratePct(norm(k), 1)}`).join('、')}` : '目標配置：都是 0'}
            >
              <span className="k">總資產</span>
              <b><Masked>{twdMoney(total)}</Masked></b>
              <span className="k">一格 1%</span>
            </TickDial>
            {nowMarks.length > 0 && <p><i aria-hidden="true" />外圈的小點是現在的分界</p>}
          </div>
        )}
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

        {mobile && (
          <div className="mx-cells">
            {TARGET_KEYS.map((k) => (
              // 整列都是這一格的 label：點名稱或金額也會開始改
              <label key={k} className="mx-tg-row">
                <span className="who">
                  <b><i style={{ background: ENTITY[k].color }} aria-hidden="true" />{TARGET_LABELS[k]}</b>
                  <span>目前 {nowText[k]}</span>
                </span>
                <span className="amt">
                  <b><Masked>{twdMoney((total * norm(k)) / 100)}</Masked></b>
                  {/* 填的數字加起來不是 100 時，實際存的是換算後的比例 */}
                  {sum > 0 && Math.abs(sum - 100) >= 0.05 && <span>換算 {ratePct(norm(k), 1)}</span>}
                </span>
                <span className="in">
                  <NumberInput aria-label={`${TARGET_LABELS[k]}（%）`} inputMode="numeric" emphasis value={raw[k]} onChange={(e) => set(k, e.target.value)} onFocus={selectAll} />
                  <span aria-hidden="true">%</span>
                </span>
              </label>
            ))}
          </div>
        )}

        {!mobile && <div className="rec-grid-2">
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
        </div>}

        {sum > 0 ? !mobile && (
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
          <div className="notice info">全部都是 0 —— 要關閉再平衡建議，請按{mobile ? '下方' : '左下'}的「關閉建議」。</div>
        )}

        {mobile && rebalance.enabled && (
          <button type="button" className="mx-tg-off" disabled={busy} onClick={() => setClosing(true)}>關閉建議</button>
        )}

        <FormError>{err}</FormError>
      </form>
    </Modal>
    {closing && (
      <ConfirmDialog
        title="關閉再平衡建議"
        confirmLabel="關閉建議"
        tone="danger"
        body={`目標比例會清成 0，不再提示該加碼或減碼。\n\n持股與現金都不會動；要再打開時重新填一次比例。`}
        onCancel={() => setClosing(false)}
        onConfirm={() => save(ZERO, true)}
      />
    )}
    </>
  );
}
