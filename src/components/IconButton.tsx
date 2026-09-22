import type { ButtonHTMLAttributes } from 'react';

export type IconName =
  | 'edit'
  | 'trash'
  | 'close'
  | 'remove'
  | 'refresh'
  | 'settings'
  | 'connection'
  | 'appearance'
  | 'export'
  | 'cloud';

interface Props extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'aria-label'> {
  label: string;
  icon: IconName;
}

export function Icon({ name }: { name: IconName }) {
  if (name === 'edit') {
    return (
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <path d="m4 16.8-.7 3.9 3.9-.7L18.5 8.7l-3.2-3.2L4 16.8Z" />
        <path d="m13.8 7 3.2 3.2M5.8 20.2h12.4" />
      </svg>
    );
  }

  if (name === 'trash') {
    return (
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <path d="M4.5 7.5h15M9 7.5V5h6v2.5M7 7.5l.8 12h8.4l.8-12M10 11v5M14 11v5" />
      </svg>
    );
  }

  if (name === 'refresh') {
    return (
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <path d="M19 8.5A7.5 7.5 0 0 0 5.7 6.1L4 8M4 8V4M4 8h4" />
        <path d="M5 15.5A7.5 7.5 0 0 0 18.3 17.9L20 16M20 16v4M20 16h-4" />
      </svg>
    );
  }

  if (name === 'settings') {
    return (
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <path d="m9.7 4.5.5-1.5h3.6l.5 1.5 1.5.9 1.5-.4 1.8 3.1-1.1 1.1v1.8l1.1 1.1-1.8 3.1-1.5-.4-1.5.9-.5 1.5h-3.6l-.5-1.5-1.5-.9-1.5.4-1.8-3.1 1.1-1.1V9.2L4.9 8.1l1.8-3.1 1.5.4 1.5-.9Z" />
        <circle cx="12" cy="10.1" r="2.5" />
      </svg>
    );
  }

  if (name === 'connection') {
    return (
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <path d="M8.5 8.5 5 5m10.5 10.5L19 19M5 19l3.5-3.5M15.5 8.5 19 5" />
        <circle cx="12" cy="12" r="3.2" />
      </svg>
    );
  }

  if (name === 'appearance') {
    return (
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <path d="M12 3a9 9 0 1 0 9 9c0-.7-.6-1.2-1.3-1.2H17a3 3 0 0 1-3-3V4.3C14 3.6 13.4 3 12.7 3H12Z" />
        <circle cx="7.2" cy="11" r=".8" />
        <circle cx="9" cy="7.2" r=".8" />
      </svg>
    );
  }

  if (name === 'cloud') {
    return (
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <path d="M7.2 18.2h9.7a4.1 4.1 0 0 0 .6-8.1 5.8 5.8 0 0 0-11.1 1A3.6 3.6 0 0 0 7.2 18.2Z" />
      </svg>
    );
  }

  if (name === 'export') {
    return (
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <path d="M12 3v12m0 0 4-4m-4 4-4-4M5 18v2h14v-2" />
      </svg>
    );
  }

  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="m7 7 10 10M17 7 7 17" />
    </svg>
  );
}

export default function IconButton({ label, icon, className = '', type = 'button', children, ...props }: Props) {
  return (
    <button
      {...props}
      type={type}
      className={className ? `btn ghost icon ${className}` : 'btn ghost icon'}
      aria-label={label}
    >
      <Icon name={icon} />
      {children}
    </button>
  );
}
