/**
 * 固定收支：下一期什麼時候、每月固定淨額、以及從負債推出來的「還款」列。純函式。
 *
 * 到期規則照後端 `income_logic.due_items` / `recurring_expense_logic.due_items`
 * （兩支是同一套）：
 * - 期別從 `startMonth` 起逐月走，`endMonth` 有值就停在那個月；
 * - 停用（`active=false`）而且沒有 `endMonth` 的舊資料不再產生任何一期；
 *   停用時 adapter 會把 `endMonth` 鎖在停用當月，那之前沒處理的仍算數；
 * - 一期「處理過」= 有那期的紀錄（收到／支付或略過都算）；
 * - 預定日 = 該月的 `dayOfMonth`，超過月底就夾到月底（31 日 → 2 月 28／29 日）。
 *
 * 後端只列到**這個月**為止（它回答的是「現在有哪些要確認」）；這裡往後延伸，
 * 回答「下一次是哪天」—— 這個月處理完了，下一次就是下個月。
 */

import type {
  ExpenseOccurrence,
  IncomeDueItem,
  IncomeOccurrence,
  Liability,
  RecurringExpense,
  RecurringExpenseDueItem,
  RecurringIncome,
  Snapshot,
} from '../types';
import { toTwd, type Rates } from './cashflow';
import { isoDate, shiftMonth } from './dates';

export type RecurringRule = Pick<
  RecurringIncome | RecurringExpense,
  'id' | 'active' | 'startMonth' | 'endMonth' | 'dayOfMonth'
>;

type Occurrence =
  | Pick<IncomeOccurrence, 'recurringIncomeId' | 'period'>
  | Pick<ExpenseOccurrence, 'recurringExpenseId' | 'period'>;

export type DueState = 'upcoming' | 'due' | 'overdue';

export interface DueSlot {
  /** YYYY-MM */
  period: string;
  /** YYYY-MM-DD */
  dueDate: string;
  state: DueState;
}

const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;

const lastDayOf = (y: number, m: number): number => new Date(y, m, 0).getDate();

/** 某一期（YYYY-MM）的預定日：`dayOfMonth` 夾在 1 與月底之間 */
export function periodDueDate(period: string, dayOfMonth: number): string {
  const y = Number(period.slice(0, 4));
  const m = Number(period.slice(5, 7));
  const day = Math.min(Math.max(1, Math.trunc(dayOfMonth) || 1), lastDayOf(y, m));
  return isoDate(new Date(y, m - 1, day));
}

const asIso = (today: string | Date): string => (typeof today === 'string' ? today.slice(0, 10) : isoDate(today));

const ruleIdOf = (o: Occurrence): string =>
  'recurringIncomeId' in o ? o.recurringIncomeId : o.recurringExpenseId;

/** 往後找的上限（100 年）。處理紀錄是有限的，正常幾步就會停 */
const MAX_PERIODS = 1200;

/**
 * 下一個**還沒處理**的期別與預定日。可能是已經過了的那一期（逾期沒確認）。
 * 規則已經結束、或每一期都處理完了 → null。
 */
export function nextDue(
  rule: RecurringRule,
  occurrences: readonly Occurrence[],
  today: string | Date,
): DueSlot | null {
  if (!rule.active && !rule.endMonth) return null;
  if (!MONTH_RE.test(rule.startMonth)) return null;
  const end = rule.endMonth && MONTH_RE.test(rule.endMonth) ? rule.endMonth : null;
  const handled = new Set(occurrences.filter((o) => ruleIdOf(o) === rule.id).map((o) => o.period));
  const now = asIso(today);

  let period = rule.startMonth;
  for (let i = 0; i < MAX_PERIODS; i++) {
    if (end && period > end) return null;
    if (!handled.has(period)) {
      const dueDate = periodDueDate(period, rule.dayOfMonth || 1);
      const state: DueState = dueDate > now ? 'upcoming' : dueDate === now ? 'due' : 'overdue';
      return { period, dueDate, state };
    }
    period = shiftMonth(period, 1);
  }
  return null;
}

export interface MonthlyFixed {
  /** 啟用中的固定收入，每月預期合計（台幣） */
  income: number;
  /** 啟用中的固定支出，每月預期合計（台幣，正數） */
  expense: number;
  /** income − expense */
  net: number;
}

interface FixedRules {
  incomes: { rules: readonly RecurringIncome[] } | null | undefined;
  recurringExpenses: { rules: readonly RecurringExpense[] } | null | undefined;
}

/**
 * 每月固定淨額：啟用中規則的預期金額合計。**不含負債的月付** —— 那是
 * 還款，設計稿的「固定支出 18,390」也沒有算學貸。
 *
 * 給了 `month`（YYYY-MM）時，只算那個月有效的規則：`endMonth` 已經在那之前、
 * 或 `startMonth` 還在那之後的都不算。
 */
export function monthlyFixed(rules: FixedRules, rates: Rates | null | undefined, month?: string): MonthlyFixed {
  const live = (r: RecurringRule) =>
    r.active && !(month && ((r.endMonth && r.endMonth < month) || (r.startMonth && r.startMonth > month)));
  let income = 0;
  let expense = 0;
  for (const r of rules.incomes?.rules ?? []) {
    if (live(r)) income += toTwd(r.expectedAmount, r.currency, rates);
  }
  for (const r of rules.recurringExpenses?.rules ?? []) {
    if (live(r)) expense += toTwd(r.expectedAmount, r.currency, rates);
  }
  return { income, expense, net: income - expense };
}

/** 最近一個已到（含今天）的繳款日 —— 跟後端 `due_status` 的「本期」同一個定義 */
function currentDueDate(dueDay: number, today: string): string {
  const thisMonth = periodDueDate(today.slice(0, 7), dueDay);
  return thisMonth <= today ? thisMonth : periodDueDate(shiftMonth(today.slice(0, 7), -1), dueDay);
}

/**
 * 負債的下一次繳款日。
 *
 * 後端的 `due.nextDueDate` 就是答案：還款**分配到期別**之後，本期起第一個還沒繳的
 * 那一期（遲繳補的是遲繳那一期，不會把下一期也算成繳了；提前繳的算它自己那一期）。
 * `dueDay = 0` 不追蹤 → null。
 *
 * 舊版後端（雲端 schema < 10）沒有這個欄位，退回以前的推算：本期沒繳（`pending`）
 * → 本期那一天；已經繳了 → 下一期，本期之後才記的還款（`lastRepaidDate` > 本期）
 * 再多跳一期。那套推算會把遲繳的一筆同時算成兩期 —— 只是給舊映像的退路。
 */
export function liabilityNextDue(l: Liability, today: string | Date): string | null {
  const day = Math.trunc(l.dueDay || 0);
  if (day < 1 || day > 31) return null;
  if (l.due?.tracked && l.due.nextDueDate) return l.due.nextDueDate;
  const current = l.due?.tracked && l.due.dueDate ? l.due.dueDate : currentDueDate(day, asIso(today));
  if (l.due?.pending) return current;
  const paidAhead = Boolean(l.due?.tracked && l.due.lastRepaidDate && l.due.lastRepaidDate > current);
  return periodDueDate(shiftMonth(current.slice(0, 7), paidAhead ? 2 : 1), day);
}

export interface LiabilityRepaymentRow {
  id: string;
  name: string;
  currency: string;
  /** −monthlyPayment（原幣） */
  amount: number;
  /** 台幣（負債的 `fxRate`） */
  twd: number;
  dayOfMonth: number;
  /** 下一次繳款日 YYYY-MM-DD */
  next: string;
  liability: Liability;
}

/**
 * 固定收支表裡唯讀的「還款」列：有繳款日、有月付金、還沒還完的負債。
 * 這些不是規則，改要去負債頁；這裡只是讓每月固定的錢一次看得到。
 */
export function liabilityRows(snap: Snapshot | null, today: string | Date = new Date()): LiabilityRepaymentRow[] {
  const out: LiabilityRepaymentRow[] = [];
  for (const l of snap?.liabilities ?? []) {
    if (!(l.dueDay > 0 && l.monthlyPayment > 0 && l.balance > 0)) continue;
    const next = liabilityNextDue(l, today);
    if (!next) continue;
    out.push({
      id: l.id,
      name: l.institution,
      currency: l.currency,
      amount: -l.monthlyPayment,
      twd: -l.monthlyPayment * (l.fxRate > 0 ? l.fxRate : 1),
      dayOfMonth: l.dueDay,
      next,
      liability: l,
    });
  }
  return out;
}

/* ---------- 收支 › 固定收支（畫面 13）：整張表、待確認 ---------- */

export type FixedKind = 'income' | 'expense' | 'repayment';

/**
 * - `on`：啟用中
 * - `off`：已停用（archive）。停用會把 `endMonth` 鎖在停用當月，重新打開會讓
 *   中間那幾個月一口氣變成逾期，所以介面上不開放
 * - `ended`：資料上還是啟用，但已經過了結束月份 —— 不會再產生任何一期，
 *   也不算進每月淨額，所以不能顯示成「啟用」
 */
export type FixedStatus = 'on' | 'off' | 'ended';

export interface FixedRow {
  key: string;
  kind: FixedKind;
  name: string;
  /** 原幣帶號：收入 +、支出／還款 − */
  amount: number;
  currency: string;
  dayOfMonth: number;
  /** 下一次 YYYY-MM-DD；停用、已結束、每一期都處理完了 → null */
  next: string | null;
  /** 下一次是不是已經過了還沒確認 */
  nextState: DueState | null;
  status: FixedStatus;
  /** 來源：一列只會有其中一個 */
  income?: RecurringIncome;
  expense?: RecurringExpense;
  liability?: Liability;
}

export interface FixedLedgers {
  incomes:
    | { rules: readonly RecurringIncome[]; occurrences: readonly IncomeOccurrence[] }
    | null
    | undefined;
  recurringExpenses:
    | { rules: readonly RecurringExpense[]; occurrences: readonly ExpenseOccurrence[] }
    | null
    | undefined;
}

function ruleStatus(rule: RecurringRule, month: string): FixedStatus {
  if (!rule.active) return 'off';
  return rule.endMonth && rule.endMonth < month ? 'ended' : 'on';
}

const stateOf = (date: string, today: string): DueState =>
  date > today ? 'upcoming' : date === today ? 'due' : 'overdue';

const STATUS_RANK: Record<FixedStatus, number> = { on: 0, ended: 1, off: 2 };

/**
 * 固定收支表：固定收入、固定支出兩種規則，加上從負債推出來的唯讀「還款」列。
 *
 * 排序跟設計稿一樣：啟用中的在上面；同一段裡收入先、其餘依每月幾號、再依名稱
 * （薪資 → 房租 1 日 → 學貸 10 日 → Netflix 20 日 → 停用的健身房）。
 */
export function fixedRows(ledgers: FixedLedgers, snap: Snapshot | null, today: string | Date): FixedRow[] {
  const now = asIso(today);
  const month = now.slice(0, 7);
  const rows: FixedRow[] = [];

  const push = (
    kind: 'income' | 'expense',
    rule: RecurringIncome | RecurringExpense,
    occurrences: readonly Occurrence[],
  ) => {
    const status = ruleStatus(rule, month);
    const slot = status === 'on' ? nextDue(rule, occurrences, now) : null;
    rows.push({
      key: `${kind}-${rule.id}`,
      kind,
      name: rule.name,
      amount: kind === 'income' ? Math.abs(rule.expectedAmount) : -Math.abs(rule.expectedAmount),
      currency: rule.currency,
      dayOfMonth: rule.dayOfMonth,
      next: slot?.dueDate ?? null,
      nextState: slot?.state ?? null,
      status,
      ...(kind === 'income' ? { income: rule as RecurringIncome } : { expense: rule as RecurringExpense }),
    });
  };

  for (const r of ledgers.incomes?.rules ?? []) push('income', r, ledgers.incomes?.occurrences ?? []);
  for (const r of ledgers.recurringExpenses?.rules ?? []) {
    push('expense', r, ledgers.recurringExpenses?.occurrences ?? []);
  }
  for (const l of liabilityRows(snap, now)) {
    rows.push({
      key: `repayment-${l.id}`,
      kind: 'repayment',
      name: l.name,
      amount: l.amount,
      currency: l.currency,
      dayOfMonth: l.dayOfMonth,
      next: l.next,
      nextState: stateOf(l.next, now),
      status: 'on',
      liability: l.liability,
    });
  }

  return rows.sort(
    (a, b) =>
      STATUS_RANK[a.status] - STATUS_RANK[b.status] ||
      Number(a.kind !== 'income') - Number(b.kind !== 'income') ||
      a.dayOfMonth - b.dayOfMonth ||
      a.name.localeCompare(b.name, 'zh-Hant'),
  );
}

/** 表尾的「啟用中 N 條 · 停用 M 條」（已結束的算停用） */
export function fixedCounts(rows: readonly FixedRow[]): { on: number; off: number } {
  const on = rows.filter((r) => r.status === 'on').length;
  return { on, off: rows.length - on };
}

/** 「每月 5 日」 */
export const cycleLabel = (dayOfMonth: number): string => `每月 ${dayOfMonth} 日`;

export interface DueRow {
  key: string;
  kind: FixedKind;
  name: string;
  /** YYYY-MM */
  period: string;
  dueDate: string;
  state: DueState;
  /** 預期金額，原幣帶號 */
  amount: number;
  currency: string;
  income?: RecurringIncome;
  expense?: RecurringExpense;
  liability?: Liability;
}

export interface DueLedgers {
  incomes: { rules: readonly RecurringIncome[]; due: readonly IncomeDueItem[] } | null | undefined;
  recurringExpenses:
    | { rules: readonly RecurringExpense[]; due: readonly RecurringExpenseDueItem[] }
    | null
    | undefined;
}

/**
 * 待確認：後端 `due_items` 回的收入與支出，加上已到期且後端判定待繳的
 * 負債月付金，依預定日排。找不到規則的（規則被刪了）略過。
 */
export function dueRows(ledgers: DueLedgers, snap: Snapshot | null = null, today: string | Date = new Date()): DueRow[] {
  const out: DueRow[] = [];
  const incomeRules = new Map((ledgers.incomes?.rules ?? []).map((r) => [r.id, r]));
  const expenseRules = new Map((ledgers.recurringExpenses?.rules ?? []).map((r) => [r.id, r]));
  for (const d of ledgers.incomes?.due ?? []) {
    const rule = incomeRules.get(d.recurringIncomeId);
    if (!rule) continue;
    out.push({
      key: `income-${rule.id}-${d.period}`,
      kind: 'income',
      name: rule.name,
      period: d.period,
      dueDate: d.dueDate,
      state: d.state,
      amount: Math.abs(rule.expectedAmount),
      currency: rule.currency,
      income: rule,
    });
  }
  for (const d of ledgers.recurringExpenses?.due ?? []) {
    const rule = expenseRules.get(d.recurringExpenseId);
    if (!rule) continue;
    out.push({
      key: `expense-${rule.id}-${d.period}`,
      kind: 'expense',
      name: rule.name,
      period: d.period,
      dueDate: d.dueDate,
      state: d.state,
      amount: -Math.abs(rule.expectedAmount),
      currency: rule.currency,
      expense: rule,
    });
  }
  // 負債沒有固定收支規則，待繳與建議金額直接沿用後端的判定。
  for (const row of liabilityRows(snap, today)) {
    if (!row.liability.due?.pending || row.next > asIso(today)) continue;
    out.push({
      key: `repayment-${row.id}-${row.next}`,
      kind: 'repayment',
      name: row.name,
      period: row.next.slice(0, 7),
      dueDate: row.next,
      state: stateOf(row.next, asIso(today)),
      amount: -Math.abs(row.liability.due.suggested ?? row.liability.monthlyPayment),
      currency: row.currency,
      liability: row.liability,
    });
  }
  return out.sort(
    (a, b) =>
      a.dueDate.localeCompare(b.dueDate) ||
      Number(a.kind !== 'income') - Number(b.kind !== 'income') ||
      a.name.localeCompare(b.name, 'zh-Hant'),
  );
}

/** 待確認的狀態字（跟舊版流水頁同一套） */
export const dueStateLabel = (state: DueState): string =>
  state === 'overdue' ? '逾期' : state === 'due' ? '今日到期' : '本月待確認';
