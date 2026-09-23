import { describe, expect, it } from 'vitest';
import { buildDataExport, exportFileName, type CashflowExportData, type ExportOptions } from '../../dataExport';
import type { Snapshot } from '../../types';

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

const cashflow: CashflowExportData = {
  incomes: [{
    id: 'inc-secret', ts: 3, recurringIncomeId: 'rin-secret', period: '2026-09', status: 'received', receivedDate: '2026-09-25',
    amount: 50000, sourceName: '私人薪資', category: '薪資', currency: 'TWD', note: '私人收入備註',
  }],
  expenses: [{ id: 'exp-secret', ts: 1, date: '2026-09-22', title: '私人品項', category: '旅遊', merchant: '私人商家', currency: 'TWD', amount: 3000, note: '私人消費備註' }],
  recurringExpenseRules: [{
    id: 'rex-secret', ts: 4, name: '私人房租', category: '房租居住', merchant: '私人房東', currency: 'TWD',
    expectedAmount: 18000, dayOfMonth: 5, startMonth: '2026-01', endMonth: '', active: true, note: '私人固定支出規則備註',
  }],
  recurringExpenseOccurrences: [{
    id: 'exo-secret', ts: 2, recurringExpenseId: 'rex-secret', period: '2026-09', status: 'paid', paidDate: '2026-09-05',
    amount: 18000, itemName: '私人房租', category: '房租居住', merchant: '私人房東', currency: 'TWD', note: '私人固定支出備註',
  }],
};

const privateOptions: ExportOptions = {
  sections: { holdings: true, cash: true, liabilities: true, cashflow: true },
  privacy: { hideInstitutions: true, hideSecurities: true, hideAmounts: true, monthOnly: true, hideDescriptions: true },
};

describe('data export', () => {
  it('實際移除識別、金額、日期與自由文字，不輸出內部 id', () => {
    const output = JSON.stringify(buildDataExport(snapshot, cashflow, privateOptions, '2026-09-22T00:00:00.000Z'));
    for (const secret of ['stk-secret', 'lot-secret', 'cash-secret', 'lia-secret', 'inc-secret', 'exp-secret', 'rex-secret', 'exo-secret', '台積電', '2330', '私人銀行', '私人薪資', '私人品項', '私人商家', '私人房租', '私人房東', '私人備註', '私人批次', '私人收入備註', '私人消費備註', '私人固定支出規則備註', '私人固定支出備註']) expect(output).not.toContain(secret);
    expect(output).toContain('持股 1');
    expect(output).toContain('金融機構 1');
    expect(output).toContain('2026-09');
    const parsed = JSON.parse(output) as { data: { cashflow: Record<string, unknown>[]; recurringExpenses: Record<string, unknown>[] } };
    expect(parsed.data.cashflow).toHaveLength(3);
    expect(parsed.data.cashflow[0]).toMatchObject({ kind: 'income', month: '2026-09' });
    expect(parsed.data.cashflow[0]).not.toHaveProperty('date');
    expect(parsed.data.recurringExpenses).toEqual([expect.objectContaining({
      category: '房租居住', currency: 'TWD', active: true, startMonth: '2026-01', openEnded: true,
    })]);
    expect(parsed.data.recurringExpenses[0]).not.toHaveProperty('dayOfMonth');
    expect(output).not.toContain('"amount"');
    expect(output).not.toContain('"balance"');
    expect(output).not.toContain('"shares"');
  });

  it('未隱藏時保留可供分析的欄位，但仍不包含 id', () => {
    const output = buildDataExport(snapshot, cashflow, {
      sections: { holdings: true, cash: false, liabilities: false, cashflow: true },
      privacy: { hideInstitutions: false, hideSecurities: false, hideAmounts: false, monthOnly: false, hideDescriptions: false },
    }) as {
      schemaVersion: number;
      overview: { cashflowEntriesCount: number; incomeEntriesCount: number; expenseEntriesCount: number; recurringExpensesCount: number };
      data: { holdings: Record<string, unknown>[]; cashflow: Record<string, unknown>[]; recurringExpenses: Record<string, unknown>[] };
    };
    expect(output.schemaVersion).toBe(3);
    expect(output.data.holdings[0]).toMatchObject({ symbol: '2330', marketValue: 6000 });
    expect(output.data.cashflow).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: 'income', source: 'recurring-income', title: '私人薪資', amount: 50000 }),
      expect.objectContaining({ kind: 'expense', source: 'manual-expense', title: '私人品項', amount: 3000 }),
      expect.objectContaining({ kind: 'expense', source: 'recurring-expense', title: '私人房租', amount: 18000 }),
    ]));
    expect(output.data.recurringExpenses).toEqual([
      expect.objectContaining({
        name: '私人房租', merchant: '私人房東', expectedAmount: 18000, dayOfMonth: 5,
        startMonth: '2026-01', openEnded: true, active: true,
      }),
    ]);
    expect(output.overview).toMatchObject({
      cashflowEntriesCount: 3,
      incomeEntriesCount: 1,
      expenseEntriesCount: 2,
      recurringExpensesCount: 1,
    });
    expect(JSON.stringify(output)).not.toMatch(/inc-secret|exp-secret|rex-secret|exo-secret/);
  });
});

describe('匯出檔名', () => {
  it('用本地日期：台北凌晨 00:30 匯出的是當天，不是 UTC 的前一天', () => {
    expect(exportFileName(new Date(2026, 9, 1, 0, 30))).toBe('mywallet-data-export-2026-10-01.json');
  });
});
