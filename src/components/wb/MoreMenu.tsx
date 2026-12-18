import type { ReactElement } from 'react';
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
  /**
   * 手機：項目撐到 40px。
   *
   * 選單被 portal 到 `body`，所以 `.mx-app .wb-menu-item` 這種子選擇器碰不到它
   * —— 標記只能從這裡掛上去。桌機維持 32px（那裡有滑鼠，也沒有 hero ⋯ 是唯一
   * 入口這件事）。
   */
  mobile?: boolean;
  /**
   * 換掉「⋯」觸發鈕（整顆 `<button>`，會被 `asChild` 接上開關）。固定收支的
   * 「新增規則」主鈕就是這樣：一顆鈕、按下去先選收入或支出。
   */
  trigger?: ReactElement;
}

/**
 * hero 右上的「⋯」：設計稿沒有、但既有功能還需要的入口（新增持股、賣出試算、
 * 換匯、刪除帳戶…）收在這裡，不另外長出一排按鈕。沒有項目時整顆不顯示。
 */
export default function MoreMenu({
  items,
  label = '更多動作',
  triggerClassName = 'pill icon',
  mobile = false,
  trigger,
}: Props) {
  if (items.length === 0) return null;
  return (
    <Menu.Root modal={false}>
      <Menu.Trigger asChild>
        {trigger ?? (
          <button type="button" className={triggerClassName} aria-label={label} title={label}>
            <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
              <circle cx="5.5" cy="12" r="1.6" />
              <circle cx="12" cy="12" r="1.6" />
              <circle cx="18.5" cy="12" r="1.6" />
            </svg>
          </button>
        )}
      </Menu.Trigger>
      <Menu.Portal>
        <Menu.Content className={mobile ? 'wb-menu mobile' : 'wb-menu'} align="end" sideOffset={6}>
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
