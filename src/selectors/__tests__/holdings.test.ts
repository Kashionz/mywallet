import { describe, expect, it } from 'vitest';
import {
  DEFAULT_HOLD_SORT,
  holdingCostPl,
  holdingCostTotals,
  dayPlKnown,
  dailyCandle,
  holdingDayPlPct,
  holdingViews,
  sellTotals,
  nextSort,
  sortHoldings,
  sparkPath,
  toneClass,
  trendOf,
  type HoldSort,
} from '../holdings';
import { avgPrice, pct, ratioPct, stockPrice } from '../../format';
import type { Snapshot, StockRow } from '../../types';

// README 畫面 6 的七檔
const RAW: [string, number, number, number, number | null, number][] = [
  // symbol, shares, marketValue, unrealized, dayPl, dividends
  ['2330', 500, 590_000, 50_000, 4_000, 0],
  ['2603', 1_000, 205_000, -31_000, 2_500, 0],
  ['0050', 800, 158_400, 8_000, 960, 2_400],
  ['2882', 2_000, 137_000, 7_000, -600, 2_600],
  ['2454', 100, 131_000, -11_000, -1_300, 0],
  ['2412', 1_000, 128_000, 4_000, 200, 0],
  ['3008', 20, 46_200, -3_800, -180, 0],
];

const rows: StockRow[] = RAW.map(([symbol, shares, marketValue, unrealized, dayPl, dividends]) => ({
  id: symbol,
  symbol,
  shares,
  marketValue,
  unrealized,
  unrealizedPct: unrealized / (marketValue - unrealized) * 100,
  hasLivePrice: true,
  dayPl,
  dividends,
}) as unknown as StockRow);

const codes = (sort: HoldSort) => sortHoldings(rows, sort).map((r) => r.symbol);

describe('trendOf', () => {
  it('正 up、負 down、0／缺值 flat', () => {
    expect([trendOf(5), trendOf(-1), trendOf(0), trendOf(null), trendOf(undefined), trendOf(Number.NaN)]).toEqual([
      'up',
      'down',
      'flat',
      'flat',
      'flat',
      'flat',
    ]);
    // className 的尾巴：flat 與沒有 tone 不加；warn 照加（不是漲跌，但同一條路徑）
    expect([toneClass('up'), toneClass('down'), toneClass('warn'), toneClass('flat'), toneClass(undefined)]).toEqual([
      ' up',
      ' down',
      ' warn',
      '',
      '',
    ]);
  });
});

describe('holdingDayPlPct', () => {
  it('以昨日市值為分母，與合計今日損益百分比一致', () => {
    expect(pct(holdingDayPlPct(rows[0]!))).toBe('+0.68%');
    expect(pct(holdingDayPlPct(rows[3]!))).toBe('−0.44%');
  });

  it('缺少報價顯示未知；分母為零依後端規則回傳零', () => {
    expect(holdingDayPlPct({ dayPl: null, marketValue: 100 })).toBeNull();
    expect(holdingDayPlPct({ dayPl: 100, marketValue: 100 })).toBe(0);
  });
});

describe('持股排序狀態機', () => {
  it('預設市值降冪', () => {
    expect(DEFAULT_HOLD_SORT).toEqual({ key: 'mv', dir: -1 });
    expect(codes(DEFAULT_HOLD_SORT)).toEqual(['2330', '2603', '0050', '2882', '2454', '2412', '3008']);
  });

  it('換欄以降冪開始、同欄再點反轉', () => {
    const qty = nextSort(DEFAULT_HOLD_SORT, 'qty');
    expect(qty).toEqual({ key: 'qty', dir: -1 });
    // 同股數保持原本順序（2603 在 2412 前面）
    expect(codes(qty)).toEqual(['2882', '2603', '2412', '0050', '2330', '2454', '3008']);
    const qtyUp = nextSort(qty, 'qty');
    expect(qtyUp).toEqual({ key: 'qty', dir: 1 });
    expect(codes(qtyUp)).toEqual(['3008', '2454', '2330', '0050', '2603', '2412', '2882']);
    expect(nextSort(qtyUp, 'mv')).toEqual({ key: 'mv', dir: -1 });
  });

  it('已移除的今日損益排序狀態退回市值排序，不讓熱更新後的表格出錯', () => {
    expect(codes({ key: 'day', dir: -1 } as unknown as HoldSort)).toEqual(codes(DEFAULT_HOLD_SORT));
  });

  it('代號用字串比：0 開頭的 ETF 代號排在前面', () => {
    const etfs = ['2330', '009816', '0050', '006208', '3008', '00878'].map(
      (symbol) => ({ id: symbol, symbol }) as unknown as StockRow,
    );
    expect(sortHoldings(etfs, { key: 'code', dir: 1 }).map((r) => r.symbol)).toEqual([
      '0050',
      '006208',
      '00878',
      '009816',
      '2330',
      '3008',
    ]);
  });

  it('代號第一次點由小到大（箭頭 ↑），再點反過來', () => {
    const code = nextSort(DEFAULT_HOLD_SORT, 'code');
    expect(code).toEqual({ key: 'code', dir: 1 });
    expect(codes(code)).toEqual(['0050', '2330', '2412', '2454', '2603', '2882', '3008']);
    expect(codes(nextSort(code, 'code'))).toEqual(['3008', '2882', '2603', '2454', '2412', '2330', '0050']);
  });

  it('未實現損益與已領息', () => {
    expect(codes({ key: 'pl', dir: -1 })[0]).toBe('2330');
    expect(codes({ key: 'pl', dir: 1 })[0]).toBe('2603');
    expect(codes({ key: 'div', dir: -1 }).slice(0, 2)).toEqual(['2882', '0050']);
  });

  it('沒有報價（成本損益未知）不管升降冪都排最後', () => {
    const withNull = [...rows, { id: 'x', symbol: '9999', dayPl: null } as unknown as StockRow];
    expect(sortHoldings(withNull, { key: 'pl', dir: -1 }).at(-1)!.symbol).toBe('9999');
    expect(sortHoldings(withNull, { key: 'pl', dir: 1 }).at(-1)!.symbol).toBe('9999');
  });
});

describe('holdingViews', () => {
  const snap = {
    stocks: rows,
    totals: { total: 1_895_600 },
    sparklines: { '2330': [1040, 1062, 1055, 1090, 1120, 1148, 1180], '2603': [236, 205], '0050': [198] },
  } as unknown as Snapshot;

  it('佔比 = 市值 ÷ 總資產', () => {
    const [tsmc] = holdingViews(snap, rows);
    expect(ratioPct(tsmc!.weight)).toBe('31.1%');
  });

  it('7 日資料只決定明細走勢線顏色；少於 2 點不畫線', () => {
    const [tsmc, evergreen, etf, cathay] = holdingViews(snap, rows);
    expect(tsmc!.sparkTrend).toBe('up');
    expect(evergreen!.sparkTrend).toBe('down');
    expect(etf!.spark).toBeNull();
    expect(cathay!.spark).toBeNull();
  });

  it('起點為零時走勢方向未知', () => {
    const invalid = { ...snap, sparklines: { '2330': [0, 100] } } as Snapshot;
    const [tsmc] = holdingViews(invalid, [rows[0]!]);
    expect(tsmc!.sparkTrend).toBe('flat');
  });

  it('sparkPath 上下留白、水平線置中', () => {
    expect(sparkPath([1, 2], 72, 20, 2.5)).toBe('M0.0,17.5 L72.0,2.5');
    expect(sparkPath([5, 5, 5], 10, 20, 2)).toBe('M0.0,10.0 L5.0,10.0 L10.0,10.0');
    expect(sparkPath([1], 10, 10, 1)).toBe('');
  });
});

describe('dailyCandle', () => {
  const row = {
    hasLivePrice: true, price: 105, previousClose: 100, openPrice: 102,
    highPrice: 108, lowPrice: 99, changePercent: 5,
  } as StockRow;

  it('用開高低現價畫日 K，百分比相對昨收', () => {
    expect(dailyCandle(row)).toEqual({ open: 102, high: 108, low: 99, close: 105, changePct: 5, trend: 'up' });
    expect(pct(dailyCandle(row)!.changePct)).toBe('+5.00%');
  });

  it('缺少開高低時用昨收與現價補足；沒有單日報價時不畫', () => {
    expect(dailyCandle({ ...row, openPrice: null, highPrice: null, lowPrice: null, changePercent: null })).toEqual({
      open: 100, high: 105, low: 100, close: 105, changePct: 5, trend: 'up',
    });
    expect(dailyCandle({ ...row, hasLivePrice: false })).toBeNull();
    expect(dailyCandle({ ...row, openPrice: null, previousClose: null })).toBeNull();
  });

  it('現價低於開盤但高於昨收時，K 棒與百分比都顯示上漲', () => {
    expect(dailyCandle({ ...row, openPrice: 110 })).toMatchObject({
      high: 110, close: 105, changePct: 5, trend: 'up',
    });
  });
});

describe('單日 K 棒顏色依昨收', () => {
  it.each([
    [110, 100, 105, 5, 'up'],
    [90, 110, 105, -4.55, 'down'],
    [90, 105, 105, 0, 'flat'],
  ])('開盤 %s、昨收 %s、現價 %s：顏色與單日漲幅一致', (openPrice, previousClose, price, changePercent, trend) => {
    expect(dailyCandle({ hasLivePrice: true, openPrice, previousClose, price, changePercent } as StockRow))
      .toMatchObject({ open: openPrice, close: price, changePct: changePercent, trend });
  });

  it('沒有昨收或單日漲幅時用中性色，不以開盤推測單日漲跌', () => {
    expect(dailyCandle({ hasLivePrice: true, openPrice: 100, price: 105 } as StockRow))
      .toMatchObject({ changePct: null, trend: 'flat' });
  });
});

describe('股價格式跟著跳動單位', () => {
  it.each([
    [1180, '1,180'],
    [580, '580'],
    [205, '205.0'],
    [68.5, '68.5'],
    [32.15, '32.15'],
    [2310, '2,310'],
  ])('%s → %s', (n, s) => {
    expect(stockPrice(n)).toBe(s);
  });

  it('ETF 一律兩位小數', () => {
    expect(stockPrice(198.05, true)).toBe('198.05');
    expect(stockPrice(198, true)).toBe('198.00');
  });

  it('均價最多一位小數', () => {
    expect(avgPrice(540_000 / 500)).toBe('1,080');
    expect(avgPrice(130_000 / 2_000)).toBe('65');
    expect(avgPrice(36.874)).toBe('36.9');
  });
});

describe('dayPlKnown：今日損益算不算得出來', () => {
  it('有一檔有數字就算得出來；全部 null（沒有行情）就算不出來；沒持股是 0', () => {
    expect(dayPlKnown(rows)).toBe(true);
    expect(dayPlKnown(rows.map((r) => ({ ...r, dayPl: null })))).toBe(false);
    expect(dayPlKnown([{ dayPl: null }, { dayPl: 0 }])).toBe(true);
    expect(dayPlKnown([])).toBe(true);
  });
});

describe('sellTotals：全部賣出試算只加總後端的逐檔費用，不在前端算費率', () => {
  it('手續費／證交稅逐檔加總；實收淨額與損益用後端總計', () => {
    const snap = {
      stocks: [
        { sellFee: 841, sellTax: 1_770 },
        { sellFee: 292, sellTax: 615 },
      ],
      totals: { netProceeds: 790_482, netUnrealized: 46_482, netUnrealizedPct: 6.25 },
    } as unknown as Snapshot;
    expect(sellTotals(snap)).toEqual({
      fee: 1_133,
      tax: 2_385,
      netProceeds: 790_482,
      netUnrealized: 46_482,
      netUnrealizedPct: 6.25,
    });
  });
});

describe('依買進成本計算未實現損益', () => {
  it('今日行情大漲仍可能低於買進成本；不加入已領股息', () => {
    const row = { hasLivePrice: true, unrealized: -27, unrealizedPct: -0.14, dayPl: 1200, dividends: 300, totalPl: 273 };
    expect(holdingCostPl(row)).toEqual({ amount: -27, pct: -0.14 });
  });
  it('沒有行情時不是零；缺少任一檔行情時合計也是未知', () => {
    const row = { hasLivePrice: false, unrealized: 0, unrealizedPct: 0 };
    expect(holdingCostPl(row)).toEqual({ amount: null, pct: null });
    expect(holdingCostTotals({ stocks: [row], totals: { unrealized: 0, unrealizedPct: 0 } } as Snapshot)).toEqual({ amount: null, pct: null });
    expect(holdingCostTotals({ stocks: [], totals: { unrealized: 0, unrealizedPct: 0 } } as unknown as Snapshot)).toEqual({ amount: 0, pct: 0 });
  });
});
