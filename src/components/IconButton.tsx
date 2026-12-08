import Button, { type ButtonProps } from './Button';

/** 列尾工具鈕的圖示。`close` 與 `remove` 同一個 ×（語意不同：關閉 vs 移除一列） */
type IconName = 'edit' | 'trash' | 'close' | 'remove';

interface Props extends Omit<ButtonProps, 'aria-label' | 'icon'> {
  label: string;
  icon: IconName;
}

function Icon({ name }: { name: IconName }) {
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

  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="m7 7 10 10M17 7 7 17" />
    </svg>
  );
}

/**
 * 列尾工具鈕（編輯、刪除、關閉）。走共用的 `Button`：按下回彈、`busy` 時圖示換成轉圈。
 */
export default function IconButton({ label, icon, className = '', type = 'button', children, ...props }: Props) {
  return (
    <Button
      {...props}
      type={type}
      className={className ? `btn ghost icon ${className}` : 'btn ghost icon'}
      aria-label={label}
      icon={<Icon name={icon} />}
    >
      {children}
    </Button>
  );
}
