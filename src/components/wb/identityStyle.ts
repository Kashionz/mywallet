import type { CSSProperties } from 'react';

/** 以代號或機構名稱固定識別色，切頁與排序不會改變顏色。 */
export function identityStyle(label: string): CSSProperties {
  let hash = 0;
  for (const char of label) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return { '--identity': `var(--chart-${1 + hash % 8})` } as CSSProperties;
}
