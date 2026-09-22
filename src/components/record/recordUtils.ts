import type { Expense } from '../../types';

/** 本機時區的今天（YYYY-MM-DD）。日期欄的預設值 */
export function localToday(now: Date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

/** 本機時區的這個月（YYYY-MM）。固定收支規則的「開始月份」預設值 */
export function currentMonth(now: Date = new Date()): string {
  return localToday(now).slice(0, 7);
}

/** 使用者打的數字（可能帶千分位、空白）→ number；打不成數字時是 0 */
export function num(text: string): number {
  const n = Number(String(text).replace(/,/g, '').trim());
  return Number.isFinite(n) ? n : 0;
}

/**
 * 數字欄離開時補上千分位（1180 → 1,180），小數部分照使用者打的留著（198.50 不會變 198.5）。
 * 不是數字（打到一半、打錯）就原樣還回去，讓使用者自己改。
 */
export function groupDigits(text: string): string {
  const t = String(text).replace(/,/g, '').trim();
  if (t === '' || !/^\d*\.?\d*$/.test(t) || t === '.') return text;
  const [int = '', frac] = t.split('.');
  const grouped = Number(int || '0').toLocaleString('en-US');
  return frac !== undefined ? `${grouped}.${frac}` : grouped;
}

/**
 * 最常出現的消費對象（商家），給「對象」那排 chips。
 *
 * 只看最近 `window` 筆（流水帳是新到舊），次數多的在前；同樣次數時最近用過的在前。
 * 空字串不算。
 */
export function topMerchants(expenses: readonly Expense[], limit = 4, window = 60): string[] {
  const recent = [...expenses].sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : b.ts - a.ts)).slice(0, window);
  const stats = new Map<string, { count: number; last: number }>();
  recent.forEach((e, i) => {
    const name = (e.merchant ?? '').trim();
    if (!name) return;
    const s = stats.get(name);
    if (s) s.count += 1;
    else stats.set(name, { count: 1, last: i });
  });
  return [...stats.entries()]
    .sort((a, b) => b[1].count - a[1].count || a[1].last - b[1].last)
    .slice(0, limit)
    .map(([name]) => name);
}

/**
 * combobox 的代號欄要多寬（`ch`）。等寬字一格 1ch，中日韓字在等寬字型裡
 * 會 fallback 成全形，約 1.7ch。
 */
export function textWidthCh(text: string): number {
  let w = 0;
  for (const ch of text) w += (ch.codePointAt(0) ?? 0) > 0x2e80 ? 1.7 : 1;
  return w;
}
