import type { ReactNode } from 'react';
import { motion } from 'motion/react';
import { pageEnter } from '../motion';

interface Props {
  /** 目前子分頁的 `group/sub`；換了就重新播一次進場 */
  routeKey: string;
  children: ReactNode;
}

/**
 * 子分頁切換。
 *
 * 刻意**不用** AnimatePresence mode="wait"：
 * 等舊頁退完再進新頁 = 體感卡半拍；整頁再 scale 又會拖垮 glass/blur。
 * 只做輕量進場（短 tween、opacity + 小位移），舊頁直接卸下。
 */
export default function PageTransition({ routeKey, children }: Props) {
  return (
    <motion.div
      key={routeKey}
      className="page-motion"
      initial={pageEnter.initial}
      animate={pageEnter.animate}
      transition={pageEnter.transition}
    >
      {children}
    </motion.div>
  );
}
