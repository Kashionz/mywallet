import type { Group } from '../../nav';
import { GROUPS } from '../../nav';
import { BrandMark, GearGlyph, GroupGlyph, PlusGlyph, RefreshGlyph } from '../../navIcons';
import RelativeTime from '../RelativeTime';
import { SIDEBAR_COMPACT, SIDEBAR_MAX, useSidebarWidth } from './useSidebarWidth';

/**
 * 桌機唯一的導覽：側欄（預設 232px，右緣可拖曳調寬；拖到很窄收成只剩圖示的窄軌）。
 *
 * 由上到下：品牌、記一筆（快捷鍵 N）、四個群組＋同款的「設定」；底部隔一條線是行情狀態卡
 * （燈號＋來源、第二行多久前更新，點一下立即更新）。
 * 子分頁不在這裡，在頁首的分頁標籤（PageHeader）。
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
  const { width, compact, dragging, handleProps } = useSidebarWidth();
  return (
    <nav className={`sb${compact ? ' is-compact' : ''}${dragging ? ' is-resizing' : ''}`} aria-label="主導覽">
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
              title={compact ? g.label : undefined}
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
        {/* 設定跟群組同款，接在收支下面 */}
        {onSettings && (
          <button
            type="button"
            className="sb-gear"
            data-focus-key="settings"
            aria-current={settingsActive ? 'page' : undefined}
            aria-label={alert ? '設定（雲端同步異常）' : '設定'}
            title={alert ? '設定（雲端同步已連續失敗超過 30 分鐘）' : '設定'}
            onClick={onSettings}
          >
            <GearGlyph className="ico" />
            <span className="t" aria-hidden="true">
              設定
            </span>
            {alert && <span className="alert-dot" aria-hidden="true" />}
          </button>
        )}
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
          {/* 側欄只寫來源（「永豐」），「行情」兩字省掉；完整說明在 title 與無障礙名稱 */}
          <span className="src">{sourceLabel.replace(/行情$/, '')}</span>
          {/* 第二行：多久前更新（單獨一行，側欄變窄也不用把它收掉） */}
          <RelativeTime timestamp={updatedAt} className="ago" prefix="" tickMs={5_000} failed={failed} />
          <RefreshGlyph className={`ico${busy ? ' spin' : ''}`} />
        </button>
      </div>

      {/* 右緣的分隔線：拖曳調寬、雙擊回預設，鍵盤 ←／→ */}
      <div
        className="sb-resize"
        role="separator"
        aria-orientation="vertical"
        aria-label="調整側欄寬度"
        aria-valuemin={SIDEBAR_COMPACT}
        aria-valuemax={SIDEBAR_MAX}
        aria-valuenow={width}
        tabIndex={0}
        title="拖曳調整寬度，雙擊恢復預設"
        {...handleProps}
      />
    </nav>
  );
}
