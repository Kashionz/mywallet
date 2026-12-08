import { twdMoney, ratioPct } from '../../format';
import { categoryColor } from '../../selectors/cashflow';
import { fillStyle } from './barFill';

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
  /**
   * 給了就能點：點一列 = 只看這個分類（收支 › 流水的分類篩選），再點一次取消。
   * 省略時是純顯示（總覽）。
   */
  onSelect?: (key: string) => void;
  /** 目前選中的那一列的 key；其他列淡掉 */
  selected?: string | null;
}

/** 分類佔比：名稱 ＋ 金額 百分比，下面一條佔比條（寬度＝佔比） */
export default function CategoryBars({
  items,
  barHeight = 8,
  gap = 13,
  empty = '這個月還沒有支出。',
  onSelect,
  selected = null,
}: Props) {
  if (items.length === 0) return <div className="wb-empty">{empty}</div>;
  const picking = Boolean(onSelect) && selected !== null;
  return (
    <div className={picking ? 'wb-cats fl-cats-picking' : 'wb-cats'} style={{ gap }}>
      {items.map((c, i) => {
        const body = (
          <>
            <div className="row">
              <span className="n">{c.label}</span>
              <span className="v">
                {twdMoney(c.amount)} <span className="p">{ratioPct(c.share)}</span>
              </span>
            </div>
            <div className="track" style={{ height: barHeight }}>
              <div
                className="fill fx-fill"
                style={fillStyle(c.share * 100, { background: c.color ?? categoryColor(i) })}
              />
            </div>
          </>
        );
        return onSelect ? (
          <button
            key={c.key}
            type="button"
            className="wb-cat fl-cat-pick"
            aria-pressed={selected === c.key}
            title={selected === c.key ? '再點一次看全部' : `只看「${c.label}」`}
            onClick={() => onSelect(c.key)}
          >
            {body}
          </button>
        ) : (
          <div key={c.key} className="wb-cat">
            {body}
          </div>
        );
      })}
    </div>
  );
}
