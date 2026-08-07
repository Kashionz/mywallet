import type { ReactNode } from 'react';
import { motion } from 'motion/react';
import { listItem, listTween, staggerDelay } from '../../motion';

interface Props {
  title: ReactNode;
  subtitle?: ReactNode;
  primary?: ReactNode;
  secondary?: ReactNode;
  meta?: ReactNode;
  actions?: ReactNode;
  expanded?: boolean;
  onToggle?: () => void;
  children?: ReactNode;
  index?: number;
}

export default function CardRow({
  title,
  subtitle,
  primary,
  secondary,
  meta,
  actions,
  expanded,
  onToggle,
  children,
  index = 0,
}: Props) {
  return (
    <motion.article
      className="card-row"
      data-expanded={expanded || undefined}
      variants={listItem}
      initial="initial"
      animate="animate"
      transition={{ ...listTween, delay: staggerDelay(index) }}
    >
      <div className="card-row-main">
        {onToggle && (
          <button
            type="button"
            className="row-toggle card-row-toggle"
            aria-expanded={expanded}
            onClick={onToggle}
          >
            <svg
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <path d="M9 6l6 6-6 6" />
            </svg>
          </button>
        )}
        <button
          type="button"
          className="card-row-text"
          onClick={onToggle}
          aria-expanded={onToggle ? expanded : undefined}
          disabled={!onToggle}
        >
          <div className="card-row-title">{title}</div>
          {subtitle && <div className="card-row-sub">{subtitle}</div>}
        </button>
        <div className="card-row-nums">
          {primary != null && <div className="card-row-primary">{primary}</div>}
          {secondary != null && <div className="card-row-secondary">{secondary}</div>}
        </div>
      </div>
      {meta && <div className="card-row-meta">{meta}</div>}
      {actions && <div className="card-row-actions">{actions}</div>}
      {expanded && children && <div className="card-row-detail">{children}</div>}
    </motion.article>
  );
}
