/**
 * 資金 › 負債 › 展開卡片 › 刷卡明細：清單版面（篩選片不折行、金額靠右等寬、整頁不橫捲）
 * 與匯入到收支的請求形狀。桌機 1440×900 ＋ 手機 390×844。
 *
 * 要順便存截圖：`SHOTS_DIR=/some/dir E2E_PORT=1443 npx playwright test e2e/card-transactions.spec.ts`
 */
import path from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { DESIGN_IDS, DESIGN_NOW, DESIGN_TIMEZONE, designData } from './fixtures/design-data';
import { collectPageErrors, fulfillJson, mockApi, type MockApi } from './fixtures/mock-api';
import type { CardTransaction, CardTransactionsResponse } from '../src/types';

const SHOTS_DIR = process.env.SHOTS_DIR ? path.resolve(process.env.SHOTS_DIR) : '';

test.use({ locale: 'zh-TW', timezoneId: DESIGN_TIMEZONE, contextOptions: { reducedMotion: 'reduce' } });

const MERCHANTS = ['全聯福利中心', 'LINEPAY*路易莎咖啡', '台灣大車隊', 'UBER EATS', '好市多 COSTCO 內湖店', '統一超商 7-ELEVEN 新湖店', 'AMAZON MARKETPLACE'];

function rows(): CardTransaction[] {
  const out: CardTransaction[] = [];
  for (let i = 0; i < 40; i++) {
    const day = 20 - (i % 20);
    const month = i < 20 ? '09' : '08';
    const unposted = i < 6;
    const foreign = i % 13 === 6;
    out.push({
      id: `tx-${i}`,
      date: `2026-${month}-${String(day).padStart(2, '0')}`,
      time: unposted ? '12:34' : null,
      postingDate: null,
      merchant: MERCHANTS[i % MERCHANTS.length]!,
      amount: i === 9 ? -350 : 120 + i * 37,
      currency: 'TWD',
      foreignAmount: foreign ? 19.99 : null,
      foreignCurrency: foreign ? 'USD' : null,
      card: '1204',
      status: unposted ? 'unposted' : 'posted',
      imported: i === 12,
      blocked: unposted ? '未入帳，入帳後再匯入' : i === 9 ? '退款不匯入' : null,
      possibleDuplicate: i === 14,
    });
  }
  return out;
}

const RESPONSE: CardTransactionsResponse = {
  ok: true,
  linked: true,
  source: 'esun',
  label: '玉山銀行信用卡',
  supported: true,
  fetchedAt: new Date(DESIGN_NOW).getTime() / 1000 - 47,
  partial: false,
  items: rows(),
  categories: ['餐飲聚會', '交通通勤', '其他'],
};

let api: MockApi;
let errors: string[];
let imported: unknown = null;

test.beforeEach(({ page }) => {
  errors = collectPageErrors(page);
  imported = null;
});

test.afterEach(() => {
  expect(api.unmocked, '有請求沒被 mock 到').toEqual([]);
  expect(errors, errors.join('\n')).toEqual([]);
});

async function openModal(page: Page, size: { width: number; height: number }) {
  const data = structuredClone(designData);
  data.snapshot.liabilityLinks = {
    [DESIGN_IDS.card]: { source: 'esun', key: 'esun:card:TWD', label: '玉山銀行信用卡', state: 'active', lastSyncedAt: null, lastAppliedAmount: null },
  };
  api = await mockApi(page, data, {
    overrides: {
      [`GET /api/card-sync/transactions/${DESIGN_IDS.card}`]: (route) => fulfillJson(route, RESPONSE),
      [`POST /api/card-sync/transactions/${DESIGN_IDS.card}/import`]: async (route, request) => {
        imported = request.postDataJSON();
        await fulfillJson(route, { ok: true, imported: 2, skipped: 0, remaining: 0, error: null, items: RESPONSE.items, fetchedAt: RESPONSE.fetchedAt, partial: false });
      },
    },
  });
  await page.clock.setFixedTime(DESIGN_NOW);
  await page.setViewportSize(size);
  await page.addInitScript(() => localStorage.setItem('mywallet.view', 'funds/liabilities'));
  await page.goto('/', { waitUntil: 'networkidle' });
  const card = designData.snapshot.liabilities.find((l) => l.id === DESIGN_IDS.card)!;
  // 桌機是負債表的一列、手機是負債清單的一張；點一下展開明細與動作
  await page.locator('.fd-lrow, .mx-debt-sum', { hasText: card.institution }).first().click();
  await page.getByRole('button', { name: '刷卡明細' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('region', { name: '2026 年 9 月' })).toBeVisible();
  return dialog;
}

async function checkLayout(page: Page) {
  const dialog = page.getByRole('dialog');
  // 篩選片的字：一行，不折成兩行（截圖裡「未入帳 69」曾經折成兩行）
  const labels = dialog.getByRole('radiogroup', { name: '顯示' }).locator('.fm-seg-label');
  const lines = await labels.evaluateAll((els) =>
    els.map((e) => Math.round(e.getBoundingClientRect().height / parseFloat(getComputedStyle(e).lineHeight || '0') || 0)),
  );
  const heights = await labels.evaluateAll((els) => els.map((e) => e.getBoundingClientRect().height));
  for (const h of heights) expect(h, `篩選片字高 ${heights.join(',')}／${lines.join(',')}`).toBeLessThan(24);
  // 金額靠右、等寬
  const amt = dialog.locator('.ctx-amt').first();
  await expect(amt).toHaveCSS('text-align', 'right');
  expect(await amt.evaluate((e) => getComputedStyle(e).fontVariantNumeric)).toContain('tabular-nums');
  // 不橫捲
  const overflow = await dialog.locator('.modal-body').evaluate((e) => e.scrollWidth - e.clientWidth);
  expect(overflow).toBeLessThanOrEqual(1);
}

for (const [label, size] of [
  ['桌機', { width: 1440, height: 900 }],
  ['手機', { width: 390, height: 844 }],
] as const) {
  test(`${label}：版面，勾選匯入到收支`, async ({ page }) => {
    const dialog = await openModal(page, size);
    await checkLayout(page);
    if (SHOTS_DIR) await page.screenshot({ path: path.join(SHOTS_DIR, `ctx-${label}.png`) });

    await dialog.getByRole('checkbox', { name: '勾選 2026 年 8 月 可匯入的消費' }).click();
    await expect(dialog.getByRole('button', { name: /匯入 \d+ 筆到收支/ })).toBeVisible();
    if (SHOTS_DIR) await page.screenshot({ path: path.join(SHOTS_DIR, `ctx-${label}-picked.png`) });
    await dialog.getByRole('combobox', { name: '匯入的分類' }).selectOption('餐飲聚會');
    await dialog.getByRole('button', { name: /匯入 \d+ 筆到收支/ }).click();
    await expect(dialog.getByText(/已匯入 2 筆到收支/)).toBeVisible();
    const body = imported as { ids: string[]; category: string };
    expect(body.category).toBe('餐飲聚會');
    // 8 月的可匯入列：沒有未入帳（都在 9 月）、排除已匯入(12)、收支可能已記(14)
    expect(body.ids.sort()).toEqual(
      RESPONSE.items.filter((t) => t.date.startsWith('2026-08') && !t.blocked && !t.imported && !t.possibleDuplicate).map((t) => t.id).sort(),
    );
  });
}
