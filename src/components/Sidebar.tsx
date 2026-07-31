import type { JSX } from 'react';
import type { Page } from '../types';
import { money, timeAgo } from '../format';

/**
 * 左側導覽欄。
 *
 * 取代原本的頂部標題列：品牌、總資產、分頁導覽、連線狀態與動作全部收在這裡，
 * 主區域只留內容。可收合成只有圖示的窄條，視窗變窄時強制收合。
 */

interface Props {
  page: Page;
  onPage: (page: Page) => void;
  collapsed: boolean;
  /** 視窗太窄時由 App 關掉收合鈕，避免使用者展開後擠壞版面 */
  canToggle: boolean;
  onToggleCollapse: () => void;
  total: number;
  updatedAt: number;
  connLabel: string;
  connState: 'live' | 'warn' | 'off';
  connTitle: string;
  busy: boolean;
  onRefresh: () => void;
  onSettings: () => void;
  counts: { stocks: number; cash: number };
}

// 24×24 線條圖示。用 SVG 而不是符號字元，Windows 上的字型替補會讓 ◎ ▤ 這類
// 字元大小不一，排起來歪歪的。
const ICONS: Record<Page, JSX.Element> = {
  overview: (
    <>
      <rect x="3" y="3" width="7.5" height="7.5" rx="1.6" />
      <rect x="13.5" y="3" width="7.5" height="7.5" rx="1.6" />
      <rect x="3" y="13.5" width="7.5" height="7.5" rx="1.6" />
      <rect x="13.5" y="13.5" width="7.5" height="7.5" rx="1.6" />
    </>
  ),
  stocks: (
    <>
      <path d="M3 17.5 9 11l4 3.5L21 6" />
      <path d="M15.5 6H21v5.5" />
    </>
  ),
  cash: (
    <>
      <rect x="2.5" y="5.5" width="19" height="13" rx="3" />
      <path d="M2.5 10h19" />
      <circle cx="17" cy="14.5" r="1.2" />
    </>
  ),
  targets: (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <circle cx="12" cy="12" r="4.5" />
      <circle cx="12" cy="12" r="0.9" />
    </>
  ),
  history: (
    <>
      <path d="M3.5 3.5v17h17" />
      <path d="M7 15l3.5-4.5 3 2.5L20 6.5" />
    </>
  ),
};

const NAV: { id: Page; label: string }[] = [
  { id: 'overview', label: '總覽' },
  { id: 'stocks', label: '台股持股' },
  { id: 'cash', label: '現金帳戶' },
  { id: 'targets', label: '目標配置' },
  { id: 'history', label: '資產走勢' },
];

/**
 * 品牌標記。跟 src-tauri/icons 的 App 圖示同一個圓環造型，但這裡用 SVG 畫，
 * 所以會跟著主題色走、也不會在高解析度下模糊。
 */
function BrandMark() {
  return (
    <svg className="brand-logo" viewBox="0 0 32 32" aria-hidden="true">
      <rect width="32" height="32" rx="8.5" fill="var(--accent)" />
      <circle
        cx="16"
        cy="16"
        r="8.5"
        fill="none"
        stroke="#fff"
        strokeWidth="5"
        strokeDasharray="25.5 3.2 21.5 3.2"
        transform="rotate(-90 16 16)"
      />
    </svg>
  );
}

function Glyph({ page }: { page: Page }) {
  return (
    <svg
      className="ico"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {ICONS[page]}
    </svg>
  );
}

export default function Sidebar({
  page,
  onPage,
  collapsed,
  canToggle,
  onToggleCollapse,
  total,
  updatedAt,
  connLabel,
  connState,
  connTitle,
  busy,
  onRefresh,
  onSettings,
  counts,
}: Props) {
  const badge = (id: Page): string => {
    if (id === 'stocks' && counts.stocks) return String(counts.stocks);
    if (id === 'cash' && counts.cash) return String(counts.cash);
    return '';
  };

  return (
    <aside className="sidebar" data-collapsed={collapsed || undefined}>
      <div className="side-head">
        {/* 收合後沒有空間再擺一顆獨立的展開鈕，所以標記本身就是展開鈕：
            平常顯示圓環，滑過去換成箭頭。 */}
        {collapsed && canToggle ? (
          <button
            className="brand-toggle"
            onClick={onToggleCollapse}
            title="展開側邊欄"
            aria-label="展開側邊欄"
          >
            <BrandMark />
            <svg
              className="chev"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <path d="M9.5 6.5 15 12l-5.5 5.5" />
            </svg>
          </button>
        ) : (
          <div className="brand">
            <BrandMark />
            {!collapsed && <h1>MyWallet</h1>}
          </div>
        )}

        {!collapsed && canToggle && (
          <button
            className="side-collapse"
            onClick={onToggleCollapse}
            title="收合側邊欄"
            aria-label="收合側邊欄"
          >
            <svg
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.8"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <path d="M14.5 6.5 9 12l5.5 5.5" />
            </svg>
          </button>
        )}
      </div>

      <div className="side-total" title={`總資產 TWD ${money(total)}`}>
        <div className="label">總資產 TWD</div>
        <div className="value">{money(total)}</div>
      </div>

      <nav className="side-nav" aria-label="主導覽">
        {NAV.map((item) => (
          <button
            key={item.id}
            className="side-item"
            aria-current={page === item.id ? 'page' : undefined}
            title={collapsed ? item.label : undefined}
            onClick={() => onPage(item.id)}
          >
            <Glyph page={item.id} />
            <span className="t">{item.label}</span>
            {badge(item.id) && <span className="badge">{badge(item.id)}</span>}
          </button>
        ))}
      </nav>

      <div className="side-foot">
        <span className={`side-conn ${connState}`} title={connTitle || connLabel}>
          <span className={`dot ${connState}`} />
          <span className="t">{connLabel}</span>
        </span>

        <button className="side-item" onClick={onRefresh} disabled={busy} title={collapsed ? '立即更新' : undefined}>
          <svg
            className={`ico ${busy ? 'spin' : ''}`}
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.7"
            strokeLinecap="round"
            aria-hidden="true"
          >
            <path d="M20 12a8 8 0 1 1-2.6-5.9" />
            <path d="M20 4.5V10h-5.5" />
          </svg>
          <span className="t">更新</span>
        </button>

        <button className="side-item" onClick={onSettings} title={collapsed ? '連線設定' : undefined}>
          <svg
            className="ico"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.7"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <circle cx="12" cy="12" r="3.2" />
            <path d="M12 2.8v2.6M12 18.6v2.6M4.5 12H2M22 12h-2.5M6.7 6.7 4.9 4.9M19.1 19.1l-1.8-1.8M17.3 6.7l1.8-1.8M4.9 19.1l1.8-1.8" />
          </svg>
          <span className="t">設定</span>
        </button>

        <p className="side-stamp">{updatedAt ? `更新於 ${timeAgo(updatedAt)}` : '載入中…'}</p>
      </div>
    </aside>
  );
}
