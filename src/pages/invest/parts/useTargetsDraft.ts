import { useState } from 'react';
import {
  TARGET_KEYS,
  TARGET_LABELS,
  cashDestination,
  currentLabels,
  previewRows,
  targetNum,
} from '../../../selectors/rebalance';
import type { Rebalance, TargetKey } from '../../../types';

export type Targets = Record<TargetKey, number>;

const savedTargets = (r: Rebalance): Targets => ({
  stock: r.targets.stock,
  usStock: r.targets.usStock ?? 0,
  crypto: r.targets.crypto ?? 0,
  cash: r.targets.cash,
});

const same = (a: number, b: number) => Math.abs(a - b) < 0.005;
/** 後端把每一類各自捨入到兩位，現金跟「100 − 其他類」可能差 0.01～0.02，那不是使用者改的 */
const sameCash = (a: number, b: number) => Math.abs(a - b) < 0.05;

/**
 * 目標配置（`TargetsBoard`）的草稿，跟版面分開。
 *
 * 現金不能直接改：它永遠是「100% − 其他類」，所以各類加起來一定是 100%，不會有
 * 「加起來 95%」這種要人自己湊的狀況。草稿只在這裡預覽，`save` 才送出；
 * `onSave` 回 false（寫入衝突已經重抓了資料）時草稿留著讓人再存一次。
 */
export function useTargetsDraft(r: Rebalance, onSave?: (targets: Targets) => Promise<boolean>) {
  const saved = savedTargets(r);
  /** 非現金各類的草稿（字串：打到一半可以是空的）；null = 沒在改 */
  const [draft, setDraft] = useState<Partial<Record<TargetKey, string>> | null>(null);
  /** 這次才加進來、後端還沒給列的類別 */
  const [added, setAdded] = useState<TargetKey[]>([]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');

  const keys = TARGET_KEYS.filter((k) => r.rows.some((row) => row.key === k) || added.includes(k));
  const movable = keys.filter((k) => k !== 'cash');
  const missing = TARGET_KEYS.filter((k) => !keys.includes(k));

  const valueOf = (k: TargetKey): number => {
    const raw = draft?.[k];
    if (raw === undefined) return saved[k];
    const n = Number(raw);
    return Number.isFinite(n) && n > 0 ? n : 0;
  };
  const others = (k: TargetKey) => movable.filter((x) => x !== k).reduce((a, x) => a + valueOf(x), 0);
  const targets: Targets = { stock: 0, usStock: 0, crypto: 0, cash: 0 };
  for (const k of movable) targets[k] = valueOf(k);
  const restCash = Math.max(0, 100 - movable.reduce((a, k) => a + targets[k], 0));
  targets.cash = draft === null || sameCash(restCash, saved.cash) ? saved.cash : restCash;

  // 現金是算出來的，只看能動的那幾類有沒有改
  const dirty = draft !== null && movable.some((k) => !same(targets[k], saved[k]));
  const rows = dirty || added.length > 0 ? previewRows(r, targets, keys) : r.rows;
  const labels = currentLabels(rows);
  const cashTo = cashDestination(rows);

  /** 改某一類：夾在 0 與「100 − 其他類」之間，現金才不會變負的 */
  const setTarget = (k: TargetKey, text: string) => {
    setErr('');
    const cleaned = text.replace(/[^\d.]/g, '');
    const max = 100 - others(k);
    const n = Number(cleaned);
    setDraft((cur) => ({ ...cur, [k]: cleaned !== '' && Number.isFinite(n) && n > max ? targetNum(max) : cleaned }));
  };
  /** −／＋：走到下一個整數（66.7 按 ＋ 是 67，不是 67.7） */
  const step = (k: TargetKey, dir: 1 | -1) => {
    const v = valueOf(k);
    const next = dir > 0 ? Math.floor(v + 1e-9) + 1 : Math.ceil(v - 1e-9) - 1;
    setTarget(k, String(Math.max(0, next)));
  };

  const reset = () => {
    setDraft(null);
    setAdded([]);
    setErr('');
  };

  const save = async () => {
    if (!onSave || busy) return;
    setBusy(true);
    setErr('');
    try {
      if (await onSave(targets)) reset();
    } catch (e) {
      setErr(e instanceof Error ? e.message : '儲存失敗');
    } finally {
      setBusy(false);
    }
  };

  const changed = TARGET_KEYS.filter((k) => !(k === 'cash' ? sameCash : same)(targets[k], saved[k]));
  const changes = changed
    .map((k) => `${TARGET_LABELS[k]} ${targetNum(saved[k])} → ${targetNum(targets[k])}%`)
    .join('、');

  /** 輸入框要顯示的字：打到一半照打的，沒動過寫已存的 */
  const textOf = (k: TargetKey) => draft?.[k] ?? targetNum(saved[k]);
  const add = (k: TargetKey) => setAdded((cur) => [...cur, k]);

  return { rows, labels, cashTo, targets, missing, dirty, busy, err, changes, textOf, setTarget, step, add, reset, save };
}
