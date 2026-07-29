import type { ReactNode } from 'react';
// 用子路徑匯入而非 `from 'radix-ui'`：統一入口會把所有 primitive 都拉進 bundle
import * as Dialog from 'radix-ui/dialog';
import * as VisuallyHidden from 'radix-ui/visually-hidden';

interface Props {
  title: string;
  /** 標題下方的說明文字；省略時仍會提供給螢幕閱讀器使用的隱藏描述 */
  description?: string;
  maxWidth?: number;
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
 * 樣式完全沿用既有的 .overlay 與 .modal，外觀不變。
 */
export default function Modal({ title, description, maxWidth, onClose, children }: Props) {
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
          style={maxWidth ? { maxWidth } : undefined}
          aria-describedby={description ? undefined : 'modal-desc'}
        >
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

          {children}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
