import type { ReactNode } from 'react';

interface Props {
  children: ReactNode;
  className?: string;
}

export default function CardList({ children, className }: Props) {
  return <div className={['card-list', className].filter(Boolean).join(' ')}>{children}</div>;
}
