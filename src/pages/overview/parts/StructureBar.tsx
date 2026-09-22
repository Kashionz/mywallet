import type { StructureSplit } from '../../../selectors/overview';
import { shareLabels } from '../../../selectors/rebalance';

interface Props {
  split: StructureSplit | null;
  /** 'lg'：桌機 hero（17px）；'sm'：手機結構卡（16px，現金那段只寫「現金」） */
  size: 'lg' | 'sm';
}

/**
 * 資產結構條：台股（主色）＋ 現金（次色），條內嵌白字標籤。比例是佔**總資產**
 * （負債不是資產的一塊，另外寫在旁邊）。總資產是 0 時只剩一條空軌。
 * 比重文字跟目標條同一套（`shareLabels`：現金 = 100 − 台股），兩處不會差 0.1%。
 */
export default function StructureBar({ split, size }: Props) {
  const pct = split ? shareLabels(split.stock, split.cash) : null;
  const label = pct ? `台股 ${pct.stock}、現金 ${pct.cash}` : '還沒有資產';
  return (
    <div className={`ov-struct ${size}`} role="img" aria-label={`資產結構：${label}`}>
      {split && split.stock > 0 && (
        <span className="seg stock" style={{ width: `${(split.stock * 100).toFixed(2)}%` }}>
          <span className="lbl">
            台股 <span className="num">{pct!.stock}</span>
          </span>
        </span>
      )}
      {split && split.cash > 0 && (
        <span className="seg cash" style={{ width: `${(split.cash * 100).toFixed(2)}%` }}>
          <span className="lbl">
            現金{size === 'lg' && <> <span className="num">{pct!.cash}</span></>}
          </span>
        </span>
      )}
    </div>
  );
}
