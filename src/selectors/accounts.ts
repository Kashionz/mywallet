/**
 * 資金 › 帳戶：某一個現金帳戶的「現金異動」。純函式。
 *
 * 支出流水帳刻意不動現金（沒有帳戶欄位），所以這裡只收**真的會改到這個帳戶
 * 餘額**的紀錄：有連動現金的交易、股利入帳、還款、換匯／轉帳。金額是帳戶
 * 本身的幣別，進帳為正、出帳為負。手動「編輯帳戶」沒有留紀錄，不在這裡。
 */

import { ccyAmount } from '../format';
import type {
  CashRow,
  DividendsResponse,
  FxTransfer,
  FxTransfersResponse,
  RepaymentsResponse,
  Snapshot,
  TradesResponse,
} from '../types';

export type AccountEventKind = 'buy' | 'sell' | 'dividend' | 'repayment' | 'transferOut' | 'transferIn';

export interface AccountEvent {
  key: string;
  kind: AccountEventKind;
  date: string;
  ts: number;
  /** 項目 */
  title: string;
  /** 分類 chip */
  category: string;
  /** 對象：券商、對方帳戶…；沒有就是空字串 */
  counterparty: string;
  /** 帳戶幣別，進帳正、出帳負 */
  amount: number;
  /** 換匯／轉帳可以在這裡編輯刪除（它們沒有別的頁面） */
  transfer?: FxTransfer;
}

export interface AccountLedgers {
  trades: TradesResponse | null;
  dividends: DividendsResponse | null;
  repayments: RepaymentsResponse | null;
  fxTransfers: FxTransfersResponse | null;
}

export function accountEvents(
  cashId: string,
  ledgers: AccountLedgers,
  brokerLabel: (code?: string) => string,
): AccountEvent[] {
  const out: AccountEvent[] = [];

  for (const t of ledgers.trades?.trades ?? []) {
    if (!t.cashId || t.cashId !== cashId) continue;
    const buy = t.side === 'buy';
    out.push({
      key: `trade-${t.id}`,
      kind: buy ? 'buy' : 'sell',
      date: t.date,
      ts: t.ts,
      title: `${t.symbol} ${t.name}`.trim(),
      category: buy ? '買進' : '賣出',
      counterparty: t.broker ? brokerLabel(t.broker) : '',
      amount: buy ? -t.net : t.net,
    });
  }

  for (const d of ledgers.dividends?.dividends ?? []) {
    if (!d.cashId || d.cashId !== cashId) continue;
    out.push({
      key: `div-${d.id}`,
      kind: 'dividend',
      date: d.date,
      ts: d.ts,
      title: `${d.symbol} ${d.name}`.trim(),
      category: '股利',
      counterparty: '',
      amount: d.amount,
    });
  }

  for (const r of ledgers.repayments?.repayments ?? []) {
    if (!r.cashId || r.cashId !== cashId) continue;
    out.push({
      key: `rep-${r.id}`,
      kind: 'repayment',
      date: r.date,
      ts: r.ts,
      title: r.liabilityName,
      category: '還款',
      counterparty: '',
      amount: -r.amount,
    });
  }

  for (const f of ledgers.fxTransfers?.transfers ?? []) {
    const label = f.isFx ? '換匯' : '轉帳';
    if (f.fromCashId === cashId) {
      out.push({
        key: `fx-out-${f.id}`,
        kind: 'transferOut',
        date: f.date,
        ts: f.ts,
        title: f.note || `${label}到 ${f.toInstitution}`,
        category: f.isFx ? '換匯' : '轉出',
        counterparty: f.toInstitution,
        amount: -f.fromAmount,
        transfer: f,
      });
    }
    if (f.toCashId === cashId) {
      out.push({
        key: `fx-in-${f.id}`,
        kind: 'transferIn',
        date: f.date,
        ts: f.ts,
        title: f.note || `${label}自 ${f.fromInstitution}`,
        category: f.isFx ? '換匯' : '轉入',
        counterparty: f.fromInstitution,
        amount: f.toAmount,
        transfer: f,
      });
    }
  }

  // 新的在上面；同一天依記錄時間
  return out.sort((a, b) => (a.date === b.date ? b.ts - a.ts : a.date < b.date ? 1 : -1));
}

export type FlowFilter = 'all' | 'out' | 'in';

export const filterEvents = (events: readonly AccountEvent[], filter: FlowFilter): AccountEvent[] =>
  filter === 'all' ? [...events] : events.filter((e) => (filter === 'out' ? e.amount < 0 : e.amount > 0));

export interface MonthSummary {
  count: number;
  /** 出帳合計（負數或 0） */
  outflow: number;
  inflow: number;
  net: number;
}

/** 某個月（YYYY-MM）的筆數與進出合計 */
export function monthSummary(events: readonly AccountEvent[], month: string): MonthSummary {
  let count = 0;
  let outflow = 0;
  let inflow = 0;
  for (const e of events) {
    if (!e.date.startsWith(month)) continue;
    count += 1;
    if (e.amount < 0) outflow += e.amount;
    else inflow += e.amount;
  }
  return { count, outflow, inflow, net: outflow + inflow };
}

/**
 * 一筆佔這個月進出總額（進帳 ＋ 出帳的絕對值）的比例 ——「佔本月」欄給螢幕報讀器
 * 唸的百分比（畫面上的條是相對這個月最大的那一筆）。那個月沒有進出 → null。
 */
export const monthShare = (amount: number, m: Pick<MonthSummary, 'inflow' | 'outflow'>): number | null => {
  const gross = m.inflow - m.outflow;
  return gross > 0 ? Math.abs(amount) / gross : null;
};

/** 選中的帳戶：id 還在就用它，不在（被刪掉、還沒選過）就第一個 */
export function pickAccount(snap: Snapshot | null, cashId: string | null): CashRow | null {
  const cash = snap?.cash ?? [];
  return cash.find((c) => c.id === cashId) ?? cash[0] ?? null;
}

/** 佔現金：帳戶台幣價值 ÷ 現金總額（台幣） */
export const cashShare = (snap: Snapshot, row: CashRow): number =>
  snap.totals.cashTwd > 0 ? row.twdValue / snap.totals.cashTwd : 0;

export const FLOW_FILTERS = [
  { value: 'all', label: '全部' },
  { value: 'out', label: '支出' },
  { value: 'in', label: '收入' },
] as const satisfies readonly { value: FlowFilter; label: string }[];

/** 帳戶幣別的金額：台幣整數，外幣兩位小數（`format.ccyAmount`，不寫幣別） */
export const inCurrency = (row: CashRow, n: number): string => ccyAmount(n, row.currency, { code: false });

/** 帶正負號（U+2212）的帳戶幣別金額 */
export const signedIn = (row: CashRow, n: number): string =>
  ccyAmount(n, row.currency, { signed: true, code: false });

/** 「台新銀行 · 活存 0021」 */
export const accountTitle = (row: CashRow): string =>
  [row.institution, row.note].filter(Boolean).join(' · ');
