import type { Expense, ExpenseOccurrence, IncomeOccurrence, RecurringExpense, Snapshot } from './types';
import { isoDate } from './selectors/dates';

export interface ExportSections {
  holdings: boolean;
  cash: boolean;
  liabilities: boolean;
  cashflow: boolean;
}

export interface CashflowExportData {
  incomes: IncomeOccurrence[];
  expenses: Expense[];
  recurringExpenseRules: RecurringExpense[];
  recurringExpenseOccurrences: ExpenseOccurrence[];
}

export interface ExportPrivacy {
  hideInstitutions: boolean;
  hideSecurities: boolean;
  hideAmounts: boolean;
  monthOnly: boolean;
  hideDescriptions: boolean;
}

export interface ExportOptions {
  sections: ExportSections;
  privacy: ExportPrivacy;
}

export const DEFAULT_EXPORT_OPTIONS: ExportOptions = {
  sections: { holdings: true, cash: true, liabilities: true, cashflow: true },
  privacy: {
    hideInstitutions: true,
    hideSecurities: false,
    hideAmounts: false,
    monthOnly: false,
    hideDescriptions: true,
  },
};

const rounded = (value: number, digits = 2): number => {
  const scale = 10 ** digits;
  return Math.round(value * scale) / scale;
};

const percentOf = (value: number, total: number): number =>
  total > 0 ? rounded((value / total) * 100) : 0;

function anonymizer(label: string) {
  const aliases = new Map<string, string>();
  return (value: string): string => {
    const key = value.trim() || '未指定';
    const known = aliases.get(key);
    if (known) return known;
    const alias = `${label} ${aliases.size + 1}`;
    aliases.set(key, alias);
    return alias;
  };
}

/**
 * 建立只供分享的資料副本。永遠不輸出內部 id、連線狀態、憑證或版本資訊。
 * 隱私選項是在產生物件時就移除欄位，不是只在畫面上遮字。
 */
export function buildDataExport(
  snapshot: Snapshot,
  cashflow: CashflowExportData,
  options: ExportOptions,
  generatedAt = new Date().toISOString(),
): Record<string, unknown> {
  const { sections, privacy } = options;
  const institutionName = anonymizer('金融機構');
  const securityName = anonymizer('持股');
  const totalAssets = snapshot.totals.total;
  const data: Record<string, unknown> = {};

  if (sections.holdings) {
    data.holdings = snapshot.stocks.map((stock) => {
      const lots = stock.lots.map((lot) => ({
        ...(!privacy.hideAmounts ? { shares: lot.shares, averageCost: rounded(lot.cost) } : {}),
        ...(lot.broker
          ? { broker: privacy.hideInstitutions ? institutionName(lot.broker) : lot.broker }
          : {}),
        ...(!privacy.hideDescriptions && lot.note ? { note: lot.note } : {}),
      }));
      return {
        ...(privacy.hideSecurities
          ? { label: securityName(stock.symbol || stock.name) }
          : { symbol: stock.symbol, name: stock.name, market: stock.market }),
        allocationPercentOfAssets: percentOf(stock.marketValue, totalAssets),
        unrealizedPercent: rounded(stock.unrealizedPct),
        totalReturnPercent: rounded(stock.totalPlPct),
        ...(!privacy.hideAmounts
          ? {
              shares: stock.shares,
              averageCost: rounded(stock.avgCost),
              currentPrice: rounded(stock.price),
              costValue: rounded(stock.costValue),
              marketValue: rounded(stock.marketValue),
              dividendsReceived: rounded(stock.dividends),
              unrealizedProfitLoss: rounded(stock.unrealized),
              totalProfitLoss: rounded(stock.totalPl),
            }
          : {}),
        ...(lots.some((lot) => Object.keys(lot).length > 0) ? { lots } : {}),
      };
    });
  }

  if (sections.cash) {
    data.cash = snapshot.cash.map((row) => ({
      institution: privacy.hideInstitutions ? institutionName(row.institution) : row.institution,
      currency: row.currency,
      allocationPercentOfAssets: percentOf(row.twdValue, totalAssets),
      ...(!privacy.hideAmounts ? { amount: rounded(row.amount), twdValue: rounded(row.twdValue) } : {}),
      ...(!privacy.hideDescriptions && row.note ? { note: row.note } : {}),
    }));
  }

  if (sections.liabilities) {
    data.liabilities = snapshot.liabilities.map((row) => ({
      kind: row.kind,
      institution: privacy.hideInstitutions ? institutionName(row.institution) : row.institution,
      currency: row.currency,
      annualRatePercent: rounded(row.rate, 4),
      remainingMonths: row.termMonths,
      liabilityPercentOfAssets: percentOf(row.twdValue, totalAssets),
      ...(!privacy.hideAmounts
        ? { balance: rounded(row.balance), monthlyPayment: rounded(row.monthlyPayment), twdValue: rounded(row.twdValue) }
        : {}),
      ...(!privacy.monthOnly && row.dueDay > 0 ? { dueDay: row.dueDay } : {}),
      ...(!privacy.hideDescriptions && row.note ? { note: row.note } : {}),
    }));
  }

  const incomeCount = cashflow.incomes.length;
  const recurringExpenseCount = cashflow.recurringExpenseRules.length;
  const expenseCount = cashflow.expenses.length + cashflow.recurringExpenseOccurrences.length;

  if (sections.cashflow) {
    data.recurringExpenses = cashflow.recurringExpenseRules.map((row) => ({
      category: row.category,
      currency: row.currency,
      active: row.active,
      startMonth: row.startMonth,
      ...(row.endMonth ? { endMonth: row.endMonth } : { openEnded: true }),
      ...(!privacy.monthOnly ? { dayOfMonth: row.dayOfMonth } : {}),
      ...(!privacy.hideAmounts ? { expectedAmount: rounded(row.expectedAmount) } : {}),
      ...(!privacy.hideDescriptions
        ? {
            name: row.name,
            ...(row.merchant ? { merchant: row.merchant } : {}),
            ...(row.note ? { note: row.note } : {}),
          }
        : {}),
    }));

    const rows = [
      ...cashflow.incomes.map((row) => {
        const date = row.receivedDate || `${row.period}-01`;
        return {
          date,
          ts: row.ts,
          value: {
            kind: 'income',
            source: 'recurring-income',
            status: row.status,
            ...(privacy.monthOnly ? { month: date.slice(0, 7) } : { date }),
            category: row.category,
            currency: row.currency,
            ...(!privacy.hideAmounts && row.status === 'received' ? { amount: rounded(row.amount) } : {}),
            ...(!privacy.hideDescriptions
              ? { title: row.sourceName, ...(row.note ? { note: row.note } : {}) }
              : {}),
          },
        };
      }),
      ...cashflow.expenses.map((row) => ({
        date: row.date,
        ts: row.ts,
        value: {
          kind: 'expense',
          source: 'manual-expense',
          status: 'paid',
          ...(privacy.monthOnly ? { month: row.date.slice(0, 7) } : { date: row.date }),
          category: row.category,
          currency: row.currency,
          ...(!privacy.hideAmounts ? { amount: rounded(row.amount) } : {}),
          ...(!privacy.hideDescriptions
            ? { title: row.title, ...(row.merchant ? { merchant: row.merchant } : {}), ...(row.note ? { note: row.note } : {}) }
            : {}),
        },
      })),
      ...cashflow.recurringExpenseOccurrences.map((row) => {
        const date = row.paidDate || `${row.period}-01`;
        return {
          date,
          ts: row.ts,
          value: {
            kind: 'expense',
            source: 'recurring-expense',
            status: row.status,
            ...(privacy.monthOnly ? { month: date.slice(0, 7) } : { date }),
            category: row.category,
            currency: row.currency,
            ...(!privacy.hideAmounts && row.status === 'paid' ? { amount: rounded(row.amount) } : {}),
            ...(!privacy.hideDescriptions
              ? {
                  title: row.itemName,
                  ...(row.merchant ? { merchant: row.merchant } : {}),
                  ...(row.note ? { note: row.note } : {}),
                }
              : {}),
          },
        };
      }),
    ];
    data.cashflow = rows
      .sort((left, right) => right.date.localeCompare(left.date) || right.ts - left.ts)
      .map((row) => row.value);
  }

  return {
    exportType: 'mywallet-data-export',
    schemaVersion: 3,
    generatedAt,
    language: 'zh-TW',
    valuationCurrency: 'TWD',
    privacy: { ...privacy },
    overview: {
      ...(sections.holdings ? { holdingsCount: snapshot.stocks.length } : {}),
      ...(sections.cash ? { cashAccountsCount: snapshot.cash.length } : {}),
      ...(sections.liabilities ? { liabilitiesCount: snapshot.liabilities.length } : {}),
      ...(sections.cashflow
        ? {
            cashflowEntriesCount: incomeCount + expenseCount,
            incomeEntriesCount: incomeCount,
            expenseEntriesCount: expenseCount,
            recurringExpensesCount: recurringExpenseCount,
          }
        : {}),
      ...(!privacy.hideAmounts
        ? {
            ...(sections.holdings || sections.cash ? { totalAssetsTwd: rounded(snapshot.totals.total) } : {}),
            ...(sections.liabilities
              ? { totalLiabilitiesTwd: rounded(snapshot.totals.liabilities), netWorthTwd: rounded(snapshot.totals.netWorth) }
              : {}),
          }
        : {}),
    },
    data,
  };
}

export function serializeDataExport(value: Record<string, unknown>): string {
  return JSON.stringify(value, null, 2);
}

/**
 * 匯出檔的檔名，日期是**本地**的日曆日（台北）。`toISOString()` 是 UTC ——
 * 凌晨 0–8 點匯出的檔名會寫成前一天。
 */
export const exportFileName = (now: Date): string => `mywallet-data-export-${isoDate(now)}.json`;
