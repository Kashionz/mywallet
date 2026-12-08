import type { MouseEvent, ReactNode, Ref } from 'react';
import { AnimatePresence, motion, useReducedMotion, type HTMLMotionProps } from 'motion/react';
import { springUi } from '../motion';
import { cx } from './form/cx';

/**
 * 按鈕的基礎：按下回彈＋載入狀態（2026-12 UI Stacks）。樣式照舊吃 `.btn` / `.pill` 那一套
 * （`11b-buttons.css`），這裡只加動態；滑過／按下的底色是 CSS 的 `::before`（`23-fx-status.css`）。
 *
 * - 按下：`whileTap` 縮到 0.97、`springUi` 彈回。全站按鈕只有這一個按下比例 ——
 *   純 CSS 的 `.btn:active` 也是 0.97；登入鈕原本的 0.95 也改用這個
 * - `busy`：前面的圖示縮掉（0.5 倍、淡出），轉圈從同一個位置彈出來；沒有圖示時字淡到 0、
 *   轉圈置中。**字不換**，按鈕寬度不變；`busyLabel`（「儲存中…」）是給報讀器的名稱。
 *   busy 時點了不會再觸發（type=submit 也不會送出），`aria-busy="true"`
 * - 減少動態效果：不縮放，轉圈改成 1.4 秒的呼吸（CSS）
 */

/** 全站唯一的按下比例（UI Stacks button：0.97） */
export const pressTap = { scale: 0.97 };

type MotionButtonProps = Omit<HTMLMotionProps<'button'>, 'children'>;

export interface ButtonProps extends MotionButtonProps {
  /** 處理中：轉圈、擋掉重複點擊 */
  busy?: boolean;
  /** 處理中給報讀器的名稱（畫面上的字不換，免得按鈕寬度跳） */
  busyLabel?: string;
  /** 字前面的圖示；busy 時換成轉圈 */
  icon?: ReactNode;
  ref?: Ref<HTMLButtonElement>;
  children?: ReactNode;
}

function Spinner({ reduce, center }: { reduce: boolean; center?: boolean }) {
  const hidden = reduce ? { opacity: 0 } : { opacity: 0, scale: 0.5 };
  return (
    <motion.span
      className={cx('fx-btn-spin', center && 'is-center')}
      aria-hidden="true"
      initial={hidden}
      animate={{ opacity: 1, scale: 1 }}
      exit={hidden}
      transition={springUi}
    >
      <svg viewBox="0 0 24 24" fill="none">
        <circle cx="12" cy="12" r="9" stroke="currentColor" strokeWidth="2.4" opacity="0.22" />
        <path d="M21 12a9 9 0 0 0-9-9" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" />
      </svg>
    </motion.span>
  );
}

export default function Button({
  busy = false,
  busyLabel,
  icon,
  className,
  type = 'button',
  disabled,
  onClick,
  children,
  ...rest
}: ButtonProps) {
  const reduce = Boolean(useReducedMotion());
  const ariaDisabled = rest['aria-disabled'] === true || rest['aria-disabled'] === 'true';
  const inert = busy || Boolean(disabled) || ariaDisabled;
  const hasIcon = icon !== undefined && icon !== null;
  const hasLabel = children !== undefined && children !== null && children !== false;
  const hideLabel = busy && Boolean(busyLabel);

  const handleClick = (e: MouseEvent<HTMLButtonElement>) => {
    if (busy) {
      e.preventDefault();
      return;
    }
    onClick?.(e);
  };

  return (
    <motion.button
      {...rest}
      type={type}
      disabled={disabled}
      className={cx(className, 'fx-btn', busy && 'is-busy', hasIcon && 'has-icon')}
      aria-busy={busy || undefined}
      onClick={handleClick}
      whileTap={reduce || inert ? undefined : pressTap}
      transition={springUi}
    >
      {hasIcon && (
        <span className="fx-btn-icon" aria-hidden="true">
          <motion.span
            className="fx-btn-glyph"
            initial={false}
            animate={busy ? { opacity: 0, scale: reduce ? 1 : 0.5 } : { opacity: 1, scale: 1 }}
            transition={springUi}
          >
            {icon}
          </motion.span>
          <AnimatePresence initial={false}>{busy && <Spinner key="spin" reduce={reduce} />}</AnimatePresence>
        </span>
      )}
      {hasLabel && (
        <motion.span
          className="fx-btn-label"
          aria-hidden={hideLabel || undefined}
          initial={false}
          animate={{ opacity: busy && !hasIcon ? 0 : 1 }}
          transition={{ duration: 0.15, ease: 'easeOut' }}
        >
          {children}
        </motion.span>
      )}
      {hideLabel && <span className="visually-hidden">{busyLabel}</span>}
      {!hasIcon && (
        <AnimatePresence initial={false}>{busy && <Spinner key="spin" reduce={reduce} center />}</AnimatePresence>
      )}
    </motion.button>
  );
}
