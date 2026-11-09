import { describe, expect, it } from 'vitest';
import {
  buildDataExport,
  exportCsvFiles,
  exportFileName,
  toCsv,
  type CashflowExportData,
  type ExportLedgers,
  type ExportOptions,
} from '../../dataExport';
import { createZip, crc32 } from '../../zip';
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
  recurringIncomeRules: [{
    id: 'rin-secret', ts: 5, name: '私人薪資', category: '薪資', currency: 'TWD',
    expectedAmount: 50000, dayOfMonth: 25, startMonth: '2026-01', endMonth: '2027-12', active: true, note: '私人固定收入規則備註',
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
  sections: { holdings: true, cash: true, liabilities: true, cashflow: true, trades: true, dividends: true, repayments: true, fxTransfers: true },
  privacy: { hideInstitutions: true, hideSecurities: true, hideAmounts: true, monthOnly: true, hideDescriptions: true },
};

describe('data export', () => {
  it('實際移除識別、金額、日期與自由文字，不輸出內部 id', () => {
    const output = JSON.stringify(buildDataExport(snapshot, cashflow, privateOptions, '2026-09-22T00:00:00.000Z'));
    for (const secret of ['stk-secret', 'lot-secret', 'cash-secret', 'lia-secret', 'inc-secret', 'rin-secret', 'exp-secret', 'rex-secret', 'exo-secret', '台積電', '2330', '私人銀行', '私人薪資', '私人品項', '私人商家', '私人房租', '私人房東', '私人備註', '私人批次', '私人收入備註', '私人消費備註', '私人固定收入規則備註', '私人固定支出規則備註', '私人固定支出備註']) expect(output).not.toContain(secret);
    expect(output).toContain('持股 1');
    expect(output).toContain('金融機構 1');
    expect(output).toContain('2026-09');
    const parsed = JSON.parse(output) as {
      data: { cashflow: Record<string, unknown>[]; recurringIncomes: Record<string, unknown>[]; recurringExpenses: Record<string, unknown>[] };
    };
    expect(parsed.data.recurringIncomes).toEqual([{
      category: '薪資', currency: 'TWD', active: true, startMonth: '2026-01', endMonth: '2027-12',
    }]);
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
      sections: { holdings: true, cash: false, liabilities: false, cashflow: true, trades: false, dividends: false, repayments: false, fxTransfers: false },
      privacy: { hideInstitutions: false, hideSecurities: false, hideAmounts: false, monthOnly: false, hideDescriptions: false },
    }) as {
      schemaVersion: number;
      overview: Record<string, number>;
      data: Record<string, Record<string, unknown>[]>;
    };
    expect(output.schemaVersion).toBe(5);
    expect(output.data.recurringIncomes).toEqual([{
      category: '薪資', currency: 'TWD', active: true, startMonth: '2026-01', endMonth: '2027-12',
      dayOfMonth: 25, expectedAmount: 50000, name: '私人薪資', note: '私人固定收入規則備註',
    }]);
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
      recurringIncomesCount: 1,
      recurringExpensesCount: 1,
    });
    expect(JSON.stringify(output)).not.toMatch(/inc-secret|rin-secret|exp-secret|rex-secret|exo-secret/);
  });
});

const ledgers: ExportLedgers = {
  ...cashflow,
  trades: [
    {
      id: 'trd-secret', ts: 5, date: '2026-09-10', side: 'sell', symbol: '2330', name: '台積電', shares: 5, price: 620,
      amount: 3100, fee: 4, tax: 9, net: 3087, broker: 'sinopac', note: '私人交易備註', stockId: 'stk-secret',
      lotId: 'lot-secret', cashId: 'cash-secret', costBasis: 2500, realized: 587,
    },
    {
      id: 'trd-old', ts: 1, date: '2025-01-02', side: 'buy', symbol: '0050', name: '元大台灣50', shares: 10, price: 100,
      amount: 1000, fee: 1, tax: 0, net: 1001, broker: '', note: '', stockId: 'stk-x', lotId: 'lot-x', costBasis: null, realized: null,
    },
  ],
  dividends: [{ id: 'div-secret', ts: 6, date: '2026-08-01', stockId: 'stk-secret', symbol: '2330', name: '台積電', cashId: 'cash-secret', cashInstitution: '私人銀行', amount: 120, note: '私人股息備註' }],
  repayments: [{
    id: 'rep-secret', ts: 7, date: '2026-09-15', liabilityId: 'lia-secret', liabilityName: '私人銀行', cashId: 'cash-secret',
    cashInstitution: '私人銀行', currency: 'TWD', amount: 500, interest: 50, principal: 450, note: '私人還款備註',
  }],
  fxTransfers: [{
    id: 'fx-secret', ts: 8, date: '2026-09-01', fromCashId: 'cash-secret', toCashId: 'cash-usd', fromInstitution: '私人銀行',
    toInstitution: '外幣銀行', fromCurrency: 'TWD', toCurrency: 'USD', fromAmount: 32000, toAmount: 1000, rate: 0.03125, isFx: true, note: '私人換匯備註',
  }],
};

const allSections = { holdings: true, cash: true, liabilities: true, cashflow: true, trades: true, dividends: true, repayments: true, fxTransfers: true };

describe('交易、股息、還款、換匯', () => {
  it('全隱藏：代稱跨類別一致，金額、日期與備註都移除，比率與匯率留著', () => {
    const out = buildDataExport(snapshot, ledgers, { ...privateOptions, sections: allSections }, 'x') as {
      data: Record<string, Record<string, unknown>[]>;
      overview: Record<string, number>;
    };
    const text = JSON.stringify(out);
    for (const secret of ['trd-secret', 'div-secret', 'rep-secret', 'fx-secret', '台積電', '2330', '0050', '私人銀行', '外幣銀行', '私人交易備註', '私人股息備註', '私人還款備註', '私人換匯備註', '2026-09-10']) {
      expect(text).not.toContain(secret);
    }
    const holdingLabel = out.data.holdings[0].label;
    expect(out.data.trades[0]).toMatchObject({ label: holdingLabel, side: 'sell', month: '2026-09', realizedPercent: 23.48 });
    expect(out.data.trades[0]).not.toHaveProperty('net');
    expect(out.data.dividends[0]).toMatchObject({ label: holdingLabel });
    expect(out.data.dividends[0]).not.toHaveProperty('amount');
    // 現金那家銀行在還款、換匯裡是同一個代稱
    const bank = (out.data.cash[0] as { institution: string }).institution;
    expect(out.data.repayments[0]).toMatchObject({ liability: bank, account: bank });
    expect(out.data.fxTransfers[0]).toMatchObject({ kind: 'fx', fromInstitution: bank, rate: 0.03125 });
    expect(out.data.fxTransfers[0]).not.toHaveProperty('fromAmount');
    expect(out.overview).toMatchObject({ tradesCount: 2, dividendsCount: 1, repaymentsCount: 1, fxTransfersCount: 1 });
  });

  it('不隱藏：交易新的在前、帶金額；沒勾的類別不出現', () => {
    const out = buildDataExport(snapshot, ledgers, {
      sections: { ...allSections, dividends: false },
      privacy: { hideInstitutions: false, hideSecurities: false, hideAmounts: false, monthOnly: false, hideDescriptions: false },
    }, 'x') as { data: Record<string, Record<string, unknown>[]> };
    expect(out.data.trades.map((t) => t.date)).toEqual(['2026-09-10', '2025-01-02']);
    expect(out.data.trades[0]).toMatchObject({ symbol: '2330', net: 3087, costBasis: 2500, realized: 587, note: '私人交易備註' });
    expect(out.data.trades[1]).not.toHaveProperty('realized');
    expect(out.data.repayments[0]).toMatchObject({ amount: 500, interest: 50, principal: 450 });
    expect(out.data).not.toHaveProperty('dividends');
  });
});

describe('CSV', () => {
  it('中文欄名、代碼值換中文、BOM 與 CRLF、需要時加引號', () => {
    const csv = toCsv([{ date: '2026-09-10', side: 'sell', note: '有,逗號與"引號"', active: true }, { date: '2026-09-11', extra: 1 }]);
    expect(csv.startsWith(String.fromCharCode(0xfeff))).toBe(true);
    const lines = csv.slice(1).split('\r\n');
    expect(lines[0]).toBe('日期,買賣,備註,啟用中,extra');
    expect(lines[1]).toBe('2026-09-10,賣出,"有,逗號與""引號""",是,');
    expect(lines[2]).toBe('2026-09-11,,,,1');
  });

  it('每類一個檔；持股的批次另外一個檔；隱私設定沿用', () => {
    const out = buildDataExport(snapshot, ledgers, { ...privateOptions, sections: allSections }, '2026-09-24T00:00:00.000Z');
    const files = exportCsvFiles(out);
    expect(files.map((f) => f.name)).toEqual([
      'summary.csv', 'holdings.csv', 'holding_lots.csv', 'cash.csv', 'liabilities.csv', 'trades.csv',
      'dividends.csv', 'repayments.csv', 'fx_transfers.csv', 'cashflow.csv', 'recurring_incomes.csv',
      'recurring_expenses.csv',
    ]);
    expect(files.find((f) => f.name === 'summary.csv')!.content).toContain('固定收入項目數,1');
    expect(files.find((f) => f.name === 'recurring_incomes.csv')!.content).toContain('分類,幣別,啟用中');
    const all = files.map((f) => f.content).join('\n');
    expect(all).not.toContain('台積電');
    expect(all).not.toContain('私人銀行');
    expect(files.find((f) => f.name === 'holding_lots.csv')!.content).toContain('持股 1');
    expect(files.find((f) => f.name === 'summary.csv')!.content).toContain('交易筆數,2');
  });
});

describe('zip', () => {
  it('CRC32 對得上標準值；檔頭與中央目錄指向同一份內容', () => {
    expect(crc32(new TextEncoder().encode('123456789'))).toBe(0xcbf43926);
    const zip = createZip([{ name: 'a.csv', content: 'hello' }, { name: 'b.csv', content: '世界' }], new Date(2026, 8, 24, 10, 30, 0));
    const view = new DataView(zip.buffer);
    expect(view.getUint32(0, true)).toBe(0x04034b50);
    const end = zip.length - 22;
    expect(view.getUint32(end, true)).toBe(0x06054b50);
    expect(view.getUint16(end + 10, true)).toBe(2);
    const centralAt = view.getUint32(end + 16, true);
    expect(view.getUint32(centralAt, true)).toBe(0x02014b50);
    expect(view.getUint32(centralAt + 16, true)).toBe(crc32(new TextEncoder().encode('hello')));
  });
});

describe('匯出檔名', () => {
  it('用本地日期：台北凌晨 00:30 匯出的是當天，不是 UTC 的前一天', () => {
    expect(exportFileName(new Date(2026, 9, 1, 0, 30))).toBe('mywallet-data-export-2026-10-01.json');
    expect(exportFileName(new Date(2026, 9, 1, 0, 30), 'zip')).toBe('mywallet-data-export-2026-10-01.zip');
  });
});
