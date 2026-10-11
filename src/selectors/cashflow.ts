/**
 * 收支：把四本流水帳（單筆收支、固定收入的處理紀錄、固定支出的處理紀錄、還款）
 * 合成一份列模型，再做月彙總、分類佔比、月增減。純函式。
 *
 * 單筆收支存在同一本 `expenses`：`kind: 'income'` 是賣掉東西這類收入（金額正數），
 * 沒寫 kind 的舊列是消費。
 *
 * 金額慣例：
 * - `amount` 是**原幣**、帶正負號：收入 +、支出與還款 −。
 * - `twd` 是同一筆換成台幣（`snapshot.fx.rates`，1 外幣 = N 台幣），也帶正負號。
 *   查不到匯率的幣別以 1:1 計算 —— 跟後端換算現金的備援一樣，畫面上已經有
 *   「匯率為離線備援值」的橫幅在講這件事。
 * - **略過（skipped）的那一期仍是一列**（流水頁一直都會列出來，標「本期未入帳」），
 *   但 `amount` 是 `null`、`twd` 是 0：它不是「收到 0 元」，是沒有這筆錢。
 *
 * 這裡只加總使用者記下的數字，不重算任何費用或利息。
 */

import type {
  Expense,
  ExpenseOccurrence,
  ExpensesResponse,
  IncomeOccurrence,
  IncomesResponse,
  RecurringExpensesResponse,
  Repayment,
  RepaymentsResponse,
} from '../types';
import { ccyAmount } from '../format';
import type { FlowFilter } from './accounts';
import { shiftMonth } from './dates';

export type { FlowFilter } from './accounts';

export type FlowKind = 'income' | 'expense' | 'repayment';

/**
 * - `received`：固定收入確認收到
 * - `paid`：固定支出確認支付
 * - `skipped`：固定收入／支出略過這一期（沒有金額）
 * - `recorded`：單筆收支、還款 —— 記下來就是發生了，沒有「待確認」這一步
 */
export type FlowStatus = 'received' | 'paid' | 'skipped' | 'recorded';

export interface FlowRow {
  key: string;
  kind: FlowKind;
  /** YYYY-MM-DD。固定收支用實際收付日；略過的那一期沒有日期，用該期 1 號 */
  date: string;
  ts: number;
  title: string;
  category: string;
  /** 商家（消費、固定支出）／負債名稱（還款）；收入沒有對象，是空字串 */
  counterparty: string;
  /** 扣款帳戶：只有還款有（`cashInstitution`）。消費沒有帳戶欄位，使用者記在 `note` */
  account: string;
  note: string;
  currency: string;
  /** 原幣、帶號（收入 +、支出／還款 −）。略過 = null */
  amount: number | null;
  /** 台幣、帶號。略過 = 0 */
  twd: number;
  status: FlowStatus;
  /** 來源物件：畫面要編輯／刪除時用。一列只會有其中一個 */
  expense?: Expense;
  incomeOccurrence?: IncomeOccurrence;
  expenseOccurrence?: ExpenseOccurrence;
  repayment?: Repayment;
}

export interface FlowLedgers {
  expenses: ExpensesResponse | null | undefined;
  incomes: IncomesResponse | null | undefined;
  recurringExpenses: RecurringExpensesResponse | null | undefined;
  repayments: RepaymentsResponse | null | undefined;
}

export type Rates = Readonly<Record<string, number>>;

/** 原幣 → 台幣。TWD／空幣別不換；查不到匯率以 1:1（同後端的備援） */
export function toTwd(amount: number, currency: string, rates: Rates | null | undefined): number {
  const ccy = (currency || 'TWD').toUpperCase();
  if (ccy === 'TWD') return amount;
  const rate = rates?.[ccy] ?? rates?.[currency];
  return amount * (typeof rate === 'number' && Number.isFinite(rate) && rate > 0 ? rate : 1);
}

/** 四本帳都回來了嗎。少一本的月合計會是錯的數字，寧可顯示「—」 */
export const flowReady = (ledgers: FlowLedgers): boolean =>
  Boolean(ledgers.expenses && ledgers.incomes && ledgers.recurringExpenses && ledgers.repayments);

/** 新的在上面；同一天依記錄時間 */
const newestFirst = (a: FlowRow, b: FlowRow): number => b.date.localeCompare(a.date) || b.ts - a.ts;

export function flowRows(ledgers: FlowLedgers, rates: Rates | null | undefined): FlowRow[] {
  const rows: FlowRow[] = [];

  for (const e of ledgers.expenses?.expenses ?? []) {
    const income = e.kind === 'income';
    const amount = income ? Math.abs(e.amount) : -Math.abs(e.amount);
    rows.push({
      key: `expense-${e.id}`,
      kind: income ? 'income' : 'expense',
      date: e.date,
      ts: e.ts,
      title: e.title,
      category: e.category,
      counterparty: e.merchant,
      account: '',
      note: e.note,
      currency: e.currency,
      amount,
      twd: toTwd(amount, e.currency, rates),
      status: 'recorded',
      expense: e,
    });
  }

  for (const o of ledgers.incomes?.occurrences ?? []) {
    const received = o.status === 'received';
    const amount = received ? Math.abs(o.amount) : null;
    rows.push({
      key: `income-${o.id}`,
      kind: 'income',
      date: o.receivedDate || `${o.period}-01`,
      ts: o.ts,
      title: o.sourceName,
      category: o.category,
      counterparty: '',
      account: '',
      note: o.note,
      currency: o.currency,
      amount,
      twd: amount === null ? 0 : toTwd(amount, o.currency, rates),
      status: received ? 'received' : 'skipped',
      incomeOccurrence: o,
    });
  }

  for (const o of ledgers.recurringExpenses?.occurrences ?? []) {
    const paid = o.status === 'paid';
    const amount = paid ? -Math.abs(o.amount) : null;
    rows.push({
      key: `recurring-expense-${o.id}`,
      kind: 'expense',
      date: o.paidDate || `${o.period}-01`,
      ts: o.ts,
      title: o.itemName,
      category: o.category,
      counterparty: o.merchant,
      account: '',
      note: o.note,
      currency: o.currency,
      amount,
      twd: amount === null ? 0 : toTwd(amount, o.currency, rates),
      status: paid ? 'paid' : 'skipped',
      expenseOccurrence: o,
    });
  }

  for (const r of ledgers.repayments?.repayments ?? []) {
    const amount = -Math.abs(r.amount);
    rows.push({
      key: `repayment-${r.id}`,
      kind: 'repayment',
      date: r.date,
      ts: r.ts,
      title: `${r.liabilityName}還款`,
      category: '還款',
      counterparty: r.liabilityName,
      account: r.cashInstitution,
      note: r.note,
      currency: r.currency,
      amount,
      twd: toTwd(amount, r.currency, rates),
      status: 'recorded',
      repayment: r,
    });
  }

  return rows.sort(newestFirst);
}

const inMonth = (row: FlowRow, month: string): boolean => row.date.startsWith(`${month}-`);

export interface MonthFlow {
  /** 收入（台幣，正數） */
  income: number;
  /** 支出：單筆消費 ＋ 固定支出（台幣，正數） */
  expense: number;
  /** 還款（台幣，正數） */
  repayment: number;
  /** 淨流入 = income − expense − repayment（帶號） */
  net: number;
  /** 這個月的列數，**含略過的那幾期** —— 跟流水清單列出來的筆數一致 */
  count: number;
  /** 其中略過幾期（不進任何合計） */
  skipped: number;
}

/** 某個月（YYYY-MM，依實際收付日）的收支合計 */
export function monthFlow(rows: readonly FlowRow[], month: string): MonthFlow {
  let income = 0;
  let expense = 0;
  let repayment = 0;
  let count = 0;
  let skipped = 0;
  for (const row of rows) {
    if (!inMonth(row, month)) continue;
    count += 1;
    if (row.status === 'skipped') {
      skipped += 1;
      continue;
    }
    if (row.kind === 'income') income += row.twd;
    else if (row.kind === 'expense') expense -= row.twd;
    else repayment -= row.twd;
  }
  return { income, expense, repayment, net: income - expense - repayment, count, skipped };
}

export interface CategoryShare {
  category: string;
  /** 台幣，正數 */
  amount: number;
  /** 0..1，佔這個月支出合計 */
  share: number;
}

const UNCATEGORIZED = '未分類';

/**
 * 某個月的支出分類佔比，大到小。只算**支出**（單筆消費 ＋ 固定支出）——
 * 還款是減少負債、不是花掉的錢，收入更不是。
 */
export function categoryShares(rows: readonly FlowRow[], month: string): CategoryShare[] {
  const byCategory = new Map<string, number>();
  for (const row of rows) {
    if (row.kind !== 'expense' || row.status === 'skipped' || !inMonth(row, month)) continue;
    const key = row.category.trim() || UNCATEGORIZED;
    byCategory.set(key, (byCategory.get(key) ?? 0) - row.twd);
  }
  const total = [...byCategory.values()].reduce((a, v) => a + v, 0);
  return [...byCategory.entries()]
    .filter(([, amount]) => amount > 0)
    .map(([category, amount]) => ({ category, amount, share: total > 0 ? amount / total : 0 }))
    .sort((a, b) => b.amount - a.amount || a.category.localeCompare(b.category, 'zh-Hant'));
}

/**
 * 支出比上個月多（+）或少（−）多少台幣：這個月 − 上個月。
 *
 * 上個月**一筆紀錄都沒有**時回 null —— 那是「還沒開始記」，不是「上個月沒花錢」，
 * 拿 0 去比會得出一個假的「多花了整個月」。
 */
export function monthOverMonth(rows: readonly FlowRow[], month: string): number | null {
  const prev = shiftMonth(month, -1);
  if (!rows.some((r) => inMonth(r, prev))) return null;
  return monthFlow(rows, month).expense - monthFlow(rows, prev).expense;
}

/**
 * 流水篩選：依**種類**而不是金額正負 —— 略過的那一期金額是空的，照金額篩
 * 它哪一邊都不會出現。支出 = 消費 ＋ 固定支出 ＋ 還款。
 */
export function filterFlow(rows: readonly FlowRow[], filter: FlowFilter): FlowRow[] {
  if (filter === 'all') return [...rows];
  return rows.filter((r) => (filter === 'in' ? r.kind === 'income' : r.kind !== 'income'));
}

/**
 * 分類色：依名次取，跟設計稿一致（居住 chart-1、生活 次色、餐飲 chart-3、
 * 交通 chart-4、其他 chart-7 灰藍、訂閱 chart-5），再往後輪替。走主題變數，
 * 主題切換時跟著換。
 */
const CATEGORY_COLORS = [
  'var(--chart-1)',
  'var(--accent-2)',
  'var(--chart-3)',
  'var(--chart-4)',
  'var(--chart-7)',
  'var(--chart-5)',
  'var(--chart-6)',
  'var(--chart-8)',
] as const;

export const categoryColor = (rank: number): string =>
  CATEGORY_COLORS[((rank % CATEGORY_COLORS.length) + CATEGORY_COLORS.length) % CATEGORY_COLORS.length]!;

/* ---------- 收支 › 流水（畫面 12）：月份、搜尋、分類篩選、金額文字 ---------- */

/** 某個月（YYYY-MM，依實際收付日）的列，順序不變 */
export const monthRows = (rows: readonly FlowRow[], month: string): FlowRow[] =>
  rows.filter((r) => inMonth(r, month));

/**
 * 流水搜尋：項目、分類、對象、扣款帳戶、備註，略過的那一期也搜得到「略過」
 * （跟舊版流水頁的範圍一樣，不分大小寫）。空白 = 不篩。
 */
export function searchFlow(rows: readonly FlowRow[], q: string): FlowRow[] {
  const needle = q.trim().toLocaleLowerCase('zh-Hant');
  if (!needle) return [...rows];
  return rows.filter((r) =>
    [r.title, r.category, r.counterparty, r.account, r.note, r.status === 'skipped' ? '略過' : '']
      .join(' ')
      .toLocaleLowerCase('zh-Hant')
      .includes(needle),
  );
}

/**
 * 只看某個支出分類（點「分類佔比」的一列）。分類佔比只算支出，所以這裡也
 * 只留支出 —— 同名的收入分類（例如都叫「其他」）不會混進來。null = 不篩。
 * 空分類跟 {@link categoryShares} 一樣歸「未分類」。
 */
export function filterCategory(rows: readonly FlowRow[], category: string | null): FlowRow[] {
  if (category === null) return [...rows];
  return rows.filter((r) => r.kind === 'expense' && (r.category.trim() || UNCATEGORIZED) === category);
}

/**
 * 月份切換的範圍：最早有紀錄的月 ～ max(本月, 最晚有紀錄的月)。
 * 沒有紀錄時兩端都是本月（‹ › 都不能按）。收支流水與帳戶的現金異動共用。
 */
export function monthBounds(rows: readonly { date: string }[], current: string): { min: string; max: string } {
  let min = current;
  let max = current;
  for (const r of rows) {
    const m = r.date.slice(0, 7);
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(m)) continue;
    if (m < min) min = m;
    if (m > max) max = m;
  }
  return { min, max };
}

/**
 * 「9 月」／「2026 年 9 月」。`withYear`：true = 一律帶年；傳一個 YYYY-MM（畫面上的
 * 「本月」）= 跟它不同年時才帶年（月份步進翻到去年時要看得出來是去年）。
 */
export function monthLabel(month: string, withYear: boolean | string = false): string {
  const m = `${Number(month.slice(5, 7))} 月`;
  const year = typeof withYear === 'string' ? month.slice(0, 4) !== withYear.slice(0, 4) : withYear;
  return year ? `${month.slice(0, 4)} 年 ${m}` : m;
}

/**
 * 帶號（U+2212）的原幣金額：台幣整數（`−18,000`）；外幣兩位小數加幣別
 * （`USD −12.50`）—— 不寫幣別的話 12.50 會被當成台幣。
 */
export const ccySigned = (amount: number, currency: string): string =>
  ccyAmount(amount, currency, { signed: true });

/** 流水一列的金額文字。略過的那一期沒有金額（不是 0 元） */
export const flowAmountText = (row: FlowRow): string =>
  row.amount === null ? '略過' : ccySigned(row.amount, row.currency);
