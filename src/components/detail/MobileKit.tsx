import { useId, useRef, useState, type ComponentProps, type CSSProperties, type PointerEvent, type ReactNode } from 'react';
import { Disclosure, cx } from '../form';
import { pct } from '../../format';
import { sparkPath, type Trend } from '../../selectors/holdings';
import type { Row } from './DetailKit';
import { costTicks, RULER_HALF } from './ruler';

/**
 * 手機明細彈出（個股、交易、統計、賣出試算）共用的零件。樣式在 `styles/mx/sheets-detail.css`。
 * 桌機的版面在 `DetailKit.tsx`，兩邊吃同一份資料，各自排版。
 */

/** 彈出的標題：左邊字牌或圖示，右邊名稱＋一行小字 */
export const SheetHead = ({ lead, title, sub }: { lead?: ReactNode; title: ReactNode; sub: ReactNode }) => (
  <div className="mx-shead">
    {lead}
    <div className="mx-shead-t">
      <b>{title}</b>
      <span>{sub}</span>
    </div>
  </div>
);

/** 左標籤、右值。總結列（`strong`）上面多一道線、字大一階 */
export function KvRows({ rows, className }: { rows: readonly Row[]; className?: string }) {
  return (
    <dl className={cx('mx-kv', className)}>
      {rows.map((r) => (
        <div key={r.key} className={cx(r.strong && 'strong', r.text && 'is-text') || undefined}>
          <dt>{r.label}</dt>
          <dd className={r.tone || undefined}>{r.value}</dd>
        </div>
      ))}
    </dl>
  );
}

/** 收據：上半是怎麼算出這個數字，撕線以下（`stub`）是跟這筆有關的紀錄 */
export const Receipt = ({ children, stub }: { children: ReactNode; stub?: ReactNode }) => (
  <div className="mx-receipt">
    <div className="mx-receipt-main">{children}</div>
    {stub && <div className="mx-receipt-stub">{stub}</div>}
  </div>
);

/* ---------- 收合 ---------- */

/** 把元素捲進彈出的內容區：露得出來就不動；比可視區高時對齊它的上緣，從標題開始讀 */
function revealIn(el: HTMLElement) {
  const body = el.closest<HTMLElement>('.modal-body');
  if (!body) return;
  const box = body.getBoundingClientRect();
  const r = el.getBoundingClientRect();
  // 內容區下緣有一段淡出，留 20px 才不會停在淡掉的地方
  const below = r.bottom - (box.bottom - 20);
  if (below <= 0) return;
  const calm = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  body.scrollBy({ top: Math.min(below, r.top - box.top - 8), behavior: calm ? 'auto' : 'smooth' });
}

/**
 * 整張是一面白卡的收合區。跟共用的 `Disclosure` 差兩件事：
 * - `value`（右邊的數字）展開後還在：點開是要看它怎麼來的，數字不能同時消失
 * - 展開的內容自己捲進畫面：停在最下面點開時，內容會整段長在操作列底下，看起來像沒反應
 */
export function Fold({ label, value, className, children }: Pick<ComponentProps<typeof Disclosure>, 'label' | 'className' | 'children'> & { value?: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const reveal = (open: boolean) => {
    const wrap = open ? ref.current?.querySelector('.fm-more-wrap') : null;
    if (!wrap) return;
    // 高度長完才量得到；沒有過渡（減少動態效果）時等下一輪排版
    const ms = Math.max(0, ...getComputedStyle(wrap).transitionDuration.split(',').map((t) => parseFloat(t) * 1000 || 0));
    window.setTimeout(() => ref.current && revealIn(ref.current), ms + 60);
  };
  return (
    <div ref={ref}>
      <Disclosure
        className={cx('mx-fold', className)}
        onOpenChange={reveal}
        label={<><span>{label}</span>{value !== undefined && <span className="mx-fold-v">{value}</span>}</>}
      >
        {children}
      </Disclosure>
    </div>
  );
}

/* ---------- 單價 ---------- */

/** 「US$337.02」→ 幣別縮小、小數調淡。單價的每一位整數都要讀，所以不像總額那樣淡掉尾三位 */
export function PriceText({ text }: { text: string }) {
  const m = /^([^\d−—]*)([\d,]+)(\.\d+)?$/.exec(text);
  if (!m) return <>{text}</>;
  return (
    <>
      {m[1] && <span className="cur">{m[1]}</span>}
      {m[2]}
      {m[3] && <span className="tail">{m[3]}</span>}
    </>
  );
}

/* ---------- 7 日收盤 ---------- */

const W = 100;
const H = 100;
const PAD = 12;

interface PriceTrendProps {
  values: readonly number[];
  tone: Trend;
  /** 每股成本：落在這段走勢附近才畫虛線（離太遠硬畫會把走勢壓成一條直線） */
  avgCost: number;
  /** 均價的字，跟部位卡上寫的同一個 */
  costText: string;
  /** 單價的寫法（跟著這檔的幣別與跳動單位） */
  format: (n: number) => string;
}

/**
 * 7 日收盤的面積圖，出血到彈出的兩側。手指按著滑可以讀每一點的價格。
 * 後端只給收盤價、沒有日期（中間可能缺天），所以寫「前 N 筆收盤」，不寫日期。
 */
export function PriceTrend({ values, tone, avgCost, costText, format }: PriceTrendProps) {
  const id = `mxpt${useId().replace(/[^a-zA-Z0-9]/g, '')}`;
  const last = values.length - 1;
  const [at, setAt] = useState<number | null>(null);
  const min = Math.min(...values);
  const max = Math.max(...values);
  const range = max - min;
  const y = (v: number) => (range === 0 ? H / 2 : PAD + (H - 2 * PAD) * (1 - (v - min) / range));
  const line = sparkPath(values, W, H, PAD);
  const costY = range > 0 && avgCost >= min && avgCost <= max ? y(avgCost) : null;
  const i = at ?? last;
  const x = (i / last) * W;
  const change = min > 0 ? ((values[last]! - values[0]!) / values[0]!) * 100 : null;

  const pick = (e: PointerEvent<HTMLDivElement>) => {
    const box = e.currentTarget.getBoundingClientRect();
    if (box.width === 0) return;
    setAt(Math.min(last, Math.max(0, Math.round(((e.clientX - box.left) / box.width) * last))));
  };

  return (
    <figure className={cx('mx-pt', tone)}>
      <div
        className="mx-pt-plot"
        role="img"
        aria-label={`7 日走勢：${format(values[0]!)} 到 ${format(values[last]!)}，${pct(change)}，最低 ${format(min)}，最高 ${format(max)}`}
        // 在圖上滑是讀數字，不是拖彈出
        onPointerDown={(e) => {
          e.stopPropagation();
          pick(e);
        }}
        onPointerMove={(e) => {
          if (e.pointerType === 'mouse' || at !== null) pick(e);
        }}
        onPointerUp={() => setAt(null)}
        onPointerCancel={() => setAt(null)}
        onPointerLeave={() => setAt(null)}
      >
        <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" aria-hidden="true">
          <linearGradient id={id} x1="0" x2="0" y1="0" y2="1">
            <stop offset="0" stopColor="currentColor" stopOpacity=".3" />
            <stop offset="1" stopColor="currentColor" stopOpacity="0" />
          </linearGradient>
          <path d={`${line} L${W},${H} H0 Z`} fill={`url(#${id})`} />
          {costY !== null && <path className="cost" d={`M0 ${costY}H${W}`} vectorEffect="non-scaling-stroke" />}
          <path className="line" d={line} vectorEffect="non-scaling-stroke" />
        </svg>
        {costY !== null && <span className="mx-pt-cost" style={{ top: `${costY}%` }} aria-hidden="true">均價 {costText}</span>}
        <span className={cx('mx-pt-dot', at !== null && 'is-on')} style={{ left: `${x}%`, top: `${y(values[i]!)}%` }} aria-hidden="true" />
        {at !== null && (
          <span className="mx-pt-tip" style={{ '--x': `${x}%` } as CSSProperties} aria-hidden="true">
            {i === last ? '最新' : `前 ${last - i} 筆收盤`} <b>{format(values[i]!)}</b>
          </span>
        )}
      </div>
      <figcaption>
        <span>7 日收盤</span>
        <span>低 <b>{format(min)}</b></span>
        <span>高 <b>{format(max)}</b></span>
      </figcaption>
    </figure>
  );
}

/* ---------- 成本尺 ---------- */

/**
 * 現價離均價多遠：中間那一根是均價，往右是賺、往左是賠，一格代表固定的幾 %。
 * 每一檔都用同一把尺（只有格距會放大），換著看不用重新找零點。
 */
export function CostRuler({ value, tone }: { value: number; tone: Trend }) {
  const { step, lit } = costTicks(value);
  const path = (from: number, to: number) => {
    let d = '';
    for (let k = from; k <= to; k += 1) if (k !== 0) d += `M${RULER_HALF + k + 0.5} ${k % 10 === 0 ? 7 : 11}V30`;
    return d;
  };
  const on = lit > 0 ? path(1, lit) : lit < 0 ? path(lit, -1) : '';
  const size = RULER_HALF * 2 + 1;
  return (
    <div className="mx-ruler">
      <svg
        viewBox={`0 0 ${size} 32`}
        preserveAspectRatio="none"
        role="img"
        aria-label={`現價${lit === 0 ? '等於' : value > 0 ? '高於' : '低於'}均價 ${pct(Math.abs(value)).replace('+', '')}，一格 ${step}%`}
      >
        <path className="rest" d={path(-RULER_HALF, RULER_HALF)} vectorEffect="non-scaling-stroke" />
        {on && <path className={tone} d={on} vectorEffect="non-scaling-stroke" />}
        <path className="zero" d={`M${RULER_HALF + 0.5} 2V30`} vectorEffect="non-scaling-stroke" />
      </svg>
      <div className="mx-ruler-k" aria-hidden="true">
        <span>低於成本</span>
        <span><b>均價</b>一格 {step}%</span>
        <span>高於成本</span>
      </div>
    </div>
  );
}
