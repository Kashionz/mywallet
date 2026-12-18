import { render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { designData } from '../../../../e2e/fixtures/design-data';
import { setHoldingAmountsHidden, setTotalsHidden } from '../../../privacy';
import type { Snapshot } from '../../../types';
import { SellAllReceipt } from '../parts/MobileInvestSheet';

const snap = designData.snapshot as Snapshot;

afterEach(() => {
  setHoldingAmountsHidden(false);
  setTotalsHidden(false);
});

describe('手機全部賣出試算', () => {
  it('有一檔沒有即時報價：講出來，實收損益寫「—」', () => {
    const stocks = snap.stocks.map((s, i) => (i === 0 ? { ...s, hasLivePrice: false } : s));
    render(<SellAllReceipt snap={{ ...snap, stocks }} />);
    expect(screen.getByText('1 檔沒有即時報價，以成本價估算')).toBeInTheDocument();
    expect(screen.getByText('實收損益').nextElementSibling).toHaveTextContent(/^—$/);
  });

  it('有美股時稅不寫成證交稅；有加密貨幣時講明手續費沒估', () => {
    const us = { ...snap.stocks[0]!, id: 'us', symbol: 'AAPL', market: 'US', currency: 'USD', feeNote: '0.08%' };
    const btc = { ...us, id: 'btc', symbol: 'BTC', market: 'CRYPTO', category: 'crypto' as const, feeNote: null };
    const { rerender } = render(<SellAllReceipt snap={snap} />);
    expect(screen.getByText('證交稅')).toBeInTheDocument();
    rerender(<SellAllReceipt snap={{ ...snap, stocks: [...snap.stocks, us, btc] }} />);
    expect(screen.getByText('交易稅與規費')).toBeInTheDocument();
    expect(screen.getByText(/加密貨幣的平台手續費沒有估算/)).toBeInTheDocument();
  });
});
