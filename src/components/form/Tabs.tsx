import type { KeyboardEvent, ReactNode } from 'react';
import SegThumb from '../wb/SegThumb';
import { cx } from './cx';

export interface TabItem<T extends string = string> {
  value: T;
  label: ReactNode;
  disabled?: boolean;
}

export interface TabsProps<T extends string = string> {
  items: readonly TabItem<T>[];
  value: T;
  onChange: (value: T) => void;
  /** tablist 的無障礙名稱（例如「記一筆類型」） */
  label: string;
  /** tab／panel 的 id 前綴；panel 用 `panelId(idBase, value)` 取 id */
  idBase: string;
  /**
   * segmented 外觀（灰底容器 ＋ 會滑動的白色選中片）。桌機也用這個樣子，不只手機；
   * 省略 = 底線分頁（設定的連線分頁）。
   */
  segmented?: boolean;
  className?: string;
}

export const tabId = (base: string, value: string): string => `${base}-tab-${value}`;
export const panelId = (base: string, value: string): string => `${base}-panel-${value}`;

/**
 * Modal 標題下的分頁列（記一筆的 交易／消費）。
 *
 * 各 `flex:1`、padding 8px 0、圓角 10px 10px 0 0；選中 = 2px --accent 底線 ＋
 * rgba(255,255,255,.8) 底 ＋ 650。role=tablist，左右鍵切換（自動啟用）。
 * 手機底部彈出時由 CSS 換成 segmented 外觀（設計稿的手機記一筆）；`segmented` 讓桌機也一樣。
 */
export default function Tabs<T extends string = string>({
  items,
  value,
  onChange,
  label,
  idBase,
  segmented = false,
  className,
}: TabsProps<T>) {
  const usable = items.filter((t) => !t.disabled).map((t) => t.value);

  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const delta = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
    const edge = e.key === 'Home' ? usable[0] : e.key === 'End' ? usable[usable.length - 1] : undefined;
    if (!delta && !edge) return;
    e.preventDefault();
    const at = usable.indexOf(value);
    const next = edge ?? usable[(at + delta + usable.length) % usable.length];
    if (next === undefined) return;
    onChange(next);
    document.getElementById(tabId(idBase, next))?.focus();
  };

  return (
    <div
      role="tablist"
      aria-label={label}
      className={cx('fm-tabs', segmented && 'fm-tabs--seg', className)}
      onKeyDown={onKey}
    >
      {segmented && <SegThumb activeSelector=".fm-tab.is-on" dep={value} />}
      {items.map((t) => {
        const on = t.value === value;
        return (
          <button
            key={t.value}
            type="button"
            role="tab"
            id={tabId(idBase, t.value)}
            aria-selected={on}
            aria-controls={panelId(idBase, t.value)}
            tabIndex={on ? 0 : -1}
            disabled={t.disabled}
            className={cx('fm-tab', on && 'is-on')}
            onClick={() => onChange(t.value)}
          >
            {t.label}
          </button>
        );
      })}
    </div>
  );
}

export interface TabPanelProps {
  idBase: string;
  value: string;
  active: boolean;
  className?: string;
  children: ReactNode;
}

/**
 * 分頁內容。不在前面的那一頁用 `hidden` 藏起來而**不卸載** —— 交易填到一半
 * 切去記消費再切回來，草稿要還在。
 */
export function TabPanel({ idBase, value, active, className, children }: TabPanelProps) {
  return (
    <div
      role="tabpanel"
      id={panelId(idBase, value)}
      aria-labelledby={tabId(idBase, value)}
      hidden={!active}
      className={className}
    >
      {children}
    </div>
  );
}
