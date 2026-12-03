import type { JSX } from 'react';
import type { Group } from './nav';

/**
 * 24×24 線條圖示。用 SVG 而不是符號字元，Windows 字型替補會讓大小不一。
 *
 * 只剩 4 個群組；子分頁沒有圖示（第二層清單是文字列）。
 */
const GROUP_ICONS: Record<Group, JSX.Element> = {
  // 2026-12：四個圖示統一成同一個系列（同線寬、外框都約 18～20 格），並排時大小一致
  // 總覽：四格
  overview: (
    <>
      <rect x="3.5" y="3.5" width="7" height="7" rx="1.8" />
      <rect x="13.5" y="3.5" width="7" height="7" rx="1.8" />
      <rect x="3.5" y="13.5" width="7" height="7" rx="1.8" />
      <rect x="13.5" y="13.5" width="7" height="7" rx="1.8" />
    </>
  ),
  // 投資：上升折線（放在 4～20 的方框裡，跟其他三個一樣高）
  invest: (
    <>
      <path d="M3.5 17.5 9 12l3.5 3.5L20.5 7.5" />
      <path d="M14.5 7.5h6v6" />
      <path d="M3.5 20.5h17" opacity="0.45" />
    </>
  ),
  // 帳戶：錢包
  funds: (
    <>
      <path d="M18.5 7.5V5.5a2 2 0 0 0-2-2h-11a2 2 0 0 0 0 4h13a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2v-13" />
      <path d="M20.5 11.5h-3a2 2 0 0 0 0 4h3" />
    </>
  ),
  // 收支：圓＋上下箭頭（收入／支出）
  flow: (
    <>
      <circle cx="12" cy="12" r="8.75" />
      <path d="M9.5 8.5v7M7.5 13.5l2 2 2-2" />
      <path d="M14.5 15.5v-7M12.5 10.5l2-2 2 2" />
    </>
  ),
};

export function GroupGlyph({ group, className = 'ico' }: { group: Group; className?: string }) {
  return (
    <svg
      className={className}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {GROUP_ICONS[group]}
    </svg>
  );
}

/** ＋：窄軌「記一筆」、手機 FAB */
export function PlusGlyph({ className = 'ico', strokeWidth = 2.2 }: { className?: string; strokeWidth?: number }) {
  return (
    <svg
      className={className}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      aria-hidden="true"
    >
      <path d="M12 5.5v13M5.5 12h13" />
    </svg>
  );
}

/** 循環箭頭：弧線的終點要正好落在箭頭那一折上，不然看起來會像斷掉的盾牌 */
export function RefreshGlyph({ className = 'ico' }: { className?: string }) {
  return (
    <svg
      className={className}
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
  );
}

/** 鉛筆：編輯 */
export function PencilGlyph({ className = 'ico' }: { className?: string }) {
  return (
    <svg
      className={className}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M4 20h4L18.5 9.5a2.12 2.12 0 0 0-3-3L5 17v3z" />
      <path d="M13.5 8.5l3 3" />
    </svg>
  );
}

/** 齒輪。齒要跟外圈連在一起 —— 圓圈加八條分離的放射線畫出來是太陽不是齒輪 */
/** 眼睛：總資產目前看得到 */
export function EyeGlyph({ className = 'ico' }: { className?: string }) {
  return (
    <svg
      className={className}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12Z" />
      <circle cx="12" cy="12" r="3" />
    </svg>
  );
}

/** 閉眼（眼睛加一條斜線）：總資產目前隱藏中 */
export function EyeOffGlyph({ className = 'ico' }: { className?: string }) {
  return (
    <svg
      className={className}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M10.6 5.6A9.7 9.7 0 0 1 12 5.5C18 5.5 21.5 12 21.5 12a17 17 0 0 1-2.7 3.5M6.3 6.9C3.9 8.6 2.5 12 2.5 12S6 18.5 12 18.5c1.9 0 3.5-.6 4.9-1.5" />
      <path d="M9.9 9.9a3 3 0 0 0 4.2 4.2" />
      <path d="M3 3l18 18" />
    </svg>
  );
}

export function GearGlyph({ className = 'ico' }: { className?: string }) {
  return (
    <svg
      className={className}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <circle cx="12" cy="12" r="3" />
      <path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z" />
    </svg>
  );
}

/**
 * 品牌標記。跟 src-tauri/icons/icon-source.svg 的 App 圖示同一個錢包造型，
 * 但錢包本體與方塊底色跟著主題與深淺色走、也不會在高解析度下模糊。
 */
export function BrandMark({ className = 'brand-logo' }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 64 64" aria-hidden="true">
      <rect className="brand-logo-tile" width="64" height="64" rx="14" fill="#eef2ff" />
      <rect className="brand-logo-border" x="1" y="1" width="62" height="62" rx="13" fill="none" strokeWidth="2" />
      <rect x="14" y="11" width="26" height="14" rx="3" fill="#3cc4a2" transform="rotate(-10 27 18)" />
      <rect x="23" y="12" width="26" height="14" rx="3" fill="#f2b950" transform="rotate(7 36 19)" />
      <rect x="10" y="21" width="44" height="30" rx="8" fill="var(--accent)" />
      <rect
        x="36"
        y="30"
        width="18"
        height="12"
        rx="6"
        style={{ fill: 'color-mix(in srgb, var(--accent) 80%, #000)' }}
      />
      <circle cx="43" cy="36" r="2.8" fill="#fff" />
    </svg>
  );
}
