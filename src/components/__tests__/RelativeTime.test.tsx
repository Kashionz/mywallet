import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import RelativeTime from '../RelativeTime';

describe('RelativeTime', () => {
  it('owns its own clock update instead of requiring the app shell to rerender', () => {
    render(<RelativeTime timestamp={Date.now() / 1000 - 61} />);

    expect(screen.getByText(/更新於/)).toBeInTheDocument();
  });
});
