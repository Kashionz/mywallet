import { describe, expect, it } from 'vitest';
import { designData } from '../../e2e/fixtures/design-data';
import { rebalanceHoldings } from '../../e2e/fixtures/backend-logic';

/** e2e 設計稿資料集裡「新後端才有」的欄位：照後端的規則算，不是手寫 */
describe('design-data：rebalance.holdings', () => {
  const rb = designData.snapshot.rebalance;
  const holdings = rb.holdings!;

  it('台股超配 68,680 → 依市值比例分攤成整股，金額大到小', () => {
    expect(rb.rows.find((r) => r.key === 'stock')).toMatchObject({ action: 'reduce', amount: 68_680 });
    expect(holdings.map((h) => [h.symbol, h.action, h.shares, h.amount])).toEqual([
      ['2330', 'reduce', 24, 28_320],
      ['2603', 'reduce', 49, 10_045],
      ['0050', 'reduce', 39, 7_722],
      ['2882', 'reduce', 98, 6_713],
      ['2412', 'reduce', 49, 6_272],
      ['2454', 'reduce', 4, 5_240],
    ]);
  });

  it('每一列 amount = shares × price；合計不超過類別差額（零股捨去），不足一股的不列', () => {
    for (const h of holdings) expect(h.amount).toBeCloseTo(h.shares * h.price, 6);
    expect(holdings.reduce((a, h) => a + h.amount, 0)).toBeLessThanOrEqual(68_680);
    expect(holdings.some((h) => h.symbol === '3008')).toBe(false);
  });

  it('類別在容忍帶內（hold）就沒有個股建議', () => {
    const hold = { ...rb, rows: rb.rows.map((r) => ({ ...r, action: 'hold' as const })) };
    expect(rebalanceHoldings(hold, designData.snapshot.stocks)).toEqual([]);
  });
});
