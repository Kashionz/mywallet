import { useMemo, useState } from 'react';
import { NumberInput } from '../../components/form';
import Badge from '../../components/wb/Badge';
import RangeSlider from '../../components/wb/RangeSlider';
import { qtyLabel, ratioPct, twdMoney } from '../../format';
import {
  DEFAULT_MONITOR,
  RISK_KEYS,
  capAlerts,
  categoryDrift,
  idleDeploy,
  seedTargets,
  targetsSum,
  type CapAlert,
  type MonitorConfig,
  type RiskKey,
} from '../../selectors/rebalanceMonitor';
import { ALLOC_LABELS } from '../../selectors/allocation';
import { isoMonth } from '../../selectors/dates';
import { monthlyFixed } from '../../selectors/recurring';
import { simDefaults } from '../../selectors/wealthSim';
import { useMonitorConfig } from '../../state/rebalanceMonitor';
import type { Snapshot } from '../../types';
import type { ScreenProps } from '../types';

interface Props {
  snap: Snapshot;
  /** 啟用中固定支出的每月合計：底線「自動」= 6 個月（固定支出 ＋ 負債月付） */
  fixedMonthlyExpense: number;
  mobile?: boolean;
}

/** 啟用中固定支出的每月合計（固定收支那本帳還沒載入 → 0，底線只算負債月付） */
export function fixedExpense({ snap, ledgers }: Pick<ScreenProps, 'snap' | 'ledgers'>): number {
  const rules = ledgers.recurringExpenses.data;
  return rules && snap ? monthlyFixed({ incomes: null, recurringExpenses: rules }, snap.fx.rates, isoMonth(new Date())).expense : 0;
}

const pp = (n: number) => `${n > 0 ? '+' : n < 0 ? '−' : ''}${Math.abs(n).toFixed(1)}pp`;
const pctText = (n: number) => `${+n.toFixed(2)}%`;

/**
 * 目標配置與動態再平衡監控（總覽 › 資產配置，接在配置分析器下面）。
 *
 * 三塊：單一標的超過警戒上限的停利建議（最醒目，放最上面）→ 類別偏離 → 閒置資金
 * 分 N 個月投入。設定（底線、類別目標、警戒）存這台電腦，按「監控設定」就地展開編輯
 * 不套「隱藏總資產」（跟配置分析器一樣）。
 * （不叫「設定目標」：同一頁的目標偏離卡已經有一顆，那是後端的目標配置）。
 */
export default function RebalancingMonitor({ snap, fixedMonthlyExpense, mobile = false }: Props) {
  const [saved, save] = useMonitorConfig();
  const [editing, setEditing] = useState(false);
  const autoFloor = useMemo(
    () => Math.round(simDefaults(snap, fixedMonthlyExpense).reserve),
    [snap, fixedMonthlyExpense],
  );
  const cfg: MonitorConfig = useMemo(
    () => saved ?? { ...DEFAULT_MONITOR, targets: seedTargets(snap.rebalance) },
    [saved, snap.rebalance],
  );
  const floor = cfg.reserveFloor ?? autoFloor;

  const alerts = useMemo(() => capAlerts(snap, cfg), [snap, cfg]);
  const drift = useMemo(() => categoryDrift(snap, cfg), [snap, cfg]);
  const deploy = useMemo(() => idleDeploy(snap, cfg.targets, floor, cfg.dcaMonths), [snap, cfg, floor]);
  const setMonths = (n: number) => save({ ...cfg, dcaMonths: n });

  return (
    <section className={`rbm${mobile ? ' is-mobile' : ' wb-card'}`} aria-label="再平衡監控">
      <div className="wb-card-head">
        <h2 className="wb-card-title">目標配置與再平衡監控</h2>
        <span className="wb-card-meta">
          目標 {RISK_KEYS.map((k) => cfg.targets[k]).join(' / ')}
          {!saved && '（預設）'}
        </span>
        <button
          type="button"
          className="rbm-edit"
          aria-expanded={editing}
          onClick={() => setEditing((v) => !v)}
        >
          {editing ? '收起設定' : '監控設定'}
        </button>
      </div>

      {editing && (
        <MonitorSettings
          cfg={cfg}
          autoFloor={autoFloor}
          onSave={(next) => {
            save(next);
            setEditing(false);
          }}
          onReset={() => {
            save(null);
            setEditing(false);
          }}
          onCancel={() => setEditing(false)}
          hasSaved={saved != null}
        />
      )}

      <div className="rbm-body">
        {alerts.length > 0 && (
          <div className="rbm-alerts" role="list" aria-label="停利建議">
            {alerts.map((a) => (
              <AlertCard key={a.stockId} alert={a} />
            ))}
          </div>
        )}

        <div className="rbm-grid">
          <div className="rbm-block">
            <h3 className="rbm-h">
              類別偏離 <small>佔已投資部位 · 超過 ±{cfg.driftBand}pp 標示</small>
            </h3>
            {drift.riskTotal <= 0 ? (
              <div className="wb-empty">還沒有持股。</div>
            ) : (
              <table className="rbm-table">
                <thead>
                  <tr>
                    <th scope="col">類別</th>
                    <th scope="col">目前</th>
                    <th scope="col">目標</th>
                    <th scope="col">偏離</th>
                    <th scope="col">回到目標</th>
                  </tr>
                </thead>
                <tbody>
                  {drift.rows.map((r) => (
                    <tr key={r.key}>
                      <th scope="row">
                        <i className="sw" style={{ background: r.color }} aria-hidden="true" />
                        {r.label}
                      </th>
                      <td className="num">{pctText(Math.round(r.currentPct * 10) / 10)}</td>
                      <td className="num">{pctText(r.targetPct)}</td>
                      <td className={`num${r.offBand ? ' warn' : ''}`}>
                        {pp(r.driftPp)}
                        {r.offBand && <span className="visually-hidden">（需調整）</span>}
                      </td>
                      <td className="num">
                        {Math.abs(r.adjust) < 1 ? (
                          '—'
                        ) : (
                          <>
                            {r.adjust > 0 ? '買進' : '賣出'} <span className="amt">{twdMoney(Math.abs(r.adjust))}</span>
                          </>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>

          <div className="rbm-block">
            <h3 className="rbm-h">
              閒置資金去化 <small>台幣現金扣掉預備金底線</small>
            </h3>
            <dl className="rbm-idle">
              <div>
                <dt>台幣現金</dt>
                <dd className="num">{twdMoney(deploy.twdCash)}</dd>
              </div>
              <div>
                <dt>預備金底線{cfg.reserveFloor == null && '（自動）'}</dt>
                <dd className="num">{twdMoney(deploy.floor)}</dd>
              </div>
              <div className="hl">
                <dt>尚可投入</dt>
                <dd className="num">{twdMoney(deploy.idle)}</dd>
              </div>
            </dl>
            {deploy.idle > 0 ? (
              <>
                <RangeSlider
                  label="分幾個月投入"
                  value={deploy.months}
                  min={1}
                  max={24}
                  step={1}
                  onChange={setMonths}
                  display={
                    <>
                      {deploy.months} 個月 · 每月 {twdMoney(deploy.monthly)}
                    </>
                  }
                />
                <ul className="rbm-deploy">
                  {deploy.rows
                    .filter((r) => r.total >= 1)
                    .map((r) => (
                      <li key={r.key}>
                        <i className="sw" style={{ background: r.color }} aria-hidden="true" />
                        <span className="k">{r.label}</span>
                        <span className="v num">
                          每月 {twdMoney(r.monthly)}
                        </span>
                        <span className="t num">
                          共 {twdMoney(r.total)}
                        </span>
                      </li>
                    ))}
                </ul>
                <p className="rbm-note">
                  先補低於目標的類別，只買不賣。全部投入後：
                  {RISK_KEYS.map((k) => `${ALLOC_LABELS[k]} ${ratioPct(deploy.afterPct[k] / 100)}`).join('、')}
                </p>
              </>
            ) : (
              <p className="rbm-note">台幣現金沒有高於預備金底線，暫時沒有可投入的閒置資金。</p>
            )}
          </div>
        </div>
      </div>
    </section>
  );
}

function AlertCard({ alert: a }: { alert: CapAlert }) {
  const qty = qtyLabel(a.sellQty, { category: a.category, isEtf: a.isEtf });
  return (
    <div className="rbm-alert" role="listitem">
      <div className="rbm-alert-top">
        <Badge tone="warn" pill>
          再平衡停利
        </Badge>
        <b>
          {a.symbol} {a.name}
        </b>
        <span className="num rbm-alert-pct">
          佔總資產 {ratioPct(a.pct / 100)} <small>／警戒 {pctText(a.trigger)}</small>
        </span>
      </div>
      <p>
        建議賣出 <b className="num">{qty}</b>，約 {twdMoney(a.sellGross)}
        <span className="rbm-sub">（扣費稅實收約 {twdMoney(a.sellNet)}）</span>
        {a.into ? (
          <>
            ，轉入 <b>{a.into.symbol}</b>
            {a.into.qty > 0 && <> 約 {a.into.qty} 股</>}
          </>
        ) : (
          '，轉入全球 ETF'
        )}
        ，佔比回到 {ratioPct(a.afterPct / 100)}。
        {a.estimated && <span className="rbm-sub">（沒有即時價，以成本價估算）</span>}
      </p>
    </div>
  );
}

/* ---------- 設定 ---------- */

interface Draft {
  floor: string;
  targets: Record<RiskKey, string>;
  stockTrigger: string;
  stockRestore: string;
  cryptoTrigger: string;
  cryptoRestore: string;
  band: string;
}

const toDraft = (c: MonitorConfig): Draft => ({
  floor: c.reserveFloor == null ? '' : String(c.reserveFloor),
  targets: Object.fromEntries(RISK_KEYS.map((k) => [k, String(c.targets[k])])) as Record<RiskKey, string>,
  stockTrigger: String(c.stockCap.trigger),
  stockRestore: String(c.stockCap.restore),
  cryptoTrigger: String(c.cryptoCap.trigger),
  cryptoRestore: String(c.cryptoCap.restore),
  band: String(c.driftBand),
});

/** 千分位、空白都吃；不是數字回 NaN */
const parse = (s: string) => (s.trim() === '' ? NaN : Number(s.replace(/[,\s]/g, '')));
const pctOk = (n: number) => Number.isFinite(n) && n >= 0 && n <= 100;

function MonitorSettings({
  cfg,
  autoFloor,
  onSave,
  onReset,
  onCancel,
  hasSaved,
}: {
  cfg: MonitorConfig;
  autoFloor: number;
  onSave: (c: MonitorConfig) => void;
  onReset: () => void;
  onCancel: () => void;
  hasSaved: boolean;
}) {
  const [d, setD] = useState<Draft>(() => toDraft(cfg));
  const targets = Object.fromEntries(RISK_KEYS.map((k) => [k, parse(d.targets[k])])) as Record<RiskKey, number>;
  const sum = targetsSum(targets);
  const floor = d.floor.trim() === '' ? null : parse(d.floor);
  const caps = [d.stockTrigger, d.stockRestore, d.cryptoTrigger, d.cryptoRestore, d.band].map(parse);

  const errors: string[] = [];
  if (RISK_KEYS.some((k) => !pctOk(targets[k]))) errors.push('類別目標要是 0–100 的數字');
  else if (Math.abs(sum - 100) > 0.05) errors.push(`類別目標加總要是 100（目前 ${+sum.toFixed(2)}）`);
  if (floor !== null && !(Number.isFinite(floor) && floor >= 0)) errors.push('預備金底線要是 0 以上的金額');
  if (caps.some((n) => !pctOk(n))) errors.push('警戒與偏離門檻要是 0–100 的 %');
  else if (caps[1]! > caps[0]! || caps[3]! > caps[2]!) errors.push('「賣回到」不能高於警戒上限');

  const submit = () => {
    if (errors.length) return;
    onSave({
      reserveFloor: floor,
      targets,
      stockCap: { trigger: caps[0]!, restore: caps[1]! },
      cryptoCap: { trigger: caps[2]!, restore: caps[3]! },
      driftBand: caps[4]!,
      dcaMonths: cfg.dcaMonths,
    });
  };

  const field = (label: string, value: string, onChange: (v: string) => void, suffix: string, placeholder?: string) => (
    <label key={label} className="rbm-field">
      <span>{label}</span>
      <span className="rbm-input">
        <NumberInput value={value} placeholder={placeholder} onChange={(e) => onChange(e.currentTarget.value)} />
        <em>{suffix}</em>
      </span>
    </label>
  );

  return (
    <form
      className="rbm-settings"
      aria-label="再平衡監控設定"
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      <fieldset>
        <legend>緊急預備金底線</legend>
        {field('底線金額', d.floor, (v) => setD({ ...d, floor: v }), 'NT$', `自動 ${autoFloor.toLocaleString('zh-TW')}`)}
        <small>留空 = 自動（6 個月固定支出 ＋ 負債月付）</small>
      </fieldset>
      <fieldset>
        <legend>類別目標（佔已投資部位，加總 100）</legend>
        <div className="rbm-row">
          {RISK_KEYS.map((k) =>
            field(ALLOC_LABELS[k], d.targets[k], (v) => setD({ ...d, targets: { ...d.targets, [k]: v } }), '%'),
          )}
        </div>
      </fieldset>
      <fieldset>
        <legend>單一標的警戒（佔總資產）</legend>
        <div className="rbm-row">
          {field('個股上限', d.stockTrigger, (v) => setD({ ...d, stockTrigger: v }), '%')}
          {field('個股賣回到', d.stockRestore, (v) => setD({ ...d, stockRestore: v }), '%')}
          {field('加密上限', d.cryptoTrigger, (v) => setD({ ...d, cryptoTrigger: v }), '%')}
          {field('加密賣回到', d.cryptoRestore, (v) => setD({ ...d, cryptoRestore: v }), '%')}
          {field('偏離門檻', d.band, (v) => setD({ ...d, band: v }), 'pp')}
        </div>
        <small>ETF 不套個股上限。</small>
      </fieldset>
      {errors.length > 0 && (
        <p className="rbm-err" role="alert">
          {errors[0]}
        </p>
      )}
      <div className="rbm-actions">
        {hasSaved && (
          <button type="button" className="btn ghost" onClick={onReset}>
            恢復預設
          </button>
        )}
        <button type="button" className="btn" onClick={onCancel}>
          取消
        </button>
        <button type="submit" className="btn primary" aria-disabled={errors.length > 0 || undefined}>
          儲存
        </button>
      </div>
    </form>
  );
}
