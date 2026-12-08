import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import CopyButton from '../CopyButton';

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function stubClipboard(writeText: (text: string) => Promise<void>) {
  vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } });
}

describe('CopyButton', () => {
  it('複製成功：字變成「已複製」約 1.5 秒再變回來；要複製的字按下去才算', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const writeText = vi.fn((_text: string) => Promise.resolve());
    stubClipboard(writeText);
    const text = vi.fn(() => '{"a":1}');
    const onCopied = vi.fn();
    render(
      <CopyButton text={text} onCopied={onCopied}>
        複製 JSON
      </CopyButton>,
    );
    expect(text).not.toHaveBeenCalled();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '複製 JSON' }));
    });
    expect(writeText).toHaveBeenCalledWith('{"a":1}');
    expect(onCopied).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('button', { name: '已複製' })).toHaveAttribute('data-status', 'done');
    act(() => vi.advanceTimersByTime(1_500));
    expect(screen.getByRole('button', { name: '複製 JSON' })).not.toHaveAttribute('data-status');
  });

  it('剪貼簿拒絕：變成「複製失敗」，交給呼叫端講替代做法', async () => {
    const err = new Error('denied');
    stubClipboard(() => Promise.reject(err));
    const onCopyError = vi.fn();
    render(
      <CopyButton text="x" onCopyError={onCopyError}>
        複製
      </CopyButton>,
    );
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '複製' }));
    });
    expect(screen.getByRole('button', { name: '複製失敗' })).toHaveAttribute('data-status', 'error');
    expect(onCopyError).toHaveBeenCalledWith(err);
  });

  it('沒有 navigator.clipboard、execCommand 也失敗：算失敗，不假裝複製到了', async () => {
    vi.stubGlobal('navigator', { ...navigator, clipboard: undefined });
    const exec = vi.fn(() => false);
    Object.defineProperty(document, 'execCommand', { configurable: true, value: exec });
    render(<CopyButton text="x">複製</CopyButton>);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '複製' }));
    });
    expect(exec).toHaveBeenCalledWith('copy');
    expect(screen.getByRole('button', { name: '複製失敗' })).toBeInTheDocument();
    expect(document.querySelector('textarea')).toBeNull();
  });
});
