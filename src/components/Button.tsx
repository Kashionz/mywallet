import { useEffect, type MouseEvent, type ReactNode, type Ref } from 'react';
import { AnimatePresence, motion, useAnimationControls, useReducedMotion, type HTMLMotionProps } from 'motion/react';
import { springSnap, springUi } from '../motion';
import { ResultGlyph, shakeTransition, shakeX, type ResultKind } from './ResultGlyph';
import { cx } from './form/cx';

/**
 * 按鈕的基礎：按下回彈＋載入狀態＋結果狀態（2026-12 UI Stacks）。樣式照舊吃 `.btn` / `.pill` 那一套
 * （`11b-buttons.css`），這裡只加動態；滑過／按下的底色是 CSS 的 `::before`（`23-fx-status.css`）。
 *
 * - 按下：`whileTap` 縮到 0.97、`springUi` 彈回。全站按鈕只有這一個按下比例 ——
 *   純 CSS 的 `.btn:active` 也是 0.97；登入鈕原本的 0.95 也改用這個
 * - `busy`（或 `status="busy"`）：前面的圖示縮掉（0.5 倍、淡出），轉圈從同一個位置彈出來；
 *   沒有圖示時字淡到 0、轉圈置中。**字不換**，按鈕寬度不變；`busyLabel`（「儲存中…」）是給
 *   報讀器的名稱。busy 時點了不會再觸發（type=submit 也不會送出），`aria-busy="true"`
 * - `status="done"／"error"`（UI Stacks morph-button）：動作結束後字與圖示變成結果 ——
 *   成功是畫出來的勾＋`doneLabel`（「已同步」），失敗是「!」＋`errorLabel`，失敗時整顆左右搖一下。
 *   結果字跟原本的字疊在同一格（grid），按鈕一直是兩者中較寬的那個寬度，換字時不跳。
 *   結果字就是那一刻的無障礙名稱（跟 busyLabel 同一招），不搶焦點、不另開 live region。
 *   停多久由呼叫端決定，通常用 `useResultFlash()`（約 1.5 秒）
 * - 減少動態效果：不縮放、不搖、字不上下滑，只淡入淡出；轉圈改成 1.4 秒的呼吸（CSS）
 */

/** 全站唯一的按下比例（UI Stacks button：0.97） */
export const pressTap = { scale: 0.97 };

export type ButtonStatus = 'idle' | 'busy' | ResultKind;

type MotionButtonProps = Omit<HTMLMotionProps<'button'>, 'children'>;

export interface ButtonProps extends MotionButtonProps {
  /** 處理中：轉圈、擋掉重複點擊（等同 `status="busy"`） */
  busy?: boolean;
  /** 處理中給報讀器的名稱（畫面上的字不換，免得按鈕寬度跳） */
  busyLabel?: string;
  /** 目前的狀態；done／error 會把字換成 doneLabel／errorLabel、圖示換成 ✓／! */
  status?: ButtonStatus;
  /** 成功時畫面上的字（例如「已同步」），也是那時的無障礙名稱 */
  doneLabel?: string;
  /** 失敗時畫面上的字（例如「套用失敗」） */
  errorLabel?: string;
  /** 字前面的圖示；busy 時換成轉圈，有結果時換成 ✓／! */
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

/** ✓／! 從圖示那一格彈出來（springSnap，小元件的那組彈簧） */
function ResultIcon({ kind, reduce, center, inline }: { kind: ResultKind; reduce: boolean; center?: boolean; inline?: boolean }) {
  const hidden = reduce ? { opacity: 0 } : { opacity: 0, scale: 0.5 };
  return (
    <motion.span
      className={cx('fx-btn-result-ico', `is-${kind}`, center && 'is-center', inline && 'is-inline')}
      aria-hidden="true"
      initial={inline ? false : hidden}
      animate={{ opacity: 1, scale: 1 }}
      exit={hidden}
      transition={springSnap}
    >
      <ResultGlyph kind={kind} reduce={reduce} />
    </motion.span>
  );
}

/** 結果字：疊在原本的字同一格，從下面 6px 滑上來；原本的字往上 6px 淡掉 */
function AltLabel({ kind, label, on, reduce, inlineIcon }: { kind: ResultKind; label: string; on: boolean; reduce: boolean; inlineIcon: boolean }) {
  return (
    <motion.span
      className={cx('fx-btn-alt', `is-${kind}`)}
      aria-hidden={!on || undefined}
      initial={false}
      animate={on ? { opacity: 1, y: 0 } : { opacity: 0, y: reduce ? 0 : 6 }}
      transition={springUi}
    >
      {/* 沒有圖示格的按鈕：✓／! 跟字放在一起。格子一直在（寬度算進去、亮起時不撐寬），
          圖示每次亮起才掛上去 —— 勾每次都重畫一次 */}
      {inlineIcon && (
        <span className="fx-btn-alt-ico">{on && <ResultIcon kind={kind} reduce={reduce} inline />}</span>
      )}
      {label}
    </motion.span>
  );
}

export default function Button({
  busy = false,
  busyLabel,
  status,
  doneLabel,
  errorLabel,
  icon,
  className,
  type = 'button',
  disabled,
  onClick,
  children,
  ...rest
}: ButtonProps) {
  const reduce = Boolean(useReducedMotion());
  const state: ButtonStatus = busy ? 'busy' : (status ?? 'idle');
  const isBusy = state === 'busy';
  const result: ResultKind | null = state === 'done' || state === 'error' ? state : null;
  const ariaDisabled = rest['aria-disabled'] === true || rest['aria-disabled'] === 'true';
  const inert = isBusy || Boolean(disabled) || ariaDisabled;
  const hasIcon = icon !== undefined && icon !== null;
  const hasLabel = children !== undefined && children !== null && children !== false;
  const hideLabel = isBusy && Boolean(busyLabel);
  /** 這次的結果有沒有自己的字（有的話字換掉；沒有的話只換圖示） */
  const resultLabel = result === 'done' ? doneLabel : result === 'error' ? errorLabel : undefined;
  const morph = hasLabel && Boolean(doneLabel || errorLabel);
  // 沒有圖示也沒有結果字：✓／! 置中疊在字上（跟轉圈一樣），字淡掉
  const centerResult = Boolean(result) && !hasIcon && !resultLabel;
  const textOut = (isBusy && !hasIcon) || centerResult || Boolean(resultLabel);

  // 失敗：整顆左右搖一下（命令式，平常不碰 transform —— 不蓋掉各處 CSS 自己的 transform）
  const controls = useAnimationControls();
  useEffect(() => {
    if (state === 'error' && !reduce) void controls.start({ ...shakeX, transition: shakeTransition });
  }, [state, reduce, controls]);

  const handleClick = (e: MouseEvent<HTMLButtonElement>) => {
    if (isBusy) {
      e.preventDefault();
      return;
    }
    onClick?.(e);
  };

  const text = (
    <motion.span
      className={morph ? 'fx-btn-text' : 'fx-btn-label'}
      aria-hidden={hideLabel || Boolean(resultLabel) || undefined}
      initial={false}
      animate={morph ? { opacity: textOut ? 0 : 1, y: resultLabel && !reduce ? -6 : 0 } : { opacity: textOut ? 0 : 1 }}
      transition={morph ? springUi : { duration: 0.15, ease: 'easeOut' }}
    >
      {children}
    </motion.span>
  );

  return (
    <motion.button
      {...rest}
      type={type}
      disabled={disabled}
      className={cx(
        className,
        'fx-btn',
        isBusy && 'is-busy',
        result && `is-${result}`,
        hasIcon && 'has-icon',
      )}
      aria-busy={isBusy || undefined}
      data-status={state === 'idle' ? undefined : state}
      onClick={handleClick}
      animate={controls}
      whileTap={reduce || inert ? undefined : pressTap}
      transition={springUi}
    >
      {hasIcon && (
        <span className="fx-btn-icon" aria-hidden="true">
          <motion.span
            className="fx-btn-glyph"
            initial={false}
            animate={state !== 'idle' ? { opacity: 0, scale: reduce ? 1 : 0.5 } : { opacity: 1, scale: 1 }}
            transition={springUi}
          >
            {icon}
          </motion.span>
          <AnimatePresence initial={false}>
            {isBusy && <Spinner key="spin" reduce={reduce} />}
            {result && <ResultIcon key={result} kind={result} reduce={reduce} />}
          </AnimatePresence>
        </span>
      )}
      {hasLabel &&
        (morph ? (
          <span className="fx-btn-label is-morph">
            {text}
            {doneLabel && <AltLabel kind="done" label={doneLabel} on={result === 'done'} reduce={reduce} inlineIcon={!hasIcon} />}
            {errorLabel && <AltLabel kind="error" label={errorLabel} on={result === 'error'} reduce={reduce} inlineIcon={!hasIcon} />}
          </span>
        ) : (
          text
        ))}
      {hideLabel && <span className="visually-hidden">{busyLabel}</span>}
      {!hasIcon && (
        <AnimatePresence initial={false}>
          {isBusy && <Spinner key="spin" reduce={reduce} center />}
          {centerResult && result && <ResultIcon key={result} kind={result} reduce={reduce} center />}
        </AnimatePresence>
      )}
    </motion.button>
  );
}
