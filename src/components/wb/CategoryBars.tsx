import { money } from '../../format';
import { categoryColor } from '../../selectors/cashflow';

export interface CategoryItem {
  key: string;
  label: string;
  amount: number;
  /** 0..1 */
  share: number;
  color?: string;
}

interface Props {
  items: readonly CategoryItem[];
  /** 條的高度：總覽現金流 8px、收支流水／手機 7px */
  barHeight?: 7 | 8;
  /** 列與列的間距：總覽 13px、收支流水 11px */
  gap?: 11 | 13;
  empty?: string;
}

/** 分類佔比：名稱 ＋ 金額 百分比，下面一條佔比條（寬度＝佔比） */
export default function CategoryBars({ items, barHeight = 8, gap = 13, empty = '這個月還沒有支出。' }: Props) {
  if (items.length === 0) return <div className="wb-empty">{empty}</div>;
  return (
    <div className="wb-cats" style={{ gap }}>
      {items.map((c, i) => (
        <div key={c.key} className="wb-cat">
          <div className="row">
            <span className="n">{c.label}</span>
            <span className="v">
              {money(c.amount)} <span className="p">{(c.share * 100).toFixed(1)}%</span>
            </span>
          </div>
          <div className="track" style={{ height: barHeight }}>
            <div
              className="fill"
              style={{ width: `${Math.min(100, c.share * 100).toFixed(1)}%`, background: c.color ?? categoryColor(i) }}
            />
          </div>
        </div>
      ))}
    </div>
  );
}
