import { describe, expect, it } from 'vitest';
import { accountEvents, filterEvents, monthSummary, pickAccount, signedIn } from '../accounts';
import type { CashRow, Snapshot } from '../../types';

const label = (code?: string) => (code === 'sinopac' ? '永豐金' : code ?? '');

const ledgers = {
  trades: {
    trades: [
      { id: 't1', ts: 2, date: '2026-09-18', side: 'buy', symbol: '2330', name: '台積電', net: 115_164, broker: 'sinopac', cashId: 'sp' },
      { id: 't2', ts: 1, date: '2026-09-12', side: 'sell', symbol: '2603', name: '長榮', net: 98_562, broker: 'sinopac', cashId: 'sp' },
      { id: 't3', ts: 0, date: '2026-09-11', side: 'buy', symbol: '2882', name: '國泰金', net: 1, broker: 'cathay', cashId: '' },
    ],
  },
  dividends: { dividends: [{ id: 'd1', ts: 0, date: '2026-08-05', symbol: '2882', name: '國泰金', amount: 2_600, cashId: 'sp' }] },
  repayments: { repayments: [{ id: 'r1', ts: 0, date: '2026-09-10', liabilityName: '學貸', amount: 1_500, cashId: 'ts' }] },
  fxTransfers: {
    transfers: [
      {
        id: 'f1', ts: 0, date: '2026-09-03', fromCashId: 'ts', toCashId: 'sp', fromInstitution: '台新銀行',
        toInstitution: '永豐證券', fromAmount: 50_000, toAmount: 50_000, isFx: false, note: '',
      },
    ],
  },
} as unknown as Parameters<typeof accountEvents>[1];

describe('accountEvents', () => {
  it('只收連動這個帳戶的紀錄，進帳正、出帳負，新的在上', () => {
    const ev = accountEvents('sp', ledgers, label);
    expect(ev.map((e) => [e.date, e.category, e.amount, e.counterparty])).toEqual([
      ['2026-09-18', '買進', -115_164, '永豐金'],
      ['2026-09-12', '賣出', 98_562, '永豐金'],
      ['2026-09-03', '轉入', 50_000, '台新銀行'],
      ['2026-08-05', '股利', 2_600, ''],
    ]);
    // 沒有 cashId 的交易不算任何帳戶
    expect(ev.some((e) => e.title.includes('國泰金') && e.category === '買進')).toBe(false);
  });

  it('轉出方看到負數，而且可以在這裡編輯', () => {
    const ev = accountEvents('ts', ledgers, label);
    const out = ev.find((e) => e.kind === 'transferOut')!;
    expect(out.amount).toBe(-50_000);
    expect(out.transfer?.id).toBe('f1');
    expect(ev.find((e) => e.kind === 'repayment')!.amount).toBe(-1_500);
  });

  it('月彙總與篩選', () => {
    const ev = accountEvents('sp', ledgers, label);
    expect(monthSummary(ev, '2026-09')).toEqual({ count: 3, outflow: -115_164, inflow: 148_562, net: 33_398 });
    expect(filterEvents(ev, 'out').map((e) => e.key)).toEqual(['trade-t1']);
    expect(filterEvents(ev, 'in')).toHaveLength(3);
  });
});

describe('pickAccount / signedIn', () => {
  const cash = [
    { id: 'a', currency: 'TWD' },
    { id: 'b', currency: 'USD' },
  ] as CashRow[];
  const snap = { cash } as Snapshot;

  it('選中的被刪掉時退回第一個', () => {
    expect(pickAccount(snap, 'b')!.id).toBe('b');
    expect(pickAccount(snap, 'gone')!.id).toBe('a');
    expect(pickAccount(null, 'a')).toBeNull();
  });

  it('外幣兩位小數', () => {
    expect(signedIn(cash[0]!, -1_500)).toBe('−NT$1,500');
    expect(signedIn(cash[1]!, 12.5)).toBe('USD +12.50');
  });
});
