import { useEffect, useState } from 'react';
import { animate, useMotionValue, useMotionValueEvent, useReducedMotion } from 'motion/react';
import { money, signed } from '../format';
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

  const text = asSigned ? signed(display) : money(display);
  return <span className={className}>{text}</span>;
}
