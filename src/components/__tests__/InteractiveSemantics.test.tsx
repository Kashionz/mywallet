import { render, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import AllocationDonut from '../AllocationDonut';
import CardRow from '../list/CardRow';

describe('interactive list and chart controls', () => {
  it('uses a native button for an expandable card row', () => {
    render(<CardRow title="台積電" expanded={false} onToggle={() => undefined} />);

    expect(screen.getByRole('button', { name: '台積電' }).tagName).toBe('BUTTON');
  });

  it('exposes allocation legend items as buttons', () => {
    render(
      <AllocationDonut
        total={100}
        slices={[{ key: 'stock', label: '台股', value: 70, percent: 70 }]}
      />,
    );

    const legend = document.querySelector('.legend');
    expect(legend).not.toBeNull();
    expect(within(legend as HTMLElement).getByRole('button', { name: /台股/ })).toHaveAttribute(
      'aria-pressed',
      'false',
    );
  });
});
