import type { Group } from '../../nav';
import { GROUPS } from '../../nav';
import type { SettingsView } from '../../modalTypes';
import { BrandMark, GroupGlyph, PlusGlyph } from '../../navIcons';
import AccountMenu from './AccountMenu';
import { SIDEBAR_COMPACT, SIDEBAR_MAX, useSidebarWidth } from './useSidebarWidth';

/**
 * 桌機唯一的導覽：側欄（預設 232px，右緣可拖曳調寬；拖到很窄收成只剩圖示的窄軌）。
 *
 * 由上到下：品牌、記一筆（快捷鍵 N）、四個群組；底部是帳號鈕（頭像＋顯示名稱，點開是
 * 帳號選單：設定、資料匯出、外觀）。行情狀態不在這裡，在頁首右上一行小字（QuoteStatus）。
 * 子分頁不在這裡，在頁首的分頁標籤（PageHeader）。
 */

interface Props {
  group: Group;
  onGroup: (group: Group) => void;
  /** 省略 = 這個環境不能記帳（舊後端宣告 edit:false） */
  onRecord?: () => void;
  /** 還不知道能不能記帳（snapshot 還沒回來）：位置留著但不能按，回來之後版面不跳 */
  recordPending?: boolean;
  /** 群組旁的數字（總覽＝待辦件數）；0 或省略不顯示 */
  badges?: Partial<Record<Group, number>>;
  onSettings?: (view?: SettingsView) => void;
  /** 正在看設定頁：帳號鈕標成目前位置，群組都不標 */
  settingsActive?: boolean;
  /** 雲端推送連續失敗超過 30 分鐘：帳號頭像點一個紅點 */
  alert?: boolean;
}

export default function Sidebar({
  group,
  onGroup,
  onRecord,
  recordPending = false,
  badges,
  onSettings,
  settingsActive = false,
  alert = false,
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
              data-group={g.id}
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
      </div>

      {onSettings && (
        <div className="sb-foot">
          <AccountMenu onSettings={onSettings} alert={alert} compact={compact} />
        </div>
      )}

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
