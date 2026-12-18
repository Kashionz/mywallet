import { useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { motion, useReducedMotion } from 'motion/react';
import { compactTwd, twdMoney } from '../../../format';
import { easeOutSoft } from '../../../motion';
import type { SimPoint } from '../../../selectors/wealthSim';

export type SimLineKey = 'reallocatedTotal' | 'statusQuoTotal' | 'vtPosition' | 'twPosition' | 'totalPrincipal';

export interface SimLine {
  key: SimLineKey;
  label: string;
  color: string;
  dashed?: boolean;
  /** 主線粗一點 */
  bold?: boolean;
}

interface Props {
  points: readonly SimPoint[];
  lines: readonly SimLine[];
  hidden: ReadonlySet<SimLineKey>;
  /** 遮罩總額時 y 軸與讀數都不寫數字 */
  masked: boolean;
}

/**
 * 第一次畫出來：線與獲利帶由左往右畫開（跟總覽走勢圖同一手法：裁切矩形長開，
 * 虛線的本金不會被 pathLength 的 dasharray 吃掉）。之後拉滑桿、切線條直接換 ——
 * 模擬是使用者邊調邊看，每動一下都重畫只會擋住數字。
 */
const DRAW_IN = { duration: 1, ease: easeOutSoft };

const H = 300;
const PAD = { top: 16, right: 16, bottom: 28, left: 64 };

/** 1／2／2.5／5 × 10^n 的刻度間距，讓 y 軸大約 4–6 格 */
function niceStep(max: number, target = 5): number {
  if (max <= 0) return 1;
  const raw = max / target;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const n = raw / mag;
  return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 2.5 ? 2.5 : n <= 5 ? 5 : 10) * mag;
}

/** y 軸：萬／億，兩三個字就夠，不跟讀數搶 */
export function axisMoney(v: number): string {
  return compactTwd(v);
}

interface SimBox { width: number; height: number; top: number; right: number; bottom: number; left: number }

/** 曲線圖的座標：換算與 y 軸刻度 */
function simGeometry(points: readonly SimPoint[], keys: readonly SimLineKey[], box: SimBox) {
  const n = points.length;
  const innerW = box.width - box.left - box.right;
  const innerH = box.height - box.top - box.bottom;
  const max = Math.max(1, ...points.flatMap((p) => keys.map((k) => p[k])));
  const step = niceStep(max);
  const top = Math.ceil(max / step) * step;
  const x = (i: number) => box.left + (n > 1 ? (i / (n - 1)) * innerW : innerW / 2);
  const y = (v: number) => box.top + innerH - (v / top) * innerH;
  const path = (key: SimLineKey) =>
    points.map((p, i) => `${i === 0 ? 'M' : 'L'}${x(i).toFixed(1)},${y(p[key]).toFixed(1)}`).join('');
  const ticks: number[] = [];
  for (let v = 0; v <= top + step / 2; v += step) ticks.push(v);
  // 獲利帶：重整配置往右、本金往左接回來
  const band =
    n > 1
      ? `${path('reallocatedTotal')}${[...points].reverse().map((p, j) => `L${x(n - 1 - j).toFixed(1)},${y(p.totalPrincipal).toFixed(1)}`).join('')}Z`
      : '';
  return { x, y, path, ticks, band, innerW, innerH };
}

/** 量容器寬度（不用 viewBox 縮放 —— 字會跟著變形） */
function useChartWidth(initial: number, min: number) {
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(initial);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => setWidth(Math.max(min, Math.round(el.clientWidth)));
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [min]);
  return [ref, width] as const;
}

/**
 * 成長模擬的折線圖。手畫 SVG，寬度量容器（不用 viewBox 縮放 —— 字會跟著變形）。
 *
 * 本金是虛線，它跟「重整配置」之間塗一層淡淡的主色：那塊面積就是複利的獲利。
 * 滑過（或方向鍵）顯示那一年各條線的讀數。
 */
export default function SimChart({ points, lines, hidden, masked }: Props) {
  const [wrapRef, width] = useChartWidth(720, 280);
  const [hover, setHover] = useState<number | null>(null);
  const reduce = useReducedMotion();
  // 畫完（或不畫）就拿掉裁切，之後改寬度不會再被裁一次
  const [drawn, setDrawn] = useState(() => Boolean(reduce) || import.meta.env.MODE === 'test');
  const clipId = `simclip${useId().replace(/[^a-zA-Z0-9]/g, '')}`;

  const shown = lines.filter((l) => !hidden.has(l.key));
  const n = points.length;
  const innerW = width - PAD.left - PAD.right;
  const innerH = H - PAD.top - PAD.bottom;

  const geom = useMemo(
    () => simGeometry(points, shown.map((l) => l.key), { ...PAD, width, height: H }),
    // shown 每次 render 是新陣列；用 key 字串判斷真的有沒有變
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [points, shown.map((l) => l.key).join(), width],
  );

  // x 軸標籤：最多 ~8 個，頭尾一定有
  const every = Math.max(1, Math.ceil((n - 1) / 8));
  const xLabels = points.map((_, i) => i).filter((i) => i % every === 0 || i === n - 1);

  const focus = hover !== null && hover < n ? hover : null;
  const pointAt = (e: PointerEvent<SVGSVGElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const px = ((e.clientX - rect.left) / rect.width) * width;
    const i = Math.round(((px - PAD.left) / innerW) * (n - 1));
    setHover(Math.min(n - 1, Math.max(0, i)));
  };
  const onKey = (e: KeyboardEvent<SVGSVGElement>) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    e.preventDefault();
    const cur = focus ?? n - 1;
    setHover(Math.min(n - 1, Math.max(0, cur + (e.key === 'ArrowRight' ? 1 : -1))));
  };

  const showBand = !hidden.has('reallocatedTotal') && !hidden.has('totalPrincipal');
  const tipLeft = focus !== null ? geom.x(focus) > width * 0.6 : false;

  return (
    <div className="sim-chart" ref={wrapRef}>
      <svg
        width={width}
        height={H}
        role="img"
        aria-label={`財富成長曲線，共 ${n - 1} 年。用左右方向鍵逐年查看讀數。`}
        tabIndex={0}
        onPointerMove={pointAt}
        onPointerDown={pointAt}
        onPointerLeave={() => setHover(null)}
        onBlur={() => setHover(null)}
        onKeyDown={onKey}
      >
        {geom.ticks.map((v) => (
          <g key={v}>
            <line className="sim-grid" x1={PAD.left} x2={width - PAD.right} y1={geom.y(v)} y2={geom.y(v)} />
            <text className="sim-axis" x={PAD.left - 10} y={geom.y(v)} textAnchor="end" dominantBaseline="middle">
              {masked ? '•••' : axisMoney(v)}
            </text>
          </g>
        ))}
        {xLabels.map((i) => (
          <text key={i} className="sim-axis" x={geom.x(i)} y={H - 8} textAnchor="middle">
            {i === 0 ? '現在' : `${points[i]!.year}年`}
          </text>
        ))}
        {!drawn && (
          <clipPath id={clipId}>
            <motion.rect
              x={PAD.left - 4}
              y={0}
              height={H}
              initial={{ width: 0 }}
              animate={{ width: innerW + 8 }}
              transition={DRAW_IN}
              onAnimationComplete={() => setDrawn(true)}
            />
          </clipPath>
        )}
        <g clipPath={drawn ? undefined : `url(#${clipId})`}>
          {showBand && <path className="sim-band" d={geom.band} />}
          {shown.map((l) => (
            <path
              key={l.key}
              className={`sim-line${l.bold ? ' bold' : ''}${l.dashed ? ' dashed' : ''}`}
              d={geom.path(l.key)}
              stroke={l.color}
            />
          ))}
        </g>
        {focus !== null && (
          <g className="sim-focus">
            <line x1={geom.x(focus)} x2={geom.x(focus)} y1={PAD.top} y2={PAD.top + innerH} />
            {shown.map((l) => (
              <circle key={l.key} cx={geom.x(focus)} cy={geom.y(points[focus]![l.key])} r={3.5} fill={l.color} />
            ))}
          </g>
        )}
      </svg>
      {focus !== null && (
        <div
          className="sim-tip"
          style={tipLeft ? { right: width - geom.x(focus) + 12 } : { left: geom.x(focus) + 12 }}
          role="status"
        >
          <div className="sim-tip-h">{focus === 0 ? '現在' : `第 ${points[focus]!.year} 年`}</div>
          {shown.map((l) => (
            <div key={l.key} className="sim-tip-r">
              <i style={{ background: l.color }} aria-hidden="true" />
              <span className="k">{l.label}</span>
              <span className="v num">{masked ? '••••••' : twdMoney(points[focus]![l.key])}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
