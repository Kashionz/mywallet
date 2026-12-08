import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import AiInsightsPanel from '../AiInsightsPanel';
import { api } from '../../api';
import { designData } from '../../../e2e/fixtures/design-data';
import type { AiAnalysis } from '../../types';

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

  it('切換歷史紀錄、重新分析：換成那一份的摘要、觀察、建議（測試環境不播浮現）', async () => {
    const user = userEvent.setup();
    const make = (id: string, summary: string): AiAnalysis => ({
      id,
      createdAt: id === 'a' ? '2026-12-01T08:00:00Z' : '2026-12-02T08:00:00Z',
      summary,
      riskLevel: 'medium',
      highlights: [{ title: `${summary}觀察`, detail: '細節', tone: 'neutral' }],
      suggestions: [{ title: `${summary}建議`, reason: '原因', action: '行動', priority: 'high' }],
      disclaimer: '僅供參考',
      model: 'test',
    });
    vi.spyOn(api, 'aiAnalyses').mockResolvedValue({ analyses: [make('b', '新的'), make('a', '舊的')], count: 2 });
    vi.spyOn(api, 'analyzePortfolio').mockResolvedValue(make('c', '剛產生'));
    const { container } = render(<AiInsightsPanel snap={designData.snapshot} />);
    expect(await screen.findByText('新的')).toBeInTheDocument();
    await user.selectOptions(screen.getByRole('combobox'), 'a');
    expect(screen.getByText('舊的')).toBeInTheDocument();
    expect(screen.getByText('舊的觀察')).toBeInTheDocument();
    expect(screen.getByText('舊的建議')).toBeInTheDocument();
    expect(screen.queryByText('新的')).toBeNull();
    // 測試環境不帶動畫屬性：沒有停在 opacity 0 的第一格
    expect(container.querySelector('.ai-summary')).not.toHaveStyle({ opacity: '0' });
    await user.click(screen.getByRole('button', { name: '重新分析' }));
    expect(await screen.findByText('剛產生')).toBeInTheDocument();
    expect(screen.getByText('剛產生建議')).toBeInTheDocument();
  });
});
