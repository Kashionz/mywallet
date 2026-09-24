import { RebalanceList, TargetBar } from '../../components/wb/TargetsSplit';
import { cashDestination, currentLabels, goalText } from '../../selectors/rebalance';
import type { PageProps } from '../types';

/**
 * 手機 投資 › 目標：上卡兩條目標條（只有偏離那一行），下卡再平衡建議
 * （每檔股數 ＋ 合計）。調整目標、再平衡試算在 hero 的 ⋯。
 */
export default function MobileTargets({ snap, canEdit, open }: PageProps) {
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
    <div className="m-stack">
      <section className="m-card iv-mg" aria-label="目標配置">
        <div className="iv-mg-title">
          目標配置 <span className="num">{goalText(r)}</span>
        </div>
        {r.rows.map((row) => (
          <TargetBar
            key={row.key}
            row={row}
            current={currentLabels(r.rows)[row.key]}
            cashTo={cashDestination(r.rows)}
            size="sm"
          />
        ))}
      </section>
      <section className="m-card iv-m iv-mrb" aria-label="再平衡建議">
        <div className="m-card-title">
          <span>再平衡建議</span>
        </div>
        <RebalanceList rebalance={r} size="sm" />
      </section>
    </div>
  );
}
