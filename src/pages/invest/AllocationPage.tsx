import AllocationWidget from '../overview/AllocationWidget';
import RebalancingMonitor, { fixedExpense } from '../overview/RebalancingMonitor';
import type { ScreenProps } from '../types';
import TargetsPage from './TargetsPage';

/**
 * 投資 › 配置（桌機）：目標配置（偏離與逐檔建議）→ 配置分析 → 再平衡監控，整頁往下捲。
 * 2026-12 改版把原本「投資 › 目標配置」與「總覽 › 資產配置」併成這一頁。
 */
export default function AllocationPage(props: ScreenProps) {
  const { snap, ledgers } = props;
  if (!snap) return null;
  return (
    <div className="alloc-page">
      <TargetsPage {...props} />
      <section className="alloc-section" aria-label="配置分析">
        <AllocationWidget snap={snap} />
      </section>
      <section className="alloc-section" aria-label="再平衡監控">
        <RebalancingMonitor
          snap={snap}
          fixedMonthlyExpense={fixedExpense({ snap, ledgers })}
          fixedLoaded={ledgers.recurringExpenses.data !== null}
        />
      </section>
    </div>
  );
}
