/**
 * 海外股／加密貨幣：目標配置從兩類變成四類之後的選擇器、格式化與畫面。
 * 只有台股／現金的舊形狀在 rebalance.test.ts、targetsSplit.test.tsx 裡，這裡不重複。
 */
import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import TargetsSplit from '../../components/wb/TargetsSplit';
import { holdingCurrencyPrice, holdingPrice, holdingQty, holdingTwdMoney, holdingTwdSigned, lotQty, qtyLabel } from '../../format';
import { driftHead } from '../../pages/invest/menus';
import { movableKeys, simMessage, simulate, suggestedMoves } from '../../pages/invest/parts/rebalanceSim';
import type { Rebalance } from '../../types';
import { driftKpi, structureSplit } from '../overview';
import { cashDestination, currentLabels, goalCaption, goalText, headlineRow } from '../rebalance';

afterEach(cleanup);

// 台股 1,000,000、海外股 64,000、加密貨幣 960,000、現金 100,000 → 總資產 2,124,000；目標 40/30/20/10
// （數字跟後端 test_portfolio.TestGlobalAssets 同一組）
const four = (): Rebalance => ({
  enabled: true,
  band: 1,
  targets: { stock: 40, usStock: 30, crypto: 20, cash: 10 },
  balanced: false,
  rows: [
    { key: 'stock', label: '台股', current: 1_000_000, currentPct: 47.08, targetPct: 40, targetValue: 849_600, drift: 150_400, driftPct: 7.08, action: 'reduce', amount: 150_400 },
    { key: 'usStock', label: '海外股', current: 64_000, currentPct: 3.01, targetPct: 30, targetValue: 637_200, drift: -573_200, driftPct: -26.99, action: 'add', amount: 573_200 },
    { key: 'crypto', label: '加密貨幣', current: 960_000, currentPct: 45.2, targetPct: 20, targetValue: 424_800, drift: 535_200, driftPct: 25.2, action: 'reduce', amount: 535_200 },
    { key: 'cash', label: '現金', current: 100_000, currentPct: 4.71, targetPct: 10, targetValue: 212_400, drift: -112_400, driftPct: -5.29, action: 'add', amount: 112_400 },
  ],
  holdings: [
    { stockId: 'tw', symbol: '2330', name: '台積電', category: 'stock', currency: 'TWD', action: 'reduce', shares: 150, price: 1000, amount: 150_000, hasLivePrice: true },
    { stockId: 'us', symbol: 'AAPL', name: 'Apple', category: 'usStock', currency: 'USD', action: 'add', shares: 89, price: 200, amount: 569_600, hasLivePrice: true },
    { stockId: 'btc', symbol: 'BTC', name: 'Bitcoin', category: 'crypto', currency: 'USD', action: 'reduce', shares: 0.278749, price: 60_000, amount: 535_198.08, hasLivePrice: true },
  ],
});

describe('四類的目標文字', () => {
  it('goalText／goalCaption 照 rows 的順序', () => {
    expect(goalText(four())).toBe('40 / 30 / 20 / 10');
    expect(goalCaption(four())).toBe('台股 / 海外股 / 加密貨幣 / 現金 目標');
    // 舊形狀（沒有 rows）照舊
    expect(goalCaption({ targets: { stock: 70, cash: 30 } })).toBe('台股 / 現金 目標');
  });

  it('currentLabels：四類加起來剛好 100.0%', () => {
    const labels = currentLabels(four().rows);
    const sum = ['stock', 'usStock', 'crypto', 'cash'].reduce(
      (a, k) => a + Number(labels[k as keyof typeof labels].replace('%', '')),
      0,
    );
    expect(sum).toBeCloseTo(100, 6);
    expect(labels.crypto).toBe('45.2%');
  });

  it('hero 與總覽 KPI 講偏離最大的那一類', () => {
    const r = four();
    expect(headlineRow(r)!.key).toBe('usStock');
    expect(driftHead(r)).toEqual({ sign: '−', value: '27.0', warn: true, label: '海外股' });
    expect(driftKpi(r).value).toBe('−27.0pp');
    expect(driftKpi(r).title).toMatch(/^海外股 3\.0% → 目標 30%/);
  });

  it('現金超配時投入低配的那幾類', () => {
    const rows = four().rows.map((x) =>
      x.key === 'cash' ? { ...x, action: 'reduce' as const } : x.key === 'stock' ? { ...x, action: 'hold' as const } : x,
    );
    expect(cashDestination(rows)).toBe('投入海外股');
  });
});

describe('結構條', () => {
  it('有海外股／加密貨幣時分四段，文字加總 100%', () => {
    const split = structureSplit({
      total: 2_124_000,
      stockMarketValue: 2_024_000,
      twStockMarketValue: 1_000_000,
      usStockMarketValue: 64_000,
      cryptoMarketValue: 960_000,
      cashTwd: 100_000,
    })!;
    expect(split.segments.map((s) => s.key)).toEqual(['stock', 'usStock', 'crypto', 'cash']);
    expect(split.stock).toBeCloseTo(1_000_000 / 2_124_000, 9);
    const sum = split.segments.reduce((a, s) => a + Number(s.text.replace('%', '')), 0);
    expect(sum).toBeCloseTo(100, 6);
  });

  it('舊後端（沒有分類別的市值）：全部持股算台股，只有兩段', () => {
    const split = structureSplit({ total: 100, stockMarketValue: 70, cashTwd: 30 })!;
    expect(split.segments.map((s) => [s.key, s.text])).toEqual([
      ['stock', '70.0%'],
      ['cash', '30.0%'],
    ]);
  });
});

describe('再平衡試算：四類', () => {
  it('每個股票類別一個金額，比重用總資產算', () => {
    const r = four();
    expect(movableKeys(r)).toEqual(['stock', 'usStock', 'crypto']);
    const sim = simulate(r, {});
    expect(sim.rows[0]!.pctNow).toBeCloseTo((1_000_000 / 2_124_000) * 100, 6);
    expect(sim.worst!.key).toBe('usStock');
  });

  it('套用建議：各類都回到目標，現金補的差額讓總資產不變', () => {
    const r = four();
    const moves = suggestedMoves(r);
    expect(moves).toEqual({ stock: -150_400, usStock: 573_200, crypto: -535_200 });
    const sim = simulate(r, moves);
    expect(sim.allWithin).toBe(true);
    const cash = sim.rows.find((x) => x.key === 'cash')!;
    expect(cash.after).toBe(100_000 + 150_400 - 573_200 + 535_200);
    expect(sim.rows.reduce((a, x) => a + x.after, 0)).toBe(2_124_000);
    expect(simMessage(r, sim)).toBe('調整之後各類都落在目標 ±1pp 以內。');
  });

  it('只動海外股：現金不夠付就講現金', () => {
    expect(simulate(four(), { usStock: 573_200 }).invalid).toEqual({ key: 'cash', label: '現金' });
  });
});

describe('USD 計價的格式', () => {
  const us = { currency: 'USD', category: 'usStock' };
  const crypto = { currency: 'USD', category: 'crypto' };
  const tw = { currency: 'TWD', category: 'stock', isEtf: false };

  it('價格：加 $，位數看價位', () => {
    expect(holdingPrice(337.02, us)).toBe('$337.02');
    expect(holdingPrice(83_718, crypto)).toBe('$83,718');
    expect(holdingPrice(0.12345, crypto)).toBe('$0.1235');
    // 台股照舊（跳動單位；均價最多一位）
    expect(holdingPrice(1180, tw)).toBe('1,180');
    expect(holdingPrice(68.46, tw, true)).toBe('68.5');
    expect(holdingPrice(null, us)).toBe('—');
  });

  it('持股金額：原幣價格與台幣市值、損益都標明幣別', () => {
    expect(holdingCurrencyPrice(1180, tw)).toBe('NT$1,180');
    expect(holdingCurrencyPrice(83_718, crypto, true)).toBe('US$83,718');
    expect(holdingCurrencyPrice(null, crypto)).toBe('—');
    expect(holdingTwdMoney(3000)).toBe('NT$3,000');
    expect(holdingTwdSigned(250)).toBe('+NT$250');
    expect(holdingTwdSigned(-250)).toBe('−NT$250');
    expect(holdingTwdSigned(null)).toBe('—');
  });

  it('數量：加密貨幣到小數八位、不帶單位；海外股「股」；台股批次照張數', () => {
    expect(holdingQty(0.12345678, crypto)).toBe('0.12345678');
    expect(qtyLabel(0.5, crypto)).toBe('0.5');
    expect(qtyLabel(10, us)).toBe('10 股');
    expect(lotQty(7000, tw)).toBe('7 張');
    expect(lotQty(2.5, us)).toBe('2.5 股');
  });
});

describe('TargetsSplit：四類', () => {
  it('四條目標條、多類的建議句子、依類別分段的逐檔建議與買賣兩個合計', () => {
    render(<TargetsSplit rebalance={four()} title="類別配置" />);
    const card = screen.getByRole('region', { name: '類別配置' });
    for (const label of ['台股', '海外股', '加密貨幣', '現金']) expect(card).toHaveTextContent(label);
    expect(card).toHaveTextContent('加密貨幣超配 25.2pp（約 NT$535,200）');
    expect(card).toHaveTextContent('海外股低配 27.0pp（約 NT$573,200）');
    expect(card).toHaveTextContent('回到 40 / 30 / 20 / 10');

    const list = screen.getByRole('region', { name: '再平衡建議' });
    expect(within(list).getAllByText(/^(台股|海外股|加密貨幣)$/).map((e) => e.textContent)).toEqual([
      '台股',
      '海外股',
      '加密貨幣',
    ]);
    expect(list).toHaveTextContent('0.278749');
    expect(list).toHaveTextContent('合計賣出NT$685,198');
    expect(list).toHaveTextContent('合計買進NT$569,600');
  });

  it('設了目標、還沒有持股的類別：講要買多少', () => {
    const r = four();
    r.holdings = r.holdings!.filter((h) => h.category !== 'usStock');
    render(<TargetsSplit rebalance={r} title="類別配置" />);
    expect(screen.getByRole('region', { name: '再平衡建議' })).toHaveTextContent('海外股：還沒有持股，買進約 NT$573,200');
  });
});
