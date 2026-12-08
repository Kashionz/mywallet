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

describe('Button 結果狀態（morph）', () => {
  it('done：字換成 doneLabel（也是無障礙名稱）、原本的字留在同一格撐住寬度，沒有 aria-busy、點了照樣觸發', () => {
    const onClick = vi.fn();
    const { container } = render(
      <Button className="btn" status="done" doneLabel="已同步" errorLabel="同步失敗" onClick={onClick}>
        同步
      </Button>,
    );
    const btn = screen.getByRole('button', { name: '已同步' });
    expect(btn).toHaveAttribute('data-status', 'done');
    expect(btn).toHaveClass('is-done');
    expect(btn).not.toHaveAttribute('aria-busy');
    // 原本的字、失敗的字都還在同一格裡（只是看不見、報讀器跳過）—— 寬度取三者最寬的
    expect(container.querySelector('.fx-btn-label.is-morph')).not.toBeNull();
    expect(container.querySelector('.fx-btn-text')).toHaveAttribute('aria-hidden', 'true');
    expect(container.querySelector('.fx-btn-alt.is-error')).toHaveAttribute('aria-hidden', 'true');
    // 沒有圖示的鈕：勾跟字放在一起
    expect(container.querySelector('.fx-btn-alt.is-done .fx-btn-result-ico.is-done svg')).not.toBeNull();
    fireEvent.click(btn);
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it('error：名稱換成 errorLabel、圖示格換成「!」', () => {
    const { container } = render(
      <Button className="btn" icon={<svg data-testid="glyph" />} status="error" errorLabel="同步失敗">
        同步
      </Button>,
    );
    expect(screen.getByRole('button', { name: '同步失敗' })).toHaveClass('is-error');
    expect(container.querySelector('.fx-btn-icon .fx-btn-result-ico.is-error')).not.toBeNull();
  });

  it('idle：結果字藏著，名稱是原本的字', () => {
    render(
      <Button className="btn" status="idle" doneLabel="已同步">
        同步
      </Button>,
    );
    expect(screen.getByRole('button', { name: '同步' })).not.toHaveAttribute('data-status');
  });

  it('沒給結果字：只換圖示，名稱不變；busy 優先於 status', () => {
    const { container, rerender } = render(
      <Button className="btn" status="done">
        儲存
      </Button>,
    );
    expect(screen.getByRole('button', { name: '儲存' })).toHaveClass('is-done');
    expect(container.querySelector('.fx-btn-result-ico.is-center')).not.toBeNull();
    rerender(
      <Button className="btn" status="done" busy busyLabel="處理中…">
        儲存
      </Button>,
    );
    expect(screen.getByRole('button', { name: '處理中…' })).toHaveAttribute('aria-busy', 'true');
  });
});
