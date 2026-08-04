import type { JSX } from 'react';
import { motion } from 'motion/react';
import type { Page } from '../types';
import { money, timeAgo } from '../format';
import AnimatedNumber from './AnimatedNumber';
import {
  hoverLift,
  SIDE_W_COLLAPSED,
  SIDE_W_EXPANDED,
  springPop,
  springSidebar,
  staggerDelay,
  tapPress,
} from '../motion';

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
  /**
   * 省略代表這個後端沒有可改的設定（瀏覽器版）。
   *
   * 設定裡的東西（券商登入、行情來源、更新間隔、費率）全都是改變**本機後端
   * 行為**的，雲端一項都改不了 —— 留著只會讓人按了發現沒有用。
   */
  onSettings?: () => void;
  /**
   * 雲端推送連續失敗超過 30 分鐘時，在設定圖示上點一個紅點。
   *
   * 安靜重試會吸收掉所有短暫抖動，所以它**幾乎永遠不會亮** —— 而一個幾乎不會
   * 亮的指示燈，亮起來的時候一定會被看見。這是刻意的：這個架構最大的風險是
   * 靜默失敗，但天天亮的警告等於沒有警告。
   */
  alert?: boolean;
  counts: { stocks: number; cash: number; liabilities: number };
  /**
   * 要從導覽拿掉的分頁。保留 API 以備將來能力差異；目前雲端也可記帳，
   * App 一律傳空陣列。
   */
  hidePages?: readonly Page[];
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
  // 帳單／收據：一張紙加一條撕邊，跟 cash 的卡片造型區隔
  liabilities: (
    <>
      <path d="M6 3.5h12v17l-3-1.8-3 1.8-3-1.8-3 1.8z" />
      <path d="M9.5 8.5h5" />
      <path d="M9.5 12.5h5" />
    </>
  ),
  targets: (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <circle cx="12" cy="12" r="4.5" />
      <circle cx="12" cy="12" r="0.9" />
    </>
  ),
  // 一買一賣：兩條反向的箭頭。跟同步的 ⇅ 區別在於這兩條有明確的頭尾
  trades: (
    <>
      <path d="M7.5 20.5V5" />
      <path d="M3.5 9 7.5 5l4 4" />
      <path d="M16.5 3.5V19" />
      <path d="M20.5 15l-4 4-4-4" />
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
  { id: 'liabilities', label: '負債' },
  { id: 'targets', label: '目標配置' },
  { id: 'trades', label: '交易紀錄' },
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
  alert = false,
  counts,
  hidePages = [],
}: Props) {
  const badge = (id: Page): string => {
    if (id === 'stocks' && counts.stocks) return String(counts.stocks);
    if (id === 'cash' && counts.cash) return String(counts.cash);
    if (id === 'liabilities' && counts.liabilities) return String(counts.liabilities);
    return '';
  };

  const items = NAV.filter((item) => !hidePages.includes(item.id));

  return (
    <motion.aside
      className="sidebar"
      data-collapsed={collapsed || undefined}
      initial={false}
      animate={{ width: collapsed ? SIDE_W_COLLAPSED : SIDE_W_EXPANDED }}
      transition={springSidebar}
    >
      <div className="side-head">
        {/* 收合後沒有空間再擺一顆獨立的展開鈕，所以標記本身就是展開鈕：
            平常顯示圓環，滑過去換成箭頭。 */}
        {collapsed && canToggle ? (
          <motion.button
            type="button"
            className="brand-toggle"
            onClick={onToggleCollapse}
            title="展開側邊欄"
            aria-label="展開側邊欄"
            whileTap={tapPress}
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
          </motion.button>
        ) : (
          <div className="brand">
            <BrandMark />
            {!collapsed && <h1>MyWallet</h1>}
          </div>
        )}

        {!collapsed && canToggle && (
          <motion.button
            type="button"
            className="side-collapse"
            onClick={onToggleCollapse}
            title="收合側邊欄"
            aria-label="收合側邊欄"
            whileHover={hoverLift}
            whileTap={tapPress}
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
          </motion.button>
        )}
      </div>

      <div className="side-total" title={`總資產 TWD ${money(total)}`}>
        <div className="label">總資產 TWD</div>
        <div className="value">
          <AnimatedNumber value={total} />
        </div>
      </div>

      <nav className="side-nav" aria-label="主導覽">
        {items.map((item, i) => {
          const active = page === item.id;
          return (
            <motion.button
              key={item.id}
              type="button"
              className="side-item"
              aria-current={active ? 'page' : undefined}
              title={collapsed ? item.label : undefined}
              onClick={() => onPage(item.id)}
              initial={{ opacity: 0, x: -14 }}
              animate={{ opacity: 1, x: 0 }}
              transition={{ ...springPop, delay: staggerDelay(i, 0.04, 0.28) }}
              whileHover={hoverLift}
              whileTap={tapPress}
            >
              {active && (
                <motion.span
                  className="side-item-active"
                  layoutId="sidebar-active"
                  transition={springSidebar}
                />
              )}
              <Glyph page={item.id} />
              <span className="t">{item.label}</span>
              {badge(item.id) && <span className="badge">{badge(item.id)}</span>}
            </motion.button>
          );
        })}
      </nav>

      <div className="side-foot">
        <span className={`side-conn ${connState}`} title={connTitle || connLabel}>
          <span className={`dot ${connState}`} />
          <span className="t">{connLabel}</span>
        </span>

        <motion.button
          type="button"
          className="side-item"
          onClick={onRefresh}
          disabled={busy}
          title={collapsed ? '立即更新' : undefined}
          whileHover={hoverLift}
          whileTap={tapPress}
        >
          {/* 循環箭頭：弧線的終點要正好落在箭頭那一折上，不然看起來會像斷掉的盾牌 */}
          <svg
            className={`ico ${busy ? 'spin' : ''}`}
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.7"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <path d="M21 12a9 9 0 1 1-9-9c2.52 0 4.93 1 6.74 2.74L21 8" />
            <path d="M21 3v5h-5" />
          </svg>
          <span className="t">更新</span>
        </motion.button>

        {onSettings && (
        <motion.button
          type="button"
          className="side-item"
          onClick={onSettings}
          title={alert ? '雲端同步已連續失敗超過 30 分鐘' : collapsed ? '連線設定' : undefined}
          whileHover={hoverLift}
          whileTap={tapPress}
        >
          {/* 齒輪。齒要跟外圈連在一起 —— 圓圈加八條分離的放射線畫出來是太陽不是齒輪 */}
          <svg
            className="ico"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.6"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z" />
            <circle cx="12" cy="12" r="3" />
          </svg>
          <span className="t">設定</span>
          {alert && <span className="alert-dot" aria-label="雲端同步異常" />}
        </motion.button>
        )}

        <p className="side-stamp">{updatedAt ? `更新於 ${timeAgo(updatedAt)}` : '載入中…'}</p>
      </div>
    </motion.aside>
  );
}
