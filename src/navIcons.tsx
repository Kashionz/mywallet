import type { JSX } from 'react';
import type { Page } from './types';

/** 24×24 線條圖示。用 SVG 而不是符號字元，Windows 字型替補會讓大小不一。 */
export const NAV_ICONS: Record<Page, JSX.Element> = {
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
  income: (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M8.5 9.5c0-1.4 1.4-2.4 3.5-2.4s3.5.9 3.5 2.3c0 3.6-7 1.5-7 5.1 0 1.4 1.4 2.4 3.5 2.4s3.5-1 3.5-2.4" />
      <path d="M12 5.5v13" />
    </>
  ),
  liabilities: (
    <>
      <path d="M6 3.5h12v17l-3-1.8-3 1.8-3-1.8-3 1.8z" />
      <path d="M9.5 8.5h5" />
      <path d="M9.5 12.5h5" />
    </>
  ),
  expenses: (
    <>
      <path d="M5 3.5h14v17l-3-1.8-4 1.8-4-1.8-3 1.8z" />
      <path d="M8.5 8h7" />
      <path d="M8.5 12h4" />
      <path d="M15.5 14.5v4" />
      <path d="M13.5 16.5h4" />
    </>
  ),
  targets: (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <circle cx="12" cy="12" r="4.5" />
      <circle cx="12" cy="12" r="0.9" />
    </>
  ),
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

export const NAV_ITEMS: { id: Page; label: string; short: string }[] = [
  { id: 'overview', label: '總覽', short: '總覽' },
  { id: 'stocks', label: '台股持股', short: '持股' },
  { id: 'cash', label: '現金帳戶', short: '現金' },
  { id: 'income', label: '收支流水', short: '收支' },
  { id: 'liabilities', label: '負債', short: '負債' },
  { id: 'targets', label: '目標配置', short: '目標' },
  { id: 'trades', label: '交易紀錄', short: '交易' },
  { id: 'history', label: '資產走勢', short: '走勢' },
];

export function NavGlyph({
  page,
  className = 'ico',
}: {
  page: Page;
  className?: string;
}) {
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
      {NAV_ICONS[page]}
    </svg>
  );
}
