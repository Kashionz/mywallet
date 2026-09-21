import { cleanup, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import TradesPage from '../TradesPage';
import type { Ledger } from '../../hooks/useLedger';
import type { Trade, TradesResponse } from '../../types';

const trade: Trade = {
  id: 'trade-1',
  ts: 1,
  date: '2026-08-07',
  side: 'sell',
  symbol: '2330',
  name: '台積電',
  shares: 100,
  price: 1000,
  amount: 100000,
  fee: 100,
  tax: 300,
  net: 99600,
  broker: 'sinopac',
  note: '',
  stockId: 'stock-1',
  lotId: 'lot-1',
  costBasis: 900,
  realized: 9600,
  cashId: '',
};

const response: TradesResponse = {
  trades: [trade],
  summary: {
    count: 1,
    buys: 0,
    sells: 1,
    buyAmount: 0,
    sellAmount: 100000,
    feeTotal: 100,
    taxTotal: 300,
    realized: 9600,
    realizedYtd: 9600,
    year: '2026',
  },
};

const makeLedger = (): Ledger<TradesResponse> => ({
  data: response,
  error: '',
  notice: '',
  setNotice: vi.fn(),
  reload: vi.fn().mockResolvedValue(undefined),
});

beforeEach(() => {
  cleanup();
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    value: vi.fn().mockImplementation((query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  });
});

describe('TradesPage transaction history flow', () => {
  it('does not offer editing for immutable trade records', () => {
    const ask = vi.fn();

    render(
      <TradesPage
        snap={null}
        canEdit
        canBroker
        canRemoteSync={false}
        apply={vi.fn()}
        open={vi.fn()}
        ask={ask}
        handleConflict={vi.fn().mockResolvedValue(false)}
        goto={vi.fn()}
        trades={makeLedger()}
      />,
    );

    expect(screen.queryByRole('button', { name: '編輯' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '刪除' })).toBeInTheDocument();

    screen.getByRole('button', { name: '刪除' }).click();
    expect(ask).toHaveBeenCalledWith(
      '刪除交易紀錄',
      expect.stringContaining('刪除只會移除流水帳紀錄，不會還原持股或現金'),
      expect.any(Function),
    );
  });
});
