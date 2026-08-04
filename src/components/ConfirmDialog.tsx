import { useCallback, useState } from 'react';
import * as AlertDialog from 'radix-ui/alert-dialog';
import { AnimatePresence, motion } from 'motion/react';
import { fadeScale, overlayFade, springSoft, tweenFade } from '../motion';

interface Props {
  title: string;
  body: string;
  confirmLabel?: string;
  onCancel: () => void;
  onConfirm: () => Promise<void> | void;
}

/**
 * 破壞性操作的確認框。
 *
 * 用 AlertDialog 而非 Dialog：語意是 role="alertdialog"，且刻意不支援
 * 點背景關閉 —— 刪除這種不可復原的動作應該要明確選擇，所以這裡也不放右上角的 X。
 *
 * 進出用 Motion；取消走 AlertDialog.Cancel → 退場後 onCancel。
 */
export default function ConfirmDialog({
  title,
  body,
  confirmLabel = '確定刪除',
  onCancel,
  onConfirm,
}: Props) {
  const [open, setOpen] = useState(true);
  const [busy, setBusy] = useState(false);

  const requestClose = useCallback(() => {
    if (!busy) setOpen(false);
  }, [busy]);

  return (
    <AlertDialog.Root
      open={open}
      onOpenChange={(next) => {
        if (!next) requestClose();
      }}
    >
      <AnimatePresence onExitComplete={onCancel}>
        {open && (
          <AlertDialog.Portal forceMount>
            <AlertDialog.Overlay asChild forceMount>
              <motion.div
                className="overlay"
                variants={overlayFade}
                initial="initial"
                animate="animate"
                exit="exit"
                transition={tweenFade}
              />
            </AlertDialog.Overlay>
            <AlertDialog.Content asChild forceMount>
              <motion.div
                className="modal"
                style={{ maxWidth: 380 }}
                variants={fadeScale}
                initial="initial"
                animate="animate"
                exit="exit"
                transition={springSoft}
              >
                <header className="modal-head">
                  <div className="modal-head-text">
                    <AlertDialog.Title asChild>
                      <h3>{title}</h3>
                    </AlertDialog.Title>
                    <AlertDialog.Description asChild>
                      {/* pre-line：讓呼叫端可以用換行逐條列出將被刪除的東西 */}
                      <p className="hint" style={{ whiteSpace: 'pre-line' }}>
                        {body}
                      </p>
                    </AlertDialog.Description>
                  </div>
                </header>

                <footer className="modal-actions">
                  <span className="grow" />
                  <AlertDialog.Cancel asChild>
                    <button className="btn" disabled={busy}>
                      取消
                    </button>
                  </AlertDialog.Cancel>
                  <button
                    className="btn primary"
                    disabled={busy}
                    onClick={async () => {
                      setBusy(true);
                      try {
                        await onConfirm();
                      } finally {
                        setBusy(false);
                      }
                    }}
                  >
                    {busy ? '處理中…' : confirmLabel}
                  </button>
                </footer>
              </motion.div>
            </AlertDialog.Content>
          </AlertDialog.Portal>
        )}
      </AnimatePresence>
    </AlertDialog.Root>
  );
}
