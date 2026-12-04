import { useId } from 'react';
import { RefreshGlyph } from '../../navIcons';
import RelativeTime from '../RelativeTime';

export type ConnState = 'live' | 'warn' | 'off';

/**
 * 頁首右上的行情狀態：一行小字，平常不搶眼 —— 小圓點＋「2 秒前更新」；斷線或
 * 只有部分行情時點換成琥珀／紅，字改成狀態（「未連線 · 5 分鐘前更新」）。
 * 點一下立即更新；完整的來源與訊息在 title 與無障礙名稱，多久前更新是無障礙描述（螢幕報讀器也唸得到）。
 *
 * 更新中不用 disabled：鍵盤按下去之後鈕變 disabled，焦點會掉到 body。
 */
interface Props {
  busy: boolean;
  onRefresh: () => void;
  /** 「永豐行情」「未連線」「後端未連線」之類 */
  sourceLabel: string;
  connState: ConnState;
  connTitle: string;
  updatedAt: number;
  /** 後端從一開始就連不上：更新時間寫「—」 */
  failed?: boolean;
}

export default function QuoteStatus({ busy, onRefresh, sourceLabel, connState, connTitle, updatedAt, failed = false }: Props) {
  const live = connState === 'live';
  const textId = `ph-sync-${useId().replace(/:/g, '')}`;
  return (
    <button
      type="button"
      className={`ph-sync conn-${connState}`}
      title={`${connTitle}（點一下立即更新）`}
      aria-label={`${sourceLabel}，立即更新`}
      aria-describedby={textId}
      aria-disabled={busy || undefined}
      aria-busy={busy || undefined}
      onClick={() => {
        if (!busy) onRefresh();
      }}
    >
      <span className="conn-dot" aria-hidden="true" />
      <span className="ph-sync-text" id={textId}>
        {!live && <span className="state">{sourceLabel}</span>}
        {!live && updatedAt > 0 && <span className="sep"> · </span>}
        {(live || updatedAt > 0) && (
          <>
            <RelativeTime timestamp={updatedAt} className="ago" prefix="" tickMs={5_000} failed={failed} />
            {updatedAt > 0 && '更新'}
          </>
        )}
      </span>
      <RefreshGlyph className={`ico${busy ? ' spin' : ''}`} />
    </button>
  );
}
