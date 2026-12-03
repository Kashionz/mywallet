import type { Group } from '../../nav';
import { GROUPS } from '../../nav';
import { BrandMark, GearGlyph, GroupGlyph, PlusGlyph, RefreshGlyph } from '../../navIcons';
import RelativeTime from '../RelativeTime';

/**
 * 桌機唯一的導覽：232px 側欄（2026-12 改版，取代窄軌＋第二層清單）。
 *
 * 由上到下：品牌、記一筆（快捷鍵 N）、四個群組、最下面是行情狀態（點一下立即更新）
 * 與設定。子分頁不在這裡，在頁首的分頁標籤（PageHeader）。
 */

export type ConnState = 'live' | 'warn' | 'off';

interface Props {
  group: Group;
  onGroup: (group: Group) => void;
  /** 省略 = 這個環境不能記帳（舊後端宣告 edit:false） */
  onRecord?: () => void;
  /** 還不知道能不能記帳（snapshot 還沒回來）：位置留著但不能按，回來之後版面不跳 */
  recordPending?: boolean;
  /** 群組旁的數字（總覽＝待辦件數）；0 或省略不顯示 */
  badges?: Partial<Record<Group, number>>;
  busy: boolean;
  onRefresh: () => void;
  onSettings?: () => void;
  /** 正在看設定頁：設定標成目前頁，群組都不標 */
  settingsActive?: boolean;
  /** 雲端推送連續失敗超過 30 分鐘：設定旁點一個紅點 */
  alert?: boolean;
  /** 「永豐行情」之類的來源名稱 */
  sourceLabel: string;
  connState: ConnState;
  connTitle: string;
  updatedAt: number;
  /** 後端從一開始就連不上：更新時間寫「—」 */
  failed?: boolean;
}

export default function Sidebar({
  group,
  onGroup,
  onRecord,
  recordPending = false,
  badges,
  busy,
  onRefresh,
  onSettings,
  settingsActive = false,
  alert = false,
  sourceLabel,
  connState,
  connTitle,
  updatedAt,
  failed = false,
}: Props) {
  return (
    <nav className="sb" aria-label="主導覽">
      <div className="sb-brand">
        <BrandMark className="sb-logo" />
        <span className="sb-name">MyWallet</span>
      </div>

      {onRecord ? (
        <button type="button" className="sb-record" aria-label="記一筆" aria-keyshortcuts="N" data-focus-key="record" onClick={onRecord}>
          <PlusGlyph className="ico" strokeWidth={2} />
          <span>記一筆</span>
          <kbd aria-hidden="true">N</kbd>
        </button>
      ) : (
        recordPending && <span className="sb-record is-pending" aria-hidden="true" />
      )}

      <div className="sb-nav">
        {GROUPS.map((g) => {
          const n = badges?.[g.id] ?? 0;
          return (
            <button
              key={g.id}
              type="button"
              className="sb-item"
              aria-current={!settingsActive && group === g.id ? 'page' : undefined}
              onClick={() => onGroup(g.id)}
            >
              <GroupGlyph group={g.id} className="ico" />
              <span className="t">{g.label}</span>
              {n > 0 && (
                <span className="sb-badge" aria-label={`${n} 件待辦`}>
                  {n}
                </span>
              )}
            </button>
          );
        })}
      </div>

      <div className="sb-foot">
        {/* 更新中不用 disabled：鍵盤按下去之後鈕變 disabled，焦點會掉到 body */}
        <button
          type="button"
          className={`sb-sync conn-${connState}`}
          title={`${connTitle}（點一下立即更新）`}
          aria-label={`${sourceLabel}，立即更新`}
          aria-disabled={busy || undefined}
          aria-busy={busy || undefined}
          onClick={() => {
            if (!busy) onRefresh();
          }}
        >
          <span className="conn-dot" aria-hidden="true" />
          <span className="src">{sourceLabel}</span>
          <RelativeTime timestamp={updatedAt} className="ago" prefix="" tickMs={5_000} failed={failed} />
          <RefreshGlyph className={`ico${busy ? ' spin' : ''}`} />
        </button>
        {onSettings && (
          <button
            type="button"
            className="sb-item"
            data-focus-key="settings"
            aria-current={settingsActive ? 'page' : undefined}
            aria-label={alert ? '設定（雲端同步異常）' : '設定'}
            title={alert ? '設定（雲端同步已連續失敗超過 30 分鐘）' : undefined}
            onClick={onSettings}
          >
            <GearGlyph className="ico" />
            <span className="t">設定</span>
            {alert && <span className="alert-dot" aria-hidden="true" />}
          </button>
        )}
      </div>
    </nav>
  );
}
