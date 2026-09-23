import type { Ledger } from '../../hooks/useLedger';
import { ledgerErrors } from '../../hooks/ledgerStatus';

/** 一本帳 ＋ 它在畫面上的名字（「支出流水」「股息紀錄」…，跟 App 傳給 useLedger 的同一個） */
export interface NamedLedger {
  label: string;
  ledger: Pick<Ledger<unknown>, 'notice' | 'error' | 'reload'>;
}

interface Props {
  books: readonly NamedLedger[];
  /** 加在每一行上的 class（投資頁的 `iv-notice` 之類） */
  className?: string;
  /**
   * 只講錯誤、不講提示。帳戶頁用到四本帳，但那裡只該出現換匯的提示（記一筆交易的
   * 提示屬於交易紀錄頁），提示由頁面自己挑。
   */
  errorsOnly?: boolean;
}

/**
 * 流水帳卡片上方的提示與讀取錯誤。
 *
 * - **提示**（記完一筆、刪掉一列、略過一期之後的那一行字）：每本各自講，同一句只講一次。
 * - **錯誤合成一行**，說是哪幾本帳（「支出流水、固定收入讀取失敗：…」，`ledgerErrors`）——
 *   後端掛掉時四本帳回的是同一句「無法連線到後端」，逐本列出來就是四行一樣、
 *   又看不出是哪本的字。旁邊一顆「重試」只重抓失敗的那幾本。
 */
export default function LedgerNotices({ books, className, errorsOnly = false }: Props) {
  const notices = errorsOnly ? [] : [...new Set(books.map((b) => b.ledger.notice).filter(Boolean))];
  const error = ledgerErrors(books);
  const failed = books.filter((b) => b.ledger.error);
  const cls = (base: string) => (className ? `${base} ${className}` : base);
  if (notices.length === 0 && !error) return null;
  return (
    <>
      {notices.map((text) => (
        <div key={text} className={cls('wb-inline-notice')} role="status">
          {text}
        </div>
      ))}
      {error && (
        <div className={cls('wb-inline-notice err has-retry')} role="alert">
          <span className="t">{error}</span>
          <button
            type="button"
            className="wb-inline-retry"
            onClick={() => {
              for (const b of failed) void b.ledger.reload();
            }}
          >
            重試
          </button>
        </div>
      )}
    </>
  );
}
