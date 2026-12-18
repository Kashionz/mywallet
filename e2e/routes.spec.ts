/**
 * 兩層導覽：桌機每一個群組 × 子分頁（4 群組 × 12 頁）、手機的三個分頁，都要走得到、停得對、
 * 沒有 console error、沒有漏 mock 的請求。手機只拿來看資產，桌機才有的頁在手機上要導回對的那一頁。
 * 餵的是設計稿資料集（README 的數字）。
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
  { group: 'overview', groupLabel: '總覽', sub: 'home', subLabel: '首頁', marker: '全部持股' },
  { group: 'overview', groupLabel: '總覽', sub: 'ai', subLabel: 'AI 健檢', marker: '即時分析資產配置' },
  { group: 'invest', groupLabel: '投資', sub: 'holdings', subLabel: '持股', marker: '持股市值' },
  { group: 'invest', groupLabel: '投資', sub: 'trades', subLabel: '交易', marker: '今年已實現損益' },
  { group: 'invest', groupLabel: '投資', sub: 'allocation', subLabel: '配置', marker: '再平衡建議' },
  { group: 'invest', groupLabel: '投資', sub: 'simulate', subLabel: '模擬', marker: '10 年後預估總市值' },
  { group: 'funds', groupLabel: '帳戶', sub: 'accounts', subLabel: '帳戶與同步', marker: '近期流水' },
  { group: 'funds', groupLabel: '帳戶', sub: 'liabilities', subLabel: '負債與還款', marker: '還款紀錄' },
  { group: 'flow', groupLabel: '收支', sub: 'ledger', subLabel: '流水', marker: '顯示 24 / 24 筆' },
  { group: 'flow', groupLabel: '收支', sub: 'recurring', subLabel: '固定收支', marker: '每月固定淨額' },
  { group: 'flow', groupLabel: '收支', sub: 'categories', subLabel: '分類', marker: '分類明細' },
  { group: 'flow', groupLabel: '收支', sub: 'cashflow', subLabel: '現金流', marker: '近 6 個月' },
];

interface MobileRoute {
  /** 記住的位置（`mywallet.view`） */
  view: string;
  /** 落在哪個分頁（底部分頁的名字，也是頁首的 h1） */
  tab: string;
  marker: string;
}

/** 手機只有三個分頁，各一頁 */
const MOBILE_ROUTES: MobileRoute[] = [
  { view: 'overview/home', tab: '總覽', marker: '資產組成' },
  { view: 'invest/holdings', tab: '持股', marker: '我的持股' },
  { view: 'funds/accounts', tab: '帳戶', marker: '可動用現金' },
];

/** 只在桌機的頁：手機從這些位置打開（記住的位置、從桌機縮窄）要落在對的那一頁 */
const MOBILE_REDIRECTS: MobileRoute[] = [
  { view: 'overview/ai', tab: '總覽', marker: '資產組成' },
  { view: 'invest/trades', tab: '持股', marker: '我的持股' },
  { view: 'invest/allocation', tab: '持股', marker: '我的持股' },
  { view: 'invest/simulate', tab: '持股', marker: '我的持股' },
  { view: 'funds/liabilities', tab: '帳戶', marker: '可動用現金' },
  { view: 'flow/ledger', tab: '總覽', marker: '資產組成' },
  { view: 'flow/recurring', tab: '總覽', marker: '資產組成' },
  { view: 'flow/categories', tab: '總覽', marker: '資產組成' },
  { view: 'flow/cashflow', tab: '總覽', marker: '資產組成' },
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
      const sidebar = page.getByRole('navigation', { name: '主導覽' });
      await expect(sidebar.locator('[aria-current="page"]')).toHaveCount(1);
      await expect(sidebar.locator('[aria-current="page"]')).toContainText(r.groupLabel);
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

  test('底部只有三個分頁（總覽、持股、帳戶），沒有子頁列；分頁旁邊是頭像（設定），沒有記一筆', async ({ page }) => {
    await openView(page, 'overview/home');
    const tabs = page.getByRole('navigation', { name: '主選單' });
    await expect(tabs.locator('.mx-tabs > button')).toHaveText(['總覽', '持股', '帳戶']);
    await expect(page.getByRole('navigation', { name: '子頁' })).toHaveCount(0);
    // 手機只拿來看資產：記帳在桌機
    await expect(page.getByRole('button', { name: '記一筆' })).toHaveCount(0);
    // 設定從頁首搬到底部右邊；頁首不再有頭像
    await expect(tabs.getByRole('button', { name: '設定' })).toBeVisible();
    await expect(page.locator('.mx-top').getByRole('button', { name: /^設定/ })).toHaveCount(0);
    await tabs.getByRole('button', { name: '設定' }).click();
    await expect(page.getByRole('main', { name: '設定' })).toBeVisible();
  });

  MOBILE_ROUTES.forEach((r, i) => {
    test(`${String(i + 1).padStart(2, '0')} ${r.view}`, async ({ page }) => {
      await openView(page, r.view);
      const tabs = page.getByRole('navigation', { name: '主選單' });
      await expect(tabs.locator('[aria-current="page"]')).toHaveText(r.tab);
      await expect(page.getByRole('heading', { level: 1 })).toHaveText(r.tab);
      await expect(page.locator('main').getByText(r.marker).first()).toBeVisible();
      await shoot(page, `mobile-${String(i + 1).padStart(2, '0')}-${r.view.replace('/', '-')}`);
    });
  });

  test('帳戶頁下半是負債：每筆一張卡', async ({ page }) => {
    await openView(page, 'funds/accounts');
    const debts = page.getByRole('region', { name: '負債' });
    await expect(debts.getByRole('heading', { level: 2, name: '負債' })).toBeVisible();
    await expect(debts.locator('.mx-debt')).toHaveCount(designData.snapshot.liabilities.length);
  });

  MOBILE_REDIRECTS.forEach((r) => {
    test(`桌機才有的 ${r.view} → ${r.tab}`, async ({ page }) => {
      await openView(page, r.view);
      const tabs = page.getByRole('navigation', { name: '主選單' });
      await expect(tabs.locator('[aria-current="page"]')).toHaveText(r.tab);
      await expect(page.locator('main').getByText(r.marker).first()).toBeVisible();
    });
  });

  test('從手機縮窄過來的位置不會被改掉：拉回桌機還在原本那一頁', async ({ page }) => {
    await openView(page, 'flow/cashflow');
    await expect(page.getByRole('navigation', { name: '主選單' }).locator('[aria-current="page"]')).toHaveText('總覽');
    await page.setViewportSize(DESKTOP);
    const sidebar = page.getByRole('navigation', { name: '主導覽' });
    await expect(sidebar.locator('[aria-current="page"]')).toContainText('收支');
    await expect(page.getByRole('navigation', { name: '收支分頁' }).locator('[aria-current="page"]')).toContainText('現金流');
  });
});

test.describe('殼層', () => {
  test('側欄＋內容兩欄；側欄有色調、內容白底，沒有玻璃（不靠模糊分層）', async ({ page }) => {
    await page.setViewportSize(DESKTOP);
    await openView(page, 'overview/home');
    const m = await page.evaluate(() => {
      const cs = (sel: string) => getComputedStyle(document.querySelector(sel)!);
      return {
        columns: cs('.wb-shell').gridTemplateColumns,
        shell: cs('.wb-shell').backgroundColor,
        sidebar: cs('.sb').backgroundColor,
        sidebarBlur: cs('.sb').backdropFilter,
        mainBlur: cs('.wb-main').backdropFilter,
      };
    });
    // 預設 232px 側欄（可拖曳調寬）＋ 內容欄
    const cols = m.columns.split(' ');
    expect(cols).toHaveLength(2);
    expect(cols[0]).toBe('232px');
    expect(m.sidebar).not.toBe(m.shell);
    expect(m.sidebar).not.toBe('rgba(0, 0, 0, 0)');
    expect(m.sidebarBlur).toBe('none');
    expect(m.mainBlur).toBe('none');
  });

  test('側欄每顆鈕都有名字；收成窄軌時群組鈕帶 title', async ({ page }) => {
    await page.setViewportSize(DESKTOP);
    await openView(page, 'overview/home');
    const sidebar = page.getByRole('navigation', { name: '主導覽' });
    const names = async () =>
      sidebar.getByRole('button').evaluateAll((els) => els.map((e) => e.getAttribute('aria-label') ?? (e as HTMLElement).innerText.trim()));
    // 總覽旁邊的「5」是待辦數字；最下面是帳號鈕（設定收在它的選單裡）。行情狀態不在側欄，在頁首
    const expanded = await names();
    expect(expanded[0]).toBe('記一筆');
    expect(expanded.slice(1, 5).map((n) => n.split('\n')[0])).toEqual(['總覽', '投資', '帳戶', '收支']);
    expect(expanded[5]).toMatch(/帳號選單$/);
    expect(expanded).toHaveLength(6);
    await expect(page.locator('.ph .ph-sync')).toHaveAccessibleName(/立即更新$/);

    // 窄軌只剩圖示：群組鈕要有 title（滑過看得到名字），帳號鈕的 title 是顯示名稱
    await openView(page, 'overview/home', { 'mywallet.sidebarWidth': '68' });
    await expect(sidebar).toHaveClass(/is-compact/);
    const titles = await sidebar
      .locator('button[title]')
      .evaluateAll((els) => els.map((e) => e.getAttribute('title')));
    expect(titles.slice(0, 4)).toEqual(['總覽', '投資', '帳戶', '收支']);
    expect(titles.at(-1)).toBe('MyWallet');
    expect(titles).toHaveLength(5);
  });

  test('換群組回到第一個子分頁；子分頁位置會記住', async ({ page }) => {
    await page.setViewportSize(DESKTOP);
    await openView(page, 'overview/home');
    const sidebar = page.getByRole('navigation', { name: '主導覽' });
    await sidebar.getByRole('button', { name: '帳戶' }).click();
    await page.getByRole('navigation', { name: '帳戶分頁' }).getByRole('button', { name: '負債與還款' }).click();
    await expect(page.locator('main').getByText('還款紀錄').first()).toBeVisible();
    await sidebar.getByRole('button', { name: '投資' }).click();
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
      page.getByRole('navigation', { name: '帳戶分頁' }).locator('[aria-current="page"]'),
    ).toContainText('負債與還款');
  });

  test('表格密度寫在 <html data-density>，--rpy 跟著變', async ({ page }) => {
    await page.setViewportSize(DESKTOP);
    for (const [density, rpy] of [
      ['comfortable', '13px'],
      ['standard', '9px'],
      ['compact', '5px'],
    ] as const) {
      await openView(page, 'overview/home', { 'mywallet.density': density });
      const got = await page.evaluate(() => ({
        attr: document.documentElement.dataset.density,
        rpy: getComputedStyle(document.documentElement).getPropertyValue('--rpy').trim(),
      }));
      expect(got).toEqual({ attr: density, rpy });
    }
  });

  test('改版前的子分頁（總覽 › 現金流）帶到新的那一頁；手機沒有收支，落在總覽', async ({ page }) => {
    await openView(page, 'overview/cashflow');
    await expect(page.getByRole('navigation', { name: '收支分頁' }).locator('[aria-current="page"]')).toContainText('現金流');
    await page.setViewportSize(MOBILE);
    await expect(page.getByRole('navigation', { name: '主選單' }).locator('[aria-current="page"]')).toHaveText('總覽');
  });

  test('舊的 總覽 › 目標偏離 併進投資 › 配置；手機沒有配置，落在持股', async ({ page }) => {
    await openView(page, 'overview/drift');
    await expect(page.getByRole('navigation', { name: '投資分頁' }).locator('[aria-current="page"]')).toContainText('配置');
    await page.setViewportSize(MOBILE);
    await expect(page.getByRole('navigation', { name: '主選單' }).locator('[aria-current="page"]')).toHaveText('持股');
  });
});
