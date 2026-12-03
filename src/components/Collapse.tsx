import type { ReactNode } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';

/** 跟按鈕、「更多」同一條曲線（--btn-ease） */
const EASE = [0.16, 1, 0.3, 1] as const;

interface Props {
  open: boolean;
  children: ReactNode;
  /** 加在動畫外層的 class（通常不用：樣式留在裡面的明細元素上） */
  className?: string;
}

/**
 * 全站共用的展開／收合：高度從 0 長到內容高度、同時淡入；收合反過來，跑完才卸載。
 *
 * 只是一層不帶語意的外框 —— 裡面的明細（`role="row"` 之類）照舊，樣式也照舊。
 * 減少動態效果與測試環境：不包外框、直接切換（DOM 跟以前一模一樣）。
 */
export default function Collapse({ open, children, className }: Props) {
  const reduce = useReducedMotion();
  if (reduce || import.meta.env.MODE === 'test') return open ? <>{children}</> : null;
  return (
    <AnimatePresence initial={false}>
      {open && (
        <motion.div
          key="collapse"
          className={className ? `fx-collapse ${className}` : 'fx-collapse'}
          style={{ overflow: 'hidden' }}
          initial={{ height: 0, opacity: 0 }}
          animate={{
            height: 'auto',
            opacity: 1,
            transition: { height: { duration: 0.34, ease: EASE }, opacity: { duration: 0.24, delay: 0.04 } },
          }}
          exit={{
            height: 0,
            opacity: 0,
            transition: { height: { duration: 0.28, ease: EASE }, opacity: { duration: 0.16 } },
          }}
        >
          {children}
        </motion.div>
      )}
    </AnimatePresence>
  );
}
