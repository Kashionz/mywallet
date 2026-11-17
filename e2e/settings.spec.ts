/**
 * 設定 Modal：設計稿的主畫面（主題色系／漲跌色／表格密度／行情與帳務／費率）、
 * 鑽入的舊設定（券商連線、更新與背景、雲端同步、資料匯出）、瀏覽器版的收斂、
 * 關閉方式與焦點回到開啟鈕。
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

const gear = (page: Page) => page.getByRole('navigation', { name: '主導覽' }).getByRole('button', { name: '設定' });
const settingsDialog = (page: Page, name = '設定') => page.getByRole('dialog', { name });
const rootVar = (page: Page, name: string) =>
  page.evaluate((n) => getComputedStyle(document.documentElement).getPropertyValue(n).trim(), name);
/** token 的值可能是 color-mix()，要掛到元素上才解得出 rgb() */
const rootVarColor = (page: Page, name: string) =>
  page.evaluate((n) => {
    const el = document.createElement('span');
    el.style.color = `var(${n})`;
    document.body.append(el);
    const v = getComputedStyle(el).color;
    el.remove();
    return v;
  }, name);
const unnamed = /^\s*- (textbox|combobox|radio|radiogroup|button|tab|tablist|group|region|checkbox|switch)(?=\s*(:|\[|$))/m;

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
    await (size === DESKTOP ? gear(page) : page.getByRole('button', { name: '設定', exact: true })).click();
    const row = settingsDialog(page).getByRole('button', { name: '幣安，尚未設定', exact: true });
    await expect(row.locator('.st-dot')).not.toHaveClass(/is-live/);
    await expect(row.locator('.st-row-name')).toHaveText('幣安');
    await row.click();
    const dlg = settingsDialog(page, '幣安');
    await expect(dlg).toContainText('尚未設定');
    const save = dlg.locator('.modal-actions').getByRole('button', { name: '儲存', exact: true });
    await expect(save).toBeVisible();
    await expect(save).toBeDisabled();
    await expect(dlg.locator('.modal-body').getByRole('button', { name: /^儲存/ })).toHaveCount(0);
    const bounds = await save.evaluate((element) => {
      const button = element.getBoundingClientRect();
      const footer = element.closest('.modal-actions')!.getBoundingClientRect();
      return { rightGap: footer.right - button.right, leftGap: button.left - footer.left };
    });
    expect(bounds.rightGap).toBeLessThanOrEqual(24);
    expect(bounds.leftGap).toBeGreaterThan(bounds.rightGap);
    await expect(dlg.getByLabel('API Key', { exact: true })).toHaveAttribute('type', 'password');
    await dlg.getByLabel('API Key', { exact: true }).fill('EXAMPLE_KEY');
    await dlg.getByLabel('Secret Key', { exact: true }).fill('EXAMPLE_SECRET');
    await save.click();
    await expect(dlg.getByRole('status')).toContainText('已儲存幣安 API Key');
    expect(writes).toEqual([{ key: 'POST /api/binance/credentials', body: { apiKey: 'EXAMPLE_KEY', secretKey: 'EXAMPLE_SECRET' } }]);
    await expect(dlg.getByLabel('API Key', { exact: true })).toHaveValue('');
    await expect(dlg.getByLabel('Secret Key', { exact: true })).toHaveValue('');
    await dlg.getByRole('button', { name: '返回設定' }).click();
    const configuredRow = settingsDialog(page).getByRole('button', { name: '幣安，已設定', exact: true });
    await expect(configuredRow).toBeFocused();
    await expect(configuredRow.locator('.st-dot')).toHaveClass(/is-live/);
    await configuredRow.click();
    await expect(dlg).toContainText('已設定');
    await dlg.getByLabel('API Key', { exact: true }).fill('EXAMPLE_NEW_KEY');
    await dlg.getByLabel('Secret Key', { exact: true }).fill('EXAMPLE_NEW_SECRET');
    await dlg.getByRole('button', { name: '儲存', exact: true }).click();
    await expect.poll(() => writes.length).toBe(2);
    expect(writes[1]!.body).toEqual({ apiKey: 'EXAMPLE_NEW_KEY', secretKey: 'EXAMPLE_NEW_SECRET' });
    expect(api.requests.some((request) => /\/api\/binance\/(plan|apply)/.test(request))).toBe(false);
    expect(await dlg.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
    await dlg.getByRole('button', { name: '關閉', exact: true }).click();
    await expect(dlg).toHaveCount(0);
    await (size === DESKTOP ? gear(page) : page.getByRole('button', { name: '設定', exact: true })).click();
    await expect(settingsDialog(page).getByRole('button', { name: '幣安，已設定', exact: true }).locator('.st-dot')).toHaveClass(/is-live/);
  });
}

test.describe('桌機', () => {
  test('窄軌齒輪：主畫面照設計稿的段落；「完成」關閉、焦點回到齒輪', async ({ page }) => {
    await start(page, DESKTOP);
    await gear(page).click();
    const dlg = settingsDialog(page);
    await expect(dlg).toBeVisible();
    await expect(dlg.getByRole('heading', { level: 4 })).toHaveText(['主題色系', '外觀模式', '漲跌色', '持股金額', '表格密度', '行情與帳務', '費率', '資料']);
    expect((await dlg.boundingBox())!.width).toBe(620);
    // 費率：每家券商一列（snapshot.fees 講成人話），證交稅是法定稅率的字
    const fees = dlg.getByRole('group', { name: '費率' });
    await expect(fees.locator('.st-row-name')).toHaveText(['國泰', '永豐', '富邦', '其他券商', '證交稅']);
    await expect(fees.locator('.st-row-value')).toHaveText(Array(4).fill('2.8 折 · 低收 20 元'));
    await expect(fees.locator('.st-row-kv')).toHaveText('0.30% · ETF 0.10%');
    await expect(fees.locator('.st-row-value').first()).toHaveCSS('font-family', /SF Mono|ui-monospace|Cascadia|Consolas/);
    // 操作列只有一顆完成（設定一按就生效，沒有「儲存」）
    await expect(dlg.locator('.modal-actions').getByRole('button')).toHaveText(['完成']);
    expect(await dlg.ariaSnapshot()).not.toMatch(unnamed);

    await dlg.getByRole('button', { name: '完成' }).click();
    await expect(dlg).toHaveCount(0);
    await expect(gear(page)).toBeFocused();
    expect(writes).toEqual([]);
  });

  test('主題色系：換色立即套用；重新整理之後還是那一色', async ({ page }) => {
    await start(page, DESKTOP);
    await gear(page).click();
    const swatches = settingsDialog(page).getByRole('group', { name: '主題色系' });
    await expect(swatches.getByRole('button')).toHaveCount(6);
    await expect(swatches.getByRole('button', { name: '靛藍' })).toHaveAttribute('aria-pressed', 'true');
    await swatches.getByRole('button', { name: '琥珀' }).click();
    await expect(swatches.getByRole('button', { name: '琥珀' })).toHaveAttribute('aria-pressed', 'true');
    await expect(swatches.getByRole('button', { name: '琥珀' })).toHaveCSS(
      'box-shadow',
      'rgb(255, 255, 255) 0px 0px 0px 2px, rgb(217, 119, 6) 0px 0px 0px 4px',
    );
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'amber');
    expect(await rootVar(page, '--accent')).toBe('#d97706');

    await page.reload({ waitUntil: 'networkidle' });
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'amber');
    await gear(page).click();
    await expect(
      settingsDialog(page).getByRole('group', { name: '主題色系' }).getByRole('button', { name: '琥珀' }),
    ).toHaveAttribute('aria-pressed', 'true');
  });

  test('漲跌色：綠漲紅跌 → --up 變綠（買進的字色跟著換），重新整理後還在', async ({ page }) => {
    await start(page, DESKTOP);
    await gear(page).click();
    const trend = settingsDialog(page).getByRole('radiogroup', { name: '漲跌色' });
    await expect(trend.getByRole('radio')).toHaveText(['紅漲綠跌台股慣例', '綠漲紅跌國際慣例']);
    expect(await rootVar(page, '--up')).toBe('#d7263d');
    await trend.getByRole('radio', { name: /綠漲紅跌/ }).click();
    await expect(trend.getByRole('radio', { name: /綠漲紅跌/ })).toHaveAttribute('aria-checked', 'true');
    await expect(page.locator('html')).toHaveAttribute('data-trend', 'green-up');
    expect(await rootVar(page, '--up')).toBe('#0f9d58');
    await page.reload({ waitUntil: 'networkidle' });
    expect(await rootVar(page, '--up')).toBe('#0f9d58');
  });

  test('表格密度：寬鬆 → <html data-density> 與 --rpy 12px，持股表的列真的變高；重新整理後還在', async ({ page }) => {
    await start(page, DESKTOP);
    const row = page.locator('.ht-row').first();
    await expect(row).toHaveCSS('padding-top', '7px');
    await gear(page).click();
    const density = settingsDialog(page).getByRole('radiogroup', { name: '表格密度' });
    await expect(density.getByRole('radio', { name: '標準' })).toHaveAttribute('aria-checked', 'true');
    await density.getByRole('radio', { name: '寬鬆' }).click();
    await expect(page.locator('html')).toHaveAttribute('data-density', 'comfortable');
    expect(await rootVar(page, '--rpy')).toBe('12px');
    await expect(row).toHaveCSS('padding-top', '12px');
    await density.getByRole('radio', { name: '緊密' }).click();
    expect(await rootVar(page, '--rpy')).toBe('4px');
    await page.keyboard.press('Escape');
    await page.reload({ waitUntil: 'networkidle' });
    await expect(page.locator('html')).toHaveAttribute('data-density', 'compact');
    await expect(page.locator('.ht-row').first()).toHaveCSS('padding-top', '4px');
  });

  test('行情與帳務：券商列照 /api/status；更新間隔鑽進去改 15 分鐘 → POST seconds 900，返回後那列跟著變', async ({ page }) => {
    await start(page, DESKTOP);
    await gear(page).click();
    const dlg = settingsDialog(page);
    const list = dlg.getByRole('group', { name: '行情與帳務' });
    await expect(list.getByRole('button', { name: /^永豐金 Shioaji/ })).toContainText('已登入 · 帳務＋行情');
    await expect(list.getByRole('button', { name: /^富邦新一代/ })).toContainText('行情備援 · 未啟用');
    await expect(list.getByRole('button', { name: /^永豐金 Shioaji/ }).locator('.st-dot')).toHaveCSS(
      'background-color',
      'rgb(15, 157, 88)',
    );
    await expect(list.getByRole('button', { name: /^富邦新一代/ }).locator('.st-dot')).toHaveCSS(
      'background-color',
      'rgb(184, 184, 189)',
    );
    const intervalRow = list.getByRole('button', { name: /^更新間隔/ });
    await expect(intervalRow.locator('.st-row-value')).toHaveText('30 分鐘');

    await intervalRow.click();
    const updates = settingsDialog(page, '更新與背景');
    await expect(updates).toBeVisible();
    await expect(updates.getByRole('button', { name: '返回設定' })).toBeFocused();
    const seg = updates.getByRole('radiogroup', { name: '自動更新間隔' });
    await expect(seg.getByRole('radio', { name: '30 分鐘' })).toHaveAttribute('aria-checked', 'true');
    await seg.getByRole('radio', { name: '15 分鐘' }).click();
    await expect(updates.getByRole('status')).toHaveText('自動更新間隔已改為每 15 分鐘');
    expect(writes).toEqual([{ key: 'POST /api/settings/refresh', body: { seconds: 900 } }]);
    // 改完會強制重抓一次（onChanged → /api/refresh）
    await expect.poll(() => api.requests.filter((r) => r.startsWith('POST /api/refresh')).length).toBeGreaterThan(0);
    await expect(seg.getByRole('radio', { name: '15 分鐘' })).toHaveAttribute('aria-checked', 'true');
    // 桌面版以外（這裡是瀏覽器）沒有開機自動啟動
    await expect(updates.getByRole('switch')).toHaveCount(0);
    expect(await updates.ariaSnapshot()).not.toMatch(unnamed);

    await updates.getByRole('button', { name: '返回設定' }).click();
    await expect(dlg).toBeVisible();
    await expect(intervalRow).toBeFocused();
    await expect(intervalRow.locator('.st-row-value')).toHaveText('15 分鐘');
  });

  test('券商列反映狀態：富邦已登入 → 綠燈「已登入 · 行情備援」；永豐沒裝 SDK', async ({ page }) => {
    const data = structuredClone(designData);
    data.status!.providers.fubon = { ...data.status!.providers.fubon, logged_in: true, message: '登入成功' };
    data.status!.providers.sinopac = { ...data.status!.providers.sinopac, logged_in: false, sdk_installed: false };
    await start(page, DESKTOP, { data });
    await gear(page).click();
    const list = settingsDialog(page).getByRole('group', { name: '行情與帳務' });
    await expect(list.getByRole('button', { name: /^富邦新一代/ })).toContainText('已登入 · 行情備援');
    await expect(list.getByRole('button', { name: /^富邦新一代/ }).locator('.st-dot')).toHaveClass(/is-live/);
    await expect(list.getByRole('button', { name: /^永豐金 Shioaji/ })).toContainText('帳務＋行情 · 未安裝 SDK');
    await expect(list.getByRole('button', { name: /^永豐金 Shioaji/ }).locator('.st-dot')).not.toHaveClass(/is-live/);
  });

  test('券商連線：行情來源與登入送出的內容、登出；返回時焦點回到那一列', async ({ page }) => {
    await start(page, DESKTOP);
    await gear(page).click();
    await settingsDialog(page).getByRole('button', { name: /^永豐金 Shioaji/ }).click();
    const conn = settingsDialog(page, '券商連線');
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

    await conn.getByRole('button', { name: '返回設定' }).click();
    await expect(settingsDialog(page).getByRole('button', { name: /^永豐金 Shioaji/ })).toBeFocused();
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
    await settingsDialog(page).getByRole('button', { name: /^永豐金 Shioaji/ }).click();
    const conn = settingsDialog(page, '券商連線');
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

  test('雲端同步與資料匯出：從「資料」那張卡鑽進去；Esc 在鑽入頁也整個關掉、焦點回到齒輪', async ({ page }) => {
    await start(page, DESKTOP);
    await gear(page).click();
    const data = settingsDialog(page).getByRole('group', { name: '資料' });
    await expect(data.getByRole('button', { name: /^雲端同步/ })).toContainText('未啟用');
    await data.getByRole('button', { name: /^雲端同步/ }).click();
    const cloud = settingsDialog(page, '雲端同步');
    await expect(cloud.getByText(/尚未啟用。在/)).toBeVisible();
    // JSX 會把「文字 ↵ <code>」之間的換行吃掉 —— 沒有 {' '} 就會黏成「段設定enabled」
    await expect(cloud.locator('.notice.info')).toContainText('段設定 enabled');
    // 提示塊的顏色走 token，跟著主題色系換（不是寫死的靛藍）
    const info = await cloud.locator('.notice.info').evaluate((el) => getComputedStyle(el).color);
    expect(info).toBe(await rootVarColor(page, '--accent-ink'));

    await cloud.getByRole('button', { name: '返回設定' }).click();
    await data.getByRole('button', { name: /^資料匯出/ }).click();
    const exp = settingsDialog(page, '資料匯出');
    await expect(exp.getByRole('button', { name: '匯出 CSV' })).toBeEnabled();
    expect(await exp.ariaSnapshot()).not.toMatch(unnamed);
    // 「選擇資料」「隱私處理」是設定的「段」，不是舊設定頁那種有框的 fieldset
    const legend = await exp.locator('.export-fieldset legend').first().evaluate((el) => {
      const cs = getComputedStyle(el);
      const box = getComputedStyle(el.parentElement!);
      return {
        fontSize: cs.fontSize,
        fontWeight: cs.fontWeight,
        letterSpacing: cs.letterSpacing,
        color: cs.color,
        border: box.borderTopWidth,
      };
    });
    const sec = await settingsDialog(page, '資料匯出').evaluate(() => {
      const probe = document.createElement('h4');
      probe.className = 'st-sec-label';
      document.body.append(probe);
      const cs = getComputedStyle(probe);
      const v = {
        fontSize: cs.fontSize,
        fontWeight: cs.fontWeight,
        letterSpacing: cs.letterSpacing,
        color: cs.color,
      };
      probe.remove();
      return v;
    });
    expect(legend).toEqual({ ...sec, border: '0px' });
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(gear(page)).toBeFocused();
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
    await settingsDialog(page).getByRole('group', { name: '資料' }).getByRole('button', { name: /^資料匯出/ }).click();
    const exp = settingsDialog(page, '資料匯出');
    await exp.getByRole('button', { name: '匯出 CSV' }).click();
    await expect(exp.getByRole('status')).toContainText('Downloads');
    await expect(exp.getByRole('button', { name: '在檔案總管中顯示' })).toBeVisible();
    expect(saved).toHaveLength(1);
    expect(saved[0].fileName).toMatch(/^mywallet-data-export-\d{4}-\d{2}-\d{2}\.zip$/);
    expect(saved[0].bytes).toEqual([0x50, 0x4b, 0x03, 0x04]); // zip 的檔頭 "PK\x03\x04"
  });

  /**
   * `/api/status` 讀不到（後端還在起、或 config.ini 壞了）時，設定不該整個癱掉：
   * 券商列與更新間隔先照 snapshot 顯示，間隔照樣改得動（改的是另一個端點）。
   */
  test('status 讀不到：紅字說出來，券商列與間隔照 snapshot 顯示，間隔照樣改得動', async ({ page }) => {
    await start(page, DESKTOP, {
      overrides: { 'GET /api/status': (route: Route) => route.fulfill({ status: 500, body: 'boom' }) },
      ignoreConsole: [/status of 500/],
    });
    await gear(page).click();
    const dlg = settingsDialog(page);
    await expect(dlg.getByRole('alert')).toBeVisible();
    await expect(dlg.getByRole('button', { name: /^永豐金 Shioaji/ })).toContainText('已登入 · 帳務＋行情');
    const intervalRow = dlg.getByRole('button', { name: /^更新間隔/ });
    await expect(intervalRow.locator('.st-row-value')).toHaveText('30 分鐘');

    await intervalRow.click();
    const updates = settingsDialog(page, '更新與背景');
    const seg = updates.getByRole('radiogroup', { name: '自動更新間隔' });
    await expect(seg).not.toHaveAttribute('aria-disabled', 'true');
    await expect(seg.getByRole('radio', { name: '30 分鐘' })).toHaveAttribute('aria-checked', 'true');
    await seg.getByRole('radio', { name: '1 小時' }).click();
    expect(writes).toEqual([{ key: 'POST /api/settings/refresh', body: { seconds: 3600 } }]);
    await expect(seg.getByRole('radio', { name: '1 小時' })).toHaveAttribute('aria-checked', 'true');

    // 鑽入頁的「完成」跟主畫面一樣是關掉整個對話框，焦點回到齒輪
    await updates.getByRole('button', { name: '完成' }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(gear(page)).toBeFocused();
  });

  test('config.ini 手寫的間隔（20 分鐘）：多一顆選項並且選著它', async ({ page }) => {
    const data = structuredClone(designData);
    data.status!.settings.refreshSeconds = 1200;
    data.snapshot.refreshSeconds = 1200;
    await start(page, DESKTOP, { data });
    await gear(page).click();
    await expect(settingsDialog(page).getByRole('button', { name: /^更新間隔/ }).locator('.st-row-value')).toHaveText(
      '20 分鐘',
    );
    await settingsDialog(page).getByRole('button', { name: /^更新間隔/ }).click();
    const seg = settingsDialog(page, '更新與背景').getByRole('radiogroup', { name: '自動更新間隔' });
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
    await settingsDialog(page).getByRole('button', { name: /^永豐金 Shioaji/ }).click();
    const conn = settingsDialog(page, '券商連線');
    await conn.getByRole('button', { name: '登入 / 重新連線' }).click();
    await expect(conn.getByRole('alert')).toHaveText('憑證密碼錯誤');
    // 欄位留空 = 沿用 config.ini 裡已存的金鑰：那兩欄根本不送出去（不是送空字串）
    expect(writes).toEqual([
      { key: 'POST /api/providers/sinopac/login', body: { save: true } },
    ]);
    await conn.getByRole('button', { name: '返回設定' }).click();

    await settingsDialog(page).getByRole('button', { name: /^更新間隔/ }).click();
    const updates = settingsDialog(page, '更新與背景');
    await updates.getByRole('radio', { name: '15 分鐘' }).click();
    await expect(updates.getByRole('alert')).toBeVisible();
    await expect(updates.getByRole('radio', { name: '30 分鐘' })).toHaveAttribute('aria-checked', 'true');
    await updates.getByRole('button', { name: '返回設定' }).click();
    await expect(settingsDialog(page).getByRole('button', { name: /^更新間隔/ }).locator('.st-row-value')).toHaveText(
      '30 分鐘',
    );
  });

  /**
   * 視窗矮到內容要捲動時：操作列固定在底部，訊息固定在最上面 —— 捲到底按「登入」
   * 之後訊息必須自己捲進畫面，不然看起來像沒反應。
   */
  test('矮視窗：捲到底登入，結果訊息會捲進畫面；Esc 從輸入框裡也關得掉', async ({ page }) => {
    await start(page, { width: 1440, height: 620 });
    await gear(page).click();
    await settingsDialog(page).getByRole('button', { name: /^富邦新一代/ }).click();
    const conn = settingsDialog(page, '券商連線');
    const body = conn.locator('.modal-body');
    await body.evaluate((el) => el.scrollTo(0, el.scrollHeight));
    await conn.getByRole('button', { name: '登入 / 重新連線' }).click();
    const notice = conn.getByRole('status');
    await expect(notice).toHaveText('登入成功（測試）');
    const [n, b] = [await notice.boundingBox(), await body.boundingBox()];
    expect(n!.y).toBeGreaterThanOrEqual(b!.y - 1);
    expect(n!.y + n!.height).toBeLessThanOrEqual(b!.y + b!.height + 1);

    await conn.getByLabel('身分證字號 / 登入 ID').click();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(gear(page)).toBeFocused();
  });

  test('點遮罩關閉；點卡片裡面（段名、空白處）不關', async ({ page }) => {
    await start(page, DESKTOP);
    await gear(page).click();
    const dlg = settingsDialog(page);
    await dlg.getByRole('heading', { name: '費率' }).click();
    await dlg.locator('.st-row--kv', { hasText: '證交稅' }).click();
    await expect(dlg).toBeVisible();
    await page.mouse.click(40, 450);
    await expect(dlg).toHaveCount(0);
    await expect(gear(page)).toBeFocused();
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
    await settingsDialog(page).getByRole('button', { name: /^更新間隔/ }).click();
    const updates = settingsDialog(page, '更新與背景');
    const sw = updates.getByRole('switch', { name: '開機時自動啟動' });
    await expect(sw).toHaveAttribute('aria-checked', 'false');
    await sw.click();
    await expect(sw).toHaveAttribute('aria-checked', 'true');
    await expect(updates.getByRole('status')).toHaveText('已設定開機時自動啟動');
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

  test('「尚未連上行情」橫幅的前往設定：直接開在券商連線，‹ 回到主畫面', async ({ page }) => {
    const data = structuredClone(designData);
    data.snapshot.connection = { ...data.snapshot.connection, activeProvider: null, logged_in: false, message: '尚未登入' };
    await start(page, DESKTOP, { data });
    await page.getByRole('button', { name: '前往設定' }).click();
    const conn = settingsDialog(page, '券商連線');
    await expect(conn).toBeVisible();
    await conn.getByRole('button', { name: '返回設定' }).click();
    await expect(settingsDialog(page)).toBeVisible();
    await expect(settingsDialog(page).getByRole('button', { name: /^永豐金 Shioaji/ })).toBeFocused();
  });

  test('瀏覽器版（遠端）：沒有行情與帳務、雲端同步，也不問 /api/status；外觀、費率、資料匯出照樣在', async ({ page }) => {
    const data = structuredClone(designData);
    data.snapshot.capabilities = { brokerActions: false, edit: true, remoteSync: false };
    await start(page, DESKTOP, { data });
    // 殼層在 snapshot 回來之前（還不知道是遠端）會問雲端紅點 —— 那不是設定的事，
    // 而且 dev 的 StrictMode 會跑兩次 effect。等它不再增加了再記數。
    const statusCalls = () => api.requests.filter((r) => r.startsWith('GET /api/status')).length;
    const before = await settled(statusCalls);
    await gear(page).click();
    const dlg = settingsDialog(page);
    await expect(dlg.getByRole('heading', { level: 4 })).toHaveText(['主題色系', '外觀模式', '漲跌色', '持股金額', '表格密度', '費率', '資料']);
    await expect(dlg.getByRole('button', { name: /雲端同步|永豐金|富邦新一代|更新間隔/ })).toHaveCount(0);
    // 費率在瀏覽器版照樣看得到（唯讀）
    await expect(dlg.getByRole('group', { name: '費率' }).getByRole('button')).toHaveCount(4);
    await dlg.getByRole('button', { name: /^資料匯出/ }).click();
    await expect(settingsDialog(page, '資料匯出')).toBeVisible();
    expect(await settled(statusCalls)).toBe(before);
  });
});

test.describe('手機', () => {
  test('齒輪開底部彈出：色圓、漲跌色、行情與帳務（短字）、完成；沒有表格密度', async ({ page }) => {
    await start(page, MOBILE);
    const mobileGear = page.getByRole('button', { name: '設定', exact: true });
    await mobileGear.click();
    const dlg = settingsDialog(page);
    await expect(dlg).toHaveClass(/modal--sheet/);
    await expect(dlg.getByRole('group', { name: '主題色系' }).getByRole('button')).toHaveCount(6);
    await expect(dlg.getByRole('radiogroup', { name: '漲跌色' })).toBeVisible();
    await expect(dlg.getByRole('radiogroup', { name: '表格密度' })).toHaveCount(0);
    const list = dlg.getByRole('group', { name: '行情與帳務' });
    await expect(list.locator('.st-row-status')).toHaveText(['已登入', '行情備援', '尚未設定', '未連線']);
    await expect(list.getByRole('button', { name: /^更新間隔/ }).locator('.st-row-value')).toHaveText('30 分鐘');
    const done = dlg.getByRole('button', { name: '完成' });
    await expect(done).toBeInViewport();
    // 「完成」撐滿（設計稿 s4）
    const [doneBox, cardBox] = [await done.boundingBox(), await dlg.boundingBox()];
    expect(doneBox!.width).toBeGreaterThan(cardBox!.width - 60);
    expect(await dlg.ariaSnapshot()).not.toMatch(unnamed);

    // 鑽進去再出來仍是底部彈出
    await list.getByRole('button', { name: /^富邦新一代/ }).click();
    await expect(settingsDialog(page, '券商連線')).toHaveClass(/modal--sheet/);
    await settingsDialog(page, '券商連線').getByRole('button', { name: '返回設定' }).click();
    await done.click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(mobileGear).toBeFocused();
  });
});
