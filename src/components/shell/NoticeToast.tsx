import { useEffect } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { calm, toastRise, tweenFade } from '../../motion';

interface Props {
  notice: { id: number; text: string } | null;
  onDone: () => void;
  mobile: boolean;
  /**
   * 有 modal 開著：先不顯示、也不開始倒數，關掉之後才出來。浮在彈出上面的話會擋住
   * 欄位，點它還會被 Radix 當成「點外面」而把填到一半的表單關掉。
   */
  suspended?: boolean;
}

/**
 * 殼層的一行提示：記完一筆交易「有批次已全部賣出並移除」「累計股利也跟著
 * 消失」「已撥入現金」這類結果，不管是從哪一頁記的都要看得到。
 * 8 秒後自己消失，也可以點掉。
 */
export default function NoticeToast({ notice, onDone, mobile, suspended = false }: Props) {
  const reduce = useReducedMotion();
  const shown = suspended ? null : notice;
  useEffect(() => {
    if (!shown) return;
    const id = window.setTimeout(onDone, 8_000);
    return () => window.clearTimeout(id);
  }, [shown, onDone]);

  return (
    <div className={mobile ? 'wb-toast-wrap mobile' : 'wb-toast-wrap'} aria-live="polite">
      <AnimatePresence>
        {shown && (
          <motion.div
            key={shown.id}
            className="wb-toast"
            role="status"
            variants={reduce ? calm.toastRise : toastRise}
            initial="initial"
            animate="animate"
            exit="exit"
            transition={tweenFade}
          >
            <span className="t">{shown.text}</span>
            <button type="button" className="x" aria-label="關閉提示" onClick={onDone}>
              ×
            </button>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
