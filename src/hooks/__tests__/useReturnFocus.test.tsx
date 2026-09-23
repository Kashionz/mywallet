import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useState } from 'react';
import Modal from '../../components/Modal';
import ConfirmDialog from '../../components/ConfirmDialog';

afterEach(cleanup);

/**
 * 跟 ModalHost 一樣：一次只掛一個（`Pending` 聯集），從 A 裡按鈕轉開 B 就是
 * 直接把 A 換成 B（A 沒有退場）。
 */
function Chain() {
  const [open, setOpen] = useState<'a' | 'b' | null>(null);
  return (
    <>
      <button type="button" onClick={() => setOpen('a')}>
        持股列
      </button>
      {open === 'a' && (
        <Modal title="個股明細" onClose={() => setOpen(null)}>
          <button type="button" onClick={() => setOpen('b')}>
            賣出
          </button>
        </Modal>
      )}
      {open === 'b' && (
        <Modal title="記一筆" onClose={() => setOpen(null)}>
          <input aria-label="股數" autoFocus />
        </Modal>
      )}
    </>
  );
}

describe('useReturnFocus：對話框轉開對話框', () => {
  it('轉開時焦點留在新的對話框；新的關掉後回到最早打開這一串的那顆鈕', async () => {
    render(<Chain />);
    const origin = screen.getByRole('button', { name: '持股列' });
    origin.focus();
    fireEvent.click(origin);
    const sell = await screen.findByRole('button', { name: '賣出' });
    sell.focus();
    fireEvent.click(sell);

    const shares = await screen.findByLabelText('股數');
    await waitFor(() => expect(document.activeElement).toBe(shares));
    // 舊對話框的「關閉後還焦點」在下一個 tick 才跑：不能把焦點搶回背景
    await new Promise((r) => setTimeout(r, 30));
    expect(document.activeElement).toBe(shares);

    fireEvent.keyDown(shares, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(origin));
  });

  it('巢狀（對話框上再開確認框，底下那個還開著）：確認框關掉後回到底下那個對話框裡的鈕', async () => {
    render(<Nested />);
    const origin = screen.getByRole('button', { name: '同步庫存' });
    origin.focus();
    fireEvent.click(origin);
    const apply = await screen.findByRole('button', { name: '套用' });
    apply.focus();
    fireEvent.click(apply);
    const cancel = await screen.findByRole('button', { name: '取消' });
    await waitFor(() => expect(screen.getByRole('alertdialog')).toContainElement(document.activeElement as HTMLElement));
    fireEvent.click(cancel);
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    // 不是掉到 body、也不是被拉回背景的「同步庫存」：回到底下那個視窗的「套用」
    await waitFor(() => expect(document.activeElement).toBe(apply));
    expect(screen.getByRole('dialog', { name: '同步' })).toBeInTheDocument();
  });
});

describe('useReturnFocus：殼層換掉（跨過 720px）之後', () => {
  it('原本那顆鈕卸掉了：用 data-focus-key 找新殼層裡同一個起點，不掉到 body', async () => {
    render(<ShellSwap />);
    const row = screen.getByRole('button', { name: '2330 台積電（手機）' });
    row.focus();
    fireEvent.click(row);
    await screen.findByRole('dialog', { name: '個股明細' });
    fireEvent.click(screen.getByRole('button', { name: '換殼層' }));
    const closeBtn = screen.getByRole('button', { name: '關閉' });
    fireEvent.click(closeBtn);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: '2330 台積電（桌機）' })));
  });

  it('新殼層裡也沒有那一列：回記一筆的入口，還是不掉到 body', async () => {
    render(<ShellSwap dropRow />);
    const row = screen.getByRole('button', { name: '2330 台積電（手機）' });
    row.focus();
    fireEvent.click(row);
    await screen.findByRole('dialog', { name: '個股明細' });
    fireEvent.click(screen.getByRole('button', { name: '換殼層' }));
    fireEvent.click(screen.getByRole('button', { name: '關閉' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: '記一筆' })));
  });
});

/** App 跨過 720px：兩種殼層整個換掉，modal 掛在殼層外面活下來 */
function ShellSwap({ dropRow = false }: { dropRow?: boolean }) {
  const [open, setOpen] = useState(false);
  const [desktop, setDesktop] = useState(false);
  return (
    <>
      {desktop ? (
        <div key="desktop">
          <button type="button" data-focus-key="record">
            記一筆
          </button>
          {!dropRow && (
            <button type="button" data-focus-key="stock:2330">
              2330 台積電（桌機）
            </button>
          )}
        </div>
      ) : (
        <div key="mobile">
          <button type="button" data-focus-key="stock:2330" onClick={() => setOpen(true)}>
            2330 台積電（手機）
          </button>
        </div>
      )}
      {open && (
        <Modal title="個股明細" onClose={() => setOpen(false)}>
          <button type="button" onClick={() => setDesktop(true)}>
            換殼層
          </button>
        </Modal>
      )}
    </>
  );
}

/** SyncModal 的樣子：Modal 還開著，上面再疊一個 ConfirmDialog */
function Nested() {
  const [open, setOpen] = useState(false);
  const [confirming, setConfirming] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        同步庫存
      </button>
      {open && (
        <>
          <Modal title="同步" onClose={() => setOpen(false)}>
            <button type="button" onClick={() => setConfirming(true)}>
              套用
            </button>
          </Modal>
          {confirming && (
            <ConfirmDialog title="確定移除？" body="會移除批次" onCancel={() => setConfirming(false)} onConfirm={() => {}} />
          )}
        </>
      )}
    </>
  );
}
