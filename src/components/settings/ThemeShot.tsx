import { useId, type CSSProperties } from 'react';
import { twdMoney } from '../../format';
import { useTotalsHidden } from '../../privacy';
import { categoryTrend } from '../../selectors/mobile';
import { sparkPath } from '../../selectors/holdings';
import { structureSplit } from '../../selectors/overview';
import type { Theme } from '../../theme';
import type { Snapshot, TargetKey } from '../../types';
import { allocateTicks } from '../mx/ticks';

/** 縮圖寬度放不下 100 根，一根＝4% */
const TICKS = 25;

export interface ShotData {
  /** 「NT$3,882,166」去掉幣別；null = 還不知道 */
  amount: string | null;
  trend: number[] | null;
  ticks: { key: TargetKey; count: number }[];
}

/**
 * 縮圖裡的內容：使用者自己的淨資產、7 日走勢與資產比例。
 * 沒有資料就畫「—」與一條虛線，不放假數字。
 */
export function shotData(snap: Snapshot | null): ShotData {
  const segments = snap?.totals ? (structureSplit(snap.totals)?.segments ?? []) : [];
  const counts = allocateTicks(segments.map((s) => s.value), TICKS);
  return {
    amount: snap?.totals ? twdMoney(snap.totals.netWorth).replace('NT$', '') : null,
    trend: snap ? (categoryTrend(snap, 'stock') ?? categoryTrend(snap, 'usStock') ?? categoryTrend(snap, 'crypto')) : null,
    ticks: segments.map((s, i) => ({ key: s.key, count: counts[i]! })),
  };
}

/**
 * 手機上實際會看到的主色。晴藍在手機另外有一組（電光藍／天藍，00-foundation.css），
 * 跟 theme.ts 的桌機值不同，縮圖要畫手機那一組才是真的預覽。
 */
const accentOf = (theme: Theme, dark: boolean): string =>
  theme.id === 'indigo'
    ? dark ? '#93d8f3' : '#3d3af0'
    : (dark ? theme.darkVars['--accent'] : theme.vars['--accent']) ?? theme.swatch;

/** 一張縮小的首頁：大數字、走勢、刻度條、底部分頁列。底色與字色由 `.mx-shot` 依深淺色給 */
export default function ThemeShot({ theme, dark, data }: { theme: Theme; dark: boolean; data: ShotData }) {
  const hidden = useTotalsHidden();
  const fade = `mxt${useId().replace(/[^a-zA-Z0-9]/g, '')}`;
  const amount = hidden ? '••••••' : (data.amount ?? '—');
  const tail = /^(.*?)(,\d{3})$/.exec(amount);
  const size = Math.min(21, 98 / (amount.length * 0.56));
  const line = data.trend ? sparkPath(data.trend, 120, 34, 3) : '';
  let x = 0;
  return (
    <svg
      className={`mx-shot ${dark ? 'is-dark' : 'is-light'}`}
      style={{ '--s-a': accentOf(theme, dark) } as CSSProperties}
      viewBox="0 0 120 160"
      aria-hidden="true"
    >
      <rect className="g" width="120" height="160" />
      <circle className="c" cx="16" cy="15" r="6" />
      <rect className="i" x="26" y="12.5" width="22" height="5" rx="2.5" />
      <rect className="c" x="84" y="9" width="27" height="12" rx="6" />
      <rect className="a" x="10" y="27" width="46" height="13" rx="6.5" />
      <rect className="c" x="60" y="27" width="51" height="13" rx="6.5" />
      <text x="60" y="66" textAnchor="middle" fontSize={size}>
        {tail ? <>{tail[1]}<tspan className="m">{tail[2]}</tspan></> : amount}
      </text>
      <g transform="translate(0 74)">
        {line ? (
          <>
            <linearGradient id={fade} x1="0" x2="0" y1="0" y2="1">
              <stop offset="0" stopOpacity=".4" />
              <stop offset="1" stopOpacity="0" />
            </linearGradient>
            <path d={`${line} L120,38 H0 Z`} fill={`url(#${fade})`} />
            <path className="line" d={line} />
          </>
        ) : (
          <path className="none" d="M0 20H120" />
        )}
      </g>
      <g className="t">
        {data.ticks.length === 0 && <path className="rest" d={Array.from({ length: TICKS }, (_, i) => `M${12 + i * 4} 117V128`).join('')} />}
        {data.ticks.map(({ key, count }) => {
          const from = x;
          x += count;
          return <path key={key} className={`k-${key}`} d={Array.from({ length: count }, (_, i) => `M${12 + (from + i) * 4} 117V128`).join('')} />;
        })}
      </g>
      <path className="c" d="M0 160V150a7 7 0 0 1 7-7H113a7 7 0 0 1 7 7V160Z" />
      <g className="b"><circle cx="18" cy="151.5" r="2.2" /><circle cx="38" cy="151.5" r="2.2" /><circle cx="82" cy="151.5" r="2.2" /><circle cx="102" cy="151.5" r="2.2" /></g>
      <circle className="a" cx="60" cy="146" r="8.5" />
      <path className="o" d="M60 142.6v6.8M56.6 146h6.8" />
    </svg>
  );
}
