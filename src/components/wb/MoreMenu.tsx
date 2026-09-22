import * as Menu from 'radix-ui/dropdown-menu';

export interface MoreItem {
  key: string;
  label: string;
  onSelect: () => void;
  danger?: boolean;
  disabled?: boolean;
}

interface Props {
  items: readonly MoreItem[];
  label?: string;
  /** 觸發鈕的樣式：桌機 hero 是藥丸（預設），手機 hero 是 30px 圓鈕 */
  triggerClassName?: string;
}

/**
 * hero 右上的「⋯」：設計稿沒有、但既有功能還需要的入口（新增持股、賣出試算、
 * 換匯、刪除帳戶…）收在這裡，不另外長出一排按鈕。沒有項目時整顆不顯示。
 */
export default function MoreMenu({ items, label = '更多動作', triggerClassName = 'pill icon' }: Props) {
  if (items.length === 0) return null;
  return (
    <Menu.Root modal={false}>
      <Menu.Trigger asChild>
        <button type="button" className={triggerClassName} aria-label={label} title={label}>
          <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
            <circle cx="5.5" cy="12" r="1.6" />
            <circle cx="12" cy="12" r="1.6" />
            <circle cx="18.5" cy="12" r="1.6" />
          </svg>
        </button>
      </Menu.Trigger>
      <Menu.Portal>
        <Menu.Content className="wb-menu" align="end" sideOffset={6}>
          {items.map((it) => (
            <Menu.Item
              key={it.key}
              className={it.danger ? 'wb-menu-item danger' : 'wb-menu-item'}
              disabled={it.disabled}
              onSelect={it.onSelect}
            >
              {it.label}
            </Menu.Item>
          ))}
        </Menu.Content>
      </Menu.Portal>
    </Menu.Root>
  );
}
