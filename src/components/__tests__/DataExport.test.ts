import { describe, expect, it } from 'vitest';
import { buildAiExport, type ExportOptions } from '../../dataExport';
import type { Expense, Snapshot } from '../../types';

const snapshot = {
  stocks: [{
    id: 'stk-secret', symbol: '2330', name: '台積電', market: 'TW', lots: [
      { id: 'lot-secret', shares: 10, cost: 500, broker: 'sinopac', note: '私人批次' },
    ], shares: 10, avgCost: 500, costValue: 5000, price: 600, marketValue: 6000,
    unrealized: 1000, unrealizedPct: 20, dividends: 100, totalPl: 1100, totalPlPct: 22,
  }],
  cash: [{ id: 'cash-secret', institution: '私人銀行', currency: 'TWD', amount: 4000, twdValue: 4000, note: '緊急預備金' }],
  liabilities: [{ id: 'lia-secret', kind: 'loan', institution: '私人銀行', currency: 'TWD', balance: 2000, rate: 2.5, monthlyPayment: 500, termMonths: 4, dueDay: 15, twdValue: 2000, note: '私人備註' }],
  totals: { total: 10000, liabilities: 2000, netWorth: 8000 },
} as Snapshot;

const expenses: Expense[] = [{ id: 'exp-secret', ts: 1, date: '2026-09-22', title: '私人品項', category: '旅遊', merchant: '私人商家', currency: 'TWD', amount: 3000, note: '私人消費備註' }];

const privateOptions: ExportOptions = {
  sections: { holdings: true, cash: true, liabilities: true, expenses: true },
  privacy: { hideInstitutions: true, hideSecurities: true, hideAmounts: true, monthOnly: true, hideDescriptions: true },
};

describe('AI data export', () => {
  it('實際移除識別、金額、日期與自由文字，不輸出內部 id', () => {
    const output = JSON.stringify(buildAiExport(snapshot, expenses, privateOptions, '2026-09-22T00:00:00.000Z'));
    for (const secret of ['stk-secret', 'lot-secret', 'cash-secret', 'lia-secret', 'exp-secret', '台積電', '2330', '私人銀行', '私人品項', '私人商家', '私人備註', '私人批次', '私人消費備註']) expect(output).not.toContain(secret);
    expect(output).toContain('持股 1');
    expect(output).toContain('金融機構 1');
    expect(output).toContain('2026-09');
    const parsed = JSON.parse(output) as { data: { expenses: Record<string, unknown>[] } };
    expect(parsed.data.expenses[0]).toMatchObject({ month: '2026-09' });
    expect(parsed.data.expenses[0]).not.toHaveProperty('date');
    expect(output).not.toContain('"amount"');
    expect(output).not.toContain('"balance"');
    expect(output).not.toContain('"shares"');
  });

  it('未隱藏時保留可供分析的欄位，但仍不包含 id', () => {
    const output = buildAiExport(snapshot, expenses, {
      sections: { holdings: true, cash: false, liabilities: false, expenses: true },
      privacy: { hideInstitutions: false, hideSecurities: false, hideAmounts: false, monthOnly: false, hideDescriptions: false },
    }) as { data: { holdings: Record<string, unknown>[]; expenses: Record<string, unknown>[] } };
    expect(output.data.holdings[0]).toMatchObject({ symbol: '2330', marketValue: 6000 });
    expect(output.data.expenses[0]).toMatchObject({ date: '2026-09-22', title: '私人品項', merchant: '私人商家', amount: 3000 });
    expect(JSON.stringify(output)).not.toContain('exp-secret');
  });
});
