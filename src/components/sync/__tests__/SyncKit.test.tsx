import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { mockViewport } from '../../../test/viewport';
import { ChangeSummary, DiffRow, DiffTable, SyncStatus, SyncSteps } from '../SyncKit';
import { comparedShares } from '../SyncKitMobile';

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

describe('手機的差異卡', () => {
  it('勾選框、欄名與數字在同一張卡；移除的卡不給整張點', () => {
    mockViewport('mobile');
    render(
      <DiffTable item="商品" local="這裡記的" remote="券商回報">
        <DiffRow check={<input type="checkbox" aria-label="同步 台積電" />} local="500 股" remote="600 股">台積電</DiffRow>
        <DiffRow check={<input type="checkbox" aria-label="移除 大立光" />} removing checked local="20 股" remote="—">大立光</DiffRow>
        <DiffRow check={null} local="2 張" remote="2 張">國泰金</DiffRow>
      </DiffTable>,
    );
    const [update, remove, none] = within(screen.getByRole('list', { name: '商品' })).getAllByRole('listitem');
    expect(update).toHaveTextContent('這裡記的500 股券商回報600 股');
    expect(update).toHaveClass('can-tap');
    expect(remove).not.toHaveClass('can-tap');
    expect(remove).toHaveClass('is-remove');
    expect(within(none!).queryByRole('checkbox')).toBeNull();
  });

  it('前後對照同一個單位：兩邊都是整張才寫張，否則都寫股；差額帶正負號', () => {
    expect(comparedShares(1000, 1200)).toEqual({ local: '1,000 股', remote: '1,200 股', diff: '差 +200 股' });
    expect(comparedShares(5000, 2000)).toEqual({ local: '5 張', remote: '2 張', diff: '差 −3 張' });
    expect(comparedShares(null, 1000)).toEqual({ local: '—', remote: '1 張', diff: null });
    expect(comparedShares(0, 1000)).toEqual({ local: '0 股', remote: '1,000 股', diff: '差 +1,000 股' });
  });
});
