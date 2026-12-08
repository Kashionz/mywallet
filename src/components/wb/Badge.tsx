import { isValidElement, useLayoutEffect, useRef, type ReactNode } from 'react';
import { AnimatePresence, animate, motion, useReducedMotion, type AnimationPlaybackControls } from 'motion/react';
import { easeOutSoft, springUi } from '../../motion';

/**
 * 小標籤：交易的買／賣、固定收支的類型、再平衡的動作。
 *
 * - `up` / `down`：只給買賣別這種「交易方向」用（買進 up、賣出 down），
 *   跟著使用者的紅漲綠跌偏好。
 * - `warn`：待領、還款、需要處理的事。
 * - `accent2`：收入。
 * - `neutral`：其他（已領、支出、分期…）。
 * - `pill`：圓角 999 的大一號（「需調整」）。class 是 `round` 不是 `pill` ——
 *   `.pill` 是按鈕的樣式（框線、hover 變白），靜態的標籤不能吃到。
 * - `dot`：字前面一個小圓點（狀態類標籤用）。
 *
 * 換字（2026-12 UI Stacks）：舊字往上 8px 淡出、新字從下 8px 淡入，外框寬度用彈簧
 * 調到新字的寬度，小圓點從 0.3 倍彈回來；顏色 200ms 淡換（CSS）。第一次畫不播。
 * 減少動態效果：只淡入淡出、寬度直接換。測試環境量不到寬度：直接換字。
 */
export type BadgeTone = 'up' | 'down' | 'warn' | 'accent2' | 'neutral';

interface Props {
  tone?: BadgeTone;
  pill?: boolean;
  title?: string;
  dot?: boolean;
  children: ReactNode;
}

/** 小圓點彈回來：比 springSnap 少一點阻尼，看得到一下回彈 */
const dotSpring = { type: 'spring', stiffness: 520, damping: 20 } as const;

/** 標籤文字當作換字的 key（children 可能是字串、數字或包一層的元素） */
function textOf(node: ReactNode): string {
  if (node === null || node === undefined || typeof node === 'boolean') return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(textOf).join('');
  if (isValidElement<{ children?: ReactNode }>(node)) return textOf(node.props.children);
  return '';
}

export default function Badge({ tone = 'neutral', pill = false, title, dot = false, children }: Props) {
  const reduce = useReducedMotion();
  const className = `wb-badge ${tone}${pill ? ' round' : ''}`;

  if (import.meta.env.MODE === 'test') {
    return (
      <span className={className} title={title}>
        {dot && <span className="wb-badge-dot" aria-hidden="true" />}
        {children}
      </span>
    );
  }
  return (
    <SwapBadge className={className} title={title} dot={dot} reduce={Boolean(reduce)}>
      {children}
    </SwapBadge>
  );
}

function SwapBadge({
  className,
  title,
  dot,
  reduce,
  children,
}: {
  className: string;
  title?: string;
  dot: boolean;
  reduce: boolean;
  children: ReactNode;
}) {
  const textKey = textOf(children);
  const boxRef = useRef<HTMLSpanElement>(null);
  /** 上一次靜止時的外框寬度（border-box） */
  const widthRef = useRef<number | null>(null);
  const keyRef = useRef(textKey);
  const sizing = useRef<AnimationPlaybackControls | null>(null);

  // 換字時：舊字已經被 popLayout 抽成絕對定位，外框的 auto 寬度就是新字的寬度；
  // 從剛才的寬度彈到新寬度，跑完把 inline width 拿掉，回到 auto
  useLayoutEffect(() => {
    const box = boxRef.current;
    if (!box) return;
    const changed = keyRef.current !== textKey;
    keyRef.current = textKey;
    const from = sizing.current ? box.offsetWidth : widthRef.current;
    sizing.current?.stop();
    sizing.current = null;
    // 只在真的有 inline width 時才寫：表格裡幾十個標籤一起掛上去時，連續只讀不寫才不會每個都重排一次
    if (box.style.width) box.style.width = '';
    const to = box.offsetWidth;
    widthRef.current = to;
    if (!changed || reduce || from === null || Math.abs(from - to) < 0.5) return;
    box.style.width = `${from}px`;
    const controls = animate(box, { width: [from, to] }, springUi);
    sizing.current = controls;
    void controls.then(() => {
      if (sizing.current !== controls) return;
      sizing.current = null;
      box.style.width = '';
    });
  }, [textKey, reduce]);

  useLayoutEffect(() => () => sizing.current?.stop(), []);

  const lift = reduce ? 0 : 8;
  return (
    <span ref={boxRef} className={`${className} fx-badge`} title={title}>
      <AnimatePresence mode="popLayout" initial={false}>
        <motion.span
          key={textKey}
          className="fx-badge-text"
          initial={{ opacity: 0, y: lift }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: -lift, transition: { duration: 0.14, ease: easeOutSoft } }}
          transition={springUi}
        >
          {dot && (
            <motion.span
              className="wb-badge-dot"
              aria-hidden="true"
              initial={reduce ? false : { scale: 0.3 }}
              animate={{ scale: 1 }}
              transition={dotSpring}
            />
          )}
          {children}
        </motion.span>
      </AnimatePresence>
    </span>
  );
}
