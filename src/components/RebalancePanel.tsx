import type { Rebalance, Totals } from '../types';
import { money, pct, signed } from '../format';

interface Props {
  rebalance: Rebalance;
  totals: Totals;
  feeDiscount: number;
  onEdit: () => void;
}

const ACTION_LABEL = {
  reduce: '減碼',
  add: '加碼',
  hold: '已達標',
} as const;

export default function RebalancePanel({ rebalance, totals, feeDiscount, onEdit }: Props) {
  if (!rebalance.enabled) {
    return (
      <section className="glass panel">
        <div className="panel-head">
          <h2>目標配置</h2>
          <span className="grow" />
          <button className="btn primary" onClick={onEdit}>
            設定目標
          </button>
        </div>
        <div className="empty">
          設定台股與現金的目標比例後，這裡會顯示偏離多少、以及要買賣多少才能回到目標。
        </div>
      </section>
    );
  }

  return (
    <section className="glass panel">
      <div className="panel-head">
        <h2>目標配置</h2>
        <span className="sub">
          目標 台股 {rebalance.targets.stock.toFixed(0)}% ／ 現金{' '}
          {rebalance.targets.cash.toFixed(0)}%
          {rebalance.balanced
            ? ` · 已在 ±${rebalance.band}% 容許範圍內`
            : ` · 容許偏離 ±${rebalance.band}%`}
        </span>
        <span className="grow" />
        <button className="btn" onClick={onEdit}>
          調整目標
        </button>
      </div>

      <div className="targets">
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

      <div className="target-foot">
        <div className="kv">
          <span>台股若現在全部賣出（手續費 {(feeDiscount * 10).toFixed(1)} 折 + 證交稅）</span>
          <span>
            實收 {money(totals.netProceeds)}　交易成本 {money(totals.sellCosts)}
          </span>
        </div>
        <div className="kv">
          <span>扣掉交易成本後的未實現損益</span>
          <span className={totals.netUnrealized > 0 ? 'up' : totals.netUnrealized < 0 ? 'down' : ''}>
            {signed(totals.netUnrealized)}　{pct(totals.netUnrealizedPct)}
          </span>
        </div>
      </div>
    </section>
  );
}
