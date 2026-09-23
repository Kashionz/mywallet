/**
 * 投資 › 股息：待領（佇列）＋ 已領（流水帳）合成一張表。純函式。
 *
 * 資料模型只有「金額」：股利紀錄沒有每股、股數、除息日欄位（這一輪不動
 * schema）。所以：
 * - 種類一律是「現金股利」—— 兩本帳都是入現金帳戶的錢，股票股利不會記在這裡。
 * - 每股／股數：備註裡寫了「每股 7.00 × 500 股」而且**乘起來等於金額**才顯示，
 *   否則「—」。對不上就不顯示，不猜。
 * - 待領的日期：備註裡有 YYYY-MM-DD 才顯示（通常是「預計 … 發放」）；沒有就
 *   不顯示 —— 登記時間不是發放日，放在同一個位置會被當成發放日。
 */

import type { Dividend, DividendReward } from '../types';
import { isoDate, yearsWithData } from './dates';
import type { Fact } from './trades';

export type DividendStatus = 'pending' | 'received';

export interface DividendRow {
  key: string;
  status: DividendStatus;
  id: string;
  stockId: string;
  symbol: string;
  name: string;
  kind: string;
  perShare: number | null;
  shares: number | null;
  amount: number;
  /** 已領：入帳日；待領：備註裡的發放日（可能沒有） */
  date: string | null;
  /** 記錄時間（秒） */
  ts: number;
  note: string;
  /** 已領才有：入帳的現金帳戶 */
  cashInstitution: string;
  dividend?: Dividend;
  reward?: DividendReward;
}

export const CASH_DIVIDEND = '現金股利';

/** 每股股利：兩位小數（7.00、1.30）；沒有資料「—」 */
export const perShareText = (n: number | null): string =>
  n === null ? '—' : n.toLocaleString('zh-TW', { minimumFractionDigits: 2, maximumFractionDigits: 4 });

const num = (s: string): number => Number(s.replace(/,/g, ''));

/**
 * 從備註讀出「每股 x × 股數」。要同時滿足：
 * - 寫法是「每股 7.00 × 500」（× / x / * 都可以，股數後面的「股」可有可無）
 * - 每股 × 股數 跟金額差不到 1 元（四捨五入的誤差）
 */
export function parsePerShare(note: string, amount: number): { perShare: number; shares: number } | null {
  const m = /每股\s*([\d.,]+)\s*(?:元)?\s*[×xX*]\s*([\d,]+)\s*股?/.exec(note ?? '');
  if (!m) return null;
  const perShare = num(m[1]!);
  const shares = num(m[2]!);
  if (!Number.isFinite(perShare) || !Number.isFinite(shares) || perShare <= 0 || shares <= 0) return null;
  if (Math.abs(perShare * shares - amount) >= 1) return null;
  return { perShare, shares };
}

/** 備註裡的第一個日期（YYYY-MM-DD 或 YYYY/MM/DD）→ YYYY-MM-DD */
export function noteDate(note: string): string | null {
  const m = /(\d{4})[-/](\d{1,2})[-/](\d{1,2})/.exec(note ?? '');
  if (!m) return null;
  const mo = Number(m[2]);
  const d = Number(m[3]);
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return null;
  return `${m[1]}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

export function receivedRow(d: Dividend): DividendRow {
  const ps = parsePerShare(d.note, d.amount);
  return {
    key: `div-${d.id}`,
    status: 'received',
    id: d.id,
    stockId: d.stockId,
    symbol: d.symbol,
    name: d.name,
    kind: CASH_DIVIDEND,
    perShare: ps?.perShare ?? null,
    shares: ps?.shares ?? null,
    amount: d.amount,
    date: d.date,
    ts: d.ts,
    note: d.note,
    cashInstitution: d.cashInstitution,
    dividend: d,
  };
}

export function pendingRow(r: DividendReward): DividendRow {
  const ps = parsePerShare(r.note, r.amount);
  return {
    key: `dvr-${r.id}`,
    status: 'pending',
    id: r.id,
    stockId: r.stockId,
    symbol: r.symbol,
    name: r.name,
    kind: CASH_DIVIDEND,
    perShare: ps?.perShare ?? null,
    shares: ps?.shares ?? null,
    amount: r.amount,
    date: noteDate(r.note),
    ts: r.ts,
    note: r.note,
    cashInstitution: '',
    reward: r,
  };
}

/** 有已領股利的年份（新到舊），今年一定在裡面。待領沒有年份，跟著「今年」 */
export const dividendYears = (dividends: readonly Dividend[], currentYear: string): string[] =>
  yearsWithData(
    dividends.map((d) => d.date),
    currentYear,
  );

export interface DividendView {
  rows: DividendRow[];
  /** 這一年入帳的。已領那本帳還沒讀到（讀取中或失敗）是 null —— 不是 0 */
  received: number | null;
  receivedCount: number | null;
  /**
   * 待領（只在看今年時算；過去的年份沒有「待領」，是 0）。
   * 看今年而待領那本帳還沒讀到是 null。
   */
  pending: number | null;
  pendingCount: number | null;
  /** received + pending；任何一邊還是 null 就是 null */
  total: number | null;
  /** 這一年需要的帳都讀到了（可以說「沒有股息」，而不是還在讀／讀失敗） */
  complete: boolean;
}

/**
 * 某一年的股息表：
 * - 今年：待領（還沒發的，依發放日近到遠；沒寫日期的排後面）在上，今年入帳的在下（新到舊）
 * - 過去的年份：只有那一年入帳的
 *
 * 兩本帳分開讀，`null` = 那一本還沒讀到。讀到的那一本照樣列出來，但合計與
 * 缺的那一邊是 null（畫面「—」），不會把沒讀到的當成 0 加進去。
 */
export function dividendView(
  dividends: readonly Dividend[] | null,
  rewards: readonly DividendReward[] | null,
  year: string,
  currentYear: string,
): DividendView {
  const isCurrent = year === currentYear;
  const received = (dividends ?? [])
    .filter((d) => d.date.slice(0, 4) === year)
    .map(receivedRow)
    .sort((a, b) => (b.date ?? '').localeCompare(a.date ?? '') || b.ts - a.ts);
  const pending = isCurrent
    ? (rewards ?? []).map(pendingRow).sort((a, b) => {
        if (a.date && b.date) return a.date.localeCompare(b.date) || b.ts - a.ts;
        if (a.date) return -1;
        if (b.date) return 1;
        return b.ts - a.ts;
      })
    : [];
  const sum = (rows: readonly DividendRow[]) => rows.reduce((a, r) => a + r.amount, 0);
  const haveReceived = dividends !== null;
  // 過去的年份用不到待領那本帳
  const havePending = !isCurrent || rewards !== null;
  const receivedSum = haveReceived ? sum(received) : null;
  const pendingSum = havePending ? sum(pending) : null;
  return {
    rows: [...pending, ...received],
    received: receivedSum,
    receivedCount: haveReceived ? received.length : null,
    pending: pendingSum,
    pendingCount: havePending ? pending.length : null,
    total: receivedSum === null || pendingSum === null ? null : receivedSum + pendingSum,
    complete: haveReceived && havePending,
  };
}

/**
 * 表格沒放下的欄位（桌機展開列、手機明細彈出共用）。
 * 已領：入帳日與入帳帳戶；待領：預計發放（備註裡有才有）與登記日；兩者都有備註。
 */
export function dividendFacts(row: DividendRow): Fact[] {
  const facts: Fact[] = [];
  if (row.status === 'received') {
    facts.push({ key: 'date', label: '入帳日', value: row.date ?? '—' });
    facts.push({ key: 'cash', label: '入帳帳戶', value: row.cashInstitution || '—', text: true });
  } else {
    facts.push({ key: 'date', label: '預計發放', value: row.date ?? '備註未寫' });
    facts.push({ key: 'ts', label: '登記', value: row.ts > 0 ? isoDate(new Date(row.ts * 1000)) : '—' });
  }
  if (row.note) facts.push({ key: 'note', label: '備註', value: row.note, text: true });
  return facts;
}
