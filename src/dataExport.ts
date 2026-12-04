import type {
  Dividend,
  Expense,
  ExpenseOccurrence,
  FxTransfer,
  IncomeOccurrence,
  RecurringExpense,
  RecurringIncome,
  Repayment,
  Snapshot,
  Trade,
} from './types';
import { isoDate } from './selectors/dates';

export interface ExportSections {
  holdings: boolean;
  cash: boolean;
  liabilities: boolean;
  cashflow: boolean;
  trades: boolean;
  dividends: boolean;
  repayments: boolean;
  fxTransfers: boolean;
}

export interface CashflowExportData {
  incomes: IncomeOccurrence[];
  recurringIncomeRules: RecurringIncome[];
  expenses: Expense[];
  recurringExpenseRules: RecurringExpense[];
  recurringExpenseOccurrences: ExpenseOccurrence[];
}

/** 匯出要用到的流水帳。四本新帳可省略（= 空），舊呼叫端與測試不必跟著改 */
export interface ExportLedgers extends CashflowExportData {
  trades?: Trade[];
  dividends?: Dividend[];
  repayments?: Repayment[];
  fxTransfers?: FxTransfer[];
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

export type ExportFormat = 'json' | 'csv';

export const DEFAULT_EXPORT_OPTIONS: ExportOptions = {
  sections: {
    holdings: true,
    cash: true,
    liabilities: true,
    cashflow: true,
    trades: true,
    dividends: true,
    repayments: true,
    fxTransfers: true,
  },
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

/** 新的在前；同一天依記錄時間 */
const newestFirst = <T extends { date: string; ts: number }>(rows: readonly T[]): T[] =>
  [...rows].sort((a, b) => b.date.localeCompare(a.date) || b.ts - a.ts);

/**
 * 建立只供分享的資料副本。永遠不輸出內部 id、連線狀態、憑證或版本資訊。
 * 隱私選項是在產生物件時就移除欄位，不是只在畫面上遮字。
 *
 * 代稱（「持股 1」「金融機構 1」）在整份匯出裡共用：持股與交易紀錄裡的同一檔、
 * 現金與換匯裡的同一家，拿到的是同一個代稱，匯出之後仍對得起來。
 */
export function buildDataExport(
  snapshot: Snapshot,
  ledgers: ExportLedgers,
  options: ExportOptions,
  generatedAt = new Date().toISOString(),
): Record<string, unknown> {
  const { sections, privacy } = options;
  const institutionName = anonymizer('金融機構');
  const securityName = anonymizer('持股');
  const institution = (value: string) => (privacy.hideInstitutions ? institutionName(value) : value);
  const security = (symbol: string, name: string) =>
    privacy.hideSecurities ? { label: securityName(symbol || name) } : { symbol, name };
  const when = (date: string) => (privacy.monthOnly ? { month: date.slice(0, 7) } : { date });
  const noteOf = (note: string) => (!privacy.hideDescriptions && note ? { note } : {});
  const totalAssets = snapshot.totals.total;
  const trades = ledgers.trades ?? [];
  const dividends = ledgers.dividends ?? [];
  const repayments = ledgers.repayments ?? [];
  const fxTransfers = ledgers.fxTransfers ?? [];
  const data: Record<string, unknown> = {};

  if (sections.holdings) {
    data.holdings = snapshot.stocks.map((stock) => {
      const lots = stock.lots.map((lot) => ({
        ...(!privacy.hideAmounts ? { shares: lot.shares, averageCost: rounded(lot.cost) } : {}),
        ...(lot.broker ? { broker: institution(lot.broker) } : {}),
        ...noteOf(lot.note ?? ''),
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
        // 隱藏金額後什麼都不剩的批次整筆拿掉（不輸出空的 {}，看起來像壞掉）
        ...(lots.some((lot) => Object.keys(lot).length > 0)
          ? { lots: lots.filter((lot) => Object.keys(lot).length > 0) }
          : {}),
      };
    });
  }

  if (sections.cash) {
    data.cash = snapshot.cash.map((row) => ({
      institution: institution(row.institution),
      currency: row.currency,
      allocationPercentOfAssets: percentOf(row.twdValue, totalAssets),
      ...(!privacy.hideAmounts ? { amount: rounded(row.amount), twdValue: rounded(row.twdValue) } : {}),
      ...noteOf(row.note),
    }));
  }

  if (sections.liabilities) {
    data.liabilities = snapshot.liabilities.map((row) => ({
      kind: row.kind,
      institution: institution(row.institution),
      currency: row.currency,
      annualRatePercent: rounded(row.rate, 4),
      remainingMonths: row.termMonths,
      liabilityPercentOfAssets: percentOf(row.twdValue, totalAssets),
      ...(!privacy.hideAmounts
        ? { balance: rounded(row.balance), monthlyPayment: rounded(row.monthlyPayment), twdValue: rounded(row.twdValue) }
        : {}),
      ...(!privacy.monthOnly && row.dueDay > 0 ? { dueDay: row.dueDay } : {}),
      ...noteOf(row.note),
    }));
  }

  const manualIncomeCount = ledgers.expenses.filter((row) => row.kind === 'income').length;
  const incomeCount = ledgers.incomes.length + manualIncomeCount;
  const recurringIncomeCount = ledgers.recurringIncomeRules.length;
  const recurringExpenseCount = ledgers.recurringExpenseRules.length;
  const expenseCount =
    ledgers.expenses.length - manualIncomeCount + ledgers.recurringExpenseOccurrences.length;

  if (sections.cashflow) {
    data.recurringIncomes = ledgers.recurringIncomeRules.map((row) => ({
      category: row.category,
      currency: row.currency,
      active: row.active,
      startMonth: row.startMonth,
      ...(row.endMonth ? { endMonth: row.endMonth } : { openEnded: true }),
      ...(!privacy.monthOnly ? { dayOfMonth: row.dayOfMonth } : {}),
      ...(!privacy.hideAmounts ? { expectedAmount: rounded(row.expectedAmount) } : {}),
      ...(!privacy.hideDescriptions ? { name: row.name, ...(row.note ? { note: row.note } : {}) } : {}),
    }));

    data.recurringExpenses = ledgers.recurringExpenseRules.map((row) => ({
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
      ...ledgers.incomes.map((row) => {
        const date = row.receivedDate || `${row.period}-01`;
        return {
          date,
          ts: row.ts,
          value: {
            kind: 'income',
            source: 'recurring-income',
            status: row.status,
            ...when(date),
            category: row.category,
            currency: row.currency,
            ...(!privacy.hideAmounts && row.status === 'received' ? { amount: rounded(row.amount) } : {}),
            ...(!privacy.hideDescriptions
              ? { title: row.sourceName, ...(row.note ? { note: row.note } : {}) }
              : {}),
          },
        };
      }),
      ...ledgers.expenses.map((row) => ({
        date: row.date,
        ts: row.ts,
        value: {
          kind: row.kind === 'income' ? 'income' : 'expense',
          source: row.kind === 'income' ? 'manual-income' : 'manual-expense',
          status: row.kind === 'income' ? 'received' : 'paid',
          ...when(row.date),
          category: row.category,
          currency: row.currency,
          ...(!privacy.hideAmounts ? { amount: rounded(row.amount) } : {}),
          ...(!privacy.hideDescriptions
            ? { title: row.title, ...(row.merchant ? { merchant: row.merchant } : {}), ...(row.note ? { note: row.note } : {}) }
            : {}),
        },
      })),
      ...ledgers.recurringExpenseOccurrences.map((row) => {
        const date = row.paidDate || `${row.period}-01`;
        return {
          date,
          ts: row.ts,
          value: {
            kind: 'expense',
            source: 'recurring-expense',
            status: row.status,
            ...when(date),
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
    data.cashflow = newestFirst(rows).map((row) => row.value);
  }

  if (sections.trades) {
    data.trades = newestFirst(trades).map((t) => ({
      ...when(t.date),
      side: t.side,
      ...security(t.symbol, t.name),
      ...(t.broker ? { broker: institution(t.broker) } : {}),
      // 報酬率不洩漏金額，隱藏金額時也留著（跟持股的 unrealizedPercent 一樣）
      ...(t.realized != null && t.costBasis ? { realizedPercent: rounded((t.realized / t.costBasis) * 100) } : {}),
      ...(!privacy.hideAmounts
        ? {
            shares: t.shares,
            price: rounded(t.price, 4),
            amount: rounded(t.amount),
            fee: rounded(t.fee),
            tax: rounded(t.tax),
            net: rounded(t.net),
            ...(t.costBasis != null ? { costBasis: rounded(t.costBasis) } : {}),
            ...(t.realized != null ? { realized: rounded(t.realized) } : {}),
          }
        : {}),
      ...noteOf(t.note),
    }));
  }

  if (sections.dividends) {
    data.dividends = newestFirst(dividends).map((d) => ({
      ...when(d.date),
      ...security(d.symbol, d.name),
      ...(d.cashInstitution ? { account: institution(d.cashInstitution) } : {}),
      ...(!privacy.hideAmounts ? { amount: rounded(d.amount) } : {}),
      ...noteOf(d.note),
    }));
  }

  if (sections.repayments) {
    data.repayments = newestFirst(repayments).map((r) => ({
      ...when(r.date),
      liability: institution(r.liabilityName),
      ...(r.cashInstitution ? { account: institution(r.cashInstitution) } : {}),
      currency: r.currency,
      ...(!privacy.hideAmounts
        ? { amount: rounded(r.amount), interest: rounded(r.interest), principal: rounded(r.principal) }
        : {}),
      ...noteOf(r.note),
    }));
  }

  if (sections.fxTransfers) {
    data.fxTransfers = newestFirst(fxTransfers).map((f) => ({
      ...when(f.date),
      kind: f.isFx ? 'fx' : 'transfer',
      fromInstitution: institution(f.fromInstitution),
      toInstitution: institution(f.toInstitution),
      fromCurrency: f.fromCurrency,
      toCurrency: f.toCurrency,
      // 匯率不透露金額，隱藏金額時也留著
      ...(f.isFx ? { rate: rounded(f.rate, 6) } : {}),
      ...(!privacy.hideAmounts ? { fromAmount: rounded(f.fromAmount), toAmount: rounded(f.toAmount) } : {}),
      ...noteOf(f.note),
    }));
  }

  return {
    exportType: 'mywallet-data-export',
    schemaVersion: 5,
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
            recurringIncomesCount: recurringIncomeCount,
            recurringExpensesCount: recurringExpenseCount,
          }
        : {}),
      ...(sections.trades ? { tradesCount: trades.length } : {}),
      ...(sections.dividends ? { dividendsCount: dividends.length } : {}),
      ...(sections.repayments ? { repaymentsCount: repayments.length } : {}),
      ...(sections.fxTransfers ? { fxTransfersCount: fxTransfers.length } : {}),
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

// ---------------------------------------------------------------------------
// CSV：每一類資料一個檔，欄名用中文。資料來自 buildDataExport 的結果 ——
// 隱私選項已經套過了，這裡只換形狀，不會多帶出任何欄位。
// ---------------------------------------------------------------------------

/** 資料類別 → 檔名（zip 裡的名稱，排序即檔案順序） */
const CSV_FILES: readonly (readonly [key: string, file: string])[] = [
  ['holdings', 'holdings.csv'],
  ['cash', 'cash.csv'],
  ['liabilities', 'liabilities.csv'],
  ['trades', 'trades.csv'],
  ['dividends', 'dividends.csv'],
  ['repayments', 'repayments.csv'],
  ['fxTransfers', 'fx_transfers.csv'],
  ['cashflow', 'cashflow.csv'],
  ['recurringIncomes', 'recurring_incomes.csv'],
  ['recurringExpenses', 'recurring_expenses.csv'],
];

const HEADERS: Record<string, string> = {
  label: '代稱',
  symbol: '代碼',
  name: '名稱',
  market: '市場',
  holding: '持股',
  allocationPercentOfAssets: '佔總資產 %',
  liabilityPercentOfAssets: '佔總資產 %',
  unrealizedPercent: '未實現報酬 %',
  totalReturnPercent: '含息總報酬 %',
  realizedPercent: '已實現報酬 %',
  shares: '股數',
  averageCost: '平均成本',
  currentPrice: '現價',
  costValue: '成本',
  marketValue: '市值',
  dividendsReceived: '已領股利',
  unrealizedProfitLoss: '未實現損益',
  totalProfitLoss: '含息總損益',
  broker: '券商',
  institution: '機構',
  account: '帳戶',
  liability: '負債',
  currency: '幣別',
  amount: '金額',
  twdValue: '台幣價值',
  kind: '類型',
  annualRatePercent: '年利率 %',
  remainingMonths: '剩餘期數',
  balance: '餘額',
  monthlyPayment: '月付金',
  dueDay: '繳款日',
  date: '日期',
  month: '月份',
  side: '買賣',
  price: '成交價',
  fee: '手續費',
  tax: '交易稅',
  net: '實收付',
  costBasis: '賣出成本',
  realized: '已實現損益',
  interest: '利息',
  principal: '本金',
  fromInstitution: '轉出帳戶',
  toInstitution: '轉入帳戶',
  fromCurrency: '轉出幣別',
  toCurrency: '轉入幣別',
  fromAmount: '轉出金額',
  toAmount: '轉入金額',
  rate: '匯率',
  source: '來源',
  status: '狀態',
  category: '分類',
  title: '項目',
  merchant: '對象',
  active: '啟用中',
  startMonth: '開始月份',
  endMonth: '結束月份',
  openEnded: '沒有結束月份',
  dayOfMonth: '每月幾號',
  expectedAmount: '預估金額',
  note: '備註',
  key: '項目',
  value: '數值',
};

/** 代碼值換成中文（CSV 是給人用試算表看的；JSON 保留代碼給程式讀） */
const VALUES: Record<string, Record<string, string>> = {
  side: { buy: '買進', sell: '賣出' },
  kind: { income: '收入', expense: '支出', loan: '貸款', card: '信用卡', fx: '換匯', transfer: '轉帳' },
  source: {
    'recurring-income': '固定收入',
    'manual-income': '一般收入',
    'manual-expense': '一般支出',
    'recurring-expense': '固定支出',
  },
  status: { received: '已入帳', paid: '已付', pending: '未處理', skipped: '略過' },
};

const OVERVIEW_LABELS: Record<string, string> = {
  holdingsCount: '持股檔數',
  cashAccountsCount: '現金帳戶數',
  liabilitiesCount: '負債筆數',
  cashflowEntriesCount: '收支流水筆數',
  incomeEntriesCount: '收入筆數',
  expenseEntriesCount: '支出筆數',
  recurringIncomesCount: '固定收入項目數',
  recurringExpensesCount: '固定支出項目數',
  tradesCount: '交易筆數',
  dividendsCount: '股息筆數',
  repaymentsCount: '還款筆數',
  fxTransfersCount: '換匯／轉帳筆數',
  totalAssetsTwd: '總資產（台幣）',
  totalLiabilitiesTwd: '總負債（台幣）',
  netWorthTwd: '淨資產（台幣）',
};

function csvCell(key: string, value: unknown): string {
  let text: string;
  if (value == null) text = '';
  else if (typeof value === 'boolean') text = value ? '是' : '否';
  else if (typeof value === 'string') text = VALUES[key]?.[value] ?? value;
  else text = String(value);
  // 字串先中和公式，再處理 CSV 引號；數值（含負數）維持可計算的欄位。
  if (typeof value === 'string' && (/^\s*[=+\-@]/u.test(text) || /^[\t\r\n]/u.test(text))) {
    text = `'${text}`;
  }
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/** UTF-8 BOM。用碼位寫：直接放那個字元在原始碼裡是看不見的 */
const BOM = String.fromCharCode(0xfeff);

/** 物件陣列 → CSV。欄位是所有列的聯集，依第一次出現的順序 */
export function toCsv(rows: readonly Record<string, unknown>[]): string {
  const keys: string[] = [];
  for (const row of rows) for (const k of Object.keys(row)) if (!keys.includes(k)) keys.push(k);
  const lines = [
    keys.map((k) => csvCell('', HEADERS[k] ?? k)).join(','),
    ...rows.map((row) => keys.map((k) => csvCell(k, row[k])).join(',')),
  ];
  // BOM：Excel 沒有它會把 UTF-8 的中文當成 Big5 亂碼；CRLF 是 CSV 的標準換行
  return `${BOM}${lines.join('\r\n')}\r\n`;
}

/**
 * 把 buildDataExport 的結果拆成多個 CSV。持股的批次另外一個檔（一檔股票多批，
 * 塞在同一列放不下）。空的類別也給表頭列不齊的空檔 —— 不給檔的話，看不出是
 * 「沒有資料」還是「沒勾選」。
 */
export function exportCsvFiles(value: Record<string, unknown>): { name: string; content: string }[] {
  const data = (value.data ?? {}) as Record<string, Record<string, unknown>[]>;
  const files: { name: string; content: string }[] = [];

  const overview = (value.overview ?? {}) as Record<string, unknown>;
  files.push({
    name: 'summary.csv',
    content: toCsv([
      { key: '匯出時間', value: value.generatedAt },
      { key: '計價幣別', value: value.valuationCurrency },
      ...Object.entries(overview).map(([k, v]) => ({ key: OVERVIEW_LABELS[k] ?? k, value: v })),
    ]),
  });

  for (const [key, file] of CSV_FILES) {
    const rows = data[key];
    if (!rows) continue;
    if (key === 'holdings') {
      files.push({ name: file, content: toCsv(rows.map(({ lots: _lots, ...rest }) => rest)) });
      const lots = rows.flatMap((stock) =>
        ((stock.lots as Record<string, unknown>[] | undefined) ?? []).map((lot) => ({
          holding: stock.label ?? stock.symbol,
          ...lot,
        })),
      );
      if (lots.length) files.push({ name: 'holding_lots.csv', content: toCsv(lots) });
      continue;
    }
    files.push({ name: file, content: toCsv(rows) });
  }
  return files;
}

/**
 * 匯出檔的檔名，日期是**本地**的日曆日（台北）。`toISOString()` 是 UTC ——
 * 凌晨 0–8 點匯出的檔名會寫成前一天。
 */
export const exportFileName = (now: Date, ext: 'json' | 'zip' = 'json'): string =>
  `mywallet-data-export-${isoDate(now)}.${ext}`;
