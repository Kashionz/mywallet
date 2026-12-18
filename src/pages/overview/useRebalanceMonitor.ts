import { useMemo, useState } from 'react';
import { isoMonth } from '../../selectors/dates';
import {
  DEFAULT_MONITOR,
  capAlerts,
  idleDeploy,
  riskTargets,
  type MonitorConfig,
} from '../../selectors/rebalanceMonitor';
import { monthlyFixed } from '../../selectors/recurring';
import { simDefaults } from '../../selectors/wealthSim';
import { useMonitorConfig } from '../../state/rebalanceMonitor';
import type { Snapshot } from '../../types';
import type { ScreenProps } from '../types';

/** 啟用中固定支出的每月合計（固定收支那本帳還沒載入 → 0，底線只算負債月付） */
export function fixedExpense({ snap, ledgers }: Pick<ScreenProps, 'snap' | 'ledgers'>): number {
  const rules = ledgers.recurringExpenses.data;
  return rules && snap ? monthlyFixed({ incomes: null, recurringExpenses: rules }, snap.fx.rates, isoMonth(new Date())).expense : 0;
}

/** 再平衡監控（`RebalancingMonitor`）的計算，跟版面分開 */
export function useRebalanceMonitor(snap: Snapshot, fixedMonthlyExpense: number, fixedLoaded: boolean) {
  const [saved, save] = useMonitorConfig();
  const autoFloorPending = saved?.reserveFloor == null && !fixedLoaded;
  const autoFloor = useMemo(
    () => Math.round(simDefaults(snap, fixedMonthlyExpense).reserve),
    [snap, fixedMonthlyExpense],
  );
  const cfg: MonitorConfig = saved ?? DEFAULT_MONITOR;
  const floor = cfg.reserveFloor ?? autoFloor;
  const targets = useMemo(() => riskTargets(snap.rebalance), [snap.rebalance]);

  const alerts = useMemo(() => capAlerts(snap, cfg), [snap, cfg]);
  const deploy = useMemo(
    () => (targets ? idleDeploy(snap, targets, floor, cfg.dcaMonths) : null),
    [snap, targets, floor, cfg.dcaMonths],
  );
  const setMonths = (n: number) => save({ ...cfg, dcaMonths: n });
  // 沒設目標時一樣要講清楚現金高不高於底線，只是不分配
  const twdCash = snap.cash
    .filter((c) => c.currency.toUpperCase() === 'TWD')
    .reduce((s, c) => s + c.twdValue, 0);
  const idle = deploy?.idle ?? Math.max(0, twdCash - Math.max(0, floor));

  return { saved, save, cfg, autoFloor, autoFloorPending, floor: Math.max(0, floor), targets, alerts, deploy, setMonths, twdCash, idle };
}

/* ---------- 設定 ---------- */

interface Draft {
  floor: string;
  stockTrigger: string;
  stockRestore: string;
  cryptoTrigger: string;
  cryptoRestore: string;
}

const toDraft = (c: MonitorConfig): Draft => ({
  floor: c.reserveFloor == null ? '' : String(c.reserveFloor),
  stockTrigger: String(c.stockCap.trigger),
  stockRestore: String(c.stockCap.restore),
  cryptoTrigger: String(c.cryptoCap.trigger),
  cryptoRestore: String(c.cryptoCap.restore),
});

/** 千分位、空白都吃；不是數字回 NaN */
const parse = (s: string) => (s.trim() === '' ? NaN : Number(s.replace(/[,\s]/g, '')));
const pctOk = (n: number) => Number.isFinite(n) && n >= 0 && n <= 100;

/** 監控設定表單的草稿、檢查與送出 */
export function useMonitorForm(cfg: MonitorConfig, onSave: (c: MonitorConfig) => void) {
  const [d, setD] = useState<Draft>(() => toDraft(cfg));
  const floor = d.floor.trim() === '' ? null : parse(d.floor);
  const caps = [d.stockTrigger, d.stockRestore, d.cryptoTrigger, d.cryptoRestore].map(parse);

  const errors: string[] = [];
  if (floor !== null && !(Number.isFinite(floor) && floor >= 0)) errors.push('預備金底線要是 0 以上的金額');
  if (caps.some((n) => !pctOk(n))) errors.push('警戒上限要是 0–100 的 %');
  else if (caps[1]! > caps[0]! || caps[3]! > caps[2]!) errors.push('「賣回到」不能高於警戒上限');

  const submit = () => {
    if (errors.length) return;
    onSave({
      reserveFloor: floor,
      stockCap: { trigger: caps[0]!, restore: caps[1]! },
      cryptoCap: { trigger: caps[2]!, restore: caps[3]! },
      dcaMonths: cfg.dcaMonths,
    });
  };

  return { d, setD, errors, submit };
}
