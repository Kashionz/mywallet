import AnimatedNumber from '../../components/AnimatedNumber';
import { HoldingMasked, Masked } from '../../components/TotalsPrivacy';
import MoreMenu, { type MoreItem } from '../../components/wb/MoreMenu';
import { twdMoney } from '../../format';
import type { MonthFlow } from '../../selectors/cashflow';
import type { RangeId, TrendSeries } from '../../selectors/history';
import { toneClass } from '../../selectors/holdings';
import { dayKpi, overviewKpis, rangeKpi, structureSplit, type HeroKpi } from '../../selectors/overview';
import { TARGET_COLORS, TARGET_LABELS } from '../../selectors/rebalance';
import { useHoldingAmountsHidden } from '../../privacy';
import type { Snapshot } from '../../types';
import StructureBar from './parts/StructureBar';

interface Props {
  snap: Snapshot;
  /** 本月收支；四本帳任一本還沒回來 → null（淨流入顯示「—」） */
  month: MonthFlow | null;
  /** 走勢圖目前那一段（hero 的第二個 KPI 跟著它的區間） */
  series: TrendSeries | null;
  seriesRange: RangeId;
  /** 設計稿沒畫、但總覽需要的既有入口（記一筆還款、調整目標…） */
  menu: readonly MoreItem[];
}

function Kpi({ k, name }: { k: HeroKpi; name: string }) {
  return (
    <div className="ov-hkpi" title={k.title} data-kpi={name}>
      <span className={`v num${toneClass(k.tone)}`}>{k.value}</span>
      <span className="c">
        {k.label}
        {k.pct && (
          <>
            {' '}
            <span className="num">{k.pct}</span>
          </>
        )}
      </span>
    </div>
  );
}

/**
 * 總覽每個子分頁共用的 hero（設計稿畫面 1 第一段）：左邊是淨資產主數字、
 * 今日與區間變化、資產結構條與一行數字；右邊是五列 KPI 卡。
 */
export default function OverviewHero({ snap, month, series, seriesRange, menu }: Props) {
  const t = snap.totals;
  const split = structureSplit(t);
  const kpis = overviewKpis(snap, month, useHoldingAmountsHidden());
  // 總資產是 0 時沒有 split，圖例照舊列台股／現金（都是 0、不寫比例）
  const legend = split?.segments ?? [
    { key: 'stock' as const, label: TARGET_LABELS.stock, value: t.stockMarketValue, text: '' },
    { key: 'cash' as const, label: TARGET_LABELS.cash, value: t.cashTwd, text: '' },
  ];

  return (
    <header className="ov-hero">
      <div className="ov-hero-main">
        <div className="ov-hero-top">
          <h1 className="wb-eyebrow">淨資產 · TWD</h1>
          <span className="ov-hero-tools">
            <MoreMenu items={menu} />
          </span>
        </div>
        <div className="ov-hero-row">
          <div className="ov-big num" title={t.liabilities > 0 ? '總資產 − 負債' : undefined}>
            <Masked>
              <AnimatedNumber value={t.netWorth} />
            </Masked>
          </div>
          <Kpi k={dayKpi(snap)} name="day" />
          <Kpi k={rangeKpi(series, seriesRange)} name="range" />
        </div>
        <div className="ov-hero-struct">
          <StructureBar split={split} size="lg" />
          <div className="ov-hero-nums num">
            {/* 圖例：條內窄段寫不下名稱，靠這排（同色點）認出是哪一類 */}
            <span className="leg">
              {legend.map((s) => (
                <span key={s.key} className="li" data-seg={s.key}>
                  <i className="sw" style={{ background: TARGET_COLORS[s.key] }} aria-hidden="true" />
                  <span className="k">{s.label}</span>
                  {s.text && <span className="p">{s.text}</span>}
                  {/* 現金以外的類別就是持股市值：「持股只看 %」時一起遮 */}
                  {s.key === 'cash' ? (
                    <Masked>{twdMoney(s.value)}</Masked>
                  ) : (
                    <HoldingMasked>
                      <Masked>{twdMoney(s.value)}</Masked>
                    </HoldingMasked>
                  )}
                </span>
              ))}
            </span>
            <span className="rest">
              {t.liabilities > 0 && (
                <span className="lia">
                  負債 <Masked>−{twdMoney(t.liabilities)}</Masked>
                </span>
              )}
              <span className="tot">
                總資產 <Masked>{twdMoney(t.total)}</Masked>
              </span>
            </span>
          </div>
        </div>
      </div>

      <dl className="wb-card ov-kpis">
        {kpis.map((k) => (
          <div key={k.key} className="ov-kpi" title={k.title} data-kpi={k.key}>
            <dt>{k.label}</dt>
            <dd className={`num${toneClass(k.tone)}`}>{k.value}</dd>
          </div>
        ))}
      </dl>
    </header>
  );
}
