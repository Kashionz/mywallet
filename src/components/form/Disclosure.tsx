import { useId, useState, type ReactNode } from 'react';
import { cx } from './cx';

export interface DisclosureProps {
  /** 開關的字；預設「更多」 */
  label?: ReactNode;
  /** 收起時接在右邊的一行摘要（例如「現金帳戶 · 備註」），讓人知道裡面有什麼 */
  summary?: ReactNode;
  /** 受控 */
  open?: boolean;
  /** 非受控的初始值（預設 false）。預填／編輯帶了裡面的欄位時傳 true */
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
  className?: string;
  children: ReactNode;
}

/**
 * 次要欄位的收合區（設計稿沒畫、但既有功能要保留的欄位放這裡）。
 *
 * 收起時內容只是 `hidden`，不卸載：裡面是受控欄位，狀態在父層，展開收合都不會掉值。
 */
export default function Disclosure({
  label = '更多',
  summary,
  open,
  defaultOpen = false,
  onOpenChange,
  className,
  children,
}: DisclosureProps) {
  const [inner, setInner] = useState(defaultOpen);
  const isOpen = open ?? inner;
  const regionId = `fm-more-${useId().replace(/:/g, '')}`;

  const toggle = () => {
    const next = !isOpen;
    if (open === undefined) setInner(next);
    onOpenChange?.(next);
  };

  return (
    <div className={cx('fm-more', isOpen && 'is-open', className)}>
      <button
        type="button"
        className="fm-more-toggle"
        aria-expanded={isOpen}
        aria-controls={regionId}
        onClick={toggle}
      >
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="m9 6 6 6-6 6" />
        </svg>
        <span className="fm-more-label">{label}</span>
        {!isOpen && summary != null && summary !== false && <span className="fm-more-summary">{summary}</span>}
      </button>
      <div id={regionId} className="fm-more-body" hidden={!isOpen}>
        {children}
      </div>
    </div>
  );
}
