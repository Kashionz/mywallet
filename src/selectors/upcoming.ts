/**
 * 「即將發生」：總覽側欄與手機「今天」共用的清單。純函式。
 *
 * 三種來源：
 * - **負債**（`dueDay > 0`）：本期還沒繳 → 本期繳款日與後端建議金額（`due.suggested`）；
 *   本期已繳 → 下一期的繳款日，金額信用卡用未償餘額、貸款用月付金。
 *   **本期已繳的只在 {@link UPCOMING_WARN_DAYS} 天內到期時才列** —— 剛繳完、
 *   下一期還要三週的負債沒有事要做，列出來只會把真正要處理的擠出前 4 筆。
 * - **固定收入**：每條啟用中規則的下一個還沒處理的期別（`recurring.nextDue`）。
 * - **待領股利**：後端沒有發放日欄位；備註裡寫了日期（「預計 2026-09-25 發放」）
 *   就用那一天（跟投資 › 股息同一個 `dividends.noteDate`），沒寫的只說「待領」。
 *
 * 排序是「要動手的在前」，取前 4 筆（設計稿的份量）：
 * 1. 要提醒的（本期未繳／快到期的負債、入帳日過了還沒確認的固定收入），依日期；
 * 2. 待領股利（已宣告、等著登記入帳），依發放日（沒寫日期的排後面，依帳本順序）；
 * 3. 其餘（還沒到的固定收入），依日期。
 *
 * **還沒讀到（或讀失敗）的帳不能當成「沒有」**：待領股利或固定收入那本帳是
 * null 時，放一列金額「—」的佔位（「讀取中…」／「讀取失敗」），排在最後而且
 * 一定留位子 —— 不然側欄只剩信用卡，看起來像是沒有股利要領。
 *
 * **只是提示** —— 待繳不會自動扣款，按下去走的是跟手動記帳同一條寫入路徑。
 */

import { ccyAmount } from '../format';
import type { DividendReward, DividendRewardsResponse, IncomesResponse, Liability, RecurringIncome, Snapshot } from '../types';
import { daysLabel, daysUntil, isoDate, shortDate } from './dates';
import { noteDate } from './dividends';
import { liabilityNextDue, nextDue } from './recurring';

export type AsideTone = 'default' | 'warn' | 'up' | 'down';

export interface AsideDatum {
  key: string;
  name: string;
  amount: string;
  tone: AsideTone;
  barColor?: string;
  ratio: number;
  sub: string;
  /** 資金群組：這一項對應的現金帳戶 */
  cashId?: string;
  /** 投資群組：今日變動最大的持股 id（點擊直開個股明細） */
  stockId?: string;
  /** 收支群組：本月分類名稱（點擊同步篩選流水） */
  category?: string;
  /** 總覽群組：即將發生的事件（點擊直達還款／股息／固定收支） */
  upcoming?: UpcomingItem;
  title?: string;
}

export type UpcomingKind = 'liability' | 'income' | 'reward' | 'placeholder';

export interface UpcomingItem {
  key: string;
  kind: UpcomingKind;
  name: string;
  /** 原幣金額；null = 沒有可講的金額（例如沒填月付的貸款） */
  amount: number | null;
  currency: string;
  /** YYYY-MM-DD；待領股利的備註沒寫日期 → null */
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
  /** 「10/05 · 13 天後」「10/05 · 固定收入」「09/05 · 待確認」「09/25 · 3 天後」「待領」「讀取中…」 */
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
  /** 讀取失敗的帳（資料是 null 時用來分辨「讀取中」與「讀取失敗」） */
  failed?: { rewards?: boolean; incomes?: boolean };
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
    sub: `${shortDate(date, now)} · ${daysLabel(days)}`,
    liability: l,
  };
}

/**
 * 「即將發生」裡的負債：只列要提醒的（本期沒繳，或快到期）。本期已繳、下一期
 * 還遠的沒有事要做 —— 列出來只會把真正要處理的擠出前 4 筆。
 */
function liabilityItem(l: Liability, now: Date): UpcomingItem | null {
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
        sub: `${shortDate(slot.dueDate, now)} · ${overdue ? '待確認' : '固定收入'}`,
        rule,
        period: slot.period,
      });
    }
  }

  for (const r of ledgers.rewards?.rewards ?? []) {
    const date = noteDate(r.note);
    const days = date ? daysUntil(date, now) : null;
    items.push({
      key: `rw-${r.id}`,
      kind: 'reward',
      name: `${r.symbol} 股利`,
      amount: r.amount,
      currency: 'TWD',
      date,
      days,
      pending: false,
      warn: false,
      sub: date && days !== null ? `${shortDate(date, now)} · ${daysLabel(days)}` : '待領',
      reward: r,
    });
  }

  const placeholders: UpcomingItem[] = [];
  const placeholder = (key: string, name: string, failed: boolean | undefined): UpcomingItem => ({
    key,
    kind: 'placeholder',
    name,
    amount: null,
    currency: 'TWD',
    date: null,
    days: null,
    pending: false,
    warn: false,
    sub: failed ? '讀取失敗' : '讀取中…',
  });
  if (!ledgers.rewards) placeholders.push(placeholder('rw-pending', '待領股息', ledgers.failed?.rewards));
  if (!ledgers.incomes) placeholders.push(placeholder('inc-pending', '固定收入', ledgers.failed?.incomes));

  // 佔位一定留位子：被擠出前 4 筆的話，缺一本帳這件事就又看不見了
  const room = Math.max(0, limit - placeholders.length);
  return [...items.sort(byUrgency).slice(0, room), ...placeholders];
}

/** 側欄的一項。待領股利的進度條是相對最大那一筆；有日期的項目是滿格；佔位是空的 */
export function upcomingAside(items: readonly UpcomingItem[]): AsideDatum[] {
  const maxReward = Math.max(1, ...items.filter((i) => i.kind === 'reward').map((i) => i.amount ?? 0));
  return items.map((i) => ({
    key: i.key,
    name: i.name,
    amount: ccyAmount(i.amount, i.currency),
    tone: i.warn ? 'warn' : 'default',
    barColor: i.warn ? 'var(--warn)' : i.kind === 'income' ? 'var(--accent-2)' : undefined,
    ratio: i.kind === 'placeholder' ? 0 : i.kind === 'reward' ? (i.amount ?? 0) / maxReward : 1,
    sub: i.sub,
    upcoming: i.kind === 'placeholder' ? undefined : i,
  }));
}
