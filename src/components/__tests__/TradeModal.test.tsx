import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import TradeModal from '../TradeModal';
import { api } from '../../api';
import type { CashRow, StockRow, TradePreview } from '../../types';

const makeStock = (
  symbol: string,
  name: string,
  lots: StockRow['lots'],
): StockRow => ({
  id: `stock-${symbol}`,
  symbol,
  name,
  market: 'TSE',
  lots,
  shares: lots.reduce((sum, lot) => sum + lot.shares, 0),
  sheets: 0,
  avgCost: 10,
  costValue: 100,
  price: 12,
  hasLivePrice: true,
  priceSource: 'sinopac',
  priceSourceLabel: '永豐',
  change: 0,
  changePercent: 0,
  previousClose: 12,
  openPrice: 12,
  highPrice: 12,
  lowPrice: 12,
  isClose: false,
  quoteDate: '2026-08-07',
  marketValue: 100,
  sellFee: 20,
  sellTax: 0,
  netProceeds: 80,
  netUnrealized: 0,
  netUnrealizedPct: 0,
  isEtf: false,
  unrealized: 0,
  unrealizedPct: 0,
  dividends: 0,
  totalPl: 0,
  totalPlPct: 0,
  dayPl: 0,
});

const stocks: StockRow[] = [
  makeStock('3010', '華立', [{ id: 'lot-single', shares: 1, cost: 10, broker: 'sinopac' }]),
  makeStock('009816', '凱基台灣TOP50', [
    { id: 'lot-a', shares: 5, cost: 10, broker: 'sinopac' },
    { id: 'lot-b', shares: 10, cost: 20, broker: 'cathay' },
  ]),
];

const cash: CashRow[] = [];
const preview = (overrides: Partial<TradePreview> = {}): TradePreview => ({
  side: 'sell',
  symbol: '009816',
  shares: 2,
  price: 12,
  amount: 24,
  fee: 20,
  tax: 0,
  net: 4,
  isEtf: true,
  feeRate: 0,
  costBasis: 20,
  realized: 4,
  realizedPct: 20,
  lotShares: null,
  lots: [{ lotId: 'lot-a', shares: 2, lotShares: 5, costBasis: 10 }],
  warning: '',
  ...overrides,
});

const renderModal = () => {
  const onSave = vi.fn().mockResolvedValue(undefined);
  render(
    <TradeModal
      stocks={stocks}
      cash={cash}
      onClose={vi.fn()}
      onSave={onSave}
    />,
  );
  return { onSave };
};

beforeEach(() => {
  cleanup();
  vi.restoreAllMocks();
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
  vi.spyOn(api, 'brokers').mockResolvedValue({ suggestions: [] });
  vi.spyOn(api, 'previewTrade').mockResolvedValue(preview());
});

describe('TradeModal transaction flow', () => {
  it('starts a new record in buy mode without a prefilled share count', () => {
    renderModal();

    expect(screen.getByRole('button', { name: '買進' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: '賣出' })).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getByPlaceholderText('例如 1000 或 7335')).toHaveValue('');
  });

  it('keeps the normal share input when selecting a single-lot stock for a new sell', async () => {
    const user = userEvent.setup();
    renderModal();

    await user.click(screen.getByRole('button', { name: '賣出' }));
    await user.selectOptions(screen.getByLabelText('賣出哪一檔'), '3010');

    const shares = screen.getByPlaceholderText('例如 1000 或 7335');
    expect(shares).toHaveValue('');
    await waitFor(() => expect(screen.getByRole('button', { name: '記錄交易' })).toBeDisabled());
  });

  it('keeps the normal share input for a multi-lot stock and requires allocations', async () => {
    const user = userEvent.setup();
    renderModal();

    await user.click(screen.getByRole('button', { name: '賣出' }));
    await user.selectOptions(screen.getByLabelText('賣出哪一檔'), '009816');

    expect(screen.getByPlaceholderText('例如 1000 或 7335')).toHaveValue('');
    expect(screen.getByText('從哪些批次賣出')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '記錄交易' })).toBeDisabled();
  });

  it('sends the normal share count and multiple lot allocations for one sell', async () => {
    const user = userEvent.setup();
    const { onSave } = renderModal();

    await user.click(screen.getByRole('button', { name: '賣出' }));
    await user.selectOptions(screen.getByLabelText('賣出哪一檔'), '009816');
    await user.type(screen.getByPlaceholderText('例如 1000 或 7335'), '7');
    const [firstLot, secondLot] = screen.getAllByPlaceholderText('0');
    await user.type(firstLot, '5');
    await user.type(secondLot, '2');

    await user.click(screen.getByRole('button', { name: '記錄交易' }));

    await waitFor(() =>
      expect(onSave).toHaveBeenCalledWith(
        expect.objectContaining({
          side: 'sell',
          symbol: '009816',
          shares: 7,
          lotAllocations: [
            { lotId: 'lot-a', shares: 5 },
            { lotId: 'lot-b', shares: 2 },
          ],
        }),
      ),
    );
  });

  it('fills every lot and the total when choosing 全部賣出', async () => {
    const user = userEvent.setup();
    const { onSave } = renderModal();

    await user.click(screen.getByRole('button', { name: '賣出' }));
    await user.selectOptions(screen.getByLabelText('賣出哪一檔'), '009816');
    await user.click(screen.getByRole('button', { name: '全部賣出' }));

    expect(screen.getByPlaceholderText('例如 1000 或 7335')).toHaveValue('15');
    expect(screen.getAllByPlaceholderText('0')).toHaveLength(2);
    expect(screen.getAllByPlaceholderText('0')[0]).toHaveValue('5');
    expect(screen.getAllByPlaceholderText('0')[1]).toHaveValue('10');

    await user.click(screen.getByRole('button', { name: '記錄交易' }));
    await waitFor(() =>
      expect(onSave).toHaveBeenCalledWith(
        expect.objectContaining({
          shares: 15,
          lotAllocations: [
            { lotId: 'lot-a', shares: 5 },
            { lotId: 'lot-b', shares: 10 },
          ],
        }),
      ),
    );
  });

  it('allows manual fee and tax values in the preview', async () => {
    const user = userEvent.setup();
    renderModal();

    await user.click(screen.getByRole('button', { name: '賣出' }));
    await user.selectOptions(screen.getByLabelText('賣出哪一檔'), '3010');
    await user.type(screen.getByPlaceholderText('例如 1000 或 7335'), '1');
    await user.type(screen.getByLabelText('手續費（留空自動試算）'), '7');
    await user.type(screen.getByLabelText('證交稅（留空自動試算）'), '3');

    await waitFor(() =>
      expect(api.previewTrade).toHaveBeenCalledWith(
        expect.objectContaining({ fee: 7, tax: 3 }),
      ),
    );
    expect(screen.getByLabelText('手續費（留空自動試算）')).toHaveValue('7');
    expect(screen.getByLabelText('證交稅（留空自動試算）')).toHaveValue('3');
  });
});
