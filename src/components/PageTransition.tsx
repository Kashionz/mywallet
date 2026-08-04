import type { ReactNode } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import type { Page } from '../types';
import { fadeUp, springSoft } from '../motion';

interface Props {
  page: Page;
  children: ReactNode;
}

/** 分頁內容進出。mode=wait 等舊頁退完再進新頁，避免疊兩層。 */
export default function PageTransition({ page, children }: Props) {
  return (
    <AnimatePresence mode="wait">
      <motion.div
        key={page}
        className="page-motion"
        variants={fadeUp}
        initial="initial"
        animate="animate"
        exit="exit"
        transition={springSoft}
      >
        {children}
      </motion.div>
    </AnimatePresence>
  );
}
