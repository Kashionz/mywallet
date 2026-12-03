import { Masked } from '../../../components/TotalsPrivacy';
import { useHoldingAmountsHidden } from '../../../privacy';
import type { MonthFlow } from '../../../selectors/cashflow';
import { toneClass } from '../../../selectors/holdings';
import { keyStats } from '../../../selectors/overview';
import type { Snapshot } from '../../../types';

/**
 * 首頁的三個關鍵數字：未實現損益、已領股息、本月淨流入。
 * 損益上漲跌色；股息與淨流入是收支，不上色。金額跟著隱藏總資產遮罩；
 * 設定「持股只看 %」時損益改寫報酬率（{@link keyStats}）。
 *
 * 每個數字的說明（扣費後、含息報酬、收支拆帳）桌機掛在 title；手機沒有 hover，
 * `notes` 時直接畫在數字底下（說明裡有金額，一樣跟著遮罩）。
 */
export default function KeyStats({
  snap,
  month,
  notes = false,
}: {
  snap: Snapshot;
  month: MonthFlow | null;
  notes?: boolean;
}) {
  const stats = keyStats(snap, month, useHoldingAmountsHidden());
  return (
    <dl className="oh-stats">
      {stats.map((k) => (
        <div key={k.key} className="oh-stat" title={notes ? undefined : k.title} data-kpi={k.key}>
          <dt>{k.label}</dt>
          <dd className={`num${toneClass(k.tone)}`}>{k.masked ? <Masked>{k.value}</Masked> : k.value}</dd>
          {notes && k.title && (
            <dd className="oh-stat-note">{k.masked ? <Masked>{k.title}</Masked> : k.title}</dd>
          )}
        </div>
      ))}
    </dl>
  );
}
