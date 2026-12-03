import type { CategoryItem } from '../../../components/wb/CategoryBars';
import { ratioPct, twdMoney } from '../../../format';

interface Props {
  items: readonly CategoryItem[];
  /** 目前只看哪個分類；其他的淡掉 */
  selected: string | null;
  /** 點一個分類 = 只看它，再點一次取消 */
  onSelect: (key: string) => void;
  empty: string;
}

/**
 * 流水頁的支出分類：一條堆疊的佔比條 ＋ 下面一排可以點的圖例（名稱、佔比、金額）。
 * 跟總覽「資產組成」同一種畫法 —— 橫的一條，不另外佔一欄，流水表才能整寬。
 * 圖例就是篩選：點了只看這個分類（跟 收支 › 分類 點進來的是同一份狀態）。
 */
export default function CategoryShare({ items, selected, onSelect, empty }: Props) {
  if (items.length === 0) return <div className="wb-empty fl-share-empty">{empty}</div>;
  const picking = selected !== null;
  return (
    <div className={`fl-share${picking ? ' picking' : ''}`}>
      <div className="fl-share-bar" aria-hidden="true">
        {items.map((c) => (
          <i
            key={c.key}
            className={picking && selected !== c.key ? 'dim' : undefined}
            style={{ flexGrow: c.share, background: c.color }}
          />
        ))}
      </div>
      <div className="fl-share-legend">
        {items.map((c) => (
          <button
            key={c.key}
            type="button"
            className="fl-share-item"
            aria-pressed={selected === c.key}
            title={selected === c.key ? '再點一次看全部' : `只看「${c.label}」`}
            onClick={() => onSelect(c.key)}
          >
            <s style={{ background: c.color }} aria-hidden="true" />
            <span className="n">{c.label}</span>
            <b className="num">{ratioPct(c.share)}</b>
            <span className="v num">{twdMoney(c.amount)}</span>
          </button>
        ))}
      </div>
    </div>
  );
}
