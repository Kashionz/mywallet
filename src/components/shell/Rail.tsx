import type { Group } from '../../nav';
import { GROUPS } from '../../nav';
import { BrandMark, GearGlyph, GroupGlyph, PlusGlyph, RefreshGlyph } from '../../navIcons';

/**
 * 第一欄：58px 窄軌（最透的那一層玻璃）。
 *
 * 四個群組圖示 → 記一筆 → 最下面是連線燈、立即更新、設定。沒有文字標籤，
 * 所以每顆鈕都要有 title，也是它的無障礙名稱。
 */

export type ConnState = 'live' | 'warn' | 'off';

interface Props {
  group: Group;
  onGroup: (group: Group) => void;
  /** 省略 = 這個環境不能記帳（舊後端宣告 edit:false） */
  onRecord?: () => void;
  /**
   * 還不知道能不能記帳（snapshot 還沒回來）：「＋」的位置留著但不顯示、不能按。
   * 回來之後可以記帳就出現，下面的鈕不會被擠下去；唯讀就整格拿掉。
   */
  recordPending?: boolean;
  busy: boolean;
  onRefresh: () => void;
  /** 省略 = 沒有可改的設定 */
  onSettings?: () => void;
  connState: ConnState;
  /** 燈號的說明（行情來源＋券商回的訊息） */
  connTitle: string;
  /**
   * 雲端推送連續失敗超過 30 分鐘時，在齒輪上點一個紅點。安靜重試會吸收掉
   * 短暫抖動，所以它幾乎不會亮 —— 亮起來的時候一定會被看見。
   */
  alert?: boolean;
}

export default function Rail({
  group,
  onGroup,
  onRecord,
  recordPending = false,
  busy,
  onRefresh,
  onSettings,
  connState,
  connTitle,
  alert = false,
}: Props) {
  return (
    <nav className="wb-rail" aria-label="主導覽">
      <BrandMark className="brand-logo" />

      {GROUPS.map((g) => (
        <button
          key={g.id}
          type="button"
          className="rail-btn"
          title={g.label}
          aria-label={g.label}
          aria-current={group === g.id ? 'page' : undefined}
          onClick={() => onGroup(g.id)}
        >
          <GroupGlyph group={g.id} />
        </button>
      ))}

      {/* 分隔線是為了隔開「＋」：唯讀時沒有「＋」，也就不留一條線 */}
      {onRecord ? (
        <>
          <span className="rail-sep" aria-hidden="true" />
          <button
            type="button"
            className="rail-btn record"
            title="記一筆"
            aria-label="記一筆"
            data-focus-key="record"
            onClick={onRecord}
          >
            <PlusGlyph />
          </button>
        </>
      ) : (
        recordPending && (
          <span className="rail-record-slot" aria-hidden="true">
            <span className="rail-sep" />
            <span className="rail-btn record" />
          </span>
        )
      )}

      <div className="rail-foot">
        <span className={`rail-dot ${connState}`} title={connTitle} role="img" aria-label={connTitle} />
        {/* 更新中不用 disabled：鍵盤按下去之後鈕變 disabled，焦點會掉到 body */}
        <button
          type="button"
          className="rail-btn"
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
            className="rail-btn"
            title={alert ? '設定（雲端同步已連續失敗超過 30 分鐘）' : '設定'}
            aria-label={alert ? '設定（雲端同步異常）' : '設定'}
            data-focus-key="settings"
            onClick={onSettings}
          >
            <GearGlyph />
            {alert && <span className="alert-dot" aria-hidden="true" />}
          </button>
        )}
      </div>
    </nav>
  );
}
