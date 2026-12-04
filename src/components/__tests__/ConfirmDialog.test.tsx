import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import ConfirmDialog from '../ConfirmDialog';
import Modal from '../Modal';

afterEach(cleanup);

describe('ConfirmDialog', () => {
  it('寫入失敗：確認框留著、把錯誤講出來，可以再按一次', async () => {
    const onConfirm = vi.fn().mockRejectedValueOnce(new Error('後端爆了（測試）')).mockResolvedValueOnce(undefined);
    render(<ConfirmDialog title="刪除交易紀錄" body="不會還原持股或現金" onCancel={vi.fn()} onConfirm={onConfirm} />);
    fireEvent.click(screen.getByRole('button', { name: '確定刪除' }));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('後端爆了（測試）');
    expect(screen.getByRole('alertdialog')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '確定刪除' })).toBeEnabled();

    // 再按一次成功：確認框自己收掉（退場才播得出來、焦點才回得去）
    fireEvent.click(screen.getByRole('button', { name: '確定刪除' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(onConfirm).toHaveBeenCalledTimes(2);
  });

  it('成功之後自己關，不是等呼叫端把它從樹上拿掉', async () => {
    const onCancel = vi.fn();
    render(
      <ConfirmDialog title="刪除交易紀錄" body="不會還原持股或現金" onCancel={onCancel} onConfirm={vi.fn()} />,
    );
    fireEvent.click(screen.getByRole('button', { name: '確定刪除' }));
    // 退場結束後才呼叫 onCancel —— 呼叫端就是在那裡收掉 pending 狀態
    await waitFor(() => expect(onCancel).toHaveBeenCalled());
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it('內文裡的日期與代號是等寬（跟畫面上其他數字同一種寫法）', () => {
    render(
      <ConfirmDialog
        title="刪除交易紀錄"
        body={['確定要刪除 2026-09-18「台積電 2330」這筆買進嗎？', '', '不會還原持股或現金。'].join('\n')}
        onCancel={vi.fn()}
        onConfirm={vi.fn()}
      />,
    );
    const body = document.querySelector('.confirm-body')!;
    const nums = [...body.querySelectorAll('.num')].map((el) => el.textContent);
    expect(nums).toContain('2026-09-18');
    expect(nums).toContain('2330');
    // 引號裡的名稱：拿掉引號、粗體
    expect(body.querySelector('.confirm-name')).toHaveTextContent('台積電 2330');
    expect(body.textContent).not.toContain('「');
    // 空一行之後是另一段（淡一階的補充）
    expect(body.querySelector('.confirm-lead')).toHaveTextContent('確定要刪除 2026-09-18台積電 2330這筆買進嗎？');
    expect(body.querySelector('.confirm-note')).toHaveTextContent('不會還原持股或現金。');
  });
});

/** 由狀態打開（沒有 Dialog.Trigger）的對話框，跟 App 的 `Pending` 一樣 */
function Harness({ kind }: { kind: 'modal' | 'confirm' }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        開
      </button>
      {open &&
        (kind === 'modal' ? (
          <Modal title="新增交易" onClose={() => setOpen(false)}>
            <input aria-label="欄位" />
          </Modal>
        ) : (
          <ConfirmDialog title="刪除" body="確定？" onCancel={() => setOpen(false)} onConfirm={() => setOpen(false)} />
        ))}
    </>
  );
}

describe('關閉後焦點回到打開它的那顆鈕', () => {
  it.each(['modal', 'confirm'] as const)('%s：Esc 關掉 → 焦點回到觸發鈕，不是 body', async (kind) => {
    render(<Harness kind={kind} />);
    const opener = screen.getByRole('button', { name: '開' });
    opener.focus();
    fireEvent.click(opener);
    const dialog = await screen.findByRole(kind === 'modal' ? 'dialog' : 'alertdialog');
    await waitFor(() => expect(dialog.contains(document.activeElement)).toBe(true));
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole(kind === 'modal' ? 'dialog' : 'alertdialog')).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(opener));
  });
});

describe('ConfirmDialog：取消與確定是兩條路', () => {
  it('取消只呼叫 onCancel；確定成功之後呼叫 onAfterConfirm（從明細開的確認框：取消回明細、確定就關）', async () => {
    const onCancel = vi.fn();
    const onAfterConfirm = vi.fn();
    const { unmount } = render(
      <ConfirmDialog title="刪除" body="x" onCancel={onCancel} onAfterConfirm={onAfterConfirm} onConfirm={vi.fn()} />,
    );
    fireEvent.click(screen.getByRole('button', { name: '取消' }));
    await waitFor(() => expect(onCancel).toHaveBeenCalled());
    expect(onAfterConfirm).not.toHaveBeenCalled();
    unmount();

    const cancel2 = vi.fn();
    const after2 = vi.fn();
    render(<ConfirmDialog title="刪除" body="x" onCancel={cancel2} onAfterConfirm={after2} onConfirm={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: '確定刪除' }));
    await waitFor(() => expect(after2).toHaveBeenCalled());
    expect(cancel2).not.toHaveBeenCalled();
  });
});

describe('ConfirmDialog 的顏色跟著後果走', () => {
  it('沒給 tone：「略過這一期」不是破壞性的，用主色；刪除類用 danger-fill 加驚嘆號', () => {
    const { unmount } = render(
      <ConfirmDialog title="略過本期" body="之後還能補記。" confirmLabel="略過這一期" onCancel={vi.fn()} onConfirm={vi.fn()} />,
    );
    expect(screen.getByRole('button', { name: '略過這一期' })).not.toHaveClass('danger-fill');
    expect(document.querySelector('.confirm-icon')).toBeNull();
    unmount();
    render(<ConfirmDialog title="移除 1 檔" body="整檔移除。" confirmLabel="確定移除" onCancel={vi.fn()} onConfirm={vi.fn()} />);
    expect(screen.getByRole('button', { name: '確定移除' })).toHaveClass('primary', 'danger-fill');
    expect(document.querySelector('.confirm-icon')).not.toBeNull();
  });
});
