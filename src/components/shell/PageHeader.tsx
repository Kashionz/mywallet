import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import type { SubDef, SubId } from '../../nav';

/**
 * 桌機頁首：群組名稱＋一行說明，下面是子分頁標籤；右側是行情狀態（一行小字）與
 * 這一頁的動作（隱藏總資產）。標籤是 tablist 的樣子，但切換的是頁面，所以用
 * 導覽語意（aria-current），不是 role=tab。
 */
interface Props {
  title: string;
  meta?: string;
  subs: readonly SubDef[];
  sub: SubId;
  onSub: (sub: SubId) => void;
  actions?: ReactNode;
  /** 行情狀態（QuoteStatus），放在動作的左邊 */
  status?: ReactNode;
}

/** 選中標籤底下那條線的位置（滑過去，不是直接跳） */
function useIndicator(sub: SubId, count: number) {
  const navRef = useRef<HTMLElement | null>(null);
  const [box, setBox] = useState<{ left: number; width: number } | null>(null);
  useLayoutEffect(() => {
    const nav = navRef.current;
    const measure = () => {
      const el = nav?.querySelector<HTMLElement>('[aria-current="page"]');
      setBox(el ? { left: el.offsetLeft + 12, width: Math.max(0, el.offsetWidth - 24) } : null);
    };
    measure();
    // 字型載入完、側欄調寬之後標籤會變寬，跟著重量
    const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(measure) : null;
    if (nav && ro) ro.observe(nav);
    void document.fonts?.ready.then(measure);
    return () => ro?.disconnect();
  }, [sub, count]);
  return { navRef, box };
}

export default function PageHeader({ title, meta, subs, sub, onSub, actions, status }: Props) {
  const { navRef, box } = useIndicator(sub, subs.length);
  return (
    <header className="ph">
      <div className="ph-top">
        <h1 className="ph-title">
          {title}
          {meta && <span className="ph-meta">{meta}</span>}
        </h1>
        {(actions || status) && (
          <div className="ph-actions">
            {status}
            {actions}
          </div>
        )}
      </div>
      {subs.length > 1 && (
        <nav className="ph-tabs" aria-label={`${title}分頁`} ref={navRef}>
          {subs.map((s) => (
            <button
              key={s.id}
              type="button"
              className="ph-tab"
              aria-current={s.id === sub ? 'page' : undefined}
              onClick={() => onSub(s.id)}
            >
              {s.label}
            </button>
          ))}
          {box && (
            <span
              className="ph-indicator"
              aria-hidden="true"
              style={{ transform: `translateX(${box.left}px)`, width: box.width }}
            />
          )}
        </nav>
      )}
    </header>
  );
}
