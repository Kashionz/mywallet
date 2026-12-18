import { Children, type ReactNode } from 'react';
import { useIsMobile } from '../../hooks/useMediaQuery';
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
  /**
   * 存不了的原因（餘額不足、還款超過餘額）。桌機接在附加列最後；手機的附加列要捲到底才
   * 看得到，所以跟合計放在同一張、一起釘住。
   */
  alert?: ReactNode;
  /** 手機：數字還出不來，但已經在填了（試算中、批次還差幾股）—— 卡片留著，不收成一行說明 */
  live?: boolean;
  className?: string;
}

/**
 * 表單底部的彙總塊：底 rgba(60,60,67,.05)、圓角 12px，名稱在左、數字在右。
 * 數字是 aria-live=polite —— 試算結果會在輸入時更新，螢幕閱讀器要聽得到。
 */
export default function SummaryBlock({ label, value, detail, tone, children, alert, live = false, className }: SummaryBlockProps) {
  const mobile = useIsMobile();
  const warn = alert ? (
    <div className="fm-summary-warn" role="alert">
      {alert}
    </div>
  ) : null;
  const rows = Children.toArray(children).some((c) => c !== '');
  // 手機：什麼都還沒填時不擺一張只有「—」的卡，樣式收成一行說明
  const idle = mobile && value === '—' && !rows && !alert && !live;
  return (
    <div className={cx('fm-summary', className)} data-idle={idle || undefined}>
      <div className="fm-summary-main">
        <div className="fm-summary-text">
          <span className="fm-summary-label">{label}</span>
          {detail != null && detail !== false && <span className="fm-summary-detail">{detail}</span>}
        </div>
        <span className={cx('fm-summary-value', tone)} aria-live="polite">
          {value}
        </span>
        {mobile && warn}
      </div>
      {(rows || (warn && !mobile)) && (
        <div className="fm-summary-extra">
          {children}
          {!mobile && warn}
        </div>
      )}
    </div>
  );
}
