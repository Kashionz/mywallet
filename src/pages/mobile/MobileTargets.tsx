import { saveTargets } from '../invest/actions';
import TargetsBoard from '../invest/parts/TargetsBoard';
import type { PageProps } from '../types';

/**
 * 手機 投資 › 目標：跟桌機同一份 `TargetsBoard`（上卡每一類的現在 vs 目標，目標
 * 直接用 −／＋ 調；下卡逐檔的再平衡建議）。常用比例與關閉建議在 hero ⋯ 的
 * 「調整目標」視窗。
 */
export default function MobileTargets({ snap, canEdit, open, apply, handleConflict }: PageProps) {
  if (!snap) return null;
  const r = snap.rebalance;

  if (!r.enabled) {
    return (
      <div className="m-stack">
        <section className="m-card">
          <div className="wb-empty">
            還沒有設定目標配置。
            {canEdit ? (
              <button type="button" className="pill primary" onClick={() => open({ kind: 'targets' })}>
                設定目標
              </button>
            ) : (
              '請在桌面版 App 設定。'
            )}
          </div>
        </section>
      </div>
    );
  }

  return (
    <TargetsBoard
      mobile
      rebalance={r}
      onSave={canEdit ? saveTargets({ snap, apply, handleConflict }) : undefined}
      onSimulate={() => open({ kind: 'rebalanceSim' })}
    />
  );
}
