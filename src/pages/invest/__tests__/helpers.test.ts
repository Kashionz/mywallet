import { describe, expect, it, vi } from 'vitest';
import type { Rebalance } from '../../../types';
import { dividendsMenu, driftHead, targetsMenu, tradesMenu } from '../menus';
import { parseAmount, simMessage, simulate, suggestedMove } from '../parts/rebalanceSim';
import { isInvestSheet } from '../parts/sheetKinds';

const rebalance = (over: Partial<Rebalance> = {}): Rebalance => ({
  enabled: true,
  band: 2,
  targets: { stock: 70, cash: 30 },
  balanced: false,
  rows: [
    { key: 'stock', label: '台股', current: 1_395_600, currentPct: 73.62, targetPct: 70, targetValue: 1_326_920, drift: 68_680, driftPct: 3.62, action: 'reduce', amount: 68_680 },
    { key: 'cash', label: '現金', current: 500_000, currentPct: 26.38, targetPct: 30, targetValue: 568_680, drift: -68_680, driftPct: -3.62, action: 'add', amount: 68_680 },
  ],
  ...over,
});

describe('再平衡試算', () => {
  it('輸入框：千分位、全形加號、負號', () => {
    expect(parseAmount('-68,680')).toBe(-68_680);
    expect(parseAmount('＋1 000')).toBe(1_000);
    expect(parseAmount('−500')).toBe(-500);
    expect(parseAmount('')).toBe(0);
    expect(parseAmount('abc')).toBe(0);
  });

  it('建議金額：減碼負、加碼正、達標 0', () => {
    expect(suggestedMove(rebalance())).toBe(-68_680);
    const add = rebalance({
      rows: rebalance().rows.map((r) => (r.key === 'stock' ? { ...r, action: 'add' as const } : r)),
    });
    expect(suggestedMove(add)).toBe(68_680);
    const hold = rebalance({ rows: rebalance().rows.map((r) => ({ ...r, action: 'hold' as const })) });
    expect(suggestedMove(hold)).toBe(0);
  });

  it('照建議搬完回到目標、落在容許範圍內', () => {
    const r = rebalance();
    const sim = simulate(r, 1_395_600, 500_000, -68_680);
    expect(sim.stock).toBe(1_326_920);
    expect(sim.cash).toBe(568_680);
    expect(sim.stockPct).toBeCloseTo(70, 6);
    expect(sim.withinBand).toBe(true);
    expect(sim.invalid).toBeNull();
    expect(simMessage(r, sim, -68_680)).toBe('搬完之後落在目標 70% 的容許範圍內。');
    expect(simMessage(r, simulate(r, 1_395_600, 500_000, 0), 0)).toBe('目前偏離目標 3.6 個百分點。');
    expect(simMessage(r, simulate(r, 1_395_600, 500_000, -10_000), -10_000)).toMatch(/^搬完之後還差目標 3\.1 個百分點/);
  });

  it('現金不夠買／持股不夠賣', () => {
    expect(simulate(rebalance(), 100, 50, 60).invalid).toBe('cash');
    expect(simulate(rebalance(), 100, 50, -150).invalid).toBe('stock');
  });
});

describe('⋯ 選單', () => {
  it('交易：有資料才有累計統計', () => {
    const open = vi.fn();
    expect(tradesMenu(open, false)).toEqual([]);
    const items = tradesMenu(open, true);
    items[0]!.onSelect();
    expect(open).toHaveBeenCalledWith({ kind: 'tradeStats' });
  });

  it('目標：手機多一個調整目標（桌機 hero 已有主鈕）；唯讀沒有', () => {
    const open = vi.fn();
    expect(targetsMenu(open, true, rebalance(), false).map((i) => i.label)).toEqual(['再平衡試算']);
    expect(targetsMenu(open, true, rebalance(), true).map((i) => i.label)).toEqual(['調整目標', '再平衡試算']);
    expect(targetsMenu(open, false, rebalance(), true).map((i) => i.label)).toEqual(['再平衡試算']);
    expect(targetsMenu(open, true, rebalance({ enabled: false }), true).map((i) => i.label)).toEqual(['設定目標']);
    expect(targetsMenu(open, true, undefined, true)).toEqual([]);
  });

  it('股息：手機才放登記股利', () => {
    const open = vi.fn();
    expect(dividendsMenu(open, true, false)).toEqual([]);
    dividendsMenu(open, true, true)[0]!.onSelect();
    expect(open).toHaveBeenCalledWith({ kind: 'dividendReward' });
    expect(dividendsMenu(open, false, true)).toEqual([]);
  });
});

describe('目標 hero', () => {
  it('+3.6pp、需要調整時 warn', () => {
    expect(driftHead(rebalance())).toEqual({ sign: '+', value: '3.6', warn: true, label: '台股' });
  });

  it('範圍內中性色、負偏離用 −', () => {
    const r = rebalance({
      balanced: true,
      rows: rebalance().rows.map((x) => ({ ...x, driftPct: -1.24, action: 'hold' as const })),
    });
    expect(driftHead(r)).toEqual({ sign: '−', value: '1.2', warn: false, label: '台股' });
  });

  it('沒設目標是 null', () => {
    expect(driftHead(rebalance({ enabled: false }))).toBeNull();
  });
});

describe('彈出視窗種類', () => {
  it('只認投資群組的四種', () => {
    expect(isInvestSheet({ kind: 'tradeStats' })).toBe(true);
    expect(isInvestSheet({ kind: 'dividendDetail', status: 'pending', id: 'x' })).toBe(true);
    expect(isInvestSheet({ kind: 'targets' })).toBe(false);
    expect(isInvestSheet(null)).toBe(false);
  });
});
