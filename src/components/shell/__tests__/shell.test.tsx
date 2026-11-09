import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import Rail from '../Rail';
import MobileHero from '../MobileHero';
import NoticeToast from '../NoticeToast';
import SubNav from '../SubNav';
import RelativeTime from '../../RelativeTime';

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const railProps = {
  group: 'overview' as const,
  onGroup: vi.fn(),
  busy: false,
  onRefresh: vi.fn(),
  onSettings: vi.fn(),
};

describe('立即更新：更新中也留著焦點', () => {
  it('窄軌：busy 時是 aria-disabled（不是 disabled），再按不會重送，焦點不會掉到 body', () => {
    const onRefresh = vi.fn();
    const { rerender } = render(<Rail {...railProps} onRefresh={onRefresh} />);
    const btn = screen.getByRole('button', { name: '立即更新' });
    btn.focus();
    rerender(<Rail {...railProps} onRefresh={onRefresh} busy />);
    expect(btn).toHaveAttribute('aria-disabled', 'true');
    expect(btn).toHaveAttribute('aria-busy', 'true');
    expect(btn).not.toBeDisabled();
    expect(btn).toHaveFocus();
    fireEvent.click(btn);
    expect(onRefresh).not.toHaveBeenCalled();
  });

  it('手機 hero：同一個規則', () => {
    const onRefresh = vi.fn();
    render(
      <MobileHero eyebrow="淨資產 · TWD" big="1" kpis={[]} subs={[]} sub="today" onSub={vi.fn()} busy onRefresh={onRefresh} />,
    );
    const btn = screen.getByRole('button', { name: '立即更新' });
    expect(btn).toHaveAttribute('aria-disabled', 'true');
    expect(btn).not.toBeDisabled();
    fireEvent.click(btn);
    expect(onRefresh).not.toHaveBeenCalled();
  });
});

describe('雲端同步異常的紅點講得出來', () => {
  it('手機：齒輪的名稱帶「雲端同步異常」，紅點本身對輔助科技隱藏', () => {
    const { container } = render(
      <MobileHero
        eyebrow="淨資產 · TWD"
        big="1"
        kpis={[]}
        subs={[]}
        sub="today"
        onSub={vi.fn()}
        busy={false}
        onRefresh={vi.fn()}
        onSettings={vi.fn()}
        alert
      />,
    );
    expect(screen.getByRole('button', { name: '設定（雲端同步異常）' })).toBeInTheDocument();
    expect(container.querySelector('.alert-dot')).toHaveAttribute('aria-hidden', 'true');
  });

  it('桌機窄軌：同一個名稱', () => {
    render(<Rail {...railProps} alert />);
    expect(screen.getByRole('button', { name: '設定（雲端同步異常）' })).toBeInTheDocument();
  });

  it('手機的頁首是 h1（螢幕報讀器用標題跳轉）', () => {
    render(<MobileHero eyebrow="淨資產 · TWD" big="1" kpis={[]} subs={[]} sub="today" onSub={vi.fn()} busy={false} onRefresh={vi.fn()} />);
    expect(screen.getByRole('heading', { level: 1, name: '淨資產 · TWD' })).toBeInTheDocument();
  });
});

describe('窄軌的「＋」在還不知道能不能記帳時', () => {
  it('位置留著但看不到、不能按；唯讀（不 pending）就整格拿掉', () => {
    const { container, rerender } = render(<Rail {...railProps} recordPending />);
    expect(screen.queryByRole('button', { name: '記一筆' })).toBeNull();
    expect(container.querySelector('.rail-record-slot')).toHaveAttribute('aria-hidden', 'true');
    rerender(<Rail {...railProps} />);
    expect(container.querySelector('.rail-record-slot')).toBeNull();
    rerender(<Rail {...railProps} onRecord={vi.fn()} />);
    expect(screen.getByRole('button', { name: '記一筆' })).toHaveAttribute('data-focus-key', 'record');
  });
});

describe('NoticeToast：modal 開著時先收著', () => {
  it('suspended 時不顯示、不倒數；關掉 modal 之後才出來、8 秒後消失', () => {
    // 只假 setTimeout：motion 的畫格迴圈用 rAF，一起假掉的話後面的動畫都卡住
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const onDone = vi.fn();
    const notice = { id: 1, text: '已新增支出；現金餘額未變更。' };
    const { rerender } = render(<NoticeToast notice={notice} onDone={onDone} mobile suspended />);
    expect(screen.queryByText(notice.text)).toBeNull();
    act(() => vi.advanceTimersByTime(20_000));
    expect(onDone).not.toHaveBeenCalled();
    rerender(<NoticeToast notice={notice} onDone={onDone} mobile />);
    expect(screen.getByText(notice.text)).toBeInTheDocument();
    act(() => vi.advanceTimersByTime(8_000));
    expect(onDone).toHaveBeenCalled();
  });
});

describe('RelativeTime', () => {
  it('從來沒拿到過、而且連線失敗：寫「—」，不是一直「載入中…」', () => {
    const { rerender } = render(<RelativeTime timestamp={0} prefix="" />);
    expect(screen.getByText('載入中…')).toBeInTheDocument();
    rerender(<RelativeTime timestamp={0} prefix="" failed />);
    expect(screen.getByText('—')).toBeInTheDocument();
  });
});

describe('連線燈在第二欄底部，跟來源名稱放在一起', () => {
  const subNav = (connState: 'live' | 'warn' | 'off', sourceLabel: string) => (
    <SubNav
      title="總覽"
      meta=""
      total="0"
      subs={[]}
      sub="all"
      onSub={vi.fn()}
      asides={[]}
      sourceLabel={sourceLabel}
      connState={connState}
      connTitle={`${sourceLabel} · 券商訊息`}
      updatedAt={Date.now()}
    />
  );

  it('文字就是燈的說明；hover 有完整訊息；窄軌不再有燈', () => {
    const { container, rerender } = render(subNav('live', '永豐金行情'));
    const src = container.querySelector('.wb-list-foot .src')!;
    expect(src).toHaveTextContent('永豐金行情');
    expect(src).toHaveClass('conn-live');
    expect(src).toHaveAttribute('title', '永豐金行情 · 券商訊息');
    expect(src.querySelector('.conn-dot')).not.toBeNull();

    rerender(subNav('off', '本機未連線'));
    expect(src).toHaveClass('conn-off');

    cleanup();
    const rail = render(<Rail {...railProps} />);
    expect(rail.container.querySelector('.rail-foot .conn-dot, .rail-foot .rail-dot')).toBeNull();
    expect(rail.container.querySelector('.brand-logo .brand-logo-tile')).not.toBeNull();
    expect(rail.container.querySelector('.brand-logo .brand-logo-border')).not.toBeNull();
  });
});
