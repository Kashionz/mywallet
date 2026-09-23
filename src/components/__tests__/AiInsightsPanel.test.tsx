import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import AiInsightsPanel from '../AiInsightsPanel';
import { api } from '../../api';
import { designData } from '../../../e2e/fixtures/design-data';

beforeEach(() => {
  vi.restoreAllMocks();
  vi.spyOn(api, 'aiAnalyses').mockResolvedValue({ analyses: [], count: 0 });
});

afterEach(cleanup);

describe('AI 健檢面板', () => {
  it('跟其他內容卡同一層（wb-card／手機 m-card）；圖示是 inline SVG，不是 ✦ ◎ 這類符號字元', async () => {
    const { container, unmount } = render(<AiInsightsPanel snap={designData.snapshot} />);
    await waitFor(() => expect(api.aiAnalyses).toHaveBeenCalled());
    const card = container.querySelector('section')!;
    expect(card).toHaveClass('wb-card');
    expect(card).not.toHaveClass('glass');
    expect(card.textContent).not.toMatch(/[✦◎]/);
    expect(container.querySelectorAll('svg.ai-glyph').length).toBeGreaterThanOrEqual(2);
    expect(screen.getByRole('button', { name: '開始分析' })).toHaveClass('pill', 'primary');
    unmount();

    const mobile = render(<AiInsightsPanel snap={designData.snapshot} mobile />);
    expect(mobile.container.querySelector('section')).toHaveClass('m-card');
  });

  it('分析中：鈕留著可以對焦（aria-disabled），再按不會重送；焦點不會掉到 body', async () => {
    const user = userEvent.setup();
    let resolve: (v: never) => void = () => {};
    const analyze = vi
      .spyOn(api, 'analyzePortfolio')
      .mockImplementation(() => new Promise((r) => (resolve = r as (v: never) => void)));
    render(<AiInsightsPanel snap={designData.snapshot} />);
    const btn = screen.getByRole('button', { name: '開始分析' });
    btn.focus();
    await user.keyboard('{Enter}');
    const busy = screen.getByRole('button', { name: '分析中…' });
    expect(busy).toHaveAttribute('aria-disabled', 'true');
    expect(busy).not.toBeDisabled();
    expect(busy).toHaveFocus();
    await user.click(busy);
    expect(analyze).toHaveBeenCalledTimes(1);
    await act(async () => resolve(undefined as never));
  });
});
