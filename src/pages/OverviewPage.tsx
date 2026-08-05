import AllocationDonut from '../components/AllocationDonut';
import HistoryChart from '../components/HistoryChart';
import HoldingsBrief from '../components/HoldingsBrief';
import MotionPanel from '../components/MotionPanel';
import RebalancePanel from '../components/RebalancePanel';
import SummaryCards from '../components/SummaryCards';
import type { PageProps } from './types';

interface Props extends PageProps {
  /** 每抓到一份新快照就換一次，用來讓走勢圖重新載入 */
  updatedAt: number;
  /** 圓環檢視。狀態放在 App —— 切到別頁再回來要記得住 */
  mode: 'class' | 'holding' | 'broker';
  onMode: (mode: 'class' | 'holding' | 'broker') => void;
}

/** 儀表板：一頁看完全局，細節各自留在對應的分頁。 */
export default function OverviewPage({
  snap,
  canEdit,
  open,
  goto,
  updatedAt,
  mode,
  onMode: setMode,
}: Props) {
  const totals = snap?.totals;
  const slices = snap
    ? mode === 'class'
      ? snap.allocation
      : mode === 'broker'
        ? snap.brokerAllocation
        : snap.holdingAllocation
    : [];

  return (
    <>
      {totals && <SummaryCards t={totals} rows={snap?.stocks ?? []} />}

      <div className="grid-2">
        <MotionPanel className="glass panel" index={0}>
          <div className="panel-head">
            <h2>資產配置</h2>
            <span className="grow" />
            <div className="seg-toggle">
              <button className={mode === 'class' ? 'on' : ''} onClick={() => setMode('class')}>
                類別
              </button>
              <button className={mode === 'holding' ? 'on' : ''} onClick={() => setMode('holding')}>
                個別
              </button>
              <button className={mode === 'broker' ? 'on' : ''} onClick={() => setMode('broker')}>
                券商
              </button>
            </div>
          </div>
          <AllocationDonut slices={slices} total={totals?.total ?? 0} />
        </MotionPanel>

        <HistoryChart version={Math.floor(updatedAt)} compact />
      </div>

      <div className="grid-2 even">
        <HoldingsBrief
          rows={snap?.stocks ?? []}
          total={totals?.total ?? 0}
          onOpen={() => goto('stocks')}
        />

        {snap && (
          <RebalancePanel
            rebalance={snap.rebalance}
            onEdit={canEdit ? () => open({ kind: 'targets' }) : undefined}
            compact
          />
        )}
      </div>
    </>
  );
}
