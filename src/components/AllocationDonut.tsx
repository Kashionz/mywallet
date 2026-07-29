import { useMemo, useState } from 'react';
import type { Slice } from '../types';
import { money, pct } from '../format';

// 直接引用 CSS 變數，切換主題時圓環會跟著換色，不需要重新 render
const PALETTE = Array.from({ length: 8 }, (_, i) => `var(--chart-${i + 1})`);

interface Props {
  slices: Slice[];
  total: number;
}

export default function AllocationDonut({ slices, total }: Props) {
  const [hover, setHover] = useState<string | null>(null);

  const visible = useMemo(() => slices.filter((s) => s.value > 0), [slices]);

  const R = 80;
  const C = 2 * Math.PI * R;
  const GAP = visible.length > 1 ? 1.6 : 0;

  let offset = 0;
  const arcs = visible.map((s, i) => {
    const frac = total > 0 ? s.value / total : 0;
    const len = Math.max(0, frac * C - GAP);
    const arc = {
      key: s.key,
      color: PALETTE[i % PALETTE.length],
      dash: `${len} ${C - len}`,
      offset: -offset,
    };
    offset += frac * C;
    return arc;
  });

  const focused = visible.find((s) => s.key === hover) ?? null;

  return (
    <div className="donut-wrap">
      <div className="donut">
        <svg width="214" height="214" viewBox="0 0 214 214">
          <circle cx="107" cy="107" r={R} fill="none" stroke="rgba(120,120,128,0.13)" strokeWidth="26" />
          {arcs.map((a) => (
            <circle
              key={a.key}
              cx="107"
              cy="107"
              r={R}
              fill="none"
              stroke={a.color}
              strokeWidth={hover === a.key ? 30 : 26}
              strokeDasharray={a.dash}
              strokeDashoffset={a.offset}
              strokeLinecap="butt"
              style={{
                transition: 'stroke-width 0.18s ease, opacity 0.18s ease',
                opacity: hover && hover !== a.key ? 0.34 : 1,
                cursor: 'pointer',
              }}
              onMouseEnter={() => setHover(a.key)}
              onMouseLeave={() => setHover(null)}
            />
          ))}
        </svg>
        <div className="donut-center">
          <div className="l">{focused ? focused.label : '總資產'}</div>
          <div className="n">{money(focused ? focused.value : total)}</div>
          <div className="u">{focused ? pct(focused.percent).replace('+', '') : 'TWD'}</div>
        </div>
      </div>

      <div className="legend">
        {visible.map((s, i) => (
          <div
            key={s.key}
            className="legend-row"
            onMouseEnter={() => setHover(s.key)}
            onMouseLeave={() => setHover(null)}
          >
            <span className="swatch" style={{ background: PALETTE[i % PALETTE.length] }} />
            <span className="name">{s.label}</span>
            <span className="amt">{money(s.value)}</span>
            <span className="pc">{s.percent.toFixed(1)}%</span>
          </div>
        ))}
        {visible.length === 0 && <div className="empty">尚無資料</div>}
      </div>
    </div>
  );
}
