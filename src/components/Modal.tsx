import { useCallback, useState, type ReactNode } from 'react';
// 用子路徑匯入而非 `from 'radix-ui'`：統一入口會把所有 primitive 都拉進 bundle
import * as Dialog from 'radix-ui/dialog';
import * as VisuallyHidden from 'radix-ui/visually-hidden';
import { AnimatePresence, motion } from 'motion/react';
import { useIsMobile } from '../hooks/useMediaQuery';
import { useReturnFocus } from '../hooks/useReturnFocus';
import { fadeScale, overlayFade, sheetSlide, springSoft, tweenFade } from '../motion';

interface Props {
  title: string;
  /**
   * 取代標題列的文字（例如個股明細的「代號＋名稱＋佔比」）。`title` 仍是
   * 對話框的無障礙名稱。
   */
  head?: ReactNode;
  /** 標題下方的說明文字；省略時仍會提供給螢幕閱讀器使用的隱藏描述 */
  description?: string;
  /** 桌機卡片寬（px，預設 560）。視窗更窄時 `max-width:100%` 會把它縮下來 */
  maxWidth?: number;
  /** 固定高度（px）。給定時視窗不隨內容伸縮，超出的部分由內容區自己捲動 */
  height?: number;
  /** 底部操作列，會被固定在視窗底部不隨內容捲動 */
  footer?: ReactNode;
  /**
   * 標題列下方、內容區上方的一列（記一筆的 交易／消費 分頁）。不跟內容一起捲動。
   * 給了之後標題列不畫底線，分頁列本身就是分隔。
   */
  tabs?: ReactNode;
  /** 鑽入式檢視的返回：標題左側出現 ‹ 鈕。省略 = 沒有返回鈕 */
  onBack?: () => void;
  /** 返回鈕的無障礙名稱與提示，預設「返回」 */
  backLabel?: string;
  /** 加在卡片上的 class（各 Modal 的變體樣式用，例如 `rec-modal`） */
  className?: string;
  onClose: () => void;
  children: ReactNode;
}

/**
 * 共用對話框外框。
 *
 * 用 Radix Dialog 取代手刻版本，免費拿到：
 * - Esc 關閉、點外面（遮罩）關閉；卡片裡點任何地方都不會關
 * - 焦點鎖在對話框內；關閉後焦點回到原本的觸發元素（`useReturnFocus` ——
 *   對話框由狀態打開、沒有 Dialog.Trigger，Radix 自己不知道要回哪裡）
 * - 背景鎖捲動
 * - role="dialog" / aria-modal / aria-labelledby 等語意
 *
 * 進出動畫用 Motion。`onClose` 在退場結束後才呼叫 —— 取消請用
 * `<Dialog.Close asChild>`（在 Dialog 樹內）或本元件的 X，不要直接
 * 呼叫外層的 setModal(null)，否則會跳過退場。
 *
 * 版面：標題列（‹ 返回／標題／×）→ 分頁列（選填）→ 內容區（自己捲動）→ 操作列。
 * 桌機是置中的卡片（遮罩 `display:grid; place-items:center; padding:24px`，
 * 卡片 `max-height: calc(100vh − 48px)`）；手機（≤720px）是底部彈出。
 *
 * 遮罩與卡片是兩層：遮罩只負責變暗與接住「點外面」，卡片外面再包一層不接滑鼠的
 * 定位層負責置中 —— 兩者各自淡入，卡片的彈簧不會被遮罩的透明度拖著走。
 */
export default function Modal({
  title,
  head,
  description,
  maxWidth,
  height,
  footer,
  tabs,
  onBack,
  backLabel = '返回',
  className,
  onClose,
  children,
}: Props) {
  const [open, setOpen] = useState(true);
  const isMobile = useIsMobile();
  const sheet = isMobile;
  const returnFocus = useReturnFocus();

  const requestClose = useCallback(() => setOpen(false), []);

  const cardClass = ['modal', sheet ? 'modal--sheet' : null, tabs ? 'modal--tabbed' : null, className]
    .filter(Boolean)
    .join(' ');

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
            <div className={sheet ? 'modal-pos modal-pos--sheet' : 'modal-pos'}>
              <Dialog.Content
                asChild
                forceMount
                onCloseAutoFocus={returnFocus}
                onEscapeKeyDown={(e) => {
                  // 下拉清單（combobox）開著時，Esc 是關清單，不是關整個視窗
                  if (expandedCombobox()) e.preventDefault();
                }}
              >
                <motion.div
                  className={cardClass}
                  style={
                    sheet
                      ? undefined
                      : {
                          width: maxWidth ?? 560,
                          ...(height ? { height } : null),
                        }
                  }
                  variants={sheet ? sheetSlide : fadeScale}
                  initial="initial"
                  animate="animate"
                  exit="exit"
                  transition={springSoft}
                >
                  <header className="modal-head">
                    {onBack && (
                      <button
                        type="button"
                        className="modal-back"
                        aria-label={backLabel}
                        title={backLabel}
                        onClick={onBack}
                      >
                        <svg viewBox="0 0 24 24" aria-hidden="true">
                          <path d="m14.5 6-6 6 6 6" />
                        </svg>
                      </button>
                    )}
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
                          {/* id 交給 Radix 產：Dialog.Content 讀的是它自己產的
                              descriptionId，寫死一個常數 id 會跟它對不上（而且兩個
                              Modal 疊起來就撞 id）。這裡什麼都不指定就會自動接上。 */}
                          <Dialog.Description>{title}</Dialog.Description>
                        </VisuallyHidden.Root>
                      )}
                    </div>

                    <Dialog.Close asChild>
                      <button type="button" className="modal-close" aria-label="關閉" title="關閉">
                        <svg viewBox="0 0 24 24" aria-hidden="true">
                          <path d="M6 6l12 12M18 6L6 18" />
                        </svg>
                      </button>
                    </Dialog.Close>
                  </header>

                  {tabs && <div className="modal-tabs">{tabs}</div>}

                  <div className="modal-body">{children}</div>

                  {footer && <footer className="modal-actions">{footer}</footer>}
                </motion.div>
              </Dialog.Content>
            </div>
          </Dialog.Portal>
        )}
      </AnimatePresence>
    </Dialog.Root>
  );
}

/** 焦點在一個展開中的 combobox 上（它自己會用 Esc 收清單） */
function expandedCombobox(): boolean {
  const el = typeof document === 'undefined' ? null : document.activeElement;
  return Boolean(el && el.getAttribute('role') === 'combobox' && el.getAttribute('aria-expanded') === 'true');
}
