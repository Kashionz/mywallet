import type { Liability } from '../types';
import { money } from '../format';

interface Props {
  rows: Liability[];
  onPay?: (row: Liability) => void;
  /** 忽略本期提示（不扣現金、不改餘額；下期到期仍會再亮） */
  onDismiss?: (row: Liability) => void;
}

const KIND_LABEL: Record<Liability['kind'], string> = {
  card: '信用卡',
  loan: '貸款',
};

/** YYYY-MM-DD → 顯示成 8/15，避免一整串 ISO 佔版面 */
function shortDate(iso: string | undefined): string {
  if (!iso) return '—';
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!m) return iso;
  return `${Number(m[2])}/${Number(m[3])}`;
}

/**
 * 待繳提示。**純顯示** —— 這裡不會扣任何錢，按下按鈕只是把還款對話框預填好
 * 打開。文案用「記一筆還款」不用「扣款」，不要讓人以為按下去會送出金流。
 *
 * 「忽略本期」只關掉這次 dueDate 的提示，給 App 外已還清、或一時不想記的情況。
 *
 * 判定在後端（`liability_logic.due_status`），本機與遠端瀏覽器各自算各自的，
 * 結果一致，也不會有兩邊重複寫入的問題。
 *
 * 用中性琥珀（`--warn`）而不是漲跌色 —— 負債不是損益。
 */
export default function DueNotice({ rows, onPay, onDismiss }: Props) {
  const pending = rows.filter((r) => r.due.tracked && r.due.pending);
  if (pending.length === 0) return null;

  return (
    <section className="due-notice" aria-label="待繳提醒">
      <header className="due-notice-head">
        <span className="due-notice-icon" aria-hidden="true">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none">
            <rect
              x="3.5"
              y="5"
              width="17"
              height="15.5"
              rx="3"
              stroke="currentColor"
              strokeWidth="1.6"
            />
            <path
              d="M3.5 10h17"
              stroke="currentColor"
              strokeWidth="1.6"
              strokeLinecap="round"
            />
            <path
              d="M8 3.5v3.5M16 3.5v3.5"
              stroke="currentColor"
              strokeWidth="1.6"
              strokeLinecap="round"
            />
          </svg>
        </span>
        <div className="due-notice-titles">
          <div className="due-notice-title">待繳提醒</div>
          <div className="due-notice-sub">
            只是提示，不會自動扣款。App 外已繳可按「忽略本期」。
          </div>
        </div>
        <span className="due-notice-count">{pending.length} 筆</span>
      </header>

      <ul className="due-notice-list">
        {pending.map((r) => {
          const overdue = r.due.overduePeriods ?? 0;
          const suggested = r.due.suggested ?? 0;
          return (
            <li key={r.id} className="due-notice-item">
              <div className="due-notice-main">
                <div className="due-notice-meta">
                  <span className="tag due-kind">{KIND_LABEL[r.kind]}</span>
                  <span className="due-name">{r.institution}</span>
                  {overdue > 0 && (
                    <span className="tag warn" title="已過幾期沒有記帳（只標示，不會自動補記）">
                      已過 {overdue} 期
                    </span>
                  )}
                </div>
                <div className="due-notice-line">
                  <span className="due-date">
                    <svg
                      className="due-date-icon"
                      width="12"
                      height="12"
                      viewBox="0 0 24 24"
                      fill="none"
                      aria-hidden="true"
                    >
                      <circle cx="12" cy="12" r="8.5" stroke="currentColor" strokeWidth="1.7" />
                      <path
                        d="M12 8v4.5l3 1.5"
                        stroke="currentColor"
                        strokeWidth="1.7"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      />
                    </svg>
                    {shortDate(r.due.dueDate)} 到期
                  </span>
                  {r.cashId ? null : (
                    <span className="due-hint">未指定扣款帳戶</span>
                  )}
                </div>
              </div>

              <div className="due-notice-amount">
                {suggested > 0 ? (
                  <>
                    <span className="due-amount-label">建議</span>
                    <span className="due-amount-value">
                      {money(suggested)}
                      <span className="due-amount-ccy">{r.currency}</span>
                    </span>
                  </>
                ) : (
                  <span className="due-amount-empty">金額自填</span>
                )}
              </div>

              {(onDismiss || onPay) && (
                <div className="due-notice-actions">
                  {onDismiss && (
                    <button
                      type="button"
                      className="btn ghost"
                      title="本期不再提醒；不扣現金、不改負債餘額。下期到期仍會提示。"
                      onClick={() => onDismiss(r)}
                    >
                      忽略本期
                    </button>
                  )}
                  {onPay && (
                    <button type="button" className="btn primary" onClick={() => onPay(r)}>
                      記一筆還款
                    </button>
                  )}
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
