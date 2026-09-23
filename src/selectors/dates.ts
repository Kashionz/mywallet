/**
 * 日期小工具。一律用**本地日期**（台北）的 YYYY-MM-DD 字串比較 —— 後端的
 * 日期欄位也是這個格式，用 Date 物件比較會被時區拖下水。
 *
 * 需要「今天」的函式都收一個 `now`，測試才能固定時間。
 */

const pad = (n: number): string => String(n).padStart(2, '0');

export function isoDate(d: Date): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** YYYY-MM */
export function isoMonth(d: Date): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}`;
}

/** YYYY */
export function isoYear(d: Date): string {
  return String(d.getFullYear());
}

/** YYYY-MM-DD → MM/DD；格式不對原樣回傳 */
export function mmdd(iso: string): string {
  const m = /^\d{4}-(\d{2})-(\d{2})/.exec(iso);
  return m ? `${m[1]}/${m[2]}` : iso;
}

/**
 * 同一年只寫月日，跨年把年份寫出來（去年 12/10 跟今年 12/10 不能長一樣；
 * 1 月 1 日看到的去年 9 月待領股息不能寫成「09/25」）。
 */
export function shortDate(iso: string, now: Date): string {
  if (!iso) return '—';
  return iso.slice(0, 4) === isoYear(now) ? mmdd(iso) : iso.slice(0, 10);
}

function parseLocal(iso: string): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso);
  if (!m) return null;
  return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
}

/** 距離 `iso` 還有幾天（今天 = 0，已過 = 負數）。格式不對回 null */
export function daysUntil(iso: string, now: Date): number | null {
  const target = parseLocal(iso);
  if (!target) return null;
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  return Math.round((target.getTime() - today.getTime()) / 86_400_000);
}

/** 「3 天後」「今天」「已過 2 天」 */
export function daysLabel(days: number): string {
  if (days === 0) return '今天';
  if (days > 0) return `${days} 天後`;
  return `已過 ${-days} 天`;
}

/** YYYY-MM 往前／往後 n 個月 */
export function shiftMonth(ym: string, delta: number): string {
  const y = Number(ym.slice(0, 4));
  const m = Number(ym.slice(5, 7)) - 1 + delta;
  const d = new Date(y, m, 1);
  return isoMonth(d);
}

/* ---------- 年份步進（交易紀錄、股息） ---------- */

/**
 * 有紀錄的年份（新到舊）。今年一定在裡面 —— 今年還沒有資料時畫面停在今年、
 * 顯示「還沒有紀錄」，而不是自動跳到去年讓人以為那是今年。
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
