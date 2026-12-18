/**
 * 設定頁（2026-12 起是整頁，不是 Modal）：桌機是側欄「設定」→ 左分類清單＋右內容，
 * 手機是齒輪 → 分類清單 → 點進去那一類（‹ 返回）。外觀（主題色系／漲跌色／表格密度／
 * 持股金額）、券商連線、更新、雲端同步、資料匯出、手續費、瀏覽器版的收斂、離開時焦點。
 *
 * 餵設計稿資料集，時間固定在 2026-09-22 台北。寫入端點（更新間隔、行情來源、登入）
 * 全部用 overrides 接住，斷言「送出去的內容」而不只是「有打到」。
 */
import { expect, test, type Page, type Route } from '@playwright/test';
import type { ApiData } from './fixtures/mock-api';
import { collectPageErrors, fulfillJson, mockApi, type MockApi } from './fixtures/mock-api';
import { DESIGN_NOW, DESIGN_TIMEZONE, designData } from './fixtures/design-data';
import type { StatusResponse } from '../src/types';

test.use({
  locale: 'zh-TW',
  timezoneId: DESIGN_TIMEZONE,
  contextOptions: { reducedMotion: 'reduce' },
});

const DESKTOP = { width: 1440, height: 900 };
const MOBILE = { width: 390, height: 844 };

type Body = Record<string, unknown>;

let api: MockApi;
let errors: string[];
let writes: { key: string; body: Body }[];

const bodyOf = (route: Route): Body => JSON.parse(route.request().postData() ?? '{}') as Body;
const keyOf = (route: Route) => `${route.request().method()} ${new URL(route.request().url()).pathname}`;

/**
 * 本機後端的設定端點（`routers/system.py`、`routers/providers.py`）。/api/status 跟著
 * 寫入變：改了間隔、模式之後再問一次，回來的是新的值 —— 跟真的後端一樣。
 */
function settingsBackend(data: ApiData) {
  const status = structuredClone(data.status!) as StatusResponse;
  const snap = () => ({ ...data.snapshot, refreshSeconds: status.settings.refreshSeconds, connection: { ...data.snapshot.connection, provider: status.provider } });
  return {
    'GET /api/status': (route: Route) => fulfillJson(route, status),
    'POST /api/settings/refresh': async (route: Route) => {
      const body = bodyOf(route);
      writes.push({ key: keyOf(route), body });
      status.settings.refreshSeconds = Math.max(15, Number(body.seconds));
      await fulfillJson(route, snap());
    },
    'POST /api/provider': async (route: Route) => {
      const body = bodyOf(route);
      writes.push({ key: keyOf(route), body });
      status.provider = body.provider as StatusResponse['provider'];
      await fulfillJson(route, snap());
    },
    'POST /api/providers/:name/login': async (route: Route) => {
      writes.push({ key: keyOf(route), body: bodyOf(route) });
      await fulfillJson(route, { ok: true, message: '登入成功（測試）' });
    },
    'POST /api/providers/:name/logout': async (route: Route) => {
      writes.push({ key: keyOf(route), body: {} });
      await fulfillJson(route, { ok: true });
    },
  };
}

async function start(
  page: Page,
  size: { width: number; height: number },
  opts: {
    data?: ApiData;
    view?: string;
    overrides?: Record<string, (route: Route) => Promise<void> | void>;
    /** 故意讓端點回 500 的測試：那幾條瀏覽器主控台訊息不算錯誤 */
    ignoreConsole?: RegExp[];
  } = {},
) {
  const data = opts.data ?? designData;
  errors = collectPageErrors(page, opts.ignoreConsole ?? []);
  writes = [];
  api = await mockApi(page, data, { overrides: { ...settingsBackend(data), ...opts.overrides } });
  await page.clock.setFixedTime(DESIGN_NOW);
  await page.setViewportSize(size);
  await page.addInitScript((v) => {
    // 只在第一次載入時設定（重新整理要看的是「記住了沒」）
    if (!sessionStorage.getItem('e2e.seeded')) {
      localStorage.clear();
      localStorage.setItem('mywallet.view', v);
      sessionStorage.setItem('e2e.seeded', '1');
    }
  }, opts.view ?? 'overview/all');
  await page.goto('/', { waitUntil: 'networkidle' });
}

test.afterEach(() => {
  expect(api.unmocked, '有請求沒被 mock 到').toEqual([]);
  expect(errors, errors.join('\n')).toEqual([]);
});

/** 側欄左下的帳號鈕（2026-12 起設定收在它的選單裡，側欄沒有設定鈕） */
const account = (page: Page) => page.getByRole('navigation', { name: '主導覽' }).getByRole('button', { name: /帳號選單/ });
/** 開設定：帳號選單 → 設定 */
const gear = (page: Page) => ({
  click: async () => {
    await account(page).click();
    await page.getByRole('menuitem', { name: /^設定/ }).click();
  },
});
const mobileGear = (page: Page) => page.getByRole('button', { name: '設定', exact: true });
/** 桌機：設定頁的內容欄 */
const settingsMain = (page: Page) => page.getByRole('main', { name: '設定內容' });
const sectionNav = (page: Page) => page.getByRole('navigation', { name: '設定分類' });
/** 目前那一類的內容（標題、訊息、內容、操作列） */
const pane = (page: Page) => page.locator('.stp-body, .mx-set-body');
/** 桌機：點左邊的分類 */
const goTo = (page: Page, name: string) =>
  sectionNav(page).getByRole('button', { name: new RegExp(`^${name}`) }).click();
const unnamed = /^\s*- (textbox|combobox|radio|radiogroup|button|tab|tablist|group|region|checkbox|switch)(?=\s*(:|\[|$))/m;
/** 手機：分類清單 */
const mobileList = (page: Page) => page.getByRole('group', { name: '設定分類' });
const rootVar = (page: Page, name: string) =>
  page.evaluate((n) => getComputedStyle(document.documentElement).getPropertyValue(n).trim(), name);
/** 讀到連續兩次一樣為止（殼層開場的請求都落地了） */
async function settled(read: () => number): Promise<number> {
  let prev = read();
  for (;;) {
    await new Promise((resolve) => setTimeout(resolve, 400));
    const now = read();
    if (now === prev) return now;
    prev = now;
  }
}

for (const size of [DESKTOP, MOBILE]) {
  test(`幣安設定：${size.width} 寬首次儲存與更換金鑰，不查詢現貨`, async ({ page }) => {
    let configured = false;
    await start(page, size, {
      overrides: {
        'GET /api/binance/status': (route: Route) => fulfillJson(route, { configured }),
        'POST /api/binance/credentials': async (route: Route) => {
          writes.push({ key: keyOf(route), body: bodyOf(route) });
          configured = true;
          await fulfillJson(route, { configured });
        },
      },
    });
    const mobile = size === MOBILE;
    await (mobile ? mobileGear(page) : gear(page)).click();
    if (mobile) {
      const row = mobileList(page).getByRole('button', { name: '幣安，尚未設定', exact: true });
      await expect(row.locator('.mx-set-tx .n')).toHaveText('幣安');
      await row.click();
      await expect(page.getByRole('heading', { level: 1, name: '幣安' })).toBeVisible();
    } else {
      await goTo(page, '幣安');
      await expect(page.getByRole('heading', { level: 2, name: '幣安' })).toBeVisible();
    }
    await expect(pane(page)).toContainText('尚未設定');
    // 儲存在內容最下面的操作列：桌機靠右；手機整寬、黏在畫面底部
    const save = pane(page).locator('.stp-actions, .mx-set-acts').getByRole('button', { name: '儲存', exact: true });
    await expect(save).toBeVisible();
    await expect(save).toBeDisabled();
    await expect(pane(page).getByRole('button', { name: /^儲存/ })).toHaveCount(1);
    const bounds = await save.evaluate((element) => {
      const button = element.getBoundingClientRect();
      const bar = element.closest('.stp-actions, .mx-set-acts')!.getBoundingClientRect();
      return { rightGap: bar.right - button.right, leftGap: button.left - bar.left, bottom: bar.bottom };
    });
    if (mobile) {
      expect(bounds.rightGap).toBe(16);
      expect(bounds.leftGap).toBe(16);
      expect(bounds.bottom).toBe(size.height);
    } else {
      expect(bounds.rightGap).toBeLessThanOrEqual(1);
      expect(bounds.leftGap).toBeGreaterThan(bounds.rightGap);
    }
    await expect(pane(page).getByLabel('API Key', { exact: true })).toHaveAttribute('type', 'password');
    await pane(page).getByLabel('API Key', { exact: true }).fill('EXAMPLE_KEY');
    await pane(page).getByLabel('Secret Key', { exact: true }).fill('EXAMPLE_SECRET');
    await save.click();
    await expect(pane(page).getByRole('status')).toContainText('已儲存幣安 API Key');
    expect(writes).toEqual([{ key: 'POST /api/binance/credentials', body: { apiKey: 'EXAMPLE_KEY', secretKey: 'EXAMPLE_SECRET' } }]);
    await expect(pane(page).getByLabel('API Key', { exact: true })).toHaveValue('');
    await expect(pane(page).getByLabel('Secret Key', { exact: true })).toHaveValue('');
    await expect(pane(page)).toContainText('已設定');
    if (mobile) {
      await page.getByRole('button', { name: '返回設定' }).click();
      const configuredRow = mobileList(page).getByRole('button', { name: '幣安，已設定', exact: true });
      await expect(configuredRow).toBeFocused();
      await configuredRow.click();
    }
    await pane(page).getByLabel('API Key', { exact: true }).fill('EXAMPLE_NEW_KEY');
    await pane(page).getByLabel('Secret Key', { exact: true }).fill('EXAMPLE_NEW_SECRET');
    await pane(page).getByRole('button', { name: '儲存', exact: true }).click();
    await expect.poll(() => writes.length).toBe(2);
    expect(writes[1]!.body).toEqual({ apiKey: 'EXAMPLE_NEW_KEY', secretKey: 'EXAMPLE_NEW_SECRET' });
    expect(api.requests.some((request) => /\/api\/binance\/(plan|apply)/.test(request))).toBe(false);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
    expect(await page.locator('#main').evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);

    // 離開設定再回來：重新問一次，已設定
    if (mobile) {
      await page.getByRole('button', { name: '返回設定' }).click();
      await page.getByRole('button', { name: '離開設定' }).click();
      await expect(mobileGear(page)).toBeFocused();
      await mobileGear(page).click();
      await expect(mobileList(page).getByRole('button', { name: '幣安，已設定', exact: true })).toBeVisible();
    } else {
      await page.getByRole('navigation', { name: '主導覽' }).getByRole('button', { name: '總覽' }).click();
      await expect(settingsMain(page)).toHaveCount(0);
      await gear(page).click();
      await goTo(page, '幣安');
      await expect(pane(page)).toContainText('已設定');
    }
  });
}

test.describe('桌機', () => {
  test('帳號選單的設定：整頁（不是對話框），群組都不標、帳號鈕也不一直亮著；左分類右內容；點群組回到頁面', async ({ page }) => {
    await start(page, DESKTOP);
    await gear(page).click();
    await expect(settingsMain(page)).toBeVisible();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(settingsMain(page).getByRole('heading', { level: 1 })).toHaveText('設定');
    await expect(account(page)).not.toHaveClass(/is-active/);
    await expect(page.getByRole('navigation', { name: '主導覽' }).getByRole('button', { name: '總覽' })).not.toHaveAttribute(
      'aria-current',
    );
    await expect(sectionNav(page).getByRole('button')).toHaveText([
      '外觀', '券商連線', '集保', '幣安', '手續費', '雲端同步', '更新', '資料匯出',
    ]);
    await expect(sectionNav(page).getByRole('button', { name: '外觀' })).toHaveAttribute('aria-current', 'page');
    await expect(pane(page).getByRole('heading', { level: 2 })).toHaveText('外觀');
    await expect(pane(page).getByRole('heading', { level: 3 })).toHaveText(['帳號', '顏色', '表格', '隱私']);
    // 沒有「完成」：設定一按就生效
    await expect(page.getByRole('button', { name: '完成' })).toHaveCount(0);
    // 平鋪的列，不是外框卡片
    await expect(pane(page).locator('.stp-row').first()).toHaveCSS('border-top-width', '0px');
    await expect(pane(page).locator('.stp-row').first()).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
    expect(await settingsMain(page).ariaSnapshot()).not.toMatch(unnamed);

    await page.getByRole('navigation', { name: '主導覽' }).getByRole('button', { name: '總覽' }).click();
    await expect(settingsMain(page)).toHaveCount(0);
    await expect(page.getByRole('main', { name: '總覽內容' })).toBeVisible();
    await expect(account(page)).not.toHaveClass(/is-active/);
    expect(writes).toEqual([]);
  });

  test('顯示名稱與頭貼跟後端同步：開起來用後端那份；改名稱停手後推一次 PUT /api/profile', async ({ page }) => {
    const PNG =
      'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';
    await start(page, DESKTOP, {
      data: { ...designData, profile: { displayName: '小明', avatar: PNG, updatedAt: '2026-09-21T08:00:00Z' } },
      overrides: {
        'PUT /api/profile': async (route) => {
          const body = bodyOf(route);
          writes.push({ key: keyOf(route), body });
          await fulfillJson(route, { displayName: '小明', avatar: PNG, ...body, updatedAt: '2026-09-22T08:00:00Z' });
        },
      },
    });
    await expect(account(page)).toHaveAccessibleName('小明，帳號選單');
    await expect(account(page).locator('.sb-avatar img')).toHaveAttribute('src', PNG);

    await gear(page).click();
    const name = pane(page).getByRole('textbox', { name: '顯示名稱' });
    await expect(name).toHaveValue('小明');
    await name.fill('家裡的帳本');
    await expect(account(page)).toHaveAccessibleName('家裡的帳本，帳號選單');
    await expect.poll(() => writes.length).toBe(1);
    expect(writes).toEqual([{ key: 'PUT /api/profile', body: { displayName: '家裡的帳本' } }]);
  });

  test('主題色系：換色立即套用；重新整理之後還是那一色', async ({ page }) => {
    await start(page, DESKTOP);
    await gear(page).click();
    const swatches = pane(page).getByRole('group', { name: '主題色系' });
    await expect(swatches.getByRole('button')).toHaveCount(6);
    await expect(swatches.getByRole('button', { name: '晴藍' })).toHaveAttribute('aria-pressed', 'true');
    await swatches.getByRole('button', { name: '杏桃' }).click();
    await expect(swatches.getByRole('button', { name: '杏桃' })).toHaveAttribute('aria-pressed', 'true');
    await expect(swatches.getByRole('button', { name: '杏桃' })).toHaveCSS(
      'box-shadow',
      'rgb(255, 255, 255) 0px 0px 0px 2px, rgb(187, 84, 33) 0px 0px 0px 4px',
    );
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'amber');
    expect(await rootVar(page, '--accent')).toBe('#bb5421');

    await page.reload({ waitUntil: 'networkidle' });
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'amber');
    await gear(page).click();
    await expect(pane(page).getByRole('group', { name: '主題色系' }).getByRole('button', { name: '杏桃' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
  });

  test('漲跌色：綠漲紅跌 → --up 變綠，重新整理後還在', async ({ page }) => {
    await start(page, DESKTOP);
    await gear(page).click();
    const trend = pane(page).getByRole('radiogroup', { name: '漲跌色' });
    await expect(trend.getByRole('radio')).toHaveText(['紅漲綠跌台股慣例', '綠漲紅跌國際慣例']);
    expect(await rootVar(page, '--up')).toBe('#cc3c1d');
    await trend.getByRole('radio', { name: /綠漲紅跌/ }).click();
    await expect(trend.getByRole('radio', { name: /綠漲紅跌/ })).toHaveAttribute('aria-checked', 'true');
    await expect(page.locator('html')).toHaveAttribute('data-trend', 'green-up');
    expect(await rootVar(page, '--up')).toBe('#147d50');
    await page.reload({ waitUntil: 'networkidle' });
    expect(await rootVar(page, '--up')).toBe('#147d50');
  });

  test('表格密度：寬鬆 → <html data-density> 與 --rpy 13px，回到總覽持股表的列真的變高；重新整理後還在', async ({ page }) => {
    await start(page, DESKTOP);
    await expect(page.locator('.ht-row').first()).toHaveCSS('padding-top', '9px');
    await gear(page).click();
    const density = pane(page).getByRole('radiogroup', { name: '表格密度' });
    await expect(density.getByRole('radio', { name: '標準' })).toHaveAttribute('aria-checked', 'true');
    await density.getByRole('radio', { name: '寬鬆' }).click();
    await expect(page.locator('html')).toHaveAttribute('data-density', 'comfortable');
    expect(await rootVar(page, '--rpy')).toBe('13px');
    await page.getByRole('navigation', { name: '主導覽' }).getByRole('button', { name: '總覽' }).click();
    await expect(page.locator('.ht-row').first()).toHaveCSS('padding-top', '13px');
    await gear(page).click();
    await pane(page).getByRole('radiogroup', { name: '表格密度' }).getByRole('radio', { name: '緊密' }).click();
    expect(await rootVar(page, '--rpy')).toBe('5px');
    await page.reload({ waitUntil: 'networkidle' });
    await expect(page.locator('html')).toHaveAttribute('data-density', 'compact');
    await expect(page.locator('.ht-row').first()).toHaveCSS('padding-top', '5px');
  });

  test('更新：改 15 分鐘 → POST seconds 900，強制重抓；瀏覽器殼沒有開機自動啟動', async ({ page }) => {
    await start(page, DESKTOP);
    await gear(page).click();
    await goTo(page, '更新');
    await expect(sectionNav(page).getByRole('button', { name: '更新' })).toBeFocused();
    await expect(pane(page).getByRole('heading', { level: 2 })).toHaveText('更新與背景');
    const seg = pane(page).getByRole('radiogroup', { name: '自動更新間隔' });
    await expect(seg.getByRole('radio', { name: '30 分鐘' })).toHaveAttribute('aria-checked', 'true');
    await seg.getByRole('radio', { name: '15 分鐘' }).click();
    await expect(pane(page).getByRole('status')).toHaveText('自動更新間隔已改為每 15 分鐘');
    expect(writes).toEqual([{ key: 'POST /api/settings/refresh', body: { seconds: 900 } }]);
    // 改完會強制重抓一次（onChanged → /api/refresh）
    await expect.poll(() => api.requests.filter((r) => r.startsWith('POST /api/refresh')).length).toBeGreaterThan(0);
    await expect(seg.getByRole('radio', { name: '15 分鐘' })).toHaveAttribute('aria-checked', 'true');
    await expect(pane(page).getByRole('switch')).toHaveCount(0);
    expect(await pane(page).ariaSnapshot()).not.toMatch(unnamed);
    // 換分類：上一類的訊息不帶過去
    await goTo(page, '外觀');
    await expect(pane(page).getByRole('status')).toHaveCount(0);
  });

  test('券商連線反映狀態：富邦已登入 → 分頁綠燈；永豐沒裝 SDK', async ({ page }) => {
    const data = structuredClone(designData);
    data.status!.providers.fubon = { ...data.status!.providers.fubon, logged_in: true, message: '登入成功' };
    data.status!.providers.sinopac = { ...data.status!.providers.sinopac, logged_in: false, sdk_installed: false };
    await start(page, DESKTOP, { data });
    await gear(page).click();
    await goTo(page, '券商連線');
    await expect(pane(page).getByRole('tab', { name: /富邦新一代/ }).locator('.st-dot')).toHaveClass(/is-live/);
    await expect(pane(page).getByRole('tab', { name: /富邦新一代/ }).locator('.st-dot')).toHaveCSS(
      'background-color',
      'rgb(31, 157, 104)',
    );
    await expect(pane(page).getByRole('tab', { name: /永豐金 Shioaji/ }).locator('.st-dot')).not.toHaveClass(/is-live/);
    await expect(pane(page).getByRole('tabpanel').locator('.st-row--kv', { hasText: '套件安裝狀態' })).toContainText('未安裝');
  });

  test('券商連線：行情來源與登入送出的內容、登出', async ({ page }) => {
    await start(page, DESKTOP);
    await gear(page).click();
    await goTo(page, '券商連線');
    const conn = pane(page);
    await expect(conn.getByRole('tab', { name: /永豐金 Shioaji/ })).toHaveAttribute('aria-selected', 'true');
    await expect(conn.getByText('9A95-0000123')).toBeVisible();

    await conn.getByRole('radiogroup', { name: '行情來源' }).getByRole('radio', { name: '只用永豐' }).click();
    await expect(conn.getByRole('radio', { name: '只用永豐' })).toHaveAttribute('aria-checked', 'true');
    await expect(conn.getByText('只向永豐 Shioaji 取價')).toBeVisible();

    await conn.getByLabel('API Key').fill('KEY-123');
    await conn.getByLabel('Secret Key').fill('SECRET-456');
    await conn.getByRole('checkbox', { name: '將這些設定寫回 config.ini' }).uncheck();
    await conn.getByRole('button', { name: '登入 / 重新連線' }).click();
    await expect(conn.getByRole('status')).toHaveText('登入成功（測試）');
    await expect(conn.getByLabel('Secret Key')).toHaveValue('');

    // 富邦分頁的登入送富邦的欄位
    await conn.getByRole('tab', { name: /富邦新一代/ }).click();
    await conn.getByLabel('身分證字號 / 登入 ID').fill('A000000000');
    await conn.getByLabel('憑證密碼').fill('test-pass');
    await conn.getByRole('button', { name: '登入 / 重新連線' }).click();
    await expect(conn.getByRole('status')).toHaveText('登入成功（測試）');
    expect(await conn.ariaSnapshot()).not.toMatch(unnamed);

    // 永豐已登入 → 登出可以按
    await conn.getByRole('tab', { name: /永豐金 Shioaji/ }).click();
    await conn.getByRole('button', { name: '登出' }).click();
    await expect(conn.getByRole('status')).toHaveText('已登出');

    expect(writes).toEqual([
      { key: 'POST /api/provider', body: { provider: 'sinopac' } },
      {
        key: 'POST /api/providers/sinopac/login',
        body: { apiKey: 'KEY-123', secretKey: 'SECRET-456', save: false },
      },
      {
        key: 'POST /api/providers/fubon/login',
        body: { accountId: 'A000000000', certPath: '', certPassword: 'test-pass', save: false },
      },
      { key: 'POST /api/providers/sinopac/logout', body: {} },
    ]);
  });

  test('券商連線：登入還在跑的時候，「登出」看得出來是停用的，而且按了不會送出', async ({ page }) => {
    let release = () => {};
    const gate = new Promise<void>((r) => {
      release = r;
    });
    await start(page, DESKTOP, {
      overrides: {
        'POST /api/providers/:name/login': async (route: Route) => {
          writes.push({ key: 'POST /api/providers/sinopac/login', body: {} });
          await gate;
          await fulfillJson(route, { ok: true, message: '登入成功（測試）' });
        },
      },
    });
    await gear(page).click();
    await goTo(page, '券商連線');
    const conn = pane(page);
    const logout = conn.getByRole('button', { name: '登出' });
    // 永豐在設計稿資料裡是已登入的：一開始按得下去
    await expect(logout).not.toHaveAttribute('aria-disabled', 'true');

    await conn.getByRole('button', { name: '登入 / 重新連線' }).click();
    await expect(conn.getByRole('button', { name: '連線中…' })).toBeVisible();
    await expect(logout).toHaveAttribute('aria-disabled', 'true');
    // 看得出來是停用的（不是只有 aria）
    expect(await logout.evaluate((el) => Number(getComputedStyle(el).opacity))).toBeLessThan(1);
    await logout.click({ force: true });
    await page.waitForTimeout(300);
    expect(writes.filter((w) => w.key.endsWith('/logout'))).toEqual([]);

    release();
    await expect(conn.getByRole('status')).toHaveText('登入成功（測試）');
    await expect(logout).not.toHaveAttribute('aria-disabled', 'true');
    await logout.click();
    await expect(conn.getByRole('status')).toHaveText('已登出');
    expect(writes.filter((w) => w.key.endsWith('/logout')).length).toBe(1);
  });

  test('雲端同步與資料匯出：各自一類；匯出頁左邊選資料與隱私，右邊的檔案卡預覽真的內容、跟著隱私開關變', async ({ page }) => {
    await start(page, DESKTOP);
    await gear(page).click();
    await goTo(page, '雲端同步');
    const cloud = pane(page);
    // 還沒啟用：空狀態講清楚怎麼開
    await expect(cloud.getByText('雲端同步尚未啟用')).toBeVisible();
    // JSX 會把「文字 ↵ <code>」之間的換行吃掉 —— 沒有 {' '} 就會黏成「段設定這三項」前少一格
    await expect(cloud.locator('.stp-empty-body')).toContainText('[cloud] 段設定這三項');
    await expect(cloud.locator('.stp-codes code')).toHaveText(['enabled', 'base_url', 'agent_token']);

    await goTo(page, '資料匯出');
    const exp = pane(page);
    await expect(exp.getByRole('heading', { level: 2 })).toHaveText('資料匯出');
    await expect(exp.getByRole('button', { name: '匯出 CSV' })).toBeEnabled();
    expect(await exp.ariaSnapshot()).not.toMatch(unnamed);
    // 兩組選項仍是 fieldset／legend（一組 checkbox 的語意），每類一張磚寫著數量
    await expect(exp.getByRole('group', { name: /^選擇資料/ })).toBeVisible();
    await expect(exp.getByRole('group', { name: /^隱私處理/ })).toBeVisible();
    await expect(exp.getByRole('checkbox', { name: /持股/ }).first()).toBeChecked();
    await expect(exp.locator('.xp-tile', { hasText: '持股' }).first().locator('.xp-tile-n')).toHaveText('7檔');
    await expect(exp.getByRole('checkbox', { name: /匿名金融機構/ })).toBeVisible();

    // 檔案卡：檔名、壓縮檔裡的檔案與列數、實際內容的前幾列
    const file = exp.getByRole('region', { name: '匯出內容預覽' });
    await expect(file.locator('.xp-file-name')).toHaveText(/^mywallet-data-export-\d{4}-\d{2}-\d{2}\.zip$/);
    // 每個檔都寫中文名稱（「持股 holdings.csv」）與列數
    await expect(file.getByRole('button', { name: /^持股\s*holdings\.csv/ })).toContainText('7 列');
    const peek = file.getByRole('table', { name: /holdings\.csv/ });
    await expect(peek.getByRole('cell').first()).toHaveText('2330');
    // 開「隱藏持股名稱與代碼」：預覽當場換成代稱，不用匯出才知道
    await exp.getByRole('checkbox', { name: /隱藏持股名稱/ }).check();
    await expect(peek.getByRole('cell').first()).toHaveText('持股 1');
    await expect(file.locator('.xp-chip', { hasText: '持股代稱' })).toBeVisible();
    // 換 JSON：檔名與按鈕跟著換
    await file.getByRole('radio', { name: 'JSON' }).click();
    await expect(file.locator('.xp-file-name')).toHaveText(/\.json$/);
    await expect(file.getByRole('button', { name: '匯出 JSON' })).toBeVisible();
  });

  test('資料匯出：CSV 打包成 zip 存到「下載」，畫面講出完整路徑', async ({ page }) => {
    const saved: { fileName: string; bytes: number[] }[] = [];
    await start(page, DESKTOP, {
      overrides: {
        'POST /api/export/save': async (route: Route) => {
          const body = bodyOf(route) as { fileName: string; contentBase64: string };
          saved.push({ fileName: body.fileName, bytes: [...Buffer.from(body.contentBase64, 'base64').subarray(0, 4)] });
          await fulfillJson(route, {
            path: `C:\\Users\\me\\Downloads\\${body.fileName}`,
            fileName: body.fileName,
            directory: 'C:\\Users\\me\\Downloads',
          });
        },
      },
    });
    await gear(page).click();
    await goTo(page, '資料匯出');
    const exp = pane(page);
    await exp.getByRole('button', { name: '匯出 CSV' }).click();
    await expect(exp.getByRole('status')).toContainText('Downloads');
    await expect(exp.getByRole('button', { name: '在檔案總管中顯示' })).toBeVisible();
    expect(saved).toHaveLength(1);
    expect(saved[0].fileName).toMatch(/^mywallet-data-export-\d{4}-\d{2}-\d{2}\.zip$/);
    expect(saved[0].bytes).toEqual([0x50, 0x4b, 0x03, 0x04]); // zip 的檔頭 "PK\x03\x04"
  });

  /**
   * `/api/status` 讀不到（後端還在起、或 config.ini 壞了）時，設定不該整個癱掉：
   * 間隔先照 snapshot 顯示，照樣改得動（改的是另一個端點）。
   */
  test('status 讀不到：紅字說出來，間隔照 snapshot 顯示且改得動', async ({ page }) => {
    await start(page, DESKTOP, {
      overrides: { 'GET /api/status': (route: Route) => route.fulfill({ status: 500, body: 'boom' }) },
      ignoreConsole: [/status of 500/],
    });
    await gear(page).click();
    await expect(pane(page).getByRole('alert')).toBeVisible();

    await goTo(page, '更新');
    const seg = pane(page).getByRole('radiogroup', { name: '自動更新間隔' });
    await expect(seg).not.toHaveAttribute('aria-disabled', 'true');
    await expect(seg.getByRole('radio', { name: '30 分鐘' })).toHaveAttribute('aria-checked', 'true');
    await seg.getByRole('radio', { name: '1 小時' }).click();
    expect(writes).toEqual([{ key: 'POST /api/settings/refresh', body: { seconds: 3600 } }]);
    await expect(seg.getByRole('radio', { name: '1 小時' })).toHaveAttribute('aria-checked', 'true');
  });

  test('config.ini 手寫的間隔（20 分鐘）：多一顆選項並且選著它', async ({ page }) => {
    const data = structuredClone(designData);
    data.status!.settings.refreshSeconds = 1200;
    data.snapshot.refreshSeconds = 1200;
    await start(page, DESKTOP, { data });
    await gear(page).click();
    await goTo(page, '更新');
    const seg = pane(page).getByRole('radiogroup', { name: '自動更新間隔' });
    await expect(seg.getByRole('radio')).toHaveText(['15 分鐘', '20 分鐘', '30 分鐘', '1 小時']);
    await expect(seg.getByRole('radio', { name: '20 分鐘' })).toHaveAttribute('aria-checked', 'true');
  });

  /**
   * 寫入失敗要講出來：登入回 `ok:false` 與間隔端點 500。間隔失敗後那排要退回原本的值，
   * 不能停在按下去的那一顆（畫面說 15 分鐘、後端還是 30 分鐘）。
   */
  test('寫入失敗：登入訊息是紅字 alert；間隔改不成會退回原本的值', async ({ page }) => {
    await start(page, DESKTOP, {
      overrides: {
        'POST /api/providers/:name/login': async (route: Route) => {
          writes.push({ key: keyOf(route), body: bodyOf(route) });
          await fulfillJson(route, { ok: false, message: '憑證密碼錯誤' });
        },
        'POST /api/settings/refresh': (route: Route) =>
          route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ detail: '寫不進 config.ini' }) }),
      },
      ignoreConsole: [/status of 500/],
    });
    await gear(page).click();
    await goTo(page, '券商連線');
    await pane(page).getByRole('button', { name: '登入 / 重新連線' }).click();
    await expect(pane(page).getByRole('alert')).toHaveText('憑證密碼錯誤');
    // 欄位留空 = 沿用 config.ini 裡已存的金鑰：那兩欄根本不送出去（不是送空字串）
    expect(writes).toEqual([{ key: 'POST /api/providers/sinopac/login', body: { save: true } }]);

    await goTo(page, '更新');
    await pane(page).getByRole('radio', { name: '15 分鐘' }).click();
    await expect(pane(page).getByRole('alert')).toBeVisible();
    await expect(pane(page).getByRole('radio', { name: '30 分鐘' })).toHaveAttribute('aria-checked', 'true');
  });

  /**
   * 視窗矮到內容要捲動時：登入鈕在內容最下面，訊息在最上面 —— 捲到底按「登入」
   * 之後訊息必須自己捲進畫面，不然看起來像沒反應。
   */
  test('矮視窗：捲到底登入，結果訊息會捲進畫面；分類清單黏在上面', async ({ page }) => {
    await start(page, { width: 1440, height: 620 });
    await gear(page).click();
    await goTo(page, '券商連線');
    await pane(page).getByRole('tab', { name: /富邦新一代/ }).click();
    await settingsMain(page).evaluate((el) => el.scrollTo(0, el.scrollHeight));
    await expect(sectionNav(page)).toBeInViewport();
    await pane(page).getByRole('button', { name: '登入 / 重新連線' }).click();
    const notice = pane(page).getByRole('status');
    await expect(notice).toHaveText('登入成功（測試）');
    await expect(notice).toBeInViewport();
  });

  test('桌面版殼（Tauri）：開機時自動啟動是一顆開關，按了呼叫 set_autostart', async ({ page }) => {
    await page.addInitScript(() => {
      const w = window as unknown as {
        __TAURI_INTERNALS__: unknown;
        __invokes: { cmd: string; args: unknown }[];
      };
      let enabled = false;
      w.__invokes = [];
      w.__TAURI_INTERNALS__ = {
        invoke: async (cmd: string, args: { enabled?: boolean }) => {
          w.__invokes.push({ cmd, args });
          if (cmd === 'backend_base_url') return 'http://127.0.0.1:8756';
          if (cmd === 'app_mode') return 'local';
          if (cmd === 'autostart_enabled') return enabled;
          if (cmd === 'set_autostart') {
            enabled = Boolean(args.enabled);
            return enabled;
          }
          throw new Error(`unknown command ${cmd}`);
        },
      };
    });
    await start(page, DESKTOP);
    await gear(page).click();
    await goTo(page, '更新');
    const sw = pane(page).getByRole('switch', { name: '開機時自動啟動' });
    await expect(sw).toHaveAttribute('aria-checked', 'false');
    await sw.click();
    await expect(sw).toHaveAttribute('aria-checked', 'true');
    await expect(pane(page).getByRole('status')).toHaveText('已設定開機時自動啟動');
    const calls = await page.evaluate(() => (window as unknown as { __invokes: { cmd: string }[] }).__invokes);
    expect(calls.filter((c) => c.cmd === 'set_autostart')).toEqual([{ cmd: 'set_autostart', args: { enabled: true } }]);
  });

  test('永豐 SDK 卡住：橫幅講清楚、不自動重啟；按了才重啟本機服務', async ({ page }) => {
    await page.addInitScript(() => {
      const w = window as unknown as { __TAURI_INTERNALS__: unknown; __invokes: string[] };
      w.__invokes = [];
      w.__TAURI_INTERNALS__ = {
        invoke: async (cmd: string) => {
          w.__invokes.push(cmd);
          if (cmd === 'backend_base_url') return 'http://127.0.0.1:8756';
          if (cmd === 'app_mode') return 'local';
          if (cmd === 'backend_token') return 'old-token';
          if (cmd === 'autostart_enabled') return false;
          if (cmd === 'restart_broker_backend') return 'new-token';
          throw new Error(`unknown command ${cmd}`);
        },
      };
    });
    const data = structuredClone(designData);
    const sinopac = data.snapshot.connection.providers.sinopac!;
    data.snapshot.connection.providers.sinopac = { ...sinopac, logged_in: false, restartRequired: true };
    await start(page, DESKTOP, { data, overrides: { 'GET /api/health': (route) => fulfillJson(route, { ok: true }) } });
    const banner = page.locator('.banner', { hasText: '永豐 SDK 連線卡住' });
    await expect(banner).toContainText('會中斷正在進行的銀行查詢');
    const invokes = () => page.evaluate(() => (window as unknown as { __invokes: string[] }).__invokes);
    // 重啟會中斷進行中的事：不能自己做
    await page.waitForTimeout(500);
    expect(await invokes()).not.toContain('restart_broker_backend');
    await banner.getByRole('button', { name: '重啟本機服務' }).click();
    await expect.poll(async () => (await invokes()).filter((c) => c === 'restart_broker_backend').length).toBe(1);
  });

  test('「尚未連上行情」橫幅的前往設定：設定頁直接停在券商連線', async ({ page }) => {
    const data = structuredClone(designData);
    data.snapshot.connection = { ...data.snapshot.connection, activeProvider: null, logged_in: false, message: '尚未登入' };
    await start(page, DESKTOP, { data });
    await page.getByRole('button', { name: '前往設定' }).click();
    await expect(settingsMain(page)).toBeVisible();
    await expect(sectionNav(page).getByRole('button', { name: '券商連線' })).toHaveAttribute('aria-current', 'page');
    await expect(pane(page).getByRole('heading', { level: 2 })).toHaveText('券商連線');
    await expect(pane(page).getByRole('radiogroup', { name: '行情來源' })).toBeVisible();
  });

  test('瀏覽器版（遠端）：只有外觀、手續費（唯讀）、資料匯出，也不問 /api/status', async ({ page }) => {
    const data = structuredClone(designData);
    data.snapshot.capabilities = { brokerActions: false, edit: true, remoteSync: false };
    await start(page, DESKTOP, { data });
    // 殼層在 snapshot 回來之前（還不知道是遠端）會問雲端紅點 —— 那不是設定的事，
    // 而且 dev 的 StrictMode 會跑兩次 effect。等它不再增加了再記數。
    const statusCalls = () => api.requests.filter((r) => r.startsWith('GET /api/status')).length;
    const before = await settled(statusCalls);
    await gear(page).click();
    await expect(sectionNav(page).getByRole('button')).toHaveText(['外觀', '手續費', '資料匯出']);
    await expect(pane(page).getByRole('heading', { level: 3 })).toHaveText(['帳號', '顏色', '表格', '隱私']);
    await goTo(page, '手續費');
    await expect(pane(page).getByRole('radiogroup', { name: '券商' }).getByRole('radio')).toHaveText([
      '國泰', '永豐', '富邦', '其他券商',
    ]);
    await expect(pane(page).getByLabel('手續費折扣（折）')).toHaveAttribute('readonly', '');
    await expect(pane(page).getByRole('button', { name: '儲存' })).toHaveCount(0);
    await goTo(page, '資料匯出');
    await expect(pane(page).getByRole('button', { name: '匯出 CSV' })).toBeVisible();
    expect(await settled(statusCalls)).toBe(before);
  });
});

test.describe('手機', () => {
  test('齒輪開設定整頁：分類清單（短狀態）→ 點進去 → ‹ 返回清單 → ‹ 離開、焦點回到齒輪', async ({ page }) => {
    await start(page, MOBILE);
    await mobileGear(page).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('設定');
    // 設定頁沒有底部 tab bar（返回鈕就是出口）
    await expect(page.locator('.mx-tabbar')).toHaveCount(0);
    const list = mobileList(page);
    await expect(list.locator('.mx-set-tx .n')).toHaveText([
      '外觀', '券商連線', '集保', '幣安', '雲端同步', '手續費', '更新', '資料匯出',
    ]);
    await expect(list.locator('.mx-set-tx .s')).toHaveText([
      '跟隨系統、晴藍', '永豐 已連線、富邦 未連線', '未連線', '尚未設定', '未啟用', '2.8 折 · 低收 20 元', '每 30 分鐘', 'CSV 或 JSON 檔',
    ]);
    expect(await page.locator('#main').ariaSnapshot()).not.toMatch(unnamed);

    await list.getByRole('button', { name: /^外觀/ }).click();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('外觀');
    await expect(page.getByRole('button', { name: '返回設定' })).toBeFocused();
    await expect(pane(page).getByRole('group', { name: '主題色系' }).getByRole('button')).toHaveCount(6);
    await expect(pane(page).getByRole('radiogroup', { name: '漲跌色' })).toBeVisible();
    await expect(pane(page).getByRole('radiogroup', { name: '表格密度' })).toHaveCount(0);
    // 兩張漲跌色卡撐滿內容寬（頁面左右各 16px）
    const seg = await pane(page).getByRole('radiogroup', { name: '漲跌色' }).boundingBox();
    expect(seg!.width).toBe(MOBILE.width - 32);
    // 選主題：縮圖標成選中，整頁換色
    await pane(page).getByRole('button', { name: '櫻花粉' }).click();
    await expect(pane(page).getByRole('button', { name: '櫻花粉' })).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'rose');
    expect(await page.locator('#main').evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);

    await page.getByRole('button', { name: '返回設定' }).click();
    await expect(list.getByRole('button', { name: /^外觀/ })).toBeFocused();
    await list.getByRole('button', { name: /^券商連線/ }).click();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('券商連線');
    await expect(pane(page).getByRole('button', { name: '登入 / 重新連線' })).toBeVisible();
    await page.getByRole('button', { name: '返回設定' }).click();
    await page.getByRole('button', { name: '離開設定' }).click();
    await expect(page.locator('.mx-tabbar')).toBeVisible();
    await expect(mobileGear(page)).toBeFocused();
  });

  test('資料匯出：預覽跟著隱私開關變、可以換檔案看；存好的訊息跟匯出鈕一起在畫面內', async ({ page }) => {
    await start(page, MOBILE, {
      overrides: {
        'POST /api/export/save': async (route: Route) => {
          const body = bodyOf(route) as { fileName: string };
          await fulfillJson(route, { path: `C:\\Users\\me\\Downloads\\${body.fileName}`, fileName: body.fileName, directory: 'C:\\Users\\me\\Downloads' });
        },
      },
    });
    await mobileGear(page).click();
    await mobileList(page).getByRole('button', { name: /^資料匯出/ }).click();
    const exp = pane(page);
    await expect(exp.getByRole('checkbox', { name: '持股（7 檔）' })).toBeChecked();
    const holdings = exp.getByRole('table', { name: /holdings\.csv/ });
    await expect(holdings.getByRole('cell').first()).toHaveText('2330');
    await exp.getByRole('checkbox', { name: /隱藏持股名稱/ }).check();
    await expect(holdings.getByRole('cell').first()).toHaveText('持股 1');
    await exp.getByRole('button', { name: /^預覽的檔案/ }).click();
    await page.getByRole('menuitemradio', { name: /^負債/ }).click();
    await expect(exp.getByRole('table', { name: /liabilities\.csv/ })).toBeVisible();

    await page.locator('#main').evaluate((el) => el.scrollTo(0, 0));
    await exp.getByRole('button', { name: '匯出 CSV' }).click();
    const saved = exp.getByRole('status');
    await expect(saved).toContainText('Downloads');
    await expect(saved).toBeInViewport();
    // 剛按的鈕留著焦點；訊息一行就好，不擋住還想再改的選項
    await expect(exp.getByRole('button', { name: '匯出 CSV' })).toBeFocused();
    expect((await exp.locator('.mx-xp-bar').boundingBox())!.height).toBeLessThanOrEqual(170);
  });

  test('按住時看得到回饋；返回首頁時剛剛那一列留在原本的位置', async ({ page }) => {
    await start(page, { width: 390, height: 640 });
    await mobileGear(page).click();
    const main = page.locator('#main');
    const row = mobileList(page).getByRole('button', { name: /^雲端同步/ });
    const bg = () => row.evaluate((el) => getComputedStyle(el).backgroundColor);
    const idle = await bg();
    const box = (await row.boundingBox())!;
    await page.mouse.move(box.x + 60, box.y + 30);
    await page.mouse.down();
    await expect.poll(bg).not.toBe(idle);
    await page.mouse.move(box.x + 60, 2);
    await page.mouse.up();

    await main.evaluate((el) => el.scrollTo(0, el.scrollHeight));
    const fees = mobileList(page).getByRole('button', { name: /^手續費/ });
    const before = (await fees.boundingBox())!.y;
    await fees.click();
    expect(await main.evaluate((el) => el.scrollTop)).toBe(0);
    await page.getByRole('button', { name: '返回設定' }).click();
    await expect(fees).toBeFocused();
    expect(Math.abs((await fees.boundingBox())!.y - before)).toBeLessThanOrEqual(1);
  });

  test('操作結果放在底部、不推動內容：改間隔之後分段鈕還在手指底下', async ({ page }) => {
    await start(page, MOBILE);
    await mobileGear(page).click();
    await mobileList(page).getByRole('button', { name: /^更新/ }).click();
    const quarter = pane(page).getByRole('radio', { name: '15 分鐘' });
    const before = (await quarter.boundingBox())!.y;
    await quarter.click();
    const said = pane(page).getByRole('status');
    await expect(said).toContainText('自動更新間隔已改為每');
    await expect(said).toBeInViewport();
    expect((await quarter.boundingBox())!.y).toBe(before);
    // 成功的訊息自己收掉
    await expect(said).toHaveCount(0, { timeout: 10_000 });
  });

  test('手續費：點整列都會跳到數字；填錯時帶回那一格；沒存的修改換券商、返回都還在', async ({ page }) => {
    const data = structuredClone(designData);
    const one = { twDiscount: 0.28, twMinFee: 20, usRate: 0.0008, usEtfFee: 3, usMinFee: 0, ukRate: 0.0015, ukMinFee: 0, twDcaFee: null, usDcaRate: null, usDcaFee: null };
    data.snapshot.fees = { ...data.snapshot.fees, default: one, brokers: { cathay: one, sinopac: one, fubon: one } } as typeof data.snapshot.fees;
    await start(page, MOBILE, { data });
    await mobileGear(page).click();
    const open = () => mobileList(page).getByRole('button', { name: /^手續費/ }).click();
    await open();
    const body = pane(page);
    const discount = body.getByLabel('手續費折扣（折）');
    const row = (await body.locator('.fm-field').filter({ has: page.getByLabel('手續費折扣（折）') }).boundingBox())!;
    // 名稱與數字中間的空白
    await page.mouse.click(row.x + row.width * 0.6, row.y + row.height / 2);
    await expect(discount).toBeFocused();

    await discount.fill('99');
    await page.locator('#main').evaluate((el) => el.scrollTo(0, el.scrollHeight));
    await body.getByRole('button', { name: '儲存' }).click();
    await expect(body.getByText('有 1 個欄位要修正')).toBeInViewport();
    await expect(discount).toBeFocused();
    await expect(discount).toBeInViewport();

    await discount.fill('3.3');
    await body.getByRole('radio', { name: /^國泰/ }).click();
    await expect(discount).not.toHaveValue('3.3');
    const other = body.getByRole('radio', { name: /^其他券商/ });
    await expect(other).toHaveAccessibleName(/未儲存/);
    await other.click();
    await expect(discount).toHaveValue('3.3');
    await page.getByRole('button', { name: '返回設定' }).click();
    await open();
    await expect(discount).toHaveValue('3.3');
  });

  test('裁切頭貼：往下拖是移動照片，不會把面板拖走；移除後焦點在「復原」', async ({ page }) => {
    await start(page, MOBILE);
    await mobileGear(page).click();
    await page.getByRole('button', { name: /編輯名稱與頭貼/ }).click();
    const png = Buffer.from(await page.evaluate(() => {
      const c = document.createElement('canvas');
      c.width = 400;
      c.height = 1200;
      c.getContext('2d')!.fillRect(0, 0, 400, 1200);
      return c.toDataURL('image/png').split(',')[1]!;
    }), 'base64');
    const picked = page.waitForEvent('filechooser');
    await page.getByRole('button', { name: '選擇圖片' }).click();
    await (await picked).setFiles({ name: 'a.png', mimeType: 'image/png', buffer: png });
    const dialog = page.getByRole('dialog', { name: '調整頭貼' });
    const photo = dialog.locator('.av-crop-view img');
    await expect(photo).toBeVisible();
    await page.waitForTimeout(700);
    const at = async () => ({ sheet: (await dialog.boundingBox())!.y, photo: (await photo.boundingBox())!.y });
    const before = await at();
    const view = (await dialog.locator('.av-crop-view').boundingBox())!;
    const [x, y] = [view.x + view.width / 2, view.y + 60];
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x, y + 150, { steps: 8 });
    const during = await at();
    expect(during.sheet).toBe(before.sheet);
    expect(Math.round(during.photo - before.photo)).toBe(150);
    await page.mouse.up();
    await expect(dialog).toBeVisible();
    await dialog.getByRole('button', { name: '使用這張' }).click();
    await page.getByRole('button', { name: '移除' }).click();
    await expect(page.getByRole('button', { name: '復原剛移除的頭貼' })).toBeFocused();
  });
});
