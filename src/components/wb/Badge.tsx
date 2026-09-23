import type { ReactNode } from 'react';

/**
 * 小標籤：交易的買／賣、股息的待領／已領、固定收支的類型、再平衡的動作。
 *
 * - `up` / `down`：只給買賣別這種「交易方向」用（買進 up、賣出 down），
 *   跟著使用者的紅漲綠跌偏好。
 * - `warn`：待領、還款、需要處理的事。
 * - `accent2`：收入。
 * - `neutral`：其他（已領、支出、分期…）。
 * - `pill`：圓角 999 的大一號（「需調整」）。class 是 `round` 不是 `pill` ——
 *   `.pill` 是按鈕的樣式（框線、hover 變白），靜態的標籤不能吃到。
 */
export type BadgeTone = 'up' | 'down' | 'warn' | 'accent2' | 'neutral';

interface Props {
  tone?: BadgeTone;
  pill?: boolean;
  title?: string;
  children: ReactNode;
}

export default function Badge({ tone = 'neutral', pill = false, title, children }: Props) {
  return (
    <span className={`wb-badge ${tone}${pill ? ' round' : ''}`} title={title}>
      {children}
    </span>
  );
}
