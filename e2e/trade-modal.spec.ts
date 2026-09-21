import { expect, test } from '@playwright/test';
import {
  dividendRewardsFixture,
  dividendsFixture,
  historyFixture,
  snapshotFixture,
  statusFixture,
} from './fixtures/snapshot';

const tradeSnapshot = {
  ...snapshotFixture,
  stocks: [
    {
      ...snapshotFixture.stocks[0],
      lots: [
        { id: 'lot-a', shares: 500, cost: 980, broker: 'sinopac' },
        { id: 'lot-b', shares: 300, cost: 1_000, broker: 'cathay' },
      ],
      shares: 800,
      sheets: 0,
    },
  ],
};

const tradesResponse = {
  trades: [],
  summary: {
    count: 0,
    buys: 0,
    sells: 0,
    buyAmount: 0,
    sellAmount: 0,
    feeTotal: 0,
    taxTotal: 0,
    realized: 0,
    realizedYtd: 0,
    realizedPct: null,
    realizedYtdPct: null,
    year: '2026',
  },
};

test('新增交易工作台可一次賣出全部批次並編輯費用', async ({ page }, testInfo) => {
  const consoleErrors: string[] = [];
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(message.text());
  });
  page.on('pageerror', (error) => consoleErrors.push(error.message));

  await page.setViewportSize({ width: 1280, height: 900 });
  await page.route('**/api/**', async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (path === '/api/snapshot') {
      await route.fulfill({ json: tradeSnapshot });
    } else if (path === '/api/history') {
      await route.fulfill({ json: historyFixture });
    } else if (path === '/api/status') {
      await route.fulfill({ json: statusFixture });
    } else if (path === '/api/dividends') {
      await route.fulfill({ json: dividendsFixture });
    } else if (path === '/api/dividend-rewards') {
      await route.fulfill({ json: dividendRewardsFixture });
    } else if (path === '/api/trades' && request.method() === 'GET') {
      await route.fulfill({ json: tradesResponse });
    } else if (path === '/api/trades' && request.method() === 'POST') {
      await route.fulfill({ json: tradeSnapshot });
    } else if (path === '/api/brokers') {
      await route.fulfill({ json: { suggestions: [] } });
    } else if (path === '/api/trades/preview') {
      await route.fulfill({
        json: {
          side: 'sell',
          symbol: '2330',
          shares: 800,
          price: 1_005,
          amount: 804_000,
          fee: 7,
          tax: 3,
          net: 803_990,
          isEtf: false,
          feeRate: 0,
          costBasis: 987.5,
          realized: 13_990,
          realizedPct: 1.77,
          lotShares: null,
          lots: [
            { lotId: 'lot-a', shares: 500, lotShares: 500, costBasis: 980 },
            { lotId: 'lot-b', shares: 300, lotShares: 300, costBasis: 1_000 },
          ],
          warning: '',
        },
      });
    } else {
      await route.fulfill({ json: { ok: true } });
    }
  });

  await page.goto('/', { waitUntil: 'networkidle' });
  await page.getByRole('button', { name: '交易紀錄' }).click();
  await page.getByRole('button', { name: /記一筆交易/ }).click();

  await expect(page.getByRole('heading', { name: '新增交易紀錄' })).toBeVisible();
  await page.getByRole('button', { name: '賣出' }).click();
  await page.getByLabel('賣出哪一檔').selectOption('2330');
  await page.getByRole('button', { name: '全部賣出' }).click();

  const shares = page.getByPlaceholder('例如 1000 或 7335');
  await expect(shares).toHaveValue('800');
  await expect(page.getByText('已分配 800 股 ／ 總股數 800 股')).toBeVisible();

  await page.getByLabel('手續費（留空自動試算）').fill('7');
  await page.getByLabel('證交稅（留空自動試算）').fill('3');
  await expect(page.getByText('804,000', { exact: true })).toBeVisible();
  await expect(page.getByText('803,990', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: '記錄交易' })).toBeEnabled();

  await page.screenshot({
    animations: 'disabled',
    path: testInfo.outputPath('trade-modal-desktop.png'),
  });

  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByRole('heading', { name: '新增交易紀錄' })).toBeVisible();
  await expect(shares).toBeVisible();
  await expect(page.getByLabel('手續費（留空自動試算）')).toBeVisible();
  await page.screenshot({
    animations: 'disabled',
    path: testInfo.outputPath('trade-modal-mobile.png'),
  });

  expect(consoleErrors).toEqual([]);
});
