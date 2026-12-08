/**
 * 總覽首頁（淨資產與變化、資產組成、三個關鍵數字；現金流卡）要顯示的東西。
 * 純函式，不碰 React。
 *
 * 金額都是後端 `compute()` 或流水帳回來的值，這裡只挑、排、格式化 ——
 * 不重算任何損益。
 */

import { twdMoney, pct, twdSigned } from '../format';
import type { Rebalance, Snapshot, StockRow, TargetKey, Totals } from '../types';
import type { MonthFlow } from './cashflow';
import { rangeDef, type RangeId, type TrendSeries } from './history';
import { dayPlKnown, trendOf } from './holdings';
import { TARGET_LABELS, currentLabels, driftWarn, headlineRow, ppText, shareLabelList, targetPctText } from './rebalance';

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

/* ---------- 首頁的三個關鍵數字 ---------- */

export interface KeyStat {
  key: 'unrealized' | 'dividends' | 'monthNet';
  label: string;
  value: string;
  tone: OvTone;
  /** 跟著「隱藏總資產」遮（報酬率不遮） */
  masked: boolean;
  /** 滑過去的說明：放不下的數字 */
  title?: string;
}

/**
 * 首頁右欄待辦下面的三個數字：未實現損益、已領股息、本月淨流入。
 * 只有損益上漲跌色；股息與淨流入是收支，不上色。四本收支帳任一本還沒回來
 * （`month` 是 null）時淨流入是「—」。設定「持股只看 %」時損益改寫報酬率、
 * 股息（持股帶來的金額）也遮起來。
 */
export function keyStats(snap: Snapshot, month: MonthFlow | null, hideHoldingAmounts = false): KeyStat[] {
  const t = snap.totals;
  return [
    hideHoldingAmounts
      ? {
          key: 'unrealized',
          label: '未實現損益',
          value: pct(t.unrealizedPct),
          tone: trendOf(t.unrealizedPct),
          masked: false,
          title: `扣除賣出手續費與證交稅後 ${pct(t.netUnrealizedPct)}`,
        }
      : {
          key: 'unrealized',
          label: '未實現損益',
          value: twdSigned(t.unrealized),
          tone: trendOf(t.unrealized),
          masked: true,
          title: `未實現 ${pct(t.unrealizedPct)} · 扣除賣出手續費與證交稅後 ${twdSigned(t.netUnrealized)}`,
        },
    {
      key: 'dividends',
      label: '已領股息',
      value: hideHoldingAmounts ? '—' : twdMoney(t.dividends),
      tone: 'flat',
      masked: !hideHoldingAmounts,
      title: hideHoldingAmounts
        ? '持股金額已設定只看 %'
        : `含息報酬 ${twdSigned(t.totalPl)}（${pct(t.totalPlPct)}）＝ 未實現損益 ＋ 已領股息`,
    },
    {
      key: 'monthNet',
      label: '本月淨流入',
      value: month ? twdSigned(month.net) : '—',
      tone: 'flat',
      masked: month !== null,
      title: month
        ? `收入 ${twdMoney(month.income)} − 支出 ${twdMoney(month.expense)} − 還款 ${twdMoney(month.repayment)}`
        : '收支流水帳載入中',
    },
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

/* ---------- 本月現金流：橫向瀑布（CashflowCards） ---------- */

export interface WaterfallBar {
  key: 'income' | 'expense' | 'repayment' | 'net';
  label: string;
  /** 右欄顯示的金額：收入／支出／還款是正數，淨流入帶號 */
  amount: number;
  /** 這一段在軌道上的左緣、右緣（軌道寬的 %，0..100，start ≤ end） */
  start: number;
  end: number;
  /**
   * 從哪一邊長出來：`left` = 從左緣往右（收入、正的淨流入）；`right` = 從右緣
   * 往左（支出、還款是從上一階往下掉，負的淨流入從零線往左）
   */
  grow: 'left' | 'right';
}

export interface Waterfall {
  bars: WaterfallBar[];
  /** 零線在軌道上的位置（%）；全部是 0 時在最左 */
  zero: number;
  /** 刻度含負的那一側（支出＋還款超過收入）→ 要畫零線 */
  negative: boolean;
}

const round2 = (n: number) => Math.round(n * 100) / 100;

/**
 * 收入 → 支出 → 還款 → 淨流入 的橫向瀑布：收入從 0 長到收入；支出是從收入往下
 * 掉到「收入 − 支出」的浮動段；還款再從那裡掉到「收入 − 支出 − 還款」；淨流入
 * 從 0 到淨額。
 *
 * 刻度涵蓋每一階（含 0）：入不敷出時最低一階是負的，零線往右移，淨流入與跨過
 * 零的浮動段延伸到零線左邊。全部是 0 → 每段寬 0、零線在最左。
 */
export function cashflowWaterfall(m: MonthFlow): Waterfall {
  const income = m.income;
  const afterExpense = income - m.expense;
  const net = afterExpense - m.repayment;
  const levels = [0, income, afterExpense, net];
  const lo = Math.min(...levels);
  const span = Math.max(...levels) - lo;
  const pos = (v: number) => (span > 0 ? round2(((v - lo) / span) * 100) : 0);
  const seg = (key: WaterfallBar['key'], label: string, amount: number, from: number, to: number): WaterfallBar => ({
    key,
    label,
    amount,
    start: pos(Math.min(from, to)),
    end: pos(Math.max(from, to)),
    grow: to >= from ? 'left' : 'right',
  });
  return {
    bars: [
      seg('income', '收入', m.income, 0, income),
      seg('expense', '支出', m.expense, income, afterExpense),
      seg('repayment', '還款', m.repayment, afterExpense, net),
      seg('net', '淨流入', m.net, 0, net),
    ],
    zero: pos(0),
    negative: lo < 0,
  };
}
