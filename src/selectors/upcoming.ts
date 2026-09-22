/**
 * 「即將發生」：總覽側欄與手機「今天」共用的清單。純函式。
 *
 * 三種來源：
 * - **負債**（`dueDay > 0`）：本期還沒繳 → 本期繳款日與後端建議金額（`due.suggested`）；
 *   本期已繳 → 下一期的繳款日，金額信用卡用未償餘額、貸款用月付金。
 *   **本期已繳的只在 {@link UPCOMING_WARN_DAYS} 天內到期時才列** —— 剛繳完、
 *   下一期還要三週的負債沒有事要做，列出來只會把真正要處理的擠出前 4 筆。
 * - **固定收入**：每條啟用中規則的下一個還沒處理的期別（`recurring.nextDue`）。
 * - **待領股利**：沒有日期（後端沒有發放日欄位）。
 *
 * 排序是「要動手的在前」，取前 4 筆（設計稿的份量）：
 * 1. 要提醒的（本期未繳／快到期的負債、入帳日過了還沒確認的固定收入），依日期；
 * 2. 待領股利（已宣告、等著登記入帳），依帳本順序（新的在前）；
 * 3. 其餘（還沒到的固定收入），依日期。
 *
 * **只是提示** —— 待繳不會自動扣款，按下去走的是跟手動記帳同一條寫入路徑。
 */

import { money } from '../format';
import type { DividendReward, DividendRewardsResponse, IncomesResponse, Liability, RecurringIncome, Snapshot } from '../types';
import { daysLabel, daysUntil, isoDate, mmdd } from './dates';
import { liabilityNextDue, nextDue } from './recurring';
import type { AsideDatum } from './shell';

export type UpcomingKind = 'liability' | 'income' | 'reward';

export interface UpcomingItem {
  key: string;
  kind: UpcomingKind;
  name: string;
  /** 原幣金額；null = 沒有可講的金額（例如沒填月付的貸款） */
  amount: number | null;
  currency: string;
  /** YYYY-MM-DD；待領股利沒有日期 → null */
  date: string | null;
  /** 距今天幾天（已過為負）；沒有日期 → null */
  days: number | null;
  /** 負債本期還沒繳 */
  pending: boolean;
  /**
   * 要提醒。負債一律是（本期未繳，或 {@link UPCOMING_WARN_DAYS} 天內就要繳 ——
   * 其他的負債不列）；固定收入是入帳日過了還沒確認
   */
  warn: boolean;
  /** 「10/05 · 13 天後」「10/05 · 固定收入」「09/05 · 待確認」「待領」 */
  sub: string;
  liability?: Liability;
  rule?: RecurringIncome;
  /** 固定收入的期別（YYYY-MM） */
  period?: string;
  reward?: DividendReward;
}

export interface UpcomingLedgers {
  rewards: DividendRewardsResponse | null | undefined;
  incomes: IncomesResponse | null | undefined;
}

/** 本期已繳的負債，下一期在幾天內到期才列進來（列進來就亮提醒色） */
export const UPCOMING_WARN_DAYS = 14;
/** 設計稿側欄放 4 筆 */
export const UPCOMING_LIMIT = 4;

/**
 * 負債下一期的到期資訊，**不管要不要列進「即將發生」**（負債頁的到期欄、
 * hero KPI 也用這一份，兩邊講的天數與金額才會一致）。
 *
 * 沒有繳款日、或本期已繳且已經繳清 → null。`warn` = 本期沒繳，或
 * {@link UPCOMING_WARN_DAYS} 天內就要繳。
 */
export function liabilityDue(l: Liability, now: Date): UpcomingItem | null {
  const date = liabilityNextDue(l, now);
  if (!date) return null;
  const pending = Boolean(l.due?.pending);
  // 已繳清的負債沒有下一期可講
  if (!pending && !(l.balance > 0)) return null;
  const days = daysUntil(date, now) ?? 0;

  let amount: number | null;
  if (pending) {
    // 後端一定會回 suggested；沒填月付的貸款是 0，那就不講金額（跟負債頁一致）
    const suggested = l.due?.suggested ?? 0;
    amount = suggested > 0 ? suggested : null;
  } else if (l.kind === 'card') {
    amount = l.balance;
  } else {
    amount = l.monthlyPayment > 0 ? Math.min(l.monthlyPayment, l.balance) : null;
  }

  return {
    key: `lia-${l.id}`,
    kind: 'liability',
    name: l.institution,
    amount,
    currency: l.currency,
    date,
    days,
    pending,
    warn: pending || days <= UPCOMING_WARN_DAYS,
    sub: `${mmdd(date)} · ${daysLabel(days)}`,
    liability: l,
  };
}

/**
 * 「即將發生」裡的負債：只列要提醒的（本期沒繳，或快到期）。本期已繳、下一期
 * 還遠的沒有事要做 —— 列出來只會把真正要處理的擠出前 4 筆。
 */
export function liabilityItem(l: Liability, now: Date): UpcomingItem | null {
  const item = liabilityDue(l, now);
  return item?.warn ? item : null;
}

/** 排序的組別：要提醒的 → 待領股利 → 其餘 */
const urgencyGroup = (i: UpcomingItem): number => (i.warn ? 0 : i.kind === 'reward' ? 1 : 2);

/**
 * 先比組別，同組依日期（沒有日期的排後面）。`Array.prototype.sort` 是穩定的：
 * 同一天時負債在前（加入順序）、待領股利維持帳本順序。
 */
function byUrgency(a: UpcomingItem, b: UpcomingItem): number {
  const group = urgencyGroup(a) - urgencyGroup(b);
  if (group !== 0) return group;
  const da = a.days ?? Number.POSITIVE_INFINITY;
  const db = b.days ?? Number.POSITIVE_INFINITY;
  return da === db ? 0 : da - db;
}

export function upcomingItems(
  snap: Snapshot | null,
  ledgers: UpcomingLedgers,
  now: Date,
  limit = UPCOMING_LIMIT,
): UpcomingItem[] {
  if (!snap) return [];
  const items: UpcomingItem[] = [];

  for (const l of snap.liabilities ?? []) {
    const item = liabilityItem(l, now);
    if (item) items.push(item);
  }

  const incomes = ledgers.incomes;
  if (incomes) {
    const today = isoDate(now);
    for (const rule of incomes.rules) {
      const slot = nextDue(rule, incomes.occurrences, today);
      if (!slot) continue;
      const days = daysUntil(slot.dueDate, now);
      // 入帳日過了還沒確認：要去「確認收到」，跟待繳一樣是要動手的事
      const overdue = days !== null && days < 0;
      items.push({
        key: `inc-${rule.id}-${slot.period}`,
        kind: 'income',
        name: rule.name,
        amount: rule.expectedAmount,
        currency: rule.currency,
        date: slot.dueDate,
        days,
        pending: false,
        warn: overdue,
        sub: `${mmdd(slot.dueDate)} · ${overdue ? '待確認' : '固定收入'}`,
        rule,
        period: slot.period,
      });
    }
  }

  for (const r of ledgers.rewards?.rewards ?? []) {
    items.push({
      key: `rw-${r.id}`,
      kind: 'reward',
      name: `${r.symbol} 股利`,
      amount: r.amount,
      currency: 'TWD',
      date: null,
      days: null,
      pending: false,
      warn: false,
      sub: '待領',
      reward: r,
    });
  }

  return items.sort(byUrgency).slice(0, limit);
}

/** 台幣直接顯示金額；外幣在前面加幣別，免得 USD 1,000 被看成台幣 */
const amountIn = (currency: string, n: number | null): string =>
  n === null ? '—' : currency && currency !== 'TWD' ? `${currency} ${money(n)}` : money(n);

/** 側欄的一項。待領股利的進度條是相對最大那一筆；有日期的項目是滿格 */
export function upcomingAside(items: readonly UpcomingItem[]): AsideDatum[] {
  const maxReward = Math.max(1, ...items.filter((i) => i.kind === 'reward').map((i) => i.amount ?? 0));
  return items.map((i) => ({
    key: i.key,
    name: i.name,
    amount: amountIn(i.currency, i.amount),
    tone: i.warn ? 'warn' : 'default',
    barColor: i.warn ? 'var(--warn)' : i.kind === 'income' ? 'var(--accent-2)' : undefined,
    ratio: i.kind === 'reward' ? (i.amount ?? 0) / maxReward : 1,
    sub: i.sub,
  }));
}
