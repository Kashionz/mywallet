import type { ReactNode } from 'react';
import { motion, useReducedMotion } from 'motion/react';
import { calm, pageEnter } from '../motion';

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
 * 只做輕量進場（140ms tween、opacity + 4px 位移），舊頁直接卸下 —— 點下去的那一格
 * 新頁就在，動畫期間也照常可以點（沒有任何鎖住互動的等待）。
 * 「減少動態效果」時只淡入，不位移。
 */
export default function PageTransition({ routeKey, children }: Props) {
  const enter = useReducedMotion() ? calm.pageEnter : pageEnter;
  return (
    <motion.div
      key={routeKey}
      className="page-motion"
      initial={enter.initial}
      animate={enter.animate}
      transition={enter.transition}
    >
      {children}
    </motion.div>
  );
}
