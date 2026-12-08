import { Fragment, useCallback, useRef, useState, type ReactNode } from 'react';
import * as AlertDialog from 'radix-ui/alert-dialog';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { useIsMobile } from '../hooks/useMediaQuery';
import { useReturnFocus } from '../hooks/useReturnFocus';
import Button from './Button';
import { calm, fadeScale, overlayFade, sheetSlide, springSoft, tweenFade } from '../motion';

interface Props {
  title: string;
  body: string;
  confirmLabel?: string;
  /**
   * 確認鈕的顏色。省略時看確認鈕的字：「略過這一期」這種之後還能補記的動作用主色，
   * 其他（刪除、移除、丟棄、停用）用 --danger 實心 —— 那些是做了就回不去的。
   * `Pending` 的 confirm 沒有 tone 欄位（ModalHost 只傳字），所以由字推；新呼叫端請直接傳。
   */
  tone?: 'danger' | 'accent';
  onCancel: () => void;
  onConfirm: () => Promise<void> | void;
  /**
   * 確定、而且成功之後（退場結束才呼叫）。省略 = 跟取消一樣呼叫 `onCancel`。
   * 從明細開的確認框兩條路不同：取消回到明細，確定之後整個關掉。
   */
  onAfterConfirm?: () => void;
}

/**
 * 破壞性操作的確認框。
 *
 * 用 AlertDialog 而非 Dialog：語意是 role="alertdialog"，且刻意不支援
 * 點背景關閉 —— 刪除這種不可復原的動作應該要明確選擇，所以這裡也不放右上角的 X。
 * Esc 仍可取消（跟按「取消」一樣）。
 *
 * 外觀跟 Modal 同一套：桌機是 380px 的置中卡片，手機（≤720px）是底部彈出。
 * 彈出**沒有拖曳把手** —— 其他彈出往下一拉就關掉，這裡不給這條路（跟「不能點
 * 遮罩關」同一個理由），所以也不放一個拖不動的把手在那裡騙人。
 * 進出用 Motion；取消走 AlertDialog.Cancel → 退場後 onCancel。
 *
 * `onConfirm` 丟錯（寫入失敗）時確認框留著、把錯誤講出來，可以再按一次 ——
 * 不能讓按鈕從「處理中…」變回原樣卻什麼都沒說。409 由呼叫端的
 * `handleConflict` 處理掉，不會丟到這裡。關閉後焦點回到打開它的那顆鈕。
 */
export default function ConfirmDialog({
  title,
  body,
  confirmLabel = '確定刪除',
  tone,
  onCancel,
  onConfirm,
  onAfterConfirm,
}: Props) {
  const [open, setOpen] = useState(true);
  const confirmed = useRef(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const returnFocus = useReturnFocus();
  const sheet = useIsMobile();
  const reduce = useReducedMotion();
  const danger = (tone ?? (NOT_DESTRUCTIVE.test(confirmLabel) ? 'accent' : 'danger')) === 'danger';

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
      <AnimatePresence onExitComplete={() => (confirmed.current && onAfterConfirm ? onAfterConfirm() : onCancel())}>
        {open && (
          <AlertDialog.Portal forceMount>
            <AlertDialog.Overlay asChild forceMount>
              <motion.div
                className={sheet ? 'overlay overlay--sheet' : 'overlay'}
                variants={overlayFade}
                initial="initial"
                animate="animate"
                exit="exit"
                transition={tweenFade}
              />
            </AlertDialog.Overlay>
            <div className={sheet ? 'modal-pos modal-pos--sheet' : 'modal-pos'}>
              <AlertDialog.Content asChild forceMount onCloseAutoFocus={returnFocus}>
                <motion.div
                  className={[
                    'modal modal--confirm',
                    sheet ? 'modal--sheet' : null,
                    danger ? 'modal--confirm-danger' : null,
                  ]
                    .filter(Boolean)
                    .join(' ')}
                  style={sheet ? undefined : { width: 380 }}
                  variants={reduce ? (sheet ? calm.sheetSlide : calm.fadeScale) : sheet ? sheetSlide : fadeScale}
                  initial="initial"
                  animate="animate"
                  exit="exit"
                  transition={springSoft}
                >
                  <header className="modal-head">
                    {/* 破壞性的確認在標題左邊放一個 --danger 的驚嘆號：還沒讀內文就知道這一下回不去 */}
                    {danger && (
                      <span className="confirm-icon" aria-hidden="true">
                        <svg viewBox="0 0 24 24">
                          <path d="M12 8v5M12 16.5v.01" />
                        </svg>
                      </span>
                    )}
                    <div className="modal-head-text">
                      <AlertDialog.Title asChild>
                        <h3>{title}</h3>
                      </AlertDialog.Title>
                    </div>
                  </header>

                  <div className="modal-body">
                    <AlertDialog.Description asChild>
                      {/* 第一段是重點（深色），空一行之後的是補充說明（淡一階）；
                          段內的換行照舊（pre-line），可以逐條列出將被刪除的東西 */}
                      <div className="confirm-body">
                        {body.split(/\n{2,}/).map((para, i) => (
                          <p key={i} className={i === 0 ? 'confirm-lead' : 'confirm-note'}>
                            {rich(para)}
                          </p>
                        ))}
                      </div>
                    </AlertDialog.Description>

                    {err && (
                      <div className="notice err confirm-err" role="alert">
                        {err}
                      </div>
                    )}
                  </div>

                  <footer className="modal-actions">
                    <AlertDialog.Cancel asChild>
                      <button type="button" className="btn" disabled={busy}>
                        取消
                      </button>
                    </AlertDialog.Cancel>
                    <Button
                      className={danger ? 'btn primary danger-fill' : 'btn primary'}
                      disabled={busy}
                      busy={busy}
                      busyLabel="處理中…"
                      onClick={async () => {
                        setBusy(true);
                        setErr('');
                        try {
                          await onConfirm();
                          confirmed.current = true;
                          // 成功之後**自己**關：退場動畫才會播，`onCloseAutoFocus`
                          // 才會把焦點送回打開它的那顆鈕。呼叫端直接把這個元件從樹上
                          // 拿掉的話兩者都會被跳過（退場是硬切、焦點掉到對話框本體）。
                          // 拆掉這一層要在 `onCancel` 做，那是退場結束後才呼叫的。
                          setOpen(false);
                        } catch (e) {
                          setErr(e instanceof Error && e.message ? e.message : '操作失敗，請再試一次。');
                          setBusy(false);
                        }
                      }}
                    >
                      {confirmLabel}
                    </Button>
                  </footer>
                </motion.div>
              </AlertDialog.Content>
            </div>
          </AlertDialog.Portal>
        )}
      </AnimatePresence>
    </AlertDialog.Root>
  );
}

/** 不是破壞性的確認鈕字（之後還能補記、恢復） */
const NOT_DESTRUCTIVE = /^(略過|確認|繼續|套用|儲存)/;

/**
 * 「台積電 2330」這種引號裡的名稱：拿掉引號、改成粗體深色 —— 一眼看到要刪的是哪一個，
 * 不用在一整句裡找。裡面的數字照樣等寬。
 */
function rich(text: string): ReactNode {
  const parts = text.split(/「([^」]+)」/);
  if (parts.length === 1) return withNums(text);
  return parts.map((part, i) => {
    if (i % 2 === 0) return <Fragment key={i}>{withNums(part)}</Fragment>;
    // 引號拿掉之後名稱會黏著前後的日期、金額（「2026-11-27釜山住宿−NT$4,484」）：
    // 前後有字的那一側留一點空隙；在段落開頭或結尾的那一側不留
    const gap = [parts[i - 1] ? 'gap-l' : '', parts[i + 1] ? 'gap-r' : ''].filter(Boolean).join(' ');
    return (
      <strong key={i} className={gap ? `confirm-name ${gap}` : 'confirm-name'}>
        {withNums(part)}
      </strong>
    );
  });
}

/** 金額、股數、日期、代號…：數字一律 --mono + tabular-nums */
const NUM_RUN = /(\d[\d,./-]*)/g;

/**
 * 把內文裡的數字段落包成 `.num`。
 *
 * `body` 是字串（它走 `Pending` 聯集、好幾處測試也斷言它是字串），所以呼叫端
 * 沒辦法自己塞 `<span className="num">`。可是「確定要刪除 2026-09-18『台積電
 * 2330』這筆買進嗎？」裡的日期與代號一樣要等寬 —— 那是硬規定，不分是不是設計稿
 * 畫過的畫面。`<p>` 的 `white-space: pre-line` 不受子元素影響，換行照舊。
 */
function withNums(body: string): ReactNode {
  const parts = body.split(NUM_RUN);
  if (parts.length === 1) return body;
  return parts.map((part, i) =>
    i % 2 === 1 ? (
      <span key={i} className="num">
        {part}
      </span>
    ) : (
      <Fragment key={i}>{part}</Fragment>
    ),
  );
}
