import { type JSX, type ReactNode } from 'react';
import { MOBILE_GROUPS, type Group } from '../../nav';
import { GroupGlyph, PlusGlyph, RefreshGlyph } from '../../navIcons';
import { scrollBehavior } from '../mx/scroll';
import { useMenuShield } from '../mx/useMenuShield';
import MoreMenu, { type MoreItem } from '../wb/MoreMenu';
import { TotalsToggle } from '../TotalsPrivacy';
import RelativeTime from '../RelativeTime';
import Avatar from './Avatar';
import type { ConnState } from './QuoteStatus';

/**
 * 手機殼層（≤720px）：頁首（頭像＝設定、群組名稱與資料新舊、動作膠囊）→ 內容 → 底部分頁列。
 * 手機只拿來看資產：三個分頁各一頁，沒有子頁。頁首跟著內容捲走，長清單把高度讓給資料。
 */

/** 再點一次目前的分頁：捲回頂端（頁首跟著內容捲走，這是回去最短的路） */
const toTop = () => document.getElementById('main')?.scrollTo?.({ top: 0, behavior: scrollBehavior() });

interface TopBarProps {
  title: string;
  /** 「永豐金行情」「本機未連線」 */
  sourceLabel: string;
  connState: ConnState;
  updatedAt: number;
  failed?: boolean;
  busy: boolean;
  onRefresh: () => void;
  onSettings: () => void;
  /** 雲端同步連續失敗：頭像上一個紅點 */
  alert?: boolean;
  /** 眼睛遮的是哪個數字（總資產／市值／可動用現金／本月淨流入） */
  totalsSubject: string;
  /** 目前子頁的其他動作；空的就不顯示 ⋯ */
  more: readonly MoreItem[];
}

export function MobileTopBar({ title, sourceLabel, connState, updatedAt, failed, busy, onRefresh, onSettings, alert, totalsSubject, more }: TopBarProps) {
  useMenuShield();
  /*
   * 還沒拿到第一份資料：不知道能不能記帳、有沒有其他動作。⋯ 與底部的「＋」先留著位置
   * （底部那格靠 CSS 看 `.is-waiting`），資料回來時旁邊的鈕不會從手指底下移開。
   */
  const waiting = updatedAt === 0;
  return (
    <header className={`mx-top${waiting ? ' is-waiting' : ''}`}>
      <button
        type="button"
        className="mx-avatar"
        title={alert ? '設定（雲端同步已連續失敗超過 30 分鐘）' : '設定'}
        aria-label={alert ? '設定（雲端同步異常）' : '設定'}
        data-focus-key="settings"
        onClick={onSettings}
      >
        <Avatar />
        {alert && <span className="alert-dot" aria-hidden="true" />}
      </button>
      <div className="mx-top-t">
        <h1>{title}</h1>
        {/* 「連線中…」是正常的開機過程，不用錯誤色；確定連不上才變紅 */}
        <span className={`mx-conn is-${waiting && !failed ? 'pending' : connState}`}>
          {connState !== 'live' && <span className="state">{sourceLabel}</span>}
          {(connState === 'live' || updatedAt > 0) && (
            <span className="when">
              <RelativeTime timestamp={updatedAt} prefix="" tickMs={5_000} failed={failed} />
              {updatedAt > 0 && '更新'}
            </span>
          )}
        </span>
      </div>
      <div className="mx-top-acts">
        <TotalsToggle className="mx-tool" subject={totalsSubject} />
        <button
          type="button"
          className="mx-tool"
          title="立即更新"
          aria-label="立即更新"
          // 更新中不用 disabled：焦點會掉到 body
          aria-disabled={busy || undefined}
          aria-busy={busy || undefined}
          onClick={() => {
            if (!busy) onRefresh();
          }}
        >
          <RefreshGlyph className={busy ? 'mx-i spin' : 'mx-i'} />
        </button>
        <MoreMenu items={more} triggerClassName="mx-tool mx-more" mobile />
        {waiting && more.length === 0 && <span className="mx-tool" aria-hidden="true" />}
      </div>
    </header>
  );
}

/** 選中的分頁換成同一個圖形的實心版：不只靠顏色分辨目前在哪 */
const SOLID: Partial<Record<Group, JSX.Element>> = {
  overview: (
    <>
      <rect x="3" y="3" width="8" height="8" rx="2.4" /><rect x="13" y="3" width="8" height="8" rx="2.4" />
      <rect x="3" y="13" width="8" height="8" rx="2.4" /><rect x="13" y="13" width="8" height="8" rx="2.4" />
    </>
  ),
  invest: (
    <>
      <path className="ln" d="M3.5 13 9 7.8l3.5 3.2L20 3.8M15.2 3.8H20v4.6" />
      <path d="M3 18.6 9 13.4l2.8 2.6a1.4 1.4 0 0 0 1.5.2L21 12.6V19a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z" />
    </>
  ),
  funds: <path fillRule="evenodd" d="M5.5 3H17a2.5 2.5 0 0 1 2.5 2.5v1.3A2.8 2.8 0 0 1 21.5 9.5V10H17.5a3.5 3.5 0 0 0 0 7h4v1.5A2.5 2.5 0 0 1 19 21H5.5A2.5 2.5 0 0 1 3 18.5v-13A2.5 2.5 0 0 1 5.5 3Zm0 1.8a.7.7 0 0 0 0 1.7h12V5.5a.7.7 0 0 0-.7-.7ZM17.5 11.8h4v3.4h-4a1.7 1.7 0 0 1 0-3.4Z" />,
};

interface TabBarProps {
  group: Group;
  onGroup: (group: Group) => void;
  /** 省略 = 不能記帳，中間那顆不顯示 */
  onRecord?: () => void;
}

export function MobileTabBar({ group, onGroup, onRecord }: TabBarProps) {
  const tab = (id: Group, label: string): ReactNode => {
    const on = group === id;
    return (
      <button
        key={id}
        type="button"
        className="mx-tab"
        data-group={id}
        aria-current={on ? 'page' : undefined}
        onClick={() => {
          onGroup(id);
          // 再點一次目前的分頁：捲回頂端
          if (on) toTop();
        }}
      >
        {on ? <svg className="mx-i solid" viewBox="0 0 24 24" aria-hidden="true">{SOLID[id]}</svg> : <GroupGlyph group={id} className="mx-i" />}
        <span>{label}</span>
      </button>
    );
  };
  // 三個分頁一顆膠囊，記一筆是旁邊獨立的圓鈕：主動作不擠在分頁中間，左右也不會一邊多一邊少
  return (
    <nav className={`mx-tabbar${onRecord ? '' : ' no-fab'}`} aria-label="主選單">
      <div className="mx-tabs">{MOBILE_GROUPS.map((g) => tab(g.id, g.label))}</div>
      {onRecord && (
        <button type="button" className="mx-fab" title="記一筆" aria-label="記一筆" data-focus-key="record" onClick={onRecord}>
          <PlusGlyph strokeWidth={2.4} />
        </button>
      )}
    </nav>
  );
}
