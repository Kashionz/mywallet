import type { CategoryItem } from '../../../components/wb/CategoryBars';
import { twdSigned } from '../../../format';
import { categoryColor, categoryShares, monthRows, type FlowRow } from '../../../selectors/cashflow';
import { shiftMonth } from '../../../selectors/dates';
import { setFlowCategory } from '../../../state/flowCategory';
import type { PageProps } from '../../types';

/** 某個月的支出分類 → 分類佔比條的列（顏色依名次，跟第二層側欄的「本月分類」一致） */
export function categoryItems(rows: readonly FlowRow[] | null, month: string): CategoryItem[] {
  if (!rows) return [];
  return categoryShares(rows, month).map((c, i) => ({
    key: c.category,
    label: c.category,
    amount: c.amount,
    share: c.share,
    color: categoryColor(i),
  }));
}

/** 上個月有、這個月沒有的分類：沒有名次，用中性色 */
const PAST_ONLY_COLOR = 'var(--ink-5)';

export interface CategoryCompareRow extends CategoryItem {
  /** 上個月同一分類的支出（台幣，正數）；上個月一筆紀錄都沒有 → null（不比較） */
  prev: number | null;
  /** 這個月 − 上個月；不比較 → null */
  delta: number | null;
  /** 這個月這個分類有幾筆支出（不含略過的那一期） */
  count: number;
}

const categoryOf = (row: FlowRow): string => row.category.trim() || '未分類';

/** 只把支出圖例的顏色帶到對應流水，避免同名收入誤用支出色。 */
export function ledgerCategoryColor(row: FlowRow, items: readonly CategoryItem[]): string {
  if (row.kind !== 'expense' || row.status === 'skipped') return 'var(--ink-5)';
  const category = categoryOf(row);
  return items.find((item) => item.key === category)?.color ?? 'var(--ink-5)';
}

/**
 * 收支 › 分類 的表：這個月每個支出分類的金額、佔比、筆數，跟上個月比。
 *
 * 跟 {@link categoryShares} 同一套算法（只算支出、略過的不算、空分類歸「未分類」）。
 * 上個月有、這個月沒有的分類排在最後（金額 0、佔比 0）—— 「這個月少花了什麼」
 * 也是比較的一部分。上個月**一筆紀錄都沒有**時不比較（跟 `monthOverMonth` 一樣：
 * 那是還沒開始記，不是上個月沒花錢）。
 */
export function categoryCompare(rows: readonly FlowRow[] | null, month: string): CategoryCompareRow[] {
  if (!rows) return [];
  const prevMonth = shiftMonth(month, -1);
  const comparable = monthRows(rows, prevMonth).length > 0;
  const prevBy = new Map(categoryShares(rows, prevMonth).map((c) => [c.category, c.amount]));
  const counts = new Map<string, number>();
  for (const r of monthRows(rows, month)) {
    if (r.kind !== 'expense' || r.status === 'skipped') continue;
    counts.set(categoryOf(r), (counts.get(categoryOf(r)) ?? 0) + 1);
  }
  const current = categoryItems(rows, month);
  const seen = new Set(current.map((c) => c.key));
  const out: CategoryCompareRow[] = current.map((c) => {
    const prev = comparable ? (prevBy.get(c.key) ?? 0) : null;
    return { ...c, prev, delta: prev === null ? null : c.amount - prev, count: counts.get(c.key) ?? 0 };
  });
  if (comparable) {
    const gone = [...prevBy.entries()]
      .filter(([key]) => !seen.has(key))
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'zh-Hant'));
    for (const [key, prev] of gone) {
      out.push({ key, label: key, amount: 0, share: 0, color: PAST_ONLY_COLOR, prev, delta: -prev, count: 0 });
    }
  }
  return out;
}

/**
 * 點一個分類 = 到流水、只看這個分類（同一個月；跟流水頁圖例點下去是同一份狀態）。
 * 分類頁、現金流頁、手機分類共用。
 */
export function drillCategory(props: Pick<PageProps, 'goto'>, key: string): void {
  setFlowCategory(key);
  props.goto({ group: 'flow', sub: 'ledger' });
}

/** 增減：中性色、帶號；沒有上個月 → 「—」 */
export const deltaText = (delta: number | null): string => (delta === null ? '—' : twdSigned(delta));
