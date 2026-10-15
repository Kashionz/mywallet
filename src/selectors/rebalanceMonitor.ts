import type { Snapshot, StockRow } from '../types';
import { ALLOC_COLORS, ALLOC_LABELS, holdingKey } from './allocation';

/**
 * 目標配置與動態再平衡監控（總覽 › 資產配置的第二張卡）。純函式。
 *
 * 跟「投資 › 目標配置」（後端的 targets，含現金 %）是兩套刻度：
 * - 這裡的類別目標是**風險資產**（只算持股）裡的比例，三類加總 100；
 * - 現金不給 %，改給「緊急預備金底線」金額：高於底線的台幣現金就是可投入的閒置資金；
 * - 個股／加密貨幣另有「佔總資產」的警戒上限，超過就給停利建議。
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
  /** 風險資產內的目標 %，三類加總 100 */
  targets: Record<RiskKey, number>;
  /** 單一個股（不含 ETF）佔總資產的警戒 */
  stockCap: CapRule;
  /** 單一加密貨幣佔總資產的警戒 */
  cryptoCap: CapRule;
  /** 類別偏離超過幾個百分點標成「需調整」 */
  driftBand: number;
  /** 閒置資金分幾個月投入 */
  dcaMonths: number;
}

export const FALLBACK_TARGETS: Record<RiskKey, number> = { us_equity: 60, tw_equity: 33, crypto: 7 };

export const DEFAULT_MONITOR: MonitorConfig = {
  reserveFloor: null,
  targets: FALLBACK_TARGETS,
  stockCap: { trigger: 10, restore: 10 },
  cryptoCap: { trigger: 7.5, restore: 7 },
  driftBand: 5,
  dcaMonths: 6,
};

/**
 * 沒存過設定時的類別目標：後端有開目標配置、而且美股或加密貨幣有設 > 0 的目標 →
 * 拿掉現金後換算成風險資產內的 %；否則用 60／33／7（只設了台股＋現金的舊目標換算
 * 出來是 0／100／0，當起點沒有意義）。
 */
export function seedTargets(rebalance: Snapshot['rebalance'] | undefined): Record<RiskKey, number> {
  const t = rebalance?.targets;
  if (!rebalance?.enabled || !t || t.usStock == null || t.crypto == null) return FALLBACK_TARGETS;
  if (t.usStock + t.crypto <= 0) return FALLBACK_TARGETS;
  const sum = t.stock + t.usStock + t.crypto;
  if (sum <= 0) return FALLBACK_TARGETS;
  const us = Math.round((t.usStock / sum) * 1000) / 10;
  const crypto = Math.round((t.crypto / sum) * 1000) / 10;
  return { us_equity: us, tw_equity: Math.round((100 - us - crypto) * 10) / 10, crypto };
}

export const targetsSum = (t: Record<RiskKey, number>): number =>
  Math.round(RISK_KEYS.reduce((s, k) => s + t[k], 0) * 100) / 100;

/* ---------- 類別偏離 ---------- */

export interface DriftRow {
  key: RiskKey;
  label: string;
  color: string;
  value: number;
  /** 佔風險資產 %（0–100） */
  currentPct: number;
  targetPct: number;
  /** current − target（百分點） */
  driftPp: number;
  /** 要到目標要加（+）或減（−）多少台幣 */
  adjust: number;
  offBand: boolean;
}

function riskValues(stocks: readonly StockRow[]): Record<RiskKey, number> {
  const v: Record<RiskKey, number> = { us_equity: 0, tw_equity: 0, crypto: 0 };
  for (const s of stocks) v[holdingKey(s) as RiskKey] += s.marketValue;
  return v;
}

export function categoryDrift(snap: Pick<Snapshot, 'stocks'>, cfg: Pick<MonitorConfig, 'targets' | 'driftBand'>): {
  riskTotal: number;
  rows: DriftRow[];
} {
  const v = riskValues(snap.stocks);
  const riskTotal = RISK_KEYS.reduce((s, k) => s + v[k], 0);
  const rows = RISK_KEYS.map((key) => {
    const currentPct = riskTotal > 0 ? (v[key] / riskTotal) * 100 : 0;
    const targetPct = cfg.targets[key];
    const driftPp = currentPct - targetPct;
    return {
      key,
      label: ALLOC_LABELS[key],
      color: ALLOC_COLORS[key],
      value: v[key],
      currentPct,
      targetPct,
      driftPp,
      adjust: (targetPct / 100) * riskTotal - v[key],
      offBand: riskTotal > 0 && Math.abs(driftPp) > cfg.driftBand,
    };
  });
  return { riskTotal, rows };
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
  months: number;
  monthly: number;
  rows: DeployRow[];
  /** 全部投入後各類別佔風險資產的 %（看能不能回到目標） */
  afterPct: Record<RiskKey, number>;
}

/**
 * 閒置資金怎麼分：投入之後的風險資產 R' = R + idle，先補「低於目標」的類別
 * （缺口 = 目標 × R' − 現值），缺口加總比閒置資金大就照缺口比例分；補完還有剩，
 * 剩下的照目標比例分。只買不賣 —— 超配的類別交給停利建議處理。
 */
export function idleDeploy(
  snap: Pick<Snapshot, 'stocks' | 'cash'>,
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
  const after = RISK_KEYS.reduce((s, k) => s + v[k], 0) + idle;
  const tsum = targetsSum(targets) || 1;
  const gaps = RISK_KEYS.map((k) => Math.max(0, (targets[k] / tsum) * after - v[k]));
  const gapSum = gaps.reduce((s, g) => s + g, 0);
  const alloc: Record<RiskKey, number> = { us_equity: 0, tw_equity: 0, crypto: 0 };
  RISK_KEYS.forEach((k, i) => {
    if (gapSum >= idle) alloc[k] = gapSum > 0 ? (gaps[i]! / gapSum) * idle : 0;
    else alloc[k] = gaps[i]! + (targets[k] / tsum) * (idle - gapSum);
  });
  const afterPct = Object.fromEntries(
    RISK_KEYS.map((k) => [k, after > 0 ? ((v[k] + alloc[k]) / after) * 100 : 0]),
  ) as Record<RiskKey, number>;
  return {
    twdCash,
    floor: Math.max(0, floor),
    idle,
    months: n,
    monthly: idle / n,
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
