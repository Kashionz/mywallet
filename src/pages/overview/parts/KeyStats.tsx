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
 */
export default function KeyStats({ snap, month }: { snap: Snapshot; month: MonthFlow | null }) {
  const stats = keyStats(snap, month, useHoldingAmountsHidden());
  return (
    <dl className="oh-stats">
      {stats.map((k) => (
        <div key={k.key} className="oh-stat" title={k.title} data-kpi={k.key}>
          <dt>{k.label}</dt>
          <dd className={`num${toneClass(k.tone)}`}>{k.masked ? <Masked>{k.value}</Masked> : k.value}</dd>
        </div>
      ))}
    </dl>
  );
}
