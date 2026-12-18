import { useId, type ButtonHTMLAttributes, type CSSProperties, type ReactNode } from 'react';
import * as Menu from 'radix-ui/dropdown-menu';
import AnimatedNumber from '../AnimatedNumber';
import { HoldingMasked, Masked } from '../TotalsPrivacy';
import { cx } from '../form';
import { sparkPath, toneClass } from '../../selectors/holdings';
import type { TargetKey } from '../../types';
import { Icon, type IconName } from './icons';
import { allocateTicks, filledTicks } from './ticks';

/**
 * 手機版（≤720px）共用元件。規格與用法見 docs/mobile-redesign-2026-12.md。
 * class 一律 `mx-` 開頭，跟桌機與舊手機樣式完全分開。
 */

/** 資產類別的識別色：刻度、圖例、資產卡同一個顏色（跟著類別，不跟著排名） */
export const ENTITY: Record<TargetKey | 'liability', { color: string; icon: IconName }> = {
  stock: { color: 'var(--ec-stock)', icon: 'trend' },
  usStock: { color: 'var(--ec-us)', icon: 'globe' },
  crypto: { color: 'var(--ec-crypto)', icon: 'coin' },
  cash: { color: 'var(--ec-cash)', icon: 'wallet' },
  liability: { color: 'var(--ink-3)', icon: 'card' },
};

const tint = (color?: string): CSSProperties | undefined => (color ? ({ '--c': color } as CSSProperties) : undefined);

/* ---------- 版面 ---------- */

export const Screen = ({ className, children }: { className?: string; children: ReactNode }) => (
  <div className={cx('mx-screen', className)}>{children}</div>
);

interface SectionProps {
  title: ReactNode;
  /** 標題旁的小字（筆數、月份） */
  meta?: ReactNode;
  /** 標題列右邊：`TextButton`、`PickPill`、`Segmented` */
  action?: ReactNode;
  className?: string;
  /** 省略 = 用標題當區塊名稱 */
  label?: string;
  children: ReactNode;
}

/** 一段內容：標題列在底色上，內容（`Panel`、列、圖）在下面 —— 標題不包進卡片 */
export function Section({ title, meta, action, className, label, children }: SectionProps) {
  const id = useId();
  return (
    <section className={cx('mx-sec', className)} aria-label={label} aria-labelledby={label ? undefined : id}>
      <div className="mx-sec-head">
        <h2 id={id}>{title}</h2>
        {meta !== undefined && <span className="mx-meta">{meta}</span>}
        {action && <span className="mx-sec-act">{action}</span>}
      </div>
      {children}
    </section>
  );
}

export const Panel = ({ className, children }: { className?: string; children: ReactNode }) => (
  <div className={cx('mx-panel', className)}>{children}</div>
);

export const Empty = ({ icon = 'receipt', children, action }: { icon?: IconName; children: ReactNode; action?: ReactNode }) => (
  <div className="mx-empty">
    <span className="mx-dot"><Icon name={icon} /></span>
    <p>{children}</p>
    {action}
  </div>
);

/* ---------- 主數字 ---------- */

/**
 * 「NT$1,856,643」→ 幣別縮小、最後三位調淡：一眼先讀到前面幾位。文字內容不變，報讀器與測試照舊。
 * 整數不到 6 位（「NT$12,345」）就不調淡：前面只剩一兩位，淡掉一半反而像數字少了一截。
 */
export function moneyParts(text: string): ReactNode {
  const m = /^([+−]?)(NT\$|[A-Z]{3} )([\d,]+?)((?:,\d{3})?(?:\.\d+)?)$/.exec(text);
  if (!m) return text;
  const intDigits = (m[3] + m[4].split('.')[0]).replace(/,/g, '').length;
  return (
    <>
      {m[1] && <span className="sign">{m[1]}</span>}
      <span className="cur">{m[2]}</span>
      {m[3]}
      {intDigits < 6 ? m[4] : <span className="tail">{m[4]}</span>}
    </>
  );
}

interface BigAmountProps {
  /** null = 還不知道，顯示「—」（不是 0） */
  value: number | null;
  signed?: boolean;
  /** 輪詢更新時旁邊淡入變化量（淨資產、市值） */
  delta?: boolean;
  /** 'total' 跟「隱藏總資產」；'holding' 再加「持股只看 %」；'none' 不遮 */
  mask?: 'total' | 'holding' | 'none';
  /** 「另一個數字」（換帳戶、換月份）要換 key，不然會從舊值滾過來 */
  animKey?: string;
}

/** 頁面的主數字。字級依位數自動縮到一行放得下 */
export function BigAmount({ value, signed = false, delta = false, mask = 'total', animKey }: BigAmountProps) {
  const digits = value === null ? 6 : Math.max(6, String(Math.round(Math.abs(value))).length);
  // 負的淨資產沒有 signed 也帶負號：少算這一格，七位數在 320 寬會壓進右邊留白
  const len = digits + Math.floor((digits - 1) / 3) * 0.45 + 1.7 + (signed || (value !== null && value < 0) ? 0.5 : 0);
  const body =
    value === null ? '—' : <AnimatedNumber key={animKey} value={value} signed={signed} delta={delta} render={moneyParts} />;
  return (
    <div className="mx-big" style={{ '--len': len.toFixed(2) } as CSSProperties}>
      {mask === 'none' ? body : mask === 'holding' ? <HoldingMasked><Masked>{body}</Masked></HoldingMasked> : <Masked>{body}</Masked>}
    </div>
  );
}

interface HeroProps {
  /** 這個數字是什麼（「淨資產」「持股市值」） */
  label: ReactNode;
  big: ReactNode;
  align?: 'center' | 'start';
  /** 區塊的無障礙名稱。省略 = `label` 那幾個字；旁邊已經寫了月份、畫面上不重複時用 */
  name?: string;
  /** 數字底下：`Delta`、`Figures`、一行小字 */
  children?: ReactNode;
  className?: string;
}

export function Hero({ label, big, align = 'start', name, children, className }: HeroProps) {
  return (
    <section className={cx('mx-hero', `is-${align}`, className)} aria-label={name ?? (typeof label === 'string' ? label : undefined)}>
      <div className="mx-hero-label">{label}</div>
      {big}
      {children}
    </section>
  );
}

/** 變化膠囊：箭頭 ＋ 金額 ＋ 百分比。只給漲跌與損益（會上漲跌色）；中性的變化用 tone="flat" */
export function Delta({ label, value, sub, tone = 'flat', metric }: {
  label?: string;
  value: ReactNode;
  sub?: ReactNode;
  tone?: 'up' | 'down' | 'flat';
  metric?: string;
}) {
  return (
    <span className={`mx-delta${toneClass(tone)}`} data-metric={metric}>
      {label && <span className="k">{label}</span>}
      {tone !== 'flat' && (
        <svg viewBox="0 0 10 8" aria-hidden="true"><path d={tone === 'up' ? 'M5 1 9 7H1Z' : 'M5 7 1 1h8Z'} /></svg>
      )}
      <b>{value}</b>
      {sub && <span className="s">{sub}</span>}
    </span>
  );
}

export interface Figure { key: string; label: ReactNode; value: ReactNode; note?: ReactNode; tone?: 'up' | 'down' | 'warn' | 'flat' }

/** 一排 2～3 個次要數字（髮絲線隔開） */
export const Figures = ({ items, className }: { items: readonly Figure[]; className?: string }) => (
  <dl className={cx('mx-figs', className)}>
    {items.map((f) => (
      <div key={f.key} data-metric={f.key}>
        <dt>{f.label}</dt>
        <dd className={toneClass(f.tone).trim() || undefined}>{f.value}</dd>
        {f.note && <dd className="note">{f.note}</dd>}
      </div>
    ))}
  </dl>
);

/* ---------- 列 ---------- */

export const IconDot = ({ name, color, className }: { name: IconName; color?: string; className?: string }) => (
  <span className={cx('mx-dot', className)} style={tint(color)} aria-hidden="true"><Icon name={name} /></span>
);

/**
 * 持股的方形字牌：代號（台股 4 碼、美股代號），底色固定跟著代號。7 個字以上折成兩行；
 * 再長就用刪節號收尾 —— 直接切斷的「1000SH」看起來像另一個代號。
 */
export const Tile = ({ text, color }: { text: string; color?: string }) => (
  <span className="mx-tile" style={tint(color)} data-len={Math.min(text.length, 7)} aria-hidden="true">
    {text.length > 8 ? `${text.slice(0, 7)}…` : text}
  </span>
);

interface RowProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'title' | 'value'> {
  lead?: ReactNode;
  title: ReactNode;
  sub?: ReactNode;
  /** 名稱與數字中間（走勢縮圖） */
  mid?: ReactNode;
  value?: ReactNode;
  note?: ReactNode;
}

/** 清單的一列，每列自己是一張小卡。有 onClick 是按鈕，沒有是 div */
export function Row({ lead, title, sub, mid, value, note, className, onClick, ...rest }: RowProps) {
  const body = (
    <>
      {lead}
      <span className="mx-row-who">
        <span className="t">{title}</span>
        {sub && <span className="s">{sub}</span>}
      </span>
      {mid}
      {(value !== undefined || note !== undefined) && (
        <span className="mx-row-val">
          <span className="v">{value}</span>
          {note && <span className="n">{note}</span>}
        </span>
      )}
    </>
  );
  return onClick ? (
    <button type="button" {...rest} className={cx('mx-row', className)} onClick={onClick}>{body}</button>
  ) : (
    <div className={cx('mx-row', className)} aria-label={rest['aria-label']}>{body}</div>
  );
}

export const Rows = ({ label, className, children }: { label?: string; className?: string; children: ReactNode }) => (
  <div className={cx('mx-rows', className)} role={label ? 'group' : undefined} aria-label={label}>{children}</div>
);

/** 7 日走勢縮圖：線 ＋ 往下淡出的面積 */
export function Spark({ values, tone = 'flat', width = 64, height = 30, className }: {
  values: readonly number[] | null;
  tone?: 'up' | 'down' | 'flat' | 'plain';
  width?: number;
  height?: number;
  className?: string;
}) {
  const id = `mxs${useId().replace(/[^a-zA-Z0-9]/g, '')}`;
  const path = values ? sparkPath(values, width, height, 4) : '';
  return (
    <span className={cx('mx-spark', tone, className)} aria-hidden="true">
      {path && (
        <svg viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none">
          <linearGradient id={id} x1="0" x2="0" y1="0" y2="1">
            <stop offset="0" stopColor="currentColor" stopOpacity=".34" />
            <stop offset="1" stopColor="currentColor" stopOpacity="0" />
          </linearGradient>
          <path d={`${path} L${width},${height} H0 Z`} fill={`url(#${id})`} />
          <path d={path} fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
        </svg>
      )}
    </span>
  );
}

/* ---------- 刻度 ---------- */

export interface TickPart { key: string; label: string; value: number; color: string }

interface TickBarProps {
  parts: readonly TickPart[];
  /** 報讀器唸的整句（「資產組成：台股 73.6%、現金 26.4%」） */
  label: string;
  /** 正在看的那一段：整段站高、其他的矮一截 */
  active?: string | null;
  onPick?: (key: string) => void;
  className?: string;
}

/** 比例條一列幾顆：一顆 4%，在 320 寬的手機上還有 9px，數得出來也點得到 */
export const DOTS = 25;

/**
 * 比例條：一列 {@link DOTS} 顆圓點，一顆 4%。不到一顆的類別也至少一顆，合計永遠是一整列。
 * 選中的那一類圓點一顆接一顆往上下拉成直立小膠囊，其他類調淡；寬度不變，不會擠到隔壁。
 * 點哪一類就選哪一類（感應區是整組，不用點準一顆）。
 */
export function TickBar({ parts, label, active = null, onPick, className, total = DOTS }: TickBarProps & { total?: number }) {
  const counts = allocateTicks(parts.map((p) => p.value), total);
  return (
    <div
      className={cx('mx-dots', active !== null && 'has-active', className)}
      role="img"
      aria-label={label}
      style={{ '--n': total } as CSSProperties}
    >
      {parts.map((p, i) => counts[i]! > 0 && (
        <span
          key={p.key}
          data-seg={p.key}
          className={cx('mx-dots-grp', p.key === active && 'on')}
          style={tint(p.color)}
          onClick={onPick && (() => onPick(p.key))}
        >
          {Array.from({ length: counts[i]! }, (_, k) => <i key={k} style={{ '--k': k } as CSSProperties} />)}
        </span>
      ))}
    </div>
  );
}

/**
 * 刻度盤：一圈 100 根，一根＝1%。中間放這一圈在講的數字。
 * `marks`：外圈的小點（例如目標配置的分界，0..100）。
 * `ring`：外圈 100 顆小點，拿另一組比例來比（目標配置）。有 `active` 時外圈會轉到
 * 那一類的起點跟內圈對齊 —— 兩邊尾端差幾格就是差幾 %，用數的就知道。
 */
export function TickDial({ parts, label, active = null, onPick, marks = [], ring, children, className }: TickBarProps & {
  marks?: readonly number[];
  ring?: readonly TickPart[];
  children?: ReactNode;
}) {
  const counts = allocateTicks(parts.map((p) => p.value));
  const spoke = (i: number, r0: number, r1: number) => {
    const a = ((i + 0.5) / 100) * Math.PI * 2 - Math.PI / 2;
    const p = (r: number) => `${(100 + Math.cos(a) * r).toFixed(2)} ${(100 + Math.sin(a) * r).toFixed(2)}`;
    return `M${p(r0)}L${p(r1)}`;
  };
  const empty = counts.every((c) => c === 0);
  const ringCounts = ring ? allocateTicks(ring.map((p) => p.value)) : [];
  const startOf = (list: readonly TickPart[], n: readonly number[]) =>
    n.slice(0, Math.max(0, list.findIndex((p) => p.key === active))).reduce((a, c) => a + c, 0);
  const turn = ring ? (startOf(parts, counts) - startOf(ring, ringCounts)) * 3.6 : 0;
  let ringAt = 0;
  let at = 0;
  return (
    <div className={cx('mx-dial', className)}>
      <svg viewBox="0 0 200 200" role="img" aria-label={label} className={active !== null ? 'has-active' : undefined}>
        {empty && <path className="rest" d={Array.from({ length: 100 }, (_, i) => spoke(i, 70, 92)).join('')} />}
        {parts.map((p, i) => {
          const from = at;
          at += counts[i]!;
          const on = p.key === active;
          let d = '';
          for (let k = from; k < at; k += 1) d += spoke(k, on ? 66 : 72, on ? 96 : 91);
          return (
            <path key={p.key} d={d} className={on ? 'on' : undefined} data-seg={p.key} style={{ color: p.color }} onClick={onPick && (() => onPick(p.key))} />
          );
        })}
        {ring && (
          <g className="ring" style={{ transform: `rotate(${turn}deg)`, transformOrigin: '100px 100px' }}>
            {ring.map((p, i) => {
              const from = ringAt;
              ringAt += ringCounts[i]!;
              let d = '';
              for (let k = from; k < ringAt; k += 1) d += spoke(k, 102, 102.01);
              return <path key={p.key} d={d} className={p.key === active ? 'on' : undefined} style={{ color: p.color }} />;
            })}
          </g>
        )}
        {marks.map((m, i) => {
          const a = (m / 100) * Math.PI * 2 - Math.PI / 2;
          return <circle key={i} className="mark" cx={100 + Math.cos(a) * 98} cy={100 + Math.sin(a) * 98} r="1.8" />;
        })}
      </svg>
      <div className="mx-dial-in">{children}</div>
    </div>
  );
}

/**
 * 進度：`total` 顆圓頭小膠囊裡亮幾顆（貸款一期一顆、距離繳款一天一顆）。
 * 顆數多的時候膠囊跟著變細、縫也變窄，一整排永遠剛好放滿。
 */
export function TickMeter({ value, max, total = 50, color, label, className }: {
  value: number;
  max: number;
  total?: number;
  color?: string;
  label: string;
  className?: string;
}) {
  const n = filledTicks(value, max, total);
  return (
    <span className={cx('mx-meter', className)} role="img" aria-label={label} style={{ ...tint(color), '--n': total } as CSSProperties}>
      {Array.from({ length: total }, (_, i) => <i key={i} className={i < n ? 'f' : undefined} />)}
    </span>
  );
}

/* ---------- 控制 ---------- */

export const TextButton = ({ className, ...rest }: ButtonHTMLAttributes<HTMLButtonElement>) => (
  <button type="button" {...rest} className={cx('mx-link', className)} />
);

/** 一項動作（個股明細的「管理」那一排） */
export interface QuickAction { key: string; label: string; icon: IconName; onSelect: () => void; disabled?: boolean; primary?: boolean }

interface PickPillProps<T extends string> {
  label: string;
  value: T;
  options: readonly { value: T; label: string }[];
  onChange: (value: T) => void;
  /** 膠囊上的字（省略 = 選中項的名稱） */
  text?: ReactNode;
  icon?: IconName;
}

/** 選單離螢幕邊留多少。底下多留一條分頁列的高度，最後一項才不會壓在＋鈕上 */
const MENU_PADDING = { top: 12, right: 12, bottom: 86, left: 12 };

/**
 * 選項多到要在選單裡捲時，打開就看得到打勾的是哪一筆。
 * 等一格：選單定好位置才知道自己多高。鍵盤打開的，焦點也放在那一筆，上下鍵從那裡開始。
 */
const showChecked = (menu: HTMLElement | null) => {
  if (!menu) return;
  requestAnimationFrame(() => {
    const on = menu.querySelector<HTMLElement>('[aria-checked="true"]');
    if (!on || menu.scrollHeight <= menu.clientHeight) return;
    const focused = document.activeElement;
    if (focused !== menu && menu.contains(focused)) on.focus({ preventScroll: true });
    menu.scrollTop += on.getBoundingClientRect().top - menu.getBoundingClientRect().top - (menu.clientHeight - on.offsetHeight) / 2;
  });
};

/** 下拉膠囊：一組 3 個以上、不常切的選項（排序、期間） */
export function PickPill<T extends string>({ label, value, options, onChange, text, icon }: PickPillProps<T>) {
  const current = options.find((o) => o.value === value);
  return (
    <Menu.Root modal={false}>
      <Menu.Trigger asChild>
        <button type="button" className="mx-pick" aria-label={`${label}：${current?.label ?? ''}`}>
          {icon && <Icon name={icon} />}
          <span>{text ?? current?.label}</span>
          <Icon name="down" className="mx-i caret" />
        </button>
      </Menu.Trigger>
      <Menu.Portal>
        <Menu.Content ref={showChecked} className="wb-menu mobile mx-menu" align="end" sideOffset={6} collisionPadding={MENU_PADDING}>
          <Menu.RadioGroup value={value} onValueChange={(v) => onChange(v as T)}>
            {options.map((o) => (
              <Menu.RadioItem key={o.value} value={o.value} className="wb-menu-item">
                {o.label}
                <Menu.ItemIndicator><Icon name="check" /></Menu.ItemIndicator>
              </Menu.RadioItem>
            ))}
          </Menu.RadioGroup>
        </Menu.Content>
      </Menu.Portal>
    </Menu.Root>
  );
}
