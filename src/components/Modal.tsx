import { useCallback, useState, type ReactNode } from 'react';
// 用子路徑匯入而非 `from 'radix-ui'`：統一入口會把所有 primitive 都拉進 bundle
import * as Dialog from 'radix-ui/dialog';
import * as VisuallyHidden from 'radix-ui/visually-hidden';
import { AnimatePresence, motion } from 'motion/react';
import { useIsMobile } from '../hooks/useMediaQuery';
import { useReturnFocus } from '../hooks/useReturnFocus';
import { fadeScale, overlayFade, sheetSlide, springSoft, tweenFade } from '../motion';
import IconButton from './IconButton';

interface Props {
  title: string;
  /**
   * 取代標題列的文字（例如個股明細的「代號＋名稱＋佔比」）。`title` 仍是
   * 對話框的無障礙名稱。
   */
  head?: ReactNode;
  /** 標題下方的說明文字；省略時仍會提供給螢幕閱讀器使用的隱藏描述 */
  description?: string;
  maxWidth?: number;
  /** 固定高度（px）。給定時視窗不隨內容伸縮，超出的部分由內容區自己捲動 */
  height?: number;
  /** 底部操作列，會被固定在視窗底部不隨內容捲動 */
  footer?: ReactNode;
  onClose: () => void;
  children: ReactNode;
}

/**
 * 共用對話框外框。
 *
 * 用 Radix Dialog 取代手刻版本，免費拿到：
 * - Esc 關閉、點外面關閉
 * - 焦點鎖在對話框內；關閉後焦點回到原本的觸發元素（`useReturnFocus` ——
 *   對話框由狀態打開、沒有 Dialog.Trigger，Radix 自己不知道要回哪裡）
 * - 背景鎖捲動
 * - role="dialog" / aria-modal / aria-labelledby 等語意
 *
 * 進出動畫用 Motion。`onClose` 在退場結束後才呼叫 —— 取消請用
 * `<Dialog.Close asChild>`（在 Dialog 樹內）或本元件的 X，不要直接
 * 呼叫外層的 setModal(null)，否則會跳過退場。
 *
 * 版面固定為「標題列 / 內容區 / 操作列」三段，標題列右上永遠有關閉的 X。
 */
export default function Modal({
  title,
  head,
  description,
  maxWidth,
  height,
  footer,
  onClose,
  children,
}: Props) {
  const [open, setOpen] = useState(true);
  const isMobile = useIsMobile();
  const sheet = isMobile;
  const returnFocus = useReturnFocus();

  const requestClose = useCallback(() => setOpen(false), []);

  return (
    <Dialog.Root
      open={open}
      onOpenChange={(next) => {
        if (!next) requestClose();
      }}
    >
      <AnimatePresence onExitComplete={onClose}>
        {open && (
          <Dialog.Portal forceMount>
            <Dialog.Overlay asChild forceMount>
              <motion.div
                className={sheet ? 'overlay overlay--sheet' : 'overlay'}
                variants={overlayFade}
                initial="initial"
                animate="animate"
                exit="exit"
                transition={tweenFade}
              />
            </Dialog.Overlay>
            <Dialog.Content asChild forceMount onCloseAutoFocus={returnFocus}>
              <motion.div
                className={sheet ? 'modal modal--sheet' : 'modal'}
                style={
                  sheet
                    ? undefined
                    : {
                        ...(maxWidth ? { maxWidth } : null),
                        ...(height ? { height } : null),
                      }
                }
                aria-describedby={description ? undefined : 'modal-desc'}
                variants={sheet ? sheetSlide : fadeScale}
                initial="initial"
                animate="animate"
                exit="exit"
                transition={springSoft}
              >
                <header className="modal-head">
                  <div className="modal-head-text">
                    {head ? (
                      <>
                        <VisuallyHidden.Root>
                          <Dialog.Title>{title}</Dialog.Title>
                        </VisuallyHidden.Root>
                        {head}
                      </>
                    ) : (
                      <Dialog.Title asChild>
                        <h3>{title}</h3>
                      </Dialog.Title>
                    )}

                    {description ? (
                      <Dialog.Description asChild>
                        <p className="hint">{description}</p>
                      </Dialog.Description>
                    ) : (
                      <VisuallyHidden.Root>
                        <Dialog.Description id="modal-desc">{title}</Dialog.Description>
                      </VisuallyHidden.Root>
                    )}
                  </div>

                  <Dialog.Close asChild>
                    <IconButton className="modal-close" label="關閉" icon="close" />
                  </Dialog.Close>
                </header>

                <div className="modal-body">{children}</div>

                {footer && <footer className="modal-actions">{footer}</footer>}
              </motion.div>
            </Dialog.Content>
          </Dialog.Portal>
        )}
      </AnimatePresence>
    </Dialog.Root>
  );
}
