import type { ReactNode } from 'react';
import Button, { type ButtonProps } from './Button';
import { useResultFlash } from '../hooks/useResultFlash';

/**
 * 寫進剪貼簿。`navigator.clipboard` 不在（舊 WebView、非安全來源）時退回 execCommand；
 * 兩條路都沒寫成功就丟錯 —— 呼叫端才講得出「複製失敗」，不會安靜地什麼都沒複製到。
 */
export async function copyText(text: string): Promise<void> {
  if (navigator.clipboard?.writeText) return navigator.clipboard.writeText(text);
  const field = document.createElement('textarea');
  field.value = text;
  field.style.position = 'fixed';
  field.style.opacity = '0';
  document.body.appendChild(field);
  field.select();
  let ok = false;
  try {
    ok = document.execCommand('copy');
  } finally {
    field.remove();
  }
  if (!ok) throw new Error('剪貼簿無法寫入');
}

interface Props extends Omit<ButtonProps, 'onClick' | 'status' | 'busy' | 'doneLabel' | 'errorLabel' | 'children'> {
  /** 要複製的字；給函式的話按下去才算（大份 JSON 不用每次 render 都序列化） */
  text: string | (() => string);
  children: ReactNode;
  doneLabel?: string;
  errorLabel?: string;
  onCopied?: () => void;
  onCopyError?: (error: unknown) => void;
}

/**
 * 複製鈕（UI Stacks copy-button）：按下去字變成「✓ 已複製」約 1.5 秒再變回來；
 * 剪貼簿拒絕寫入時換成「! 複製失敗」並左右搖一下。寬度、無障礙名稱的處理都在 Button。
 */
export default function CopyButton({
  text,
  children,
  doneLabel = '已複製',
  errorLabel = '複製失敗',
  onCopied,
  onCopyError,
  className = 'btn',
  ...rest
}: Props) {
  const [result, flash] = useResultFlash();
  const copy = async () => {
    try {
      await copyText(typeof text === 'function' ? text() : text);
      flash('done');
      onCopied?.();
    } catch (e) {
      flash('error');
      onCopyError?.(e);
    }
  };
  return (
    <Button
      {...rest}
      className={className}
      status={result ?? 'idle'}
      doneLabel={doneLabel}
      errorLabel={errorLabel}
      onClick={() => void copy()}
    >
      {children}
    </Button>
  );
}
