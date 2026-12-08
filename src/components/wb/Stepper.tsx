import { AnimatePresence, motion, useIsPresent, useReducedMotion, type Variants } from 'motion/react';
import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { easeOutSoft } from '../../motion';
import { hasOtherYears, shiftMonth, stepYear } from '../../selectors/dates';

/*
 * 中間的字樣跟著翻的方向滑：往後翻（下個月）新的字從右邊 8px 滑進來、舊的往左滑出；往前翻
 * 反過來。進場 180ms ease-out、退場 120ms 較快收掉，兩段重疊跑，總長不到 200ms。
 * 方向從 AnimatePresence 的 custom 拿 —— 退場的那一份還留著舊的 props，要靠它才知道往哪邊走。
 */
const SHIFT = 8;
const slide: Variants = {
  enter: (dir: number) => ({ opacity: 0, x: SHIFT * dir }),
  center: { opacity: 1, x: 0, transition: { duration: 0.18, ease: easeOutSoft } },
  exit: (dir: number) => ({ opacity: 0, x: -SHIFT * dir, transition: { duration: 0.12, ease: [0.4, 0, 1, 1] } }),
};
/** 系統「減少動態效果」：只淡入淡出，不位移 */
const fade: Variants = {
  enter: { opacity: 0 },
  center: { opacity: 1, transition: { duration: 0.18, ease: easeOutSoft } },
  exit: { opacity: 0, transition: { duration: 0.12 } },
};

const skipMotion = import.meta.env.MODE === 'test';

/** 一份字樣。正在退場的那份對輔助技術隱藏，不會念兩次 */
function StepLabel({ variants, dir, children }: { variants: Variants; dir: number; children: ReactNode }) {
  const present = useIsPresent();
  return (
    <motion.span
      className="wb-step-text"
      variants={variants}
      custom={dir}
      initial="enter"
      animate="center"
      exit="exit"
      aria-hidden={present ? undefined : true}
    >
      {children}
    </motion.span>
  );
}

interface StepperProps {
  /** 整組的無障礙名稱（「月份」「年份」） */
  label: string;
  prevLabel: string;
  nextLabel: string;
  canPrev: boolean;
  canNext: boolean;
  onPrev: () => void;
  onNext: () => void;
  className?: string;
  /**
   * 目前顯示的值（YYYY-MM、YYYY）。有給才做換字滑動；字串比大小決定方向（變大 = 往後翻）。
   * 同一個值重畫（輪詢、筆數變了）字樣原地更新，不重播動畫。
   */
  valueKey?: string;
  children: ReactNode;
}

/**
 * 「‹ 標籤 ›」：前後一步的切換（收支與帳戶的月份、交易紀錄的年份）。
 * 到頭的那一邊 disabled，不會翻進沒有資料的地方。
 *
 * 用鍵盤一路按「下個月」按到頭時，那顆鈕在按下之後變成 disabled —— 焦點會掉到
 * body，下一個 Tab 跳到不相干的地方。這時把焦點移到另一邊還能按的那一顆。
 */
function Stepper({
  label,
  prevLabel,
  nextLabel,
  canPrev,
  canNext,
  onPrev,
  onNext,
  className = '',
  valueKey,
  children,
}: StepperProps) {
  const reduce = useReducedMotion();
  // 記住上一個值，換值的那一次重畫算出方向（React 建議的「從前一次 render 推導 state」寫法）
  const [shownKey, setShownKey] = useState(valueKey);
  const [dir, setDir] = useState<1 | -1>(1);
  if (valueKey !== shownKey) {
    setShownKey(valueKey);
    if (valueKey !== undefined && shownKey !== undefined) setDir(valueKey > shownKey ? 1 : -1);
  }

  const prevRef = useRef<HTMLButtonElement>(null);
  const nextRef = useRef<HTMLButtonElement>(null);
  /** 剛剛按的是哪一顆（只在按下去那一次的重畫裡有意義） */
  const pressed = useRef<'prev' | 'next' | null>(null);

  useLayoutEffect(() => {
    const which = pressed.current;
    pressed.current = null;
    if (!which) return;
    const self = which === 'prev' ? prevRef.current : nextRef.current;
    const other = which === 'prev' ? nextRef.current : prevRef.current;
    const stillOk = which === 'prev' ? canPrev : canNext;
    const active = document.activeElement;
    // 按的那顆到頭了，而焦點還在它身上（或已經掉到 body）→ 換到另一顆
    if (!stillOk && (active === self || active === document.body || active === null)) other?.focus();
    // 每次重畫都跑：按下去那一次之後就清掉，不會留到之後別的原因讓它到頭時才搶焦點
  });

  return (
    <span className={`wb-stepper ${className}`.trim()} role="group" aria-label={label}>
      <button
        ref={prevRef}
        type="button"
        className="wb-step"
        aria-label={prevLabel}
        disabled={!canPrev}
        onClick={() => {
          pressed.current = 'prev';
          onPrev();
        }}
      >
        ‹
      </button>
      <span className="wb-step-label">
        {valueKey === undefined || skipMotion ? (
          children
        ) : (
          <AnimatePresence initial={false} custom={dir}>
            <StepLabel key={valueKey} dir={dir} variants={reduce ? fade : slide}>
              {children}
            </StepLabel>
          </AnimatePresence>
        )}
      </span>
      <button
        ref={nextRef}
        type="button"
        className="wb-step"
        aria-label={nextLabel}
        disabled={!canNext}
        onClick={() => {
          pressed.current = 'next';
          onNext();
        }}
      >
        ›
      </button>
    </span>
  );
}

interface MonthProps {
  /** YYYY-MM */
  month: string;
  /** 最早可以翻到的月（通常是最早有紀錄的月） */
  min: string;
  /** 最晚可以翻到的月（通常是本月） */
  max: string;
  onChange: (month: string) => void;
  className?: string;
  children: ReactNode;
}

/**
 * 「‹ 9 月 ›」：往前翻到最早有紀錄的月、往後到本月（或更晚有紀錄的月）。
 * 一次看一個月，跟 hero 的月合計對得上。收支 › 流水與資金 › 帳戶共用。
 */
export function MonthStepper({ month, min, max, onChange, className, children }: MonthProps) {
  return (
    <Stepper
      label="月份"
      prevLabel="上個月"
      nextLabel="下個月"
      canPrev={month > min}
      canNext={month < max}
      onPrev={() => onChange(shiftMonth(month, -1))}
      onNext={() => onChange(shiftMonth(month, 1))}
      className={className}
      valueKey={month}
    >
      {children}
    </Stepper>
  );
}

interface YearProps {
  /** 有資料的年份（新到舊，今年一定在裡面） */
  years: readonly string[];
  year: string;
  onChange: (year: string) => void;
}

/**
 * ‹ 2026 ›：只在有資料的年份之間跳。設計稿只畫了「今年」—— 只有一個年份
 * 可看時整個不顯示，版面跟設計稿一模一樣；有去年的紀錄才長出來。
 */
export function YearStepper({ years, year, onChange }: YearProps) {
  if (!hasOtherYears(years, year)) return null;
  const earlier = stepYear(years, year, -1);
  const later = stepYear(years, year, 1);
  return (
    <Stepper
      label="年份"
      prevLabel="上一年"
      nextLabel="下一年"
      canPrev={Boolean(earlier)}
      canNext={Boolean(later)}
      onPrev={() => earlier && onChange(earlier)}
      onNext={() => later && onChange(later)}
      className="wb-stepper-year"
      valueKey={year}
    >
      <span className="num">{year}</span>
    </Stepper>
  );
}
