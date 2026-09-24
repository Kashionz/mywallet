import type { ReactNode } from 'react';
import type { SubId } from '../../nav';
import RelativeTime from '../RelativeTime';
import { Masked, TotalsToggle } from '../TotalsPrivacy';
import ContextAside, { type AsideItem } from './ContextAside';

/**
 * 第二欄：236px 第二層清單（中等透明度的那一層玻璃）。
 *
 * 由上到下：群組名＋meta、群組總額、子分頁清單、情境側欄、最下面的行情狀態
 * （連線燈＋來源名稱＋更新時間；燈跟文字放在一起，燈的意思不必靠 hover 才看得懂）。
 * 內容全部由 App 算好傳進來 —— 這個元件不知道群組之間有什麼差別。
 */

export type ConnState = 'live' | 'warn' | 'off';

export interface SubItem {
  id: SubId;
  label: string;
  /** 右側筆數；空字串或 undefined 不顯示 */
  count?: string;
}

interface Props {
  title: string;
  meta: string;
  /** 群組總額（已經格式化或是一個會跳動的數字元件） */
  total: ReactNode;
  subs: readonly SubItem[];
  sub: SubId;
  onSub: (sub: SubId) => void;
  asides: readonly { title: string; items: readonly AsideItem[]; empty?: string }[];
  /** 「永豐行情」之類的來源名稱；也是連線燈的說明 */
  sourceLabel: string;
  connState: ConnState;
  /** hover 時的完整說明（來源＋券商回的訊息） */
  connTitle: string;
  updatedAt: number;
  /** 後端從一開始就連不上：更新時間寫「—」，不是一直「載入中…」 */
  failed?: boolean;
}

export default function SubNav({
  title,
  meta,
  total,
  subs,
  sub,
  onSub,
  asides,
  sourceLabel,
  connState,
  connTitle,
  updatedAt,
  failed = false,
}: Props) {
  return (
    <aside className="wb-list" aria-label={`${title}子分頁`}>
      <div className="wb-list-head">
        <h2>{title}</h2>
        <span className="wb-list-meta">{meta}</span>
      </div>
      <div className="wb-list-total">
        <span className="v">
          <Masked>{total}</Masked>
        </span>
        <TotalsToggle />
      </div>

      <nav className="wb-subs" aria-label={`${title}分頁`}>
        {subs.map((s) => (
          <button
            key={s.id}
            type="button"
            className="wb-sub"
            aria-current={s.id === sub ? 'page' : undefined}
            onClick={() => onSub(s.id)}
          >
            <span className="t">{s.label}</span>
            {s.count ? <span className="count">{s.count}</span> : null}
          </button>
        ))}
      </nav>

      <div className="wb-list-sep" aria-hidden="true" />
      <div className="wb-asides">
        {asides.map((a) => (
          <ContextAside key={a.title} title={a.title} items={a.items} empty={a.empty} />
        ))}
      </div>

      <div className="wb-list-foot">
        <span className={`src conn-${connState}`} title={connTitle}>
          <span className="conn-dot" aria-hidden="true" />
          {sourceLabel}
        </span>
        <RelativeTime timestamp={updatedAt} className="ago" prefix="" tickMs={5_000} failed={failed} />
      </div>
    </aside>
  );
}
