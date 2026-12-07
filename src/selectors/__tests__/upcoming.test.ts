import { describe, expect, it } from 'vitest';
import { designData } from '../../../e2e/fixtures/design-data';
import { UPCOMING_LIMIT, upcomingAside, upcomingItems, type UpcomingLedgers } from '../upcoming';
import type { Liability, Snapshot } from '../../types';

const NOW = new Date(2026, 8, 22, 12, 0, 0); // 2026-09-22 本地時間

const design: UpcomingLedgers = { incomes: designData.incomes };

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

/** 固定收入讀到了、是空的（負債的測試不想看到「讀取中」的佔位） */
const NONE: UpcomingLedgers = {
  incomes: { ...designData.incomes!, rules: [], occurrences: [], due: [] },
};
/** 固定收入還沒讀到 */
const LOADING: UpcomingLedgers = { incomes: null };

describe('設計稿資料集', () => {
  const items = upcomingItems(designData.snapshot, design, NOW);

  it('設計稿的兩筆：快到期的信用卡 → 薪資', () => {
    expect(items.map((i) => [i.kind, i.name, i.amount, i.date, i.sub, i.warn])).toEqual([
      ['liability', '信用卡', 28_457, '2026-10-05', '10/05 · 13 天後', true],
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

  it('側欄：信用卡亮提醒色，薪資用 accent-2', () => {
    expect(upcomingAside(items).map((a) => [a.name, a.amount, a.sub, a.tone, a.barColor, a.ratio])).toEqual([
      ['信用卡', 'NT$28,457', '10/05 · 13 天後', 'warn', 'var(--warn)', 1],
      ['薪資', 'NT$68,000', '10/05 · 固定收入', 'default', 'var(--accent-2)', 1],
    ]);
  });

  it('前 4 筆', () => {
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

describe('固定收入', () => {
  it('入帳日過了還沒確認：亮提醒色、「待確認」，排到快到期的負債前面', () => {
    const incomes = {
      ...designData.incomes!,
      occurrences: designData.incomes!.occurrences.filter((o) => o.period !== '2026-09'),
    };
    const items = upcomingItems(designData.snapshot, { incomes }, NOW);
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

  it('沒有 snapshot → 空', () => {
    expect(upcomingItems(null, design, NOW)).toEqual([]);
  });
});

describe('跨年：去年的日期寫出年份', () => {
  it('1 月 1 日還沒繳的去年 9 月帳單不能寫成「09/10」（看起來像今年）', () => {
    const newYear = new Date(2027, 0, 1, 0, 10, 0);
    const late = lia({ due: { tracked: true, dueDate: '2026-09-10', paid: false, pending: true, suggested: 5_000 } });
    const [item] = upcomingItems(snapWith([late]), NONE, newYear);
    expect(item!.sub).toMatch(/^2026-09-10 · 已過 \d+ 天$/);
  });
});

describe('帳還沒讀到（或讀取失敗）：不能當成「沒有」', () => {
  it('讀取中：固定收入一列「—」的佔位，排最後', () => {
    const card = lia({ kind: 'card', dueDay: 5, due: { tracked: true, dueDate: '2026-09-05', paid: true, pending: false } });
    const items = upcomingItems(snapWith([card]), LOADING, NOW);
    expect(items.map((i) => [i.kind, i.name, i.amount, i.sub])).toEqual([
      ['liability', '貸款', 100_000, '10/05 · 13 天後'],
      ['placeholder', '固定收入', null, '讀取中…'],
    ]);
    expect(upcomingAside(items).slice(1).map((a) => [a.amount, a.ratio])).toEqual([['—', 0]]);
  });

  it('讀取失敗：佔位說「讀取失敗」', () => {
    const items = upcomingItems(snapWith([]), { ...LOADING, failed: { incomes: true } }, NOW);
    expect(items.map((i) => i.sub)).toEqual(['讀取失敗']);
  });

  it('佔位一定留位子：真的項目很多時先擠掉真的，不擠掉佔位', () => {
    const many = ['a', 'b', 'c', 'd', 'e'].map((id, i) =>
      lia({ id, dueDay: 1 + i, due: { tracked: true, dueDate: `2026-09-0${1 + i}`, paid: false, pending: true, suggested: 1_000 } }),
    );
    const items = upcomingItems(snapWith(many), LOADING, NOW);
    expect(items).toHaveLength(UPCOMING_LIMIT);
    expect(items.at(-1)).toMatchObject({ kind: 'placeholder', name: '固定收入' });
  });

  it('只列負債的地方（dueLiabilities）用 kind 篩掉佔位', () => {
    const items = upcomingItems(snapWith([]), LOADING, NOW, Number.POSITIVE_INFINITY);
    expect(items.filter((i) => i.kind === 'liability')).toEqual([]);
  });
});
