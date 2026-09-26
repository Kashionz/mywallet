import { useCallback, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';
// 用子路徑匯入而非 `from 'radix-ui'`：統一入口會把所有 primitive 都拉進 bundle
import * as Dialog from 'radix-ui/dialog';
import * as VisuallyHidden from 'radix-ui/visually-hidden';
import { AnimatePresence, motion, useDragControls, useMotionValue, useReducedMotion } from 'motion/react';
import { useIsMobile } from '../hooks/useMediaQuery';
import { useReturnFocus } from '../hooks/useReturnFocus';
import { useSheetViewport } from '../hooks/useSheetViewport';
import { calm, fadeScale, overlayFade, sheetSlide, sheetSnapBack, springSoft, tweenFade } from '../motion';

/** 往下拖過這麼多就關（px） */
const DISMISS_DISTANCE = 90;
/** 或者甩得夠快（px/s）—— 短距離的快速下滑也是「關掉」 */
const DISMISS_VELOCITY = 700;

/** 手指放在這些東西上是要用它們，不是要拖面板 */
const INTERACTIVE =
  'input, textarea, select, button, a, [role="button"], [role="radio"], [role="tab"], [role="menuitem"], [role="checkbox"], [contenteditable=""], [contenteditable="true"]';

interface Props {
  title: string;
  /**
   * 取代標題列的文字（例如個股明細的「代號＋名稱＋佔比」）。`title` 仍是
   * 對話框的無障礙名稱。
   */
  head?: ReactNode;
  /**
   * 標題下方的說明文字。省略 = 對話框沒有描述（`aria-describedby` 拿掉）——
   * 以前的寫法是把標題再塞一次當隱藏描述，螢幕報讀器就唸成「記一筆，對話框，記一筆」。
   */
  description?: string;
  /** 桌機卡片寬（px，預設 560）。視窗更窄時 `max-width:100%` 會把它縮下來 */
  maxWidth?: number;
  /** 固定高度（px）。給定時視窗不隨內容伸縮，超出的部分由內容區自己捲動 */
  height?: number;
  /**
   * 最大高度（px）。內容少時跟著縮，到這個高度為止，超出的部分由內容區自己捲動。
   * 仍受「不超出視窗」的上限約束
   */
  maxHeight?: number;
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
  maxHeight,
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
  // callback ref（不是物件 ref）—— 定位層在 Radix 的 Portal 裡，第二輪 render 才
  // 真的掛上去，物件 ref 在 effect 跑的時候還是 null。見 `useSheetViewport`。
  const setPosNode = useSheetViewport(sheet);
  const drag = useDragControls();
  // sheet 的垂直位移。拿在手上是為了「拖到底要關」時能在放手那一格把彈回原位的動畫停掉
  const sheetY = useMotionValue(0);
  const reduce = useReducedMotion();

  const requestClose = useCallback(() => setOpen(false), []);

  /**
   * 把手與面板的「非內容」部分（標題列、分頁列、操作列的空白處）可以拖著關掉。
   *
   * 用 `dragControls` 而不是讓 motion 自己接 pointerdown：整片都能拖的話，在
   * 輸入框裡拖著選字、把 chips 橫向捲開、在會捲動的內容區裡往下捲，都會變成
   * 「關掉這個視窗」。
   */
  const startDrag = (e: ReactPointerEvent<HTMLElement>) => {
    if (!sheet || !dragEligible(e.target)) return;
    drag.start(e);
  };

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
            <div ref={setPosNode} className={sheet ? 'modal-pos modal-pos--sheet' : 'modal-pos'}>
              <Dialog.Content
                asChild
                forceMount
                // 沒有說明文字：照 Radix 的做法明講沒有描述（它也就不會警告少了 Description）
                {...(description ? null : { 'aria-describedby': undefined })}
                onCloseAutoFocus={returnFocus}
                // 沒有欄位先拿到焦點（autoFocus）時，Radix 會把焦點給第一顆按鈕 —— 就是
                // 右上角的 ×。從 ⋯ 選單打開時瀏覽器沿用選單的鍵盤焦點狀態，× 一打開就亮著
                // 焦點框，看起來像被按住。改成焦點放在對話框本身（它不畫外框）：報讀照樣
                // 唸出標題，Tab 第一下還是到 ×。
                onOpenAutoFocus={(e) => {
                  e.preventDefault();
                  (e.currentTarget as HTMLElement | null)?.focus({ preventScroll: true });
                }}
                onEscapeKeyDown={(e) => {
                  // 下拉清單（combobox）開著時，Esc 是關清單，不是關整個視窗
                  if (expandedCombobox()) e.preventDefault();
                }}
              >
                <motion.div
                  className={cardClass}
                  style={
                    sheet
                      ? { y: sheetY }
                      : {
                          width: maxWidth ?? 560,
                          ...(height ? { height } : null),
                          ...(maxHeight ? { maxHeight: `min(${maxHeight}px, calc(100dvh - 48px))` } : null),
                        }
                  }
                  variants={reduce ? (sheet ? calm.sheetSlide : calm.fadeScale) : sheet ? sheetSlide : fadeScale}
                  initial="initial"
                  animate="animate"
                  exit="exit"
                  transition={springSoft}
                  onPointerDown={startDrag}
                  {...(sheet
                    ? {
                        drag: 'y' as const,
                        dragControls: drag,
                        dragListener: false,
                        // 往上拖不動（`top: 0` 硬鎖）；往下完全跟手，放開再彈回來
                        dragConstraints: { top: 0, bottom: 0 },
                        dragElastic: { top: 0, bottom: 1 },
                        dragTransition: sheetSnapBack,
                        onDragEnd: (_e: unknown, info: { offset: { y: number }; velocity: { y: number } }) => {
                          if (info.offset.y > DISMISS_DISTANCE || info.velocity.y > DISMISS_VELOCITY) {
                            // 放手時 motion 已經開始把 sheet 彈回 0；要關的話先停在手指放開的位置，
                            // 退場再從這裡往下滑。不停的話，等 React 重畫、退場接手之前那幾格
                            // 會先往上彈一段（CPU 忙的時候 30–45px）才往下走
                            sheetY.stop();
                            requestClose();
                          }
                        },
                      }
                    : null)}
                >
                  {sheet && (
                    /* 拖曳把手。純視覺提示＋抓握處，關閉本身走 ×／Esc／點遮罩，
                       所以不是按鈕（鍵盤使用者沒有「拖」這個動作可做） */
                    <div className="modal-grip" aria-hidden="true">
                      <span />
                    </div>
                  )}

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

                      {description && (
                        <Dialog.Description asChild>
                          <p className="hint">{description}</p>
                        </Dialog.Description>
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

/**
 * 這一下 pointerdown 可以開始拖面板嗎？
 *
 * 不行的兩種：**互動元件**（按下去是要用它）、**會捲動的內容區**（往下拉是要
 * 把上面的內容捲回來）。內容短到不用捲的時候整片面板都可以拖，這是設計稿那三
 * 張彈出最常見的樣子。
 */
function dragEligible(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  if (target.closest(INTERACTIVE)) return false;
  const body = target.closest('.modal-body');
  return !body || body.scrollHeight <= body.clientHeight + 1;
}

/** 焦點在一個展開中的 combobox 上（它自己會用 Esc 收清單） */
function expandedCombobox(): boolean {
  const el = typeof document === 'undefined' ? null : document.activeElement;
  return Boolean(el && el.getAttribute('role') === 'combobox' && el.getAttribute('aria-expanded') === 'true');
}
