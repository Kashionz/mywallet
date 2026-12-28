import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DOTS, TickBar, TickMeter } from '../Kit';

afterEach(cleanup);

const parts = [
  { key: 'stock', label: '台股', value: 35.9, color: 'red' },
  { key: 'crypto', label: '加密貨幣', value: 34.5, color: 'blue' },
  { key: 'tiny', label: '零頭', value: 0.4, color: 'green' },
  { key: 'none', label: '沒有', value: 0, color: 'gray' },
];

describe('TickBar：一列圓點', () => {
  it('一整列剛好 25 顆，一類一組；不到一顆的類別留一顆，0 的不畫', () => {
    const { container } = render(<TickBar parts={parts} label="資產組成" />);
    expect(DOTS).toBe(25);
    expect(container.querySelectorAll('.mx-dots i')).toHaveLength(25);
    const groups = [...container.querySelectorAll<HTMLElement>('.mx-dots-grp')];
    expect(groups.map((g) => g.dataset.seg)).toEqual(['stock', 'crypto', 'tiny']);
    expect(groups[2]!.querySelectorAll('i')).toHaveLength(1);
    expect(screen.getByRole('img', { name: '資產組成' })).toBeInTheDocument();
  });

  it('選中的那一組標 on，其他的跟著整列調淡；點一組就選那一組', () => {
    const onPick = vi.fn();
    const { container } = render(<TickBar parts={parts} label="資產組成" active="crypto" onPick={onPick} />);
    expect(container.querySelector('.mx-dots')).toHaveClass('has-active');
    expect(container.querySelector('.mx-dots-grp.on')).toHaveAttribute('data-seg', 'crypto');
    fireEvent.click(container.querySelector('[data-seg="stock"]')!);
    expect(onPick).toHaveBeenCalledWith('stock');
  });
});

describe('TickMeter：一顆顆小膠囊', () => {
  it('亮幾顆跟數字一樣；沒滿不會全亮', () => {
    const { container, rerender } = render(<TickMeter value={3} max={10} total={10} label="已還 3 期" />);
    expect(container.querySelectorAll('.mx-meter i')).toHaveLength(10);
    expect(container.querySelectorAll('.mx-meter i.f')).toHaveLength(3);
    rerender(<TickMeter value={9.9} max={10} total={10} label="快還完" />);
    expect(container.querySelectorAll('.mx-meter i.f')).toHaveLength(9);
  });
});
