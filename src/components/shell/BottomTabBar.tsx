import type { Page } from '../../types';
import { NAV_ITEMS, NavGlyph } from '../../navIcons';

interface Props {
  page: Page;
  onPage: (page: Page) => void;
  hidePages?: readonly Page[];
  counts: { stocks: number; cash: number; liabilities: number };
}

export default function BottomTabBar({ page, onPage, hidePages = [], counts }: Props) {
  const items = NAV_ITEMS.filter((item) => !hidePages.includes(item.id));

  const badge = (id: Page): string => {
    if (id === 'stocks' && counts.stocks) return String(counts.stocks);
    if (id === 'cash' && counts.cash) return String(counts.cash);
    if (id === 'liabilities' && counts.liabilities) return String(counts.liabilities);
    return '';
  };

  return (
    <nav className="bottom-tab" aria-label="主選單">
      {items.map((item) => {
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
    </nav>
  );
}
