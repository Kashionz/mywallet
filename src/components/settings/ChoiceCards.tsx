import type { CSSProperties, KeyboardEvent, ReactNode } from 'react';
import { cx } from '../form';

export interface ChoiceCard<T extends string> {
  value: T;
  label: string;
  /** 標籤下的一行小字（可省略） */
  sub?: string;
  /** 卡片上方的示意圖 */
  icon: ReactNode;
  /** 示意圖用的 CSS 變數（例如漲跌色的 --tu／--td） */
  style?: CSSProperties;
}

interface Props<T extends string> {
  options: readonly ChoiceCard<T>[];
  value: T;
  onChange: (v: T) => void;
  'aria-labelledby'?: string;
  'aria-describedby'?: string;
  className?: string;
}

/**
 * 設定頁的圖示選項卡（外觀模式、漲跌色、表格密度）：一張卡一個選項，上面是示意圖、
 * 下面是名稱。語意是 radiogroup：←／→（↑／↓）換選項、Tab 只停在選中那張。
 */
export default function ChoiceCards<T extends string>({ options, value, onChange, className, ...aria }: Props<T>) {
  const idx = Math.max(0, options.findIndex((o) => o.value === value));

  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const step = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 0;
    if (!step) return;
    e.preventDefault();
    const next = options[(idx + step + options.length) % options.length]!;
    onChange(next.value);
    requestAnimationFrame(() => {
      e.currentTarget?.querySelector<HTMLElement>('[aria-checked="true"]')?.focus();
    });
  };

  return (
    <div
      role="radiogroup"
      className={cx('st-cards', className)}
      // 欄數跟選項數一樣：兩個選項（漲跌色）就兩欄靠右，不會留一個空欄在右邊
      style={{ '--n': options.length } as CSSProperties}
      onKeyDown={onKey}
      {...aria}
    >
      {options.map((o) => {
        const on = o.value === value;
        return (
          <button
            key={o.value}
            type="button"
            role="radio"
            aria-checked={on}
            tabIndex={on ? 0 : -1}
            className={cx('st-card', on && 'is-on')}
            style={o.style}
            onClick={() => onChange(o.value)}
          >
            <span className="st-card-art" aria-hidden="true">
              {o.icon}
            </span>
            <span className="st-card-label">{o.label}</span>
            {o.sub && <span className="st-card-sub">{o.sub}</span>}
            <span className="st-card-check" aria-hidden="true">
              <svg viewBox="0 0 24 24">
                <path d="m6 12.5 4 4L18 8.5" />
              </svg>
            </span>
          </button>
        );
      })}
    </div>
  );
}

/* ---------- 示意圖 ---------- */

/** 外觀：迷你視窗（側欄＋幾條內容線），淺色／深色／系統（左右各半） */
export function AppearanceArt({ mode }: { mode: 'light' | 'dark' | 'system' }) {
  const light = { bg: '#ffffff', side: '#f3f6ff', line: '#d6dce6', ink: '#9fb0c6', acc: '#4263df' };
  const dark = { bg: '#191d27', side: '#202531', line: '#424c60', ink: '#5b6c88', acc: '#91adff' };
  const win = (c: typeof light) => (
    <>
      <rect x="0.5" y="0.5" width="71" height="47" rx="7" fill={c.bg} />
      <rect x="0.5" y="0.5" width="20" height="47" rx="7" fill={c.side} />
      <rect x="14" y="0.5" width="6.5" height="47" fill={c.side} />
      <rect x="5" y="7" width="11" height="3" rx="1.5" fill={c.acc} />
      <rect x="5" y="14" width="9" height="2.5" rx="1.25" fill={c.ink} />
      <rect x="5" y="20" width="10" height="2.5" rx="1.25" fill={c.ink} />
      <rect x="27" y="8" width="26" height="5" rx="2.5" fill={c.ink} />
      <rect x="27" y="19" width="38" height="2.5" rx="1.25" fill={c.line} />
      <rect x="27" y="26" width="34" height="2.5" rx="1.25" fill={c.line} />
      <rect x="27" y="33" width="36" height="2.5" rx="1.25" fill={c.line} />
    </>
  );
  return (
    <svg viewBox="0 0 72 48" className="st-art-win">
      {mode === 'system' ? (
        <>
          <defs>
            <clipPath id="st-half-l">
              <rect x="0" y="0" width="36" height="48" />
            </clipPath>
            <clipPath id="st-half-r">
              <rect x="36" y="0" width="36" height="48" />
            </clipPath>
          </defs>
          <g clipPath="url(#st-half-l)">{win(light)}</g>
          <g clipPath="url(#st-half-r)">{win(dark)}</g>
        </>
      ) : (
        win(mode === 'light' ? light : dark)
      )}
      <rect x="0.5" y="0.5" width="71" height="47" rx="7" fill="none" stroke="currentColor" strokeOpacity="0.16" />
    </svg>
  );
}

/** 漲跌色：一根漲、一根跌的 K 棒，加一條小走勢（顏色由卡片的 --tu／--td 決定） */
export function TrendArt() {
  return (
    <svg viewBox="0 0 72 48" className="st-art-trend">
      <path d="M6 36 18 30l9 4 12-12" fill="none" stroke="var(--tu)" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
      <line x1="47" y1="8" x2="47" y2="40" stroke="var(--tu)" strokeWidth="1.8" strokeLinecap="round" />
      <rect x="42" y="13" width="10" height="20" rx="2.5" fill="var(--tu)" />
      <line x1="62" y1="14" x2="62" y2="42" stroke="var(--td)" strokeWidth="1.8" strokeLinecap="round" />
      <rect x="57" y="20" width="10" height="15" rx="2.5" fill="var(--td)" />
    </svg>
  );
}

/** 表格密度：三列，列距依密度不同 */
export function DensityArt({ gap }: { gap: number }) {
  const rows = [0, 1, 2, 3].map((i) => 8 + i * (6 + gap));
  return (
    <svg viewBox="0 0 72 48" className="st-art-density">
      {rows.map((y) => (
        <g key={y}>
          <rect x="8" y={y} width="16" height="3" rx="1.5" fill="currentColor" opacity="0.55" />
          <rect x="30" y={y} width="34" height="3" rx="1.5" fill="currentColor" opacity="0.28" />
        </g>
      ))}
    </svg>
  );
}
