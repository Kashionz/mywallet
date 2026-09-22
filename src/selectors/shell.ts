/**
 * 殼層（第二層清單、情境側欄、手機 hero）要顯示的東西。純函式，不碰 React。
 *
 * 只做「挑出來、排順序、格式化」—— 金額本身都是後端 `compute()` 或流水帳
 * 回來的值，這裡不重算任何損益。
 */

import { money, money2, pct, ratioPct, signed } from '../format';
import type { Group, SubId } from '../nav';
import type {
  DividendRewardsResponse,
  DividendsResponse,
  IncomesResponse,
  RecurringExpensesResponse,
  Snapshot,
  TradesResponse,
} from '../types';
import { categoryColor, categoryShares, monthFlow, type FlowRow } from './cashflow';
import { isoDate, isoMonth } from './dates';
import type { TrendSeries } from './history';
import { liabilityRows } from './recurring';
import { upcomingAside, upcomingItems } from './upcoming';

export type AsideTone = 'default' | 'warn' | 'up' | 'down';

export interface AsideDatum {
  key: string;
  name: string;
  amount: string;
  tone: AsideTone;
  barColor?: string;
  ratio: number;
  sub: string;
  /** 資金群組：這一項對應的現金帳戶 */
  cashId?: string;
  title?: string;
}

export interface ShellLedgers {
  trades: TradesResponse | null;
  dividends: DividendsResponse | null;
  rewards: DividendRewardsResponse | null;
  incomes: IncomesResponse | null;
  recurringExpenses: RecurringExpensesResponse | null;
  /**
   * 四本收支流水帳合併後的列（`cashflow.flowRows`）。任一本還沒回來就是
   * null —— 少一本的月合計是錯的數字，寧可顯示「—」。
   */
  flow?: readonly FlowRow[] | null;
}

export interface AsideSection {
  title: string;
  items: AsideDatum[];
}

export interface GroupShell {
  title: string;
  meta: string;
  /** 群組總額；null = 還沒有資料（顯示「—」） */
  total: number | null;
  /** 總額要不要帶 +/- 號（收支的淨流入） */
  totalSigned: boolean;
  counts: Partial<Record<SubId, string>>;
  /** 情境側欄；多數群組只有一段 */
  asides: AsideSection[];
}

export type BrokerInfo = (code?: string) => { label: string; hasApi: boolean };

const count = (n: number | null | undefined): string | undefined =>
  n === null || n === undefined || n <= 0 ? undefined : String(n);

const tone = (n: number | null | undefined): AsideTone =>
  n === null || n === undefined || n === 0 ? 'default' : n > 0 ? 'up' : 'down';

/** 投資：今日變動最大的四檔（依 |今日損益|）。沒有即時報價的 dayPl 是 null，跳過 */
function topMovers(snap: Snapshot): AsideDatum[] {
  const movers = snap.stocks
    .filter((s): s is typeof s & { dayPl: number } => typeof s.dayPl === 'number' && s.dayPl !== 0)
    .sort((a, b) => Math.abs(b.dayPl) - Math.abs(a.dayPl))
    .slice(0, 4);
  const max = Math.max(1, ...movers.map((s) => Math.abs(s.dayPl)));
  return movers.map((s) => ({
    key: s.id,
    name: `${s.symbol} ${s.name}`,
    amount: signed(s.dayPl),
    tone: tone(s.dayPl),
    ratio: Math.abs(s.dayPl) / max,
    sub: pct(s.changePercent),
  }));
}

/**
 * 投資：券商分佈（依批次 × 現價，佔股票市值）。未標記券商的批次同步時被保護、
 * 不會動，要讓人看得到它的存在。
 */
function brokerSplit(snap: Snapshot, info: BrokerInfo): AsideDatum[] {
  const byBroker = new Map<string, number>();
  for (const r of snap.stocks) {
    for (const l of r.lots) {
      const key = (l.broker ?? '').trim();
      byBroker.set(key, (byBroker.get(key) ?? 0) + l.shares * r.price);
    }
  }
  const slices = [...byBroker.entries()].filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1]);
  const total = slices.reduce((a, [, v]) => a + v, 0) || 1;
  const max = Math.max(1, ...slices.map(([, v]) => v));
  return slices.map(([code, value]) => {
    const b = info(code);
    return {
      key: `broker-${code || 'none'}`,
      name: code ? (b.hasApi ? b.label : `${b.label} · 手動`) : '未指定券商',
      amount: money(value),
      tone: code ? 'default' : 'warn',
      barColor: code ? 'var(--accent)' : 'var(--warn)',
      ratio: value / max,
      sub: ratioPct(value / total),
      title: code ? undefined : '沒有標記券商的批次，跟券商同步時一律不動',
    };
  });
}

/** 資金：每個現金帳戶，進度條 = 台幣價值 ÷ 最大那一個 */
function accounts(snap: Snapshot): AsideDatum[] {
  const max = Math.max(1, ...snap.cash.map((c) => c.twdValue));
  return snap.cash.map((c) => ({
    key: c.id,
    cashId: c.id,
    name: c.institution,
    // 外幣帳戶顯示原幣（帶幣別），滑過去看台幣換算
    amount: c.currency === 'TWD' ? money(c.amount) : `${c.currency} ${money2(c.amount)}`,
    tone: 'default',
    barColor: 'var(--accent-2)',
    ratio: c.twdValue / max,
    sub: c.note || c.currency,
    title: c.currency === 'TWD' ? undefined : `${c.currency} ${c.amount.toLocaleString('zh-TW')}（約台幣 ${money(c.twdValue)}）`,
  }));
}

/** 收支：本月支出分類前四名，進度條 = 金額 ÷ 第一名 */
function monthCategories(flow: readonly FlowRow[], month: string): AsideDatum[] {
  const shares = categoryShares(flow, month).slice(0, 4);
  const top = shares[0]?.amount || 1;
  return shares.map((c, i) => ({
    key: `cat-${c.category}`,
    name: c.category,
    amount: money(c.amount),
    tone: 'default',
    barColor: categoryColor(i),
    ratio: c.amount / top,
    sub: ratioPct(c.share),
  }));
}

export function groupShell(
  group: Group,
  snap: Snapshot | null,
  ledgers: ShellLedgers,
  now: Date,
  brokerInfo: BrokerInfo,
): GroupShell {
  const t = snap?.totals;
  switch (group) {
    case 'overview':
      return {
        title: '總覽',
        meta: isoDate(now),
        total: t ? t.netWorth : null,
        totalSigned: false,
        counts: { holdings: count(snap?.stocks.length) },
        asides: [{ title: '即將發生', items: upcomingAside(upcomingItems(snap, ledgers, now)) }],
      };
    case 'invest': {
      const trades = ledgers.trades?.summary.count;
      const dividendRows =
        (ledgers.dividends?.summary.count ?? 0) + (ledgers.rewards?.summary.count ?? 0);
      const nStocks = snap?.stocks.length ?? 0;
      return {
        title: '投資',
        meta: trades === undefined ? `${nStocks} 檔` : `${nStocks} 檔 · ${trades} 筆`,
        total: t ? t.stockMarketValue : null,
        totalSigned: false,
        counts: {
          holdings: count(nStocks),
          trades: count(trades),
          dividends: ledgers.dividends || ledgers.rewards ? count(dividendRows) : undefined,
        },
        asides: [
          { title: '今日變動最大', items: snap ? topMovers(snap) : [] },
          { title: '券商分佈', items: snap ? brokerSplit(snap, brokerInfo) : [] },
        ],
      };
    }
    case 'funds': {
      const nCash = snap?.cash.length ?? 0;
      const nLia = snap?.liabilities?.length ?? 0;
      return {
        title: '資金',
        meta: `${nCash} 帳戶 · ${nLia} 負債`,
        total: t ? t.cashTwd - t.liabilities : null,
        totalSigned: false,
        counts: { accounts: count(nCash), liabilities: count(nLia) },
        asides: [{ title: '帳戶', items: snap ? accounts(snap) : [] }],
      };
    }
    case 'flow': {
      // 固定收支表的列數：兩種規則 ＋ 從負債推出來的唯讀「還款」列
      const rules =
        (ledgers.incomes?.rules.length ?? 0) +
        (ledgers.recurringExpenses?.rules.length ?? 0) +
        liabilityRows(snap, now).length;
      const month = isoMonth(now);
      const flow = ledgers.flow ?? null;
      const m = flow ? monthFlow(flow, month) : null;
      return {
        title: '收支',
        meta: m ? `${now.getMonth() + 1} 月 · ${m.count} 筆` : `${now.getMonth() + 1} 月`,
        total: m ? m.net : null,
        totalSigned: true,
        counts: {
          ledger: m ? count(m.count) : undefined,
          recurring: ledgers.incomes || ledgers.recurringExpenses ? count(rules) : undefined,
        },
        asides: [{ title: '本月分類', items: flow ? monthCategories(flow, month) : [] }],
      };
    }
  }
}

export interface HeroDatum {
  eyebrow: string;
  big: number | null;
  bigSigned: boolean;
  kpis: { key: string; value: string; caption: string; tone?: 'up' | 'down' | 'flat' }[];
}

const trendTone = (n: number | null | undefined): 'up' | 'down' | 'flat' =>
  n === null || n === undefined || Math.abs(n) < 1e-9 ? 'flat' : n > 0 ? 'up' : 'down';

export interface HeroContext {
  /** 90 天的走勢（`trendSeries(points, '90D')`）；還沒抓到 → null，不顯示那個 KPI */
  trend90?: Pick<TrendSeries, 'delta' | 'pct' | 'basis'> | null;
  /** 同 {@link ShellLedgers.flow} */
  flow?: readonly FlowRow[] | null;
}

/** 90 天變化的 KPI。區間變化用的是總資產（那段期間還沒有淨資產欄位）時要講出來 */
function trendKpi(trend: HeroContext['trend90']): HeroDatum['kpis'] {
  if (!trend || trend.delta === null) return [];
  const label = trend.basis === 'total' ? '90 天 總資產' : '90 天';
  return [
    {
      key: 'trend',
      value: signed(trend.delta),
      caption: trend.pct === null ? label : `${label} ${pct(trend.pct)}`,
      tone: trendTone(trend.delta),
    },
  ];
}

/** 手機 hero：每個群組一組主數字 ＋ 兩個 KPI */
export function mobileHero(group: Group, snap: Snapshot | null, now: Date, ctx: HeroContext = {}): HeroDatum {
  const t = snap?.totals;
  switch (group) {
    case 'overview':
      return {
        eyebrow: '淨資產 · TWD',
        big: t ? t.netWorth : null,
        bigSigned: false,
        kpis: t
          ? [
              { key: 'day', value: signed(t.dayPl), caption: `今日 ${pct(t.dayPlPct)}`, tone: trendTone(t.dayPl) },
              ...trendKpi(ctx.trend90),
            ]
          : [],
      };
    case 'invest':
      return {
        eyebrow: '投資 · 市值',
        big: t ? t.stockMarketValue : null,
        bigSigned: false,
        kpis: t
          ? [
              {
                key: 'pl',
                value: signed(t.unrealized),
                caption: `未實現 ${pct(t.unrealizedPct)}`,
                tone: trendTone(t.unrealized),
              },
              { key: 'day', value: signed(t.dayPl), caption: `今日 ${pct(t.dayPlPct)}`, tone: trendTone(t.dayPl) },
            ]
          : [],
      };
    case 'funds':
      return {
        eyebrow: '資金 · 可動用',
        big: t ? t.cashTwd - t.liabilities : null,
        bigSigned: false,
        kpis: t
          ? [
              { key: 'cash', value: money(t.cashTwd), caption: '現金' },
              { key: 'lia', value: t.liabilities ? `−${money(t.liabilities)}` : '0', caption: '負債' },
            ]
          : [],
      };
    case 'flow': {
      const m = ctx.flow ? monthFlow(ctx.flow, isoMonth(now)) : null;
      return {
        eyebrow: `收支 · ${now.getFullYear()} 年 ${now.getMonth() + 1} 月`,
        big: m ? m.net : null,
        bigSigned: true,
        kpis: m
          ? [
              { key: 'income', value: money(m.income), caption: '收入' },
              { key: 'expense', value: money(m.expense), caption: '支出' },
            ]
          : [],
      };
    }
  }
}
