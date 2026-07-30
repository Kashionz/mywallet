import { useState } from 'react';
import type { Totals } from '../types';
import { money, pct, signed, trendClass } from '../format';
import { loadIncludeDividends, saveIncludeDividends } from '../prefs';

interface Props {
  t: Totals;
  showHistory: boolean;
  onToggleHistory: () => void;
}

export default function SummaryCards({ t, showHistory, onToggleHistory }: Props) {
  // 只影響這張卡的顯示基準，存這台電腦
  const [withDividends, setWithDividends] = useState(loadIncludeDividends);

  const toggle = () => {
    const next = !withDividends;
    setWithDividends(next);
    saveIncludeDividends(next);
  };

  const value = withDividends ? t.totalPl : t.unrealized;
  const ratio = withDividends ? t.totalPlPct : t.unrealizedPct;

  return (
    <div className="cards">
      <div className="card">
        <div className="k">
          總資產
          <button
            className="card-toggle"
            aria-pressed={showHistory}
            aria-expanded={showHistory}
            title={showHistory ? '收起淨值走勢' : '展開淨值走勢'}
            onClick={onToggleHistory}
          >
            走勢
          </button>
        </div>
        <div className="v">{money(t.total)}</div>
        <div className="s">台股 {money(t.stockMarketValue)} ／ 現金 {money(t.cashTwd)}</div>
      </div>

      <div className="card">
        <div className="k">
          {withDividends ? '含息報酬' : '未實現損益'}
          <button
            className="card-toggle"
            aria-pressed={withDividends}
            title={withDividends ? '切回不含息的未實現損益' : '切換為含已領股利的報酬'}
            onClick={toggle}
          >
            含息
          </button>
        </div>
        <div className={`v ${trendClass(value)}`}>{signed(value)}</div>
        <div className={`s ${trendClass(ratio)}`}>
          {pct(ratio)}
          {withDividends && <span className="muted"> · 股利 {money(t.dividends)}</span>}
        </div>
      </div>

      <div className="card">
        <div className="k">今日損益</div>
        <div className={`v ${trendClass(t.dayPl)}`}>{signed(t.dayPl)}</div>
        <div className={`s ${trendClass(t.dayPl)}`}>{pct(t.dayPlPct)}</div>
      </div>

      <div className="card">
        <div className="k">投入成本</div>
        <div className="v">{money(t.stockCostValue)}</div>
        <div className="s">
          持股比重 {t.total > 0 ? ((t.stockMarketValue / t.total) * 100).toFixed(1) : '0.0'}%
        </div>
      </div>
    </div>
  );
}
