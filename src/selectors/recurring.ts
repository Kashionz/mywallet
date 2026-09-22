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
  IncomeOccurrence,
  Liability,
  RecurringExpense,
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
const pad = (n: number): string => String(n).padStart(2, '0');

const lastDayOf = (y: number, m: number): number => new Date(y, m, 0).getDate();

/** 某一期（YYYY-MM）的預定日：`dayOfMonth` 夾在 1 與月底之間 */
export function periodDueDate(period: string, dayOfMonth: number): string {
  const y = Number(period.slice(0, 4));
  const m = Number(period.slice(5, 7));
  const day = Math.min(Math.max(1, Math.trunc(dayOfMonth) || 1), lastDayOf(y, m));
  return `${y}-${pad(m)}-${pad(day)}`;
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
 * 後端的 `due.dueDate` 是「本期」（最近一個已到的繳款日），**不會回傳未來的日期**：
 * 本期還沒繳（`pending`）→ 就是那一天（可能已經過了）；已經繳了 → 下一期。
 * `dueDay = 0` 不追蹤 → null。
 */
export function liabilityNextDue(l: Liability, today: string | Date): string | null {
  const day = Math.trunc(l.dueDay || 0);
  if (day < 1 || day > 31) return null;
  const current = l.due?.tracked && l.due.dueDate ? l.due.dueDate : currentDueDate(day, asIso(today));
  if (l.due?.pending) return current;
  return periodDueDate(shiftMonth(current.slice(0, 7), 1), day);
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
