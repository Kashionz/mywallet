import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, it, vi } from 'vitest';
import FixedPage from '../FixedPage';
import MobileFlowRecurring from '../../mobile/MobileFlowRecurring';
import { NOW, designLedgers, pageProps } from './fixtures';

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

it.each([FixedPage, MobileFlowRecurring])('到期學貸列入待確認，能開還款視窗且不能略過', async (Page) => {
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
  expect(within(strip).queryByRole('button', { name: '略過' })).toBeNull();
  await userEvent.setup().click(within(strip).getByRole('button', { name: '確認還款' }));
  expect(props.open).toHaveBeenCalledWith({ kind: 'repayment', preset: { liabilityId: loan.id, amount: 1500 } });
  cleanup();
  props.open.mockClear();
  render(<Page {...props} canEdit={false} />);
  expect(screen.getByLabelText('待確認')).toHaveTextContent('學貸');
  expect(screen.queryByRole('button', { name: '確認還款' })).toBeNull();
  expect(props.open).not.toHaveBeenCalled();
});
