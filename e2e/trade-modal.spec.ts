import { expect, test } from '@playwright/test';
import type { Snapshot, TradePreview, TradesResponse } from '../src/types';
import { collectPageErrors, fulfillJson, mockApi, type MockApi } from './fixtures/mock-api';
import {
  dividendRewardsFixture,
  dividendsFixture,
  historyFixture,
  snapshotFixture,
  statusFixture,
} from './fixtures/snapshot';

const tradeSnapshot: Snapshot = {
  ...snapshotFixture,
  stocks: [
    {
      ...snapshotFixture.stocks[0]!,
      lots: [
        { id: 'lot-a', shares: 500, cost: 980, broker: 'sinopac' },
        { id: 'lot-b', shares: 300, cost: 1_000, broker: 'cathay' },
      ],
      shares: 800,
      sheets: 0,
    },
  ],
};

const tradesResponse: TradesResponse = {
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

const sellPreview: TradePreview = {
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
};

let api: MockApi;
let errors: string[];

test.beforeEach(async ({ page }) => {
  errors = collectPageErrors(page);
  api = await mockApi(
    page,
    {
      snapshot: tradeSnapshot,
      history: historyFixture,
      status: statusFixture,
      dividends: dividendsFixture,
      dividendRewards: dividendRewardsFixture,
      trades: tradesResponse,
    },
    {
      overrides: {
        'POST /api/trades': (route) => fulfillJson(route, tradeSnapshot),
        'POST /api/trades/preview': (route) => fulfillJson(route, sellPreview),
      },
    },
  );
});

test.afterEach(() => {
  expect(api.unmocked, '有請求沒被 mock 到').toEqual([]);
  expect(errors, errors.join('\n')).toEqual([]);
});

test('新增交易工作台可一次賣出全部批次並編輯費用', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto('/', { waitUntil: 'networkidle' });
  await page.getByRole('navigation', { name: '主導覽' }).getByRole('button', { name: '投資', exact: true }).click();
  await page.getByRole('navigation', { name: '投資分頁' }).getByRole('button', { name: '交易紀錄' }).click();
  // 交易紀錄頁照設計稿不放按鈕；記一筆從窄軌的「＋」開
  await page.getByRole('navigation', { name: '主導覽' }).getByRole('button', { name: '記一筆' }).click();

  const dialog = page.getByRole('dialog', { name: '記一筆' });
  await expect(dialog).toBeVisible();
  await dialog.getByRole('radio', { name: '賣出' }).click();
  // 賣出從持股挑：打代號 → 清單選那一檔
  await dialog.getByRole('combobox', { name: '股票' }).fill('2330');
  await dialog.getByRole('option', { name: /2330/ }).click();
  await dialog.getByRole('button', { name: '全部賣出' }).click();

  const shares = dialog.getByLabel('股數', { exact: true });
  await expect(shares).toHaveValue('800');
  await expect(dialog.getByText('已分配 800 股 ／ 總股數 800 股')).toBeVisible();

  // 手續費／證交稅預設是後端試算的唯讀值，「修改」後才可手填
  await dialog.getByRole('button', { name: '修改手續費' }).click();
  await dialog.getByLabel('手續費', { exact: true }).fill('7');
  await dialog.getByRole('button', { name: '修改證交稅' }).click();
  await dialog.getByLabel('證交稅', { exact: true }).fill('3');
  await expect(dialog.getByText('NT$804,000', { exact: true })).toBeVisible();
  await expect(dialog.getByText('+NT$803,990', { exact: true })).toBeVisible();
  await expect(dialog.getByRole('button', { name: '儲存' })).toBeEnabled();
  expect(api.requests).toContain('POST /api/trades/preview');

  await page.screenshot({
    animations: 'disabled',
    path: testInfo.outputPath('trade-modal-desktop.png'),
  });

  // 跨過 720px 殼層會整個換成手機版，但 modal 的掛載點在殼層外面 —— 填到一半的表單要還在
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(dialog).toBeVisible();
  await expect(shares).toBeVisible();
  await expect(shares).toHaveValue('800');
  await expect(dialog.getByLabel('手續費', { exact: true })).toHaveValue('7');
  await page.screenshot({
    animations: 'disabled',
    path: testInfo.outputPath('trade-modal-mobile.png'),
  });
});
