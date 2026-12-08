import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import Switch from '../Switch';
import Badge from '../Badge';
import CategoryBars from '../CategoryBars';
import TargetsSplit from '../TargetsSplit';
import { MonthStepper, YearStepper } from '../Stepper';
import { EmptyRow, ToolsHead } from '../Table';
import type { Rebalance } from '../../../types';

afterEach(cleanup);

const rebalance = (over: Partial<Rebalance> = {}): Rebalance => ({
  enabled: true,
  band: 2,
  targets: { stock: 70, cash: 30 },
  balanced: false,
  rows: [
    { key: 'stock', label: '台股', current: 1_395_600, currentPct: 73.62, targetPct: 70, targetValue: 1_326_920, drift: 68_680, driftPct: 3.62, action: 'reduce', amount: -68_680 },
    { key: 'cash', label: '現金', current: 500_000, currentPct: 26.38, targetPct: 30, targetValue: 568_680, drift: -68_680, driftPct: -3.62, action: 'add', amount: 68_680 },
  ],
  ...over,
});

describe('Stepper', () => {
  it('MonthStepper：role=group「月份」，到最早／最晚那個月 disabled', () => {
    const onChange = vi.fn();
    const { rerender } = render(
      <MonthStepper month="2026-09" min="2026-07" max="2026-09" onChange={onChange}>
        9 月
      </MonthStepper>,
    );
    const group = screen.getByRole('group', { name: '月份' });
    expect(group).toHaveTextContent('9 月');
    expect(screen.getByRole('button', { name: '下個月' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: '上個月' }));
    expect(onChange).toHaveBeenCalledWith('2026-08');
    rerender(
      <MonthStepper month="2026-07" min="2026-07" max="2026-09" onChange={onChange}>
        7 月
      </MonthStepper>,
    );
    expect(screen.getByRole('button', { name: '上個月' })).toBeDisabled();
    expect(screen.getByRole('button', { name: '下個月' })).toBeEnabled();
  });

  it('按到頭：那顆變 disabled，焦點移到另一顆（不掉到 body）', () => {
    function Harness() {
      const [m, setM] = useState('2026-08');
      return (
        <MonthStepper month={m} min="2026-07" max="2026-09" onChange={setM}>
          {m}
        </MonthStepper>
      );
    }
    render(<Harness />);
    const next = screen.getByRole('button', { name: '下個月' });
    next.focus();
    fireEvent.click(next);
    expect(next).toBeDisabled();
    expect(screen.getByRole('button', { name: '上個月' })).toHaveFocus();
  });

  it('換月：中間只留新的字樣（測試環境不跑滑動），輪詢重畫同一個月不換字', () => {
    const { rerender, container } = render(
      <MonthStepper month="2026-09" min="2026-07" max="2026-09" onChange={vi.fn()}>
        9 月 · 3 筆
      </MonthStepper>,
    );
    rerender(
      <MonthStepper month="2026-09" min="2026-07" max="2026-09" onChange={vi.fn()}>
        9 月 · 4 筆
      </MonthStepper>,
    );
    expect(container.querySelector('.wb-step-label')).toHaveTextContent(/^9 月 · 4 筆$/);
    rerender(
      <MonthStepper month="2026-08" min="2026-07" max="2026-09" onChange={vi.fn()}>
        8 月 · 1 筆
      </MonthStepper>,
    );
    expect(container.querySelector('.wb-step-label')).toHaveTextContent(/^8 月 · 1 筆$/);
  });

  it('YearStepper 跟 MonthStepper 是同一個零件（同一組 class）', () => {
    const { container } = render(<YearStepper years={['2026', '2025']} year="2026" onChange={vi.fn()} />);
    expect(screen.getByRole('group', { name: '年份' })).toHaveClass('wb-stepper', 'wb-stepper-year');
    expect(container.querySelectorAll('.wb-step')).toHaveLength(2);
  });
});

describe('Table 零件', () => {
  it('EmptyRow：一列一格、橫跨所有欄；ToolsHead 是給螢幕閱讀器的「操作」欄', () => {
    render(
      <div role="table" aria-label="t">
        <div role="row">
          <span role="columnheader">日期</span>
          <ToolsHead />
        </div>
        <div role="rowgroup">
          <EmptyRow cols={2}>讀取中…</EmptyRow>
        </div>
      </div>,
    );
    expect(screen.getAllByRole('columnheader').map((h) => h.textContent)).toEqual(['日期', '操作']);
    expect(screen.getByRole('cell')).toHaveAttribute('aria-colspan', '2');
    expect(screen.getByRole('cell')).toHaveTextContent('讀取中…');
  });
});

describe('Badge', () => {
  it('大一號的圓角徽章是 .round，不是按鈕的 .pill（不會吃到框線與 hover）', () => {
    const { container } = render(<Badge tone="warn" pill>需調整</Badge>);
    const badge = container.querySelector('.wb-badge')!;
    expect(badge).toHaveClass('wb-badge', 'warn', 'round');
    expect(badge).not.toHaveClass('pill');
  });
});

describe('Switch', () => {
  it('role=switch、aria-checked、點了回傳相反值', () => {
    const onChange = vi.fn();
    render(<Switch checked label="薪資 啟用狀態" onChange={onChange} />);
    const sw = screen.getByRole('switch', { name: '薪資 啟用狀態' });
    expect(sw).toHaveAttribute('aria-checked', 'true');
    expect(sw).toHaveTextContent('啟用');
    fireEvent.click(sw);
    expect(onChange).toHaveBeenCalledWith(false);
  });

  it('沒有 onChange 就是唯讀', () => {
    render(<Switch checked={false} label="健身房" />);
    expect(screen.getByRole('switch')).toBeDisabled();
    expect(screen.getByRole('switch')).toHaveTextContent('停用');
  });

  it('按住只壓住圓鈕、不切換；放開後的 click 才切換', () => {
    const onChange = vi.fn();
    render(<Switch checked={false} label="自動連線" onChange={onChange} />);
    const sw = screen.getByRole('switch');
    fireEvent.pointerDown(sw, { button: 0 });
    fireEvent.keyDown(sw, { key: ' ' });
    expect(onChange).not.toHaveBeenCalled();
    fireEvent.pointerUp(sw);
    fireEvent.keyUp(sw, { key: ' ' });
    fireEvent.click(sw);
    expect(onChange).toHaveBeenCalledWith(true);
    expect(sw.querySelector('.track .knob')).not.toBeNull();
  });
});

describe('CategoryBars', () => {
  it('依排名配色、條寬＝佔比', () => {
    const { container } = render(
      <CategoryBars items={[{ key: 'a', label: '居住', amount: 18_000, share: 0.436 }]} />,
    );
    expect(screen.getByText('居住')).toBeInTheDocument();
    expect(screen.getByText('43.6%')).toBeInTheDocument();
    const fill = container.querySelector('.fill') as HTMLElement;
    // 填色佔滿軌道、用 clip-path 露出比例（24-fx-progress.css）：比例寫在 --fx-p
    expect(fill).toHaveClass('fx-fill');
    expect(fill.style.getPropertyValue('--fx-p')).toBe('43.6%');
    expect(fill.style.width).toBe('');
    expect(fill.style.background).toBe('var(--chart-1)');
  });
});

describe('目標配置', () => {
  it('建議文字：台股超配', () => {
    const { container } = render(<TargetsSplit rebalance={rebalance()} title="目標偏離" />);
    expect(container.querySelector('.tg-hint')!.textContent).toBe(
      '台股超配 3.6pp。賣出約 NT$68,680 台股轉入現金即可回到 70 / 30。',
    );
  });

  it('建議文字：已達標', () => {
    const { container } = render(<TargetsSplit rebalance={rebalance({ balanced: true })} title="目標偏離" />);
    expect(container.querySelector('.tg-hint')!.textContent).toBe('兩類都在目標 ±2pp 以內，不需要調整。');
  });

  it('目標條：比重、刻度、超配 / 低配；舊後端沒有每檔建議時退回類別金額', () => {
    render(<TargetsSplit rebalance={rebalance()} title="目標偏離" />);
    expect(screen.getByText('需調整')).toBeInTheDocument();
    expect(screen.getByText('超配 +3.6pp · 賣出 NT$68,680')).toBeInTheDocument();
    expect(screen.getByText('低配 −3.6pp')).toBeInTheDocument();
    expect(screen.getByText(/建議賣出台股約 NT\$68,680/)).toBeInTheDocument();
  });

  it('有每檔建議時列出股數與合計', () => {
    const r = {
      ...rebalance(),
      holdings: [
        { stockId: 's1', symbol: '2330', name: '台積電', action: 'reduce', shares: 24, price: 1180, amount: 28_320 },
        { stockId: 's2', symbol: '2603', name: '長榮', action: 'reduce', shares: 49, price: 205, amount: 10_045 },
      ],
    } as Rebalance;
    render(<TargetsSplit rebalance={r} title="類別配置" />);
    expect(screen.getByText('2330')).toBeInTheDocument();
    expect(screen.getAllByText('賣出')).toHaveLength(2);
    expect(screen.getByText('合計賣出')).toBeInTheDocument();
    expect(screen.getByText('NT$38,365')).toBeInTheDocument();
  });

  it('沒設目標：給設定入口', () => {
    const onEdit = vi.fn();
    render(<TargetsSplit rebalance={rebalance({ enabled: false })} title="目標偏離" onEditTargets={onEdit} />);
    fireEvent.click(screen.getByRole('button', { name: '設定目標' }));
    expect(onEdit).toHaveBeenCalled();
  });
});
