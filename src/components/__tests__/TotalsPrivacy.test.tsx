import { act, cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import { resetHoldingAmountsHiddenForTests, resetTotalsHiddenForTests, setHoldingAmountsHidden } from '../../privacy';
import { HoldingMasked, Masked, TotalsToggle } from '../TotalsPrivacy';

afterEach(() => {
  cleanup();
  resetTotalsHiddenForTests();
  resetHoldingAmountsHiddenForTests();
});

describe('持股只看 %', () => {
  it('跟「隱藏總資產」各自獨立；開著時持股金額換成 ••••••，狀態存在這台電腦', () => {
    render(
      <>
        <TotalsToggle />
        <span data-testid="mv">
          <HoldingMasked>NT$18,950</HoldingMasked>
        </span>
        <span data-testid="total">
          <Masked>1,856,643</Masked>
        </span>
      </>,
    );
    expect(screen.getByTestId('mv')).toHaveTextContent('NT$18,950');
    act(() => setHoldingAmountsHidden(true));
    expect(screen.getByTestId('mv')).toHaveTextContent('••••••已隱藏');
    expect(screen.getByTestId('total')).toHaveTextContent('1,856,643');
    expect(screen.getByRole('button', { name: '隱藏總資產' })).toHaveAttribute('aria-pressed', 'false');
    expect(localStorage.getItem('mywallet.hideHoldingAmounts')).toBe('1');
    act(() => setHoldingAmountsHidden(false));
    expect(screen.getByTestId('mv')).toHaveTextContent('NT$18,950');
    expect(localStorage.getItem('mywallet.hideHoldingAmounts')).toBeNull();
  });
});

describe('隱藏總資產', () => {
  it('按眼睛：所有遮罩一起換成 ••••••，再按一次回來；狀態存在這台電腦', async () => {
    const user = userEvent.setup();
    render(
      <>
        <TotalsToggle />
        <span data-testid="a">
          <Masked>1,856,643</Masked>
        </span>
        <span data-testid="b">
          <Masked>總資產 1,895,600</Masked>
        </span>
      </>,
    );
    const eye = screen.getByRole('button', { name: '隱藏總資產' });
    expect(eye).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getByTestId('a')).toHaveTextContent('1,856,643');

    await user.click(eye);
    expect(eye).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByTestId('a')).not.toHaveTextContent('1,856,643');
    expect(screen.getByTestId('a')).toHaveTextContent('••••••已隱藏');
    expect(screen.getByTestId('b')).not.toHaveTextContent('1,895,600');
    expect(localStorage.getItem('mywallet.hideTotals')).toBe('1');

    await user.click(eye);
    expect(screen.getByTestId('a')).toHaveTextContent('1,856,643');
    expect(localStorage.getItem('mywallet.hideTotals')).toBeNull();
  });

  it('兩顆眼睛共用同一份狀態', async () => {
    const user = userEvent.setup();
    render(
      <>
        <TotalsToggle />
        <TotalsToggle className="m-round-btn" />
      </>,
    );
    const [first, second] = screen.getAllByRole('button', { name: '隱藏總資產' });
    await user.click(first);
    expect(second).toHaveAttribute('aria-pressed', 'true');
  });
});
