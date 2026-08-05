import AllocationDonut from '../components/AllocationDonut';
import MotionPanel from '../components/MotionPanel';
import RebalancePanel from '../components/RebalancePanel';
import RebalanceSim from '../components/RebalanceSim';
import type { PageProps } from './types';

export default function TargetsPage({ snap, canEdit, open }: PageProps) {
  if (!snap) return null;

  return (
    <>
      <RebalancePanel
        rebalance={snap.rebalance}
        onEdit={canEdit ? () => open({ kind: 'targets' }) : undefined}
      />

      <div className="grid-2 even">
        <RebalanceSim
          rebalance={snap.rebalance}
          stockValue={snap.totals.stockMarketValue}
          cashTwd={snap.totals.cashTwd}
        />
        <MotionPanel className="glass panel panel-donut" index={6}>
          <div className="panel-head">
            <h2>目前配置</h2>
            <span className="sub">實際比重</span>
          </div>
          <AllocationDonut slices={snap.allocation} total={snap.totals.total} />
        </MotionPanel>
      </div>
    </>
  );
}
