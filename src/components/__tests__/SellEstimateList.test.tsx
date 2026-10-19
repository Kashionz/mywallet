import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { designData } from '../../../e2e/fixtures/design-data';
import type { StockRow } from '../../types';
import { SellEstimateList } from '../StockDetail';

afterEach(cleanup);

const base = designData.snapshot.stocks[0]!;
const foreign = (market: string, fee: number, feeNote: string | null, tax = 0): StockRow => ({
  ...base,
  market,
  category: market === 'CRYPTO' ? 'crypto' : 'usStock',
  currency: 'USD',
  marketValue: 100_000,
  sellFee: fee,
  sellTax: tax,
  netProceeds: 100_000 - fee - tax,
  feeNote,
});

describe('SellEstimateList', () => {
  it('英股：手續費 0.15%、不列證交稅、算實收淨額', () => {
    const { container } = render(<SellEstimateList r={foreign('UK', 150, '0.15%')} />);
    const terms = [...container.querySelectorAll('dt')].map((d) => d.textContent);
    expect(terms).toEqual(['市值', '手續費 · 0.15%', '實收淨額', '實收損益']);
    expect(container).toHaveTextContent('99,850');
  });

  it('美股：手續費照後端的說明、另列證管會徵費', () => {
    const { container } = render(<SellEstimateList r={foreign('US', 96, 'ETF 每筆 US$3', 1.6)} />);
    const terms = [...container.querySelectorAll('dt')].map((d) => d.textContent);
    expect(terms).toEqual(['市值', '手續費 · ETF 每筆 US$3', '證管會徵費 · 0.00206%', '實收淨額', '實收損益']);
    expect(container).toHaveTextContent('99,902');
  });

  it('加密貨幣、舊後端（沒有 feeNote）：費用不估算', () => {
    for (const r of [foreign('CRYPTO', 0, null), { ...foreign('US', 0, null), feeNote: undefined }]) {
      const { container, unmount } = render(<SellEstimateList r={r} />);
      expect(container).toHaveTextContent('不估算（依平台而定）');
      unmount();
    }
  });
});
