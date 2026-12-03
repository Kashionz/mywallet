import type { JSX } from 'react';
import type { SettingsView } from '../../modalTypes';

/** 設定分類與狀態卡用的圖示（同一系列：24 格、線寬 1.8、圓角端點） */
const PATHS: Record<SettingsView, JSX.Element> = {
  // 外觀：調色盤
  main: (
    <>
      <path d="M12 3.5a8.5 8.5 0 1 0 0 17c1.2 0 1.8-.8 1.8-1.7 0-1.1-.9-1.5-.9-2.6 0-1 .8-1.7 1.8-1.7h2c2.1 0 3.8-1.7 3.8-3.8 0-4-3.8-7.2-8.5-7.2Z" />
      <circle cx="7.8" cy="11" r="1.1" />
      <circle cx="10.5" cy="7.4" r="1.1" />
      <circle cx="15" cy="7.6" r="1.1" />
    </>
  ),
  // 券商連線：插頭
  connection: (
    <>
      <path d="M9 3.5v4M15 3.5v4" />
      <path d="M6.5 7.5h11v3a5.5 5.5 0 0 1-11 0v-3Z" />
      <path d="M12 16v4.5" />
    </>
  ),
  // 集保：銀行
  tdcc: (
    <>
      <path d="m3.5 9 8.5-5 8.5 5" />
      <path d="M5.5 9.5v8M10 9.5v8M14 9.5v8M18.5 9.5v8" />
      <path d="M3.5 20.5h17" />
    </>
  ),
  // 幣安：錢幣（菱形）
  binance: (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <path d="m12 8 4 4-4 4-4-4 4-4Z" />
    </>
  ),
  // 手續費：百分比
  fees: (
    <>
      <path d="m6 18 12-12" />
      <circle cx="7.5" cy="7.5" r="2.2" />
      <circle cx="16.5" cy="16.5" r="2.2" />
    </>
  ),
  // 雲端同步：雲
  cloud: <path d="M7 18.5h10a4 4 0 0 0 .6-7.95A5.5 5.5 0 0 0 7 9.5a4.5 4.5 0 0 0 0 9Z" />,
  // 更新：時鐘＋迴轉
  updates: (
    <>
      <path d="M20 12a8 8 0 1 1-2.35-5.65" />
      <path d="M20 4.5v4h-4" />
      <path d="M12 8v4.2l2.8 1.8" />
    </>
  ),
  // 資料匯出：下載
  export: (
    <>
      <path d="M12 4v11" />
      <path d="m7.5 10.5 4.5 4.5 4.5-4.5" />
      <path d="M4.5 16.5v2a2 2 0 0 0 2 2h11a2 2 0 0 0 2-2v-2" />
    </>
  ),
};

export function SectionIcon({ id, className = 'stp-ico' }: { id: SettingsView; className?: string }) {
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
      {PATHS[id]}
    </svg>
  );
}
