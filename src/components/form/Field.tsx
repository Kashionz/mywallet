import { cloneElement, useId, type ReactElement, type ReactNode } from 'react';
import { cx } from './cx';

/** Field 會蓋到子元件上的無障礙屬性 */
export interface FieldControlProps {
  id?: string;
  'aria-labelledby'?: string;
  'aria-describedby'?: string;
  'aria-invalid'?: boolean;
}

export interface FieldProps {
  /** 欄名：11px/650 ink-3，放在控制項上方 */
  label: ReactNode;
  /**
   * - `'control'`（預設）：單一輸入框／下拉。欄名是 `<label htmlFor>`，子元件拿到 `id`。
   * - `'group'`：一組按鈕（Chips、FormSegmented）。欄名是一般文字，子元件拿到
   *   `aria-labelledby` —— `<label>` 指向 radiogroup 在語意上不成立。
   */
  kind?: 'control' | 'group';
  /** 控制項的 id；省略時自動產生 */
  id?: string;
  /** 控制項下方的說明（11px ink-3），也會掛在 aria-describedby */
  hint?: ReactNode;
  /** 錯誤訊息（role=alert），子元件同時拿到 aria-invalid */
  error?: ReactNode;
  /** 欄名右側的小動作或資訊（例如手續費的「修改」、備註的字數） */
  aside?: ReactNode;
  className?: string;
  children: ReactElement<FieldControlProps>;
}

/**
 * 表單欄位：欄名在上、控制項在下，選填說明與錯誤。
 *
 * 子元件用 `cloneElement` 補上 id／aria-*，所以呼叫端不用自己配對 id。
 */
export default function Field({ label, kind = 'control', id, hint, error, aside, className, children }: FieldProps) {
  const auto = useId();
  const controlId = id ?? `fm-${auto.replace(/:/g, '')}`;
  const labelId = `${controlId}-label`;
  const hintId = hint ? `${controlId}-hint` : undefined;
  const errorId = error ? `${controlId}-error` : undefined;
  const describedBy =
    [children.props['aria-describedby'], hintId, errorId].filter(Boolean).join(' ') || undefined;

  const control = cloneElement(children, {
    ...(kind === 'group' ? { 'aria-labelledby': labelId } : { id: controlId }),
    'aria-describedby': describedBy,
    'aria-invalid': error ? true : children.props['aria-invalid'],
  });

  return (
    <div className={cx('fm-field', error ? 'has-error' : null, className)}>
      <div className="fm-label-row">
        {kind === 'group' ? (
          <span id={labelId} className="fm-label">
            {label}
          </span>
        ) : (
          <label id={labelId} htmlFor={controlId} className="fm-label">
            {label}
          </label>
        )}
        {aside != null && aside !== false && <span className="fm-aside">{aside}</span>}
      </div>
      {control}
      {hint && (
        <div id={hintId} className="fm-hint">
          {hint}
        </div>
      )}
      {error && (
        <div id={errorId} className="fm-error" role="alert">
          {error}
        </div>
      )}
    </div>
  );
}
