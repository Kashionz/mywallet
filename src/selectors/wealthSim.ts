import type { Snapshot } from '../types';
import { holdingKey } from './allocation';

/**
 * 財富成長與定期定額模擬器（投資 › 成長模擬）的計算引擎。純函式、按月迭代。
 *
 * 兩條主線只差在「閒置資金」那一筆：
 * - 重整配置（reallocated）：閒置資金第 0 個月就依 VT／台股比例投入，之後跟著股市複利；
 * - 維持現狀（statusQuo）：閒置資金留在活存（0.8%），其餘完全相同。
 * 學貸接力兩條都套用 —— 比較的是「閒置資金要不要投入」，不是「要不要還學貸」。
 *
 * 月報酬率用 `(1 + r)^(1/12) − 1`，不用 `r / 12`：後者 12 個月複利下來是 8.30%，
 * 「年化 8%」就不是 8% 了。活存利率同一套換算。
 *
 * 通膨開關：整條序列（含本金）除以 `(1 + i)^年`，換成今天的購買力。
 */

export interface SimLoan {
  monthlyPayment: number;
  /** 剩幾期（月）。第 `remainingMonths + 1` 個月起把月付金接到定期定額 */
  remainingMonths: number;
}

export interface SimParams {
  /** 目前已投資部位的台幣市值，依類別拆開（畫 VT／台股兩條線用） */
  existingTw: number;
  existingUs: number;
  /** 加密貨幣等不屬於兩條線的部位：只算進總市值 */
  existingOther: number;
  idleCash: number;
  monthlyContribution: number;
  /** 定期定額（與閒置資金）分給 VT 的比例 %，其餘給台股 */
  vtSharePercent: number;
  annualReturnRate: number;
  years: number;
  loanRelay: boolean;
  loans: readonly SimLoan[];
  inflation: boolean;
  inflationRate: number;
  /** 活存年利率 %，預設 0.8 */
  cashRate?: number;
}

export interface SimPoint {
  year: number;
  reallocatedTotal: number;
  statusQuoTotal: number;
  vtPosition: number;
  twPosition: number;
  totalPrincipal: number;
}

export interface SimResult {
  points: SimPoint[];
  final: SimPoint;
  /** 期末總報酬率 %（相對累積本金） */
  totalReturnPct: number;
  netGain: number;
  /** 重整配置 − 維持現狀 */
  advantage: number;
  /**
   * 複利黃金交叉年：第一個「當年投資增值 > 當年新增本金」的年度；整段都沒交叉 → null。
   * 第 0 年那筆閒置資金不算「當年新增本金」（它是起點，不是每年的投入）。
   */
  goldenCrossYear: number | null;
}

export const monthlyRate = (annualPct: number): number => Math.pow(1 + annualPct / 100, 1 / 12) - 1;

/** 第 m 個月（1 起算）接力進來的學貸月付合計 */
export function relayAt(loans: readonly SimLoan[], m: number): number {
  let extra = 0;
  for (const l of loans) {
    if (l.remainingMonths > 0 && l.monthlyPayment > 0 && m > l.remainingMonths) extra += l.monthlyPayment;
  }
  return extra;
}

export function runWealthSimulation(p: SimParams): SimResult {
  const years = Math.max(0, Math.round(p.years));
  const rm = monthlyRate(p.annualReturnRate);
  const rc = monthlyRate(p.cashRate ?? 0.8);
  const vtW = Math.min(100, Math.max(0, p.vtSharePercent)) / 100;
  const idle = Math.max(0, p.idleCash);

  // 重整配置：閒置資金第 0 個月就依比例投入
  let vt = p.existingUs + idle * vtW;
  let tw = p.existingTw + idle * (1 - vtW);
  let other = p.existingOther;
  // 維持現狀：原持倉＋定期定額照樣複利，閒置資金放活存
  let sqInvested = p.existingTw + p.existingUs + p.existingOther;
  let sqCash = idle;
  let principal = sqInvested + idle;

  const deflate = (v: number, year: number) =>
    p.inflation ? v / Math.pow(1 + p.inflationRate / 100, year) : v;

  const snap = (year: number): SimPoint => ({
    year,
    reallocatedTotal: deflate(vt + tw + other, year),
    statusQuoTotal: deflate(sqInvested + sqCash, year),
    vtPosition: deflate(vt, year),
    twPosition: deflate(tw, year),
    totalPrincipal: deflate(principal, year),
  });

  const points: SimPoint[] = [snap(0)];
  for (let m = 1; m <= years * 12; m++) {
    vt *= 1 + rm;
    tw *= 1 + rm;
    other *= 1 + rm;
    sqInvested *= 1 + rm;
    sqCash *= 1 + rc;
    // 月底投入
    const c = Math.max(0, p.monthlyContribution) + (p.loanRelay ? relayAt(p.loans, m) : 0);
    vt += c * vtW;
    tw += c * (1 - vtW);
    sqInvested += c;
    principal += c;
    if (m % 12 === 0) points.push(snap(m / 12));
  }

  const final = points[points.length - 1]!;
  const netGain = final.reallocatedTotal - final.totalPrincipal;

  let goldenCrossYear: number | null = null;
  for (let i = 1; i < points.length; i++) {
    const added = points[i]!.totalPrincipal - points[i - 1]!.totalPrincipal;
    const growth = points[i]!.reallocatedTotal - points[i - 1]!.reallocatedTotal - added;
    if (growth > added) {
      goldenCrossYear = points[i]!.year;
      break;
    }
  }

  return {
    points,
    final,
    totalReturnPct: final.totalPrincipal > 0 ? (netGain / final.totalPrincipal) * 100 : 0,
    netGain,
    advantage: final.reallocatedTotal - final.statusQuoTotal,
    goldenCrossYear,
  };
}

/* ---------- 從錢包現況帶預設值 ---------- */

/** 緊急預備金：幾個月的固定支出（含負債月付） */
export const RESERVE_MONTHS = 6;

export interface SimDefaults {
  existingTw: number;
  existingUs: number;
  existingOther: number;
  existingInvested: number;
  /** 台幣現金合計（閒置資金滑桿的上限） */
  twdCash: number;
  /** 每月固定支出（固定支出規則 ＋ 負債月付） */
  monthlyOutflow: number;
  /** 建議保留的緊急預備金 = RESERVE_MONTHS × monthlyOutflow */
  reserve: number;
  /** 預設要投入的閒置資金 = 台幣現金 − 緊急預備金，取到千位、不小於 0 */
  idleCash: number;
  /** 有填剩餘期數與月付的貸款 */
  loans: SimLoan[];
}

/**
 * `fixedMonthlyExpense`：啟用中固定支出規則的每月合計（`monthlyFixed().expense`）；
 * 固定收支那本帳還沒載入時傳 0，預備金就只算負債月付。
 */
export function simDefaults(
  snap: Pick<Snapshot, 'stocks' | 'cash' | 'liabilities'>,
  fixedMonthlyExpense: number,
): SimDefaults {
  let existingTw = 0;
  let existingUs = 0;
  let existingOther = 0;
  for (const s of snap.stocks) {
    const key = holdingKey(s);
    if (key === 'tw_equity') existingTw += s.marketValue;
    else if (key === 'us_equity') existingUs += s.marketValue;
    else existingOther += s.marketValue;
  }
  const twdCash = snap.cash
    .filter((c) => c.currency.toUpperCase() === 'TWD')
    .reduce((sum, c) => sum + c.twdValue, 0);
  const loans: SimLoan[] = snap.liabilities
    .filter((l) => l.kind === 'loan' && l.termMonths > 0 && l.monthlyPayment > 0)
    .map((l) => ({ monthlyPayment: l.monthlyPayment * (l.fxRate || 1), remainingMonths: l.termMonths }));
  const loanPayments = snap.liabilities
    .filter((l) => l.kind === 'loan')
    .reduce((sum, l) => sum + l.monthlyPayment * (l.fxRate || 1), 0);
  const monthlyOutflow = Math.max(0, fixedMonthlyExpense) + loanPayments;
  const reserve = RESERVE_MONTHS * monthlyOutflow;
  const idleCash = Math.max(0, Math.floor((twdCash - reserve) / 1000) * 1000);
  return {
    existingTw,
    existingUs,
    existingOther,
    existingInvested: existingTw + existingUs + existingOther,
    twdCash: Math.max(0, twdCash),
    monthlyOutflow,
    reserve,
    idleCash,
    loans,
  };
}

/** 全球核心線沒有對應持股時的名字 */
export const CORE_FALLBACK = 'VT';

/**
 * 兩條部位線的名稱。
 *
 * 全球核心：持有 VT 就叫 VT；否則用美股裡市值最大的 ETF；都沒有就叫 VT。**不挑個股** ——
 * 這條線代表的是全球分散的核心部位（金額是全部美股加總），拿市值最大的個股（例如
 * SNDK）來命名會讓人以為模擬的是那一檔。台股：市值最大的 ETF，沒有 ETF 才用個股。
 */
export function simLineNames(snap: Pick<Snapshot, 'stocks'>): { us: string; tw: string } {
  const rows = (key: 'us_equity' | 'tw_equity') =>
    snap.stocks.filter((s) => holdingKey(s) === key).sort((a, b) => b.marketValue - a.marketValue);
  const us = rows('us_equity');
  const tw = rows('tw_equity');
  const core = us.find((r) => r.symbol.toUpperCase() === CORE_FALLBACK) ?? us.find((r) => r.isEtf);
  return {
    us: core?.symbol ?? CORE_FALLBACK,
    tw: (tw.find((r) => r.isEtf) ?? tw[0])?.symbol ?? '',
  };
}
