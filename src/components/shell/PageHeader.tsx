import type { ReactNode } from 'react';
import type { SubDef, SubId } from '../../nav';

/**
 * 桌機頁首：群組名稱＋一行說明，下面是子分頁標籤；右側放這一頁的動作
 * （隱藏總資產、⋯ 選單）。標籤是 tablist 的樣子，但切換的是頁面，所以用
 * 導覽語意（aria-current），不是 role=tab。
 */
interface Props {
  title: string;
  meta?: string;
  subs: readonly SubDef[];
  sub: SubId;
  onSub: (sub: SubId) => void;
  actions?: ReactNode;
}

export default function PageHeader({ title, meta, subs, sub, onSub, actions }: Props) {
  return (
    <header className="ph">
      <div className="ph-top">
        <h1 className="ph-title">
          {title}
          {meta && <span className="ph-meta">{meta}</span>}
        </h1>
        {actions && <div className="ph-actions">{actions}</div>}
      </div>
      {subs.length > 1 && (
        <nav className="ph-tabs" aria-label={`${title}分頁`}>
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
        </nav>
      )}
    </header>
  );
}
