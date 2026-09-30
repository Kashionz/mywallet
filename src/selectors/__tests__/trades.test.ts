import { describe, expect, it } from 'vitest';
import { hasOtherYears, shownYear, stepYear, yearsWithData } from '../dates';
import {
  brokerDealAmount,
  brokerLotLabel,
  filterTrades,
  realizedPctOf,
  signedAmount,
  summarizeTrades,
  tradeFacts,
  tradeDisplayRows,
  tradePrice,
  tradeYears,
  tradeYearsWithDeals,
  tradesInYear,
} from '../trades';
import { isEtfSymbol, stockPrice } from '../../format';
import type { BrokerDeal, Trade } from '../../types';

const t = (over: Partial<Trade>): Trade => ({
  id: 'x',
  ts: 0,
  date: '2026-09-18',
  side: 'buy',
  symbol: '2330',
  name: '台積電',
  shares: 100,
  price: 1150,
  amount: 115_000,
  fee: 164,
  tax: 0,
  net: 115_164,
  broker: 'sinopac',
  note: '',
  stockId: 's',
  lotId: 'l',
  cashId: 'sp',
  costBasis: null,
  realized: null,
  ...over,
});

/** 設計稿的 7 筆（README 畫面 7） */
const design: Trade[] = [
  t({ id: 'a', date: '2026-09-18', shares: 100, price: 1150, amount: 115_000, fee: 164 }),
  t({
    id: 'b', date: '2026-09-12', side: 'sell', symbol: '2603', name: '長榮', shares: 500, price: 198, amount: 99_000,
    fee: 141, tax: 297, net: 98_562, costBasis: 180.284, realized: 8_420,
  }),
  t({ id: 'c', date: '2026-09-05', symbol: '0050', shares: 800, price: 188, amount: 150_400, fee: 214 }),
  t({ id: 'd', date: '2026-08-28', symbol: '2412', shares: 1000, price: 124, amount: 124_000, fee: 177 }),
  t({ id: 'e', date: '2026-08-20', symbol: '2882', shares: 2000, price: 65, amount: 130_000, fee: 185, broker: 'cathay' }),
  t({ id: 'f', date: '2026-08-11', symbol: '2454', shares: 100, price: 1420, amount: 142_000, fee: 202 }),
  t({ id: 'g', date: '2026-07-30', symbol: '3008', shares: 20, price: 2500, amount: 50_000, fee: 71 }),
];

describe('記帳與永豐成交同表', () => {
  const deal: BrokerDeal = {
    id: 'broker-1', broker: 'sinopac', date: '2026-09-19', ts: 1790114400,
    side: 'sell', symbol: '2603', shares: 37, price: 100.5, orderLot: 'IntradayOdd',
  };

  it('依日期合併、共用年份與買賣篩選，但保留兩種來源', () => {
    const rows = tradeDisplayRows([design[0]!, design[1]!], [deal], '2026', 'all');
    expect(rows.map((row) => row.kind)).toEqual(['broker', 'manual', 'manual']);
    expect(tradeDisplayRows([design[0]!, design[1]!], [deal], '2026', 'sell').map((row) => row.kind))
      .toEqual(['broker', 'manual']);
    expect(tradeDisplayRows([], [deal], '2025', 'all')).toEqual([]);
    expect(tradeYearsWithDeals([], [{ ...deal, date: '2025-12-31' }], '2026')).toEqual(['2026', '2025']);
  });

  it('券商金額只按成交價與股數顯示，費稅不在此補算', () => {
    expect(brokerDealAmount(deal)).toBe(3718.5);
    expect(brokerDealAmount({ ...deal, side: 'buy' })).toBe(-3718.5);
    expect(brokerLotLabel(deal.orderLot)).toBe('盤中零股');
  });
});

describe('年份', () => {
  it('有資料的年份新到舊，今年一定在', () => {
    expect(yearsWithData(['2024-03-01', '2026-01-02', '2024-12-31', 'bad'], '2026')).toEqual(['2026', '2024']);
    expect(tradeYears([], '2026')).toEqual(['2026']);
    expect(tradeYears([t({ date: '2025-05-05' })], '2026')).toEqual(['2026', '2025']);
  });

  it('步進只在有資料的年份之間跳，到頭回 null', () => {
    const years = ['2026', '2024', '2021'];
    expect(stepYear(years, '2026', -1)).toBe('2024');
    expect(stepYear(years, '2024', -1)).toBe('2021');
    expect(stepYear(years, '2021', -1)).toBeNull();
    expect(stepYear(years, '2024', 1)).toBe('2026');
    expect(stepYear(years, '2026', 1)).toBeNull();
    expect(stepYear(years, '1999', 1)).toBeNull();
  });

  it('選的年份已經沒有資料（往年唯一一筆被刪掉）就回到今年，不卡在空年份', () => {
    expect(shownYear(['2026', '2025'], '2025', '2026')).toBe('2025');
    expect(shownYear(['2026'], '2025', '2026')).toBe('2026');
    // 回到今年之後步進器也跟著消失（只剩今年）
    expect(hasOtherYears(['2026'], shownYear(['2026'], '2025', '2026'))).toBe(false);
  });

  it('只有今年可看時不顯示步進器', () => {
    expect(hasOtherYears(['2026'], '2026')).toBe(false);
    expect(hasOtherYears(['2026', '2025'], '2026')).toBe(true);
  });

  it('依交易日（不是記錄時間）切年份', () => {
    const rows = [t({ id: '1', date: '2026-01-01', ts: 1 }), t({ id: '2', date: '2025-12-31', ts: 2e9 })];
    expect(tradesInYear(rows, '2025').map((r) => r.id)).toEqual(['2']);
  });
});

describe('篩選與金額', () => {
  it('買進／賣出篩選', () => {
    expect(filterTrades(design, 'all')).toHaveLength(7);
    expect(filterTrades(design, 'sell').map((r) => r.symbol)).toEqual(['2603']);
    expect(filterTrades(design, 'buy')).toHaveLength(6);
  });

  it('金額：買負賣正，成交金額不含費稅', () => {
    expect(signedAmount(design[0]!)).toBe(-115_000);
    expect(signedAmount(design[1]!)).toBe(99_000);
  });
});

describe('summarizeTrades', () => {
  it('設計稿的 7 筆：手續費 1,154、交易稅 297、淨投入 612,400、已實現 8,420', () => {
    const s = summarizeTrades(design);
    expect(s).toMatchObject({ count: 7, buys: 6, sells: 1, fees: 1_154, taxes: 297, costs: 1_451, netInvested: 612_400 });
    expect(s.realized).toBe(8_420);
    // 報酬率分母 = 500 × 180.284（跟後端 summarize() 一樣）
    expect(s.realizedPct).toBeCloseTo((8_420 / 90_142) * 100, 6);
  });

  it('沒有賣出：已實現是 null 不是 0', () => {
    const s = summarizeTrades(design.filter((r) => r.side === 'buy'));
    expect(s.realized).toBeNull();
    expect(s.realizedPct).toBeNull();
  });

  it('賣出沒有成本資料：有已實現、沒有報酬率', () => {
    const s = summarizeTrades([t({ side: 'sell', realized: 100, costBasis: null })]);
    expect(s.realized).toBe(100);
    expect(s.realizedPct).toBeNull();
  });
});

describe('單筆', () => {
  it('已實現報酬率：已實現 ÷（股數 × 成本價）', () => {
    expect(realizedPctOf(design[1]!)).toBeCloseTo(9.3408, 3);
    expect(realizedPctOf(design[0]!)).toBeNull();
    expect(realizedPctOf(t({ side: 'sell', realized: 10, costBasis: 0 }))).toBeNull();
  });

  it('成交價照跳動單位，但不丟精度', () => {
    expect(tradePrice(1150)).toBe('NT$1,150');
    expect(tradePrice(2500)).toBe('NT$2,500');
    expect(tradePrice(198)).toBe('NT$198.0');
    expect(tradePrice(188)).toBe('NT$188.0');
    expect(tradePrice(65)).toBe('NT$65.0');
    expect(tradePrice(32.15)).toBe('NT$32.15');
    expect(tradePrice(188.05)).toBe('NT$188.05');
    expect(tradePrice(1150.5)).toBe('NT$1,150.5');
    expect(tradePrice(null)).toBe('—');
  });

  it('ETF 一律兩位小數（跟持股表的現價 stockPrice 同一條），但一樣不丟精度', () => {
    expect(tradePrice(188, true)).toBe('NT$188.00');
    expect(tradePrice(188.05, true)).toBe('NT$188.05');
    expect(tradePrice(18.123, true)).toBe('NT$18.123');
    expect(tradePrice(188, true)).toBe(`NT$${stockPrice(188, true)}`);
    expect(tradePrice(1150)).toBe('NT$1,150');
    expect([isEtfSymbol('0050'), isEtfSymbol('00878'), isEtfSymbol('2330'), isEtfSymbol('')]).toEqual([true, true, false, false]);
  });

  it('展開欄位：賣出有交易稅、實收、已實現（帶報酬率與漲跌色）、成本價', () => {
    const facts = tradeFacts(design[1]!, '永豐證券');
    const byKey = Object.fromEntries(facts.map((f) => [f.key, f]));
    expect(facts.map((f) => f.label)).toEqual(['成交金額', '手續費', '交易稅', '實收', '已實現', '成本價', '連動帳戶']);
    expect(byKey.net!.value).toBe('NT$98,562');
    expect(byKey.realized!.value).toBe('+NT$8,420 (+9.34%)');
    expect(byKey.realized!.tone).toBe('up');
    expect(byKey.cost!.value).toBe('NT$180.28');
    expect(byKey.cash).toMatchObject({ value: '永豐證券', text: true });
  });

  it('展開欄位：買進沒有交易稅與已實現；沒連動現金、有備註', () => {
    const facts = tradeFacts(t({ cashId: '', note: '定期定額' }), '');
    expect(facts.map((f) => f.label)).toEqual(['成交金額', '手續費', '實付', '連動帳戶', '備註']);
    expect(facts.find((f) => f.key === 'cash')!.value).toBe('未連動現金');
    expect(facts.find((f) => f.key === 'note')).toMatchObject({ value: '定期定額', text: true });
  });

  it('賣出但舊紀錄沒有已實現：顯示「—」', () => {
    const facts = tradeFacts(t({ side: 'sell', realized: null, costBasis: null }), '');
    expect(facts.find((f) => f.key === 'realized')!.value).toBe('—');
    expect(facts.some((f) => f.key === 'cost')).toBe(false);
  });
});
