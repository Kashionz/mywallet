import { useCallback, useState } from 'react';

export type FieldError<F extends string = string> = { field: F | ''; message: string } | null;

/**
 * 表單欄位錯誤狀態。
 * `field` 有值 = 這則錯誤屬於某一格；空字串 = 整張表單的錯（畫在操作列上方）。
 */
export function useFieldError<F extends string = string>() {
  const [err, setErr] = useState<FieldError<F>>(null);
  const errorFor = useCallback((field: F) => (err?.field === field ? err.message : undefined), [err]);
  const clearErr = useCallback(
    (field: F) => setErr((cur) => (cur?.field === field ? null : cur)),
    [],
  );
  return { err, setErr, errorFor, clearErr };
}
