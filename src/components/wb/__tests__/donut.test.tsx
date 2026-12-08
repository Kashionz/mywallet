import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { twdMoney } from '../../../format';
import Donut, { DonutCount } from '../Donut';

afterEach(cleanup);

const C = 2 * Math.PI * 40;
const segs = [
  { key: 'a', label: '台股', value: 300, color: '#111' },
  { key: 'b', label: '現金', value: 100, color: '#222' },
];

describe('Donut', () => {
  // 測試環境不跑掃圈：一畫出來就是整圈，各段長度照比例（扣掉段與段之間的縫）
  it('測試環境直接畫出整圈，各段照比例', () => {
    const { container } = render(<Donut segments={segs} selected={null} onSelect={() => {}} label="配置" />);
    const [a, b] = [...container.querySelectorAll('.wb-donut-seg')];
    expect(parseFloat(a!.getAttribute('stroke-dasharray')!)).toBeCloseTo(C * 0.75 - 0.9, 3);
    expect(parseFloat(b!.getAttribute('stroke-dasharray')!)).toBeCloseTo(C * 0.25 - 0.9, 3);
    expect(parseFloat(b!.getAttribute('stroke-dashoffset')!)).toBeCloseTo(-(C * 0.75 + 0.45), 3);
  });

  it('資料變了直接換成新比例；點選中的段再點一次是取消', () => {
    const onSelect = vi.fn();
    const { container, rerender } = render(<Donut segments={segs} selected="a" onSelect={onSelect} label="配置" />);
    rerender(
      <Donut
        segments={[segs[0]!, { ...segs[1]!, value: 300 }]}
        selected="a"
        onSelect={onSelect}
        label="配置"
      />,
    );
    const [a, b] = [...container.querySelectorAll('.wb-donut-seg')];
    expect(parseFloat(a!.getAttribute('stroke-dasharray')!)).toBeCloseTo(C * 0.5 - 0.9, 3);
    expect(a).toHaveClass('is-on');
    expect(b).toHaveClass('is-dim');
    fireEvent.click(a!);
    expect(onSelect).toHaveBeenLastCalledWith(null);
    fireEvent.click(b!);
    expect(onSelect).toHaveBeenLastCalledWith('b');
  });
});

describe('DonutCount', () => {
  it('測試環境直接寫終值；值變了跟著換', () => {
    const { rerender } = render(<DonutCount value={1_234_567} format={twdMoney} />);
    expect(screen.getByText('NT$1,234,567')).toBeInTheDocument();
    rerender(<DonutCount value={500} format={twdMoney} />);
    expect(screen.getByText('NT$500')).toBeInTheDocument();
  });
});
