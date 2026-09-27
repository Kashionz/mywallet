import { useLayoutEffect, useRef, useState } from 'react';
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
          <Segment
            key={s.key}
            segKey={s.key}
            ratio={s.ratio}
            name={s.label}
            text={s.text}
            nameOnly={size === 'sm' && s.key === 'cash'}
          />
        ))}
    </div>
  );
}

interface SegmentProps {
  segKey: keyof typeof TARGET_COLORS;
  ratio: number;
  name: string;
  text: string;
  nameOnly: boolean;
}

/**
 * 段內標籤量得出放不下就整個不寫（不裁成「台股 9.0」半截，也不只寫「9.0%」讓人
 * 猜是哪一類）—— 名稱與比例以條下方的圖例為準。
 */
function Segment({ segKey, ratio, name, text, nameOnly }: SegmentProps) {
  const segRef = useRef<HTMLSpanElement>(null);
  const [fits, setFits] = useState(true);

  // 段寬或文字變了就先放回標籤重新量
  useLayoutEffect(() => {
    setFits(true);
    const el = segRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => setFits(true));
    ro.observe(el);
    return () => ro.disconnect();
  }, [ratio, name, text]);

  useLayoutEffect(() => {
    const lbl = segRef.current?.firstElementChild as HTMLElement | null;
    if (fits && lbl && lbl.scrollWidth > lbl.clientWidth + 0.5) setFits(false);
  }, [fits]);

  return (
    <span
      ref={segRef}
      className={`seg ${segKey}`}
      style={{ width: `${(ratio * 100).toFixed(2)}%`, background: TARGET_COLORS[segKey] }}
      title={`${name} ${text}`}
    >
      {fits && (
        <span className="lbl">
          {name}
          {!nameOnly && (
            <>
              {' '}
              <span className="num">{text}</span>
            </>
          )}
        </span>
      )}
    </span>
  );
}
