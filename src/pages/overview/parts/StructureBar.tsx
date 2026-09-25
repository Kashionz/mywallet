import type { StructureSplit } from '../../../selectors/overview';
import { TARGET_COLORS } from '../../../selectors/rebalance';

interface Props {
  split: StructureSplit | null;
  /** 'lg'：桌機 hero（17px）；'sm'：手機結構卡（16px，現金那段只寫「現金」） */
  size: 'lg' | 'sm';
}

/**
 * 資產結構條：台股（主色）、美股、加密貨幣（有持股才有）＋ 現金（次色），條內嵌
 * 白字標籤。比例是佔**總資產**（負債不是資產的一塊，另外寫在旁邊）。總資產是 0
 * 時只剩一條空軌。比重文字跟目標條同一套（`shareLabelList`：最後一段 = 100 −
 * 前面的和），兩處不會差 0.1%。
 */
export default function StructureBar({ split, size }: Props) {
  const segs = split?.segments ?? [];
  const label = split ? segs.map((s) => `${s.label} ${s.text}`).join('、') : '還沒有資產';
  return (
    <div className={`ov-struct ${size}`} role="img" aria-label={`資產結構：${label}`}>
      {segs
        .filter((s) => s.ratio > 0)
        .map((s) => (
          <span
            key={s.key}
            className={`seg ${s.key}`}
            style={{ width: `${(s.ratio * 100).toFixed(2)}%`, background: TARGET_COLORS[s.key] }}
          >
            <span className="lbl">
              {s.label}
              {!(size === 'sm' && s.key === 'cash') && (
                <>
                  {' '}
                  <span className="num">{s.text}</span>
                </>
              )}
            </span>
          </span>
        ))}
    </div>
  );
}
