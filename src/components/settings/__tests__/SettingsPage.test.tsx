import { useState } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import SettingsPage from '../SettingsPage';
import type { SettingsView } from '../../../modalTypes';
import { api, ApiError, TIMEOUT_MESSAGE } from '../../../api';
import { setDisplayName } from '../../../displayName';
import { setHoldingAmountsHidden } from '../../../privacy';
import { applyAppearance } from '../../../theme';
import { restartBrokerBackend } from '../../../tauri';
import { mockViewport } from '../../../test/viewport';
import type { Connection, Snapshot, StatusResponse } from '../../../types';

vi.mock('../../../tauri', () => ({
  getAutostart: vi.fn().mockResolvedValue(false),
  setAutostart: vi.fn(async (enabled: boolean) => enabled),
  restartBrokerBackend: vi.fn().mockResolvedValue('new-token'),
  syncNativeTheme: vi.fn(async () => undefined),
}));

const connection: Connection = {
  provider: 'auto',
  activeProvider: 'sinopac',
  providers: {
    sinopac: {
      provider: 'sinopac',
      label: '永豐金',
      sdk_installed: true,
      logged_in: true,
      message: '登入成功',
      accounts: ['9A95-0000123'],
    },
    fubon: {
      provider: 'sinopac',
      label: '富邦',
      sdk_installed: true,
      logged_in: false,
      message: '尚未登入',
      accounts: [],
    },
  },
  logged_in: true,
  message: '',
};

const snapshot = {
  fees: { discount: 0.28, minFee: 20 },
  connection,
  refreshSeconds: 1800,
  stocks: [],
  cash: [],
} as unknown as Snapshot;

const fubon = {
  twDiscount: 0.28,
  twMinFee: 1,
  usRate: 0.0025,
  usEtfFee: null,
  usMinFee: 0,
  ukRate: 0.0015,
  ukMinFee: 0,
  twDcaFee: 1,
  usDcaRate: 0.001,
  usDcaFee: null,
};
const feeTable = {
  discount: 0.6,
  minFee: 20,
  default: { twDiscount: 0.6, twMinFee: 20, usRate: 0.0008, usEtfFee: 3, usMinFee: 0, ukRate: 0.0015, ukMinFee: 0 },
  brokers: {
    cathay: { twDiscount: 0.28, twMinFee: 1, usRate: 0.0008, usEtfFee: 3, usMinFee: 0, ukRate: 0.0015, ukMinFee: 0 },
    sinopac: { twDiscount: 0.2, twMinFee: 1, usRate: 0.0008, usEtfFee: null, usMinFee: 0, ukRate: 0.0015, ukMinFee: 0 },
    fubon,
  },
};

const status = (over: Partial<StatusResponse['settings']> = {}): StatusResponse => ({
  ...connection,
  settings: {
    refreshSeconds: 1800,
    fubon: { hasCredentials: false, accountIdMasked: 'A1******23', certPathMasked: 'C:/c**t', resolvedCertPathMasked: 'C:/c**t/a.pfx', autoLogin: false },
    sinopac: { hasCredentials: true, apiKeyMasked: 'Fk3P…q9Zw', autoLogin: true },
    ...over,
  },
  cloud: { enabled: false, baseUrl: '', lastPushAt: null, lastError: '', alert: false },
});

type PageProps = Parameters<typeof SettingsPage>[0];

/** 設定頁是受控的（分類由 App 管）：測試用一個小外殼把 onView 接回 view */
function Harness({ initialView, ...props }: Omit<PageProps, 'view' | 'onView'> & { initialView: SettingsView | null }) {
  const [view, setView] = useState<SettingsView | null>(initialView);
  return <SettingsPage {...props} view={view} onView={setView} />;
}

const renderPage = (
  props: Partial<Omit<PageProps, 'view' | 'onView'>> & { initialView?: SettingsView | null } = {},
) => {
  const onExit = vi.fn();
  const onChanged = vi.fn();
  const { initialView = 'main', ...rest } = props;
  const utils = render(
    <Harness initialView={initialView} onExit={onExit} onChanged={onChanged} snapshot={snapshot} {...rest} />,
  );
  return { ...utils, onExit, onChanged };
};

const nav = () => screen.getByRole('navigation', { name: '設定分類' });
const goTo = async (user: ReturnType<typeof userEvent.setup>, name: string) => {
  await user.click(within(nav()).getByRole('button', { name: new RegExp(`^${name}`) }));
};

beforeEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
  delete document.documentElement.dataset.theme;
  delete document.documentElement.dataset.trend;
  delete document.documentElement.dataset.density;
  // 沒 mock 到的請求會真的打 127.0.0.1:8756（開發機上常常正開著後端）。
  // 擋在 fetch：立刻失敗、不碰網路，也不會因為後端忙就慢到超過 waitFor 的時限。
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: unknown) => {
      throw new TypeError(`測試不打真的網路：${String(url)}`);
    }),
  );
  vi.spyOn(api, 'status').mockResolvedValue(status());
  // reload() 每次都在 status 之後 await 集保狀態，訊息要等它回來才會出現；
  // 沒 mock 時它走真的網路，全套平行跑時偶爾超過 1 秒 → 抓不到 role="status"。
  // 這裡照舊後端沒有這支端點的情況：丟錯 → 那一列顯示「—」。
  vi.spyOn(api, 'tdccStatus').mockRejectedValue(new ApiError('404 Not Found'));
  vi.spyOn(api, 'binanceStatus').mockResolvedValue({ configured: true });
  vi.spyOn(api, 'expenses').mockResolvedValue({ expenses: [], categories: [], summary: {} } as never);
  vi.spyOn(api, 'incomes').mockResolvedValue({ rules: [], occurrences: [] } as never);
  vi.spyOn(api, 'recurringExpenses').mockResolvedValue({ rules: [], occurrences: [] } as never);
});

afterEach(() => {
  cleanup();
  mockViewport('desktop');
  vi.unstubAllGlobals();
});

describe('設定頁：外觀（舊主畫面）', () => {
  it('桌機：左邊分類清單（外觀標成目前），右邊標題＋平鋪的組；沒有「完成」', async () => {
    renderPage();
    const items = within(nav()).getAllByRole('button');
    expect(items.map((b) => b.textContent)).toEqual(['外觀', '券商連線', '集保', '幣安', '手續費', '雲端同步', '更新', '資料匯出']);
    expect(within(nav()).getByRole('button', { name: '外觀' })).toHaveAttribute('aria-current', 'page');
    expect(screen.getByRole('heading', { level: 2, name: '外觀' })).toBeInTheDocument();
    expect(screen.getAllByRole('heading', { level: 3 }).map((h) => h.textContent)).toEqual(['帳號', '顏色', '表格', '隱私']);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.queryByRole('button', { name: '完成' })).toBeNull();
    await waitFor(() => expect(api.status).toHaveBeenCalledTimes(1));
  });

  it('主題：六個色圓（aria-pressed＋名稱），按了立刻套用並記住', () => {
    renderPage();
    const group = screen.getByRole('group', { name: '主題色系' });
    const swatches = within(group).getAllByRole('button');
    expect(swatches.map((b) => b.getAttribute('aria-label'))).toEqual(['晴藍', '紫羅蘭', '青碧', '杏桃', '櫻花粉', '石墨']);
    expect(within(group).getByRole('button', { name: '晴藍' })).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(within(group).getByRole('button', { name: '青碧' }));
    expect(within(group).getByRole('button', { name: '青碧' })).toHaveAttribute('aria-pressed', 'true');
    expect(within(group).getByRole('button', { name: '晴藍' })).toHaveAttribute('aria-pressed', 'false');
    expect(document.documentElement.dataset.theme).toBe('teal');
    expect(document.documentElement.style.getPropertyValue('--accent')).toBe('#087e75');
    expect(localStorage.getItem('mywallet.theme')).toBe('teal');
  });

  it('漲跌色：兩片 segmented（含台股慣例／國際慣例），選綠漲紅跌就換 --up', () => {
    renderPage();
    const group = screen.getByRole('radiogroup', { name: '漲跌色' });
    const opts = within(group).getAllByRole('radio');
    expect(opts.map((o) => o.textContent)).toEqual(['紅漲綠跌台股慣例', '綠漲紅跌國際慣例']);
    expect(opts[0]).toHaveAttribute('aria-checked', 'true');
    fireEvent.click(opts[1]!);
    expect(document.documentElement.dataset.trend).toBe('green-up');
    expect(document.documentElement.style.getPropertyValue('--up')).toBe('#147d50');
    expect(localStorage.getItem('mywallet.trendPalette')).toBe('green-up');
  });

  it('持股金額：預設顯示；選「只看 %」就打開共用的持股遮罩並記住', () => {
    renderPage();
    const group = screen.getByRole('radiogroup', { name: '持股金額' });
    const opts = within(group).getAllByRole('radio');
    expect(opts.map((o) => o.textContent)).toEqual(['顯示金額', '只看 %']);
    expect(opts[0]).toHaveAttribute('aria-checked', 'true');
    fireEvent.click(opts[1]!);
    expect(opts[1]).toHaveAttribute('aria-checked', 'true');
    expect(localStorage.getItem('mywallet.hideHoldingAmounts')).toBe('1');
    fireEvent.click(opts[0]!);
    expect(localStorage.getItem('mywallet.hideHoldingAmounts')).toBeNull();
  });

  it('表格密度：寬鬆／標準／緊密，按了寫 <html data-density> 並記住；說明掛在 aria-describedby', () => {
    renderPage();
    const group = screen.getByRole('radiogroup', { name: '表格密度' });
    expect(group).toHaveAccessibleDescription('桌機表格的列高');
    expect(within(group).getAllByRole('radio').map((o) => o.textContent)).toEqual(['寬鬆', '標準', '緊密']);
    expect(within(group).getByRole('radio', { name: '標準' })).toHaveAttribute('aria-checked', 'true');
    fireEvent.click(within(group).getByRole('radio', { name: '緊密' }));
    expect(document.documentElement.dataset.density).toBe('compact');
    expect(localStorage.getItem('mywallet.density')).toBe('compact');
    expect(within(group).getByRole('radio', { name: '緊密' })).toHaveAttribute('aria-checked', 'true');
  });

  it('瀏覽器版（不能直接連券商）：只剩外觀、手續費、資料匯出，也不去問 /api/status', () => {
    renderPage({ showBrokerSettings: false });
    expect(within(nav()).getAllByRole('button').map((b) => b.textContent)).toEqual(['外觀', '手續費', '資料匯出']);
    expect(screen.getByRole('radiogroup', { name: '表格密度' })).toBeInTheDocument();
    expect(api.status).not.toHaveBeenCalled();
    expect(api.binanceStatus).not.toHaveBeenCalled();
  });
});

describe('設定頁：手機', () => {
  it('先是分類清單（右邊帶狀態），點進去是那一類、焦點在返回鈕；返回清單焦點回到那一列', async () => {
    mockViewport('mobile');
    const user = userEvent.setup();
    const { onExit } = renderPage({ initialView: null });
    expect(screen.getByRole('heading', { level: 1, name: '設定' })).toBeInTheDocument();
    const list = screen.getByRole('group', { name: '設定分類' });
    // 外觀在最上面，其餘分「連線」「記帳與資料」兩組
    expect(within(list).getAllByRole('button').map((b) => b.querySelector('.mx-set-tx .n')?.textContent)).toEqual([
      '外觀', '券商連線', '集保', '幣安', '雲端同步', '手續費', '更新', '資料匯出',
    ]);
    expect(within(list).getAllByRole('heading', { level: 2 }).map((h) => h.textContent)).toEqual(['連線', '記帳與資料']);
    expect(within(list).getByRole('button', { name: /^外觀/ })).toHaveTextContent('跟隨系統、晴藍');
    // 每家各講一個狀態，不是只說「有一家登入了」
    expect(within(list).getByRole('button', { name: '券商連線，永豐 已連線、富邦 未連線' })).toBeInTheDocument();
    expect(await within(list).findByRole('button', { name: '幣安，已設定' })).toBeInTheDocument();
    expect(within(list).getByRole('button', { name: /^更新/ })).toHaveTextContent('30 分鐘');
    await waitFor(() => expect(api.status).toHaveBeenCalled());

    await user.click(within(list).getByRole('button', { name: /^外觀/ }));
    expect(screen.getByRole('heading', { level: 1, name: '外觀' })).toBeInTheDocument();
    // 手機列高固定：沒有表格密度
    expect(screen.queryByRole('radiogroup', { name: '表格密度' })).toBeNull();
    expect(screen.getByRole('button', { name: '返回設定' })).toHaveFocus();
    await user.click(screen.getByRole('button', { name: '返回設定' }));
    expect(screen.getByRole('button', { name: /^外觀/ })).toHaveFocus();

    await user.click(screen.getByRole('button', { name: '離開設定' }));
    expect(onExit).toHaveBeenCalled();
  });

  it('有問題的連線離開原本那一組、浮到「需要處理」；講得出是什麼問題', async () => {
    mockViewport('mobile');
    vi.mocked(api.status).mockResolvedValue({
      ...status(),
      cloud: { enabled: true, baseUrl: 'https://wallet.example.com', lastPushAt: null, lastError: '401', alert: true },
    });
    renderPage({ initialView: null });
    const cloud = await screen.findByRole('button', { name: '雲端同步，連不上' });
    expect(cloud.closest('.mx-set-group')).toContainElement(screen.getByRole('heading', { level: 2, name: '需要處理' }));
    expect(screen.getAllByRole('button', { name: /^雲端同步/ })).toHaveLength(1);
  });

  it('個人區 → 名稱與頭貼自己一頁：改名稱立即生效，返回焦點回到個人區', async () => {
    mockViewport('mobile');
    const user = userEvent.setup();
    renderPage({ initialView: null });
    await user.click(screen.getByRole('button', { name: 'MyWallet，編輯名稱與頭貼' }));
    expect(screen.getByRole('heading', { level: 1, name: '名稱與頭貼' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '返回設定' })).toHaveFocus();
    expect(within(screen.getByRole('group', { name: '頭貼' })).getByRole('button', { name: '選擇圖片' })).toBeInTheDocument();
    await user.type(screen.getByRole('textbox', { name: '顯示名稱' }), '小明');
    expect(localStorage.getItem('mywallet.displayName')).toBe('小明');
    await user.click(screen.getByRole('button', { name: '返回設定' }));
    expect(screen.getByRole('button', { name: '小明，編輯名稱與頭貼' })).toHaveFocus();
    act(() => setDisplayName(''));
  });

  it('外觀：深淺、主題縮圖、漲跌色、持股金額都是一按就生效', async () => {
    mockViewport('mobile');
    const user = userEvent.setup();
    renderPage();
    const themes = within(screen.getByRole('group', { name: '主題色系' })).getAllByRole('button');
    expect(themes.map((b) => b.getAttribute('aria-label'))).toEqual(['晴藍', '紫羅蘭', '青碧', '杏桃', '櫻花粉', '石墨']);
    await user.click(themes[2]!);
    expect(themes[2]).toHaveAttribute('aria-pressed', 'true');
    expect(localStorage.getItem('mywallet.theme')).toBe('teal');

    await user.click(within(screen.getByRole('radiogroup', { name: '外觀模式' })).getByRole('radio', { name: '深色' }));
    expect(document.documentElement.dataset.mode).toBe('dark');
    // 六張縮圖跟著翻成深色
    expect(document.querySelectorAll('.mx-set-shots .mx-shot.is-dark')).toHaveLength(6);

    const trend = screen.getByRole('radiogroup', { name: '漲跌色' });
    within(trend).getByRole('radio', { name: /紅漲綠跌/ }).focus();
    await user.keyboard('{ArrowRight}');
    expect(within(trend).getByRole('radio', { name: /綠漲紅跌/ })).toHaveAttribute('aria-checked', 'true');
    expect(within(trend).getByRole('radio', { name: /綠漲紅跌/ })).toHaveFocus();
    expect(localStorage.getItem('mywallet.trendPalette')).toBe('green-up');

    await user.click(within(screen.getByRole('radiogroup', { name: '持股金額' })).getByRole('radio', { name: '只看 %' }));
    expect(localStorage.getItem('mywallet.hideHoldingAmounts')).toBe('1');
    act(() => {
      setHoldingAmountsHidden(false);
      applyAppearance('light');
    });
  });

  it('深連結直接開在那一類（橫幅的前往設定 → 券商連線），返回是回清單', async () => {
    mockViewport('mobile');
    const user = userEvent.setup();
    renderPage({ initialView: 'connection' });
    expect(screen.getByRole('heading', { level: 1, name: '券商連線' })).toBeInTheDocument();
    await waitFor(() => expect(api.status).toHaveBeenCalled());
    await user.click(screen.getByRole('button', { name: '返回設定' }));
    expect(screen.getByRole('group', { name: '設定分類' })).toBeInTheDocument();
  });
});

describe('設定頁：手機的讀取失敗與操作結果', () => {
  const open = async (user: ReturnType<typeof userEvent.setup>, name: RegExp) =>
    user.click(within(screen.getByRole('group', { name: '設定分類' })).getByRole('button', { name }));

  it('狀態讀不到：首頁講「讀不到」、留著重試；雲端同步不會叫人去改 config.ini；重試成功就收掉', async () => {
    mockViewport('mobile');
    const user = userEvent.setup();
    vi.mocked(api.status).mockRejectedValue(new Error('後端還沒起來'));
    renderPage({ initialView: null });
    expect(await screen.findByRole('alert')).toHaveTextContent('後端還沒起來');
    expect(screen.getByRole('button', { name: '雲端同步，讀不到' })).toBeInTheDocument();
    expect(await screen.findByRole('button', { name: '集保，讀不到' })).toBeInTheDocument();

    await open(user, /^雲端同步/);
    expect(screen.getByText('讀不到雲端狀態')).toBeInTheDocument();
    expect(screen.queryByText(/尚未啟用/)).toBeNull();
    vi.mocked(api.status).mockResolvedValue(status());
    await user.click(screen.getByRole('button', { name: '重試' }));
    expect(await screen.findByText('雲端同步尚未啟用')).toBeInTheDocument();
  });

  it('券商連線：狀態讀不到時照 snapshot 的連線顯示，跟首頁講同一件事', async () => {
    mockViewport('mobile');
    vi.mocked(api.status).mockRejectedValue(new Error('後端還沒起來'));
    renderPage({ initialView: 'connection' });
    expect(await screen.findByRole('alert')).toHaveTextContent('讀不到最新狀態');
    expect(screen.getByRole('tab', { name: /永豐金/ })).toHaveTextContent('已連線');
    expect(screen.getByText('9A95-0000123')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '登出' })).not.toHaveAttribute('aria-disabled');
  });

  it('雲端短暫斷線會自己重試：只寫狀態，不浮到「需要處理」', async () => {
    mockViewport('mobile');
    vi.mocked(api.status).mockResolvedValue({
      ...status(),
      cloud: { enabled: true, baseUrl: 'https://wallet.example.com', lastPushAt: 1, lastError: 'timed out', alert: false },
    });
    renderPage({ initialView: null });
    expect(await screen.findByRole('button', { name: '雲端同步，重新連線中' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: '需要處理' })).toBeNull();
  });

  it('改間隔失敗、重讀也失敗：退回確認過的值，講清楚沒有改成', async () => {
    mockViewport('mobile');
    const user = userEvent.setup();
    renderPage({ initialView: 'updates' });
    await waitFor(() => expect(api.status).toHaveBeenCalled());
    vi.mocked(api.status).mockRejectedValue(new Error('斷線'));
    vi.spyOn(api, 'setRefreshSeconds').mockRejectedValue(new Error('斷線'));
    await user.click(screen.getByRole('radio', { name: '1 小時' }));
    const alerts = await screen.findAllByRole('alert');
    expect(alerts.some((a) => a.textContent?.includes('沒有改成，仍是每 30 分鐘'))).toBe(true);
    expect(screen.getByRole('radio', { name: '30 分鐘' })).toHaveAttribute('aria-checked', 'true');
  });

  it('操作結果放在底部的操作列裡', async () => {
    mockViewport('mobile');
    const user = userEvent.setup();
    vi.spyOn(api, 'loginSinopac').mockResolvedValue({ ok: true, message: '永豐登入成功' });
    renderPage({ initialView: 'connection' });
    await user.click(screen.getByRole('button', { name: '登入 / 重新連線' }));
    const said = await screen.findByText('永豐登入成功');
    expect(said.closest('.mx-set-acts')).toContainElement(screen.getByRole('button', { name: '登入 / 重新連線' }));
  });
});

describe('設定頁：手續費', () => {
  it('四家一排（其他券商預設），舊 snapshot 只有 discount／minFee 也照樣帶入；證交稅是法定的字', async () => {
    const user = userEvent.setup();
    renderPage();
    await goTo(user, '手續費');
    expect(screen.getByRole('heading', { level: 2, name: '手續費率' })).toBeInTheDocument();
    const brokers = screen.getByRole('radiogroup', { name: '券商' });
    expect(within(brokers).getAllByRole('radio').map((r) => r.textContent)).toEqual(['國泰', '永豐', '富邦', '其他券商']);
    expect(within(brokers).getByRole('radio', { name: '其他券商' })).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByLabelText('手續費折扣（折）')).toHaveValue('2.8');
    expect(screen.getByLabelText('每筆最低手續費（元）')).toHaveValue('20');
    expect(screen.getByText(/一般股票 0\.30%、ETF 0\.10%/)).toBeInTheDocument();
  });

  it('選富邦改折扣 → 送出換回小數，只送那一家', async () => {
    const user = userEvent.setup();
    const saved = { ...snapshot, fees: { ...feeTable, brokers: { ...feeTable.brokers, fubon: { ...fubon, twDiscount: 0.18 } } } };
    const setFees = vi.spyOn(api, 'setFees').mockResolvedValue(saved as Snapshot);
    const { onChanged } = renderPage({ snapshot: { ...snapshot, fees: feeTable } as Snapshot, initialView: 'fees' });
    await user.click(within(screen.getByRole('radiogroup', { name: '券商' })).getByRole('radio', { name: '富邦' }));
    const discount = screen.getByLabelText('手續費折扣（折）');
    expect(discount).toHaveValue('2.8');
    // 定期定額：台股每筆 1 元、美股 0.1%（沒有固定費 = 空白）
    expect(screen.getByLabelText('台股每筆手續費（元）')).toHaveValue('1');
    expect(screen.getByLabelText('美股手續費率（%）')).toHaveValue('0.1');
    expect(screen.getByLabelText('美股每筆手續費（US$）')).toHaveValue('');
    const save = screen.getByRole('button', { name: '儲存' });
    expect(save).toBeDisabled();
    await user.clear(discount);
    await user.type(discount, '1.8');
    expect(save).toBeEnabled();
    await user.click(save);
    await waitFor(() => expect(setFees).toHaveBeenCalledTimes(1));
    expect(setFees).toHaveBeenCalledWith({ brokers: { fubon: { ...fubon, twDiscount: 0.18 } } });
    expect(onChanged).toHaveBeenCalled();
    expect(await screen.findByText(/已儲存/)).toBeInTheDocument();
  });

  it('亂填的值不送出，欄位下面說要填多少', async () => {
    const user = userEvent.setup();
    const setFees = vi.spyOn(api, 'setFees');
    renderPage({ snapshot: { ...snapshot, fees: feeTable } as Snapshot, initialView: 'fees' });
    await user.click(within(screen.getByRole('radiogroup', { name: '券商' })).getByRole('radio', { name: '國泰' }));
    const discount = screen.getByLabelText('手續費折扣（折）');
    await user.clear(discount);
    await user.type(discount, '30');
    await user.click(screen.getByRole('button', { name: '儲存' }));
    expect(await screen.findByText('請填 0.1～10 折（10 = 無折扣）')).toBeInTheDocument();
    expect(setFees).not.toHaveBeenCalled();
  });

  it('瀏覽器版看得到但不能改', async () => {
    const user = userEvent.setup();
    renderPage({ showBrokerSettings: false, snapshot: { ...snapshot, fees: feeTable } as Snapshot });
    await goTo(user, '手續費');
    await user.click(within(screen.getByRole('radiogroup', { name: '券商' })).getByRole('radio', { name: '永豐' }));
    expect(screen.getByLabelText('手續費折扣（折）')).toHaveAttribute('readonly');
    expect(screen.getByLabelText('手續費折扣（折）')).toHaveValue('2');
    expect(screen.queryByRole('button', { name: '儲存' })).toBeNull();
    expect(screen.getByText(/要修改請到桌面版/)).toBeInTheDocument();
  });
});

describe('設定頁：其他分類', () => {
  it('點分類清單：右邊換成那一類、清單標成目前；焦點留在清單上', async () => {
    const user = userEvent.setup();
    renderPage();
    await waitFor(() => expect(api.status).toHaveBeenCalled());
    await goTo(user, '券商連線');
    const item = within(nav()).getByRole('button', { name: '券商連線' });
    expect(item).toHaveAttribute('aria-current', 'page');
    expect(item).toHaveFocus();
    expect(within(nav()).getByRole('button', { name: '外觀' })).not.toHaveAttribute('aria-current');
    expect(screen.getByRole('heading', { level: 2, name: '券商連線' })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: /永豐金 Shioaji/ })).toHaveAttribute('aria-selected', 'true');
  });

  it('券商連線保留舊行為：行情來源、登入（送出欄位）、登出；打過的欄位切頁不會掉', async () => {
    const user = userEvent.setup();
    const setProvider = vi.spyOn(api, 'setProvider').mockResolvedValue(snapshot);
    const login = vi.spyOn(api, 'loginSinopac').mockResolvedValue({ ok: true, message: '永豐登入成功' });
    const logout = vi.spyOn(api, 'logoutProvider').mockResolvedValue({ ok: true });
    const { onChanged } = renderPage({ initialView: 'connection' });
    await waitFor(() => expect(api.status).toHaveBeenCalled());

    const modes = screen.getByRole('radiogroup', { name: '行情來源' });
    await user.click(within(modes).getByRole('radio', { name: '只用富邦' }));
    await waitFor(() => expect(setProvider).toHaveBeenCalledWith('fubon'));
    await waitFor(() => expect(onChanged).toHaveBeenCalled());

    await user.type(screen.getByLabelText('API Key'), 'KEY-1');
    await user.type(screen.getByLabelText('Secret Key'), 'SECRET-1');
    // 切去富邦再切回來：草稿還在
    await user.click(screen.getByRole('tab', { name: /富邦新一代/ }));
    // 帳號只拿得到遮罩值：不預填，遮罩值當 placeholder（留空送出就沿用已存的）
    expect(screen.getByLabelText('身分證字號 / 登入 ID')).toHaveValue('');
    expect(screen.getByLabelText('身分證字號 / 登入 ID')).toHaveAttribute('placeholder', 'A1******23');
    await user.click(screen.getByRole('tab', { name: /永豐金 Shioaji/ }));
    expect(screen.getByLabelText('API Key')).toHaveValue('KEY-1');
    // 去別的分類再回來：草稿也還在（狀態住在設定頁）
    await goTo(user, '外觀');
    await goTo(user, '券商連線');
    expect(screen.getByLabelText('API Key')).toHaveValue('KEY-1');
    expect(screen.queryByRole('checkbox', { name: /使用模擬環境/ })).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: '登入 / 重新連線' }));
    await waitFor(() =>
      expect(login).toHaveBeenCalledWith({ apiKey: 'KEY-1', secretKey: 'SECRET-1', save: true }),
    );
    expect(await screen.findByRole('status')).toHaveTextContent('永豐登入成功');
    // 密碼類欄位送完就清掉
    expect(screen.getByLabelText('Secret Key')).toHaveValue('');

    await user.click(screen.getByRole('button', { name: '登出' }));
    await waitFor(() => expect(logout).toHaveBeenCalledWith('sinopac'));
  });

  it('券商連線：自動連線開關照 status 顯示，切換只打 setProviderAutoLogin、不登入', async () => {
    const user = userEvent.setup();
    const set = vi.spyOn(api, 'setProviderAutoLogin').mockResolvedValue({ ok: true, autoLogin: false });
    const login = vi.spyOn(api, 'loginSinopac');
    renderPage({ initialView: 'connection' });
    await waitFor(() => expect(api.status).toHaveBeenCalled());

    const sinopac = await screen.findByRole('switch', { name: '永豐 開啟 App 時自動連線' });
    expect(sinopac).toHaveAttribute('aria-checked', 'true');

    vi.mocked(api.status).mockResolvedValue(
      status({ sinopac: { hasCredentials: true, apiKeyMasked: 'Fk3P…q9Zw', autoLogin: false } }),
    );
    await user.click(sinopac);
    // 按下去立刻換，不等 status 重讀
    expect(sinopac).toHaveAttribute('aria-checked', 'false');
    await waitFor(() => expect(set).toHaveBeenCalledWith('sinopac', false));
    expect(await screen.findByRole('status')).toHaveTextContent('已關閉永豐自動連線');
    expect(sinopac).toHaveAttribute('aria-checked', 'false');
    expect(login).not.toHaveBeenCalled();

    await user.click(screen.getByRole('tab', { name: /富邦新一代/ }));
    const fubonSwitch = screen.getByRole('switch', { name: '富邦 開啟 App 時自動連線' });
    expect(fubonSwitch).toHaveAttribute('aria-checked', 'false');
    await user.click(fubonSwitch);
    await waitFor(() => expect(set).toHaveBeenCalledWith('fubon', true));
  });

  it('自動連線開關寫入失敗：顯示錯誤，開關回到 status 的值', async () => {
    const user = userEvent.setup();
    vi.spyOn(api, 'setProviderAutoLogin').mockRejectedValue(new Error('寫入設定失敗'));
    renderPage({ initialView: 'connection' });
    await waitFor(() => expect(api.status).toHaveBeenCalled());
    const sinopac = await screen.findByRole('switch', { name: '永豐 開啟 App 時自動連線' });
    await user.click(sinopac);
    expect(await screen.findByRole('alert')).toHaveTextContent('寫入設定失敗');
    await waitFor(() => expect(sinopac).toHaveAttribute('aria-checked', 'true'));
  });

  it('更新：按 15 分鐘打 setRefreshSeconds(900)；開機自動啟動', async () => {
    const user = userEvent.setup();
    const set = vi.spyOn(api, 'setRefreshSeconds').mockResolvedValue(snapshot);
    const { onChanged } = renderPage();
    await waitFor(() => expect(api.status).toHaveBeenCalled());
    await goTo(user, '更新');
    expect(screen.getByRole('heading', { level: 2, name: '更新與背景' })).toBeInTheDocument();
    const group = screen.getByRole('radiogroup', { name: '自動更新間隔' });
    expect(within(group).getAllByRole('radio').map((r) => r.textContent)).toEqual(['15 分鐘', '30 分鐘', '1 小時']);
    vi.mocked(api.status).mockResolvedValue(status({ refreshSeconds: 900 }));
    await user.click(within(group).getByRole('radio', { name: '15 分鐘' }));
    await waitFor(() => expect(set).toHaveBeenCalledWith(900));
    expect(await screen.findByRole('status')).toHaveTextContent('自動更新間隔已改為每 15 分鐘');
    expect(onChanged).toHaveBeenCalled();
    expect(within(group).getByRole('radio', { name: '15 分鐘' })).toHaveAttribute('aria-checked', 'true');
    // 開機自動啟動（桌面版才有）
    const sw = screen.getByRole('switch', { name: '開機時自動啟動' });
    expect(sw).toHaveAttribute('aria-checked', 'false');
    await user.click(sw);
    await waitFor(() => expect(sw).toHaveAttribute('aria-checked', 'true'));
    // 換分類：上一類的訊息不帶過去
    await goTo(user, '外觀');
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('間隔連按（方向鍵一路按過去）：不停用、焦點留在那排；依序送、被蓋掉的那次不送', async () => {
    const user = userEvent.setup();
    let release!: () => void;
    const set = vi
      .spyOn(api, 'setRefreshSeconds')
      .mockImplementationOnce(() => new Promise((resolve) => (release = () => resolve(snapshot))))
      .mockResolvedValue(snapshot);
    renderPage({ initialView: 'updates' });
    await waitFor(() => expect(api.status).toHaveBeenCalled());
    const group = await screen.findByRole('radiogroup', { name: '自動更新間隔' });
    const r30 = within(group).getByRole('radio', { name: '30 分鐘' });
    await waitFor(() => expect(r30).toHaveAttribute('aria-checked', 'true'));
    r30.focus();
    await user.keyboard('{ArrowLeft}'); // 15 分鐘：送出、卡在後端
    await user.keyboard('{ArrowRight}'); // 30 分鐘：排隊
    await user.keyboard('{ArrowRight}'); // 1 小時：蓋掉 30 分鐘
    const r60 = within(group).getByRole('radio', { name: '1 小時' });
    expect(r60).toHaveFocus();
    expect(r60).toHaveAttribute('aria-checked', 'true');
    expect(r60).not.toBeDisabled();
    expect(set.mock.calls).toEqual([[900]]);
    vi.mocked(api.status).mockResolvedValue(status({ refreshSeconds: 3600 }));
    release();
    await waitFor(() => expect(set.mock.calls).toEqual([[900], [3600]]));
    expect(await screen.findByRole('status')).toHaveTextContent('自動更新間隔已改為每 1 小時');
    expect(r60).toHaveAttribute('aria-checked', 'true');
  });

  it('雲端同步：連續失敗時分類清單點紅燈（講得出來），內容講原因', async () => {
    const user = userEvent.setup();
    vi.mocked(api.status).mockResolvedValue({
      ...status(),
      cloud: { enabled: true, baseUrl: 'https://wallet.example.com', lastPushAt: null, lastError: '401', alert: true },
    });
    renderPage();
    const item = await within(nav()).findByRole('button', { name: '雲端同步（異常）' });
    expect(item.querySelector('.stp-nav-dot')).toHaveClass('is-err');
    await user.click(item);
    expect(screen.getByRole('heading', { level: 2, name: '雲端同步' })).toBeInTheDocument();
    expect(screen.getByText('https://wallet.example.com')).toBeInTheDocument();
    expect(screen.getByText(/已經超過 30 分鐘連不上雲端/)).toBeInTheDocument();
    expect(screen.getByText('401')).toBeInTheDocument();
  });

  it('資料匯出：同一個匯出面板（預設 CSV；切到 JSON 才有「複製」）', async () => {
    const user = userEvent.setup();
    // snapshot 還沒回來：面板照樣出現，只是還不能匯出（這裡的假 snapshot 不夠完整）
    renderPage({ showBrokerSettings: false, snapshot: null });
    await goTo(user, '資料匯出');
    expect(screen.getByRole('heading', { level: 2, name: '資料匯出' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '匯出 CSV' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '複製 JSON' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('radio', { name: /^JSON/ }));
    expect(screen.getByRole('button', { name: '匯出 JSON' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '複製 JSON' })).toBeInTheDocument();
  });

  it('status 讀不到：紅字說出來，間隔照 snapshot 顯示且改得動', async () => {
    const user = userEvent.setup();
    vi.mocked(api.status).mockRejectedValue(new Error('後端還沒起來'));
    const set = vi.spyOn(api, 'setRefreshSeconds').mockResolvedValue(snapshot);
    renderPage({ initialView: 'updates' });
    expect(await screen.findByRole('alert')).toHaveTextContent('後端還沒起來');
    const group = screen.getByRole('radiogroup', { name: '自動更新間隔' });
    expect(group).not.toHaveAttribute('aria-disabled', 'true');
    expect(within(group).getByRole('radio', { name: '30 分鐘' })).toHaveAttribute('aria-checked', 'true');
    await user.click(within(group).getByRole('radio', { name: '1 小時' }));
    await waitFor(() => expect(set).toHaveBeenCalledWith(3600));
  });

  it('訊息出現時會把自己捲進畫面（登入鈕在內容最下面，訊息在最上面）', async () => {
    const user = userEvent.setup();
    const scrollIntoView = vi.fn();
    Object.defineProperty(Element.prototype, 'scrollIntoView', {
      configurable: true,
      writable: true,
      value: scrollIntoView,
    });
    vi.spyOn(api, 'loginSinopac').mockResolvedValue({ ok: false, message: '金鑰錯誤' });
    renderPage({ initialView: 'connection' });
    await waitFor(() => expect(api.status).toHaveBeenCalled());
    scrollIntoView.mockClear();
    await user.click(screen.getByRole('button', { name: '登入 / 重新連線' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('金鑰錯誤');
    expect(scrollIntoView).toHaveBeenCalled();
    delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView;
  });

  it('永豐登入逾時時提醒後端可能仍在連線', async () => {
    const user = userEvent.setup();
    vi.spyOn(api, 'loginSinopac').mockRejectedValue(new ApiError(TIMEOUT_MESSAGE));
    renderPage({ initialView: 'connection' });
    await waitFor(() => expect(api.status).toHaveBeenCalled());
    await user.click(screen.getByRole('button', { name: '登入 / 重新連線' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('後端可能仍在嘗試連線');
    expect(screen.getByRole('button', { name: '登入 / 重新連線' })).not.toHaveAttribute('aria-disabled');
  });

  it('永豐 SDK 卡住時能重啟本機後端再測試金鑰', async () => {
    const user = userEvent.setup();
    vi.mocked(api.status).mockResolvedValue({
      ...status(),
      providers: {
        ...connection.providers,
        sinopac: { ...connection.providers.sinopac, logged_in: false, restartRequired: true },
      },
    });
    vi.spyOn(api, 'health').mockResolvedValue({ ok: true });
    renderPage({ initialView: 'connection' });

    const restart = await screen.findByRole('button', { name: '重啟本機服務' });
    await user.click(restart);

    await waitFor(() => expect(restartBrokerBackend).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('永豐自動登入暫停到下次開啟 App'));
    expect(api.health).toHaveBeenCalled();
  });

  it('深連結：直接開在券商連線；瀏覽器版要開券商連線就退回外觀', async () => {
    renderPage({ initialView: 'connection' });
    expect(screen.getByRole('heading', { level: 2, name: '券商連線' })).toBeInTheDocument();
    await waitFor(() => expect(api.status).toHaveBeenCalled());
    cleanup();
    renderPage({ initialView: 'connection', showBrokerSettings: false });
    expect(screen.getByRole('heading', { level: 2, name: '外觀' })).toBeInTheDocument();
    expect(within(nav()).getByRole('button', { name: '外觀' })).toHaveAttribute('aria-current', 'page');
  });
});
