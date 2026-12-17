import type { ReactNode } from 'react';
import type { SubDef, SubId } from '../../nav';
import { RefreshGlyph } from '../../navIcons';
import Avatar from './Avatar';
import { toneClass } from '../../selectors/holdings';
import { Masked, TotalsToggle } from '../TotalsPrivacy';
import MoreMenu, { type MoreItem } from '../wb/MoreMenu';
import SegThumb from '../wb/SegThumb';

/**
 * 手機頂部依序顯示標題與帳號頭像、子頁切換、主數字與關鍵指標。
 *
 * 右上角原本是齒輪，換成帳號頭像：手機上也看得到自己取的名稱與頭貼（電腦版在側欄左下）。
 * 無障礙名稱照舊是「設定」。「立即更新」是既有功能，手機沒有窄軌可放，所以擺在頭像旁邊。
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
  /** 總額隱藏按鈕（眼睛）是否顯示 */
  showTotalsToggle?: boolean;
  /** 眼睛按鈕的無障礙主題名稱（總資產／市值／可動用現金／本月淨流入） */
  totalsSubject?: string;
  /** KPI 底下的一行小字（總覽：「自上次查看」）；沒有就不佔位 */
  note?: ReactNode;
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
  showTotalsToggle = true,
  totalsSubject,
  note,
}: Props) {
  const subject = totalsSubject ?? (sub === 'holdings' ? '市值' : '總資產');
  return (
    <header className="m-hero">
      <div className="m-hero-top">
        {/* 手機唯一的頁首：螢幕報讀器用標題跳轉時從這裡開始 */}
        <h1 className="m-eyebrow">{eyebrow}</h1>
        <span className="m-hero-actions">
          {showTotalsToggle && <TotalsToggle className="m-round-btn" subject={subject} />}
          <MoreMenu items={more} triggerClassName="m-round-btn" mobile />
          {/* 更新中不用 disabled：按下去之後鈕變 disabled，焦點會掉到 body */}
          <button
            type="button"
            className="m-round-btn"
            title="立即更新"
            aria-label="立即更新"
            aria-disabled={busy || undefined}
            aria-busy={busy || undefined}
            onClick={() => {
              if (!busy) onRefresh();
            }}
          >
            <RefreshGlyph className={busy ? 'spin' : undefined} />
          </button>
          {onSettings && (
            <button
              type="button"
              className="m-round-btn m-avatar-btn"
              title={alert ? '設定（雲端同步已連續失敗超過 30 分鐘）' : '設定'}
              aria-label={alert ? '設定（雲端同步異常）' : '設定'}
              data-focus-key="settings"
              onClick={onSettings}
            >
              <Avatar />
              {alert && <span className="alert-dot" aria-hidden="true" />}
            </button>
          )}
        </span>
      </div>
      <nav className="m-seg" aria-label="子頁">
        <SegThumb activeSelector='[aria-current="page"]' dep={sub} />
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
      <div className="m-summary">
        <div className="m-big">
          <Masked>{big}</Masked>
        </div>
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
        {note}
      </div>
    </header>
  );
}
