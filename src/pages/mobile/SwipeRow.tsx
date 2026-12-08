import { useEffect, useRef, useState, type ReactNode } from 'react';
import { animate, motion, useMotionValue, useReducedMotion, useTransform, type PanInfo } from 'motion/react';
import { springUi } from '../../motion';

export interface SwipeAction {
  key: string;
  label: string;
  /** 危險動作（刪除）：紅底 */
  danger?: boolean;
  onSelect: () => void;
}

interface Props {
  /** 往左滑露出的按鈕，由左到右 */
  actions: readonly SwipeAction[];
  /** 這一列是不是「滑開中／正在拖」的那一列（同時只有一列，狀態在父層） */
  active: boolean;
  onActiveChange: (active: boolean) => void;
  /** 列本身（按鈕）的 class 與展開狀態 —— 點一下照舊是展開／收合 */
  className: string;
  expanded: boolean;
  onTap: () => void;
  children: ReactNode;
}

/** 每顆按鈕的寬 */
const ACTION_W = 72;
/** 放手時速度超過這個（px/s）就照方向開／關，不看拉了多遠 */
const FLICK = 320;

/**
 * 手機流水的一列：往左滑，列往左移、後面露出 編輯／刪除（UI Stacks swipe-row）。
 *
 * - motion 的 `drag="x"` ＋ 方向鎖：手指先往上下走就是捲動（motion 會替列設
 *   `touch-action: pan-y`，垂直捲動交給瀏覽器），先往左右走才拖列。
 * - 放手：拉過一半或往左甩 → 滑開；否則彈回（`springUi`，帶著放手的速度）。
 *   減少動態效果：不甩、直接到位。
 * - 同時只開一列（父層的 `active`）；點別的地方或捲動就收起來；點滑開的這列
 *   本身也是收起來（不會順便展開）。
 * - 點一下（沒拖）照舊是展開明細 —— 鍵盤、讀屏也只走這條路：後面的按鈕只在
 *   滑開時才掛上，`aria-hidden` 且不進 Tab 順序，不會跟明細裡的編輯／刪除重複。
 */
export default function SwipeRow({ actions, active, onActiveChange, className, expanded, onTap, children }: Props) {
  const calm = useReducedMotion();
  const width = actions.length * ACTION_W;
  const x = useMotionValue(0);
  // 後面那層剛好填滿列讓出來的空間（拉過頭時第一顆跟著變寬，不露出空白）
  const revealWidth = useTransform(x, (v) => Math.max(0, -v));
  const [revealed, setRevealed] = useState(false);
  const moved = useRef(false);
  /** 正要停在哪（px）；拖曳中是 null */
  const target = useRef<number | null>(0);
  const root = useRef<HTMLDivElement>(null);

  const settle = (open: boolean, velocity = 0) => {
    const to = open ? -width : 0;
    target.current = to;
    if (calm) {
      // 減少動態效果：不甩、直接到位（同步設值，不排動畫）
      x.stop();
      x.set(to);
      if (!open) setRevealed(false);
      return;
    }
    const controls = animate(x, to, { ...springUi, velocity });
    if (!open) {
      void controls.then(() => {
        if (target.current === 0 && x.get() === 0) setRevealed(false);
      });
    }
  };

  // 父層把這列收掉（別列開始滑、點了別處、捲動、按了後面的按鈕）。已經在往 0 走
  // （放手時自己彈回）就不重來，免得丟掉放手的速度。settle 每次 render 都是新的，只跟著 active 走
  useEffect(() => {
    if (!active && target.current !== 0) settle(false);
  }, [active]); // eslint-disable-line react-hooks/exhaustive-deps

  // 滑開時：點這列以外的地方、或任何捲動 → 收起來
  useEffect(() => {
    if (!active) return;
    const onDown = (e: PointerEvent) => {
      if (!root.current?.contains(e.target as Node)) onActiveChange(false);
    };
    const onScroll = () => onActiveChange(false);
    document.addEventListener('pointerdown', onDown, true);
    document.addEventListener('scroll', onScroll, true);
    return () => {
      document.removeEventListener('pointerdown', onDown, true);
      document.removeEventListener('scroll', onScroll, true);
    };
  }, [active, onActiveChange]);

  const onDragEnd = (_: unknown, info: PanInfo) => {
    const vx = info.velocity.x;
    const open = vx < -FLICK || (vx <= FLICK && x.get() < -width / 2);
    settle(open, vx);
    if (!open) onActiveChange(false);
  };

  return (
    <div ref={root} className={`fx-swipe${revealed ? ' is-revealed' : ''}`}>
      {revealed && (
        <motion.div className="fx-swipe-acts" aria-hidden="true" style={{ width: revealWidth }}>
          {actions.map((a) => (
            <button
              key={a.key}
              type="button"
              tabIndex={-1}
              className={`fx-swipe-act${a.danger ? ' danger' : ''}`}
              onClick={() => {
                onActiveChange(false);
                a.onSelect();
              }}
            >
              {a.label}
            </button>
          ))}
        </motion.div>
      )}
      <motion.button
        type="button"
        className={className}
        aria-expanded={expanded}
        style={{ x }}
        drag="x"
        dragDirectionLock
        dragMomentum={false}
        dragConstraints={{ left: -width, right: 0 }}
        dragElastic={{ left: 0.14, right: 0.02 }}
        onPointerDown={() => {
          moved.current = false;
        }}
        onDirectionLock={(axis) => {
          if (axis !== 'x') return;
          moved.current = true;
          target.current = null;
          setRevealed(true);
          onActiveChange(true);
        }}
        onDragEnd={onDragEnd}
        onClick={() => {
          // 剛拖完放手也會觸發 click：不當成點一下
          if (moved.current) {
            moved.current = false;
            return;
          }
          if (active) {
            onActiveChange(false);
            return;
          }
          onTap();
        }}
      >
        {children}
      </motion.button>
    </div>
  );
}
