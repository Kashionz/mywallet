import { describe, expect, it } from 'vitest';
import { designData } from '../../../e2e/fixtures/design-data';
import { UPCOMING_LIMIT, upcomingAside, upcomingItems, type UpcomingLedgers } from '../upcoming';
import type { DividendReward, Liability, Snapshot } from '../../types';

const NOW = new Date(2026, 8, 22, 12, 0, 0); // 2026-09-22 本地時間

const design: UpcomingLedgers = { rewards: designData.dividendRewards, incomes: designData.incomes };

const lia = (p: Partial<Liability>): Liability =>
  ({
    id: 'l1',
    kind: 'loan',
    institution: '貸款',
    currency: 'TWD',
    balance: 100_000,
    rate: 0,
    monthlyPayment: 5_000,
    termMonths: 0,
    dueDay: 10,
    cashId: '',
    dueAckDate: '',
    fxRate: 1,
    twdValue: 100_000,
    note: '',
    due: { tracked: true, dueDate: '2026-09-10', paid: true, pending: false, suggested: 5_000 },
    ...p,
  }) as Liability;

const snapWith = (liabilities: Liability[]): Snapshot => ({ liabilities }) as unknown as Snapshot;

const reward = (id: string, symbol: string, amount: number): DividendReward => ({
  id,
  ts: 0,
  stockId: `s-${symbol}`,
  symbol,
  name: symbol,
  amount,
  note: '',
});

/** 兩本帳都讀到了、都是空的（負債的測試不想看到「讀取中」的佔位） */
const NONE: UpcomingLedgers = {
  rewards: { rewards: [], summary: { count: 0, totalAmount: 0 } },
  incomes: { ...designData.incomes!, rules: [], occurrences: [], due: [] },
};
/** 兩本帳都還沒讀到 */
const LOADING: UpcomingLedgers = { rewards: null, incomes: null };

describe('設計稿資料集', () => {
  const items = upcomingItems(designData.snapshot, design, NOW);

  it('設計稿的四筆：快到期的信用卡 → 兩筆待領股利（備註裡的發放日）→ 薪資', () => {
    expect(items.map((i) => [i.kind, i.name, i.amount, i.date, i.sub, i.warn])).toEqual([
      ['liability', '信用卡', 28_457, '2026-10-05', '10/05 · 13 天後', true],
      ['reward', '2330 股利', 3_500, '2026-09-25', '09/25 · 3 天後', false],
      ['reward', '2412 股利', 4_000, '2026-10-12', '10/12 · 20 天後', false],
      ['income', '薪資', 68_000, '2026-10-05', '10/05 · 固定收入', false],
    ]);
  });

  it('學貸本期（9/10）已繳、下一期 18 天後：沒有事要做，不列', () => {
    const all = upcomingItems(designData.snapshot, design, NOW, 10);
    expect(all.some((i) => i.name === '學貸')).toBe(false);
  });

  it('信用卡本期（9/05）已繳：下一期金額是未償餘額，不是 pending', () => {
    expect(items[0]).toMatchObject({ pending: false, days: 13 });
    expect(items[0]!.liability?.kind).toBe('card');
  });

  it('側欄：信用卡亮提醒色，股利的條相對最大那一筆，薪資用 accent-2', () => {
    expect(upcomingAside(items).map((a) => [a.name, a.amount, a.sub, a.tone, a.barColor, a.ratio])).toEqual([
      ['信用卡', 'NT$28,457', '10/05 · 13 天後', 'warn', 'var(--warn)', 1],
      ['2330 股利', 'NT$3,500', '09/25 · 3 天後', 'default', undefined, 0.875],
      ['2412 股利', 'NT$4,000', '10/12 · 20 天後', 'default', undefined, 1],
      ['薪資', 'NT$68,000', '10/05 · 固定收入', 'default', 'var(--accent-2)', 1],
    ]);
  });

  it('limit 放寬時兩筆待領股利都在，依發放日', () => {
    const all = upcomingItems(designData.snapshot, design, NOW, 10);
    expect(all.filter((i) => i.kind === 'reward').map((i) => i.name)).toEqual(['2330 股利', '2412 股利']);
    expect(UPCOMING_LIMIT).toBe(4);
  });
});

describe('負債', () => {
  it('本期未繳：本期繳款日（已過排最前）與後端建議金額，一律提醒', () => {
    const l = lia({ due: { tracked: true, dueDate: '2026-09-10', paid: false, pending: true, suggested: 5_000 } });
    const [item] = upcomingItems(snapWith([l]), NONE, NOW);
    expect(item).toMatchObject({ date: '2026-09-10', days: -12, amount: 5_000, pending: true, warn: true, sub: '09/10 · 已過 12 天' });
  });

  it('沒填月付的貸款：建議金額 0 → 不講金額（—）', () => {
    const pending = lia({
      monthlyPayment: 0,
      due: { tracked: true, dueDate: '2026-09-10', paid: false, pending: true, suggested: 0 },
    });
    const paid = lia({ id: 'l2', monthlyPayment: 0, dueDay: 25, due: { tracked: true, dueDate: '2026-08-25', paid: true, pending: false } });
    const items = upcomingItems(snapWith([pending, paid]), NONE, NOW);
    expect(items.map((i) => i.amount)).toEqual([null, null]);
    expect(upcomingAside(items).map((a) => a.amount)).toEqual(['—', '—']);
  });

  it('貸款已繳：下一期金額是月付金（餘額更少時取餘額）', () => {
    const paid = { tracked: true, dueDate: '2026-09-01', paid: true, pending: false };
    const [item] = upcomingItems(snapWith([lia({ balance: 3_000, dueDay: 1, due: paid })]), NONE, NOW);
    expect(item).toMatchObject({ date: '2026-10-01', days: 9, amount: 3_000, pending: false, warn: true });
  });

  it('本期已繳：14 天內到期才列（亮提醒色），15 天以後不列', () => {
    const in14 = lia({ id: 'a', dueDay: 6, due: { tracked: true, dueDate: '2026-09-06', paid: true, pending: false } });
    const in15 = lia({ id: 'b', dueDay: 7, due: { tracked: true, dueDate: '2026-09-07', paid: true, pending: false } });
    const items = upcomingItems(snapWith([in14, in15]), NONE, NOW);
    expect(items.map((i) => [i.key, i.days, i.warn])).toEqual([['lia-a', 14, true]]);
  });

  it('本期未繳：不管過了多久都列', () => {
    const late = lia({ due: { tracked: true, dueDate: '2026-06-10', paid: false, pending: true, suggested: 5_000 } });
    const [item] = upcomingItems(snapWith([late]), NONE, NOW);
    expect(item).toMatchObject({ date: '2026-06-10', pending: true, warn: true });
  });

  it('不追蹤繳款日、已還清的都不列', () => {
    const items = upcomingItems(
      snapWith([lia({ id: 'a', dueDay: 0, due: { tracked: false } }), lia({ id: 'b', balance: 0 })]),
      NONE,
      NOW,
    );
    expect(items).toEqual([]);
  });

  it('外幣負債在側欄帶幣別', () => {
    const paid = { tracked: true, dueDate: '2026-09-01', paid: true, pending: false };
    const l = lia({ currency: 'USD', monthlyPayment: 200, dueDay: 1, due: paid });
    // 外幣兩位小數（跟收支流水、負債頁同一個寫法）
    expect(upcomingAside(upcomingItems(snapWith([l]), NONE, NOW))[0]!.amount).toBe('USD 200.00');
  });
});

describe('固定收入與待領股利', () => {
  it('入帳日過了還沒確認：亮提醒色、「待確認」，排到快到期的負債前面', () => {
    const incomes = {
      ...designData.incomes!,
      occurrences: designData.incomes!.occurrences.filter((o) => o.period !== '2026-09'),
    };
    const items = upcomingItems(designData.snapshot, { rewards: null, incomes }, NOW);
    expect(items[0]).toMatchObject({
      kind: 'income',
      period: '2026-09',
      date: '2026-09-05',
      days: -17,
      warn: true,
      sub: '09/05 · 待確認',
    });
    expect(items[1]).toMatchObject({ kind: 'liability', name: '信用卡' });
  });

  it('還沒到的固定收入排在待領股利後面（就算日期比較近）', () => {
    const items = upcomingItems(
      snapWith([]),
      {
        incomes: designData.incomes,
        rewards: { rewards: [reward('a', '2330', 3_500)], summary: { count: 1, totalAmount: 3_500 } },
      },
      NOW,
    );
    expect(items.map((i) => i.kind)).toEqual(['reward', 'income']);
  });

  it('待領股利的進度條相對最大那一筆', () => {
    const items = upcomingItems(snapWith([]), { incomes: NONE.incomes, rewards: { rewards: [reward('a', '2330', 3_500), reward('b', '2412', 7_000)], summary: { count: 2, totalAmount: 10_500 } } }, NOW);
    expect(upcomingAside(items).map((a) => a.ratio)).toEqual([0.5, 1]);
  });

  it('沒有 snapshot → 空', () => {
    expect(upcomingItems(null, design, NOW)).toEqual([]);
  });

  it('待領股利依備註裡的發放日排；沒寫日期的排後面、只說「待領」', () => {
    const rw = (id: string, symbol: string, note: string): DividendReward => ({ ...reward(id, symbol, 1_000), note });
    const items = upcomingItems(
      snapWith([]),
      {
        incomes: NONE.incomes,
        rewards: {
          rewards: [rw('a', '1101', ''), rw('b', '2412', '預計 2026-10-12 發放'), rw('c', '2330', '預計 2026/9/25 發放')],
          summary: { count: 3, totalAmount: 3_000 },
        },
      },
      NOW,
    );
    expect(items.map((i) => [i.name, i.date, i.sub])).toEqual([
      ['2330 股利', '2026-09-25', '09/25 · 3 天後'],
      ['2412 股利', '2026-10-12', '10/12 · 20 天後'],
      ['1101 股利', null, '待領'],
    ]);
  });
});

describe('跨年：去年的日期寫出年份', () => {
  it('1 月 1 日還掛著的去年待領股利不能寫成「09/25」（看起來像今年）', () => {
    const newYear = new Date(2027, 0, 1, 0, 10, 0);
    const rw = (id: string, symbol: string, note: string): DividendReward => ({ ...reward(id, symbol, 1_000), note });
    const items = upcomingItems(
      snapWith([]),
      {
        incomes: NONE.incomes,
        rewards: { rewards: [rw('c', '2330', '預計 2026/9/25 發放'), rw('d', '2412', '預計 2027-01-15 發放')], summary: { count: 2, totalAmount: 2_000 } },
      },
      newYear,
    );
    expect(items.map((i) => i.sub)).toEqual(['2026-09-25 · 已過 98 天', '01/15 · 14 天後']);
  });
});

describe('帳還沒讀到（或讀取失敗）：不能當成「沒有」', () => {
  it('讀取中：待領股息、固定收入各一列「—」的佔位，排最後', () => {
    const card = lia({ kind: 'card', dueDay: 5, due: { tracked: true, dueDate: '2026-09-05', paid: true, pending: false } });
    const items = upcomingItems(snapWith([card]), LOADING, NOW);
    expect(items.map((i) => [i.kind, i.name, i.amount, i.sub])).toEqual([
      ['liability', '貸款', 100_000, '10/05 · 13 天後'],
      ['placeholder', '待領股息', null, '讀取中…'],
      ['placeholder', '固定收入', null, '讀取中…'],
    ]);
    expect(upcomingAside(items).slice(1).map((a) => [a.amount, a.ratio])).toEqual([
      ['—', 0],
      ['—', 0],
    ]);
  });

  it('讀取失敗：佔位說「讀取失敗」', () => {
    const items = upcomingItems(snapWith([]), { ...LOADING, failed: { rewards: true, incomes: true } }, NOW);
    expect(items.map((i) => i.sub)).toEqual(['讀取失敗', '讀取失敗']);
  });

  it('佔位一定留位子：真的項目很多時先擠掉真的，不擠掉佔位', () => {
    const many = ['a', 'b', 'c', 'd', 'e'].map((id, i) =>
      lia({ id, dueDay: 1 + i, due: { tracked: true, dueDate: `2026-09-0${1 + i}`, paid: false, pending: true, suggested: 1_000 } }),
    );
    const items = upcomingItems(snapWith(many), { ...LOADING, incomes: NONE.incomes }, NOW);
    expect(items).toHaveLength(UPCOMING_LIMIT);
    expect(items.at(-1)).toMatchObject({ kind: 'placeholder', name: '待領股息' });
  });

  it('只列負債的地方（dueLiabilities）用 kind 篩掉佔位', () => {
    const items = upcomingItems(snapWith([]), LOADING, NOW, Number.POSITIVE_INFINITY);
    expect(items.filter((i) => i.kind === 'liability')).toEqual([]);
  });
});
