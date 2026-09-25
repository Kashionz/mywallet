/**
 * 資金 › 負債：到期、進度、hero 的「N 天內到期」、還款紀錄的彙總。純函式。
 *
 * **這裡的東西都不套 `--up` / `--down`** —— 負債是中性資訊，欠得多不是「跌」。
 * 提醒一律用 `--warn`（跟總覽「即將發生」同一個色）。
 *
 * 到期規則不自己再寫一份：「要不要提醒」「這期繳多少」直接用
 * `upcoming.liabilityDue()`，總覽側欄說 13 天後到期、這頁就不會說 14 天。
 */

import { ccyAmount, money, ratioPct } from '../format';
import type { Liability, LiabilityKind, Repayment, Snapshot } from '../types';
import { toTwd, type Rates } from './cashflow';
import { isoDate, isoYear, mmdd, shiftMonth, shortDate } from './dates';
import { liabilityNextDue, periodDueDate } from './recurring';
import { UPCOMING_WARN_DAYS, liabilityDue } from './upcoming';

/* ---------- 銀行回報的卡片資訊 ---------- */

/**
 * 負債明細的「下期未入帳」。沒有數字（沒綁銀行、銀行沒給、也沒有明細）回 null ——
 * 不寫「0」，那會讓人以為這期真的沒刷卡。
 */
export function bankUnpostedLabel(l: Pick<Liability, 'bankCard' | 'currency'>, now: Date): string | null {
  const bc = l.bankCard;
  if (!bc || bc.unposted == null) return null;
  const amount = ccyAmount(bc.unposted, l.currency);
  const at = bc.unpostedAsOf ? new Date(bc.unpostedAsOf * 1000) : null;
  // 用日曆日比，不用「24 小時內」：昨晚 19:23 查的，隔天中午不能說是「今天」
  const when = at ? (isoDate(at) === isoDate(now) ? '今天查詢' : `${isoDate(at)} 查詢`) : '';
  const how =
    bc.unpostedSource === 'transactions' ? '依刷卡授權紀錄推算，估計' : bc.unpostedSource === 'unbilled' ? '銀行的未入帳明細' : '銀行數字';
  return `${amount}（${[how, when].filter(Boolean).join('，')}）`;
}

/* ---------- 類型 ---------- */

/** 設計稿的叫法：信用卡是「循環」、貸款是「分期」 */
export const KIND_LABEL: Readonly<Record<LiabilityKind, string>> = { card: '循環', loan: '分期' };

/**
 * 類型徽章的色調。照設計稿：循環用琥珀（`--warn`，循環利率要留意）、分期用中性灰。
 * 兩個都不是漲跌色。
 */
export const kindTone = (kind: LiabilityKind): 'warn' | 'neutral' => (kind === 'card' ? 'warn' : 'neutral');

/** 「每期」欄：有月付寫月付；信用卡沒填月付 = 每期繳全額；貸款沒填 = 不知道 */
export function perPeriodLabel(l: Pick<Liability, 'kind' | 'monthlyPayment'>): string {
  if (l.monthlyPayment > 0) return money(l.monthlyPayment);
  return l.kind === 'card' ? '全額' : '—';
}

/* ---------- 到期 ---------- */

export interface DueView {
  /** 下一次要繳的日子（本期沒繳就是本期那天，可能已經過了）。`dueDay = 0` → null */
  date: string | null;
  /** 距今天幾天，已過為負 */
  days: number | null;
  /** 後端判定：本期繳款日已過、還沒記還款（`due.pending`） */
  pending: boolean;
  /** 要提醒：本期沒繳，或 {@link UPCOMING_WARN_DAYS} 天內就要繳 */
  soon: boolean;
  /** 這一期要繳多少（原幣）；沒填月付的貸款 → null */
  amount: number | null;
  /** 「到期」欄的字：「10/05 · 13 天」／「09/10 · 逾期」／「每月 10 日」／「—」 */
  label: string;
  /** 滑過「到期」欄的說明（逾期幾天之類，欄寬 88px 放不下的） */
  title: string;
}

/** 欄寬只有 88px：逾期只寫「逾期」，天數放在 title */
const dayCount = (days: number): string => (days > 0 ? `${days} 天` : days === 0 ? '今天' : '逾期');

export function dueView(l: Liability, now: Date): DueView {
  const item = liabilityDue(l, now);
  const date = item?.date ?? liabilityNextDue(l, now);
  const days = item?.days ?? null;
  const soon = Boolean(item?.warn);
  const day = Math.trunc(l.dueDay || 0);
  let label = '—';
  let title = day >= 1 && day <= 31 ? '' : '沒有設定繳款日，不追蹤到期';
  if (soon && date && days !== null) {
    label = `${mmdd(date)} · ${dayCount(days)}`;
    title = days < 0 ? `繳款日已過 ${-days} 天，還沒記還款` : days === 0 ? '今天到期' : `${days} 天後到期`;
  } else if (day >= 1 && day <= 31) {
    label = `每月 ${day} 日`;
    if (date) title = `下一期 ${date}`;
  }
  return {
    date,
    days,
    pending: Boolean(l.due?.pending),
    soon,
    amount: item?.amount ?? null,
    label,
    title,
  };
}

export interface DueKpi {
  /** 提醒中的負債這一期要繳的合計（台幣） */
  amount: number;
  /** 提醒中的負債筆數 */
  count: number;
  /** 「13 天內到期」 */
  caption: string;
}

/**
 * hero 的第一個 KPI：提醒中的負債（本期沒繳，或 14 天內到期）這一期合計要繳多少。
 *
 * 說明裡的天數取**最晚**那一筆 —— 「28,457 · 13 天內到期」要是真話，每一筆都得
 * 在那個天數之內。都已經過期 → 「已逾期」；沒有任何提醒 → 0 與整個提醒窗。
 */
export function dueKpi(liabilities: readonly Liability[], now: Date): DueKpi {
  let amount = 0;
  let count = 0;
  let maxDays = Number.NEGATIVE_INFINITY;
  for (const l of liabilities) {
    const item = liabilityDue(l, now);
    if (!item?.warn) continue;
    count += 1;
    amount += (item.amount ?? 0) * (l.fxRate > 0 ? l.fxRate : 1);
    maxDays = Math.max(maxDays, item.days ?? 0);
  }
  let caption = `${UPCOMING_WARN_DAYS} 天內到期`;
  if (count > 0) caption = maxDays > 0 ? `${maxDays} 天內到期` : maxDays === 0 ? '今天到期' : '已逾期';
  return { amount, count, caption };
}

/** 記一筆還款要帶哪一筆：只有一筆在提醒中才帶，兩筆以上讓使用者自己選 */
export function payPreset(liabilities: readonly Liability[], now: Date): { liabilityId: string; amount: number } | null {
  const soon = liabilities.map((l) => ({ l, d: dueView(l, now) })).filter((x) => x.d.soon);
  if (soon.length !== 1) return null;
  const { l, d } = soon[0]!;
  return { liabilityId: l.id, amount: d.amount ?? 0 };
}

/** 單筆的預填：這期的應繳（沒有就讓還款視窗自己帶月付或餘額） */
export function presetFor(l: Liability, now: Date): { liabilityId: string; amount: number } {
  return { liabilityId: l.id, amount: dueView(l, now).amount ?? 0 };
}

/* ---------- 進度 ---------- */

export interface Progress {
  /** 0..1 */
  ratio: number;
  label: string;
}

const clamp01 = (n: number): number => (Number.isFinite(n) ? Math.max(0, Math.min(1, n)) : 0);

/**
 * 「進度」欄。**只用現有資料**，沒有的數字不猜：
 *
 * - **信用卡**：這一期（上一個繳款日之後到今天）已經記了多少還款。
 *   比例 = 本期已還本金 ÷（本期已還本金 ＋ 目前餘額）；一筆都沒有 →「本期未繳」。
 *   「這一期」跟後端 `due_status` 同一個切法：本期沒繳 → 本期繳款日的前一期之後；
 *   本期已繳 → 本期繳款日之後（算的是下一期）。沒設繳款日 → 沒有「期」可講。
 * - **貸款**：比例 = 記過的已還本金佔「原始餘額」（目前餘額 ＋ 記過的已還本金）。
 *   有填剩餘期數時字寫「已還 N 期 · 剩 M 期」，沒填寫「已還 x%」；一筆都沒記 →
 *   「剩 M 期」或「—」。
 *   **不要**寫成「N / (N ＋ M) 期」：`termMonths` 是使用者自己維護的剩餘期數，記還款
 *   不會改它，相加的話每記一筆分母就多 1（3 / 10 → 4 / 11）。原始總期數後端沒有。
 * - 餘額是 0：信用卡「已繳清」、貸款「已還清」。
 * - 還款紀錄還沒回來（`null`：讀取中或讀取失敗）→「—」。不能當成「一筆都沒有」，
 *   否則讀取那一下會閃過「本期未繳」「0 / 7 期」這種假的狀態。
 */
export function liabilityProgress(l: Liability, repayments: readonly Repayment[] | null, now: Date): Progress {
  if (!(l.balance > 0)) return { ratio: 1, label: l.kind === 'card' ? '已繳清' : '已還清' };
  if (repayments === null) return { ratio: 0, label: '—' };
  const mine = repayments.filter((r) => r.liabilityId === l.id);

  if (l.kind === 'card') {
    const day = Math.trunc(l.dueDay || 0);
    if (day < 1 || day > 31) return { ratio: 0, label: '—' };
    // 「本期」的起點照後端切（不是從下一次繳款日往回推 —— 提前繳了的話那個日期會
    // 多跳一期，本期的還款就被切掉了）：本期沒繳 → 本期繳款日的前一期之後；
    // 已繳 → 本期繳款日之後。沒有後端的到期資訊 → 用繳款日自己推。
    const current = l.due?.tracked && l.due.dueDate ? l.due.dueDate : null;
    const since = current
      ? l.due?.pending
        ? periodDueDate(shiftMonth(current.slice(0, 7), -1), day)
        : current
      : periodDueDate(shiftMonth(liabilityNextDue(l, now)!.slice(0, 7), -1), day);
    const today = isoDate(now);
    const inPeriod = mine.filter((r) => r.date > since && r.date <= today);
    const principal = inPeriod.reduce((a, r) => a + r.principal, 0);
    const paid = inPeriod.reduce((a, r) => a + r.amount, 0);
    if (!(paid > 0)) return { ratio: 0, label: '本期未繳' };
    return {
      ratio: clamp01(principal / (principal + l.balance)),
      label: `本期已繳 ${ccyAmount(paid, l.currency)}`,
    };
  }

  const term = Math.trunc(l.termMonths || 0);
  const repaid = mine.reduce((a, r) => a + r.principal, 0);
  const ratio = repaid > 0 ? clamp01(repaid / (repaid + l.balance)) : 0;
  if (term > 0) {
    const label = mine.length > 0 ? `已還 ${mine.length} 期 · 剩 ${term} 期` : `剩 ${term} 期`;
    return { ratio, label };
  }
  if (!(repaid > 0)) return { ratio: 0, label: '—' };
  return { ratio, label: `已還 ${ratioPct(ratio, 0)}` };
}

/* ---------- 明細（展開區） ---------- */

/** 同一年只寫月日，跨年寫出年份（住在 dates.ts，股息與即將發生也用它） */
export { shortDate } from './dates';

/** 展開區的「本期」：後端 `due_status` 講的是哪一期、繳了沒 */
export function dueStatusText(l: Liability, now: Date): string {
  const d = l.due;
  if (!d?.tracked || !d.dueDate) return '不追蹤到期';
  const parts: string[] = [];
  const when = shortDate(d.dueDate, now);
  if (d.pending) {
    parts.push(`${when} 未繳`);
    if ((d.overduePeriods ?? 0) > 0) parts.push(`已過 ${d.overduePeriods} 期`);
    if ((d.suggested ?? 0) > 0) parts.push(`應繳 ${ccyAmount(d.suggested, l.currency)}`);
  } else {
    // 後端的「已繳」有兩種來源：上一期繳款日之後有還款，或按過「忽略本期」
    const prev = periodDueDate(shiftMonth(d.dueDate.slice(0, 7), -1), Math.trunc(l.dueDay || 1));
    const repaid = Boolean(d.lastRepaidDate) && d.lastRepaidDate! > prev;
    const acked = !repaid && Boolean(l.dueAckDate) && l.dueAckDate >= d.dueDate;
    parts.push(acked ? `${when} 已忽略提醒` : `${when} 已繳`);
  }
  if (d.lastRepaidDate) parts.push(`最近還款 ${shortDate(d.lastRepaidDate, now)}`);
  return parts.join(' · ');
}

/**
 * 「忽略本期」要送出的內容：**整筆負債**，只改 `dueAckDate`。
 *
 * PUT 是整筆取代（`portfolio.normalize_liability`）：少送一個欄位，那個欄位就被
 * 洗成 0 —— 舊的待繳提示就漏了 `termMonths`，按一次忽略、剩餘期數就不見了。
 * 本期沒有待繳（沒得忽略）→ null。
 */
export function ackPayload(l: Liability): Record<string, unknown> | null {
  if (!l.due?.pending || !l.due.dueDate) return null;
  return {
    kind: l.kind,
    institution: l.institution,
    currency: l.currency,
    balance: l.balance,
    rate: l.rate,
    monthlyPayment: l.monthlyPayment,
    termMonths: l.termMonths,
    dueDay: l.dueDay,
    cashId: l.cashId,
    dueAckDate: l.due.dueDate,
    note: l.note,
  };
}

/* ---------- 還款紀錄 ---------- */

/** 新到舊（同一天看記錄時間） */
export function sortRepayments(rows: readonly Repayment[]): Repayment[] {
  return [...rows].sort((a, b) => (a.date === b.date ? b.ts - a.ts : a.date < b.date ? 1 : -1));
}

/** 來源帳戶：記錄當下的帳戶名稱快照；沒有連動現金 →「不動現金」 */
export function repaymentAccount(r: Pick<Repayment, 'cashId' | 'cashInstitution'>, snap?: Pick<Snapshot, 'cash'> | null): string {
  if (!r.cashId) return '不動現金';
  return r.cashInstitution || snap?.cash.find((c) => c.id === r.cashId)?.institution || r.cashId;
}

/**
 * 還款金額：一律寫成負數（錢出去了），中性色。外幣兩位小數帶幣別 —— 跟收支
 * 流水裡同一筆還款的寫法一樣（`format.ccyAmount`）。
 */
export const repaymentAmount = (r: Pick<Repayment, 'amount' | 'currency'>): string =>
  ccyAmount(-Math.abs(r.amount), r.currency, { signed: true });

/**
 * 還款紀錄第四欄的利息附註（有拆利息才有）：金額部分，外幣帶幣別。沒有 → null。
 * 「含利息」三個字與備註由畫面自己排 —— 金額要走等寬字，備註不用。
 */
export function repaymentInterest(r: Pick<Repayment, 'interest' | 'currency'>): string | null {
  return r.interest > 0 ? ccyAmount(r.interest, r.currency) : null;
}

/** 今年已還（實付總額，含利息；台幣） */
export function yearRepaid(rows: readonly Repayment[], rates: Rates | null | undefined, now: Date): number {
  const year = isoYear(now);
  return rows.filter((r) => r.date.startsWith(year)).reduce((a, r) => a + toTwd(r.amount, r.currency, rates), 0);
}

/**
 * 某段期間的還款合計（台幣）。`prefix` 是 `YYYY`（整年）或 `YYYY-MM`（單月）；
 * `field` 選實付總額或其中的利息。還款紀錄頁 hero 的本月已還、今年利息用它。
 */
export function repaidIn(
  rows: readonly Repayment[],
  rates: Rates | null | undefined,
  prefix: string,
  field: 'amount' | 'interest' = 'amount',
): number {
  return rows.filter((r) => r.date.startsWith(prefix)).reduce((a, r) => a + toTwd(r[field], r.currency, rates), 0);
}

/** 負債佔總資產（`total` 不含負債）。總資產是 0 → null */
export function liabilityShare(snap: Pick<Snapshot, 'totals'> | null): number | null {
  const t = snap?.totals;
  if (!t || !(t.total > 0)) return null;
  return t.liabilities / t.total;
}
