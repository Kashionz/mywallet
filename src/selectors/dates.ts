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

/** YYYY-MM-DD → MM/DD；格式不對原樣回傳 */
export function mmdd(iso: string): string {
  const m = /^\d{4}-(\d{2})-(\d{2})/.exec(iso);
  return m ? `${m[1]}/${m[2]}` : iso;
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
