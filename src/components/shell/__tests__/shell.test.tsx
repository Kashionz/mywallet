import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MobileTabBar, MobileTopBar } from '../MobileShell';
import NoticeToast, { noticeDuration } from '../NoticeToast';
import QuoteStatus from '../QuoteStatus';
import Sidebar from '../Sidebar';
import RelativeTime from '../../RelativeTime';
import { setDisplayName } from '../../../displayName';

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  setDisplayName('');
});

const railProps = {
  group: 'overview' as const,
  onGroup: vi.fn(),
  onSettings: vi.fn(),
};
const Rail = Sidebar;

const topProps = {
  title: '總覽',
  sourceLabel: '永豐金行情',
  connState: 'live' as const,
  updatedAt: Date.now(),
  busy: false,
  onRefresh: vi.fn(),
  onSettings: vi.fn(),
  totalsSubject: '總資產',
  more: [],
};

const statusProps = {
  busy: false,
  onRefresh: vi.fn(),
  sourceLabel: '永豐金行情',
  connState: 'live' as const,
  connTitle: '永豐金行情 · 券商訊息',
  updatedAt: Date.now(),
};

/** Radix 選單在 jsdom 裡用鍵盤打開（指標事件 jsdom 不完整） */
function openAccountMenu() {
  const trigger = screen.getByRole('button', { name: /帳號選單/ });
  trigger.focus();
  fireEvent.keyDown(trigger, { key: 'Enter' });
  return trigger;
}

describe('側欄：設定收在帳號選單', () => {
  it('側欄沒有設定鈕、也沒有行情狀態；正在看設定時群組都不標，帳號鈕也不一直亮著', () => {
    const { rerender } = render(<Rail {...railProps} settingsActive />);
    expect(screen.queryByRole('button', { name: '設定' })).toBeNull();
    expect(screen.queryByRole('button', { name: /立即更新/ })).toBeNull();
    expect(screen.getByRole('button', { name: /帳號選單/ })).not.toHaveClass('is-active');
    expect(screen.getByRole('button', { name: '總覽' })).not.toHaveAttribute('aria-current');
    rerender(<Rail {...railProps} />);
    expect(screen.getByRole('button', { name: '總覽' })).toHaveAttribute('aria-current', 'page');
  });

  it('帳號鈕顯示自己取的名稱與第一個字；沒設定時是 MyWallet', () => {
    const { container, rerender } = render(<Rail {...railProps} />);
    expect(screen.getByRole('button', { name: 'MyWallet，帳號選單' })).toBeInTheDocument();
    act(() => setDisplayName('kashion 的帳本'));
    rerender(<Rail {...railProps} />);
    expect(screen.getByRole('button', { name: 'kashion 的帳本，帳號選單' })).toBeInTheDocument();
    expect(container.querySelector('.sb-avatar')).toHaveTextContent('K');
  });

  it('選單：設定、資料匯出各自開到對的分類；有版本號', () => {
    const onSettings = vi.fn();
    render(<Rail {...railProps} onSettings={onSettings} />);
    openAccountMenu();
    expect(screen.getAllByRole('menuitem').map((el) => el.textContent)).toEqual(
      expect.arrayContaining(['設定', '資料匯出']),
    );
    expect(screen.getByText(/^MyWallet \d+\.\d+\.\d+$/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('menuitem', { name: '資料匯出' }));
    expect(onSettings).toHaveBeenCalledWith('export');
    openAccountMenu();
    fireEvent.click(screen.getByRole('menuitem', { name: '設定' }));
    expect(onSettings).toHaveBeenLastCalledWith();
  });
});

describe('立即更新：更新中也留著焦點', () => {
  it('頁首的行情狀態：busy 時是 aria-disabled（不是 disabled），再按不會重送，焦點不會掉到 body', () => {
    const onRefresh = vi.fn();
    const { rerender } = render(<QuoteStatus {...statusProps} onRefresh={onRefresh} />);
    const btn = screen.getByRole('button', { name: '永豐金行情，立即更新' });
    btn.focus();
    rerender(<QuoteStatus {...statusProps} onRefresh={onRefresh} busy />);
    expect(btn).toHaveAttribute('aria-disabled', 'true');
    expect(btn).toHaveAttribute('aria-busy', 'true');
    expect(btn).not.toBeDisabled();
    expect(btn).toHaveFocus();
    fireEvent.click(btn);
    expect(onRefresh).not.toHaveBeenCalled();
  });

  it('手機工具列：同一個規則', () => {
    const onRefresh = vi.fn();
    render(<MobileTopBar {...topProps} busy onRefresh={onRefresh} />);
    const btn = screen.getByRole('button', { name: '立即更新' });
    expect(btn).toHaveAttribute('aria-disabled', 'true');
    expect(btn).not.toBeDisabled();
    fireEvent.click(btn);
    expect(onRefresh).not.toHaveBeenCalled();
  });
});

describe('雲端同步異常的紅點講得出來', () => {
  it('手機：右下角頭像的名稱帶「雲端同步異常」，紅點本身對輔助科技隱藏', () => {
    const { container } = render(<MobileTabBar group="overview" onGroup={vi.fn()} onSettings={vi.fn()} alert />);
    expect(screen.getByRole('button', { name: '設定（雲端同步異常）' })).toBeInTheDocument();
    expect(container.querySelector('.alert-dot')).toHaveAttribute('aria-hidden', 'true');
  });

  it('桌機側欄：帳號鈕的名稱帶「雲端同步異常」，選單裡的設定也寫出來', () => {
    const { container } = render(<Rail {...railProps} alert />);
    expect(screen.getByRole('button', { name: 'MyWallet，帳號選單（雲端同步異常）' })).toBeInTheDocument();
    expect(container.querySelector('.sb-avatar .alert-dot')).not.toBeNull();
    openAccountMenu();
    expect(screen.getByRole('menuitem', { name: /設定/ })).toHaveTextContent('雲端同步異常');
  });

  it('手機的頁首是 h1（螢幕報讀器用標題跳轉）', () => {
    render(<MobileTopBar {...topProps} />);
    expect(screen.getByRole('heading', { level: 1, name: '總覽' })).toBeInTheDocument();
  });

  it('手機：行情正常只寫多久前更新；沒連上時把狀態寫出來', () => {
    const { container, rerender } = render(<MobileTopBar {...topProps} />);
    expect(container.querySelector('.mx-conn')).not.toHaveTextContent('永豐金行情');
    rerender(<MobileTopBar {...topProps} connState="off" sourceLabel="後端未連線" updatedAt={0} />);
    expect(container.querySelector('.mx-conn')).toHaveTextContent(/^後端未連線$/);
  });
});

describe('手機殼層', () => {
  it('連線中不是錯誤：第一份資料還沒回來是中性的狀態，確定連不上才是 off；⋯ 先留位置', () => {
    const { container, rerender } = render(<MobileTopBar {...topProps} connState="off" sourceLabel="連線中…" updatedAt={0} />);
    expect(container.querySelector('.mx-conn')).toHaveClass('is-pending');
    expect(container.querySelector('.mx-top')).toHaveClass('is-waiting');
    expect(container.querySelectorAll('.mx-top-acts > .mx-tool')).toHaveLength(3);
    expect(screen.queryByRole('button', { name: '更多動作' })).toBeNull();
    rerender(<MobileTopBar {...topProps} connState="off" sourceLabel="後端未連線" updatedAt={0} failed />);
    expect(container.querySelector('.mx-conn')).toHaveClass('is-off');
    rerender(<MobileTopBar {...topProps} />);
    expect(container.querySelectorAll('.mx-top-acts > .mx-tool')).toHaveLength(2);
  });

  it('底部只有三個分頁（總覽、持股、帳戶），頭像（設定）是膠囊外面右邊獨立的圓鈕；手機沒有記一筆', () => {
    const onSettings = vi.fn();
    const { container } = render(<MobileTabBar group="invest" onGroup={vi.fn()} onSettings={onSettings} />);
    const nav = screen.getByRole('navigation', { name: '主選單' });
    const tabs = container.querySelectorAll('.mx-tabs > button');
    expect([...tabs].map((b) => b.textContent)).toEqual(['總覽', '持股', '帳戶']);
    expect(screen.getByRole('button', { name: '持股' })).toHaveAttribute('aria-current', 'page');
    const me = screen.getByRole('button', { name: '設定' });
    expect(me.closest('.mx-tabs')).toBeNull();
    expect(nav.lastElementChild).toBe(me);
    fireEvent.click(me);
    expect(onSettings).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('button', { name: '記一筆' })).toBeNull();
  });

  it('頁首不再有頭像：設定只在右下角', () => {
    render(<MobileTopBar {...topProps} />);
    expect(screen.queryByRole('button', { name: '設定' })).toBeNull();
  });

  it('再點一次目前的分頁：捲回頂端；點別的照常換頁', () => {
    const scrollTo = vi.fn();
    const onGroup = vi.fn();
    render(
      <main id="main" ref={(el) => void (el && Object.assign(el, { scrollTo }))}>
        <MobileTabBar group="overview" onGroup={onGroup} onSettings={vi.fn()} />
      </main>,
    );
    fireEvent.click(screen.getByRole('button', { name: '持股' }));
    expect(onGroup).toHaveBeenLastCalledWith('invest');
    fireEvent.click(screen.getByRole('button', { name: '帳戶' }));
    expect(onGroup).toHaveBeenLastCalledWith('funds');
    expect(scrollTo).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: '總覽' }));
    expect(onGroup).toHaveBeenLastCalledWith('overview');
    expect(scrollTo).toHaveBeenCalledTimes(1);
    expect(scrollTo).toHaveBeenLastCalledWith(expect.objectContaining({ top: 0 }));
  });

  it('⋯ 開著時點外面：那一下只關選單，不按到底下的東西；下一次點才算', () => {
    const under = vi.fn();
    render(
      <>
        <MobileTopBar {...topProps} more={[{ key: 'a', label: '調整目標配置', onSelect: vi.fn() }]} />
        <button type="button" onClick={under}>底下的列</button>
      </>,
    );
    const trigger = screen.getByRole('button', { name: '更多動作' });
    trigger.focus();
    fireEvent.keyDown(trigger, { key: 'Enter' });
    expect(screen.getByRole('menu')).toBeInTheDocument();
    const row = screen.getByText('底下的列');
    const tap = () => {
      fireEvent.pointerDown(row);
      fireEvent.click(row, { detail: 1 });
    };
    tap();
    expect(under).not.toHaveBeenCalled();
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
    tap();
    expect(under).toHaveBeenCalledTimes(1);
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
  it('suspended 時不顯示、不倒數；關掉 modal 之後才出來，依字數倒數後消失', () => {
    // 只假 setTimeout：motion 的畫格迴圈用 rAF，一起假掉的話後面的動畫都卡住
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const onDismiss = vi.fn();
    const notices = [{ id: 1, text: '已新增支出；現金餘額未變更。' }];
    const { rerender } = render(<NoticeToast notices={notices} onDismiss={onDismiss} mobile suspended />);
    expect(screen.queryByRole('status')).toBeNull();
    act(() => vi.advanceTimersByTime(20_000));
    expect(onDismiss).not.toHaveBeenCalled();
    rerender(<NoticeToast notices={notices} onDismiss={onDismiss} mobile />);
    // 膠囊裡不留句尾的「。」
    expect(screen.getByRole('status')).toHaveTextContent(/^已新增支出；現金餘額未變更$/);
    act(() => vi.advanceTimersByTime(noticeDuration(notices[0]!.text) - 1));
    expect(onDismiss).not.toHaveBeenCalled();
    act(() => vi.advanceTimersByTime(1));
    expect(onDismiss).toHaveBeenCalledWith(1);
  });

  it('沒有 ×：點膠囊任何地方都收掉', () => {
    const onDismiss = vi.fn();
    render(<NoticeToast notices={[{ id: 1, text: '已更新支出。' }]} onDismiss={onDismiss} mobile={false} />);
    expect(screen.queryByRole('button')).toBeNull();
    fireEvent.click(screen.getByText('已更新支出'));
    expect(onDismiss).toHaveBeenCalledTimes(1);
    expect(onDismiss).toHaveBeenCalledWith(1);
  });

  it('停留時間跟字數走：短句 4 秒、長的後果說明最多 8 秒', () => {
    expect(noticeDuration('已更新支出。')).toBe(4_000);
    expect(noticeDuration('已刪除紀錄（現金與累計已領股利未還原）。')).toBeGreaterThan(4_000);
    expect(noticeDuration('字'.repeat(200))).toBe(8_000);
  });
});

describe('NoticeToast：一疊提示', () => {
  const three = [
    { id: 1, text: '已記錄交易' },
    { id: 2, text: '已新增支出' },
    { id: 3, text: '已更新支出' },
  ];

  it('modal 開著時來的幾則都留著：關掉之後一起出來，最新的在最前面（.wb-toast），舊的在後面露邊', () => {
    const { container, rerender } = render(<NoticeToast notices={three} onDismiss={vi.fn()} mobile={false} suspended />);
    expect(screen.queryAllByRole('status')).toHaveLength(0);
    rerender(<NoticeToast notices={three} onDismiss={vi.fn()} mobile={false} />);
    expect(screen.getAllByRole('status')).toHaveLength(3);
    // 前面那一張才是 .wb-toast（e2e 讀的那一則），後面的是 .wb-toast-peek
    expect(container.querySelectorAll('.wb-toast')).toHaveLength(1);
    expect(container.querySelector('.wb-toast')).toHaveTextContent('已更新支出');
    expect(container.querySelectorAll('.wb-toast-peek')).toHaveLength(2);
  });

  it('每一則各自倒數、各自收；點後面那張只收那一張', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const onDismiss = vi.fn();
    render(<NoticeToast notices={three} onDismiss={onDismiss} mobile={false} />);
    fireEvent.click(screen.getByText('已記錄交易'));
    expect(onDismiss).toHaveBeenLastCalledWith(1);
    act(() => vi.advanceTimersByTime(4_000));
    expect(onDismiss.mock.calls.map((c) => c[0]).sort()).toEqual([1, 1, 2, 3]);
  });

  it('滑鼠移上去：整疊攤開、倒數暫停；移開之後從剩下的時間接著算', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    const onDismiss = vi.fn();
    const { container } = render(<NoticeToast notices={three.slice(0, 2)} onDismiss={onDismiss} mobile={false} />);
    const stack = container.querySelector('.wb-toast-stack')!;
    act(() => vi.advanceTimersByTime(1_000));
    fireEvent.pointerEnter(stack, { pointerType: 'mouse' });
    expect(stack).toHaveClass('is-expanded');
    act(() => vi.advanceTimersByTime(20_000));
    expect(onDismiss).not.toHaveBeenCalled();
    fireEvent.pointerLeave(stack, { pointerType: 'mouse' });
    expect(stack).not.toHaveClass('is-expanded');
    act(() => vi.advanceTimersByTime(2_999));
    expect(onDismiss).not.toHaveBeenCalled();
    act(() => vi.advanceTimersByTime(1));
    expect(onDismiss).toHaveBeenCalledTimes(2);
  });

  it('手機：疊了兩張以上時第一下是攤開、不收；攤開之後再點才收那一張', () => {
    const onDismiss = vi.fn();
    const { container } = render(<NoticeToast notices={three.slice(0, 2)} onDismiss={onDismiss} mobile />);
    const front = screen.getByText('已新增支出');
    fireEvent.pointerDown(front, { pointerType: 'touch' });
    fireEvent.click(front);
    expect(onDismiss).not.toHaveBeenCalled();
    expect(container.querySelector('.wb-toast-stack')).toHaveClass('is-expanded');
    fireEvent.pointerDown(front, { pointerType: 'touch' });
    fireEvent.click(front);
    expect(onDismiss).toHaveBeenCalledWith(2);
  });

  it('緊急提示在 modal 開著時照樣出來（置頂），一般的繼續排隊', () => {
    const { container } = render(
      <NoticeToast notices={[three[0]!, { id: 9, text: '資料已被其他裝置更新', urgent: true }]} onDismiss={vi.fn()} mobile={false} suspended />,
    );
    expect(screen.getByRole('alert')).toHaveTextContent('資料已被其他裝置更新');
    expect(screen.queryByRole('status')).toBeNull();
    expect(container.querySelector('.wb-toast-wrap')).toHaveClass('urgent');
  });
});

describe('立即更新：結果閃一下', () => {
  it('更新完：圖示換成勾、polite 區塊唸「行情已更新」；鈕的名稱不變；1.5 秒後換回箭頭', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const { container, rerender } = render(<QuoteStatus {...statusProps} busy />);
    rerender(<QuoteStatus {...statusProps} />);
    const btn = screen.getByRole('button', { name: '永豐金行情，立即更新' });
    expect(btn).toHaveClass('is-done');
    expect(container.querySelector('.ph-sync-result.is-done')).not.toBeNull();
    expect(screen.getByRole('status')).toHaveTextContent('行情已更新');
    act(() => vi.advanceTimersByTime(1_500));
    expect(btn).not.toHaveClass('is-done');
    expect(screen.getByRole('status')).toBeEmptyDOMElement();
  });

  it('後端連不上（failed）：換成「!」、唸「更新失敗」', () => {
    const { rerender } = render(<QuoteStatus {...statusProps} busy failed />);
    rerender(<QuoteStatus {...statusProps} failed />);
    expect(screen.getByRole('button', { name: '永豐金行情，立即更新' })).toHaveClass('is-error');
    expect(screen.getByRole('status')).toHaveTextContent('更新失敗');
  });

  it('平常（沒有按過）不閃', () => {
    render(<QuoteStatus {...statusProps} />);
    expect(screen.getByRole('button', { name: '永豐金行情，立即更新' })).not.toHaveClass('is-done');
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

describe('行情狀態在頁首右上，一行小字', () => {
  it('正常：小點＋多久前更新；hover 有完整訊息；點一下立即更新', () => {
    const onRefresh = vi.fn();
    const { container, rerender } = render(<QuoteStatus {...statusProps} onRefresh={onRefresh} />);
    const btn = container.querySelector('.ph-sync')!;
    expect(btn).toHaveClass('conn-live');
    // 剛更新完寫「剛剛更新」，之後才是「N 秒前更新」；多久前更新也是無障礙描述（報讀器唸得到）
    expect(btn).toHaveTextContent(/(剛剛|秒前)更新$/);
    expect(btn).toHaveAccessibleDescription(/(剛剛|秒前)更新$/);
    // 正常時不寫來源名稱（不搶眼），來源在 title 與無障礙名稱
    expect(btn).not.toHaveTextContent('永豐金');
    expect(btn.getAttribute('title')).toContain('永豐金行情 · 券商訊息');
    expect(btn.querySelector('.conn-dot')).not.toBeNull();
    fireEvent.click(btn);
    expect(onRefresh).toHaveBeenCalled();

    rerender(<QuoteStatus {...statusProps} connState="off" sourceLabel="本機未連線" connTitle="本機未連線" />);
    expect(container.querySelector('.ph-sync')).toHaveClass('conn-off');
    expect(container.querySelector('.ph-sync .state')).toHaveTextContent('本機未連線');
  });
});

describe('側欄', () => {
  it('群組旁的待辦數字；記一筆有快捷鍵提示；品牌標誌在最上面', () => {
    const { container } = render(<Rail {...railProps} badges={{ overview: 3 }} onRecord={vi.fn()} />);
    expect(container.querySelector('.sb-logo .brand-logo-tile')).not.toBeNull();
    expect(screen.getByLabelText('3 件待辦')).toHaveTextContent('3');
    expect(screen.getByRole('button', { name: /記一筆/ })).toHaveTextContent('N');
  });
});
