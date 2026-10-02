import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, it, vi } from 'vitest';
import FixedPage from '../FixedPage';
import MobileFlowRecurring from '../../mobile/MobileFlowRecurring';
import { NOW, designLedgers, pageProps } from './fixtures';

const api = vi.hoisted(() => ({ updateLiability: vi.fn() }));
vi.mock('../../../api', () => ({ api }));

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.clearAllMocks();
});

it.each([FixedPage, MobileFlowRecurring])('到期學貸能確認或略過；略過只取消本期提醒並保留負債欄位', async (Page) => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
  const props = { ...pageProps(), ledgers: designLedgers() };
  const loan = props.snap.liabilities.find((l) => l.kind === 'loan')!;
  props.snap = { ...props.snap, liabilities: [{ ...loan, due: {
    tracked: true, pending: true, dueDate: '2026-09-10', nextDueDate: '2026-09-10', suggested: 1500,
  } }] };
  render(<Page {...props} />);
  const strip = screen.getByLabelText('待確認');
  expect(strip).toHaveTextContent('學貸');
  const user = userEvent.setup();
  await user.click(within(strip).getByRole('button', { name: '確認' }));
  expect(props.open).toHaveBeenCalledWith({ kind: 'repayment', preset: { liabilityId: loan.id, amount: 1500 } });
  await user.click(within(strip).getByRole('button', { name: '略過' }));
  const confirm = props.open.mock.lastCall![0];
  expect(confirm).toMatchObject({ kind: 'confirm', title: '略過本期', confirmLabel: '略過這一期' });
  expect(confirm.body).toContain('不記錄還款、不扣現金、不改負債餘額');
  expect(confirm.body).toContain('下一期到期仍會提示');
  expect(api.updateLiability).not.toHaveBeenCalled();
  const next = { ...props.snap, version: (props.snap.version ?? 0) + 1 };
  api.updateLiability.mockResolvedValue(next);
  await confirm.run();
  expect(api.updateLiability).toHaveBeenCalledWith(loan.id, expect.objectContaining({
    balance: loan.balance, termMonths: loan.termMonths, cashId: loan.cashId, dueAckDate: '2026-09-10',
  }), props.snap.version);
  expect(props.apply).toHaveBeenCalledWith(next);
  props.apply.mockClear();
  const conflict = new Error('版本衝突');
  api.updateLiability.mockRejectedValue(conflict);
  props.handleConflict.mockResolvedValue(true);
  await confirm.run();
  expect(props.handleConflict).toHaveBeenCalledWith(conflict);
  expect(props.apply).not.toHaveBeenCalled();
  props.handleConflict.mockResolvedValue(false);
  await expect(confirm.run()).rejects.toThrow('版本衝突');
  cleanup();
  props.open.mockClear();
  render(<Page {...props} canEdit={false} />);
  expect(screen.getByLabelText('待確認')).toHaveTextContent('學貸');
  expect(within(screen.getByLabelText('待確認')).queryByRole('button')).toBeNull();
  expect(props.open).not.toHaveBeenCalled();
});
