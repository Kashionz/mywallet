import { useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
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

/** 這個元素現在有沒有實際在跑的過渡（測試環境、減少動態效果時是 0） */
function hasTransition(el: HTMLElement): boolean {
  const d = getComputedStyle(el).transitionDuration;
  return Boolean(d) && d.split(',').some((t) => parseFloat(t) > 0);
}

/**
 * 次要欄位的收合區（設計稿沒畫、但既有功能要保留的欄位放這裡）。
 *
 * 收起時內容不卸載：裡面是受控欄位，狀態在父層，展開收合都不會掉值。
 *
 * 展開／收合有高度過渡（`grid-template-rows: 0fr → 1fr`）：
 * - 展開：先拿掉 `hidden`，下一格再加 `is-expanded`，高度才有東西可以長。
 * - 收合：先拿掉 `is-expanded` 跑完收起，`transitionend` 之後才補回 `hidden` ——
 *   收起後裡面的欄位不能被 Tab 到、也不在無障礙樹裡。
 * 沒有過渡時（減少動態效果、測試環境）直接切換。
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
  const wrapRef = useRef<HTMLDivElement>(null);
  // 收合動畫還沒跑完：內容先別 hidden
  const [closing, setClosing] = useState(false);
  const [expanded, setExpanded] = useState(isOpen);
  const first = useRef(true);
  // 一關起來的**同一次 render** 就標成收合中：要是先 render 一次 hidden（display:none）
  // 再在 effect 裡補 closing，瀏覽器量到的是「從 none 出現」，1fr → 0fr 的過渡根本不會跑
  const [prevOpen, setPrevOpen] = useState(isOpen);
  if (prevOpen !== isOpen) {
    setPrevOpen(isOpen);
    if (!isOpen) setClosing(true);
  }

  useLayoutEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    const el = wrapRef.current;
    if (isOpen) {
      setClosing(false);
      if (!el || !hasTransition(el)) {
        setExpanded(true);
        return;
      }
      // 兩格：第一格 display 從 none 恢復、量到 0fr，第二格才開始長
      let id2 = 0;
      const id1 = requestAnimationFrame(() => {
        id2 = requestAnimationFrame(() => setExpanded(true));
      });
      return () => {
        cancelAnimationFrame(id1);
        cancelAnimationFrame(id2);
      };
    }
    setExpanded(false);
    if (!el || !hasTransition(el)) {
      setClosing(false);
      return;
    }
    setClosing(true);
    const done = () => setClosing(false);
    const onEnd = (e: TransitionEvent) => {
      if (e.target === el) done();
    };
    el.addEventListener('transitionend', onEnd);
    const fallback = window.setTimeout(done, 700);
    return () => {
      el.removeEventListener('transitionend', onEnd);
      window.clearTimeout(fallback);
    };
  }, [isOpen]);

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
      <div
        ref={wrapRef}
        id={regionId}
        className={cx('fm-more-wrap', expanded && 'is-expanded')}
        hidden={!isOpen && !closing}
      >
        <div className="fm-more-clip">
          <div className="fm-more-body">{children}</div>
        </div>
      </div>
    </div>
  );
}
