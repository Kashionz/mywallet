import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import IconButton from '../IconButton';

describe('IconButton', () => {
  it('exposes the action name instead of a glyph', () => {
    render(<IconButton label="刪除" icon="trash" onClick={() => undefined} />);

    expect(screen.getByRole('button', { name: '刪除' })).toBeInTheDocument();
  });
});
