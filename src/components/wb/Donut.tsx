import type { ReactNode } from 'react';

export interface DonutSegment {
  key: string;
  label: string;
  value: number;
  color: string;
}

interface Props {
  segments: readonly DonutSegment[];
  /** 選中的那一段；其他段變淡、選中那段加粗 */
  selected: string | null;
  /** 點同一段再點一次 = 取消（回到 null） */
  onSelect: (key: string | null) => void;
  /** 圓心（HTML，疊在 SVG 上） */
  children?: ReactNode;
  /** 整體的報讀名稱，例如「資產配置：台股 30%…」 */
  label: string;
}

const R = 40;
const C = 2 * Math.PI * R;
/** 段與段之間的縫（圓周單位）；只有一段時不留縫 */
const GAP = 0.9;

/**
 * 甜甜圈圖。手畫 SVG：每一段是同一個圓的 stroke-dasharray，從 12 點鐘方向順時針排。
 *
 * 圖本身只給滑鼠／觸控點（報讀器與鍵盤走旁邊的圖例按鈕，同一個 onSelect），
 * 所以 SVG 整個 aria-hidden，外層一個 role=img 念整體比例。
 */
export default function Donut({ segments, selected, onSelect, children, label }: Props) {
  const total = segments.reduce((sum, s) => sum + Math.max(0, s.value), 0);
  const gap = segments.length > 1 ? GAP : 0;
  let offset = 0;
  const arcs = segments.map((s) => {
    const len = total > 0 ? (Math.max(0, s.value) / total) * C : 0;
    const arc = { ...s, len, start: offset };
    offset += len;
    return arc;
  });

  return (
    <div className="wb-donut" role="img" aria-label={label}>
      <svg viewBox="0 0 100 100" aria-hidden="true">
        <circle className="wb-donut-track" cx="50" cy="50" r={R} />
        {arcs.map((a) => {
          const on = selected === a.key;
          const dim = selected !== null && !on;
          const visible = Math.max(0, a.len - gap);
          return (
            <circle
              key={a.key}
              className={`wb-donut-seg${on ? ' is-on' : ''}${dim ? ' is-dim' : ''}`}
              cx="50"
              cy="50"
              r={R}
              stroke={a.color}
              strokeDasharray={`${visible} ${C - visible}`}
              strokeDashoffset={-(a.start + gap / 2)}
              transform="rotate(-90 50 50)"
              onClick={() => onSelect(on ? null : a.key)}
            >
              <title>{a.label}</title>
            </circle>
          );
        })}
      </svg>
      {children && <div className="wb-donut-center">{children}</div>}
    </div>
  );
}
