import type { CategoryItem } from '../../../components/wb/CategoryBars';
import { categoryColor, categoryShares, type FlowRow } from '../../../selectors/cashflow';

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
