import { useState } from 'react';
import type { Page } from '../../types';
import { NAV_ITEMS, NavGlyph } from '../../navIcons';

interface Props {
  page: Page;
  onPage: (page: Page) => void;
  hidePages?: readonly Page[];
  counts: { stocks: number; cash: number; liabilities: number };
}

export default function BottomTabBar({ page, onPage, hidePages = [], counts }: Props) {
  const [moreOpen, setMoreOpen] = useState(false);
  const items = NAV_ITEMS.filter((item) => !hidePages.includes(item.id));
  const primaryIds: readonly Page[] = ['overview', 'stocks', 'cash', 'liabilities'];
  const primary = items.filter((item) => primaryIds.includes(item.id));
  const secondary = items.filter((item) => !primaryIds.includes(item.id));
  const moreActive = secondary.some((item) => item.id === page);

  const badge = (id: Page): string => {
    if (id === 'stocks' && counts.stocks) return String(counts.stocks);
    if (id === 'cash' && counts.cash) return String(counts.cash);
    if (id === 'liabilities' && counts.liabilities) return String(counts.liabilities);
    return '';
  };

  return (
    <nav className="bottom-tab" aria-label="主選單">
      {moreOpen && (
        <div className="bottom-more-menu" role="menu">
          {secondary.map((item) => (
            <button
              key={item.id}
              type="button"
              role="menuitem"
              className={page === item.id ? 'bottom-more-item on' : 'bottom-more-item'}
              onClick={() => {
                onPage(item.id);
                setMoreOpen(false);
              }}
            >
              <NavGlyph page={item.id} />
              <span>{item.label}</span>
            </button>
          ))}
        </div>
      )}
      {primary.map((item) => {
        const on = page === item.id;
        const b = badge(item.id);
        return (
          <button
            key={item.id}
            type="button"
            className={on ? 'bottom-tab-item on' : 'bottom-tab-item'}
            aria-current={on ? 'page' : undefined}
            onClick={() => onPage(item.id)}
          >
            <span className="bottom-tab-ico">
              <NavGlyph page={item.id} />
              {b && <span className="bottom-tab-badge">{b}</span>}
            </span>
            <span className="bottom-tab-label">{item.short}</span>
          </button>
        );
      })}
      <button
        type="button"
        className={moreActive ? 'bottom-tab-item on' : 'bottom-tab-item'}
        aria-expanded={moreOpen}
        aria-label="更多分頁"
        onClick={() => setMoreOpen((value) => !value)}
      >
        <span className="bottom-tab-ico">
          <svg className="ico" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
            <circle cx="5" cy="12" r="1.7" />
            <circle cx="12" cy="12" r="1.7" />
            <circle cx="19" cy="12" r="1.7" />
          </svg>
        </span>
        <span className="bottom-tab-label">更多</span>
      </button>
    </nav>
  );
}
