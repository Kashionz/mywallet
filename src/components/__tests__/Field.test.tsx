import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import Field from '../Field';

describe('Field', () => {
  it('associates its visible label and hint with the control', () => {
    render(
      <Field id="stock-symbol" label="股票代碼" hint="輸入市場代碼">
        <input id="stock-symbol" />
      </Field>,
    );

    expect(screen.getByLabelText('股票代碼')).toHaveAttribute('id', 'stock-symbol');
    expect(screen.getByLabelText('股票代碼')).toHaveAttribute(
      'aria-describedby',
      'stock-symbol-hint',
    );
  });
});
