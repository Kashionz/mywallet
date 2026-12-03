import { cleanup, render, screen } from '@testing-library/react';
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

  it('變更摘要：0 的不列，什麼都沒勾講「尚未勾選」', () => {
    const { rerender } = render(<ChangeSummary parts={[['新增', 1], ['更新', 0], ['移除', 2]]} />);
    expect(screen.getByText('將新增 1 · 移除 2')).not.toHaveClass('is-empty');
    rerender(<ChangeSummary parts={[['新增', 0]]} />);
    expect(screen.getByText('尚未勾選')).toHaveClass('is-empty');
  });
});
