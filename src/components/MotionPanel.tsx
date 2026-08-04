import type { CSSProperties, ReactNode } from 'react';
import { motion } from 'motion/react';
import { panelEnter, springSoft, staggerDelay } from '../motion';

interface Props {
  children: ReactNode;
  className?: string;
  style?: CSSProperties;
  /** stagger 用的順序（同頁多面板） */
  index?: number;
}

/**
 * 玻璃面板進場。取代裸的 `<section className="glass panel">`，
 * 進場用 spring 上移＋縮放；index 控制同頁 stagger。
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
      transition={{ ...springSoft, delay: staggerDelay(index, 0.055, 0.35) }}
    >
      {children}
    </motion.section>
  );
}
