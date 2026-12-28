/**
 * 手機收支分類（記一筆的分類格、分類管理）的固定顏色：跟著分類走，不跟著名次。依名次給色的話，
 * 換個月份「餐飲」會從綠變橘，同一個分類在不同地方看到不同顏色就會認錯類。
 * 桌機維持依名次（`categoryColor`）。純函式。
 *
 * `--cat-n` 定義在 styles/mx/sheets-record.css，淺色對底都有 3:1 以上；避開主色，
 * 因為主色在收支頁是「收入／留下來」。
 */
const HUES = 12;

/** 沒有自己意思的分類：固定用灰 */
const REST = new Set(['', '其他', '其它', '未分類']);

const hue = (n: number): string => {
  const color = `var(--cat-${(n % HUES) + 1})`;
  // 分類比色相多：第二輪壓深，至少跟第一輪的同色相分得開
  return Math.floor(n / HUES) % 2 === 0 ? color : `color-mix(in srgb, ${color} 62%, var(--ink))`;
};

/** @param order 使用者的分類清單（`ledgers.expenses.data.categories`）；清單外的舊分類用名稱換一個固定的色 */
export function fixedCategoryColor(name: string, order: readonly string[]): string {
  const key = name.trim();
  if (REST.has(key)) return 'var(--cat-rest)';
  const at = order.filter((c) => !REST.has(c.trim())).indexOf(key);
  if (at >= 0) return hue(at);
  let hash = 0;
  for (const ch of key) hash = (hash * 31 + ch.codePointAt(0)!) % 997;
  return hue(hash % HUES);
}
