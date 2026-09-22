/**
 * 投資 › 交易紀錄：年度切片、買賣篩選、年度彙總。純函式。
 *
 * 手續費、交易稅、實付／實收、已實現損益都是**記帳當下後端算好存進紀錄**的，
 * 這裡只做加總與篩選，不重算任何一個費率（費率只有 `/api/trades/preview` 那一份）。
 */

import { money, pctParen, price, signed } from '../format';
import type { Trade } from '../types';
import { trendOf, type Trend } from './holdings';

export type TradeFilter = 'all' | 'buy' | 'sell';

export const TRADE_FILTERS: readonly { value: TradeFilter; label: string }[] = [
  { value: 'all', label: '全部' },
  { value: 'buy', label: '買進' },
  { value: 'sell', label: '賣出' },
];

/** 交易日（不是記錄時間）的年份 */
export const tradeYear = (t: Pick<Trade, 'date'>): string => t.date.slice(0, 4);

export const tradesInYear = (trades: readonly Trade[], year: string): Trade[] =>
  trades.filter((t) => tradeYear(t) === year);

/** 有交易的年份（新到舊），今年一定在裡面 */
export const tradeYears = (trades: readonly Trade[], currentYear: string): string[] =>
  yearsWithData(
    trades.map((t) => t.date),
    currentYear,
  );

export const filterTrades = (trades: readonly Trade[], filter: TradeFilter): Trade[] =>
  filter === 'all' ? [...trades] : trades.filter((t) => t.side === filter);

/**
 * 有紀錄的年份（新到舊）。今年一定在裡面 —— 今年還沒有交易時畫面停在今年、
 * 顯示「還沒有交易」，而不是自動跳到去年讓人以為那是今年。
 */
export function yearsWithData(dates: readonly string[], currentYear: string): string[] {
  const set = new Set<string>([currentYear]);
  for (const d of dates) {
    const y = d.slice(0, 4);
    if (/^\d{4}$/.test(y)) set.add(y);
  }
  return [...set].sort((a, b) => (a < b ? 1 : a > b ? -1 : 0));
}

/**
 * 年份步進器：`delta = -1` 往更早、`+1` 往更近。只在有資料的年份之間跳
 * （中間空了好幾年不用一年一年按），到頭了回 null（按鈕要 disabled）。
 */
export function stepYear(years: readonly string[], year: string, delta: -1 | 1): string | null {
  const i = years.indexOf(year);
  if (i < 0) return null;
  // years 是新到舊：往更早 = index + 1
  const next = years[i - delta];
  return next ?? null;
}

/**
 * 畫面實際顯示的年份：選的那一年已經沒有資料了（往年唯一一筆被刪掉、重新
 * 讀取後少了）就回到今年 —— 不然步進器找不到它的位置、兩顆都 disabled，
 * 畫面會卡在一個空的年份。
 */
export const shownYear = (years: readonly string[], picked: string, currentYear: string): string =>
  years.includes(picked) ? picked : currentYear;

/** 只有一個年份可看（通常就是今年）時不顯示步進器 —— 設計稿只畫了今年 */
export const hasOtherYears = (years: readonly string[], year: string): boolean =>
  !(years.length <= 1 && years[0] === year);

/** 金額欄：買進是錢出去（負）、賣出是錢進來（正）。成交金額，不含費稅 */
export const signedAmount = (t: Pick<Trade, 'side' | 'amount'>): number =>
  t.side === 'buy' ? -t.amount : t.amount;

/** 一筆賣出的成本（股數 × 當時批次成本價）；沒有成本資料回 null */
function sellCost(t: Pick<Trade, 'side' | 'shares' | 'costBasis'>): number | null {
  if (t.side !== 'sell' || t.costBasis === null || t.costBasis < 0 || t.shares <= 0) return null;
  const cost = t.shares * t.costBasis;
  return cost > 0 ? cost : null;
}

/** 單筆賣出的報酬率 %：已實現 ÷（股數 × 成本價）。跟後端 `summarize()` 同一個分母 */
export function realizedPctOf(t: Pick<Trade, 'side' | 'shares' | 'costBasis' | 'realized'>): number | null {
  if (t.realized === null) return null;
  const cost = sellCost(t);
  return cost === null ? null : (t.realized / cost) * 100;
}

export interface YearSummary {
  count: number;
  buys: number;
  sells: number;
  /** 手續費合計（不含交易稅） */
  fees: number;
  /** 交易稅合計 */
  taxes: number;
  /** 表格「費用」欄的合計：手續費 ＋ 交易稅 */
  costs: number;
  /** 買進成交金額 − 賣出成交金額（不含費稅） */
  netInvested: number;
  /**
   * 已實現損益合計。沒有任何一筆帶已實現數字的賣出時是 null
   * （畫面顯示「—」，不是 0 —— 0 會被讀成「賣了但打平」）。
   */
  realized: number | null;
  /** 已實現 ÷ 有成本資料的賣出成本；沒有成本資料時 null */
  realizedPct: number | null;
}

/**
 * 一段交易（通常是某一年）的彙總。對應後端 `trade_logic.summarize()` 的
 * feeTotal / taxTotal / realizedYtd / realizedYtdPct，但可以算任何一年。
 */
export function summarizeTrades(trades: readonly Trade[]): YearSummary {
  let buys = 0;
  let sells = 0;
  let fees = 0;
  let taxes = 0;
  let buyAmount = 0;
  let sellAmount = 0;
  let realized: number | null = null;
  let pctNum = 0;
  let pctDen = 0;

  for (const t of trades) {
    fees += t.fee || 0;
    taxes += t.tax || 0;
    if (t.side === 'buy') {
      buys += 1;
      buyAmount += t.amount || 0;
      continue;
    }
    sells += 1;
    sellAmount += t.amount || 0;
    if (typeof t.realized !== 'number') continue;
    realized = (realized ?? 0) + t.realized;
    const cost = sellCost(t);
    if (cost !== null) {
      pctNum += t.realized;
      pctDen += cost;
    }
  }

  return {
    count: trades.length,
    buys,
    sells,
    fees,
    taxes,
    costs: fees + taxes,
    netInvested: buyAmount - sellAmount,
    realized,
    realizedPct: pctDen > 0 ? (pctNum / pctDen) * 100 : null,
  };
}

export interface Fact {
  key: string;
  label: string;
  value: string;
  /** 已實現損益才有；其他一律中性色 */
  tone?: Trend;
  /** 文字（帳戶名稱、備註）用內文字體；其餘是數字，等寬 */
  text?: boolean;
}

/**
 * 一筆交易表格沒放下的欄位（桌機展開列、手機明細彈出共用）：成交金額、
 * 手續費／交易稅、實付／實收、賣出的已實現與當時成本價、連動帳戶、備註。
 *
 * `cashLabel`：連動的現金帳戶名稱；空字串 = 記帳當下沒調現金。
 */
export function tradeFacts(t: Trade, cashLabel: string): Fact[] {
  const buy = t.side === 'buy';
  const facts: Fact[] = [
    { key: 'amount', label: '成交金額', value: money(t.amount) },
    { key: 'fee', label: '手續費', value: money(t.fee) },
  ];
  if (!buy || t.tax > 0) facts.push({ key: 'tax', label: '交易稅', value: money(t.tax) });
  facts.push({ key: 'net', label: buy ? '實付' : '實收', value: money(t.net) });
  if (!buy) {
    if (t.realized === null) {
      facts.push({ key: 'realized', label: '已實現', value: '—' });
    } else {
      const p = pctParen(realizedPctOf(t));
      facts.push({
        key: 'realized',
        label: '已實現',
        value: p ? `${signed(t.realized)} ${p}` : signed(t.realized),
        tone: trendOf(t.realized),
      });
    }
    if (t.costBasis !== null) facts.push({ key: 'cost', label: '成本價', value: price(t.costBasis) });
  }
  facts.push({ key: 'cash', label: '連動帳戶', value: cashLabel || '未連動現金', text: true });
  if (t.note) facts.push({ key: 'note', label: '備註', value: t.note, text: true });
  return facts;
}

/**
 * 成交價：位數照台股跳動單位（≥500 整數、50–500 一位、<50 兩位；ETF 一律兩位 ——
 * 跟持股表的現價 `format.stockPrice` 同一套），但**不丟精度** —— 記帳時打的
 * 188.05 不能顯示成 188.1。所以取「跳動單位的位數」與「這個數字實際的小數位數」
 * 較大的那個（最多四位）。
 */
export function tradePrice(n: number | null | undefined, isEtf = false): string {
  if (n === null || n === undefined || Number.isNaN(n)) return '—';
  const tick = isEtf ? 2 : n >= 500 ? 0 : n >= 50 ? 1 : 2;
  const exact = Number(n.toFixed(4));
  const frac = String(exact).split('.')[1] ?? '';
  const digits = Math.max(tick, frac.length);
  return n.toLocaleString('zh-TW', { minimumFractionDigits: digits, maximumFractionDigits: digits });
}
