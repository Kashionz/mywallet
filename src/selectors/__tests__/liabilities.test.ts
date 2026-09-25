import { describe, expect, it } from 'vitest';
import { designData } from '../../../e2e/fixtures/design-data';
import {
  bankUnpostedLabel,
  repaidIn,
  KIND_LABEL,
  ackPayload,
  dueKpi,
  dueStatusText,
  dueView,
  kindTone,
  liabilityProgress,
  liabilityShare,
  payPreset,
  perPeriodLabel,
  presetFor,
  repaymentAccount,
  repaymentAmount,
  repaymentInterest,
  shortDate,
  sortRepayments,
  yearRepaid,
} from '../liabilities';
import { ccySigned } from '../cashflow';
import { liabilityDue } from '../upcoming';
import type { Liability, Repayment, Snapshot } from '../../types';

const NOW = new Date(2026, 8, 22, 12, 0, 0); // 2026-09-22 本地時間

const snap = designData.snapshot;
const reps = designData.repayments!.repayments;
const card = snap.liabilities.find((l) => l.kind === 'card')!;
const loan = snap.liabilities.find((l) => l.kind === 'loan')!;

const lia = (p: Partial<Liability>): Liability =>
  ({
    id: 'l1',
    kind: 'loan',
    institution: '貸款',
    currency: 'TWD',
    balance: 100_000,
    rate: 2,
    monthlyPayment: 5_000,
    termMonths: 0,
    dueDay: 10,
    cashId: 'cash-1',
    dueAckDate: '',
    fxRate: 1,
    twdValue: 100_000,
    note: '',
    due: { tracked: true, dueDate: '2026-09-10', paid: true, pending: false, suggested: 5_000, overduePeriods: 0, lastRepaidDate: '2026-09-10' },
    ...p,
  }) as Liability;

const rep = (p: Partial<Repayment>): Repayment => ({
  id: 'r1',
  ts: 0,
  date: '2026-09-10',
  liabilityId: 'l1',
  liabilityName: '貸款',
  cashId: 'cash-1',
  cashInstitution: '台新銀行',
  currency: 'TWD',
  amount: 5_000,
  interest: 0,
  principal: 5_000,
  note: '',
  ...p,
});

describe('設計稿資料集（畫面 11）', () => {
  it('到期：信用卡 13 天內要繳 → 「10/05 · 13 天」提醒；學貸 18 天後 → 「每月 10 日」', () => {
    expect(dueView(card, NOW)).toEqual({
      date: '2026-10-05',
      days: 13,
      pending: false,
      soon: true,
      amount: 28_457,
      label: '10/05 · 13 天',
      title: '13 天後到期',
    });
    expect(dueView(loan, NOW)).toMatchObject({ date: '2026-10-10', days: 18, soon: false, label: '每月 10 日' });
  });

  it('hero KPI：28,457、13 天內到期', () => {
    expect(dueKpi(snap.liabilities, NOW)).toEqual({ amount: 28_457, count: 1, caption: '13 天內到期' });
  });

  it('佔總資產 = 負債 ÷（股票＋現金）→ 2.1%', () => {
    const share = liabilityShare(snap)!;
    expect(share).toBeCloseTo(snap.totals.liabilities / snap.totals.total, 10);
    expect((share * 100).toFixed(1)).toBe('2.1');
  });

  it('登記還款：只有信用卡在提醒 → 帶信用卡與未償餘額', () => {
    expect(payPreset(snap.liabilities, NOW)).toEqual({ liabilityId: card.id, amount: 28_457 });
  });

  it('進度：信用卡 9/05 之後沒有還款 → 本期未繳；學貸記了 3 筆、剩 7 期 → 已還 3 期 · 剩 7 期', () => {
    expect(liabilityProgress(card, reps, NOW)).toEqual({ ratio: 0, label: '本期未繳' });
    const p = liabilityProgress(loan, reps, NOW);
    expect(p.label).toBe('已還 3 期 · 剩 7 期');
    // 比例是已還本金佔原始餘額：(1,482 ＋ 1,480 ＋ 1,478) ÷ (4,440 ＋ 10,500)
    expect(p.ratio).toBeCloseTo(4_440 / 14_940, 6);
  });

  it('每期：信用卡沒填月付 → 全額；學貸 1,500', () => {
    expect(perPeriodLabel(card)).toBe('全額');
    expect(perPeriodLabel(loan)).toBe('1,500');
  });

  it('今年已還 = 五筆實付合計（設計稿的 58,500 對不上列出的五筆，見 fixture 註解）', () => {
    expect(yearRepaid(reps, snap.fx.rates, NOW)).toBe(1_500 + 5_000 + 1_500 + 22_840 + 1_500);
  });

  it('還款紀錄：新到舊、金額寫成負數、來源帳戶是紀錄當下的名稱', () => {
    const sorted = sortRepayments([...reps].reverse());
    expect(sorted.map((r) => r.date)).toEqual(['2026-09-10', '2026-09-05', '2026-08-10', '2026-08-05', '2026-07-10']);
    expect(repaymentAmount(sorted[0]!)).toBe('−1,500');
    expect(repaymentAccount(sorted[0]!, snap)).toBe('台新銀行');
  });

  it('本期狀態文字：已繳、最近還款', () => {
    expect(dueStatusText(card, NOW)).toBe('09/05 已繳 · 最近還款 09/05');
  });
});

describe('類型與每期', () => {
  it('循環／分期；循環是琥珀、分期是中性 —— 都不是漲跌色', () => {
    expect(KIND_LABEL).toEqual({ card: '循環', loan: '分期' });
    expect(kindTone('card')).toBe('warn');
    expect(kindTone('loan')).toBe('neutral');
  });

  it('沒填月付的貸款 → —', () => {
    expect(perPeriodLabel({ kind: 'loan', monthlyPayment: 0 })).toBe('—');
  });
});

describe('到期', () => {
  it('本期未繳（繳款日已過）→ 「09/10 · 逾期」（天數在 title），金額用後端建議', () => {
    const l = lia({ due: { tracked: true, dueDate: '2026-09-10', paid: false, pending: true, suggested: 5_000 } });
    expect(dueView(l, NOW)).toMatchObject({ date: '2026-09-10', days: -12, pending: true, soon: true, amount: 5_000, label: '09/10 · 逾期', title: '繳款日已過 12 天，還沒記還款' });
    expect(dueKpi([l], NOW)).toEqual({ amount: 5_000, count: 1, caption: '已逾期' });
  });

  it('今天到期', () => {
    const l = lia({ dueDay: 22, due: { tracked: true, dueDate: '2026-09-22', paid: false, pending: true, suggested: 5_000 } });
    expect(dueView(l, NOW).label).toBe('09/22 · 今天');
    expect(dueKpi([l], NOW).caption).toBe('今天到期');
  });

  it('不追蹤（dueDay 0）→ —，不進 KPI', () => {
    const l = lia({ dueDay: 0, due: { tracked: false } });
    expect(dueView(l, NOW)).toMatchObject({ date: null, soon: false, label: '—' });
    expect(dueKpi([l], NOW)).toEqual({ amount: 0, count: 0, caption: '14 天內到期' });
  });

  it('KPI 天數取最晚那一筆；外幣換台幣', () => {
    const a = lia({ id: 'a', dueDay: 25, due: { tracked: true, dueDate: '2026-08-25', paid: true, pending: false } });
    const b = lia({
      id: 'b',
      kind: 'card',
      currency: 'USD',
      fxRate: 32,
      balance: 100,
      monthlyPayment: 0,
      dueDay: 1,
      due: { tracked: true, dueDate: '2026-09-01', paid: true, pending: false },
    });
    // a：9/25（3 天，月付 5,000）；b：10/01（9 天，USD 100 × 32）
    expect(dueKpi([a, b], NOW)).toEqual({ amount: 5_000 + 3_200, count: 2, caption: '9 天內到期' });
    // 兩筆都在提醒 → 不預設帶哪一筆
    expect(payPreset([a, b], NOW)).toBeNull();
    expect(presetFor(b, NOW)).toEqual({ liabilityId: 'b', amount: 100 });
  });

  it('已還清的負債沒有下一期', () => {
    const l = lia({ balance: 0, dueDay: 25, due: { tracked: true, dueDate: '2026-08-25', paid: true, pending: false } });
    expect(dueView(l, NOW)).toMatchObject({ soon: false, label: '每月 25 日' });
  });
});

describe('貸款期數：不把已還筆數與剩餘期數相加', () => {
  it('剩餘期數是使用者維護的，記還款不會改它 —— 多記一筆也不會變成 4 / 11 期', () => {
    const base = lia({ kind: 'loan', dueDay: 10, balance: 10_500, monthlyPayment: 1_500, termMonths: 7 });
    const three = [rep({ id: 'a', date: '2026-07-10' }), rep({ id: 'b', date: '2026-08-10' }), rep({ id: 'c', date: '2026-09-10' })];
    expect(liabilityProgress(base, three, NOW).label).toBe('已還 3 期 · 剩 7 期');
    const four = [...three, rep({ id: 'd', date: '2026-10-10' })];
    expect(liabilityProgress({ ...base, balance: 9_000 }, four, NOW).label).toBe('已還 4 期 · 剩 7 期');
  });
});

describe('進度規則', () => {
  it('信用卡：本期（上一個繳款日之後）已繳的本金 ÷（已繳＋餘額）', () => {
    const c = lia({ kind: 'card', dueDay: 5, balance: 15_000, due: { tracked: true, dueDate: '2026-09-05', paid: true, pending: false } });
    const rows = [
      rep({ id: 'x1', date: '2026-09-05', principal: 20_000, amount: 20_000 }), // 繳的是 9/05 那期，不算
      rep({ id: 'x2', date: '2026-09-12', principal: 5_000, amount: 5_000 }),
      rep({ id: 'x3', liabilityId: 'other', date: '2026-09-15', principal: 9_999, amount: 9_999 }),
    ];
    expect(liabilityProgress(c, rows, NOW)).toEqual({ ratio: 0.25, label: '本期已繳 5,000' });
  });

  it('信用卡：本期未繳（後端 pending）→ 從前一期之後算，一定是 0', () => {
    const c = lia({ kind: 'card', dueDay: 5, due: { tracked: true, dueDate: '2026-09-05', paid: false, pending: true, suggested: 100_000 } });
    expect(liabilityProgress(c, [rep({ date: '2026-08-05' })], NOW)).toEqual({ ratio: 0, label: '本期未繳' });
  });

  it('信用卡沒設繳款日 → —；餘額 0 → 已繳清', () => {
    expect(liabilityProgress(lia({ kind: 'card', dueDay: 0, due: { tracked: false } }), [], NOW)).toEqual({ ratio: 0, label: '—' });
    expect(liabilityProgress(lia({ kind: 'card', balance: 0 }), [], NOW)).toEqual({ ratio: 1, label: '已繳清' });
  });

  it('貸款有剩餘期數：字寫已還幾筆（不分日期）與剩幾期，比例是已還本金佔原始餘額', () => {
    const rows = [rep({ id: 'a', date: '2025-12-10' }), rep({ id: 'b' }), rep({ id: 'c', liabilityId: 'other' })];
    const p = liabilityProgress(lia({ termMonths: 18 }), rows, NOW);
    expect(p.label).toBe('已還 2 期 · 剩 18 期');
    expect(p.ratio).toBeCloseTo(10_000 / 110_000, 6);
    expect(liabilityProgress(lia({ termMonths: 6 }), [], NOW)).toEqual({ ratio: 0, label: '剩 6 期' });
  });

  it('貸款沒填期數：已還本金 ÷ 原始餘額（目前餘額＋已還本金）；一筆都沒有 → —', () => {
    const rows = [rep({ principal: 20_000, amount: 21_000, interest: 1_000 }), rep({ id: 'r2', principal: 5_000 })];
    expect(liabilityProgress(lia({ balance: 75_000 }), rows, NOW)).toEqual({ ratio: 0.25, label: '已還 25%' });
    expect(liabilityProgress(lia({}), [], NOW)).toEqual({ ratio: 0, label: '—' });
    expect(liabilityProgress(lia({ balance: 0 }), rows, NOW)).toEqual({ ratio: 1, label: '已還清' });
  });

  it('還款紀錄還沒回來（null）→ —，不當成一筆都沒有；餘額 0 不需要紀錄也知道已還清', () => {
    const c = lia({ kind: 'card', dueDay: 5, due: { tracked: true, dueDate: '2026-09-05', paid: true, pending: false } });
    expect(liabilityProgress(c, null, NOW)).toEqual({ ratio: 0, label: '—' });
    expect(liabilityProgress(lia({ termMonths: 7 }), null, NOW)).toEqual({ ratio: 0, label: '—' });
    expect(liabilityProgress(lia({ balance: 0 }), null, NOW)).toEqual({ ratio: 1, label: '已還清' });
  });

  it('外幣信用卡的「本期已繳」帶幣別', () => {
    const c = lia({ kind: 'card', currency: 'USD', dueDay: 5, balance: 300, due: { tracked: true, dueDate: '2026-09-05', paid: true, pending: false } });
    expect(liabilityProgress(c, [rep({ date: '2026-09-12', currency: 'USD', amount: 100, principal: 100 })], NOW)).toEqual({
      ratio: 0.25,
      label: '本期已繳 USD 100.00',
    });
  });

  it('信用卡提前繳（本期繳款日之後才記、下一期還沒到）：還是算「本期已繳」', () => {
    // 9/05 是本期；10/03 記了一筆 → 後端在 10/05 會把它算成 10/05 那一期
    const c = lia({
      kind: 'card',
      dueDay: 5,
      balance: 20_000,
      due: { tracked: true, dueDate: '2026-09-05', paid: true, pending: false, lastRepaidDate: '2026-10-03' },
    });
    const oct4 = new Date(2026, 9, 4, 12, 0, 0);
    expect(liabilityProgress(c, [rep({ date: '2026-10-03', amount: 5_000, principal: 5_000 })], oct4)).toEqual({
      ratio: 0.2,
      label: '本期已繳 5,000',
    });
  });
});

describe('提前繳（本期繳款日之後、下一期之前就記了還款）', () => {
  // 後端 due_status：10/08 時本期是 9/10（已繳），最後一筆還款 10/07 —— 到 10/10 那天
  // 後端會因為 10/07 > 9/10 而把 10/10 那一期算成已繳
  const OCT8 = new Date(2026, 9, 8, 12, 0, 0);
  const early = lia({
    balance: 9_016,
    monthlyPayment: 1_500,
    due: { tracked: true, dueDate: '2026-09-10', paid: true, pending: false, suggested: 0, lastRepaidDate: '2026-10-07' },
  });

  it('下一次繳款日跳過已經繳了的那一期（11/10），不提醒、不預填', () => {
    expect(dueView(early, OCT8)).toMatchObject({ date: '2026-11-10', soon: false });
    expect(liabilityDue(early, OCT8)).toMatchObject({ date: '2026-11-10', days: 33, warn: false });
    expect(dueKpi([early], OCT8)).toMatchObject({ amount: 0, count: 0 });
    expect(payPreset([early], OCT8)).toBeNull();
  });

  it('對照：最後一筆還款就在本期繳款日（9/10）→ 下一期還是 10/10、兩天後提醒', () => {
    const onTime = lia({ ...early, due: { ...early.due!, lastRepaidDate: '2026-09-10' } });
    expect(liabilityDue(onTime, OCT8)).toMatchObject({ date: '2026-10-10', days: 2, warn: true, amount: 1_500 });
    expect(payPreset([onTime], OCT8)).toEqual({ liabilityId: 'l1', amount: 1_500 });
  });
});

describe('忽略本期', () => {
  it('送出整筆負債（含 termMonths / dueDay / cashId），只把 dueAckDate 設成本期繳款日', () => {
    const l = lia({
      termMonths: 7,
      dueDay: 10,
      cashId: 'cash-9',
      note: '備註',
      due: { tracked: true, dueDate: '2026-09-10', paid: false, pending: true, suggested: 5_000 },
    });
    expect(ackPayload(l)).toEqual({
      kind: 'loan',
      institution: '貸款',
      currency: 'TWD',
      balance: 100_000,
      rate: 2,
      monthlyPayment: 5_000,
      termMonths: 7,
      dueDay: 10,
      cashId: 'cash-9',
      dueAckDate: '2026-09-10',
      note: '備註',
    });
  });

  it('本期沒有待繳 → null（沒得忽略）', () => {
    expect(ackPayload(lia({}))).toBeNull();
    expect(ackPayload(card)).toBeNull();
  });

  it('按過忽略的那期寫「已忽略提醒」，逾期期數與應繳寫出來', () => {
    const acked = lia({
      dueAckDate: '2026-09-10',
      due: { tracked: true, dueDate: '2026-09-10', paid: true, pending: false, lastRepaidDate: '2026-07-10' },
    });
    expect(dueStatusText(acked, NOW)).toBe('09/10 已忽略提醒 · 最近還款 07/10');
    const late = lia({
      due: { tracked: true, dueDate: '2026-09-10', paid: false, pending: true, suggested: 5_000, overduePeriods: 2, lastRepaidDate: '2025-06-10' },
    });
    expect(dueStatusText(late, NOW)).toBe('09/10 未繳 · 已過 2 期 · 應繳 5,000 · 最近還款 2025-06-10');
    expect(dueStatusText(lia({ due: { tracked: false } }), NOW)).toBe('不追蹤到期');
    // 外幣：應繳帶幣別（舊的待繳提示也有寫幣別）
    const usd = lia({
      currency: 'USD',
      due: { tracked: true, dueDate: '2026-09-10', paid: false, pending: true, suggested: 250, overduePeriods: 0 },
    });
    expect(dueStatusText(usd, NOW)).toBe('09/10 未繳 · 應繳 USD 250.00');
  });
});

describe('還款紀錄的小工具', () => {
  it('跨年的日期寫出年份', () => {
    expect(shortDate('2026-03-01', NOW)).toBe('03/01');
    expect(shortDate('2025-12-10', NOW)).toBe('2025-12-10');
    expect(shortDate('', NOW)).toBe('—');
  });

  it('不動現金、帳戶名稱快照、找不到時用目前的帳戶名稱', () => {
    expect(repaymentAccount({ cashId: '', cashInstitution: '' })).toBe('不動現金');
    expect(repaymentAccount({ cashId: 'c1', cashInstitution: '舊名' })).toBe('舊名');
    const s = { cash: [{ id: 'c1', institution: '新名' }] } as unknown as Snapshot;
    expect(repaymentAccount({ cashId: 'c1', cashInstitution: '' }, s)).toBe('新名');
    expect(repaymentAccount({ cashId: 'gone', cashInstitution: '' }, s)).toBe('gone');
  });

  it('外幣把幣別寫在前面，兩位小數 —— 跟收支流水裡同一筆還款的寫法一樣', () => {
    expect(repaymentAmount({ amount: 18_000, currency: 'TWD' })).toBe('−18,000');
    expect(repaymentAmount({ amount: 1234.56, currency: 'USD' })).toBe('USD −1,234.56');
    expect(repaymentAmount({ amount: 12.5, currency: 'USD' })).toBe('USD −12.50');
    expect(repaymentAmount({ amount: 12.5, currency: 'USD' })).toBe(ccySigned(-12.5, 'USD'));
  });

  it('利息附註：有拆利息才有；外幣帶幣別', () => {
    expect(repaymentInterest({ interest: 0, currency: 'TWD' })).toBeNull();
    expect(repaymentInterest({ interest: 18, currency: 'TWD' })).toBe('18');
    expect(repaymentInterest({ interest: 3, currency: 'JPY' })).toBe('JPY 3.00');
  });

  it('今年已還：只算今年，外幣換台幣', () => {
    const rows = [rep({ amount: 1_000 }), rep({ id: 'b', date: '2025-12-31', amount: 9_999 }), rep({ id: 'c', currency: 'USD', amount: 10 })];
    expect(yearRepaid(rows, { TWD: 1, USD: 32 }, NOW)).toBe(1_320);
  });

  it('總資產是 0 → 佔比 null', () => {
    expect(liabilityShare({ totals: { total: 0, liabilities: 5 } } as unknown as Snapshot)).toBeNull();
    expect(liabilityShare(null)).toBeNull();
  });
});

describe('repaidIn：某年／某月的還款合計（台幣）', () => {
  const reps = designData.repayments!.repayments;
  it('整年、單月、只算利息', () => {
    expect(repaidIn(reps, { TWD: 1 }, '2026')).toBe(32_340);
    expect(repaidIn(reps, { TWD: 1 }, '2026-09')).toBe(6_500);
    expect(repaidIn(reps, { TWD: 1 }, '2026', 'interest')).toBe(60);
    expect(repaidIn(reps, { TWD: 1 }, '2025')).toBe(0);
  });

  it('外幣照匯率換成台幣', () => {
    const usd: Repayment = { ...reps[0]!, currency: 'USD', amount: 100, interest: 10 };
    expect(repaidIn([usd], { TWD: 1, USD: 32 }, '2026')).toBe(3_200);
    expect(repaidIn([usd], { TWD: 1, USD: 32 }, '2026', 'interest')).toBe(320);
  });
});

describe('下期未入帳（銀行回報）', () => {
  const now = new Date(2026, 8, 24, 20, 0, 0);
  const at = (d: Date) => d.getTime() / 1000;
  const card = (bankCard: Liability['bankCard']) => ({ currency: 'TWD', bankCard });

  it('bank figure vs transaction estimate, with when it was fetched', () => {
    expect(bankUnpostedLabel(card({ source: 'esun', paymentDueDate: null, unposted: 12437.5, unpostedSource: 'bank', unpostedAsOf: at(new Date(2026, 8, 24, 19, 23)) }), now)).toBe(
      '12,438（銀行數字，今天查詢）',
    );
    expect(
      bankUnpostedLabel(card({ source: 'esun', paymentDueDate: null, unposted: 450, unpostedSource: 'transactions', unpostedAsOf: at(new Date(2026, 8, 20)) }), now),
    ).toBe('450（依刷卡授權紀錄推算，估計，2026-09-20 查詢）');
    expect(
      bankUnpostedLabel(card({ source: 'esun', paymentDueDate: null, unposted: 35193, unpostedSource: 'unbilled', unpostedAsOf: at(new Date(2026, 8, 24, 21, 0)) }), now),
    ).toBe('35,193（銀行的未入帳明細，今天查詢）');
  });

  it('fetched last night is not "today" the next morning', () => {
    const noon = new Date(2026, 8, 25, 11, 59);
    expect(
      bankUnpostedLabel(card({ source: 'esun', paymentDueDate: null, unposted: 45218.5, unpostedSource: 'transactions', unpostedAsOf: at(new Date(2026, 8, 24, 19, 23)) }), noon),
    ).toBe('45,219（依刷卡授權紀錄推算，估計，2026-09-24 查詢）');
  });

  it('no number → no row (not 0)', () => {
    expect(bankUnpostedLabel(card(undefined), now)).toBeNull();
    expect(bankUnpostedLabel(card({ source: 'cathay', paymentDueDate: '2026-10-12', unposted: null, unpostedSource: null, unpostedAsOf: null }), now)).toBeNull();
  });
});
