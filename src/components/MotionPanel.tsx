import type { CSSProperties, ReactNode } from 'react';
import { motion } from 'motion/react';
import { panelEnter, panelTween, staggerDelay } from '../motion';

interface Props {
  children: ReactNode;
  className?: string;
  style?: CSSProperties;
  /** stagger 用的順序（同頁多面板） */
  index?: number;
}

/**
 * 玻璃面板進場。
 * 用短 tween + 小位移，避免 spring／scale 在 backdrop-filter 上掉幀。
 */
export default function MotionPanel({
  children,
  className = 'glass panel',
  style,
  index = 0,
}: Props) {
  return (
    <motion.section
      className={className}
      style={style}
      variants={panelEnter}
      initial="initial"
      animate="animate"
      transition={{ ...panelTween, delay: staggerDelay(index, 0.03, 0.15) }}
    >
      {children}
    </motion.section>
  );
}
