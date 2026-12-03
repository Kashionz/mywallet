import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import MobileHero from '../MobileHero';
import NoticeToast from '../NoticeToast';
import Sidebar from '../Sidebar';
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
  sourceLabel: '永豐金行情',
  connState: 'live' as const,
  connTitle: '永豐金行情 · 券商訊息',
  updatedAt: Date.now(),
};
const Rail = Sidebar;

describe('側欄：設定頁是一頁', () => {
  it('正在看設定：設定標成目前頁，群組都不標；沒在看就照群組標', () => {
    const { rerender } = render(<Rail {...railProps} settingsActive />);
    expect(screen.getByRole('button', { name: '設定' })).toHaveAttribute('aria-current', 'page');
    expect(screen.getByRole('button', { name: '總覽' })).not.toHaveAttribute('aria-current');
    rerender(<Rail {...railProps} />);
    expect(screen.getByRole('button', { name: '設定' })).not.toHaveAttribute('aria-current');
    expect(screen.getByRole('button', { name: '總覽' })).toHaveAttribute('aria-current', 'page');
  });
});

describe('立即更新：更新中也留著焦點', () => {
  it('側欄：busy 時是 aria-disabled（不是 disabled），再按不會重送，焦點不會掉到 body', () => {
    const onRefresh = vi.fn();
    const { rerender } = render(<Rail {...railProps} onRefresh={onRefresh} />);
    const btn = screen.getByRole('button', { name: '永豐金行情，立即更新' });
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
      <MobileHero eyebrow="淨資產 · TWD" big="1" kpis={[]} subs={[]} sub="home" onSub={vi.fn()} busy onRefresh={onRefresh} />,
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
        sub="home"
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

  it('桌機側欄：同一個名稱', () => {
    render(<Rail {...railProps} alert />);
    expect(screen.getByRole('button', { name: '設定（雲端同步異常）' })).toBeInTheDocument();
  });

  it('手機的頁首是 h1（螢幕報讀器用標題跳轉）', () => {
    render(<MobileHero eyebrow="淨資產 · TWD" big="1" kpis={[]} subs={[]} sub="home" onSub={vi.fn()} busy={false} onRefresh={vi.fn()} />);
    expect(screen.getByRole('heading', { level: 1, name: '淨資產 · TWD' })).toBeInTheDocument();
  });
});

describe('側欄的「記一筆」在還不知道能不能記帳時', () => {
  it('位置留著但看不到、不能按；唯讀（不 pending）就整格拿掉', () => {
    const { container, rerender } = render(<Rail {...railProps} recordPending />);
    expect(screen.queryByRole('button', { name: '記一筆' })).toBeNull();
    expect(container.querySelector('.sb-record.is-pending')).toHaveAttribute('aria-hidden', 'true');
    rerender(<Rail {...railProps} />);
    expect(container.querySelector('.sb-record.is-pending')).toBeNull();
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

describe('連線燈在側欄底部，跟來源名稱放在一起', () => {
  it('文字就是燈的說明；hover 有完整訊息；點一下立即更新', () => {
    const onRefresh = vi.fn();
    const { container, rerender } = render(<Rail {...railProps} onRefresh={onRefresh} />);
    const src = container.querySelector('.sb-sync')!;
    // 側欄只顯示來源，「行情」兩字省掉；完整說明在 title／無障礙名稱
    expect(src.querySelector('.src')).toHaveTextContent('永豐金');
    expect(src.querySelector('.src')).not.toHaveTextContent('行情');
    expect(src).toHaveClass('conn-live');
    expect(src.getAttribute('title')).toContain('永豐金行情 · 券商訊息');
    expect(src.querySelector('.conn-dot')).not.toBeNull();
    fireEvent.click(src);
    expect(onRefresh).toHaveBeenCalled();

    rerender(<Rail {...railProps} connState="off" sourceLabel="本機未連線" />);
    expect(container.querySelector('.sb-sync')).toHaveClass('conn-off');
    expect(container.querySelector('.sb-logo .brand-logo-tile')).not.toBeNull();
  });

  it('群組旁的待辦數字；記一筆有快捷鍵提示', () => {
    render(<Rail {...railProps} badges={{ overview: 3 }} onRecord={vi.fn()} />);
    expect(screen.getByLabelText('3 件待辦')).toHaveTextContent('3');
    expect(screen.getByRole('button', { name: /記一筆/ })).toHaveTextContent('N');
  });
});
