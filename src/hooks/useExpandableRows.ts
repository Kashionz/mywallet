import { useCallback, useState, type KeyboardEvent } from 'react';

/**
 * 表格列展開狀態與鍵盤操作（Enter / Space 切換）。
 * 交易紀錄、股息、負債等可展開明細的表格共用。
 */
export function useExpandableRows(onExpand?: (key: string, opening: boolean) => void) {
  const [openRows, setOpenRows] = useState<ReadonlySet<string>>(new Set());

  const toggle = useCallback(
    (key: string) => {
      setOpenRows((prev) => {
        const next = new Set(prev);
        const opening = !next.has(key);
        if (opening) next.add(key);
        else next.delete(key);
        onExpand?.(key, opening);
        return next;
      });
    },
    [onExpand],
  );

  const onRowKey = useCallback(
    (e: KeyboardEvent, key: string) => {
      if (e.target !== e.currentTarget) return;
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        toggle(key);
      }
    },
    [toggle],
  );

  return { openRows, toggle, onRowKey };
}
