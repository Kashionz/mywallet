import { useEffect, useRef, useState, type ReactNode } from 'react';
import { AnimatePresence, animate, motion, useMotionValue, useMotionValueEvent, useReducedMotion } from 'motion/react';
import { twdMoney, twdSigned } from '../format';
import { springCount } from '../motion';
import { useHoldingAmountsHidden, useTotalsHidden } from '../privacy';

/**
 * 變化標籤的時間（UI Stacks balance-card）：慢一拍淡入、停幾秒、快速淡出。
 * 只動 opacity，減少動態效果時也照樣（沒有位移可以拿掉）。
 */
const DELTA_IN = { duration: 0.28, delay: 0.08, ease: [0.22, 1, 0.36, 1] } as const;
const DELTA_OUT = { duration: 0.12, ease: [0.4, 0, 1, 1] } as const;
/** 標籤停留多久（連續變動會重新計時） */
export const DELTA_HOLD_MS = 3500;

interface Props {
  value: number;
  /** 帶 +/- 前綴（損益） */
  signed?: boolean;
  className?: string;
  /**
   * 值變了（不是第一次畫、不是 key 重掛）時，數字右邊淡入一個「+NT$1,234」小膠囊，
   * 幾秒後自己淡出。預設關閉：只有總覽淨資產、持股市值這種「看得到它在動」的大數字開。
   */
  delta?: boolean;
  /**
   * 標籤顏色。`pnl`：漲跌色（只給價格漲跌與損益）；`neutral`（預設）：中性色 ——
   * 淨資產、市值這種量變了不代表賺賠（可能是新增了一筆），不套紅綠。
   */
  deltaTone?: 'pnl' | 'neutral';
  /** 把格式化好的字拆成幾段畫（手機主數字：幣別縮小、尾數調淡）。文字內容要一樣 */
  render?: (text: string) => ReactNode;
}

interface DeltaState {
  amount: number;
  /** 每次變動 +1：同樣的差額也要重新計時 */
  stamp: number;
}

/**
 * 金額數字 ticker：value 變動時用 spring 過渡顯示值。
 * reduced-motion 時直接跳到終值。
 *
 * - 第一次畫出來不跑（motion value 的初值就是 value）—— 切進一個新分頁不會從 0 滾上來
 * - **同一個位置換成另一個量**（換群組的總額、換帳戶、換月份、換年份）時，呼叫端要給
 *   `key` 讓它重掛；不然會從上一個帳戶的餘額「滾」到這一個，看起來像餘額在變
 * - 輪詢（預設 15 秒）送來新值時，從目前顯示的值接著滾，不會跳回去重來
 * - `delta`：標籤顯示「這一波」累計變了多少（標籤還在時又變一次，差額從標籤出現前的值算起），
 *   絕對定位在數字右邊，出現／消失都不推動版面。隱私遮罩（隱藏總資產、持股只看 %）開著時一律不畫
 */
export default function AnimatedNumber({
  value,
  signed: asSigned = false,
  className,
  delta: withDelta = false,
  deltaTone = 'neutral',
  render,
}: Props) {
  const reduce = useReducedMotion();
  const mv = useMotionValue(value);
  const [display, setDisplay] = useState(value);
  const totalsHidden = useTotalsHidden();
  const holdingsHidden = useHoldingAmountsHidden();

  /** 上一次畫的值；第一次畫就是 value 本身，所以首次渲染（含 key 重掛）不會有差額 */
  const prevRef = useRef(value);
  /** 這一波變動開始前的值（標籤消失就清掉） */
  const baseRef = useRef<number | null>(null);
  const [delta, setDelta] = useState<DeltaState | null>(null);

  useMotionValueEvent(mv, 'change', (latest) => {
    setDisplay(latest);
  });

  useEffect(() => {
    if (reduce) {
      mv.set(value);
      setDisplay(value);
      return;
    }
    const controls = animate(mv, value, springCount);
    return () => controls.stop();
  }, [value, mv, reduce]);

  useEffect(() => {
    const prev = prevRef.current;
    prevRef.current = value;
    if (!withDelta || prev === value) return;
    if (baseRef.current === null) baseRef.current = prev;
    const amount = value - baseRef.current;
    // 四捨五入到元是 0：來回抵銷了，標籤收掉
    if (Math.round(amount) === 0) {
      baseRef.current = null;
      setDelta(null);
      return;
    }
    setDelta((d) => ({ amount, stamp: (d?.stamp ?? 0) + 1 }));
  }, [value, withDelta]);

  useEffect(() => {
    if (!delta) return;
    const t = setTimeout(() => {
      baseRef.current = null;
      setDelta(null);
    }, DELTA_HOLD_MS);
    return () => clearTimeout(t);
  }, [delta]);

  const formatted = asSigned ? twdSigned(display) : twdMoney(display);
  const text = render ? render(formatted) : formatted;
  if (!withDelta) return <span className={className}>{text}</span>;

  // 遮罩開著：外層的 Masked 通常已經把整個數字卸掉；這裡再擋一次，標籤絕不露出金額
  const showDelta = delta !== null && !totalsHidden && !holdingsHidden;
  const tone = deltaTone === 'pnl' ? (delta && delta.amount > 0 ? ' up' : ' down') : ' neutral';
  const label = showDelta ? (
    <motion.span
      key="delta"
      className={`an-delta${tone}`}
      aria-hidden="true"
      data-testid="amount-delta"
      // 字由 CSS 的 ::before 畫（content: attr(data-delta)）：不進數字元素的 textContent ——
      // 讀總額文字的地方（複製、測試的逐格取樣）拿到的仍然只有金額
      data-delta={twdSigned(delta.amount)}
      initial={{ opacity: 0 }}
      animate={{ opacity: 1, transition: DELTA_IN }}
      exit={{ opacity: 0, transition: DELTA_OUT }}
    />
  ) : null;

  return (
    <span className={className ? `an-wrap ${className}` : 'an-wrap'}>
      {text}
      {import.meta.env.MODE === 'test' ? label : <AnimatePresence initial={false}>{label}</AnimatePresence>}
    </span>
  );
}
