import Slider from '../../components/wb/RangeSlider';
import PageSummary from '../../components/wb/PageSummary';
import Switch from '../../components/wb/Switch';
import { Masked } from '../../components/TotalsPrivacy';
import { ratePct, signedPct, twdMoney, twdSigned } from '../../format';
import { RESERVE_MONTHS } from '../../selectors/wealthSim';
import type { Snapshot } from '../../types';
import { fixedExpense } from '../overview/useRebalanceMonitor';
import type { ScreenProps } from '../types';
import SimChart from './parts/SimChart';
import { useWealthSim } from './useWealthSim';

/** 投資 › 成長模擬 */
export default function SimulatePage(props: ScreenProps) {
  const { snap, ledgers } = props;
  if (!snap) return null;
  return (
    <div className="sim-page iv-sim">
      <WealthSimulationWidget
        snap={snap}
        fixedMonthlyExpense={fixedExpense({ snap, ledgers })}
        fixedLoaded={ledgers.recurringExpenses.data != null}
      />
    </div>
  );
}

interface WidgetProps {
  snap: Snapshot;
  /** 啟用中固定支出的每月合計（台幣） */
  fixedMonthlyExpense: number;
  /** 固定收支那本帳載入了沒；還沒時預備金只算負債月付，旁邊註明 */
  fixedLoaded: boolean;
}

/**
 * 互動式財富成長與定期定額模擬器（桌機）：上面是頁面摘要列（期末預估是這一頁的代表數字），
 * 下面曲線｜假設兩欄。狀態與計算在 `useWealthSim`。
 */
export function WealthSimulationWidget({ snap, fixedMonthlyExpense, fixedLoaded }: WidgetProps) {
  const {
    masked, defaults, knobs, set, params, result, names, lines, hidden, toggle,
    reserveLeft, relay, relayText, realNote, maxInvested, maxIdle, dirty, reset: resetAll,
  } = useWealthSim(snap, fixedMonthlyExpense);
  const reset = (
    <button type="button" className="pill" onClick={resetAll}>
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
    <section className="sim" aria-label="財富成長與定期定額模擬">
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

      <div className="sim-body">
        <div className="sim-main iv-sec" role="group" aria-label="成長曲線">
          <div className="iv-sec-head">
            <h2 className="iv-sec-title">成長曲線</h2>
            <span className="sim-meta num">
              {knobs.years} 年 · 年化 {knobs.annualReturnRate}%{realNote}
            </span>
          </div>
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
          <div className="iv-sec-head">
            <h2 className="iv-sec-title">假設</h2>
          </div>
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
