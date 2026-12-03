import { useMemo, useState, type ReactNode } from 'react';
import Slider from '../../components/wb/RangeSlider';
import PageSummary from '../../components/wb/PageSummary';
import Switch from '../../components/wb/Switch';
import { Masked } from '../../components/TotalsPrivacy';
import { ratePct, signedPct, twdMoney, twdSigned } from '../../format';
import { useTotalsHidden } from '../../privacy';
import { isoMonth } from '../../selectors/dates';
import { monthlyFixed } from '../../selectors/recurring';
import { RESERVE_MONTHS, runWealthSimulation, simDefaults, simLineNames, type SimParams } from '../../selectors/wealthSim';
import type { Snapshot } from '../../types';
import type { ScreenProps } from '../types';
import SimChart, { type SimLine, type SimLineKey } from './parts/SimChart';

/** 投資 › 成長模擬（手機：投資第 5 個分段「模擬」） */
export default function SimulatePage(props: ScreenProps) {
  const { snap, ledgers, isMobile } = props;
  if (!snap) return null;
  const rules = ledgers.recurringExpenses.data;
  return (
    <div className={isMobile ? 'm-stack sim-page' : 'sim-page iv-sim'}>
      <WealthSimulationWidget
        mobile={isMobile}
        snap={snap}
        fixedMonthlyExpense={
          rules ? monthlyFixed({ incomes: null, recurringExpenses: rules }, snap.fx.rates, isoMonth(new Date())).expense : 0
        }
        fixedLoaded={rules != null}
      />
    </div>
  );
}

/** 滑桿與開關可調的值；沒動過的欄位跟著錢包現況（`simDefaults`）走 */
interface Knobs {
  existingInvested: number;
  idleCash: number;
  monthlyContribution: number;
  vtSharePercent: number;
  annualReturnRate: number;
  years: number;
  loanRelay: boolean;
  inflation: boolean;
  inflationRate: number;
}

const FIXED_DEFAULTS = {
  monthlyContribution: 12_000,
  vtSharePercent: 60,
  annualReturnRate: 8,
  years: 10,
  loanRelay: false,
  inflation: false,
  inflationRate: 2.5,
} as const;

interface WidgetProps {
  snap: Snapshot;
  /** 啟用中固定支出的每月合計（台幣） */
  fixedMonthlyExpense: number;
  /** 固定收支那本帳載入了沒；還沒時預備金只算負債月付，旁邊註明 */
  fixedLoaded: boolean;
  /**
   * 手機：標題列 ＋ 2×2 的數字格、捲動時黏在上面的期末預估、曲線、滑桿，單欄。
   * 桌機：上面是頁面摘要列（期末預估是這一頁的代表數字），下面曲線｜假設兩欄。
   */
  mobile?: boolean;
}

/**
 * 互動式財富成長與定期定額模擬器。
 *
 * 預設值從錢包現況帶入（已投資市值、台幣現金扣緊急預備金後的閒置資金、學貸月付與期數），
 * 使用者動過的滑桿記在 `overrides`，沒動的繼續跟著資料走 —— 固定收支那本帳晚一點才
 * 回來時，閒置資金的預設會自己更新，不會卡在 0。「重設」清掉全部 overrides。
 */
export function WealthSimulationWidget({ snap, fixedMonthlyExpense, fixedLoaded, mobile = false }: WidgetProps) {
  const masked = useTotalsHidden();
  const defaults = useMemo(() => simDefaults(snap, fixedMonthlyExpense), [snap, fixedMonthlyExpense]);
  const [overrides, setOverrides] = useState<Partial<Knobs>>({});
  const [hidden, setHidden] = useState<ReadonlySet<SimLineKey>>(new Set());

  const knobs: Knobs = {
    existingInvested: Math.round(defaults.existingInvested),
    idleCash: defaults.idleCash,
    ...FIXED_DEFAULTS,
    ...overrides,
  };
  const set = <K extends keyof Knobs>(key: K) => (value: Knobs[K]) => setOverrides((o) => ({ ...o, [key]: value }));

  const params: SimParams = useMemo(() => {
    // 已投資市值滑桿：照目前台股／美股／其他的比例縮放；本來是 0 就依 VT 比例分
    const cur = defaults.existingInvested;
    const k = cur > 0 ? knobs.existingInvested / cur : 0;
    const vtW = knobs.vtSharePercent / 100;
    return {
      existingTw: cur > 0 ? defaults.existingTw * k : knobs.existingInvested * (1 - vtW),
      existingUs: cur > 0 ? defaults.existingUs * k : knobs.existingInvested * vtW,
      existingOther: cur > 0 ? defaults.existingOther * k : 0,
      idleCash: Math.min(knobs.idleCash, defaults.twdCash),
      monthlyContribution: knobs.monthlyContribution,
      vtSharePercent: knobs.vtSharePercent,
      annualReturnRate: knobs.annualReturnRate,
      years: knobs.years,
      loanRelay: knobs.loanRelay,
      loans: defaults.loans,
      inflation: knobs.inflation,
      inflationRate: knobs.inflationRate,
    };
    // knobs 每次 render 是新物件；用內容判斷有沒有變
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [defaults, JSON.stringify(knobs)]);

  const result = useMemo(() => runWealthSimulation(params), [params]);
  const names = useMemo(() => simLineNames(snap), [snap]);

  const lines: SimLine[] = [
    { key: 'reallocatedTotal', label: '重整配置總市值', color: 'var(--accent)', bold: true },
    { key: 'statusQuoTotal', label: '維持現狀（閒置放活存）', color: 'var(--chart-7)' },
    { key: 'vtPosition', label: `全球核心 ${names.us}`, color: 'var(--chart-3)' },
    { key: 'twPosition', label: `台股 ${names.tw}`, color: 'var(--chart-5)' },
    { key: 'totalPrincipal', label: '累積投入本金', color: 'var(--ink-3)', dashed: true },
  ];
  const toggle = (key: SimLineKey) =>
    setHidden((cur) => {
      const next = new Set(cur);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });

  const reserveLeft = defaults.twdCash - params.idleCash;
  const relay = defaults.loans;
  const relayText =
    relay.length === 0
      ? '沒有填剩餘期數與月付的貸款'
      : relay.map((l) => `第 ${l.remainingMonths + 1} 個月起 +${twdMoney(l.monthlyPayment)}`).join('；');
  const realNote = knobs.inflation ? '（今日購買力）' : '';
  const maxInvested = Math.max(100_000, Math.ceil((defaults.existingInvested * 2) / 100_000) * 100_000);
  const maxIdle = Math.max(0, Math.floor(defaults.twdCash / 1000) * 1000);

  const dirty = Object.keys(overrides).length > 0;
  const reset = (
    <button type="button" className={mobile ? 'sim-reset' : 'pill'} onClick={() => setOverrides({})}>
      重設為現況
    </button>
  );
  const legend = (
    <ul className="sim-legend" aria-label="曲線">
      {lines.map((l) => (
        <li key={l.key}>
          <button type="button" aria-pressed={!hidden.has(l.key)} onClick={() => toggle(l.key)}>
            <i className={l.dashed ? 'dashed' : undefined} style={{ borderColor: l.color, background: l.dashed ? undefined : l.color }} aria-hidden="true" />
            {l.label}
          </button>
        </li>
      ))}
    </ul>
  );

  return (
    <section className={`sim${mobile ? ' is-mobile' : ''}`} aria-label="財富成長與定期定額模擬">
      {mobile ? (
        <>
          <div className="iv-sec-head sim-head">
            <h2 className="iv-sec-title">財富成長模擬</h2>
            <span className="sim-meta num">
              {knobs.years} 年 · 年化 {knobs.annualReturnRate}%{realNote}
            </span>
            {dirty && reset}
          </div>
          <div className="sim-kpis">
            <Kpi label={`期末預估總市值${realNote}`}>
              <b className="num">
                <Masked>{twdMoney(result.final.reallocatedTotal)}</Masked>
              </b>
              <small className="num">總報酬 {fmtPct(result.totalReturnPct)}</small>
            </Kpi>
            <Kpi label="累積投入本金">
              <b className="num">
                <Masked>{twdMoney(result.final.totalPrincipal)}</Masked>
              </b>
              <small className="num">
                複利淨獲利 <Masked>{twdSigned(result.netGain)}</Masked>
              </small>
            </Kpi>
            <Kpi label="較維持現狀多創造">
              <b className="num">
                <Masked>{twdSigned(result.advantage)}</Masked>
              </b>
              <small>閒置資金投入 vs 放 0.8% 活存</small>
            </Kpi>
            <Kpi label="複利黃金交叉年">
              <b className="num">{result.goldenCrossYear ? `第 ${result.goldenCrossYear} 年` : '期間內未出現'}</b>
              <small>年度投資增值 &gt; 年度新增本金</small>
            </Kpi>
          </div>
        </>
      ) : (
        <PageSummary
          maskValue
          label={`${knobs.years} 年後預估總市值${realNote}`}
          value={twdMoney(result.final.reallocatedTotal)}
          valueTitle={`年化 ${knobs.annualReturnRate}% 按月複利，每月月底投入`}
          stats={[
            {
              key: 'principal',
              caption: '累積投入本金',
              value: <Masked>{twdMoney(result.final.totalPrincipal)}</Masked>,
            },
            {
              key: 'gain',
              caption: (
                <>
                  複利淨獲利 <span className="num">{fmtPct(result.totalReturnPct)}</span>
                </>
              ),
              value: <Masked>{twdSigned(result.netGain)}</Masked>,
            },
            {
              key: 'advantage',
              caption: '較維持現狀多創造',
              value: <Masked>{twdSigned(result.advantage)}</Masked>,
              title: '閒置資金投入 vs 放 0.8% 活存',
            },
            {
              key: 'cross',
              caption: '複利黃金交叉',
              value: result.goldenCrossYear ? `第 ${result.goldenCrossYear} 年` : '未出現',
              title: '年度投資增值 > 年度新增本金的第一年',
            },
          ]}
          actions={dirty ? reset : undefined}
        />
      )}

      <div className="sim-body">
        <div className="sim-main iv-sec" role="group" aria-label="成長曲線">
          {!mobile && (
            <div className="iv-sec-head">
              <h2 className="iv-sec-title">成長曲線</h2>
              <span className="sim-meta num">
                {knobs.years} 年 · 年化 {knobs.annualReturnRate}%{realNote}
              </span>
            </div>
          )}
          {legend}
          <SimChart points={result.points} lines={lines} hidden={hidden} masked={masked} />
        </div>

        <div className="sim-sticky-bar" aria-live="polite">
          <span className="k">{knobs.years} 年期末預估{realNote}</span>
          <span className="v num">
            <Masked>{twdMoney(result.final.reallocatedTotal)}</Masked>
            <small>{signedPct(result.totalReturnPct, 1)}</small>
          </span>
        </div>

        <div className="sim-controls iv-sec" role="group" aria-label="假設">
          {!mobile && (
            <div className="iv-sec-head">
              <h2 className="iv-sec-title">假設</h2>
            </div>
          )}
          <Slider
            label="已投資部位市值"
            value={knobs.existingInvested}
            min={0}
            max={maxInvested}
            step={10_000}
            onChange={set('existingInvested')}
            display={<Masked>{twdMoney(knobs.existingInvested)}</Masked>}
          />
          <Slider
            label="閒置資金投入"
            value={Math.min(knobs.idleCash, maxIdle)}
            min={0}
            max={maxIdle}
            step={1000}
            disabled={maxIdle === 0}
            onChange={set('idleCash')}
            display={<Masked>{twdMoney(params.idleCash)}</Masked>}
            hint={
              <>
                轉出後台幣現金剩 <Masked>{twdMoney(reserveLeft)}</Masked>
                {reserveLeft < defaults.reserve ? (
                  <span className="sim-warn">
                    {' '}
                    · 低於 {RESERVE_MONTHS} 個月預備金 <Masked>{twdMoney(defaults.reserve)}</Masked>
                  </span>
                ) : (
                  <>
                    {' '}
                    · 預備金 {RESERVE_MONTHS} 個月 <Masked>{twdMoney(defaults.reserve)}</Masked>
                  </>
                )}
                {!fixedLoaded && '（固定支出載入中）'}
              </>
            }
          />
          <Slider
            label="每月定期定額"
            value={knobs.monthlyContribution}
            min={0}
            max={100_000}
            step={1000}
            onChange={set('monthlyContribution')}
            display={twdMoney(knobs.monthlyContribution)}
          />
          <Slider
            label={`${names.us}／台股分配`}
            value={knobs.vtSharePercent}
            min={0}
            max={100}
            step={5}
            onChange={set('vtSharePercent')}
            display={`${knobs.vtSharePercent}% / ${100 - knobs.vtSharePercent}%`}
          />
          <Slider
            label="預期年化報酬率"
            value={knobs.annualReturnRate}
            min={0}
            max={15}
            step={0.5}
            onChange={set('annualReturnRate')}
            display={ratePct(knobs.annualReturnRate, 1)}
          />
          <Slider
            label="模擬年數"
            value={knobs.years}
            min={1}
            max={30}
            step={1}
            onChange={set('years')}
            display={`${knobs.years} 年`}
          />

          <div className="sim-toggle">
            <div className="sim-toggle-k">
              <span>貸款結清現金流接力</span>
              <small>{relayText}</small>
            </div>
            <Switch
              checked={knobs.loanRelay}
              label="貸款結清現金流接力"
              onText="開"
              offText="關"
              disabled={relay.length === 0}
              onChange={set('loanRelay')}
            />
          </div>
          <div className="sim-toggle">
            <div className="sim-toggle-k">
              <span>扣除通膨（實質購買力）</span>
              <small>整條曲線換算成今天的錢</small>
            </div>
            <Switch checked={knobs.inflation} label="扣除通膨" onText="開" offText="關" onChange={set('inflation')} />
          </div>
          {knobs.inflation && (
            <Slider
              label="通膨率"
              value={knobs.inflationRate}
              min={0}
              max={6}
              step={0.1}
              onChange={set('inflationRate')}
              display={ratePct(knobs.inflationRate, 1)}
            />
          )}
        </div>
      </div>
      <p className="sim-foot">
        按月複利：月報酬 = (1 + 年化)^(1/12) − 1；每月月底投入。僅供試算，不代表未來報酬。
      </p>
    </section>
  );
}

const fmtPct = (n: number) => signedPct(n, 1);

function Kpi({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="sim-kpi">
      <span className="sim-kpi-k">{label}</span>
      {children}
    </div>
  );
}
