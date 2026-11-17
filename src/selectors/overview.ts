/**
 * 總覽群組（桌機 hero、KPI 卡、現金流卡；手機今天／結構／走勢）要顯示的東西。
 * 純函式，不碰 React。
 *
 * 金額都是後端 `compute()` 或流水帳回來的值，這裡只挑、排、格式化 ——
 * 不重算任何損益。
 */

import { ccyAmount, twdMoney, money2, pct, twdSigned } from '../format';
import type { DividendRewardsResponse, Liability, Rebalance, Snapshot, StockRow, TargetKey, Totals } from '../types';
import type { MonthFlow } from './cashflow';
import { mmdd } from './dates';
import { rangeDef, type RangeId, type TrendSeries } from './history';
import { dayPlKnown, trendOf } from './holdings';
import { TARGET_LABELS, currentLabels, driftWarn, headlineRow, ppText, shareLabelList, targetPctText } from './rebalance';
import type { UpcomingItem } from './upcoming';

export type OvTone = 'up' | 'down' | 'warn' | 'flat';

/* ---------- 資產結構 ---------- */

export interface StructureSegment {
  key: TargetKey;
  label: string;
  /** 台幣市值 */
  value: number;
  /** 佔總資產（0..1） */
  ratio: number;
  /** 「73.7%」—— 各段加起來一定是 100.0%（`shareLabelList`） */
  text: string;
}

export interface StructureSplit {
  /** 台股市值 ÷ 總資產（0..1） */
  stock: number;
  /** 現金 ÷ 總資產（0..1） */
  cash: number;
  /** 由左到右的各段：台股、美股、加密貨幣（有持股才有）、現金 */
  segments: StructureSegment[];
}

type StructureTotals = Pick<Totals, 'total' | 'stockMarketValue' | 'cashTwd'> &
  Partial<Pick<Totals, 'twStockMarketValue' | 'usStockMarketValue' | 'cryptoMarketValue'>>;

/**
 * 結構條：佔總資產（**不含負債** —— 負債不是資產的一塊）。總資產 ≤ 0 → null。
 * 舊後端沒有分類別的市值 → 全部持股都算台股（那時也只有台股）。
 */
export function structureSplit(t: StructureTotals): StructureSplit | null {
  if (!(t.total > 0)) return null;
  const us = t.usStockMarketValue ?? 0;
  const crypto = t.cryptoMarketValue ?? 0;
  const tw = t.twStockMarketValue ?? t.stockMarketValue - us - crypto;
  const values: [TargetKey, number][] = [
    ['stock', tw],
    ['usStock', us],
    ['crypto', crypto],
    ['cash', t.cashTwd],
  ];
  const shown = values.filter(([key, v]) => key === 'stock' || key === 'cash' || v > 0);
  const texts = shareLabelList(shown.map(([, v]) => v / t.total));
  return {
    stock: tw / t.total,
    cash: t.cashTwd / t.total,
    segments: shown.map(([key, value], i) => ({
      key,
      label: TARGET_LABELS[key],
      value,
      ratio: value / t.total,
      text: texts[i]!,
    })),
  };
}

/* ---------- 目標偏離 ---------- */

export interface DriftKpi {
  /** 「+3.6pp」；沒設目標 → 「—」 */
  value: string;
  /** 超出容許帶（需調整）→ warn；其他 flat */
  tone: OvTone;
  title: string;
}

/**
 * 偏離最大那一類相對目標的偏離（只有台股／現金時就是台股，現金剛好是它的
 * 相反數）。數字與提醒色的規則在 `selectors/rebalance`，跟投資 › 目標配置、
 * 目標條同一份。
 */
export function driftKpi(r: Rebalance | null | undefined): DriftKpi {
  if (!r || !r.enabled) return { value: '—', tone: 'flat', title: '還沒有設定目標配置' };
  const row = headlineRow(r);
  if (!row) return { value: '—', tone: 'flat', title: '還沒有設定目標配置' };
  return {
    value: ppText(row.driftPct),
    tone: driftWarn(r) ? 'warn' : 'flat',
    title: `${row.label} ${currentLabels(r.rows)[row.key]} → 目標 ${targetPctText(r.targets[row.key] ?? row.targetPct)}（±${r.band}pp 以內算達標）`,
  };
}

/* ---------- KPI 卡 ---------- */

export interface OverviewKpi {
  key: 'unrealized' | 'totalPl' | 'cost' | 'monthNet' | 'drift';
  label: string;
  value: string;
  tone: OvTone;
  /** 滑過去的說明：舊摘要卡上有、KPI 列放不下的數字 */
  title?: string;
}

/**
 * 右側 KPI 卡的五列。本月淨流入是收支（不是漲跌），不上色；
 * 四本收支帳任一本還沒回來（`month` 是 null）就顯示「—」。
 */
export function overviewKpis(snap: Snapshot, month: MonthFlow | null, hideHoldingAmounts = false): OverviewKpi[] {
  const t = snap.totals;
  const drift = driftKpi(snap.rebalance);
  return [
    // 設定「持股只看 %」：損益兩列改顯示報酬率，滑過的說明也不帶金額
    hideHoldingAmounts
      ? {
          key: 'unrealized',
          label: '未實現損益',
          value: pct(t.unrealizedPct),
          tone: trendOf(t.unrealizedPct),
          title: `扣除賣出手續費與證交稅後 ${pct(t.netUnrealizedPct)}`,
        }
      : {
          key: 'unrealized',
          label: '未實現損益',
          value: twdSigned(t.unrealized),
          tone: trendOf(t.unrealized),
          title: `未實現 ${pct(t.unrealizedPct)} · 扣除賣出手續費與證交稅後 ${twdSigned(t.netUnrealized)}`,
        },
    hideHoldingAmounts
      ? {
          key: 'totalPl',
          label: '含息報酬',
          value: pct(t.totalPlPct),
          tone: trendOf(t.totalPlPct),
          title: '未實現損益 ＋ 已領股利',
        }
      : {
          key: 'totalPl',
          label: '含息報酬',
          value: twdSigned(t.totalPl),
          tone: trendOf(t.totalPl),
          title: `未實現 ${twdSigned(t.unrealized)} ＋ 已領股利 ${twdMoney(t.dividends)}（${pct(t.totalPlPct)}）`,
        },
    {
      key: 'cost',
      label: '投入成本',
      value: twdMoney(t.stockCostValue),
      tone: 'flat',
      title: '持股以成交價計的成本（手續費另計，不含現金）',
    },
    {
      key: 'monthNet',
      label: '本月淨流入',
      value: month ? twdSigned(month.net) : '—',
      tone: 'flat',
      title: month
        ? `收入 ${twdMoney(month.income)} − 支出 ${twdMoney(month.expense)} − 還款 ${twdMoney(month.repayment)}`
        : '收支流水帳載入中',
    },
    { key: 'drift', label: '目標偏離', value: drift.value, tone: drift.tone, title: drift.title },
  ];
}

/* ---------- hero 的兩個 KPI ---------- */

export interface HeroKpi {
  value: string;
  /** 說明的文字部分（「今日」「90 天」「全部 總資產」） */
  label: string;
  /** 說明的數字部分（「+0.40%」）；沒有 → 空字串。畫面上用等寬字 */
  pct: string;
  tone: OvTone;
  title?: string;
}

/** 今日損益主要是哪一檔造成的（|今日損益| 最大）。沒有即時報價的 dayPl 是 null，跳過 */
export function topMover(rows: readonly StockRow[]): (StockRow & { dayPl: number }) | null {
  let best: (StockRow & { dayPl: number }) | null = null;
  for (const r of rows) {
    if (typeof r.dayPl !== 'number' || r.dayPl === 0) continue;
    if (!best || Math.abs(r.dayPl) > Math.abs(best.dayPl)) best = r as StockRow & { dayPl: number };
  }
  return best;
}

export function dayKpi(snap: Snapshot): HeroKpi {
  const t = snap.totals;
  // 沒有任何一檔有報價：後端的 0 是「不知道」，不是「沒動」
  if (!dayPlKnown(snap.stocks)) return { value: '—', label: '今日', pct: '', tone: 'flat', title: '沒有即時報價' };
  const mover = topMover(snap.stocks);
  return {
    value: twdSigned(t.dayPl),
    label: '今日',
    pct: pct(t.dayPlPct),
    tone: trendOf(t.dayPl),
    // 舊摘要卡的副標：主要來自哪一檔；都沒動時講昨收的總資產
    title: mover ? `主要來自 ${mover.name} ${twdSigned(mover.dayPl)}` : `昨收總資產 ${twdMoney(t.total - t.dayPl)}`,
  };
}

/**
 * 區間變化（跟著走勢圖選的區間）。還沒抓到 → 「—」。
 * 區間第一天還沒有淨資產欄位時算的是總資產，要在說明裡講出來。
 */
export function rangeKpi(series: TrendSeries | null, range: RangeId): HeroKpi {
  const name = rangeDef(range).name;
  if (!series || series.delta === null) return { value: '—', label: name, pct: '', tone: 'flat' };
  return {
    value: twdSigned(series.delta),
    label: series.basis === 'total' ? `${name} 總資產` : name,
    pct: series.pct === null ? '' : pct(series.pct),
    tone: trendOf(series.delta),
    title: series.basis === 'total' ? '區間第一天還沒有淨資產紀錄，以總資產計算變化' : undefined,
  };
}

/* ---------- 本月現金流 ---------- */

export interface FlowBar {
  key: 'income' | 'expense' | 'repayment';
  label: string;
  amount: number;
  /** 條的長度：相對三者最大那一條（0..1） */
  ratio: number;
}

export function cashflowBars(m: MonthFlow): FlowBar[] {
  const rows: Omit<FlowBar, 'ratio'>[] = [
    { key: 'income', label: '收入', amount: m.income },
    { key: 'expense', label: '支出', amount: m.expense },
    { key: 'repayment', label: '還款', amount: m.repayment },
  ];
  const max = Math.max(0, ...rows.map((r) => r.amount));
  return rows.map((r) => ({ ...r, ratio: max > 0 ? Math.max(0, r.amount) / max : 0 }));
}

/* ---------- 手機「今天」 ---------- */

export type TodayKind = 'due' | 'rewards' | 'monthNet' | 'drift';

export interface TodayRow {
  key: string;
  kind: TodayKind;
  label: string;
  value: string;
  tone: OvTone;
  /** 待繳：哪一筆負債、建議金額（開「記一筆還款」時預填） */
  liability?: Liability;
  amount?: number;
}

/**
 * 「今天」清單：每一筆要處理的負債（本期未繳或快到期，同即將發生的規則）→
 * 待領股息（筆數與合計）→ 本月淨流入 → 目標偏離。
 *
 * 沒有待繳、沒有待領時那一列就不出現；帳本還在載入時待領顯示「—」。
 */
export function todayRows(
  snap: Snapshot,
  upcoming: readonly UpcomingItem[],
  rewards: DividendRewardsResponse | null | undefined,
  month: MonthFlow | null,
): TodayRow[] {
  const rows: TodayRow[] = [];
  for (const i of upcoming) {
    if (i.kind !== 'liability' || !i.liability) continue;
    rows.push({
      key: i.key,
      kind: 'due',
      label: `待繳 · ${i.name} ${i.date ? mmdd(i.date) : ''}`.trim(),
      value: ccyAmount(i.amount, i.currency),
      tone: 'flat',
      liability: i.liability,
      amount: i.amount ?? 0,
    });
  }
  if (!rewards) {
    rows.push({ key: 'rewards', kind: 'rewards', label: '待領股息', value: '—', tone: 'flat' });
  } else if (rewards.summary.count > 0) {
    rows.push({
      key: 'rewards',
      kind: 'rewards',
      label: `待領股息 · ${rewards.summary.count} 筆`,
      value: twdMoney(rewards.summary.totalAmount),
      tone: 'flat',
    });
  }
  rows.push({ key: 'monthNet', kind: 'monthNet', label: '本月淨流入', value: month ? twdSigned(month.net) : '—', tone: 'flat' });
  const drift = driftKpi(snap.rebalance);
  rows.push({ key: 'drift', kind: 'drift', label: '目標偏離', value: drift.value, tone: drift.tone });
  return rows;
}

/* ---------- 手機「結構」：帳戶分佈 ---------- */

export interface AccountBar {
  key: string;
  name: string;
  /** 台幣帳戶顯示金額；外幣帶幣別、原幣兩位小數 */
  amount: string;
  /** 台幣價值 ÷ 最大那一個帳戶（0..1） */
  ratio: number;
  title?: string;
}

export function accountBars(snap: Snapshot): AccountBar[] {
  const max = Math.max(0, ...snap.cash.map((c) => c.twdValue));
  return snap.cash.map((c) => ({
    key: c.id,
    name: c.institution,
    amount: c.currency === 'TWD' ? twdMoney(c.amount) : `${c.currency} ${money2(c.amount)}`,
    ratio: max > 0 ? Math.max(0, c.twdValue) / max : 0,
    title: c.currency === 'TWD' ? undefined : `約台幣 ${twdMoney(c.twdValue)}`,
  }));
}
