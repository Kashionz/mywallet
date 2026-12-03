import AllocationWidget from '../overview/AllocationWidget';
import RebalancingMonitor, { fixedExpense } from '../overview/RebalancingMonitor';
import type { ScreenProps } from '../types';
import TargetsPage from './TargetsPage';

/**
 * 投資 › 配置（桌機），一頁往下捲、每一段只講一件事：
 *
 * 1. 摘要列：偏離最大的那一類、要搬多少錢、目標比例（`TargetsPage`）；
 * 2. 目標配置：每一類的現在 vs 目標（可就地調）｜逐檔的再平衡建議與試算；
 * 3. 資產配置：甜甜圈與各類明細（總資產／已投資）；
 * 4. 再平衡監控：單一標的超過警戒的停利建議、閒置資金分月投入。
 *
 * 區塊之間靠留白與髮絲線分開，不是一疊卡片；目標比例只在摘要列講一次。
 */
export default function AllocationPage(props: ScreenProps) {
  const { snap, ledgers } = props;
  if (!snap) return null;
  return (
    <div className="alloc-page iv-alloc">
      <TargetsPage {...props} />
      <AllocationWidget snap={snap} />
      <RebalancingMonitor
        snap={snap}
        fixedMonthlyExpense={fixedExpense({ snap, ledgers })}
        fixedLoaded={ledgers.recurringExpenses.data !== null}
      />
    </div>
  );
}
