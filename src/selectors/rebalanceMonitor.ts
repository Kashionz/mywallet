import type { Snapshot, StockRow } from '../types';
import { ALLOC_COLORS, ALLOC_LABELS, holdingKey } from './allocation';

/**
 * 再平衡監控（總覽 › 資產配置的第三張卡）。純函式。
 *
 * 類別目標只有一份：後端的目標配置（`snap.rebalance.targets`，在「投資 › 目標配置」
 * 設定、會同步到雲端）。類別偏離與逐檔買賣股數在「目標偏離」卡，這裡不另外算一次 ——
 * 以前這張卡有自己存在這台電腦的目標，兩邊不一致時會在同一頁給相反的建議。
 *
 * 這張卡只管目標偏離卡沒有的兩件事：
 * - 閒置資金：高於「緊急預備金底線」的台幣現金，照後端目標分 N 個月投入；
 * - 單一標的警戒：個股／加密貨幣佔總資產超過上限，給停利建議。
 *
 * 總資產 = 持股市值 ＋ 全部現金（`totals.total`，不扣負債），跟後端目標同一個分母。
 */

export type RiskKey = 'us_equity' | 'tw_equity' | 'crypto';
export const RISK_KEYS: readonly RiskKey[] = ['us_equity', 'tw_equity', 'crypto'];

export interface CapRule {
  /** 佔總資產超過這個 % 觸發 */
  trigger: number;
  /** 建議賣回到這個 % */
  restore: number;
}

export interface MonitorConfig {
  /** 緊急預備金底線（台幣）；null = 自動（6 個月固定支出＋負債月付） */
  reserveFloor: number | null;
  /** 單一個股（不含 ETF）佔總資產的警戒 */
  stockCap: CapRule;
  /** 單一加密貨幣佔總資產的警戒 */
  cryptoCap: CapRule;
  /** 閒置資金分幾個月投入 */
  dcaMonths: number;
}

export const DEFAULT_MONITOR: MonitorConfig = {
  reserveFloor: null,
  stockCap: { trigger: 10, restore: 10 },
  cryptoCap: { trigger: 7.5, restore: 7 },
  dcaMonths: 6,
};

/**
 * 後端目標 → 三類風險資產各佔總資產的 %（後端已換算成加總 100，剩下的是現金）。
 * 沒設目標（`enabled = false`）回 null。舊後端（雲端 schema < 11）只有台股／現金：
 * 美股、加密貨幣當 0。
 */
export function riskTargets(rebalance: Snapshot['rebalance'] | undefined): Record<RiskKey, number> | null {
  if (!rebalance?.enabled) return null;
  const t = rebalance.targets;
  return { us_equity: t.usStock ?? 0, tw_equity: t.stock, crypto: t.crypto ?? 0 };
}

function riskValues(stocks: readonly StockRow[]): Record<RiskKey, number> {
  const v: Record<RiskKey, number> = { us_equity: 0, tw_equity: 0, crypto: 0 };
  for (const s of stocks) v[holdingKey(s) as RiskKey] += s.marketValue;
  return v;
}

/* ---------- 閒置資金去化 ---------- */

export interface DeployRow {
  key: RiskKey;
  label: string;
  color: string;
  total: number;
  monthly: number;
}

export interface IdleDeploy {
  twdCash: number;
  floor: number;
  /** 台幣現金 − 底線，不小於 0 */
  idle: number;
  /** 實際建議投入的金額：補到各類目標為止，不超過 idle */
  deployed: number;
  /** 各類都補到目標後還剩的閒置資金（留在現金） */
  leftover: number;
  months: number;
  /** deployed ÷ months */
  monthly: number;
  rows: DeployRow[];
  /** 全部投入後各類別佔總資產的 %（看能不能回到目標） */
  afterPct: Record<RiskKey, number>;
}

/**
 * 閒置資金怎麼分：現金搬進持股，總資產不變；缺口 = 目標 % × 總資產 − 現值，
 * 只補「低於目標」的類別。缺口加總比閒置資金大就照缺口比例分；補完還有剩就留在
 * 現金（目標本來就留了現金的 %，再買會超配）。只買不賣 —— 超配的類別交給目標偏離卡
 * 與停利建議。
 */
export function idleDeploy(
  snap: Pick<Snapshot, 'stocks' | 'cash' | 'totals'>,
  targets: Record<RiskKey, number>,
  floor: number,
  months: number,
): IdleDeploy {
  const twdCash = snap.cash
    .filter((c) => c.currency.toUpperCase() === 'TWD')
    .reduce((s, c) => s + c.twdValue, 0);
  const idle = Math.max(0, twdCash - Math.max(0, floor));
  const n = Math.max(1, Math.round(months));
  const v = riskValues(snap.stocks);
  const total = Math.max(0, snap.totals.total);
  const gaps = RISK_KEYS.map((k) => Math.max(0, (targets[k] / 100) * total - v[k]));
  const gapSum = gaps.reduce((s, g) => s + g, 0);
  const deployed = Math.min(idle, gapSum);
  const alloc: Record<RiskKey, number> = { us_equity: 0, tw_equity: 0, crypto: 0 };
  RISK_KEYS.forEach((k, i) => {
    alloc[k] = gapSum > 0 ? (gaps[i]! / gapSum) * deployed : 0;
  });
  const afterPct = Object.fromEntries(
    RISK_KEYS.map((k) => [k, total > 0 ? ((v[k] + alloc[k]) / total) * 100 : 0]),
  ) as Record<RiskKey, number>;
  return {
    twdCash,
    floor: Math.max(0, floor),
    idle,
    deployed,
    leftover: idle - deployed,
    months: n,
    monthly: deployed / n,
    rows: RISK_KEYS.map((key) => ({
      key,
      label: ALLOC_LABELS[key],
      color: ALLOC_COLORS[key],
      total: alloc[key],
      monthly: alloc[key] / n,
    })),
    afterPct,
  };
}

/* ---------- 單一標的警戒 ---------- */

export interface CapAlert {
  stockId: string;
  symbol: string;
  name: string;
  kind: 'stock' | 'crypto';
  category: 'stock' | 'usStock' | 'crypto';
  isEtf: boolean;
  /** 佔總資產 % */
  pct: number;
  trigger: number;
  restore: number;
  value: number;
  /** 建議賣出的股數／顆數（不超過持有數） */
  sellQty: number;
  /** 賣出的台幣市值（未扣費稅） */
  sellGross: number;
  /** 依這檔目前的 netProceeds／marketValue 比例估的實收 */
  sellNet: number;
  /** 賣完後佔總資產 % */
  afterPct: number;
  /** 沒有即時價（用成本價估）時為 true */
  estimated: boolean;
  /** 建議轉入的標的（美股部位最大的一檔，通常是 VT）；沒有美股就是 null */
  into: { symbol: string; qty: number } | null;
}

/** 數量的最小單位：台股、美股 1 股；加密貨幣 0.000001 */
const STEP: Record<'stock' | 'usStock' | 'crypto', number> = { stock: 1, usStock: 1, crypto: 1e-6 };

const ceilTo = (n: number, step: number) => Math.ceil(n / step - 1e-9) * step;
const floorTo = (n: number, step: number) => Math.floor(n / step + 1e-9) * step;

export function capAlerts(
  snap: Pick<Snapshot, 'stocks' | 'totals'>,
  cfg: Pick<MonitorConfig, 'stockCap' | 'cryptoCap'>,
): CapAlert[] {
  const total = snap.totals.total;
  if (total <= 0) return [];
  const usRows = snap.stocks
    .filter((s) => holdingKey(s) === 'us_equity' && s.shares > 0 && s.marketValue > 0)
    .sort((a, b) => b.marketValue - a.marketValue);
  const dest = usRows.find((s) => s.isEtf) ?? usRows[0] ?? null;

  const alerts: CapAlert[] = [];
  for (const s of snap.stocks) {
    const key = holdingKey(s);
    const kind = key === 'crypto' ? 'crypto' : 'stock';
    // ETF 本身就是分散的，不套單一個股上限
    if (kind === 'stock' && s.isEtf) continue;
    if (s.shares <= 0 || s.marketValue <= 0) continue;
    const rule = kind === 'crypto' ? cfg.cryptoCap : cfg.stockCap;
    const pct = (s.marketValue / total) * 100;
    if (pct <= rule.trigger) continue;

    const category = key === 'us_equity' ? 'usStock' : key === 'crypto' ? 'crypto' : 'stock';
    const unit = s.marketValue / s.shares;
    const excess = s.marketValue - (Math.min(rule.restore, rule.trigger) / 100) * total;
    const sellQty = Math.min(s.shares, ceilTo(excess / unit, STEP[category]));
    const sellGross = sellQty * unit;
    const netRatio = s.marketValue > 0 && s.netProceeds > 0 ? s.netProceeds / s.marketValue : 1;
    const sellNet = sellGross * netRatio;
    const into =
      dest && dest.id !== s.id
        ? { symbol: dest.symbol, qty: floorTo(sellNet / (dest.marketValue / dest.shares), STEP.usStock) }
        : null;
    alerts.push({
      stockId: s.id,
      symbol: s.symbol,
      name: s.name,
      kind,
      category,
      isEtf: s.isEtf,
      pct,
      trigger: rule.trigger,
      restore: rule.restore,
      value: s.marketValue,
      sellQty,
      sellGross,
      sellNet,
      afterPct: ((s.marketValue - sellGross) / total) * 100,
      estimated: !s.hasLivePrice,
      into,
    });
  }
  return alerts.sort((a, b) => b.pct - b.trigger - (a.pct - a.trigger));
}
