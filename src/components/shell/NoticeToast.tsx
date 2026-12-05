import { useEffect } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { calm, toastRise, tweenFade } from '../../motion';

interface Props {
  notice: { id: number; text: string; urgent?: boolean } | null;
  onDone: () => void;
  mobile: boolean;
  /**
   * 有 modal 開著：一般提示先不顯示、也不開始倒數，關掉之後才出來；
   * 標記為 `urgent` 的提示（如 409 樂觀鎖衝突）改置頂顯示，不擋欄位也不阻斷畫面。
   */
  suspended?: boolean;
}

/**
 * 停留時間跟字數走：「已更新支出」這種一眼就懂的 4 秒就收；「已刪除紀錄（現金與
 * 累計已領股利未還原）」這類後果說明要讀完：超過 12 個字的部分每字多 0.2 秒，最多 8 秒。
 */
export function noticeDuration(text: string): number {
  return Math.min(8_000, 4_000 + Math.max(0, text.length - 12) * 200);
}

/**
 * 殼層的一行提示：記完一筆、刪掉一列、略過一期之後「發生了什麼」，不管是從哪一頁
 * 做的都在同一個地方講 —— 內容區底部正中央的深色膠囊。各本流水帳的 `setNotice`
 * 也轉到這裡（`useLedger` 的 `onNotice`），卡片上方只留讀取錯誤。
 *
 * 不放 ×：點膠囊任何地方都會收掉，不點也會依字數自己收。
 */
export default function NoticeToast({ notice, onDone, mobile, suspended = false }: Props) {
  const reduce = useReducedMotion();
  const urgent = Boolean(notice?.urgent);
  const shown = suspended && !urgent ? null : notice;
  useEffect(() => {
    if (!shown) return;
    const id = window.setTimeout(onDone, urgent ? 8_000 : noticeDuration(shown.text));
    return () => window.clearTimeout(id);
  }, [shown, urgent, onDone]);

  const wrapCls = ['wb-toast-wrap', mobile ? 'mobile' : '', urgent && suspended ? 'urgent' : ''].filter(Boolean).join(' ');

  return (
    <div className={wrapCls} aria-live={urgent ? 'assertive' : 'polite'}>
      <AnimatePresence>
        {shown && (
          <motion.div
            key={shown.id}
            className={urgent ? 'wb-toast urgent' : 'wb-toast'}
            role={urgent ? 'alert' : 'status'}
            variants={reduce ? calm.toastRise : toastRise}
            initial="initial"
            animate="animate"
            exit="exit"
            transition={tweenFade}
            onClick={onDone}
          >
            <svg className="i" viewBox="0 0 24 24" aria-hidden="true">
              {urgent ? <path d="M12 8v5M12 16.5v.01" /> : <path d="M5.5 12.5l4 4 9-9" />}
            </svg>
            {/* 句尾的「。」在膠囊裡是多的：一行提示不是一段文章 */}
            <span className="t">{shown.text.replace(/。$/, '')}</span>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
