import type { ReactNode } from 'react';
import type { SubDef, SubId } from '../../nav';
import { GearGlyph, RefreshGlyph } from '../../navIcons';
import { toneClass } from '../../selectors/holdings';
import MoreMenu, { type MoreItem } from '../wb/MoreMenu';

/**
 * 手機頂部：eyebrow ＋ 設定齒輪、主數字、兩個 KPI、子頁 segmented。
 *
 * 設計稿只有齒輪；「立即更新」是既有功能，手機沒有窄軌可放，所以擺在齒輪旁邊。
 */

export interface HeroKpi {
  key: string;
  value: ReactNode;
  caption: string;
  /** 'up' / 'down' 套漲跌色；省略 = 主文字色 */
  tone?: 'up' | 'down' | 'flat';
}

interface Props {
  eyebrow: string;
  big: ReactNode;
  kpis: readonly HeroKpi[];
  subs: readonly SubDef[];
  sub: SubId;
  onSub: (sub: SubId) => void;
  busy: boolean;
  onRefresh: () => void;
  onSettings?: () => void;
  alert?: boolean;
  /** 目前子頁的額外動作（同步庫存、新增持股、新增帳戶…）；空的就不顯示 ⋯ */
  more?: readonly MoreItem[];
}

export default function MobileHero({
  eyebrow,
  big,
  kpis,
  subs,
  sub,
  onSub,
  busy,
  onRefresh,
  onSettings,
  alert = false,
  more = [],
}: Props) {
  return (
    <header className="m-hero">
      <div className="m-hero-top">
        <span className="m-eyebrow">{eyebrow}</span>
        <span className="m-hero-actions">
          <MoreMenu items={more} triggerClassName="m-round-btn" mobile />
          <button
            type="button"
            className="m-round-btn"
            title="立即更新"
            aria-label="立即更新"
            onClick={onRefresh}
            disabled={busy}
          >
            <RefreshGlyph className={busy ? 'spin' : undefined} />
          </button>
          {onSettings && (
            <button
              type="button"
              className="m-round-btn"
              title="設定"
              aria-label="設定"
              onClick={onSettings}
            >
              <GearGlyph />
              {alert && <span className="alert-dot" aria-label="雲端同步異常" />}
            </button>
          )}
        </span>
      </div>
      <div className="m-big">{big}</div>
      {kpis.length > 0 && (
        <div className="m-kpis">
          {kpis.map((k) => (
            <span key={k.key} className="m-kpi">
              <span className={`v${toneClass(k.tone)}`}>{k.value}</span>
              <span className="s">{k.caption}</span>
            </span>
          ))}
        </div>
      )}
      <nav className="m-seg" aria-label="子頁">
        {subs.map((s) => (
          <button
            key={s.id}
            type="button"
            aria-current={s.id === sub ? 'page' : undefined}
            onClick={() => onSub(s.id)}
          >
            {s.label}
          </button>
        ))}
      </nav>
    </header>
  );
}
