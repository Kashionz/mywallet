import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import Button from '../Button';

afterEach(cleanup);

describe('Button 載入狀態', () => {
  it('平常：名稱是字、沒有 aria-busy、點了會觸發', () => {
    const onClick = vi.fn();
    render(
      <Button className="btn primary" onClick={onClick}>
        套用 3 檔
      </Button>,
    );
    const btn = screen.getByRole('button', { name: '套用 3 檔' });
    expect(btn).not.toHaveAttribute('aria-busy');
    fireEvent.click(btn);
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it('busy：aria-busy、名稱換成 busyLabel，畫面上的字留著（寬度不變），點了不觸發也不送出', () => {
    const onClick = vi.fn();
    const onSubmit = vi.fn((e: { preventDefault: () => void }) => e.preventDefault());
    render(
      <form onSubmit={onSubmit}>
        <Button type="submit" className="btn primary" busy busyLabel="處理中…" onClick={onClick}>
          套用 3 檔
        </Button>
      </form>,
    );
    const btn = screen.getByRole('button', { name: '處理中…' });
    expect(btn).toHaveAttribute('aria-busy', 'true');
    expect(btn).toHaveTextContent('套用 3 檔');
    expect(btn.querySelector('.fx-btn-spin')).not.toBeNull();
    fireEvent.click(btn);
    expect(onClick).not.toHaveBeenCalled();
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it('有圖示：轉圈疊在圖示那一格', () => {
    render(
      <Button className="btn" icon={<svg data-testid="glyph" />} busy>
        同步
      </Button>,
    );
    const slot = screen.getByTestId('glyph').closest('.fx-btn-icon');
    expect(slot?.querySelector('.fx-btn-spin')).not.toBeNull();
    expect(screen.getByRole('button', { name: '同步' })).toHaveAttribute('aria-busy', 'true');
  });
});
