import { useMemo } from 'react';
import { motion } from 'motion/react';
import type { Slice } from '../types';
import { money, pct } from '../format';
import { usePointerFocus } from '../hooks/usePointerFocus';
import { pathDraw, listTween, staggerDelay } from '../motion';
import AnimatedNumber from './AnimatedNumber';

// 直接引用 CSS 變數，切換主題時圓環會跟著換色，不需要重新 render
const PALETTE = Array.from({ length: 8 }, (_, i) => `var(--chart-${i + 1})`);

interface Props {
  slices: Slice[];
  total: number;
}

export default function AllocationDonut({ slices, total }: Props) {
  const { focus, setFocus, clear, bind } = usePointerFocus<string>();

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
      len,
      offset: -offset,
      empty: C - len,
    };
    offset += frac * C;
    return arc;
  });

  const focused = visible.find((s) => s.key === focus) ?? null;
  const centerValue = focused ? focused.value : total;

  return (
    <div className="donut-wrap">
      <div className="donut">
        <svg width="214" height="214" viewBox="0 0 214 214">
          <circle
            cx="107"
            cy="107"
            r={R}
            fill="none"
            stroke="rgba(120,120,128,0.13)"
            strokeWidth="26"
          />
          {arcs.map((a, i) => {
            const ptr = bind(a.key);
            return (
              <motion.circle
                key={a.key}
                cx="107"
                cy="107"
                r={R}
                fill="none"
                stroke={a.color}
                strokeWidth={focus === a.key ? 30 : 26}
                strokeLinecap="butt"
                initial={{ strokeDasharray: `0 ${C}`, strokeDashoffset: a.offset }}
                animate={{
                  strokeDasharray: `${a.len} ${a.empty}`,
                  strokeDashoffset: a.offset,
                }}
                transition={{ ...pathDraw, delay: 0.06 + i * 0.06 }}
                style={{
                  transition: 'stroke-width 0.18s ease, opacity 0.18s ease',
                  opacity: focus && focus !== a.key ? 0.34 : 1,
                  cursor: 'pointer',
                }}
                onMouseEnter={ptr.onMouseEnter}
                onMouseLeave={ptr.onMouseLeave}
                onClick={ptr.onClick}
                tabIndex={0}
                role="button"
                aria-label={`${visible[i]?.label ?? a.key} ${pct(visible[i]?.percent ?? 0)}`}
                aria-pressed={focus === a.key}
                onFocus={() => setFocus(a.key)}
                onBlur={clear}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    ptr.onClick();
                  }
                }}
              />
            );
          })}
        </svg>
        <div className="donut-center">
          <div className="l">{focused ? focused.label : '總資產'}</div>
          <div className="n">
            <AnimatedNumber value={centerValue} />
          </div>
          <div className="u">{focused ? pct(focused.percent).replace('+', '') : 'TWD'}</div>
        </div>
      </div>

      <div className="legend">
        {visible.map((s, i) => {
          const ptr = bind(s.key);
          return (
            <motion.button
              key={s.key}
              type="button"
              className="legend-row"
              data-focus={focus === s.key || undefined}
              aria-label={`${s.label} ${pct(s.percent)}`}
              aria-pressed={focus === s.key}
              onMouseEnter={ptr.onMouseEnter}
              onMouseLeave={ptr.onMouseLeave}
              onClick={ptr.onClick}
              onFocus={() => setFocus(s.key)}
              onBlur={clear}
              initial={{ opacity: 0, x: 8 }}
              animate={{ opacity: 1, x: 0 }}
              transition={{ ...listTween, delay: staggerDelay(i, 0.04, 0.3) }}
            >
              <span className="swatch" style={{ background: PALETTE[i % PALETTE.length] }} />
              <span className="name">{s.label}</span>
              <span className="amt">{money(s.value)}</span>
              <span className="pc">{s.percent.toFixed(1)}%</span>
            </motion.button>
          );
        })}
        {visible.length === 0 && <div className="empty">尚無資料</div>}
      </div>
    </div>
  );
}
