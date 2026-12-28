import { useEffect, useMemo, useRef, type KeyboardEvent, type ReactNode } from 'react';
import { useMediaQuery } from '../../hooks/useMediaQuery';
import { holdingTwdMoney, holdingTwdSigned, pct } from '../../format';
import type { SettingsView } from '../../modalTypes';
import { setHoldingAmountsHidden, useHoldingAmountsHidden } from '../../privacy';
import { holdingCostPl, trendOf } from '../../selectors/holdings';
import {
  APPEARANCES, THEMES, TREND_PALETTES, getTheme, type Appearance, type TrendPalette,
} from '../../theme';
import type { Snapshot } from '../../types';
import {
  DEFAULT_DISPLAY_NAME, DISPLAY_NAME_INPUT_ID, DISPLAY_NAME_MAX, setDisplayName, useDisplayName, useDisplayNameInput,
} from '../../displayName';
import { FormSegmented, TextInput, cx } from '../form';
import { identityStyle } from '../wb/identityStyle';
import { Icon, type IconName } from '../mx/icons';
import { Row, Section, Tile } from '../mx/Kit';
import { HoldingMasked } from '../TotalsPrivacy';
import Avatar from '../shell/Avatar';
import { BrandIcon } from './brandIcons';
import { SectionIcon } from './icons';
import ThemeShot, { shotData } from './ThemeShot';

/** 手機設定的頁首：圓形返回鈕、置中標題。捲動時黏著，返回鈕是離開設定的唯一出口 */
export function MobileHead({ title, backLabel, onBack }: { title: string; backLabel: string; onBack: () => void }) {
  return (
    <header className="mx-set-head">
      <button type="button" className="mx-circle mx-set-back" aria-label={backLabel} onClick={onBack}>
        <Icon name="back" />
      </button>
      <h1>{title}</h1>
    </header>
  );
}

/* ---------- 設定首頁 ---------- */

export interface IndexItem {
  id: SettingsView;
  name: string;
  /** 目前的狀態；null = 還在讀 */
  status: string | null;
  /** 需要處理：離開原本的分組，浮到最上面 */
  alert?: boolean;
}

/** 分組照「設定什麼」分，不照有沒有登入 */
const GROUPS: readonly { title: string; ids: readonly SettingsView[] }[] = [
  { title: '連線', ids: ['connection', 'tdcc', 'binance', 'cloud'] },
  { title: '記帳與資料', ids: ['fees', 'updates', 'export'] },
];

const itemIcon = (id: SettingsView): ReactNode => {
  if (id === 'connection') return <span className="mx-set-pair"><BrandIcon brand="sinopac" /><BrandIcon brand="fubon" /></span>;
  if (id === 'tdcc' || id === 'binance') return <BrandIcon brand={id} />;
  return <SectionIcon id={id} className="mx-i" />;
};

function Item({ item, onOpen }: { item: IndexItem; onOpen: (id: SettingsView) => void }) {
  const status = item.status ?? '讀取中…';
  return (
    <button
      type="button"
      className={cx('mx-set-item', item.alert && 'is-alert')}
      data-st-row={item.id}
      // 名稱與狀態之間補一個停頓，不然會連著唸成「幣安已設定」
      aria-label={`${item.name}，${status}`}
      onClick={() => onOpen(item.id)}
    >
      <span className="ic">{itemIcon(item.id)}</span>
      <span className="mx-set-tx">
        <span className="n">{item.name}</span>
        <span className="s">{item.alert && <i className="mx-set-sign is-warn" aria-hidden="true"><Icon name="alert" /></i>}<span>{status}</span></span>
      </span>
      <Icon name="chevron" className="mx-i go" />
    </button>
  );
}

interface IndexProps {
  items: readonly IndexItem[];
  theme: string;
  appearance: Appearance;
  snapshot: Snapshot | null;
  onOpen: (id: SettingsView) => void;
  onProfile: () => void;
  notice: ReactNode;
}

export function MobileIndex({ items, theme, appearance, snapshot, onOpen, onProfile, notice }: IndexProps) {
  const name = useDisplayName();
  const dark = useDark(appearance);
  const shot = useMemo(() => shotData(snapshot), [snapshot]);
  const alerts = items.filter((i) => i.alert);
  const look = `${APPEARANCES.find((a) => a.id === appearance)!.label}、${getTheme(theme).label}`;
  return (
    <div className="mx-set-index">
      <button type="button" className="mx-set-me" data-st-row="profile" aria-label={`${name}，編輯名稱與頭貼`} onClick={onProfile}>
        <Avatar size="xl" />
        <span className="mx-set-tx">
          <span className="n">{name}</span>
          <span className="s">編輯名稱與頭貼</span>
        </span>
        <Icon name="chevron" className="mx-i go" />
      </button>
      {notice}
      <div className="mx-set-list" role="group" aria-label="設定分類">
        {alerts.length > 0 && (
          <div className="mx-set-group">
            <h2>需要處理</h2>
            <div className="mx-rows">{alerts.map((i) => <Item key={i.id} item={i} onOpen={onOpen} />)}</div>
          </div>
        )}
        <button type="button" className="mx-set-look" data-st-row="main" aria-label={`外觀，${look}`} onClick={() => onOpen('main')}>
          <span className="mx-set-tx">
            <span className="n">外觀</span>
            <span className="s">{look}</span>
          </span>
          <ThemeShot theme={getTheme(theme)} dark={dark} data={shot} />
        </button>
        {GROUPS.map((g) => {
          const rows = g.ids.map((id) => items.find((i) => i.id === id)).filter((i) => i !== undefined && !i.alert);
          return rows.length === 0 ? null : (
            <div className="mx-set-group" key={g.title}>
              <h2>{g.title}</h2>
              <div className="mx-panel mx-set-rows">{rows.map((i) => <Item key={i!.id} item={i!} onOpen={onOpen} />)}</div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

/** 這個外觀設定現在實際是深色嗎。「跟隨系統」時系統一換，縮圖跟著換 */
function useDark(appearance: Appearance): boolean {
  const system = useMediaQuery('(prefers-color-scheme: dark)');
  return appearance === 'system' ? system : appearance === 'dark';
}

/* ---------- 名稱與頭貼 ---------- */

interface ProfileProps {
  avatar: string;
  canUndo: boolean;
  onPick: () => void;
  onRemove: () => void;
  onUndo: () => void;
}

export function MobileProfile({ avatar, canUndo, onPick, onRemove, onUndo }: ProfileProps) {
  const value = useDisplayNameInput();
  // 移除之後那顆鈕就不見了：焦點接到「復原」（復原之後接到「更換圖片」），不要掉到 body
  const acts = useRef<HTMLDivElement>(null);
  const moveFocus = useRef(false);
  useEffect(() => {
    if (!moveFocus.current) return;
    moveFocus.current = false;
    acts.current?.querySelector<HTMLElement>(avatar ? 'button' : 'button:last-child')?.focus();
  }, [avatar]);
  const swap = (run: () => void) => () => {
    moveFocus.current = true;
    run();
  };
  return (
    <div className="mx-set-profile">
      <div className="mx-set-face">
        <Avatar size="xl" />
        <div className="acts" role="group" aria-label="頭貼" ref={acts}>
          <button type="button" className="mx-link" onClick={onPick}>{avatar ? '更換圖片' : '選擇圖片'}</button>
          {avatar && <button type="button" className="mx-link" onClick={swap(onRemove)}>移除</button>}
          {!avatar && canUndo && <button type="button" className="mx-link" onClick={swap(onUndo)}>復原剛移除的頭貼</button>}
        </div>
      </div>
      <div className="mx-set-group">
        <div className="mx-panel mx-set-name">
          <label htmlFor={DISPLAY_NAME_INPUT_ID}>顯示名稱</label>
          <TextInput
            id={DISPLAY_NAME_INPUT_ID}
            value={value}
            maxLength={DISPLAY_NAME_MAX}
            placeholder={DEFAULT_DISPLAY_NAME}
            autoComplete="off"
            spellCheck={false}
            onChange={(e) => setDisplayName(e.target.value)}
          />
          <span className="count" aria-hidden="true">{value.length} / {DISPLAY_NAME_MAX}</span>
        </div>
        <p className="mx-set-foot">只是畫面上的稱呼，改了立即生效。</p>
      </div>
    </div>
  );
}

/* ---------- 外觀 ---------- */

const MODE_ICON: Record<Appearance, IconName> = { system: 'auto', light: 'sun', dark: 'moon' };

interface AppearanceProps {
  theme: string;
  onTheme: (id: string) => void;
  appearance: Appearance;
  onAppearance: (id: Appearance) => void;
  trend: TrendPalette;
  onTrend: (id: TrendPalette) => void;
  snapshot: Snapshot | null;
}

/**
 * 外觀：上面切深淺，下面六張縮圖一起翻過去 —— 選主題時看到的就是換過去的樣子，
 * 不用先按再回首頁確認。
 */
export function MobileAppearance({ theme, onTheme, appearance, onAppearance, trend, onTrend, snapshot }: AppearanceProps) {
  const dark = useDark(appearance);
  const shot = useMemo(() => shotData(snapshot), [snapshot]);
  return (
    <>
      <div className="mx-set-group mx-set-themes">
        <FormSegmented<Appearance>
          aria-label="外觀模式"
          options={APPEARANCES.map((a) => ({ value: a.id, label: <><Icon name={MODE_ICON[a.id]} />{a.label}</> }))}
          value={appearance}
          onChange={onAppearance}
        />
        <div className="mx-set-shots" role="group" aria-label="主題色系">
          {THEMES.map((t) => (
            <button key={t.id} type="button" aria-pressed={theme === t.id} aria-label={t.label} onClick={() => onTheme(t.id)}>
              <span className="frame">
                <ThemeShot theme={t} dark={dark} data={shot} />
                {theme === t.id && <span className="on"><Icon name="check" /></span>}
              </span>
              <span className="n">{t.label}</span>
            </button>
          ))}
        </div>
      </div>
      <Section title="漲跌色" label="漲跌顏色">
        <TrendPick value={trend} dark={dark} onChange={onTrend} />
      </Section>
      <HoldingPrivacy snapshot={snapshot} />
    </>
  );
}

/** 四根漲、四根跌的 K 棒：同一張圖換兩組顏色，比看兩個色塊更快知道差在哪 */
const CANDLES = [
  { x: 6, y: 28, h: 12 }, { x: 18, y: 21, h: 13 }, { x: 30, y: 14, h: 14 }, { x: 42, y: 6, h: 14 },
  { x: 60, y: 6, h: 13 }, { x: 72, y: 13, h: 14 }, { x: 84, y: 21, h: 12 }, { x: 96, y: 27, h: 14 },
];

function TrendPick({ value, dark, onChange }: { value: TrendPalette; dark: boolean; onChange: (id: TrendPalette) => void }) {
  const ref = useRef<HTMLDivElement>(null);
  // 只有兩個選項：任何方向鍵都是換到另一個，並把焦點帶過去
  const onKey = (e: KeyboardEvent) => {
    if (!/^Arrow/.test(e.key)) return;
    e.preventDefault();
    const next = TREND_PALETTES.find((p) => p.id !== value)!;
    onChange(next.id);
    ref.current?.querySelector<HTMLElement>(`[data-value="${next.id}"]`)?.focus();
  };
  return (
    <div className="mx-set-trend" role="radiogroup" aria-label="漲跌色" ref={ref} onKeyDown={onKey}>
      {TREND_PALETTES.map((p) => {
        const on = p.id === value;
        return (
          <button key={p.id} type="button" role="radio" data-value={p.id} aria-checked={on} tabIndex={on ? 0 : -1} onClick={() => onChange(p.id)}>
            <svg viewBox="0 0 110 48" aria-hidden="true">
              {CANDLES.map((c, i) => {
                const color = i < 4 ? (dark ? p.darkUp : p.up) : (dark ? p.darkDown : p.down);
                return (
                  <g key={c.x}>
                    <path d={`M${c.x + 4} ${c.y - 4}v${c.h + 8}`} stroke={color} />
                    <rect x={c.x} y={c.y} width="8" height={c.h} rx="2" fill={color} />
                  </g>
                );
              })}
            </svg>
            <span className="n">{p.label}</span>
            <span className="s">{p.hint}</span>
            {on && <span className="tick" aria-hidden="true"><Icon name="check" /></span>}
          </button>
        );
      })}
    </div>
  );
}

/** 持股金額遮不遮：選項下面放一檔自己的持股，當場看到差別 */
function HoldingPrivacy({ snapshot }: { snapshot: Snapshot | null }) {
  const hide = useHoldingAmountsHidden();
  const top = useMemo(() => {
    if (!snapshot || snapshot.stocks.length === 0) return null;
    const rows = [...snapshot.stocks].sort((a, b) => (b.marketValue ?? 0) - (a.marketValue ?? 0));
    return rows[0]!;
  }, [snapshot]);
  const pl = top && holdingCostPl(top);
  const plPct = pl?.pct == null ? '—' : pct(pl.pct);
  return (
    <Section title="隱私" label="隱私">
      <div className="mx-panel mx-set-priv">
        <div className="mx-set-row">
          <div className="mx-set-tx">
            <span className="n" id="mx-set-priv-l">持股金額</span>
            <span className="s" id="mx-set-priv-d">遮住市值與損益金額，報酬率照常顯示</span>
          </div>
          <div className="mx-set-ctrl">
            <FormSegmented<'show' | 'pct'>
              aria-labelledby="mx-set-priv-l"
              aria-describedby="mx-set-priv-d"
              options={[{ value: 'show', label: '顯示金額' }, { value: 'pct', label: '只看 %' }]}
              value={hide ? 'pct' : 'show'}
              onChange={(v) => setHoldingAmountsHidden(v === 'pct')}
            />
          </div>
        </div>
        {top && pl && (
          <Row
            lead={<Tile text={top.symbol} color={String((identityStyle(top.symbol) as Record<string, string>)['--identity'])} />}
            title={top.name}
            sub="會這樣顯示"
            value={<HoldingMasked>{holdingTwdMoney(top.marketValue)}</HoldingMasked>}
            note={<span className={trendOf(pl.amount)}>{hide ? plPct : holdingTwdSigned(pl.amount)}</span>}
          />
        )}
      </div>
    </Section>
  );
}
