import { useMemo, useState } from 'react';
import { twdMoney } from '../../format';
import { useTotalsHidden } from '../../privacy';
import { runWealthSimulation, simDefaults, simLineNames, type SimParams } from '../../selectors/wealthSim';
import type { Snapshot } from '../../types';
import type { SimLine, SimLineKey } from './parts/SimChart';

/** 滑桿與開關可調的值；沒動過的欄位跟著錢包現況（`simDefaults`）走 */
interface Knobs {
  existingInvested: number;
  idleCash: number;
  monthlyContribution: number;
  vtSharePercent: number;
  annualReturnRate: number;
  years: number;
  loanRelay: boolean;
  inflation: boolean;
  inflationRate: number;
}

const FIXED_DEFAULTS = {
  monthlyContribution: 12_000,
  vtSharePercent: 60,
  annualReturnRate: 8,
  years: 10,
  loanRelay: false,
  inflation: false,
  inflationRate: 2.5,
} as const;

/**
 * 財富成長模擬器（`SimulatePage`）的狀態與計算，跟版面分開。
 *
 * 預設值從錢包現況帶入（已投資市值、台幣現金扣緊急預備金後的閒置資金、學貸月付與期數），
 * 使用者動過的滑桿記在 `overrides`，沒動的繼續跟著資料走 —— 固定收支那本帳晚一點才
 * 回來時，閒置資金的預設會自己更新，不會卡在 0。「重設」清掉全部 overrides。
 */
export function useWealthSim(snap: Snapshot, fixedMonthlyExpense: number) {
  const masked = useTotalsHidden();
  const defaults = useMemo(() => simDefaults(snap, fixedMonthlyExpense), [snap, fixedMonthlyExpense]);
  const [overrides, setOverrides] = useState<Partial<Knobs>>({});
  const [hidden, setHidden] = useState<ReadonlySet<SimLineKey>>(new Set());

  const knobs: Knobs = {
    existingInvested: Math.round(defaults.existingInvested),
    idleCash: defaults.idleCash,
    ...FIXED_DEFAULTS,
    ...overrides,
  };
  const set = <K extends keyof Knobs>(key: K) => (value: Knobs[K]) => setOverrides((o) => ({ ...o, [key]: value }));

  const params: SimParams = useMemo(() => {
    // 已投資市值滑桿：照目前台股／美股／其他的比例縮放；本來是 0 就依 VT 比例分
    const cur = defaults.existingInvested;
    const k = cur > 0 ? knobs.existingInvested / cur : 0;
    const vtW = knobs.vtSharePercent / 100;
    return {
      existingTw: cur > 0 ? defaults.existingTw * k : knobs.existingInvested * (1 - vtW),
      existingUs: cur > 0 ? defaults.existingUs * k : knobs.existingInvested * vtW,
      existingOther: cur > 0 ? defaults.existingOther * k : 0,
      idleCash: Math.min(knobs.idleCash, defaults.twdCash),
      monthlyContribution: knobs.monthlyContribution,
      vtSharePercent: knobs.vtSharePercent,
      annualReturnRate: knobs.annualReturnRate,
      years: knobs.years,
      loanRelay: knobs.loanRelay,
      loans: defaults.loans,
      inflation: knobs.inflation,
      inflationRate: knobs.inflationRate,
    };
    // knobs 每次 render 是新物件；用內容判斷有沒有變
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [defaults, JSON.stringify(knobs)]);

  const result = useMemo(() => runWealthSimulation(params), [params]);
  const names = useMemo(() => simLineNames(snap), [snap]);

  const lines: SimLine[] = [
    { key: 'reallocatedTotal', label: '重整配置總市值', color: 'var(--accent)', bold: true },
    { key: 'statusQuoTotal', label: '維持現狀（閒置放活存）', color: 'var(--chart-7)' },
    { key: 'vtPosition', label: `全球核心 ${names.us}`, color: 'var(--chart-3)' },
    { key: 'twPosition', label: `台股 ${names.tw}`, color: 'var(--chart-5)' },
    { key: 'totalPrincipal', label: '累積投入本金', color: 'var(--ink-3)', dashed: true },
  ];
  const toggle = (key: SimLineKey) =>
    setHidden((cur) => {
      const next = new Set(cur);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });

  const reserveLeft = defaults.twdCash - params.idleCash;
  const relay = defaults.loans;
  const relayText =
    relay.length === 0
      ? '沒有填剩餘期數與月付的貸款'
      : relay.map((l) => `第 ${l.remainingMonths + 1} 個月起 +${twdMoney(l.monthlyPayment)}`).join('；');
  const realNote = knobs.inflation ? '（今日購買力）' : '';
  const maxInvested = Math.max(100_000, Math.ceil((defaults.existingInvested * 2) / 100_000) * 100_000);
  const maxIdle = Math.max(0, Math.floor(defaults.twdCash / 1000) * 1000);

  const dirty = Object.keys(overrides).length > 0;

  return {
    masked, defaults, knobs, set, params, result, names, lines, hidden, toggle,
    reserveLeft, relay, relayText, realNote, maxInvested, maxIdle, dirty,
    reset: () => setOverrides({}),
  };
}
