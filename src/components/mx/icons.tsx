import type { JSX } from 'react';

/**
 * 手機版圖示：24×24、線寬 1.8、圓頭。全部在這裡畫，同一套粗細；
 * 不用 Unicode 符號（Windows／Android 的字型替補會讓大小不一）。
 */
const PATHS = {
  bank: <path d="m3.5 9 8.5-5 8.5 5h-17ZM6 12v5M12 12v5M18 12v5M3.5 20h17" />,
  wallet: <path d="M18.5 7.5v-2a2 2 0 0 0-2-2h-11a2 2 0 0 0 0 4h13a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2v-13M20.5 11.5h-3a2 2 0 0 0 0 4h3" />,
  card: <path d="M4.5 5.5h15a1.5 1.5 0 0 1 1.5 1.5v10a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 17V7a1.5 1.5 0 0 1 1.5-1.5ZM3 10h18M7 14.5h3" />,
  cash: <path d="M3 7h18v10H3zM12 14.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5ZM6 10v4M18 10v4" />,
  trend: <path d="M3.5 17 9 11.5l3.5 3.5 8-8M15 7h5.5v5.5" />,
  globe: <path d="M12 20.5a8.5 8.5 0 1 0 0-17 8.5 8.5 0 0 0 0 17ZM3.5 12h17M12 3.5c5 5 5 12 0 17-5-5-5-12 0-17Z" />,
  coin: <path d="M12 20.5a8.5 8.5 0 1 0 0-17 8.5 8.5 0 0 0 0 17ZM9.5 8h4a2 2 0 0 1 0 4h-4Zm0 4h4.5a2 2 0 0 1 0 4H9.5V8M11.5 6.5V8m0 8v1.5" />,
  in: <path d="M17.5 6.5 7 17M7 8.5V17h8.5" />,
  out: <path d="M6.5 17.5 17 7M8.5 7H17v8.5" />,
  sync: <path d="M20 11.5a8 8 0 0 0-14-4.7L4 9M4 4.5V9h4.5M4 12.5a8 8 0 0 0 14 4.7l2-2.2M20 19.5V15h-4.5" />,
  target: <path d="M12 20.5a8.5 8.5 0 1 0 0-17 8.5 8.5 0 0 0 0 17ZM12 16a4 4 0 1 0 0-8 4 4 0 0 0 0 8ZM12 12h.01" />,
  clock: <path d="M12 20.5a8.5 8.5 0 1 0 0-17 8.5 8.5 0 0 0 0 17ZM12 7.5V12l3 2" />,
  receipt: <path d="M5.5 3.5h13v17l-2.2-1.5-2.1 1.5-2.2-1.5-2.2 1.5L7.7 19l-2.2 1.5ZM9 8.5h6M9 12.5h6" />,
  plus: <path d="M12 5.5v13M5.5 12h13" />,
  minus: <path d="M5.5 12h13" />,
  check: <path d="m5 12.5 4.5 4.5L19 7.5" />,
  close: <path d="m6.5 6.5 11 11M17.5 6.5l-11 11" />,
  chevron: <path d="m9.5 5.5 6.5 6.5-6.5 6.5" />,
  back: <path d="M14.5 5.5 8 12l6.5 6.5" />,
  down: <path d="m6 9.5 6 6 6-6" />,
  arrow: <path d="M12 5v14M6 13l6 6 6-6" />,
  search: <path d="M11 17.5a6.5 6.5 0 1 0 0-13 6.5 6.5 0 0 0 0 13ZM16 16l4 4" />,
  edit: <path d="M4 20h4L18.5 9.5a2.1 2.1 0 0 0-3-3L5 17ZM13.5 8.5l3 3" />,
  trash: <path d="M4.5 7h15M9.5 7V4.5h5V7M6.5 7l1 12.5h9l1-12.5M10 11v5M14 11v5" />,
  home: <path d="M4 10.5 12 4l8 6.5V19a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 4 19ZM9.5 20.5V15h5v5.5" />,
  food: <path d="M7 3.5v17M4.5 3.5V8a2.5 2.5 0 0 0 5 0V3.5M17 20.5v-7M17 13.5c-2 0-3-1.5-3-4.5s1.2-5.5 3-5.5Z" />,
  car: <path d="M4 16.5v-4l2-5.5A1.5 1.5 0 0 1 7.4 6h9.2A1.5 1.5 0 0 1 18 7l2 5.5v4M4 12.5h16M4 16.5h16V19h-2.5v-2.5M6.5 16.5V19H4v-2.5M7.5 14.5h.01M16.5 14.5h.01" />,
  cart: <path d="M3.5 4.5H6l2 10.5h9.5l2-7.5H6.7M9.5 19.5h.01M16.5 19.5h.01" />,
  heart: <path d="M12 19.5S4 14.7 4 9.3A4.3 4.3 0 0 1 12 7a4.3 4.3 0 0 1 8 2.3c0 5.4-8 10.2-8 10.2Z" />,
  play: <path d="M5 5h14a1.5 1.5 0 0 1 1.5 1.5v11A1.5 1.5 0 0 1 19 19H5a1.5 1.5 0 0 1-1.5-1.5v-11A1.5 1.5 0 0 1 5 5ZM10 9v6l5-3Z" />,
  book: <path d="M12 6.5C9.5 5 6.5 4.5 3.5 5v13c3-.5 6 0 8.5 1.5 2.5-1.5 5.5-2 8.5-1.5V5c-3-.5-6 0-8.5 1.5ZM12 6.5v13" />,
  bag: <path d="M5.5 8h13l1 12.5h-15ZM8.5 10.5V7a3.5 3.5 0 0 1 7 0v3.5" />,
  sort: <path d="M7.5 5v14M4 15.5 7.5 19l3.5-3.5M16.5 19V5M13 8.5 16.5 5 20 8.5" />,
  info: <path d="M12 20.5a8.5 8.5 0 1 0 0-17 8.5 8.5 0 0 0 0 17ZM12 11v5M12 8h.01" />,
  split: <path d="M12 20.5V14M12 14 5.5 7.5M12 14l6.5-6.5M5 12V7h5M14 7h5v5" />,
  lock: <path d="M7 10.5h10a2 2 0 0 1 2 2V18a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2v-5.5a2 2 0 0 1 2-2ZM8.5 10.5V7.5a3.5 3.5 0 0 1 7 0v3" />,
  alert: <path d="M12 5.5v8M12 18.2h.01" />,
  sun: <path d="M12 16.5a4.5 4.5 0 1 0 0-9 4.5 4.5 0 0 0 0 9ZM12 2.8v1.7M12 19.5v1.7M2.8 12h1.7M19.5 12h1.7M5.5 5.5l1.2 1.2M17.3 17.3l1.2 1.2M18.5 5.5l-1.2 1.2M6.7 17.3l-1.2 1.2" />,
  moon: <path d="M19.8 14.2A8.3 8.3 0 0 1 9.8 4.2a8.3 8.3 0 1 0 10 10Z" />,
  auto: <><path d="M12 20.5a8.5 8.5 0 1 0 0-17 8.5 8.5 0 0 0 0 17Z" /><path d="M12 3.5a8.5 8.5 0 0 1 0 17Z" fill="currentColor" /></>,
} satisfies Record<string, JSX.Element>;

export type IconName = keyof typeof PATHS;

export function Icon({ name, className = 'mx-i' }: { name: IconName; className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {PATHS[name]}
    </svg>
  );
}

const CATEGORY_ICONS: readonly [RegExp, IconName][] = [
  [/餐|食|飲|咖啡/, 'food'],
  [/居|房|租屋|水電|家/, 'home'],
  [/交通|車|油|捷運/, 'car'],
  [/訂閱|娛樂|影/, 'play'],
  [/醫|健康|保險/, 'heart'],
  [/教育|學習|書/, 'book'],
  [/購物|服飾/, 'bag'],
  [/生活|日用|雜/, 'cart'],
  [/還款|貸/, 'bank'],
  [/薪|收入|獎金|租金|年金|津貼/, 'in'],
];

/** 收支分類的圖示：依名稱挑；使用者自訂、認不得的分類用收據 */
export const categoryIcon = (category: string | null | undefined): IconName =>
  CATEGORY_ICONS.find(([re]) => re.test(category ?? ''))?.[1] ?? 'receipt';
