import type { Rebalance } from '../../../types';
import { targetPctText } from '../../../selectors/rebalance';

/**
 * 再平衡試算（純函式）：在台股與現金之間搬一筆錢，配置會變成什麼樣。
 *
 * 總資產不變，只是搬家。刻意不算手續費與證交稅 —— 這裡回答的是「該搬多少」，
 * 實收多少在持股頁的賣出試算。金額：正數＝買進台股（現金減少）、負數＝賣出。
 */

export interface SimResult {
  /** 搬完之後 */
  stock: number;
  cash: number;
  stockPct: number;
  cashPct: number;
  /** 搬之前 */
  stockPctNow: number;
  cashPctNow: number;
  /** 搬完離台股目標幾個百分點（絕對值） */
  gap: number;
  /** 搬完落在容許範圍內 */
  withinBand: boolean;
  /** 現金不夠買／持股不夠賣 */
  invalid: 'cash' | 'stock' | null;
}

/** 輸入框的字 → 金額：去掉千分位與空白，其他不合法的字當 0 */
export function parseAmount(raw: string): number {
  const cleaned = raw.replace(/[,\s]/g, '').replace(/^＋|^\+/, '').replace(/^−/, '-');
  if (cleaned === '' || cleaned === '-') return 0;
  const n = Number(cleaned);
  return Number.isFinite(n) ? n : 0;
}

/** 建議的搬移金額：台股要減碼 → 負數、加碼 → 正數、已達標 → 0 */
export function suggestedMove(rebalance: Rebalance): number {
  const row = rebalance.rows.find((r) => r.key === 'stock');
  if (!row || row.action === 'hold') return 0;
  const amt = Math.round(Math.abs(row.amount));
  return row.action === 'add' ? amt : -amt;
}

export function simulate(rebalance: Rebalance, stockValue: number, cashTwd: number, amount: number): SimResult {
  const total = stockValue + cashTwd;
  const pctOf = (v: number) => (total > 0 ? (v / total) * 100 : 0);
  const stock = stockValue + amount;
  const cash = cashTwd - amount;
  const stockPct = pctOf(stock);
  const gap = Math.abs(stockPct - rebalance.targets.stock);
  return {
    stock,
    cash,
    stockPct,
    cashPct: pctOf(cash),
    stockPctNow: pctOf(stockValue),
    cashPctNow: pctOf(cashTwd),
    gap,
    withinBand: gap <= rebalance.band,
    invalid: cash < 0 ? 'cash' : stock < 0 ? 'stock' : null,
  };
}

/** 試算結果的一句話 */
export function simMessage(rebalance: Rebalance, sim: SimResult, amount: number): string {
  const pp = (n: number) => n.toLocaleString('zh-TW', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
  if (amount === 0) return `目前偏離目標 ${pp(Math.abs(sim.stockPctNow - rebalance.targets.stock))} 個百分點。`;
  if (sim.withinBand) return `搬完之後落在目標 ${targetPctText(rebalance.targets.stock)} 的容許範圍內。`;
  return `搬完之後還差目標 ${pp(sim.gap)} 個百分點。`;
}
