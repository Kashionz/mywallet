/**
 * 2026-12 UI Stacks 第二輪（總覽）：自上次查看、走勢圖的交易標註、骨架載入。
 * 餵設計稿資料集，時間固定在 2026-09-22 12:00 台北（淨資產 NT$1,856,643）。
 */
import { expect, test, type Page, type Route } from '@playwright/test';
import { DESIGN_NOW, DESIGN_TIMEZONE, designData } from './fixtures/design-data';
import { collectPageErrors, mockApi, type MockApi, type RouteHandler } from './fixtures/mock-api';

test.use({
  locale: 'zh-TW',
  timezoneId: DESIGN_TIMEZONE,
  contextOptions: { reducedMotion: 'reduce' },
});

let api: MockApi;
let errors: string[];

const DESKTOP = { width: 1440, height: 900 };
const MOBILE = { width: 390, height: 844 };
const NET = designData.snapshot.totals.netWorth;
const LAST_VISIT = 'mywallet.lastVisit';

async function start(
  page: Page,
  view: string,
  size: { width: number; height: number },
  opts: { init?: Record<string, string>; overrides?: Record<string, RouteHandler>; pending?: boolean; ignore?: RegExp[] } = {},
) {
  errors = collectPageErrors(page, opts.ignore);
  api = await mockApi(page, designData, { overrides: opts.overrides });
  await page.clock.setFixedTime(DESIGN_NOW);
  await page.setViewportSize(size);
  // 只在第一次載入時寫入：之後的重新整理要看 App 自己寫的值
  await page.addInitScript(
    ([v, extra]) => {
      if (location.protocol === 'about:' || sessionStorage.getItem('e2e-seeded')) return;
      sessionStorage.setItem('e2e-seeded', '1');
      localStorage.setItem('mywallet.view', v as string);
      for (const [k, val] of Object.entries(extra as Record<string, string>)) localStorage.setItem(k, val);
    },
    [view, opts.init ?? {}] as const,
  );
  if (opts.pending) {
    await page.goto('/', { waitUntil: 'load' });
    await expect(page.locator('.wb-main, .m-content').first()).toBeVisible();
  } else {
    await page.goto('/', { waitUntil: 'networkidle' });
  }
}

test.afterEach(async ({ page }) => {
  await page.goto('about:blank');
  await page.unrouteAll({ behavior: 'ignoreErrors' });
  expect(api.unmocked, '有請求沒被 mock 到').toEqual([]);
  expect(errors, errors.join('\n')).toEqual([]);
});

const visit = (netWorth: number, at = '2026-09-21T21:30:00+08:00') => ({ [LAST_VISIT]: JSON.stringify({ netWorth, at }) });
const readVisit = (page: Page) =>
  page.evaluate((k) => JSON.parse(localStorage.getItem(k) ?? 'null') as { netWorth: number; at: string } | null, LAST_VISIT);

test.describe('自上次查看', () => {
  test('桌機：跟上次的淨資產比；離開總覽寫入這次的值，回來還是跟「上次」比', async ({ page }) => {
    await start(page, 'overview/home', DESKTOP, { init: visit(NET - 12_345) });
    const line = page.getByRole('region', { name: '淨資產' }).locator('.slv');
    await expect(line).toHaveText('自上次查看 +NT$12,345 · 09/21 21:30');
    // 中性色：不套漲跌色
    await expect(line).not.toHaveClass(/\b(up|down)\b/);

    await page.getByRole('navigation', { name: '主導覽' }).getByRole('button', { name: '投資', exact: true }).click();
    await expect.poll(async () => (await readVisit(page))?.netWorth).toBe(NET);

    await page.getByRole('navigation', { name: '主導覽' }).getByRole('button', { name: /^總覽/ }).click();
    await expect(line).toHaveText('自上次查看 +NT$12,345 · 09/21 21:30');

    // 下一次開 App：「上次」就是剛剛寫的值，差額是 0 → 整行不出現
    await page.reload({ waitUntil: 'networkidle' });
    await expect(page.getByRole('region', { name: '淨資產' }).locator('.oh-big')).toHaveText('NT$1,856,643');
    await expect(line).toHaveCount(0);
  });

  test('桌機：隱藏總資產時不出現', async ({ page }) => {
    await start(page, 'overview/home', DESKTOP, { init: { ...visit(NET + 500), 'mywallet.hideTotals': '1' } });
    await expect(page.getByRole('region', { name: '淨資產' }).locator('.oh-big')).toBeVisible();
    await expect(page.locator('.slv')).toHaveCount(0);
  });

  test('沒有上次紀錄、或超過 30 天 → 不出現', async ({ page }) => {
    await start(page, 'overview/home', DESKTOP, { init: visit(NET - 999, '2026-08-01T09:00:00+08:00') });
    await expect(page.getByRole('region', { name: '淨資產' }).locator('.oh-big')).toBeVisible();
    await expect(page.locator('.slv')).toHaveCount(0);
  });

  test('手機：hero 的 KPI 底下，只在總覽群組', async ({ page }) => {
    await start(page, 'overview/home', MOBILE, { init: visit(NET + 2_000) });
    const line = page.locator('.m-hero .slv');
    await expect(line).toHaveText('自上次查看 −NT$2,000 · 09/21 21:30');
    await page.getByRole('navigation', { name: '主選單' }).getByRole('button', { name: '投資', exact: true }).click();
    await expect(page.locator('.m-hero .m-eyebrow')).toContainText('投資');
    await expect(line).toHaveCount(0);
  });
});

test.describe('走勢圖的交易標註', () => {
  test('桌機：90 天內的交易各一個點（買賣分開），滑到那天讀數寫出記錄了什麼', async ({ page }) => {
    await start(page, 'overview/home', DESKTOP);
    const marks = page.locator('.ov-trend.hero .ov-mark');
    // 設計稿資料 7 筆交易都在 90 天內、各在不同天
    await expect(marks).toHaveCount(7);
    await expect(page.locator('.ov-trend.hero .ov-mark.sell')).toHaveCount(1);
    await expect(page.locator('.ov-trend.hero .ov-mark.buy')).toHaveCount(6);

    // 9/12（週六）賣出長榮：標在下一個有紀錄的日子；讀數講交易日
    const sell = page.locator('.ov-trend.hero .ov-mark.sell');
    await sell.hover();
    const tip = page.locator('.ov-tip');
    await expect(tip.locator('.ov-tip-trade')).toHaveText('9/12 記錄賣出 2603 長榮 500 股');
    await expect(tip).toContainText('淨資產');
  });

  test('桌機：方向鍵逐日移動，落在有交易的那天時讀數（role=status）也講出來', async ({ page }) => {
    await start(page, 'overview/home', DESKTOP);
    const plot = page.locator('.ov-trend.hero .ov-plot');
    await plot.focus();
    // 最後一天 9/22 → 往左兩個交易日是 9/18（買進台積電）
    await page.keyboard.press('ArrowLeft');
    await page.keyboard.press('ArrowLeft');
    const tip = page.getByRole('status').filter({ hasText: '2026-09-18' });
    await expect(tip).toContainText('9/18 記錄買進 2330 台積電 100 股');
  });

  test('持股只看 %：讀數不寫股數', async ({ page }) => {
    await start(page, 'overview/home', DESKTOP, { init: { 'mywallet.hideHoldingAmounts': '1' } });
    await page.locator('.ov-trend.hero .ov-mark.sell').hover();
    await expect(page.locator('.ov-tip-trade')).toHaveText('9/12 記錄賣出 2603 長榮');
  });

  test('手機：一樣有標註', async ({ page }) => {
    await start(page, 'overview/home', MOBILE);
    await expect(page.locator('.ov-trend.hero.compact .ov-mark')).toHaveCount(7);
  });
});

test.describe('骨架載入', () => {
  const hang: RouteHandler = () => new Promise<void>(() => {});
  const shapeOk = async (page: Page, sel: string) => {
    const group = page.locator(sel);
    await expect(group).toHaveAttribute('aria-busy', 'true');
    await expect(group.locator('.sk').first()).toBeVisible();
  };

  test('桌機 交易紀錄：讀取中是幾列骨架，名稱照樣是「讀取中…」', async ({ page }) => {
    await start(page, 'invest/trades', DESKTOP, { overrides: { 'GET /api/trades': hang }, pending: true });
    const cell = page.getByRole('table', { name: '交易紀錄' }).getByRole('cell', { name: '讀取中…' });
    await expect(cell).toBeVisible();
    await expect(cell).toHaveAttribute('aria-busy', 'true');
    await expect(cell.locator('.sk').first()).toBeVisible();
    expect(await page.locator('.iv-table .sk-row').count()).toBeGreaterThanOrEqual(3);
  });

  test('手機 交易紀錄：讀取中是骨架列', async ({ page }) => {
    await start(page, 'invest/trades', MOBILE, { overrides: { 'GET /api/trades': hang }, pending: true });
    await expect(page.getByRole('status').filter({ hasText: '讀取中…' })).toHaveCount(1);
    await shapeOk(page, '.iv-m-body [role="status"]');
  });

  test('讀取失敗照樣是文字，不是骨架', async ({ page }) => {
    const fail: RouteHandler = (route: Route) => route.fulfill({ status: 500, contentType: 'application/json', body: '{"detail":"後端忙線中"}' });
    // 500 會在主控台留一行資源載入失敗，那是預期的
    await start(page, 'invest/trades', DESKTOP, {
      overrides: { 'GET /api/trades': fail },
      ignore: [/Failed to load resource/, /status of 500/],
    });
    await expect(page.getByRole('table', { name: '交易紀錄' })).toContainText('讀取失敗');
    await expect(page.locator('.iv-table .sk')).toHaveCount(0);
  });
});
