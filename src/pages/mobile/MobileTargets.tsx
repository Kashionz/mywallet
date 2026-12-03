import { saveTargets } from '../invest/actions';
import TargetsBoard from '../invest/parts/TargetsBoard';
import AllocationWidget from '../overview/AllocationWidget';
import RebalancingMonitor, { fixedExpense } from '../overview/RebalancingMonitor';
import type { Ledgers, PageProps } from '../types';

interface Props extends PageProps {
  /** 再平衡監控的預備金底線要用固定支出；沒給（測試）就當還沒載入 */
  ledgers?: Ledgers;
}

/**
 * 手機 投資 › 配置：跟桌機同一份內容、同樣的順序，單欄往下捲。
 *
 * 1. 目標配置（`TargetsBoard`）：每一類的現在 vs 目標，目標直接用 −／＋ 調；逐檔的再平衡建議；
 * 2. 資產配置分析；
 * 3. 再平衡監控。
 *
 * 常用比例與關閉建議在 hero ⋯ 的「調整目標」視窗；再平衡試算在 ⋯ 與建議的標題列。
 */
export default function MobileTargets({ ledgers, ...props }: Props) {
  const { snap, canEdit, open, apply, handleConflict } = props;
  if (!snap) return null;
  const r = snap.rebalance;

  return (
    <div className="m-stack iv-mstack">
      {r.enabled ? (
        <TargetsBoard
          mobile
          rebalance={r}
          onSave={canEdit ? saveTargets({ snap, apply, handleConflict }) : undefined}
          onSimulate={() => open({ kind: 'rebalanceSim' })}
        />
      ) : (
        <section className="iv-sec iv-tg-empty" aria-label="目標配置">
          <div className="iv-sec-head">
            <h2 className="iv-sec-title">目標配置</h2>
          </div>
          <div className="iv-empty">
            <p>還沒有設定目標配置。</p>
            {canEdit ? (
              <button type="button" className="pill primary" onClick={() => open({ kind: 'targets' })}>
                設定目標
              </button>
            ) : (
              <p>請在桌面版 App 設定。</p>
            )}
          </div>
        </section>
      )}
      <AllocationWidget snap={snap} mobile />
      <RebalancingMonitor
        snap={snap}
        mobile
        fixedMonthlyExpense={ledgers ? fixedExpense({ snap, ledgers }) : 0}
        fixedLoaded={ledgers ? ledgers.recurringExpenses.data !== null : false}
      />
    </div>
  );
}
