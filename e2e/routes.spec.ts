/**
 * 兩層導覽：每一個群組 × 子分頁（桌機 14 個、手機 13 個）都要走得到、停得對、
 * 沒有 console error、沒有漏 mock 的請求。餵的是設計稿資料集（README 的數字）。
 *
 * 要順便存截圖（跟設計稿並排比對用）時：
 *
 * ```sh
 * SHOTS_DIR=/some/dir E2E_PORT=1437 npx playwright test e2e/routes.spec.ts
 * ```
 */
import path from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { DESIGN_NOW, DESIGN_TIMEZONE, designData } from './fixtures/design-data';
import { collectPageErrors, mockApi, type MockApi } from './fixtures/mock-api';

const SHOTS_DIR = process.env.SHOTS_DIR ? path.resolve(process.env.SHOTS_DIR) : '';

const DESKTOP = { width: 1320, height: 864 };
const MOBILE = { width: 390, height: 844 };

interface Route {
  group: string;
  groupLabel: string;
  sub: string;
  subLabel: string;
  /** 「這頁載好了」：頁面裡一定會出現的一段字 */
  marker: string;
}

/**
 * 刻意寫死而不是從 src/nav.ts import：導覽改了，這份清單要跟著有意識地改，
 * 而不是默默跟著變。
 */
const DESKTOP_ROUTES: Route[] = [
  { group: 'overview', groupLabel: '總覽', sub: 'all', subLabel: '全部', marker: '看明細 →' },
  { group: 'overview', groupLabel: '總覽', sub: 'trend', subLabel: '淨值走勢', marker: '最大回撤' },
  { group: 'overview', groupLabel: '總覽', sub: 'holdings', subLabel: '持股', marker: '到投資分頁 →' },
  { group: 'overview', groupLabel: '總覽', sub: 'allocation', subLabel: '資產配置', marker: '再平衡建議' },
  { group: 'overview', groupLabel: '總覽', sub: 'cashflow', subLabel: '現金流', marker: '分類佔比' },
  { group: 'overview', groupLabel: '總覽', sub: 'ai', subLabel: 'AI 健檢', marker: '即時分析資產配置' },
  { group: 'invest', groupLabel: '投資', sub: 'holdings', subLabel: '持股', marker: '投資 › 持股 · 市值' },
  { group: 'invest', groupLabel: '投資', sub: 'trades', subLabel: '交易紀錄', marker: '長榮' },
  { group: 'invest', groupLabel: '投資', sub: 'targets', subLabel: '目標配置', marker: '類別配置' },
  { group: 'invest', groupLabel: '投資', sub: 'dividends', subLabel: '股息', marker: '投資 › 股息 · 今年' },
  { group: 'funds', groupLabel: '資金', sub: 'accounts', subLabel: '帳戶', marker: '近期流水' },
  { group: 'funds', groupLabel: '資金', sub: 'liabilities', subLabel: '負債', marker: '還款紀錄' },
  { group: 'flow', groupLabel: '收支', sub: 'ledger', subLabel: '流水', marker: '收支 › 流水' },
  { group: 'flow', groupLabel: '收支', sub: 'recurring', subLabel: '固定收支', marker: '收支 › 固定收支' },
];

const MOBILE_ROUTES: Route[] = [
  { group: 'overview', groupLabel: '總覽', sub: 'today', subLabel: '今天', marker: '待領股息' },
  { group: 'overview', groupLabel: '總覽', sub: 'structure', subLabel: '結構', marker: '帳戶分佈' },
  { group: 'overview', groupLabel: '總覽', sub: 'trend', subLabel: '走勢', marker: '報酬率' },
  { group: 'overview', groupLabel: '總覽', sub: 'ai', subLabel: 'AI', marker: '即時分析資產配置' },
  { group: 'invest', groupLabel: '投資', sub: 'holdings', subLabel: '持股', marker: '點一列看股數' },
  { group: 'invest', groupLabel: '投資', sub: 'trades', subLabel: '交易', marker: '長榮' },
  { group: 'invest', groupLabel: '投資', sub: 'targets', subLabel: '目標', marker: '再平衡建議' },
  { group: 'invest', groupLabel: '投資', sub: 'dividends', subLabel: '股息', marker: '今年合計' },
  { group: 'funds', groupLabel: '資金', sub: 'accounts', subLabel: '帳戶', marker: '佔現金' },
  { group: 'funds', groupLabel: '資金', sub: 'liabilities', subLabel: '負債', marker: '還款紀錄' },
  { group: 'flow', groupLabel: '收支', sub: 'ledger', subLabel: '流水', marker: '顯示 24 / 24 筆' },
  { group: 'flow', groupLabel: '收支', sub: 'recurring', subLabel: '固定', marker: '啟用 4 · 停用 1' },
  { group: 'flow', groupLabel: '收支', sub: 'categories', subLabel: '分類', marker: '分類佔比' },
];

test.use({
  locale: 'zh-TW',
  timezoneId: DESIGN_TIMEZONE,
  contextOptions: { reducedMotion: 'reduce' },
});

let api: MockApi;
let errors: string[];

test.beforeEach(async ({ page }) => {
  errors = collectPageErrors(page);
  api = await mockApi(page, designData);
  await page.clock.setFixedTime(DESIGN_NOW);
});

test.afterEach(() => {
  expect(api.unmocked, '有請求沒被 mock 到').toEqual([]);
  expect(errors, errors.join('\n')).toEqual([]);
});

/** 直接從記住的位置開啟，不經過點擊 —— 少一段轉場，畫面穩定 */
async function openView(page: Page, view: string, extra: Record<string, string> = {}) {
  await page.addInitScript(
    ([v, more]) => {
      try {
        localStorage.setItem('mywallet.view', v);
        for (const [k, val] of Object.entries(more)) localStorage.setItem(k, val);
      } catch {
        /* 無痕模式之類的，當作沒有偏好 */
      }
    },
    [view, extra] as const,
  );
  await page.goto('/', { waitUntil: 'networkidle' });
}

async function settle(page: Page) {
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  await page.waitForFunction(() =>
    document
      .getAnimations()
      .every((a) => a.playState !== 'running' || a.effect?.getTiming().iterations === Infinity),
  );
  await page.waitForTimeout(300);
}

async function shoot(page: Page, name: string) {
  if (!SHOTS_DIR) return;
  await settle(page);
  await page.screenshot({ path: path.join(SHOTS_DIR, `${name}.png`), animations: 'disabled' });
}

test.describe('桌機 1320×864', () => {
  test.beforeEach(async ({ page }) => {
    await page.setViewportSize(DESKTOP);
  });

  DESKTOP_ROUTES.forEach((r, i) => {
    test(`${String(i + 1).padStart(2, '0')} ${r.group}/${r.sub}`, async ({ page }) => {
      await openView(page, `${r.group}/${r.sub}`);
      const rail = page.getByRole('navigation', { name: '主導覽' });
      await expect(rail.locator('[aria-current="page"]')).toHaveAttribute('title', r.groupLabel);
      const subs = page.getByRole('navigation', { name: `${r.groupLabel}分頁` });
      await expect(subs.locator('[aria-current="page"]')).toHaveCount(1);
      await expect(subs.locator('[aria-current="page"]')).toContainText(r.subLabel);
      await expect(page.locator('main').getByText(r.marker).first()).toBeVisible();
      await shoot(page, `desktop-${String(i + 1).padStart(2, '0')}-${r.group}-${r.sub}`);
    });
  });
});

test.describe('手機 390×844', () => {
  test.beforeEach(async ({ page }) => {
    await page.setViewportSize(MOBILE);
  });

  MOBILE_ROUTES.forEach((r, i) => {
    test(`${String(i + 1).padStart(2, '0')} ${r.group}/${r.sub}`, async ({ page }) => {
      await openView(page, `${r.group}/${r.sub}`);
      const tabs = page.getByRole('navigation', { name: '主選單' });
      await expect(tabs.locator('[aria-current="page"]')).toContainText(r.groupLabel);
      const subs = page.getByRole('navigation', { name: '子頁' });
      await expect(subs.locator('[aria-current="page"]')).toHaveText(r.subLabel);
      await expect(page.locator('main').getByText(r.marker).first()).toBeVisible();
      await shoot(page, `mobile-${String(i + 1).padStart(2, '0')}-${r.group}-${r.sub}`);
    });
  });
});

test.describe('殼層', () => {
  test('三欄寬度與玻璃層次（透明度分層，不靠邊框）', async ({ page }) => {
    await page.setViewportSize(DESKTOP);
    await openView(page, 'overview/all');
    const m = await page.evaluate(() => {
      const cs = (sel: string) => getComputedStyle(document.querySelector(sel)!);
      return {
        columns: cs('.wb-shell').gridTemplateColumns,
        rail: cs('.wb-rail').backgroundColor,
        list: cs('.wb-list').backgroundColor,
        railBlur: cs('.wb-rail').backdropFilter,
        listBlur: cs('.wb-list').backdropFilter,
      };
    });
    expect(m.columns.split(' ').slice(0, 2)).toEqual(['58px', '236px']);
    expect(m.rail).toBe('rgba(255, 255, 255, 0.26)');
    expect(m.list).toBe('rgba(255, 255, 255, 0.44)');
    expect(m.railBlur).toContain('blur(30px)');
    expect(m.listBlur).toContain('blur(20px)');
  });

  test('窄軌每顆鈕都有 title', async ({ page }) => {
    await page.setViewportSize(DESKTOP);
    await openView(page, 'overview/all');
    const titles = await page
      .getByRole('navigation', { name: '主導覽' })
      .locator('button[title]')
      .evaluateAll((els) => els.map((e) => e.getAttribute('title')));
    expect(titles).toEqual(['總覽', '投資', '資金', '收支', '記一筆', '立即更新', '設定']);
  });

  test('換群組回到第一個子分頁；子分頁位置會記住', async ({ page }) => {
    await page.setViewportSize(DESKTOP);
    await openView(page, 'overview/all');
    const rail = page.getByRole('navigation', { name: '主導覽' });
    await rail.getByRole('button', { name: '資金' }).click();
    await page.getByRole('navigation', { name: '資金分頁' }).getByRole('button', { name: '負債' }).click();
    await expect(page.locator('main').getByText('還款紀錄').first()).toBeVisible();
    await rail.getByRole('button', { name: '投資' }).click();
    await expect(
      page.getByRole('navigation', { name: '投資分頁' }).locator('[aria-current="page"]'),
    ).toContainText('持股');
    expect(await page.evaluate(() => localStorage.getItem('mywallet.view'))).toBe('invest/holdings');
  });

  test('舊版 mywallet.page 偏好帶到新位置', async ({ page }) => {
    await page.setViewportSize(DESKTOP);
    await page.addInitScript(() => {
      localStorage.removeItem('mywallet.view');
      localStorage.setItem('mywallet.page', 'liabilities');
    });
    await page.goto('/', { waitUntil: 'networkidle' });
    await expect(
      page.getByRole('navigation', { name: '資金分頁' }).locator('[aria-current="page"]'),
    ).toContainText('負債');
  });

  test('表格密度寫在 <html data-density>，--rpy 跟著變', async ({ page }) => {
    await page.setViewportSize(DESKTOP);
    for (const [density, rpy] of [
      ['comfortable', '12px'],
      ['standard', '7px'],
      ['compact', '4px'],
    ] as const) {
      await openView(page, 'overview/all', { 'mywallet.density': density });
      const got = await page.evaluate(() => ({
        attr: document.documentElement.dataset.density,
        rpy: getComputedStyle(document.documentElement).getPropertyValue('--rpy').trim(),
      }));
      expect(got).toEqual({ attr: density, rpy });
    }
  });

  test('桌機子分頁在手機沒有時，回到同群組第一個子頁', async ({ page }) => {
    await page.setViewportSize(MOBILE);
    await openView(page, 'overview/cashflow');
    await expect(page.getByRole('navigation', { name: '子頁' }).locator('[aria-current="page"]')).toHaveText('今天');
  });

  test('舊的 總覽 › 目標偏離 併進資產配置：桌機帶到資產配置、手機帶到結構', async ({ page }) => {
    await openView(page, 'overview/drift');
    await expect(page.getByRole('navigation', { name: '總覽分頁' }).locator('[aria-current="page"]')).toContainText('資產配置');
    await page.setViewportSize(MOBILE);
    await expect(page.getByRole('navigation', { name: '子頁' }).locator('[aria-current="page"]')).toHaveText('結構');
  });
});
