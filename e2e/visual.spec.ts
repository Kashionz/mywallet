import { expect, test, type Page } from '@playwright/test';
import { collectPageErrors, mockApi, type MockApi } from './fixtures/mock-api';
import {
  dividendRewardsFixture,
  dividendsFixture,
  expensesFixture,
  historyFixture,
  snapshotFixture,
  statusFixture,
} from './fixtures/snapshot';

/**
 * 殼層 smoke：三種寬度下版面不破、兩層導覽走得到收支流水與設定。
 *
 * 2026-12 改版：桌機殼層是側欄＋內容欄，min-width 1080px。1280 放得下（殼層貼齊視窗、
 * 不橫捲）；768 比 1080 窄 —— 設計上是**殼層自己在 .wb 裡橫向捲動**（欄位不壓縮），
 * 所以檢查的是整份文件沒有被撐開。
 */
const SHELL_MIN = 1080;
const viewports = [
  { name: 'mobile', width: 390, height: 844 },
  { name: 'tablet', width: 768, height: 1024 },
  { name: 'desktop', width: 1280, height: 720 },
] as const;

let api: MockApi;
let errors: string[];

test.beforeEach(async ({ page }) => {
  errors = collectPageErrors(page);
  api = await mockApi(page, {
    snapshot: snapshotFixture,
    history: historyFixture,
    status: statusFixture,
    dividends: dividendsFixture,
    dividendRewards: dividendRewardsFixture,
    expenses: expensesFixture,
  });
  // 收支 › 流水一次看一個月（本月），fixture 的消費在 2026-09：時間固定在那個月
  await page.clock.setFixedTime(new Date('2026-09-22T12:00:00+08:00'));
});

test.afterEach(() => {
  expect(api.unmocked, '有請求沒被 mock 到').toEqual([]);
  expect(errors, errors.join('\n')).toEqual([]);
});

const isMobile = (width: number) => width <= 720;

async function gotoView(page: Page, width: number, group: string, sub: string) {
  if (isMobile(width)) {
    await page.getByRole('navigation', { name: '主選單' }).getByRole('button', { name: group, exact: true }).click();
    await page.getByRole('navigation', { name: '子頁' }).getByRole('button', { name: sub, exact: true }).click();
  } else {
    await page.getByRole('navigation', { name: '主導覽' }).getByRole('button', { name: group, exact: true }).click();
    // 桌機的子分頁鈕後面帶筆數（「流水 4」），名稱要容許那一段
    await page
      .getByRole('navigation', { name: `${group}分頁` })
      .getByRole('button', { name: new RegExp(`^${sub}(\\s+\\d+)?$`) })
      .click();
  }
}

for (const viewport of viewports) {
  test(`首頁 ${viewport.name} 視覺與 layout smoke`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });

    await page.goto('/', { waitUntil: 'networkidle' });
    await expect(page).toHaveTitle('MyWallet · 資產配置');
    // 桌機是首頁摘要的「淨資產」標題，手機是 hero 的「淨資產 · TWD」
    await expect(page.getByRole('heading', { name: /^淨資產/ }).first()).toBeVisible();

    const metrics = await page.evaluate(() => {
      const rect = (element: Element | null) => {
        if (!element) return null;
        const box = element.getBoundingClientRect();
        return { left: box.left, right: box.right, top: box.top, bottom: box.bottom, width: box.width };
      };
      const tabbar = document.querySelector('.m-tabbar');
      const content = document.querySelector('.m-content');
      const wb = document.querySelector('.wb');
      return {
        documentOverflow: document.documentElement.scrollWidth - window.innerWidth,
        mobileContentOverflow: content ? content.scrollWidth - content.clientWidth : 0,
        tabbar: rect(tabbar),
        tabbarButtons: tabbar ? tabbar.querySelectorAll('button').length : 0,
        sidebar: rect(document.querySelector('.sb')),
        shellWidth: document.querySelector('.wb-shell')?.getBoundingClientRect().width ?? 0,
        wbScrolls: wb ? wb.scrollWidth > wb.clientWidth : false,
      };
    });

    // 文件本身永遠不被撐開：手機是單欄，桌機的橫捲發生在 .wb 裡面
    expect(metrics.documentOverflow, JSON.stringify(metrics)).toBeLessThanOrEqual(1);

    await page.screenshot({
      fullPage: false,
      animations: 'disabled',
      path: testInfo.outputPath(`home-${viewport.name}.png`),
    });

    if (isMobile(viewport.width)) {
      expect(metrics.mobileContentOverflow, JSON.stringify(metrics)).toBeLessThanOrEqual(1);
      expect(metrics.tabbar).not.toBeNull();
      expect(metrics.tabbar!.bottom).toBeGreaterThanOrEqual(viewport.height - 1);
      // 4 個群組 tab ＋ 中間的記一筆
      expect(metrics.tabbarButtons).toBe(5);
    } else {
      // 側欄貼左、預設寬度（可拖曳，最窄 180px）
      expect(metrics.sidebar?.left).toBe(0);
      expect(metrics.sidebar?.width, JSON.stringify(metrics)).toBeGreaterThanOrEqual(180);
      // 放得下 1080 就貼齊視窗、不橫捲；放不下就在 .wb 裡橫捲，欄位不壓縮
      const fits = viewport.width >= SHELL_MIN;
      expect(metrics.shellWidth, JSON.stringify(metrics)).toBeCloseTo(Math.max(viewport.width, SHELL_MIN), 0);
      expect(metrics.wbScrolls, JSON.stringify(metrics)).toBe(!fits);
    }

    // 收支 › 流水
    await gotoView(page, viewport.width, '收支', '流水');
    await expect(page.getByRole('region', { name: '流水', exact: true })).toBeVisible();
    // 手機是卡片清單（標題跟「支出」徽章同一行），桌面是表格 —— 用子字串比對兩邊都認得
    await expect(page.locator('main').getByText('日本旅遊住宿').first()).toBeVisible();
    expect(api.requests).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/^GET \/api\/expenses\?/),
        expect.stringMatching(/^GET \/api\/incomes/),
        expect.stringMatching(/^GET \/api\/recurring-expenses/),
      ]),
    );

    // 固定收支拆成另一個子分頁
    await gotoView(page, viewport.width, '收支', '固定收支');
    await expect(page.getByRole('region', { name: '固定收支', exact: true })).toBeVisible();

    await page.screenshot({
      fullPage: false,
      animations: 'disabled',
      path: testInfo.outputPath(`cashflow-${viewport.name}.png`),
    });

    if (isMobile(viewport.width)) {
      await gotoView(page, viewport.width, '投資', '持股');
      await expect(page.getByText('點一列看股數、均價、現價與 7 日走勢')).toBeVisible();
    }

    // 設定是整頁（2026-12 起不是對話框）：桌機在內容欄，手機自己一整頁
    // 手機是 hero 的齒輪；桌機收在側欄左下的帳號選單
    if (isMobile(viewport.width)) {
      await page.getByRole('button', { name: '設定', exact: true }).click();
    } else {
      await page.getByRole('button', { name: /帳號選單/ }).click();
      await page.getByRole('menuitem', { name: /^設定/ }).click();
    }
    await expect(page.getByRole('main', { name: /^設定/ })).toBeVisible();

    await page.screenshot({
      fullPage: false,
      animations: 'disabled',
      path: testInfo.outputPath(`interaction-${viewport.name}.png`),
    });
  });
}
