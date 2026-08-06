import type { ReactNode } from 'react';

export interface CardMetaItem {
  label: string;
  value: ReactNode;
}

interface Props {
  items: CardMetaItem[];
}

export default function CardMeta({ items }: Props) {
  return (
    <dl className="card-meta">
      {items.map((it) => (
        <div key={it.label} className="card-meta-item">
          <dt>{it.label}</dt>
          <dd>{it.value}</dd>
        </div>
      ))}
    </dl>
  );
}
