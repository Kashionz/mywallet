import type { ReactNode } from 'react';
// 用子路徑匯入而非 `from 'radix-ui'`：統一入口會把所有 primitive 都拉進 bundle
import * as Dialog from 'radix-ui/dialog';
import * as VisuallyHidden from 'radix-ui/visually-hidden';

interface Props {
  title: string;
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
 * - 焦點鎖在對話框內，關閉後焦點回到原本的觸發元素
 * - 背景鎖捲動
 * - role="dialog" / aria-modal / aria-labelledby 等語意
 *
 * 版面固定為「標題列 / 內容區 / 操作列」三段，標題列右上永遠有關閉的 X。
 */
export default function Modal({
  title,
  description,
  maxWidth,
  height,
  footer,
  onClose,
  children,
}: Props) {
  return (
    <Dialog.Root
      open
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="overlay" />
        <Dialog.Content
          className="modal"
          style={{
            ...(maxWidth ? { maxWidth } : null),
            ...(height ? { height } : null),
          }}
          aria-describedby={description ? undefined : 'modal-desc'}
        >
          <header className="modal-head">
            <div className="modal-head-text">
              <Dialog.Title asChild>
                <h3>{title}</h3>
              </Dialog.Title>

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
              <button className="modal-close" aria-label="關閉">
                ✕
              </button>
            </Dialog.Close>
          </header>

          <div className="modal-body">{children}</div>

          {footer && <footer className="modal-actions">{footer}</footer>}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
