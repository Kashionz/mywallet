import AnimatedNumber from '../../components/AnimatedNumber';
import MoreMenu, { type MoreItem } from '../../components/wb/MoreMenu';
import { money } from '../../format';
import type { MonthFlow } from '../../selectors/cashflow';
import type { RangeId, TrendSeries } from '../../selectors/history';
import { dayKpi, overviewKpis, rangeKpi, structureSplit, type HeroKpi, type OvTone } from '../../selectors/overview';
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

const toneClass = (t: OvTone) => (t === 'flat' ? '' : ` ${t}`);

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
          <div className="wb-eyebrow">淨資產 · TWD</div>
          <MoreMenu items={menu} />
        </div>
        <div className="ov-hero-row">
          <div className="ov-big num" title={t.liabilities > 0 ? '總資產 − 負債' : undefined}>
            <AnimatedNumber value={t.netWorth} />
          </div>
          <Kpi k={dayKpi(snap)} name="day" />
          <Kpi k={rangeKpi(series, seriesRange)} name="range" />
        </div>
        <div className="ov-hero-struct">
          <StructureBar split={split} size="lg" />
          <div className="ov-hero-nums num">
            <span title="台股市值">{money(t.stockMarketValue)}</span>
            <span title="現金（台幣計）">{money(t.cashTwd)}</span>
            {t.liabilities > 0 && <span className="lia">負債 −{money(t.liabilities)}</span>}
            <span className="tot">總資產 {money(t.total)}</span>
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
