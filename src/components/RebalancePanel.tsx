import type { Rebalance } from '../types';
import { money, pct } from '../format';
import MotionPanel from './MotionPanel';

interface Props {
  rebalance: Rebalance;
  /** 省略代表唯讀（瀏覽器版），不顯示調整目標的入口 */
  onEdit?: () => void;
  /** 總覽的半寬格子用：每列改成堆疊排版，橫排會擠不下 */
  compact?: boolean;
}

const ACTION_LABEL = {
  reduce: '減碼',
  add: '加碼',
  hold: '已達標',
} as const;

export default function RebalancePanel({ rebalance, onEdit, compact = false }: Props) {
  if (!rebalance.enabled) {
    return (
      <MotionPanel index={3}>
        <div className="panel-head">
          <h2>目標配置</h2>
          <span className="grow" />
          {onEdit && (
            <button className="btn primary" onClick={onEdit}>
              設定目標
            </button>
          )}
        </div>
        <div className="empty">
          {onEdit
            ? '設定目標比例後，這裡會顯示偏離與需買賣的金額。'
            : '尚未設定目標比例。請在桌面版 App 設定。'}
        </div>
      </MotionPanel>
    );
  }

  return (
    <MotionPanel index={3}>
      <div className="panel-head">
        <h2>目標配置</h2>
        <span className="sub">
          目標 {rebalance.targets.stock.toFixed(0)} / {rebalance.targets.cash.toFixed(0)}
          {rebalance.balanced && ' · 已達標'}
        </span>
        <span className="grow" />
        {onEdit && (
          <button className="btn" onClick={onEdit}>
            調整目標
          </button>
        )}
      </div>

      <div className={`targets${compact ? ' compact' : ''}`}>
        {rebalance.rows.map((r) => (
          <div className="target-row" key={r.key}>
            <div className="target-label">
              <span className="n">{r.label}</span>
              <span className="c">
                {r.currentPct.toFixed(1)}% → {r.targetPct.toFixed(0)}%
              </span>
            </div>

            <div className="target-bar" role="img" aria-label={`目前 ${r.currentPct}%，目標 ${r.targetPct}%`}>
              <span
                className={`fill ${r.action}`}
                style={{ width: `${Math.min(100, r.currentPct)}%` }}
              />
              <span className="mark" style={{ left: `${Math.min(100, r.targetPct)}%` }} />
            </div>

            <div className="target-amounts">
              <span className="cur">{money(r.current)}</span>
              <span className="tgt">目標 {money(r.targetValue)}</span>
            </div>

            <div className={`target-action ${r.action}`}>
              {r.action === 'hold' ? (
                <span className="tag">{ACTION_LABEL.hold}</span>
              ) : (
                <>
                  <span className="tag">{ACTION_LABEL[r.action]}</span>
                  <span className="amt">{money(r.amount)}</span>
                </>
              )}
              <span className="drift">{pct(r.driftPct)}</span>
            </div>
          </div>
        ))}
      </div>

    </MotionPanel>
  );
}
