/**
 * 殼層（第二層清單、情境側欄、手機 hero）要顯示的東西。純函式，不碰 React。
 *
 * 只做「挑出來、排順序、格式化」—— 金額本身都是後端 `compute()` 或流水帳
 * 回來的值，這裡不重算任何損益。
 */

import { twdMoney, money2, pct, ratioPct, twdSigned } from '../format';
import type { Group, SubId } from '../nav';
import type {
  DividendRewardsResponse,
  DividendsResponse,
  IncomesResponse,
  RecurringExpensesResponse,
  RepaymentsResponse,
  Snapshot,
  TradesResponse,
} from '../types';
import { cashShare } from './accounts';
import { categoryColor, categoryShares, monthFlow, monthLabel, type FlowRow } from './cashflow';
import { isoDate, isoMonth, isoYear } from './dates';
import { dividendView } from './dividends';
import type { TrendSeries } from './history';
import { holdingCostTotals, dayPlKnown, trendOf } from './holdings';
import { liabilityRows } from './recurring';
import { tradesInYear } from './trades';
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
  /** 資金 › 還款紀錄的筆數。省略 = 還沒讀（筆數不顯示） */
  repayments?: RepaymentsResponse | null;
  /**
   * 四本收支流水帳合併後的列（`cashflow.flowRows`）。任一本還沒回來就是
   * null —— 少一本的月合計是錯的數字，寧可顯示「—」。
   */
  flow?: readonly FlowRow[] | null;
  /** 讀取失敗的帳（「即將發生」的佔位要說「讀取失敗」而不是「讀取中…」） */
  failed?: { rewards?: boolean; incomes?: boolean };
}

export interface AsideSection {
  title: string;
  items: AsideDatum[];
  /** 清單是空的時候那一行字；省略 = 什麼都不放 */
  empty?: string;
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

/**
 * 投資：今日變動最大的四檔 —— 漲最多的兩檔 ＋ 跌最多的兩檔（README 側欄就是
 * 兩漲兩跌）。某一邊不到兩檔時由另一邊依 |今日損益| 補滿，最後依 |今日損益|
 * 由大到小排。沒有即時報價的 dayPl 是 null，跳過。
 */
export function topMovers(snap: Pick<Snapshot, 'stocks'>): AsideDatum[] {
  const quoted = snap.stocks.filter(
    (s): s is typeof s & { dayPl: number } => typeof s.dayPl === 'number' && s.dayPl !== 0,
  );
  const byAbs = (a: { dayPl: number }, b: { dayPl: number }) => Math.abs(b.dayPl) - Math.abs(a.dayPl);
  const gainers = quoted.filter((s) => s.dayPl > 0).sort(byAbs);
  const losers = quoted.filter((s) => s.dayPl < 0).sort(byAbs);
  const picked = [...gainers.slice(0, 2), ...losers.slice(0, 2)];
  const rest = [...gainers.slice(2), ...losers.slice(2)].sort(byAbs);
  const movers = [...picked, ...rest.slice(0, Math.max(0, 4 - picked.length))].sort(byAbs);
  const max = Math.max(1, ...movers.map((s) => Math.abs(s.dayPl)));
  return movers.map((s) => ({
    key: s.id,
    name: `${s.symbol} ${s.name}`,
    amount: twdSigned(s.dayPl),
    tone: tone(s.dayPl),
    ratio: Math.abs(s.dayPl) / max,
    sub: pct(s.changePercent),
  }));
}

/** 「今日變動最大」是空的時候那一行字：沒有持股、沒有報價、還是真的都沒動 */
function moversEmpty(snap: Snapshot): string {
  if (snap.stocks.length === 0) return '還沒有持股';
  return dayPlKnown(snap.stocks) ? '今日沒有變動' : '沒有即時報價';
}

/**
 * 投資：券商分佈（依批次 × 現價，佔股票市值）。未標記券商的批次同步時被保護、
 * 不會動，要讓人看得到它的存在。
 */
function brokerSplit(snap: Snapshot, info: BrokerInfo, hideAmounts = false): AsideDatum[] {
  const byBroker = new Map<string, number>();
  for (const r of snap.stocks) {
    for (const l of r.lots) {
      const key = (l.broker ?? '').trim();
      // marketValue 已換算成台幣；USD 持股不能直接拿原幣現價相加。
      const twdValue = r.shares > 0 ? (r.marketValue * l.shares) / r.shares : 0;
      byBroker.set(key, (byBroker.get(key) ?? 0) + twdValue);
    }
  }
  const slices = [...byBroker.entries()].filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1]);
  const total = slices.reduce((a, [, v]) => a + v, 0) || 1;
  const max = Math.max(1, ...slices.map(([, v]) => v));
  return slices.map(([code, value]) => {
    const b = info(code);
    return {
      key: `broker-${code || 'none'}`,
      name: code ? (b.hasApi || code === 'binance' ? b.label : `${b.label} · 手動`) : '未指定券商',
      // 設定「持股只看 %」：這裡的金額就是各券商的市值，改成只寫佔比
      amount: hideAmounts ? ratioPct(value / total) : twdMoney(value),
      tone: code ? 'default' : 'warn',
      barColor: code ? 'var(--accent)' : 'var(--warn)',
      ratio: value / max,
      sub: hideAmounts ? '' : ratioPct(value / total),
      title: code ? undefined : '沒有標記券商的批次，跟券商同步時一律不動',
    };
  });
}

/** 資金：每個現金帳戶的台幣價值佔現金總額的比例 */
function accounts(snap: Snapshot): AsideDatum[] {
  return snap.cash.map((c) => {
    const share = cashShare(snap, c);
    return {
      key: c.id,
      cashId: c.id,
      name: c.institution,
      // 外幣帳戶顯示原幣（帶幣別），滑過去看台幣換算
      amount: c.currency === 'TWD' ? twdMoney(c.amount) : `${c.currency} ${money2(c.amount)}`,
      tone: 'default',
      barColor: 'var(--accent-2)',
      ratio: share,
      sub: ratioPct(share),
      title: c.currency === 'TWD' ? undefined : `${c.currency} ${c.amount.toLocaleString('zh-TW')}（約台幣 ${twdMoney(c.twdValue)}）`,
    };
  });
}

/** 收支：本月支出分類前四名，進度條 = 金額 ÷ 第一名 */
function monthCategories(flow: readonly FlowRow[], month: string): AsideDatum[] {
  const shares = categoryShares(flow, month).slice(0, 4);
  const top = shares[0]?.amount || 1;
  return shares.map((c, i) => ({
    key: `cat-${c.category}`,
    name: c.category,
    amount: twdMoney(c.amount),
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
  opts: { hideHoldingAmounts?: boolean } = {},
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
        asides: [
          {
            title: '即將發生',
            items: upcomingAside(upcomingItems(snap, ledgers, now)),
            // 帳還沒讀到時清單裡有佔位列，所以空的就真的是沒事
            empty: snap ? '近期沒有待辦' : undefined,
          },
        ],
      };
    case 'invest': {
      // 筆數跟頁面講的是同一群：交易紀錄與股息預設看**今年**（hero 也是今年），
      // 這裡不能數全部年份 —— 1 月 1 日側欄說 7 筆、頁面說今年 0 筆就對不上了。
      const year = isoYear(now);
      const trades = ledgers.trades ? tradesInYear(ledgers.trades.trades, year).length : undefined;
      // 股息 = 今年入帳 ＋ 目前待領。兩本帳都讀到才數：少一本的筆數是錯的數字
      const dv =
        ledgers.dividends && ledgers.rewards
          ? dividendView(ledgers.dividends.dividends, ledgers.rewards.rewards, year, year)
          : null;
      const dividendRows = dv ? (dv.receivedCount ?? 0) + (dv.pendingCount ?? 0) : undefined;
      // snapshot 還沒回來（或讀取失敗）時檔數是未知，不是 0 檔
      const nStocks = snap ? snap.stocks.length : null;
      return {
        title: '投資',
        meta: nStocks === null ? '—' : trades === undefined ? `${nStocks} 檔` : `${nStocks} 檔 · ${trades} 筆`,
        total: t ? t.stockMarketValue : null,
        totalSigned: false,
        counts: {
          holdings: count(nStocks),
          trades: count(trades),
          dividends: count(dividendRows),
        },
        asides: [
          {
            title: '今日變動最大',
            items: snap ? topMovers(snap) : [],
            empty: snap ? moversEmpty(snap) : undefined,
          },
          { title: '券商分佈', items: snap ? brokerSplit(snap, brokerInfo, opts.hideHoldingAmounts) : [] },
        ],
      };
    }
    case 'funds': {
      // 同投資：沒有 snapshot 時帳戶數與負債數是未知，不是 0
      const nCash = snap ? snap.cash.length : null;
      const nLia = snap ? (snap.liabilities?.length ?? 0) : null;
      return {
        title: '資金',
        meta: snap ? `${nCash} 帳戶 · ${nLia} 負債` : '—',
        total: t ? t.cashTwd - t.liabilities : null,
        totalSigned: false,
        counts: {
          accounts: count(nCash),
          liabilities: count(nLia),
          repayments: count(ledgers.repayments ? ledgers.repayments.repayments.length : undefined),
        },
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
          // 兩種規則都讀到才數（跟股息一樣，少一本的筆數不顯示）
          recurring: ledgers.incomes && ledgers.recurringExpenses ? count(rules) : undefined,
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

export interface HeroContext {
  /** 90 天的走勢（`trendSeries(points, '90D')`）；還沒抓到 → null，KPI 顯示「—」 */
  trend90?: Pick<TrendSeries, 'delta' | 'pct' | 'basis'> | null;
  /** 同 {@link ShellLedgers.flow} */
  flow?: readonly FlowRow[] | null;
  /**
   * 收支群組正在看的月（YYYY-MM，流水與分類共用的那一份）。省略 = 本月。
   * hero 講的月要跟下面的清單同一個 —— 翻到 8 月時 hero 還寫 9 月的合計，
   * 等於畫面上方跟下方各說各話。
   */
  flowMonth?: string;
  /** 設定「持股只看 %」：未實現損益只給 %，不給金額 */
  hideHoldingAmounts?: boolean;
}

/**
 * 90 天變化的 KPI。區間變化用的是總資產（那段期間還沒有淨資產欄位）時要講出來。
 * 還沒抓到或算不出來一樣留著這一格、顯示「—」（跟桌機 hero 一樣）—— 拿掉的話
 * 資料回來那一刻 hero 會長高，把下面的分頁往下推。
 */
function trendKpi(trend: HeroContext['trend90']): HeroDatum['kpis'][number] {
  if (!trend || trend.delta === null) return { key: 'trend', value: '—', caption: '90 天', tone: 'flat' };
  const label = trend.basis === 'total' ? '90 天 總資產' : '90 天';
  return {
    key: 'trend',
    value: twdSigned(trend.delta),
    caption: trend.pct === null ? label : `${label} ${pct(trend.pct)}`,
    tone: trendOf(trend.delta),
  };
}

/**
 * 手機 hero：每個群組一組主數字 ＋ 兩個 KPI。
 *
 * **KPI 的格子永遠都在**，資料還沒有時值是「—」、說明照寫 —— 跟桌機的 WbHero
 * 一樣。不這樣做的話 hero 的高度會在資料回來時改變，分頁與卡片跟著跳。
 */
export function mobileHero(group: Group, snap: Snapshot | null, now: Date, ctx: HeroContext = {}): HeroDatum {
  const t = snap?.totals;
  const costPl = snap ? holdingCostTotals(snap) : { amount: null, pct: null };
  switch (group) {
    case 'overview':
      return {
        eyebrow: '淨資產 · TWD',
        big: t ? t.netWorth : null,
        bigSigned: false,
        kpis: [
          snap && t && dayPlKnown(snap.stocks)
            ? { key: 'day', value: twdSigned(t.dayPl), caption: `今日 ${pct(t.dayPlPct)}`, tone: trendOf(t.dayPl) }
            : { key: 'day', value: '—', caption: '今日', tone: 'flat' },
          trendKpi(t ? ctx.trend90 : null),
        ],
      };
    case 'invest':
      return {
        eyebrow: '投資 · 市值',
        big: t ? t.stockMarketValue : null,
        bigSigned: false,
        kpis: t
          ? [
              ctx.hideHoldingAmounts
                ? {
                    key: 'pl',
                    value: costPl.pct === null ? '—' : pct(costPl.pct),
                    caption: '未實現損益',
                    tone: trendOf(costPl.pct),
                  }
                : {
                    key: 'pl',
                    value: twdSigned(costPl.amount),
                    caption: costPl.pct === null ? '未實現損益' : `未實現損益 ${pct(costPl.pct)}`,
                    tone: trendOf(costPl.amount),
                  },
            ]
          : [
              { key: 'pl', value: '—', caption: '未實現損益' },
            ],
      };
    case 'funds':
      return {
        eyebrow: '資金 · 可動用',
        big: t ? t.cashTwd - t.liabilities : null,
        bigSigned: false,
        kpis: [
          { key: 'cash', value: t ? twdMoney(t.cashTwd) : '—', caption: '現金' },
          { key: 'lia', value: t ? (t.liabilities ? `−${twdMoney(t.liabilities)}` : twdMoney(0)) : '—', caption: '負債' },
        ],
      };
    case 'flow': {
      const month = ctx.flowMonth ?? isoMonth(now);
      const m = ctx.flow ? monthFlow(ctx.flow, month) : null;
      return {
        eyebrow: `收支 · ${monthLabel(month, true)}`,
        big: m ? m.net : null,
        bigSigned: true,
        kpis: [
          { key: 'income', value: m ? twdMoney(m.income) : '—', caption: '收入' },
          { key: 'expense', value: m ? twdMoney(m.expense) : '—', caption: '支出' },
        ],
      };
    }
  }
}
