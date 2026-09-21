import { expect, test } from '@playwright/test';
import {
  dividendRewardsFixture,
  dividendsFixture,
  expensesFixture,
  historyFixture,
  snapshotFixture,
  statusFixture,
} from './fixtures/snapshot';

const viewports = [
  { name: 'mobile', width: 390, height: 844 },
  { name: 'tablet', width: 768, height: 1024 },
  { name: 'desktop', width: 1280, height: 720 },
] as const;

for (const viewport of viewports) {
  test(`首頁 ${viewport.name} 視覺與 layout smoke`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });

    await page.route('**/api/**', async (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path === '/api/snapshot') {
        await route.fulfill({ json: snapshotFixture });
      } else if (path === '/api/history') {
        await route.fulfill({ json: historyFixture });
      } else if (path === '/api/status') {
        await route.fulfill({ json: statusFixture });
      } else if (path === '/api/dividends') {
        await route.fulfill({ json: dividendsFixture });
      } else if (path === '/api/dividend-rewards') {
        await route.fulfill({ json: dividendRewardsFixture });
      } else if (path === '/api/expenses') {
        await route.fulfill({ json: expensesFixture });
      } else {
        await route.fulfill({ json: { ok: true } });
      }
    });

    const consoleErrors: string[] = [];
    const pageErrors: string[] = [];
    page.on('console', (message) => {
      if (message.type() === 'error') consoleErrors.push(message.text());
    });
    page.on('pageerror', (error) => pageErrors.push(error.message));

    await page.goto('/', { waitUntil: 'networkidle' });
    await expect(page).toHaveTitle('MyWallet · 資產配置');
    await expect(page.getByText('總資產', { exact: true }).first()).toBeVisible();
    await expect(page.getByText('資產配置', { exact: true })).toBeVisible();

    const metrics = await page.evaluate(() => {
      const scroll = document.querySelector('.scroll');
      const bottomTab = document.querySelector('.bottom-tab');
      const sidebar = document.querySelector('.sidebar');
      const rect = (element: Element | null) => {
        if (!element) return null;
        const box = element.getBoundingClientRect();
        return { left: box.left, right: box.right, top: box.top, bottom: box.bottom, width: box.width };
      };
      return {
        documentOverflow: document.documentElement.scrollWidth - window.innerWidth,
        scrollOverflow: scroll ? scroll.scrollWidth - scroll.clientWidth : 0,
        overflowing: Array.from(document.querySelectorAll('*'))
          .map((element) => {
            const box = element.getBoundingClientRect();
            const parentBox = element.parentElement?.getBoundingClientRect();
            return {
              tag: element.tagName,
              className: element.className,
              left: box.left,
              right: box.right,
              width: box.width,
              parent: element.parentElement?.className,
              parentRect: parentBox
                ? { left: parentBox.left, right: parentBox.right, width: parentBox.width }
                : null,
              transform: getComputedStyle(element).transform,
            };
          })
          .filter((item) => item.right > window.innerWidth + 1)
          .slice(0, 10),
        bottomTab: rect(bottomTab),
        sidebar: rect(sidebar),
        bottomButtons: bottomTab ? bottomTab.querySelectorAll('button').length : 0,
      };
    });

    expect(metrics.documentOverflow, JSON.stringify(metrics)).toBeLessThanOrEqual(1);
    expect(metrics.scrollOverflow, JSON.stringify(metrics)).toBeLessThanOrEqual(1);

    const homeScreenshot = await page.screenshot({
      fullPage: false,
      animations: 'disabled',
      path: testInfo.outputPath(`home-${viewport.name}.png`),
    });
    expect(homeScreenshot.byteLength).toBeGreaterThan(1_000);

    if (viewport.width <= 600) {
      expect(metrics.bottomTab).not.toBeNull();
      expect(metrics.bottomTab!.bottom).toBeGreaterThanOrEqual(viewport.height - 1);
      expect(metrics.bottomButtons).toBe(5);
    } else {
      expect(metrics.sidebar).not.toBeNull();
      expect(metrics.sidebar!.right).toBeLessThanOrEqual(viewport.width + 1);
    }

    if (viewport.width <= 600) {
      await page.getByRole('button', { name: '更多分頁' }).click();
      await page.getByRole('menuitem', { name: '消費紀錄' }).click();
    } else {
      await page.getByRole('button', { name: '消費紀錄' }).click();
    }
    await expect(page.getByRole('heading', { name: '消費紀錄' })).toBeVisible();
    await expect(page.getByRole('heading', { name: '消費統計' })).toBeVisible();
    await expect(page.getByRole('heading', { name: '每月支出' })).toBeVisible();
    await expect(page.getByRole('table', { name: '每月支出狀況' })).toBeVisible();
    await expect(page.getByRole('img', { name: 'TWD 消費分類圓餅圖，合計 127,400.00' })).toBeVisible();
    await expect(page.getByText('顯示 1–10，共 12 筆')).toBeVisible();

    const expenseMetrics = await page.evaluate(() => {
      const records = document.querySelector('.expense-records-panel')?.getBoundingClientRect();
      const analytics = document.querySelector('.expense-analytics-panel')?.getBoundingClientRect();
      const monthly = document.querySelector('.expense-monthly-card')?.getBoundingClientRect();
      const totals = document.querySelector('.expense-totals-card')?.getBoundingClientRect();
      const breakdown = document.querySelector('.expense-breakdown-card')?.getBoundingClientRect();
      const scroll = document.querySelector('.scroll');
      return {
        documentOverflow: document.documentElement.scrollWidth - window.innerWidth,
        scrollOverflow: scroll ? scroll.scrollWidth - scroll.clientWidth : 0,
        recordsBottom: records?.bottom ?? 0,
        analyticsTop: analytics?.top ?? 0,
        monthlyTop: monthly?.top ?? 0,
        totalsTop: totals?.top ?? 0,
        breakdownTop: breakdown?.top ?? 0,
      };
    });
    expect(expenseMetrics.documentOverflow, JSON.stringify(expenseMetrics)).toBeLessThanOrEqual(1);
    expect(expenseMetrics.scrollOverflow, JSON.stringify(expenseMetrics)).toBeLessThanOrEqual(1);
    expect(expenseMetrics.analyticsTop).toBeGreaterThanOrEqual(expenseMetrics.recordsBottom - 1);
    if (viewport.width >= 1200) {
      expect(Math.abs(expenseMetrics.monthlyTop - expenseMetrics.totalsTop), JSON.stringify(expenseMetrics)).toBeLessThanOrEqual(1);
      expect(Math.abs(expenseMetrics.monthlyTop - expenseMetrics.breakdownTop), JSON.stringify(expenseMetrics)).toBeLessThanOrEqual(1);
    } else {
      expect(expenseMetrics.totalsTop).toBeGreaterThan(expenseMetrics.monthlyTop);
      expect(expenseMetrics.breakdownTop).toBeGreaterThan(expenseMetrics.totalsTop);
    }
    await expect(page.getByRole('table', { name: '每月支出狀況' }).getByText('平均每筆')).toHaveCount(0);

    const expenseScreenshot = await page.screenshot({
      fullPage: true,
      animations: 'disabled',
      path: testInfo.outputPath(`expenses-${viewport.name}.png`),
    });
    expect(expenseScreenshot.byteLength).toBeGreaterThan(1_000);

    await page.getByRole('button', { name: '下一頁' }).click();
    await expect(page.getByText('顯示 11–12，共 12 筆')).toBeVisible();
    await expect(page.getByText('分頁測試項目 12', { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: '下一頁' })).toBeDisabled();
    await page.getByRole('button', { name: '第 1 頁' }).click();
    await expect(page.getByText('顯示 1–10，共 12 筆')).toBeVisible();

    await page.getByRole('combobox', { name: '年度' }).selectOption('2026');
    await page.getByRole('combobox', { name: '月份' }).selectOption('2026-09');
    await expect(page.getByText('顯示 1–4，共 4 筆')).toBeVisible();
    await expect(page.getByText('日本旅遊住宿', { exact: true })).toBeVisible();
    await expect(page.getByText('分頁測試項目 5', { exact: true })).not.toBeVisible();
    await expect(page.getByRole('table', { name: '每月支出狀況' }).getByText('2026 年 8 月')).toBeVisible();
    await expect(page.getByRole('table', { name: '每月支出狀況' }).getByText('目前查看')).toBeVisible();
    await page.getByRole('combobox', { name: '年度' }).selectOption('');
    await expect(page.getByText('顯示 1–10，共 12 筆')).toBeVisible();

    await page.evaluate(() => {
      const scroll = document.querySelector('.scroll');
      if (scroll) scroll.scrollTop = scroll.scrollHeight;
    });
    const expenseSummaryScreenshot = await page.screenshot({
      fullPage: false,
      animations: 'disabled',
      path: testInfo.outputPath(`expenses-summary-${viewport.name}.png`),
    });
    expect(expenseSummaryScreenshot.byteLength).toBeGreaterThan(1_000);

    await page.getByRole('button', { name: '總覽' }).click();
    await expect(page.getByText('資產配置', { exact: true })).toBeVisible();

    if (viewport.width <= 600) {
      await page.getByRole('button', { name: '持股' }).click();
      await expect(page.getByRole('heading', { name: '台股持股' })).toBeVisible();
      await page.getByRole('button', { name: '總覽' }).click();
      await expect(page.getByText('資產配置', { exact: true })).toBeVisible();
    } else {
      await page.getByRole('button', { name: '設定' }).click();
      await expect(page.getByRole('dialog', { name: '設定' })).toBeVisible();
    }

    expect(consoleErrors, consoleErrors.join('\n')).toEqual([]);
    expect(pageErrors, pageErrors.join('\n')).toEqual([]);

    const screenshot = await page.screenshot({
      fullPage: false,
      animations: 'disabled',
      path: testInfo.outputPath(`interaction-${viewport.name}.png`),
    });
    expect(screenshot.byteLength).toBeGreaterThan(1_000);
  });
}
