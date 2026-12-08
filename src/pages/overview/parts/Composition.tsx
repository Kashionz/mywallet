import { HoldingMasked, Masked } from '../../../components/TotalsPrivacy';
import { twdMoney } from '../../../format';
import { structureSplit } from '../../../selectors/overview';
import { TARGET_COLORS, TARGET_LABELS } from '../../../selectors/rebalance';
import type { Snapshot } from '../../../types';
import { segmentStyle } from '../../../components/wb/barFill';

/**
 * 資產組成：一條 8px 細條（台股、海外股、加密貨幣有才出現、現金）＋ 下方圖例
 * （比例、金額）。比例是佔**總資產**；負債不是資產的一塊，寫在標題列右邊。
 * 條內不寫字 —— 名稱與比例以圖例為準（窄段寫不下，寫半截反而讓人猜）。
 */
export default function Composition({ snap }: { snap: Snapshot }) {
  const t = snap.totals;
  const split = structureSplit(t);
  // 總資產是 0 時沒有 split，圖例照舊列台股／現金（都是 0、不寫比例）
  const legend = split?.segments ?? [
    { key: 'stock' as const, label: TARGET_LABELS.stock, value: t.stockMarketValue, ratio: 0, text: '' },
    { key: 'cash' as const, label: TARGET_LABELS.cash, value: t.cashTwd, ratio: 0, text: '' },
  ];
  const segs = legend.filter((s) => s.ratio > 0);
  const label = split ? split.segments.map((s) => `${s.label} ${s.text}`).join('、') : '還沒有資產';

  return (
    <section className="oh-comp" aria-label="資產組成">
      <div className="oh-sec-head">
        <h2 className="oh-h">資產組成</h2>
        <span className="oh-comp-side num">
          {t.liabilities > 0 && (
            <span className="lia">
              負債 <b><Masked>−{twdMoney(t.liabilities)}</Masked></b>
            </span>
          )}
          <span className="tot">
            總資產 <b><Masked>{twdMoney(t.total)}</Masked></b>
          </span>
        </span>
      </div>
      <div className="oh-bar fx-segs" role="img" aria-label={`資產組成：${label}`}>
        {segs.map((s, i) => (
          <i
            key={s.key}
            data-seg={s.key}
            style={segmentStyle(
              segs.map((x) => x.ratio * 100),
              i,
              { gapPx: 2, minPx: 2 },
              { background: TARGET_COLORS[s.key] },
            )}
          />
        ))}
      </div>
      <ul className="oh-legend num">
        {legend.map((s) => (
          <li key={s.key} data-seg={s.key}>
            <i className="sw" style={{ background: TARGET_COLORS[s.key] }} aria-hidden="true" />
            <span className="k">{s.label}</span>
            {s.text && <b className="p">{s.text}</b>}
            <span className="v">
              {/* 現金以外的類別就是持股市值：「持股只看 %」時一起遮 */}
              {s.key === 'cash' ? (
                <Masked>{twdMoney(s.value)}</Masked>
              ) : (
                <HoldingMasked>
                  <Masked>{twdMoney(s.value)}</Masked>
                </HoldingMasked>
              )}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}
