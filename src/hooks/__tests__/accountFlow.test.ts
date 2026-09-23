import { renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { designData } from '../../../e2e/fixtures/design-data';
import { monthSummary } from '../../selectors/accounts';
import { ledgerErrors, ledgersReady, pendingText } from '../ledgerStatus';
import { useAccountFlow, type AccountLedgerProps } from '../useAccountFlow';
import type { Ledger } from '../useLedger';
import type { FxTransfersResponse, TradesResponse } from '../../types';

vi.mock('../../api', () => ({
  api: { brokers: vi.fn().mockResolvedValue({ suggestions: [] }) },
}));

const ledger = <T>(data: T | null, error = ''): Ledger<T> => ({
  data,
  error,
  notice: '',
  setNotice: () => {},
  reload: async () => {},
});

const ok = (): AccountLedgerProps => ({
  trades: ledger(designData.trades!),
  dividends: ledger(designData.dividends!),
  repayments: ledger(designData.repayments!),
  fx: ledger(designData.fxTransfers!),
});

const TAISHIN = designData.snapshot.cash[0]!.id;

describe('ledgerStatus', () => {
  it('ledgersReady：每一本都有資料才算；讀取中或讀取失敗都不算', () => {
    expect(ledgersReady([{ data: 1 }, { data: 2 }])).toBe(true);
    expect(ledgersReady([{ data: 1 }, { data: null }])).toBe(false);
  });

  it('pendingText：都沒錯 = 讀取中；有一本錯 = 讀取失敗', () => {
    expect(pendingText([{ error: '' }])).toBe('讀取中…');
    expect(pendingText([{ error: '' }, { error: 'x' }])).toBe('讀取失敗，見上方訊息。');
    expect(pendingText([{ error: 'x' }], true)).toBe('讀取失敗：x');
  });

  it('ledgerErrors：同一個訊息只講一次、標出是哪幾本帳；訊息已經寫了帳名就不重複', () => {
    expect(
      ledgerErrors([
        { label: '交易紀錄', ledger: { error: '暫時性錯誤' } },
        { label: '股息紀錄', ledger: { error: '' } },
        { label: '換匯紀錄', ledger: { error: '暫時性錯誤' } },
        { label: '還款紀錄', ledger: { error: '還款紀錄 API 不存在。' } },
      ]),
    ).toBe('交易紀錄、換匯紀錄讀取失敗：暫時性錯誤；還款紀錄 API 不存在。');
    expect(ledgerErrors([{ label: '交易紀錄', ledger: { error: '' } }])).toBe('');
  });
});

describe('useAccountFlow：換匯提示只跟看著的帳戶有關', () => {
  it('換帳戶才把「已記錄換匯」收掉；同一個帳戶重畫不動它', () => {
    const books = ok();
    const setNotice = vi.fn();
    books.fx = { ...books.fx, notice: '已記錄換匯／轉帳，現金餘額已更新。', setNotice };
    const other = designData.snapshot.cash[2]!.id;
    const { rerender } = renderHook(({ id }: { id: string }) => useAccountFlow(id, designData.snapshot, books), {
      initialProps: { id: TAISHIN },
    });
    rerender({ id: TAISHIN });
    expect(setNotice).not.toHaveBeenCalled();
    rerender({ id: other });
    expect(setNotice).toHaveBeenCalledWith('');
  });
});

describe('useAccountFlow', () => {
  it('四本帳都到了：ready、沒有錯誤', () => {
    const { result } = renderHook(() => useAccountFlow(TAISHIN, designData.snapshot, ok()));
    expect(result.current.ready).toBe(true);
    expect(result.current.error).toBe('');
    // 台新 9 月：學貸 −1,500、信用卡 −5,000、補交割款 −50,000
    expect(monthSummary(result.current.events, '2026-09').net).toBe(-56_500);
  });

  it('換匯那本讀取失敗：不是 ready（台新的 −56,500 不能安靜地變成 −6,500），錯誤標出帳名', () => {
    const books: AccountLedgerProps = { ...ok(), fx: ledger<FxTransfersResponse>(null, '暫時性錯誤') };
    const { result } = renderHook(() => useAccountFlow(TAISHIN, designData.snapshot, books));
    expect(result.current.ready).toBe(false);
    expect(result.current.error).toBe('換匯紀錄讀取失敗：暫時性錯誤');
    expect(pendingText(result.current.books)).toBe('讀取失敗，見上方訊息。');
  });

  it('還在讀：不是 ready、沒有錯誤', () => {
    const books: AccountLedgerProps = { ...ok(), trades: ledger<TradesResponse>(null) };
    const { result } = renderHook(() => useAccountFlow(TAISHIN, designData.snapshot, books));
    expect(result.current.ready).toBe(false);
    expect(result.current.error).toBe('');
    expect(pendingText(result.current.books)).toBe('讀取中…');
  });
});
