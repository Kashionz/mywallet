import * as Menu from 'radix-ui/dropdown-menu';
import type { MoreItem } from '../../../components/wb/MoreMenu';

interface Props {
  items: readonly MoreItem[];
}

/**
 * 固定收支 hero 右上的「新增規則」主鈕：設計稿是一顆鈕，但規則有收入與
 * 支出兩種（兩個不同的視窗），所以按下去先選一種。選單外觀跟 ⋯ 選單一樣。
 */
export default function AddRuleMenu({ items }: Props) {
  if (items.length === 0) return null;
  return (
    <Menu.Root modal={false}>
      <Menu.Trigger asChild>
        <button type="button" className="pill primary">
          新增規則
        </button>
      </Menu.Trigger>
      <Menu.Portal>
        <Menu.Content className="wb-menu" align="end" sideOffset={6}>
          {items.map((it) => (
            <Menu.Item key={it.key} className="wb-menu-item" disabled={it.disabled} onSelect={it.onSelect}>
              {it.label}
            </Menu.Item>
          ))}
        </Menu.Content>
      </Menu.Portal>
    </Menu.Root>
  );
}
