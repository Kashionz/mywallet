import type { Rebalance } from '../types';
import { money, pct, signed } from '../format';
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

function IconPlus() {
  return (
    <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden>
      <path
        d="M6 2v8M2 6h8"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
      />
    </svg>
  );
}

function IconMinus() {
  return (
    <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden>
      <path
        d="M2.5 6h7"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
      />
    </svg>
  );
}

function IconCheck() {
  return (
    <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden>
      <path
        d="M2.5 6.2 5 8.7 9.5 3.5"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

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
        {rebalance.rows.map((r) => {
          const signedAmt =
            r.action === 'hold' ? 0 : r.action === 'add' ? r.amount : -r.amount;
          return (
            <div className={`target-row action-${r.action}`} key={r.key}>
              <div className="target-label">
                <span className="n">{r.label}</span>
                <span className="c">
                  現在 {r.currentPct.toFixed(1)}%
                  <span className="arrow">→</span>
                  目標 {r.targetPct.toFixed(0)}%
                </span>
              </div>

              <div
                className="target-bar"
                role="img"
                aria-label={`目前 ${r.currentPct}%，目標 ${r.targetPct}%`}
              >
                <span
                  className={`fill ${r.action}`}
                  style={{ width: `${Math.min(100, Math.max(0, r.currentPct))}%` }}
                />
                <span
                  className="mark"
                  style={{ left: `${Math.min(100, Math.max(0, r.targetPct))}%` }}
                  title={`目標 ${r.targetPct.toFixed(0)}%`}
                />
              </div>

              <div className="target-amounts">
                <span className="cur">{money(r.current)}</span>
                <span className="tgt">目標 {money(r.targetValue)}</span>
              </div>

              <div className={`target-action ${r.action}`}>
                {r.action === 'hold' ? (
                  <span className="action-badge hold">
                    <IconCheck />
                    {ACTION_LABEL.hold}
                  </span>
                ) : (
                  <>
                    <span className={`action-badge ${r.action}`}>
                      {r.action === 'add' ? <IconPlus /> : <IconMinus />}
                      {ACTION_LABEL[r.action]}
                    </span>
                    <span className="action-figures">
                      <span className="action-amt">{signed(signedAmt)}</span>
                      <span className={`action-drift ${r.action}`}>偏離 {pct(r.driftPct)}</span>
                    </span>
                  </>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </MotionPanel>
  );
}
