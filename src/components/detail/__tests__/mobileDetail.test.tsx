import { fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { designData } from '../../../../e2e/fixtures/design-data';
import { setHoldingAmountsHidden } from '../../../privacy';
import { mockViewport } from '../../../test/viewport';
import type { Snapshot, StockRow } from '../../../types';
import StockDetailSheet from '../../StockDetailSheet';
import { costTicks, RULER_HALF } from '../ruler';

const snap = designData.snapshot as Snapshot;
const tsmc = snap.stocks.find((s) => s.symbol === '2330')!;

const open = (row: StockRow = tsmc, canEdit = true, s: Snapshot = snap) => {
  mockViewport('mobile');
  const on = { onClose: vi.fn(), onTrade: vi.fn(), onEdit: vi.fn(), onSplit: vi.fn(), onDelete: vi.fn() };
  render(<StockDetailSheet row={row} snap={s} canEdit={canEdit} {...on} />);
  return { dlg: screen.getByRole('dialog', { name: `${row.symbol} ${row.name}` }), on };
};

afterEach(() => setHoldingAmountsHidden(false));

describe('成本尺的格數', () => {
  it('一格 1%，放不下才放大格距；負的往左', () => {
    expect(costTicks(9.26)).toEqual({ step: 1, lit: 9 });
    expect(costTicks(-13.14)).toEqual({ step: 1, lit: -13 });
    expect(costTicks(39.5)).toEqual({ step: 2, lit: 20 });
    expect(costTicks(137)).toEqual({ step: 5, lit: 27 });
  });
  it('有賺賠至少一格，打平是零格，再多也不超出尺', () => {
    expect(costTicks(0.2).lit).toBe(1);
    expect(costTicks(-0.2).lit).toBe(-1);
    expect(costTicks(0).lit).toBe(0);
    expect(costTicks(Number.NaN).lit).toBe(0);
    expect(costTicks(99_999).lit).toBe(RULER_HALF);
  });
});

describe('手機個股明細', () => {
  it('單價、漲跌、走勢、部位與批次都在；動作維持原本的名稱', () => {
    const { dlg, on } = open();
    expect(within(dlg).getByRole('region', { name: '現價' })).toHaveTextContent('NT$1,180');
    expect(within(dlg).getByRole('img', { name: /^7 日走勢：NT\$1,040 到 NT\$1,180/ })).toBeInTheDocument();
    expect(within(dlg).getByRole('img', { name: /高於均價 9\.26%，一格 1%/ })).toBeInTheDocument();
    expect(dlg.querySelector('[data-metric="pl"]')).toHaveTextContent('未實現損益 +NT$50,000 (+9.26%)');
    expect(within(dlg).getByRole('region', { name: '批次明細' })).toBeInTheDocument();
    fireEvent.click(within(dlg).getByRole('button', { name: '記錄賣出' }));
    expect(on.onTrade).toHaveBeenCalledWith('sell');
    fireEvent.click(within(dlg).getByRole('button', { name: '編輯持股' }));
    fireEvent.click(within(dlg).getByRole('button', { name: '拆股／合股' }));
    fireEvent.click(within(dlg).getByRole('button', { name: '刪除' }));
    expect([on.onEdit, on.onSplit, on.onDelete].map((f) => f.mock.calls.length)).toEqual([1, 1, 1]);
  });

  it('唯讀：沒有任何寫入入口，賣出試算照樣看得到', () => {
    const { dlg } = open(tsmc, false);
    for (const name of ['記錄加碼', '記錄賣出', '編輯持股', '拆股／合股', '刪除']) {
      expect(within(dlg).queryByRole('button', { name })).toBeNull();
    }
    expect(within(dlg).getByRole('button', { name: /^全部賣出試算/ })).toBeInTheDocument();
  });

  it('沒有即時報價：講清楚是估的，損益是「—」不是 0，也不畫成本尺與假走勢', () => {
    const row: StockRow = { ...tsmc, hasLivePrice: false, price: tsmc.avgCost, change: null, changePercent: null, previousClose: null };
    const { dlg } = open(row, true, { ...snap, sparklines: {} });
    expect(within(dlg).getByRole('region', { name: '現價' })).toHaveTextContent('無即時報價，以成本價估算');
    expect(dlg.querySelector('[data-metric="pl"]')).toHaveTextContent(/未實現損益 —/);
    expect(within(dlg).queryByRole('img', { name: /均價/ })).toBeNull();
    expect(within(dlg).queryByRole('img', { name: /7 日走勢/ })).toBeNull();
    // 試算裡的損益也不能寫成確定的數字（用成本價算出來的只是費稅）
    const pl = within(dlg).getByText('實收損益').nextElementSibling!;
    expect(pl).toHaveTextContent(/^—$/);
    expect(pl).not.toHaveClass('down');
  });

  it('兩家券商的批次跟上面的部位同一種寫法：整千股也寫股數，不寫「張」', () => {
    const lots = [{ shares: 1000, cost: 236, broker: '永豐' }, { shares: 500, cost: 240, broker: '富邦' }];
    const { dlg } = open({ ...tsmc, shares: 1500, lots });
    const list = within(dlg).getByRole('region', { name: '批次明細' });
    expect(list).toHaveTextContent('1,000 股');
    expect(list).toHaveTextContent('@ NT$236');
    expect(list).not.toHaveTextContent('張');
  });

  it('持股只看 %：市值、股數與損益金額都遮起來，報酬率照常', () => {
    setHoldingAmountsHidden(true);
    const { dlg } = open();
    expect(dlg.querySelector('[data-metric="mv"]')).not.toHaveTextContent('590,000');
    expect(dlg.querySelector('[data-metric="pl"]')).toHaveTextContent('+9.26%');
    expect(dlg).not.toHaveTextContent('50,000');
    expect(dlg).not.toHaveTextContent('500 股');
    // 稅率固定 0.3%，看得到稅就能除回市值
    expect(within(dlg).getByText('證交稅').nextElementSibling).toHaveTextContent('已隱藏');
  });
});
