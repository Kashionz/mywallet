import { useEffect, useState } from 'react';
import { animate, useMotionValue, useMotionValueEvent, useReducedMotion } from 'motion/react';
import { twdMoney, twdSigned } from '../format';
import { springCount } from '../motion';

interface Props {
  value: number;
  /** 帶 +/- 前綴（損益） */
  signed?: boolean;
  className?: string;
}

/**
 * 金額數字 ticker：value 變動時用 spring 過渡顯示值。
 * reduced-motion 時直接跳到終值。
 *
 * - 第一次畫出來不跑（motion value 的初值就是 value）—— 切進一個新分頁不會從 0 滾上來
 * - **同一個位置換成另一個量**（換群組的總額、換帳戶、換月份、換年份）時，呼叫端要給
 *   `key` 讓它重掛；不然會從上一個帳戶的餘額「滾」到這一個，看起來像餘額在變
 * - 輪詢（預設 15 秒）送來新值時，從目前顯示的值接著滾，不會跳回去重來
 */
export default function AnimatedNumber({ value, signed: asSigned = false, className }: Props) {
  const reduce = useReducedMotion();
  const mv = useMotionValue(value);
  const [display, setDisplay] = useState(value);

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

  const text = asSigned ? twdSigned(display) : twdMoney(display);
  return <span className={className}>{text}</span>;
}
