import { describe, expect, it } from 'vitest';
import { parseMonitor } from '../../state/rebalanceMonitor';
import type { Snapshot, StockRow } from '../../types';
import { DEFAULT_MONITOR, capAlerts, idleDeploy, riskTargets } from '../rebalanceMonitor';

const stock = (p: Partial<StockRow> & Pick<StockRow, 'id' | 'symbol' | 'market' | 'marketValue' | 'shares'>): StockRow =>
  ({ name: p.symbol, isEtf: false, hasLivePrice: true, netProceeds: p.marketValue, lots: [], ...p }) as StockRow;

// 總資產 1,000,000：VT 300k、009816 200k（ETF）、2345 150k（個股 15%）、BTC 100k（10%）、台幣現金 250k
// （持股 750k，現金那一列 = 總資產 − 持股 = 250k；JPY 那筆只用來確認閒置資金只算台幣）
const snap = () =>
  ({
    stocks: [
      stock({ id: 'vt', symbol: 'VT', market: 'US', category: 'usStock', isEtf: true, shares: 100, marketValue: 300_000 }),
      stock({ id: 'etf', symbol: '009816', market: 'TSE', category: 'stock', isEtf: true, shares: 20_000, marketValue: 200_000 }),
      stock({ id: '2345', symbol: '2345', market: 'TSE', category: 'stock', shares: 100, marketValue: 150_000, netProceeds: 148_500 }),
      stock({ id: 'btc', symbol: 'BTC', market: 'CRYPTO', category: 'crypto', shares: 0.05, marketValue: 100_000 }),
    ],
    cash: [
      { currency: 'TWD', twdValue: 250_000 },
      { currency: 'JPY', twdValue: 50_000 },
    ],
    totals: { total: 1_000_000 },
  }) as unknown as Pick<Snapshot, 'stocks' | 'cash' | 'totals'>;

const T = (us_equity: number, tw_equity: number, crypto: number) => ({ us_equity, tw_equity, crypto });
const rebalance = (r: Partial<Snapshot['rebalance']>) =>
  ({ enabled: true, band: 5, targets: { stock: 0, cash: 0 }, rows: [], ...r }) as Snapshot['rebalance'];

describe('riskTargets（類別目標只用後端那一份）', () => {
  it('後端目標（佔總資產、已換算成加總 100）→ 三類風險資產', () => {
    expect(riskTargets(rebalance({ targets: { stock: 30, usStock: 50, crypto: 10, cash: 10 } }))).toEqual(T(50, 30, 10));
  });
  it('舊後端只有台股／現金：美股、加密貨幣當 0', () => {
    expect(riskTargets(rebalance({ targets: { stock: 70, cash: 30 } }))).toEqual(T(0, 70, 0));
  });
  it('沒設目標（enabled = false）或沒有 rebalance → null', () => {
    expect(riskTargets(rebalance({ enabled: false, targets: { stock: 0, cash: 0 } }))).toBeNull();
    expect(riskTargets(undefined)).toBeNull();
  });
});

describe('idleDeploy', () => {
  it('台幣現金 − 底線 = 閒置；只補到目標，補完的留在現金', () => {
    const d = idleDeploy(snap(), T(45, 25, 5), 50_000, 4);
    expect(d.twdCash).toBe(250_000);
    expect(d.idle).toBe(200_000);
    // 總資產 1,000,000：VT 目標 450k（缺 150k）、台股 250k（超配）、加密 50k（超配）
    expect(d.deployed).toBeCloseTo(150_000);
    expect(d.leftover).toBeCloseTo(50_000);
    expect(d.monthly).toBeCloseTo(37_500);
    const us = d.rows.find((r) => r.key === 'us_equity')!;
    expect(us.total).toBeCloseTo(150_000);
    expect(us.monthly).toBeCloseTo(37_500);
    expect(d.afterPct.us_equity).toBeCloseTo(45);
  });

  it('缺口比閒置資金大：照缺口比例分，全部投入', () => {
    // 目標 40／40／10：VT 缺 100k、台股缺 50k；閒置 100k → 2:1
    const d = idleDeploy(snap(), T(40, 40, 10), 150_000, 1);
    expect(d.idle).toBe(100_000);
    expect(d.deployed).toBeCloseTo(100_000);
    expect(d.leftover).toBeCloseTo(0);
    expect(d.rows.find((r) => r.key === 'us_equity')!.total).toBeCloseTo(66_666.67, 1);
    expect(d.rows.find((r) => r.key === 'tw_equity')!.total).toBeCloseTo(33_333.33, 1);
    expect(d.rows.find((r) => r.key === 'crypto')!.total).toBe(0);
  });

  it('各類都已到目標：閒置資金全部留在現金', () => {
    const d = idleDeploy(snap(), T(30, 35, 10), 0, 6);
    expect(d.idle).toBe(250_000);
    expect(d.deployed).toBe(0);
    expect(d.leftover).toBe(250_000);
    expect(d.monthly).toBe(0);
  });

  it('現金低於底線 → 0', () => {
    const d = idleDeploy(snap(), T(60, 33, 7), 999_999, 6);
    expect(d.idle).toBe(0);
    expect(d.deployed).toBe(0);
  });
});

describe('capAlerts', () => {
  it('個股超過 10%、BTC 超過 7.5% 觸發；ETF 不套個股上限', () => {
    const a = capAlerts(snap(), DEFAULT_MONITOR);
    expect(a.map((x) => x.symbol)).toEqual(['2345', 'BTC']);
  });

  it('2345：賣回 10%，取整股；實收照 netProceeds 比例；轉入 VT 的股數', () => {
    const x = capAlerts(snap(), DEFAULT_MONITOR).find((a) => a.symbol === '2345')!;
    // 每股 1,500，超出 50,000 → 34 股
    expect(x.sellQty).toBe(34);
    expect(x.sellGross).toBeCloseTo(51_000);
    expect(x.sellNet).toBeCloseTo(51_000 * 0.99);
    expect(x.afterPct).toBeCloseTo(9.9);
    // VT 每股 3,000 → 16 股
    expect(x.into).toEqual({ symbol: 'VT', qty: 16 });
  });

  it('BTC：賣回 7%，數量到 0.000001', () => {
    const x = capAlerts(snap(), DEFAULT_MONITOR).find((a) => a.symbol === 'BTC')!;
    // 每顆 2,000,000，超出 30,000 → 0.015
    expect(x.sellQty).toBeCloseTo(0.015, 9);
    expect(x.afterPct).toBeCloseTo(7);
  });
});

describe('parseMonitor', () => {
  it('完整的設定讀得回來，壞掉的當沒存過', () => {
    expect(parseMonitor(JSON.stringify(DEFAULT_MONITOR))).toEqual(DEFAULT_MONITOR);
    expect(parseMonitor(JSON.stringify({ ...DEFAULT_MONITOR, reserveFloor: 487_257 }))!.reserveFloor).toBe(487_257);
    expect(parseMonitor('{"stockCap":{}}')).toBeNull();
    expect(parseMonitor('not json')).toBeNull();
    expect(parseMonitor(JSON.stringify({ ...DEFAULT_MONITOR, dcaMonths: 0 }))).toBeNull();
  });

  it('舊版存的類別目標、basis、偏離門檻直接忽略，底線與警戒照讀', () => {
    const legacy = {
      ...DEFAULT_MONITOR,
      basis: 'risk',
      targets: { us_equity: 60, tw_equity: 33, crypto: 7 },
      driftBand: 5,
      reserveFloor: 100_000,
      stockCap: { trigger: 12, restore: 10 },
    };
    expect(parseMonitor(JSON.stringify(legacy))).toEqual({
      ...DEFAULT_MONITOR,
      reserveFloor: 100_000,
      stockCap: { trigger: 12, restore: 10 },
    });
  });
});
