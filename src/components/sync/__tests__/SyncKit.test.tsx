import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { ChangeSummary, SyncStatus, SyncSteps } from '../SyncKit';

afterEach(cleanup);

describe('SyncKit', () => {
  it('步驟列：目前這一步 aria-current，前面的標成完成、失敗時標成失敗', () => {
    const { rerender } = render(<SyncSteps steps={['查詢券商', '勾選差異', '套用']} current={1} />);
    const items = screen.getAllByRole('listitem');
    expect(items[1]).toHaveAttribute('aria-current', 'step');
    expect(items[0]).toHaveTextContent('查詢券商（完成）');
    rerender(<SyncSteps steps={['查詢券商', '勾選差異', '套用']} current={0} error />);
    expect(screen.getAllByRole('listitem')[0]).toHaveTextContent('查詢券商（失敗）');
  });

  it('步驟列：busy 時目前這一步有不定進度條；出錯、沒在跑、全部完成都不畫', async () => {
    const steps = ['查詢券商', '勾選差異', '套用'];
    const { container, rerender } = render(<SyncSteps steps={steps} current={2} busy />);
    const bars = container.querySelectorAll('.sy-step-busy');
    expect(bars).toHaveLength(1);
    expect(screen.getAllByRole('listitem')[2]).toContainElement(bars[0] as HTMLElement);
    expect(bars[0]).toHaveAttribute('aria-hidden', 'true');

    // 收掉時先淡出（AnimatePresence），跑完才卸載
    rerender(<SyncSteps steps={steps} current={0} busy error />);
    await waitFor(() => expect(container.querySelector('.sy-step-busy')).toBeNull());
    rerender(<SyncSteps steps={steps} current={1} />);
    expect(container.querySelector('.sy-step-busy')).toBeNull();
    rerender(<SyncSteps steps={steps} current={3} busy />);
    expect(container.querySelector('.sy-step-busy')).toBeNull();
  });

  it('狀態列：錯誤是 alert、其他是 status；重新查詢鈕在 live region 外面', () => {
    const { rerender } = render(
      <SyncStatus kind="err" next="確認登入後再試" action={<button type="button">重新查詢</button>}>
        查詢失敗
      </SyncStatus>,
    );
    expect(screen.getByRole('alert')).toHaveTextContent('查詢失敗確認登入後再試');
    expect(screen.getByRole('alert')).not.toContainElement(screen.getByRole('button', { name: '重新查詢' }));
    rerender(<SyncStatus kind="info" warn>已同步，但重新讀取失敗</SyncStatus>);
    expect(screen.getByRole('status')).toHaveTextContent('已同步，但重新讀取失敗');
  });

  it('變更摘要：0 的不列，什麼都沒勾就不顯示', () => {
    const { container, rerender } = render(<ChangeSummary parts={[['新增', 1], ['更新', 0], ['移除', 2]]} />);
    expect(screen.getByText('將新增 1 · 移除 2')).toBeInTheDocument();
    rerender(<ChangeSummary parts={[['新增', 0]]} />);
    expect(container).toBeEmptyDOMElement();
  });
});
