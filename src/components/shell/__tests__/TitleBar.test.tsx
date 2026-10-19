import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import TitleBar from '../TitleBar';

const win = vi.hoisted(() => ({
  isMaximized: vi.fn(),
  onResized: vi.fn(),
  minimize: vi.fn(),
  toggleMaximize: vi.fn(),
  close: vi.fn(),
}));

vi.mock('@tauri-apps/api/window', () => ({ getCurrentWindow: () => win }));

let resized: (() => void) | undefined;
const unlisten = vi.fn();

beforeEach(() => {
  win.isMaximized.mockResolvedValue(false);
  win.onResized.mockImplementation(async (cb: () => void) => {
    resized = cb;
    return unlisten;
  });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  resized = undefined;
});

describe('標題列', () => {
  it('Windows：三顆鈕各自呼叫視窗 API，關閉走 close（收到系統匣）', async () => {
    render(<TitleBar chrome="custom" />);
    await waitFor(() => expect(win.onResized).toHaveBeenCalled());

    fireEvent.click(screen.getByRole('button', { name: '最小化' }));
    fireEvent.click(screen.getByRole('button', { name: '最大化' }));
    fireEvent.click(screen.getByRole('button', { name: '關閉' }));
    expect(win.minimize).toHaveBeenCalledOnce();
    expect(win.toggleMaximize).toHaveBeenCalledOnce();
    expect(win.close).toHaveBeenCalledOnce();
  });

  it('最大化之後換成「還原」鈕（不管是怎麼最大化的，看 resize 後的實際狀態）', async () => {
    render(<TitleBar chrome="custom" />);
    await screen.findByRole('button', { name: '最大化' });
    await waitFor(() => expect(resized).toBeDefined());

    win.isMaximized.mockResolvedValue(true);
    await act(async () => resized?.());
    expect(await screen.findByRole('button', { name: '還原' })).toBeInTheDocument();
  });

  it('拖曳帶本身可拖；鈕不進 Tab 順序', () => {
    const { container } = render(<TitleBar chrome="custom" />);
    expect(container.querySelector('.titlebar')).toHaveAttribute('data-tauri-drag-region');
    for (const btn of screen.getAllByRole('button')) expect(btn).toHaveAttribute('tabindex', '-1');
  });

  it('macOS：只有拖曳帶，不畫鈕（原生紅綠燈）', () => {
    const { container } = render(<TitleBar chrome="overlay" />);
    expect(container.querySelector('.titlebar')).toHaveAttribute('data-tauri-drag-region');
    expect(screen.queryAllByRole('button')).toHaveLength(0);
    expect(win.onResized).not.toHaveBeenCalled();
  });

  it('視窗失焦時標記 data-focused=false，回來就拿掉', () => {
    const { container } = render(<TitleBar chrome="custom" />);
    const bar = container.querySelector('.titlebar')!;
    act(() => {
      window.dispatchEvent(new Event('blur'));
    });
    expect(bar).toHaveAttribute('data-focused', 'false');
    act(() => {
      window.dispatchEvent(new Event('focus'));
    });
    expect(bar).not.toHaveAttribute('data-focused');
  });

  it('卸載時取消 resize 監聽', async () => {
    const { unmount } = render(<TitleBar chrome="custom" />);
    await waitFor(() => expect(resized).toBeDefined());
    unmount();
    expect(unlisten).toHaveBeenCalledOnce();
  });
});
