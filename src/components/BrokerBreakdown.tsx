import type { StockRow } from '../types';
import { money } from '../format';
import { useBrokerInfo } from '../brokers';
import MotionPanel from './MotionPanel';

/**
 * 券商分佈。持股頁用，回答「股票分別壓在哪幾家券商」。
 *
 * 刻意不用 snapshot 的 brokerAllocation —— 那份是給總覽圓環的全資產視角，
 * 連現金帳戶都算進去，放在持股頁會變成券商與銀行混在一起。這裡直接從
 * lot 依市價重算，百分比才是「佔股票市值」而不是「佔總資產」。
 */

interface Props {
  rows: StockRow[];
  /** 省略代表這個後端不能操作券商（瀏覽器版），不顯示同步入口 */
  onSync?: () => void;
}

export default function BrokerBreakdown({ rows, onSync }: Props) {
  const info = useBrokerInfo();

  const byBroker = new Map<string, number>();
  for (const r of rows) {
    for (const l of r.lots) {
      const key = (l.broker ?? '').trim();
      byBroker.set(key, (byBroker.get(key) ?? 0) + l.shares * r.price);
    }
  }

  const total = [...byBroker.values()].reduce((a, v) => a + v, 0);
  const slices = [...byBroker.entries()]
    .filter(([, value]) => value > 0)
    .map(([code, value]) => ({
      code,
      value,
      percent: total > 0 ? (value / total) * 100 : 0,
      ...info(code),
    }))
    .sort((a, b) => b.value - a.value);

  const untagged = slices.find((s) => s.code === '');

  return (
    <MotionPanel index={1}>
      <div className="panel-head">
        <h2>券商分佈</h2>
        <span className="sub">{slices.length} 家 · 佔股票市值</span>
        <span className="grow" />
        {onSync && (
          <button className="btn" onClick={onSync}>
            ⇅ 同步
          </button>
        )}
      </div>

      {slices.length === 0 ? (
        <div className="empty">還沒有持股。</div>
      ) : (
        <>
          <div className="brief">
            {slices.map((s) => (
              <div className="brief-row broker" key={s.code || 'none'}>
                <div className="brief-name">
                  <span className="n">
                    {s.label}
                    {s.code !== '' && !s.hasApi && <span className="tag">手動</span>}
                  </span>
                </div>

                <div className="brief-bar" aria-hidden="true">
                  <span style={{ width: `${Math.min(100, s.percent)}%` }} />
                </div>

                <div className="brief-value">
                  <span className="v">{money(s.value)}</span>
                  <span className="p">{s.percent.toFixed(1)}%</span>
                </div>
              </div>
            ))}
          </div>

          {untagged && (
            <div className="notice info" style={{ marginTop: 12, marginBottom: 0 }}>
              有 {money(untagged.value)} 未標記券商，這部分不會參與同步。
            </div>
          )}
        </>
      )}
    </MotionPanel>
  );
}
