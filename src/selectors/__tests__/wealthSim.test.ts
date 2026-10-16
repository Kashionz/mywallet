import { describe, expect, it } from 'vitest';
import type { Liability, Snapshot } from '../../types';
import { monthlyRate, relayAt, runWealthSimulation, simDefaults, simLineNames, type SimParams } from '../wealthSim';

const base = (p: Partial<SimParams> = {}): SimParams => ({
  existingTw: 0,
  existingUs: 0,
  existingOther: 0,
  idleCash: 0,
  monthlyContribution: 0,
  vtSharePercent: 60,
  annualReturnRate: 8,
  years: 10,
  loanRelay: false,
  loans: [],
  inflation: false,
  inflationRate: 2.5,
  ...p,
});

describe('monthlyRate', () => {
  it('(1+r)^(1/12)−1：複利 12 個月剛好是年化值', () => {
    expect(Math.pow(1 + monthlyRate(8), 12)).toBeCloseTo(1.08, 12);
  });
});

describe('runWealthSimulation', () => {
  it('單筆：10 年後 = 本金 × 1.08^10', () => {
    const r = runWealthSimulation(base({ existingTw: 100_000 }));
    expect(r.points).toHaveLength(11);
    expect(r.final.reallocatedTotal).toBeCloseTo(100_000 * 1.08 ** 10, 4);
    expect(r.final.totalPrincipal).toBe(100_000);
  });

  it('報酬 0%：總市值 = 累積本金，月底投入 12 個月一年', () => {
    const r = runWealthSimulation(base({ annualReturnRate: 0, monthlyContribution: 1000, years: 2 }));
    expect(r.points.map((p) => p.reallocatedTotal)).toEqual([0, 12_000, 24_000]);
    expect(r.points.map((p) => p.totalPrincipal)).toEqual([0, 12_000, 24_000]);
  });

  it('閒置資金：重整配置走股市複利、維持現狀走 0.8% 活存', () => {
    const r = runWealthSimulation(base({ idleCash: 100_000, years: 1 }));
    expect(r.final.reallocatedTotal).toBeCloseTo(108_000, 4);
    expect(r.final.statusQuoTotal).toBeCloseTo(100_800, 4);
    expect(r.advantage).toBeCloseTo(7_200, 4);
  });

  it('VT／台股依比例分配閒置資金與定期定額，加密貨幣只算進總市值', () => {
    const r = runWealthSimulation(
      base({ annualReturnRate: 0, existingOther: 5_000, idleCash: 10_000, monthlyContribution: 1000, years: 1 }),
    );
    expect(r.final.vtPosition).toBeCloseTo(6_000 + 7_200);
    expect(r.final.twPosition).toBeCloseTo(4_000 + 4_800);
    expect(r.final.reallocatedTotal).toBeCloseTo(27_000);
  });

  it('學貸接力：第 remainingMonths + 1 個月起把月付金加進定期定額', () => {
    const loans = [{ monthlyPayment: 4903, remainingMonths: 46 }];
    expect(relayAt(loans, 46)).toBe(0);
    expect(relayAt(loans, 47)).toBe(4903);
    const r = runWealthSimulation(base({ annualReturnRate: 0, years: 5, loanRelay: true, loans }));
    // 60 − 46 = 14 個月
    expect(r.final.totalPrincipal).toBe(14 * 4903);
    // 兩條線都套用：差距只來自閒置資金
    expect(r.final.statusQuoTotal).toBe(14 * 4903);
  });

  it('通膨：整條序列除以 (1+i)^年', () => {
    const r = runWealthSimulation(base({ existingTw: 100_000, inflation: true, years: 1 }));
    expect(r.final.reallocatedTotal).toBeCloseTo(108_000 / 1.025, 4);
    expect(r.final.totalPrincipal).toBeCloseTo(100_000 / 1.025, 4);
  });

  it('黃金交叉：第一個年度增值 > 年度新增本金', () => {
    const r = runWealthSimulation(base({ existingTw: 100_000, monthlyContribution: 1000, years: 30 }));
    // 第 1 年增值約 8,000+，新增本金 12,000 → 還沒交叉
    expect(r.goldenCrossYear).not.toBeNull();
    const i = r.goldenCrossYear!;
    const g = (k: number) =>
      r.points[k]!.reallocatedTotal - r.points[k - 1]!.reallocatedTotal - (r.points[k]!.totalPrincipal - r.points[k - 1]!.totalPrincipal);
    expect(g(i)).toBeGreaterThan(12_000);
    expect(g(i - 1)).toBeLessThanOrEqual(12_000);
  });

  it('報酬 0% 永遠不會交叉', () => {
    expect(runWealthSimulation(base({ annualReturnRate: 0, monthlyContribution: 1000 })).goldenCrossYear).toBeNull();
  });
});

describe('simDefaults', () => {
  const loan = (p: Partial<Liability>): Liability =>
    ({ kind: 'loan', monthlyPayment: 4903, termMonths: 46, fxRate: 1, ...p }) as Liability;

  it('閒置資金 = 台幣現金 − 6 個月（固定支出 ＋ 負債月付），取到千位', () => {
    const snap = {
      stocks: [
        { market: 'TSE', category: 'stock', marketValue: 300_000 },
        { market: 'US', category: 'usStock', marketValue: 250_000 },
        { market: 'CRYPTO', category: 'crypto', marketValue: 60_419 },
      ],
      cash: [
        { currency: 'TWD', twdValue: 900_000 },
        { currency: 'JPY', twdValue: 50_000 },
      ],
      liabilities: [loan({}), loan({ kind: 'card', monthlyPayment: 0, termMonths: 0 })],
    } as unknown as Pick<Snapshot, 'stocks' | 'cash' | 'liabilities'>;
    const d = simDefaults(snap, 10_000);
    expect(d.existingInvested).toBe(610_419);
    expect(d.twdCash).toBe(900_000);
    expect(d.monthlyOutflow).toBe(14_903);
    expect(d.reserve).toBe(89_418);
    expect(d.idleCash).toBe(810_000);
    expect(d.loans).toEqual([{ monthlyPayment: 4903, remainingMonths: 46 }]);
  });

  it('現金不夠預備金 → 0', () => {
    const snap = { stocks: [], cash: [{ currency: 'TWD', twdValue: 10_000 }], liabilities: [] } as unknown as Pick<
      Snapshot,
      'stocks' | 'cash' | 'liabilities'
    >;
    expect(simDefaults(snap, 5_000).idleCash).toBe(0);
  });
});

describe('simLineNames', () => {
  const row = (symbol: string, category: string, marketValue: number, isEtf: boolean) =>
    ({ symbol, category, market: category === 'usStock' ? 'US' : 'TSE', marketValue, isEtf }) as Snapshot['stocks'][number];

  it('全球核心不挑個股：SNDK 市值最大，名稱還是 VT', () => {
    const stocks = [row('SNDK', 'usStock', 500_000, false), row('VT', 'usStock', 300_000, true)];
    expect(simLineNames({ stocks }).us).toBe('VT');
  });

  it('沒有 VT：用美股裡市值最大的 ETF；只有個股或沒有美股 → VT', () => {
    expect(simLineNames({ stocks: [row('SNDK', 'usStock', 500_000, false), row('VOO', 'usStock', 100_000, true)] }).us).toBe('VOO');
    expect(simLineNames({ stocks: [row('SNDK', 'usStock', 500_000, false)] }).us).toBe('VT');
    expect(simLineNames({ stocks: [] }).us).toBe('VT');
  });

  it('台股：ETF 優先，沒有 ETF 才用個股', () => {
    expect(simLineNames({ stocks: [row('2330', 'stock', 900_000, false), row('009816', 'stock', 100_000, true)] }).tw).toBe('009816');
    expect(simLineNames({ stocks: [row('2330', 'stock', 900_000, false)] }).tw).toBe('2330');
  });
});
