import { useEffect } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { calm, toastRise, tweenFade } from '../../motion';

interface Props {
  notice: { id: number; text: string } | null;
  onDone: () => void;
  mobile: boolean;
}

/**
 * 殼層的一行提示：記完一筆交易「有批次已全部賣出並移除」「累計股利也跟著
 * 消失」「已撥入現金」這類結果，不管是從哪一頁記的都要看得到。
 * 8 秒後自己消失，也可以點掉。
 */
export default function NoticeToast({ notice, onDone, mobile }: Props) {
  const reduce = useReducedMotion();
  useEffect(() => {
    if (!notice) return;
    const id = window.setTimeout(onDone, 8_000);
    return () => window.clearTimeout(id);
  }, [notice, onDone]);

  return (
    <div className={mobile ? 'wb-toast-wrap mobile' : 'wb-toast-wrap'} aria-live="polite">
      <AnimatePresence>
        {notice && (
          <motion.div
            key={notice.id}
            className="wb-toast"
            role="status"
            variants={reduce ? calm.toastRise : toastRise}
            initial="initial"
            animate="animate"
            exit="exit"
            transition={tweenFade}
          >
            <span className="t">{notice.text}</span>
            <button type="button" className="x" aria-label="關閉提示" onClick={onDone}>
              ×
            </button>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
