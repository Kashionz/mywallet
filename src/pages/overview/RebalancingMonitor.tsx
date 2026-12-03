import { useMemo, useState } from 'react';
import { HoldingMasked } from '../../components/TotalsPrivacy';
import { NumberInput } from '../../components/form';
import Badge from '../../components/wb/Badge';
import RangeSlider from '../../components/wb/RangeSlider';
import { qtyLabel, ratioPct, trimPct, twdMoney } from '../../format';
import {
  DEFAULT_MONITOR,
  RISK_KEYS,
  capAlerts,
  idleDeploy,
  riskTargets,
  type CapAlert,
  type MonitorConfig,
} from '../../selectors/rebalanceMonitor';
import { ALLOC_LABELS } from '../../selectors/allocation';
import { isoMonth } from '../../selectors/dates';
import { monthlyFixed } from '../../selectors/recurring';
import { simDefaults } from '../../selectors/wealthSim';
import { useMonitorConfig } from '../../state/rebalanceMonitor';
import type { Snapshot } from '../../types';
import type { ScreenProps } from '../types';
import Collapse from '../../components/Collapse';

interface Props {
  snap: Snapshot;
  /** 啟用中固定支出的每月合計：底線「自動」= 6 個月（固定支出 ＋ 負債月付） */
  fixedMonthlyExpense: number;
  /** 固定支出帳本是否已載入（未載入不把固定支出當成 0 虛增可投入資金） */
  fixedLoaded?: boolean;
  /** 前往「投資 › 目標配置」的快捷動作 */
  onOpenTargets?: () => void;
  mobile?: boolean;
}

/** 啟用中固定支出的每月合計（固定收支那本帳還沒載入 → 0，底線只算負債月付） */
export function fixedExpense({ snap, ledgers }: Pick<ScreenProps, 'snap' | 'ledgers'>): number {
  const rules = ledgers.recurringExpenses.data;
  return rules && snap ? monthlyFixed({ incomes: null, recurringExpenses: rules }, snap.fx.rates, isoMonth(new Date())).expense : 0;
}

const pctText = (n: number) => trimPct(n, 2);

/**
 * 再平衡監控（總覽 › 資產配置，接在目標偏離下面；手機在「結構」分段最後）。
 *
 * 兩塊：單一標的超過警戒上限的停利建議（最醒目，放最上面）→ 閒置資金分 N 個月投入。
 * 類別目標只用後端那一份（投資 › 目標配置），偏離與逐檔買賣在目標偏離卡，這裡不重複。
 * 這張卡自己的設定（底線、警戒）存這台電腦，按「監控設定」就地展開編輯。
 * 不套「隱藏總資產」（跟配置分析器一樣）。
 */
export default function RebalancingMonitor({
  snap,
  fixedMonthlyExpense,
  fixedLoaded = true,
  onOpenTargets,
  mobile = false,
}: Props) {
  const [saved, save] = useMonitorConfig();
  const [editing, setEditing] = useState(false);
  const autoFloorPending = saved?.reserveFloor == null && !fixedLoaded;
  const autoFloor = useMemo(
    () => Math.round(simDefaults(snap, fixedMonthlyExpense).reserve),
    [snap, fixedMonthlyExpense],
  );
  const cfg: MonitorConfig = saved ?? DEFAULT_MONITOR;
  const floor = cfg.reserveFloor ?? autoFloor;
  const targets = useMemo(() => riskTargets(snap.rebalance), [snap.rebalance]);

  const alerts = useMemo(() => capAlerts(snap, cfg), [snap, cfg]);
  const deploy = useMemo(
    () => (targets ? idleDeploy(snap, targets, floor, cfg.dcaMonths) : null),
    [snap, targets, floor, cfg.dcaMonths],
  );
  const setMonths = (n: number) => save({ ...cfg, dcaMonths: n });
  // 沒設目標時一樣要講清楚現金高不高於底線，只是不分配
  const twdCash = snap.cash
    .filter((c) => c.currency.toUpperCase() === 'TWD')
    .reduce((s, c) => s + c.twdValue, 0);
  const idle = deploy?.idle ?? Math.max(0, twdCash - Math.max(0, floor));

  return (
    <section className={`rbm${mobile ? ' is-mobile' : ' wb-card'}`} aria-label="再平衡監控">
      <div className="wb-card-head">
        <h2 className="wb-card-title">再平衡監控</h2>
        <span className="wb-card-meta">
          {targets
            ? `依目標配置 ${RISK_KEYS.map((k) => `${ALLOC_LABELS[k]} ${pctText(targets[k])}`).join(' · ')}`
            : '尚未設定目標配置'}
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

      <Collapse open={editing}>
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
      </Collapse>

      <div className="rbm-body">
        {alerts.length > 0 && (
          <div className="rbm-alerts" role="list" aria-label="停利建議">
            {alerts.map((a) => (
              <AlertCard key={a.stockId} alert={a} />
            ))}
          </div>
        )}

        <div className="rbm-block">
          <h3 className="rbm-h">
            閒置資金去化 <small>台幣現金扣掉預備金底線，照目標配置補足低配的類別</small>
          </h3>
          <dl className="rbm-idle">
            <div>
              <dt>台幣現金</dt>
              <dd className="num">{twdMoney(twdCash)}</dd>
            </div>
            <div>
              <dt>預備金底線{cfg.reserveFloor == null && '（自動）'}</dt>
              <dd className="num">{autoFloorPending ? '—' : twdMoney(Math.max(0, floor))}</dd>
            </div>
            <div className="hl">
              <dt>尚可投入</dt>
              <dd className="num">{autoFloorPending ? '—' : twdMoney(idle)}</dd>
            </div>
          </dl>
          {autoFloorPending ? (
            <p className="rbm-note">正在讀取固定支出資料以計算自動預備金底線…</p>
          ) : idle <= 0 ? (
            <p className="rbm-note">台幣現金沒有高於預備金底線，暫時沒有可投入的閒置資金。</p>
          ) : !deploy ? (
            <p className="rbm-note">
              還沒有設定目標配置。
              {onOpenTargets ? (
                <>
                  前往{' '}
                  <button type="button" className="fm-link" onClick={onOpenTargets}>
                    投資 › 目標配置
                  </button>{' '}
                  設定後，這裡會照目標分配閒置資金。
                </>
              ) : (
                '到「投資 › 目標配置」設定後，這裡會照目標分配閒置資金。'
              )}
            </p>
          ) : deploy.deployed < 1 ? (
            <p className="rbm-note">各類別都已達到目標配置，閒置資金先留在現金。</p>
          ) : (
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
                先補低於目標的類別，只買不賣。全部投入後佔總資產：
                {RISK_KEYS.map((k) => `${ALLOC_LABELS[k]} ${ratioPct(deploy.afterPct[k] / 100)}`).join('、')}
                {deploy.leftover >= 1 && <>。各類都到目標後，剩下 {twdMoney(deploy.leftover)} 留在現金</>}
              </p>
            </>
          )}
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
        建議賣出 <b className="num"><HoldingMasked>{qty}</HoldingMasked></b>，約{' '}
        <HoldingMasked>{twdMoney(a.sellGross)}</HoldingMasked>
        <span className="rbm-sub">
          （扣費稅實收約 <HoldingMasked>{twdMoney(a.sellNet)}</HoldingMasked>）
        </span>
        {a.into ? (
          <>
            ，轉入 <b>{a.into.symbol}</b>
            {a.into.qty > 0 && <> 約 <HoldingMasked>{a.into.qty}</HoldingMasked> 股</>}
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
  stockTrigger: string;
  stockRestore: string;
  cryptoTrigger: string;
  cryptoRestore: string;
}

const toDraft = (c: MonitorConfig): Draft => ({
  floor: c.reserveFloor == null ? '' : String(c.reserveFloor),
  stockTrigger: String(c.stockCap.trigger),
  stockRestore: String(c.stockCap.restore),
  cryptoTrigger: String(c.cryptoCap.trigger),
  cryptoRestore: String(c.cryptoCap.restore),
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
  const floor = d.floor.trim() === '' ? null : parse(d.floor);
  const caps = [d.stockTrigger, d.stockRestore, d.cryptoTrigger, d.cryptoRestore].map(parse);

  const errors: string[] = [];
  if (floor !== null && !(Number.isFinite(floor) && floor >= 0)) errors.push('預備金底線要是 0 以上的金額');
  if (caps.some((n) => !pctOk(n))) errors.push('警戒上限要是 0–100 的 %');
  else if (caps[1]! > caps[0]! || caps[3]! > caps[2]!) errors.push('「賣回到」不能高於警戒上限');

  const submit = () => {
    if (errors.length) return;
    onSave({
      reserveFloor: floor,
      stockCap: { trigger: caps[0]!, restore: caps[1]! },
      cryptoCap: { trigger: caps[2]!, restore: caps[3]! },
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
        <legend>單一標的警戒（佔總資產）</legend>
        <div className="rbm-row">
          {field('個股上限', d.stockTrigger, (v) => setD({ ...d, stockTrigger: v }), '%')}
          {field('個股賣回到', d.stockRestore, (v) => setD({ ...d, stockRestore: v }), '%')}
          {field('加密上限', d.cryptoTrigger, (v) => setD({ ...d, cryptoTrigger: v }), '%')}
          {field('加密賣回到', d.cryptoRestore, (v) => setD({ ...d, cryptoRestore: v }), '%')}
        </div>
        <small>ETF 不套個股上限。類別目標在「投資 › 目標配置」設定。</small>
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
