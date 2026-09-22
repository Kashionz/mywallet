import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import Modal from '../Modal';
import ConfirmDialog from '../ConfirmDialog';
import { mockViewport } from '../../test/viewport';

afterEach(() => {
  cleanup();
  mockViewport('desktop');
});

describe('Modal 外殼', () => {
  it('標題 h3、右上「關閉」、卡片寬度照 maxWidth（預設 560）', () => {
    const { rerender } = render(
      <Modal title="記一筆" onClose={vi.fn()}>
        <p>內容</p>
      </Modal>,
    );
    const dialog = screen.getByRole('dialog', { name: '記一筆' });
    expect(screen.getByRole('heading', { name: '記一筆' }).tagName).toBe('H3');
    expect(screen.getByRole('button', { name: '關閉' })).toHaveClass('modal-close');
    expect(dialog).toHaveStyle({ width: '560px' });
    expect(dialog.parentElement).toHaveClass('modal-pos');
    rerender(
      <Modal title="設定" maxWidth={620} onClose={vi.fn()}>
        <p>內容</p>
      </Modal>,
    );
    expect(screen.getByRole('dialog', { name: '設定' })).toHaveStyle({ width: '620px' });
  });

  it('onBack：標題左邊出現 ‹（名稱＝backLabel），按了呼叫 onBack、不關視窗', () => {
    const onBack = vi.fn();
    const onClose = vi.fn();
    render(
      <Modal title="行情連線" onBack={onBack} backLabel="返回設定" onClose={onClose}>
        <p>內容</p>
      </Modal>,
    );
    fireEvent.click(screen.getByRole('button', { name: '返回設定' }));
    expect(onBack).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
  });

  it('tabs：放在標題列與內容之間，卡片標上 modal--tabbed；footer 在最後', () => {
    render(
      <Modal title="記一筆" tabs={<div role="tablist" aria-label="類型" />} footer={<button type="button">儲存</button>} onClose={vi.fn()}>
        <p>內容</p>
      </Modal>,
    );
    const dialog = screen.getByRole('dialog');
    expect(dialog).toHaveClass('modal--tabbed');
    const parts = Array.from(dialog.children).map((el) => el.className);
    expect(parts).toEqual(['modal-head', 'modal-tabs', 'modal-body', 'modal-actions']);
  });

  it('點遮罩關閉；點卡片裡面不關', async () => {
    const onClose = vi.fn();
    render(
      <Modal title="記一筆" onClose={onClose}>
        <input aria-label="欄位" />
      </Modal>,
    );
    // Radix 在掛載後的下一個 tick 才開始聽「點外面」
    await new Promise((r) => setTimeout(r, 0));
    fireEvent.pointerDown(screen.getByLabelText('欄位'));
    fireEvent.click(screen.getByLabelText('欄位'));
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    // 這版 Radix 把左鍵的「點外面」延到 click 才判定
    const overlay = document.querySelector('.overlay')!;
    fireEvent.pointerDown(overlay);
    fireEvent.click(overlay);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
  });

  it('Esc：焦點在展開中的 combobox 時不關（留給它收清單）', async () => {
    const onClose = vi.fn();
    render(
      <Modal title="記一筆" onClose={onClose}>
        <input role="combobox" aria-expanded="true" aria-controls="x" aria-label="股票" autoFocus />
      </Modal>,
    );
    const combo = screen.getByRole('combobox');
    await waitFor(() => expect(document.activeElement).toBe(combo));
    fireEvent.keyDown(combo, { key: 'Escape' });
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    combo.setAttribute('aria-expanded', 'false');
    fireEvent.keyDown(combo, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('手機：底部彈出（modal--sheet），定位層換成 modal-pos--sheet', () => {
    mockViewport('mobile');
    render(
      <Modal title="記一筆" onClose={vi.fn()}>
        <p>內容</p>
      </Modal>,
    );
    const dialog = screen.getByRole('dialog');
    expect(dialog).toHaveClass('modal--sheet');
    expect(dialog.parentElement).toHaveClass('modal-pos', 'modal-pos--sheet');
    expect(document.querySelector('.overlay')).toHaveClass('overlay--sheet');
  });

  it('description：aria-describedby 指到那行說明（不是被清掉）', () => {
    render(
      <Modal title="編輯持股" description="可分批輸入不同成本，自動加權平均。" onClose={vi.fn()}>
        <p>內容</p>
      </Modal>,
    );
    const dialog = screen.getByRole('dialog', { name: '編輯持股' });
    const id = dialog.getAttribute('aria-describedby');
    expect(id).toBeTruthy();
    expect(document.getElementById(id!)).toHaveTextContent('可分批輸入不同成本');
    expect(dialog).toHaveAccessibleDescription(/自動加權平均/);
  });

  it('沒有 description：仍有隱藏描述，id 是 Radix 產的（不是寫死的常數，疊兩個也不會撞）', () => {
    const { unmount } = render(
      <Modal title="記一筆" onClose={vi.fn()}>
        <p>內容</p>
      </Modal>,
    );
    const first = screen.getByRole('dialog', { name: '記一筆' }).getAttribute('aria-describedby');
    expect(first).toBeTruthy();
    expect(first).not.toBe('modal-desc');
    expect(document.getElementById(first!)).toHaveTextContent('記一筆');
    expect(document.querySelectorAll('#modal-desc')).toHaveLength(0);
    unmount();

    render(
      <Modal title="設定" onClose={vi.fn()}>
        <p>內容</p>
      </Modal>,
    );
    expect(screen.getByRole('dialog', { name: '設定' }).getAttribute('aria-describedby')).not.toBe(first);
  });
});

describe('ConfirmDialog 外觀與行為', () => {
  it('危險動作用 danger-fill；點遮罩不會關（要明確選擇）', async () => {
    const onCancel = vi.fn();
    render(<ConfirmDialog title="刪除支出" body={'確定刪除？\n\n不會動現金。'} onCancel={onCancel} onConfirm={vi.fn()} />);
    const dialog = screen.getByRole('alertdialog', { name: '刪除支出' });
    expect(dialog).toHaveClass('modal', 'modal--confirm');
    expect(screen.getByRole('button', { name: '確定刪除' })).toHaveClass('primary', 'danger-fill');
    expect(dialog).toHaveAccessibleDescription(/不會動現金/);
    await new Promise((r) => setTimeout(r, 0));
    fireEvent.pointerDown(document.querySelector('.overlay')!);
    fireEvent.click(document.querySelector('.overlay')!);
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.getByRole('alertdialog')).toBeInTheDocument();
    expect(onCancel).not.toHaveBeenCalled();
  });

  it("tone='accent'：不是破壞性的確認用主色", () => {
    render(<ConfirmDialog title="套用" body="確定？" confirmLabel="套用" tone="accent" onCancel={vi.fn()} onConfirm={vi.fn()} />);
    expect(screen.getByRole('button', { name: '套用' })).not.toHaveClass('danger-fill');
  });
});
