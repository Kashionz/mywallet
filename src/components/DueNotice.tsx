import { motion } from 'motion/react';
import type { Liability } from '../types';
import { money } from '../format';
import { listItem, springPop, staggerDelay, tapPress } from '../motion';

interface Props {
  rows: Liability[];
  onPay?: (row: Liability) => void;
  /** 忽略本期提示（不扣現金、不改餘額；下期到期仍會再亮） */
  onDismiss?: (row: Liability) => void;
}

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
 * 單列、平面底色（無漸層）。
 */
export default function DueNotice({ rows, onPay, onDismiss }: Props) {
  const pending = rows.filter((r) => r.due.tracked && r.due.pending);
  if (pending.length === 0) return null;

  return (
    <div className="due-notice" aria-label="待繳提醒">
      {pending.map((r, i) => {
        const overdue = r.due.overduePeriods ?? 0;
        const suggested = r.due.suggested ?? 0;
        return (
          <motion.div
            key={r.id}
            className="due-notice-row"
            variants={listItem}
            initial="initial"
            animate="animate"
            transition={{ ...springPop, delay: staggerDelay(i) }}
          >
            <span className="due-mark" aria-hidden="true">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none">
                <rect
                  x="3.5"
                  y="5"
                  width="17"
                  height="15.5"
                  rx="2.5"
                  stroke="currentColor"
                  strokeWidth="1.7"
                />
                <path d="M3.5 10h17" stroke="currentColor" strokeWidth="1.7" />
                <path
                  d="M8 3.5v3M16 3.5v3"
                  stroke="currentColor"
                  strokeWidth="1.7"
                  strokeLinecap="round"
                />
              </svg>
            </span>

            <span className="due-name">{r.institution}</span>

            <span className="due-sep" aria-hidden="true" />

            <span className="due-date">{shortDate(r.due.dueDate)} 到期</span>

            {overdue > 0 && (
              <span className="due-overdue" title="已過幾期沒有記帳（只標示，不會自動補記）">
                已過 {overdue} 期
              </span>
            )}

            {suggested > 0 && (
              <span className="due-amount">
                {money(suggested)}
                <span className="due-amount-ccy">{r.currency}</span>
              </span>
            )}

            <span className="grow" />

            {onDismiss && (
              <motion.button
                type="button"
                className="btn ghost due-btn-dismiss"
                title="本期不再提醒；不扣現金、不改負債餘額。下期到期仍會提示。"
                onClick={() => onDismiss(r)}
                whileTap={tapPress}
              >
                忽略本期
              </motion.button>
            )}

            {onPay && (
              <motion.button
                type="button"
                className="btn due-btn-pay"
                onClick={() => onPay(r)}
                whileHover={{ scale: 1.04 }}
                whileTap={tapPress}
              >
                記一筆還款
              </motion.button>
            )}
          </motion.div>
        );
      })}
    </div>
  );
}
