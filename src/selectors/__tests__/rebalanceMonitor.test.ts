import { describe, expect, it } from 'vitest';
import { parseMonitor } from '../../state/rebalanceMonitor';
import type { Snapshot, StockRow } from '../../types';
import {
  DEFAULT_MONITOR,
  capAlerts,
  categoryDrift,
  idleDeploy,
  seedTargets,
  targetsSum,
} from '../rebalanceMonitor';

const stock = (p: Partial<StockRow> & Pick<StockRow, 'id' | 'symbol' | 'market' | 'marketValue' | 'shares'>): StockRow =>
  ({ name: p.symbol, isEtf: false, hasLivePrice: true, netProceeds: p.marketValue, lots: [], ...p }) as StockRow;

// 總資產 1,000,000：VT 300k、009816 200k（ETF）、2345 150k（個股 15%）、BTC 100k（10%）、台幣現金 250k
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

describe('seedTargets', () => {
  it('後端目標拿掉現金換算成風險資產 %', () => {
    const r = { enabled: true, targets: { stock: 30, usStock: 50, crypto: 10, cash: 10 } } as Snapshot['rebalance'];
    const t = seedTargets(r);
    expect(t).toEqual({ us_equity: 55.6, tw_equity: 33.3, crypto: 11.1 });
    expect(targetsSum(t)).toBe(100);
  });
  it('沒開或舊後端（沒有美股／加密）→ 60/33/7', () => {
    expect(seedTargets(undefined)).toEqual({ us_equity: 60, tw_equity: 33, crypto: 7 });
    expect(seedTargets({ enabled: true, targets: { stock: 70, cash: 30 } } as Snapshot['rebalance'])).toEqual({
      us_equity: 60,
      tw_equity: 33,
      crypto: 7,
    });
    expect(
      seedTargets({ enabled: true, targets: { stock: 70, usStock: 0, crypto: 0, cash: 30 } } as Snapshot['rebalance']),
    ).toEqual({ us_equity: 60, tw_equity: 33, crypto: 7 });
  });
});

describe('categoryDrift', () => {
  it('佔風險資產的 %、偏離、調整金額', () => {
    const { riskTotal, rows } = categoryDrift(snap(), DEFAULT_MONITOR);
    expect(riskTotal).toBe(750_000);
    const us = rows.find((r) => r.key === 'us_equity')!;
    expect(us.currentPct).toBeCloseTo(40);
    expect(us.driftPp).toBeCloseTo(-20);
    expect(us.adjust).toBeCloseTo(150_000);
    expect(us.offBand).toBe(true);
    const crypto = rows.find((r) => r.key === 'crypto')!;
    expect(crypto.currentPct).toBeCloseTo(13.33, 2);
    expect(crypto.adjust).toBeCloseTo(52_500 - 100_000);
  });
});

describe('idleDeploy', () => {
  it('台幣現金 − 底線 = 閒置；先補缺口、只買不賣，分 N 個月', () => {
    const d = idleDeploy(snap(), DEFAULT_MONITOR.targets, 50_000, 4);
    expect(d.twdCash).toBe(250_000);
    expect(d.idle).toBe(200_000);
    expect(d.monthly).toBe(50_000);
    // R' = 950,000：VT 目標 570k（缺 270k）、台股 313.5k（缺 0）、加密 66.5k（超配）→ 全給 VT
    const us = d.rows.find((r) => r.key === 'us_equity')!;
    expect(us.total).toBeCloseTo(200_000);
    expect(us.monthly).toBeCloseTo(50_000);
    expect(d.rows.reduce((s, r) => s + r.total, 0)).toBeCloseTo(200_000);
  });

  it('缺口補完還有剩：剩下照目標比例分', () => {
    const d = idleDeploy(snap(), DEFAULT_MONITOR.targets, 0, 1);
    // idle 250k，R' = 1,000,000：VT 缺 300k > 250k → 全給 VT
    expect(d.rows.find((r) => r.key === 'us_equity')!.total).toBeCloseTo(250_000);
    const big = { ...snap(), cash: [{ currency: 'TWD', twdValue: 2_000_000 }] } as unknown as Pick<Snapshot, 'stocks' | 'cash'>;
    const e = idleDeploy(big, DEFAULT_MONITOR.targets, 0, 1);
    // 投完全部達到目標
    expect(e.afterPct.us_equity).toBeCloseTo(60);
    expect(e.afterPct.crypto).toBeCloseTo(7);
  });

  it('現金低於底線 → 0', () => {
    expect(idleDeploy(snap(), DEFAULT_MONITOR.targets, 999_999, 6).idle).toBe(0);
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
    expect(parseMonitor('{"targets":{}}')).toBeNull();
    expect(parseMonitor('not json')).toBeNull();
    expect(parseMonitor(JSON.stringify({ ...DEFAULT_MONITOR, dcaMonths: 0 }))).toBeNull();
  });
});
