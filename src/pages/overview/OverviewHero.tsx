import AnimatedNumber from '../../components/AnimatedNumber';
import { Masked, TotalsToggle } from '../../components/TotalsPrivacy';
import MoreMenu, { type MoreItem } from '../../components/wb/MoreMenu';
import { money } from '../../format';
import type { MonthFlow } from '../../selectors/cashflow';
import type { RangeId, TrendSeries } from '../../selectors/history';
import { toneClass } from '../../selectors/holdings';
import { dayKpi, overviewKpis, rangeKpi, structureSplit, type HeroKpi } from '../../selectors/overview';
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
  const kpis = overviewKpis(snap, month);

  return (
    <header className="ov-hero">
      <div className="ov-hero-main">
        <div className="ov-hero-top">
          <h1 className="wb-eyebrow">淨資產 · TWD</h1>
          <span className="ov-hero-tools">
            <TotalsToggle />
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
            <span title={split && split.segments.length > 2 ? '持股市值（台股＋美股＋加密貨幣）' : '台股市值'}>
              <Masked>{money(t.stockMarketValue)}</Masked>
            </span>
            <span title="現金（台幣計）">
              <Masked>{money(t.cashTwd)}</Masked>
            </span>
            {t.liabilities > 0 && (
              <span className="lia">
                負債 <Masked>−{money(t.liabilities)}</Masked>
              </span>
            )}
            <span className="tot">
              總資產 <Masked>{money(t.total)}</Masked>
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
