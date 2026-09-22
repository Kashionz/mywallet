import { Children, type ReactNode } from 'react';
import { cx } from './cx';

export interface SummaryBlockProps {
  /** 左側的名稱（「預估總金額」） */
  label: ReactNode;
  /** 右側的數字（已格式化；19px/670 等寬） */
  value: ReactNode;
  /** 名稱下方的小字（「成交 118,000 · 含費 168」） */
  detail?: ReactNode;
  /**
   * 數字的字色。預設中性（主文字色）—— 金額本身不是漲跌；只有損益類才傳 up/down。
   */
  tone?: 'up' | 'down';
  /** 主列下方的附加列（已實現損益、警告） */
  children?: ReactNode;
  className?: string;
}

/**
 * 表單底部的彙總塊：底 rgba(60,60,67,.05)、圓角 12px，名稱在左、數字在右。
 * 數字是 aria-live=polite —— 試算結果會在輸入時更新，螢幕閱讀器要聽得到。
 */
export default function SummaryBlock({ label, value, detail, tone, children, className }: SummaryBlockProps) {
  return (
    <div className={cx('fm-summary', className)}>
      <div className="fm-summary-main">
        <div className="fm-summary-text">
          <span className="fm-summary-label">{label}</span>
          {detail != null && detail !== false && <span className="fm-summary-detail">{detail}</span>}
        </div>
        <span className={cx('fm-summary-value', tone)} aria-live="polite">
          {value}
        </span>
      </div>
      {Children.toArray(children).some((c) => c !== '') && <div className="fm-summary-extra">{children}</div>}
    </div>
  );
}
