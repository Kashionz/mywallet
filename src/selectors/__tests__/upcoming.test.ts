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

const NONE: UpcomingLedgers = { rewards: null, incomes: null };

describe('設計稿資料集', () => {
  const items = upcomingItems(designData.snapshot, design, NOW);

  it('依日期排序、取前 4：信用卡與薪資同一天，負債在前；待領股利最後', () => {
    expect(items.map((i) => [i.kind, i.name, i.amount, i.date, i.sub, i.warn])).toEqual([
      ['liability', '信用卡', 28_457, '2026-10-05', '10/05 · 13 天後', true],
      ['income', '薪資', 68_000, '2026-10-05', '10/05 · 固定收入', false],
      ['liability', '學貸', 1_500, '2026-10-10', '10/10 · 18 天後', false],
      ['reward', '2330 股利', 3_500, null, '待領', false],
    ]);
  });

  it('信用卡本期（9/05）已繳：下一期金額是未償餘額，不是 pending', () => {
    expect(items[0]).toMatchObject({ pending: false, days: 13 });
    expect(items[0]!.liability?.kind).toBe('card');
  });

  it('側欄：信用卡亮提醒色，薪資用 accent-2', () => {
    expect(upcomingAside(items).map((a) => [a.name, a.amount, a.sub, a.tone, a.barColor])).toEqual([
      ['信用卡', '28,457', '10/05 · 13 天後', 'warn', 'var(--warn)'],
      ['薪資', '68,000', '10/05 · 固定收入', 'default', 'var(--accent-2)'],
      ['學貸', '1,500', '10/10 · 18 天後', 'default', undefined],
      ['2330 股利', '3,500', '待領', 'default', undefined],
    ]);
  });

  it('limit 放寬時兩筆待領股利都在，依帳本順序', () => {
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
    const [item] = upcomingItems(snapWith([lia({ balance: 3_000 })]), NONE, NOW);
    expect(item).toMatchObject({ date: '2026-10-10', amount: 3_000, pending: false });
  });

  it('提醒門檻：14 天內亮、15 天不亮', () => {
    const in14 = lia({ id: 'a', dueDay: 6, due: { tracked: true, dueDate: '2026-09-06', paid: true, pending: false } });
    const in15 = lia({ id: 'b', dueDay: 7, due: { tracked: true, dueDate: '2026-09-07', paid: true, pending: false } });
    const items = upcomingItems(snapWith([in14, in15]), NONE, NOW);
    expect(items.map((i) => [i.days, i.warn])).toEqual([
      [14, true],
      [15, false],
    ]);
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
    const l = lia({ currency: 'USD', monthlyPayment: 200 });
    expect(upcomingAside(upcomingItems(snapWith([l]), NONE, NOW))[0]!.amount).toBe('USD 200');
  });
});

describe('固定收入與待領股利', () => {
  it('逾期沒確認的那一期會排到負債前面', () => {
    const incomes = {
      ...designData.incomes!,
      occurrences: designData.incomes!.occurrences.filter((o) => o.period !== '2026-09'),
    };
    const items = upcomingItems(designData.snapshot, { rewards: null, incomes }, NOW);
    expect(items[0]).toMatchObject({ kind: 'income', period: '2026-09', date: '2026-09-05', days: -17 });
  });

  it('待領股利的進度條相對最大那一筆', () => {
    const items = upcomingItems(snapWith([]), { incomes: null, rewards: { rewards: [reward('a', '2330', 3_500), reward('b', '2412', 7_000)], summary: { count: 2, totalAmount: 10_500 } } }, NOW);
    expect(upcomingAside(items).map((a) => a.ratio)).toEqual([0.5, 1]);
  });

  it('沒有 snapshot → 空', () => {
    expect(upcomingItems(null, design, NOW)).toEqual([]);
  });
});
