import type { Liability } from '../types';
import { money } from '../format';

interface Props {
  rows: Liability[];
  onPay?: (row: Liability) => void;
  /** 忽略本期提示（不扣現金、不改餘額；下期到期仍會再亮） */
  onDismiss?: (row: Liability) => void;
}

/**
 * 待繳提示。**純顯示** —— 這裡不會扣任何錢，按下按鈕只是把還款對話框預填好
 * 打開。文案用「記一筆還款」不用「扣款」，不要讓人以為按下去會送出金流。
 *
 * 「忽略本期」只關掉這次 dueDate 的提示，給 App 外已還清、或一時不想記的情況。
 *
 * 判定在後端（`liability_logic.due_status`），本機與遠端瀏覽器各自算各自的，
 * 結果一致，也不會有兩邊重複寫入的問題。
 */
export default function DueNotice({ rows, onPay, onDismiss }: Props) {
  const pending = rows.filter((r) => r.due.tracked && r.due.pending);
  if (pending.length === 0) return null;

  return (
    <div className="notice info" style={{ display: 'grid', gap: 8 }}>
      {pending.map((r) => (
        <div key={r.id} style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <span>
            <strong>{r.institution}</strong> {r.due.dueDate} 到期
            {(r.due.overduePeriods ?? 0) > 0 && (
              <span style={{ color: 'var(--ink-3)' }}>
                （已過 {r.due.overduePeriods} 期未記）
              </span>
            )}
            {(r.due.suggested ?? 0) > 0 && (
              <>
                {' · 約 '}
                {money(r.due.suggested ?? 0)} {r.currency}
              </>
            )}
          </span>
          <span className="grow" />
          {onDismiss && (
            <button
              className="btn ghost"
              title="本期不再提醒；不扣現金、不改負債餘額。下期到期仍會提示。"
              onClick={() => onDismiss(r)}
            >
              忽略本期
            </button>
          )}
          {onPay && (
            <button className="btn" onClick={() => onPay(r)}>
              記一筆還款
            </button>
          )}
        </div>
      ))}
    </div>
  );
}
