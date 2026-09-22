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

    // 再按一次成功：錯誤消失
    fireEvent.click(screen.getByRole('button', { name: '確定刪除' }));
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
    expect(onConfirm).toHaveBeenCalledTimes(2);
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
