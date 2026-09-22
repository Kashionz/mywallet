/**
 * 「即將發生」：總覽側欄與手機「今天」共用的清單。純函式。
 *
 * 三種來源：
 * - **負債**（`dueDay > 0`）：本期還沒繳 → 本期繳款日與後端建議金額（`due.suggested`）；
 *   本期已繳 → 下一期的繳款日，金額信用卡用未償餘額、貸款用月付金。
 * - **固定收入**：每條啟用中規則的下一個還沒處理的期別（`recurring.nextDue`）。
 * - **待領股利**：沒有日期（後端沒有發放日欄位），排在最後。
 *
 * 依日期排序、取前 4 筆（設計稿的份量）。**只是提示** —— 待繳不會自動扣款，
 * 按下去走的是跟手動記帳同一條寫入路徑。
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
  /** 要提醒：本期未繳，或 {@link UPCOMING_WARN_DAYS} 天內就要繳 */
  warn: boolean;
  /** 「10/05 · 13 天後」「10/05 · 固定收入」「待領」 */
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

/** 負債在幾天內到期就亮提醒色 */
export const UPCOMING_WARN_DAYS = 14;
/** 設計稿側欄放 4 筆 */
export const UPCOMING_LIMIT = 4;

function liabilityItem(l: Liability, now: Date): UpcomingItem | null {
  const date = liabilityNextDue(l, now);
  if (!date) return null;
  const pending = Boolean(l.due?.pending);
  // 已繳清的負債沒有下一期可講
  if (!pending && !(l.balance > 0)) return null;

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

  const days = daysUntil(date, now) ?? 0;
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
      items.push({
        key: `inc-${rule.id}-${slot.period}`,
        kind: 'income',
        name: rule.name,
        amount: rule.expectedAmount,
        currency: rule.currency,
        date: slot.dueDate,
        days: daysUntil(slot.dueDate, now),
        pending: false,
        warn: false,
        sub: `${mmdd(slot.dueDate)} · 固定收入`,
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

  // 穩定排序：同一天時負債在前、固定收入在後；沒有日期的待領股利最後
  const at = (i: UpcomingItem) => i.days ?? Number.POSITIVE_INFINITY;
  return items.sort((a, b) => at(a) - at(b)).slice(0, limit);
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
