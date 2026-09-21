import AllocationDonut from '../components/AllocationDonut';
import HistoryChart from '../components/HistoryChart';
import HoldingsBrief from '../components/HoldingsBrief';
import MotionPanel from '../components/MotionPanel';
import RebalancePanel from '../components/RebalancePanel';
import SummaryCards from '../components/SummaryCards';
import AiInsightsPanel from '../components/AiInsightsPanel';
import type { PageProps } from './types';

interface Props extends PageProps {
  /** 報價或歷史資料有意義地變化時才更新，避免每次輪詢都重抓走勢 */
  historyRevision: string;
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
  historyRevision,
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
              <button
                type="button"
                className={mode === 'class' ? 'on' : ''}
                aria-pressed={mode === 'class'}
                onClick={() => setMode('class')}
              >
                類別
              </button>
              <button
                type="button"
                className={mode === 'holding' ? 'on' : ''}
                aria-pressed={mode === 'holding'}
                onClick={() => setMode('holding')}
              >
                個別
              </button>
              <button
                type="button"
                className={mode === 'broker' ? 'on' : ''}
                aria-pressed={mode === 'broker'}
                onClick={() => setMode('broker')}
              >
                券商
              </button>
            </div>
          </div>
          <AllocationDonut slices={slices} total={totals?.total ?? 0} />
        </MotionPanel>

        <HistoryChart revision={historyRevision} compact />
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

      {snap && <AiInsightsPanel snap={snap} />}
    </>
  );
}
