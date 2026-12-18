/**
 * 投資 › 持股／交易／配置／模擬（桌機 1440×900、手機 390×844）：篩選、年份、
 * 展開列、列尾工具（刪除）、⋯ 選單、彈出視窗。資料是設計稿資料集。
 *
 * 順便存截圖：`SHOTS_DIR=/some/dir E2E_PORT=1442 npx playwright test e2e/invest.spec.ts`
 */
import path from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { DESIGN_NOW, DESIGN_TIMEZONE, designData } from './fixtures/design-data';
import {
  collectPageErrors,
  fulfillJson,
  mockApi,
  type MockApi,
  type MockApiOptions,
  type RouteHandler,
} from './fixtures/mock-api';
import type { BrokerDeal, Trade } from '../src/types';

const SHOTS_DIR = process.env.SHOTS_DIR ? path.resolve(process.env.SHOTS_DIR) : '';

test.use({
  locale: 'zh-TW',
  timezoneId: DESIGN_TIMEZONE,
  contextOptions: { reducedMotion: 'reduce' },
});

const DESKTOP = { width: 1440, height: 900 };
const MOBILE = { width: 390, height: 844 };

let api: MockApi;
let errors: string[];

test.beforeEach(async ({ page }) => {
  errors = collectPageErrors(page);
  await page.clock.setFixedTime(DESIGN_NOW);
});

test.afterEach(() => {
  expect(api.unmocked, '有請求沒被 mock 到').toEqual([]);
  expect(errors, errors.join('\n')).toEqual([]);
});

async function openView(
  page: Page,
  view: string,
  size: { width: number; height: number },
  opts: MockApiOptions = {},
  data = designData,
) {
  api = await mockApi(page, data, opts);
  await page.setViewportSize(size);
  await page.addInitScript((v) => localStorage.setItem('mywallet.view', v), view);
  await page.goto('/', { waitUntil: 'networkidle' });
}

async function shoot(page: Page, name: string) {
  if (!SHOTS_DIR) return;
  await page.waitForTimeout(400);
  await page.screenshot({ path: path.join(SHOTS_DIR, `${name}.png`), animations: 'disabled' });
}

/** 故意回 4xx／5xx 的測試：瀏覽器會印「Failed to load resource」，那是預期的，從錯誤清單拿掉 */
const allowHttpStatus = (...codes: number[]) => {
  const re = new RegExp(`status of (${codes.join('|')})`);
  errors.splice(0, errors.length, ...errors.filter((e) => !re.test(e)));
};

/** 刪除端點：回 `{ ok: true }`（之後重抓的列表照舊，這裡只驗證有打出去） */
const deleted = (key: string): Record<string, RouteHandler> => ({ [key]: (route) => fulfillJson(route, { ok: true }) });

const readOnly = { ...designData, snapshot: { ...designData.snapshot, capabilities: { brokerActions: false, edit: false, remoteSync: false } } };

test.describe('桌機 投資 › 交易', () => {
  test('永豐當日成交併入交易表，保留來源且不混入記帳統計', async ({ page }) => {
    const deal: BrokerDeal = {
      id: 'sinopac-example', broker: 'sinopac', date: '2026-09-22', ts: 1790042400,
      side: 'buy', symbol: '2330', shares: 1000, price: 100, orderLot: 'Common',
    };
    let deals: BrokerDeal[] = [];
    await openView(page, 'invest/trades', DESKTOP, {
      overrides: {
        'GET /api/broker-deals': (route) => fulfillJson(route, { deals }),
        'POST /api/broker-deals/sinopac/sync': (route) => {
          deals = [deal];
          return fulfillJson(route, { added: 1, deals });
        },
      },
    });
    await page.getByRole('button', { name: '同步紀錄' }).click();
    const table = page.getByRole('table', { name: '交易紀錄' });
    const brokerRow = table.locator('.iv-tt-row.broker-deal-row');
    await expect(brokerRow).toHaveCount(1);
    await expect(brokerRow).toContainText('2330');
    await expect(brokerRow).toContainText('1,000');
    await expect(brokerRow).toContainText('永豐成交');
    await expect(brokerRow.locator('.f')).toHaveText('—');
    await expect(brokerRow.getByRole('button', { name: /刪除/ })).toHaveCount(0);
    await brokerRow.click();
    await expect(page.locator('.iv-tt-detail')).toContainText('整股');
    await expect(page.getByText('永豐券商成交', { exact: true })).toHaveCount(0);
    await expect(page.locator('.ps-actions').getByRole('button', { name: '同步紀錄' })).toBeVisible();
    await expect(page.locator('.iv-tt .iv-foot')).toContainText('顯示 8 / 8 筆');
    if (SHOTS_DIR) await page.locator('.iv-tt').screenshot({ path: path.join(SHOTS_DIR, 'broker-deals-list.png'), animations: 'disabled' });
    await expect(page.locator('.ps-stat').nth(1)).toContainText('7 筆');
    const filter = page.getByRole('group', { name: '篩選買賣' });
    await filter.getByRole('button', { name: '賣出' }).click();
    await expect(brokerRow).toHaveCount(0);
    await expect(page.locator('.iv-tt .iv-foot')).toContainText('顯示 1 / 8 筆');
    await filter.getByRole('button', { name: '買進' }).click();
    await expect(brokerRow).toHaveCount(1);
  });

  test('永豐查詢失敗保留記帳列，重新讀取後成交併入同表', async ({ page }) => {
    const deal: BrokerDeal = {
      id: 'sinopac-saved', broker: 'sinopac', date: '2026-09-22', ts: 1790042400,
      side: 'sell', symbol: '2603', shares: 37, price: 100, orderLot: 'Odd',
    };
    let reads = 0;
    let syncCalls = 0;
    await openView(page, 'invest/trades', DESKTOP, {
      overrides: {
        'GET /api/broker-deals': (route) => {
          reads += 1;
          return fulfillJson(route, { deals: reads === 1 ? [] : [deal] });
        },
        'POST /api/broker-deals/sinopac/sync': (route) => {
          syncCalls += 1;
          return fulfillJson(route, { detail: '尚未登入永豐' }, 502);
        },
      },
    });
    const card = page.locator('.iv-tt');
    await expect(card.locator('.iv-tt-row')).toHaveCount(7);
    await expect(card.locator('.broker-deal-row')).toHaveCount(0);

    await page.getByRole('button', { name: '同步紀錄' }).click();
    await expect(card.getByRole('alert')).toContainText('尚未登入永豐');
    if (SHOTS_DIR) await card.screenshot({ path: path.join(SHOTS_DIR, 'broker-deals-error.png'), animations: 'disabled' });
    expect(syncCalls).toBe(1);
    await card.getByRole('button', { name: '重新讀取紀錄' }).click();
    await expect(card.locator('.broker-deal-row')).toContainText('2603');
    await expect(card.locator('.iv-tt-row')).toHaveCount(8);
    expect(syncCalls).toBe(1);
    allowHttpStatus(502);
  });

  test('永豐成交讀取失敗能重試，仍顯示已讀到的記帳列', async ({ page }) => {
    let reads = 0;
    await openView(page, 'invest/trades', DESKTOP, {
      overrides: {
        'GET /api/broker-deals': (route) => {
          reads += 1;
          return reads === 1
            ? fulfillJson(route, { detail: '暫時無法讀取成交紀錄' }, 503)
            : fulfillJson(route, { deals: [] });
        },
      },
    });
    const card = page.locator('.iv-tt');
    await expect(card.getByRole('alert')).toContainText('暫時無法讀取成交紀錄');
    await expect(card.locator('.iv-tt-row')).toHaveCount(7);
    await card.getByRole('button', { name: '重新讀取', exact: true }).click();
    await expect(card.getByRole('alert')).toHaveCount(0);
    await expect(card.locator('.broker-deals-toolbar')).toHaveCount(0);
    await expect(card.locator('.iv-tt-row')).toHaveCount(7);
    allowHttpStatus(503);
  });

  test('摘要列是今年的筆數／手續費／已實現；買賣篩選，底部筆數跟著變', async ({ page }) => {
    await openView(page, 'invest/trades', DESKTOP);
    // 主數字是今年已實現損益；筆數（買幾賣幾）與費用在次要數字
    await expect(page.locator('.ps-label')).toHaveText('今年已實現損益');
    await expect(page.locator('.ps-value')).toHaveText('+NT$8,420');
    await expect(page.locator('.ps-stat').nth(1)).toContainText('7 筆');
    await expect(page.locator('.ps-stat').nth(1)).toContainText('買 6 · 賣 1');
    await expect(page.locator('.ps-stat').nth(2)).toContainText('手續費＋交易稅');
    // 淨額與已實現直接成欄
    await expect(page.locator('.iv-tt-row', { hasText: '2603' }).locator('.r')).toContainText('+NT$8,420');
    await expect(page.locator('.iv-tt-row')).toHaveCount(7);
    await expect(page.locator('.iv-tt .iv-foot')).toContainText('顯示 7 / 7 筆');
    await expect(page.locator('.iv-tt .iv-foot')).toContainText('淨投入 NT$612,400');
    // 金額：買負賣正、中性墨色
    await expect(page.locator('.iv-tt-row').nth(1).locator('.a')).toHaveText('+NT$99,000');
    // 中性墨色 = 主文字色 token（不套漲跌色；跟著主題與深淺色換，不寫死色碼）
    const { color, ink } = await page.locator('.iv-tt-row').nth(1).locator('.a').evaluate((el) => {
      const probe = document.createElement('span');
      probe.style.color = 'var(--ink)';
      document.body.append(probe);
      const ink = getComputedStyle(probe).color;
      probe.remove();
      return { color: getComputedStyle(el).color, ink };
    });
    expect(color).toBe(ink);
    await shoot(page, 'desktop-trades');

    const seg = page.getByRole('group', { name: '篩選買賣' });
    await seg.getByRole('button', { name: '賣出' }).click();
    await expect(page.locator('.iv-tt-row')).toHaveCount(1);
    await expect(page.locator('.iv-tt .iv-foot')).toContainText('顯示 1 / 7 筆');
    await seg.getByRole('button', { name: '買進' }).click();
    await expect(page.locator('.iv-tt-row')).toHaveCount(6);
    // 只有今年的資料：沒有年份步進器
    await expect(page.getByRole('group', { name: '年份' })).toHaveCount(0);
  });

  test('點一列展開實收、已實現與成本價；列尾刪除會講清楚不還原', async ({ page }) => {
    await openView(page, 'invest/trades', DESKTOP, { overrides: deleted('DELETE /api/trades/:id') });
    const sell = page.locator('.iv-tt-row', { hasText: '2603' });
    await sell.click();
    await expect(sell).toHaveAttribute('aria-expanded', 'true');
    const detail = page.locator('.iv-tt-detail');
    await expect(detail).toContainText('實收');
    await expect(detail).toContainText('NT$98,562');
    await expect(detail).toContainText('+NT$8,420');
    await expect(detail).toContainText('交易稅');
    await expect(detail).toContainText('永豐證券');
    await sell.hover();
    await shoot(page, 'desktop-trades-expanded');

    await sell.getByRole('button', { name: /刪除 2026-09-12 2603/ }).click();
    const dlg = page.getByRole('alertdialog');
    await expect(dlg).toContainText('不會還原持股或現金');
    await dlg.getByRole('button', { name: '確定刪除' }).click();
    await expect(dlg).toHaveCount(0);
    expect(api.requests.some((r) => r.startsWith('DELETE /api/trades/'))).toBe(true);
  });

  test('⋯ → 累計統計；有往年紀錄時出現年份步進器', async ({ page }) => {
    const old: Trade = { ...designData.trades!.trades[0]!, id: 'trd-2025', date: '2025-11-03', ts: 1_762_000_000 };
    const data = { ...designData, trades: { ...designData.trades!, trades: [...designData.trades!.trades, old] } };
    await openView(page, 'invest/trades', DESKTOP, {}, data);
    const years = page.getByRole('group', { name: '年份' });
    await expect(years).toContainText('2026');
    await expect(years.getByRole('button', { name: '下一年' })).toBeDisabled();
    await years.getByRole('button', { name: '上一年' }).click();
    await expect(page.locator('.ps-label')).toHaveText('2025 年已實現損益');
    await expect(page.locator('.iv-tt-row')).toHaveCount(1);

    await page.getByRole('button', { name: '更多動作' }).click();
    await page.getByRole('menuitem', { name: '累計統計' }).click();
    const dlg = page.getByRole('dialog', { name: '交易統計' });
    await expect(dlg).toContainText('累計交易稅');
    await expect(dlg.getByRole('row')).toHaveCount(3); // 表頭 ＋ 2026 ＋ 2025
    await shoot(page, 'desktop-trades-stats');
  });

  test('唯讀（雲端沒開寫入）：沒有刪除鈕', async ({ page }) => {
    await openView(page, 'invest/trades', DESKTOP, {}, readOnly);
    await expect(page.locator('.iv-tt-row')).toHaveCount(7);
    await expect(page.locator('.iv-tt-row .row-tools')).toHaveCount(0);
  });

  test('刪除撞到 409：提示並重新整理，不當成一般錯誤', async ({ page }) => {
    await openView(page, 'invest/trades', DESKTOP, {
      overrides: {
        'DELETE /api/trades/:id': (route) => fulfillJson(route, { detail: '資料已被其他裝置更新' }, 409),
      },
    });
    const row = page.locator('.iv-tt-row', { hasText: '2330' });
    await row.hover();
    await row.getByRole('button', { name: /刪除 2026-09-18 2330/ }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: '確定刪除' }).click();
    await expect(page.getByRole('alertdialog')).toHaveCount(0);
    await expect(page.locator('.wb-toast')).toContainText('資料已被其他裝置更新');
    await expect(page.locator('.iv-tt .wb-inline-notice.err')).toHaveCount(0);
    await expect(page.locator('.iv-tt-row')).toHaveCount(7);
    allowHttpStatus(409);
  });

  test('讀取失敗：摘要列與合計是「—」，不是 0，也不說「還沒有交易紀錄」', async ({ page }) => {
    await openView(page, 'invest/trades', DESKTOP, {
      overrides: { 'GET /api/trades': (route) => fulfillJson(route, { detail: '後端忙線中' }, 500) },
    });
    await expect(page.locator('.iv-tt .wb-inline-notice.err')).toContainText('後端忙線中');
    await expect(page.locator('.ps-value')).toHaveText('—');
    await expect(page.locator('.ps-stat').nth(0)).toContainText('—');
    await expect(page.locator('.iv-tt .iv-foot')).not.toContainText(/\d/);
    await expect(page.getByText(/還沒有交易紀錄/)).toHaveCount(0);
    allowHttpStatus(500);
  });
});

test.describe('桌機 投資 › 配置', () => {
  test('摘要列偏離（--warn）、要搬多少、70 / 30；調整目標、⋯ 再平衡試算', async ({ page }) => {
    await openView(page, 'invest/allocation', DESKTOP);
    await expect(page.locator('.ps-label')).toHaveText('台股超配');
    const big = page.locator('.iv-pp');
    await expect(big).toHaveText('+3.6pp');
    await expect(big).toHaveClass(/warn/);
    await expect(page.locator('.ps-stat').first()).toContainText('NT$68,680');
    await expect(page.locator('.ps-stat').first()).toContainText('建議賣出台股');
    await expect(page.locator('.ps-stat').nth(1)).toContainText('70 / 30');
    await expect(page.getByText('類別配置')).toBeVisible();
    // 每一類一列：狀態、差多少錢
    const stock = page.getByRole('group', { name: '台股' });
    await expect(stock).toContainText('超配 +3.6pp');
    await expect(stock).toContainText('比目標多 NT$68,680 · 建議賣出');
    await expect(page.locator('.rb-row').first()).toContainText('2330');
    await shoot(page, 'desktop-targets');

    await page.getByRole('button', { name: '調整目標' }).click();
    await expect(page.getByRole('dialog', { name: '目標配置' })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0);

    await page.getByRole('button', { name: '更多動作' }).click();
    await page.getByRole('menuitem', { name: '再平衡試算' }).click();
    const sim = page.getByRole('dialog', { name: '再平衡試算' });
    await expect(sim).toContainText('目前偏離最大的是台股 +3.6pp');
    await sim.getByRole('button', { name: '套用建議' }).click();
    await expect(sim).toContainText('調整之後各類都落在目標');
    await shoot(page, 'desktop-targets-sim');
  });

  test('在列上調目標：現金自動、即時預覽、儲存送四個鍵；取消還原', async ({ page }) => {
    let body: Record<string, unknown> | null = null;
    await openView(page, 'invest/allocation', DESKTOP, {
      overrides: {
        'POST /api/targets': async (route) => {
          body = route.request().postDataJSON();
          await fulfillJson(route, designData.snapshot);
        },
      },
    });
    const stock = page.getByRole('group', { name: '台股' });
    const cash = page.getByRole('group', { name: '現金' });
    const list = page.getByRole('region', { name: '再平衡建議' });
    await expect(cash.getByRole('textbox')).toHaveCount(0);
    await expect(cash).toContainText('自動');

    const plus = stock.getByRole('button', { name: '台股目標加 1%' });
    for (let i = 0; i < 4; i++) await plus.click();
    await expect(stock.getByLabel('台股目標（%）')).toHaveValue('74');
    await expect(cash).toContainText('26%');
    await expect(stock).toContainText('已達標');
    await expect(page.locator('.tgb-save')).toContainText('台股 70 → 74%、現金 30 → 26%');
    // 逐檔建議是照已存的目標算的：草稿期間先收起來
    await expect(list.locator('.rb-row')).toHaveCount(0);
    await shoot(page, 'desktop-targets-draft');

    await page.getByRole('button', { name: '取消' }).click();
    await expect(stock.getByLabel('台股目標（%）')).toHaveValue('70');
    await expect(list.locator('.rb-row').first()).toContainText('2330');

    await page.getByRole('button', { name: '＋ 海外股' }).click();
    await page.getByLabel('海外股目標（%）').fill('10');
    await page.getByRole('button', { name: '儲存目標' }).click();
    await expect(page.locator('.tgb-save')).toHaveCount(0);
    expect(body).toMatchObject({ stock: 70, usStock: 10, crypto: 0, cash: 20 });

    // 右卡標題列的「試算」開再平衡試算
    await list.getByRole('button', { name: '試算' }).click();
    await expect(page.getByRole('dialog', { name: '再平衡試算' })).toBeVisible();
  });

  test('一整頁：目標配置 → 資產配置 → 再平衡監控；標題與目標比例不重複', async ({ page }) => {
    await openView(page, 'invest/allocation', DESKTOP);
    const headings = await page.locator('.alloc-page h2').allTextContents();
    expect(headings).toEqual(['類別配置', '再平衡建議', '資產配置', '再平衡監控']);
    // 目標比例只在摘要列講一次（再平衡監控標題旁的那一行在配置頁不顯示）
    await expect(page.locator('.rbm .wb-card-meta')).toBeHidden();
    // 區塊不是外框卡片
    for (const sel of ['.alloc', '.rbm', '.iv-tg-cats', '.iv-tg-rb']) {
      expect(await page.locator(sel).first().evaluate((el) => getComputedStyle(el).borderTopWidth)).toBe('0px');
    }
    await expect(page.getByRole('region', { name: '資產配置分析' })).toBeVisible();
    await page.getByRole('region', { name: '再平衡監控' }).scrollIntoViewIfNeeded();
    await shoot(page, 'desktop-allocation-bottom');
  });

  test('沒設目標：沒有摘要列、空狀態的設定目標開目標視窗；沒有試算', async ({ page }) => {
    const off = {
      ...designData,
      snapshot: { ...designData.snapshot, rebalance: { ...designData.snapshot.rebalance, enabled: false } },
    };
    await openView(page, 'invest/allocation', DESKTOP, {}, off);
    // 沒設目標就沒有代表數字：不放摘要列，直接是空狀態
    await expect(page.locator('.ps')).toHaveCount(0);
    await expect(page.getByRole('button', { name: '調整目標' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: '更多動作' })).toHaveCount(0);
    await page.getByRole('button', { name: '設定目標' }).click();
    await expect(page.getByRole('dialog', { name: '目標配置' })).toBeVisible();
  });
});

test.describe('桌機 投資 › 持股', () => {
  test('摘要列：市值、未實現、今日、已領息；整寬無框表；合計列展開全部賣出試算', async ({ page }) => {
    await openView(page, 'invest/holdings', DESKTOP);
    const summary = page.getByRole('region', { name: '持股市值' });
    await expect(summary.locator('.ps-value')).toContainText('NT$');
    await expect(summary.locator('.ps-stat')).toHaveCount(3);
    await expect(summary.locator('.ps-stat').nth(0)).toContainText('未實現損益');
    await expect(summary.locator('.ps-stat').nth(1)).toContainText('今日');
    await expect(summary.locator('.ps-stat').nth(2)).toContainText('累計已領息');
    // 一顆主要動作；同步庫存是次要鈕，其餘在 ⋯
    await expect(summary.locator('.pill.primary')).toHaveText('新增持股');
    await expect(summary.getByRole('button', { name: '同步庫存' })).toBeVisible();
    // 沒有舊的 eyebrow／hero 與外框卡片
    await expect(page.locator('.wb-eyebrow, .wb-hero')).toHaveCount(0);
    const table = page.locator('.ht.iv-ht');
    await expect(table).not.toHaveClass(/wb-card/);
    expect(await table.evaluate((el) => getComputedStyle(el).borderTopWidth)).toBe('0px');
    await expect(table.locator('.ht-row')).toHaveCount(7);
    expect(await table.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
    await shoot(page, 'desktop-holdings');

    await table.locator('.ht-total').click();
    await expect(page.getByRole('row', { name: '全部賣出試算' })).toContainText('實收淨額');
    await shoot(page, 'desktop-holdings-sell');
    await page.getByRole('button', { name: '更多動作' }).click();
    await expect(page.getByRole('menuitem', { name: '收起全部賣出試算' })).toBeVisible();
    await page.keyboard.press('Escape');

    await table.locator('.ht-row', { hasText: '2330' }).click();
    await expect(page.getByRole('dialog', { name: /2330/ })).toBeVisible();
  });

  test('持股只看 %：摘要列的未實現與今日改成報酬率，市值遮住', async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem('mywallet.hideHoldingAmounts', '1'));
    await openView(page, 'invest/holdings', DESKTOP);
    const summary = page.getByRole('region', { name: '持股市值' });
    await expect(summary.locator('.ps-stat').nth(0).locator('dd')).toHaveText(/^[+−-]?\d+\.\d+%$/);
    await expect(summary.locator('.ps-value')).not.toContainText(/\d/);
  });
});

test.describe('桌機 投資 › 模擬', () => {
  test('摘要列是期末預估；動過滑桿才出現「重設為現況」；曲線｜假設兩欄', async ({ page }) => {
    await openView(page, 'invest/simulate', DESKTOP);
    const summary = page.getByRole('region', { name: /10 年後預估總市值/ });
    await expect(summary.locator('.ps-value')).toContainText('NT$');
    await expect(summary.locator('.ps-stat')).toHaveCount(4);
    await expect(page.getByRole('button', { name: '重設為現況' })).toHaveCount(0);
    await expect(page.getByRole('group', { name: '成長曲線' })).toBeVisible();
    await expect(page.getByRole('group', { name: '假設' })).toBeVisible();
    await shoot(page, 'desktop-simulate');

    await page.getByLabel('模擬年數').fill('20');
    await expect(page.getByRole('region', { name: /20 年後預估總市值/ })).toBeVisible();
    await page.getByRole('button', { name: '重設為現況' }).click();
    await expect(page.getByRole('region', { name: /10 年後預估總市值/ })).toBeVisible();
  });
});

test.describe('手機', () => {
  test('持股圓點：一開始沒有選取；滑到哪一段就報哪一檔，放開後對應的列看得見；排序與方向分開', async ({ page }) => {
    await openView(page, 'invest/holdings', MOBILE);
    const bar = page.getByRole('img', { name: /^總資產分布：台積電 31\.1%/ });
    const tip = page.locator('.mx-spread-tip');
    // 預設沒有選取：圓點都是圓的、提示框收著（位置留著）
    await expect(tip).toHaveClass(/is-none/);
    await expect(tip).toBeHidden();
    await expect(page.locator('.mx-spread-bar')).not.toHaveClass(/has-active/);
    await expect(page.locator('.mx-spread-bar .mx-dots-grp.on')).toHaveCount(0);
    // 底下只剩「前三大」；不再講一顆是總資產的幾 %
    await expect(page.locator('.mx-spread-foot')).not.toContainText('一顆是');
    await expect(page.locator('.mx-spread-foot')).toContainText('前三大佔');
    const box = (await bar.boundingBox())!;
    await page.mouse.move(box.x + box.width * 0.1, box.y + 50);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width * 0.36, box.y + 50, { steps: 4 });
    await expect(tip).toHaveText('長榮10.8%');
    await expect(tip).not.toHaveClass(/is-none/);
    await expect(page.locator('.mx-spread-bar')).toHaveClass(/has-active/);
    await page.mouse.up();
    await expect(page.locator('.mx-hold-item.is-picked')).toHaveCount(1);
    await expect(page.locator('.mx-hold-item.is-picked')).toContainText('長榮');
    await expect(page.locator('.mx-hold-item.is-picked')).toBeInViewport();

    await page.getByRole('button', { name: '依市值排序，目前由大到小' }).click();
    await expect(page.locator('.mx-hold-item').first()).toContainText('大立光');
    await page.getByRole('button', { name: '排序：市值' }).click();
    await page.getByRole('menuitemradio', { name: '未實現損益' }).click();
    await expect(page.getByRole('button', { name: '依未實現損益排序，目前由大到小' })).toBeVisible();
    await expect(page.locator('.mx-hold-item').first()).toContainText('台積電');
  });

  test.describe('觸控', () => {
    test.use({ hasTouch: true });
    /** 真的觸控（滑鼠拖完會補一個 click，手指不會） */
    const swipe = async (page: Page, from: [number, number], to: [number, number]) => {
      const cdp = await page.context().newCDPSession(page);
      const send = (type: 'touchStart' | 'touchMove' | 'touchEnd', p?: [number, number]) =>
        cdp.send('Input.dispatchTouchEvent', { type, touchPoints: p ? [{ x: p[0], y: p[1] }] : [] });
      await send('touchStart', from);
      for (let i = 1; i <= 8; i++) {
        await send('touchMove', [from[0] + ((to[0] - from[0]) * i) / 8, from[1] + ((to[1] - from[1]) * i) / 8]);
        await page.waitForTimeout(16);
      }
      await send('touchEnd');
    };

    test('持股圓點：手指滑完放開，那一列看得到、刻度也還在；從刻度上捲頁不改選取', async ({ page }) => {
      await openView(page, 'invest/holdings', MOBILE);
      const tip = page.locator('.mx-spread-tip');
      const box = (await page.locator('.mx-spread-bar').boundingBox())!;
      const y = box.y + 45;
      await swipe(page, [box.x + box.width * 0.85, y], [box.x + box.width * 0.85, y - 160]);
      await expect.poll(() => page.locator('main').evaluate((el) => el.scrollTop)).toBeGreaterThan(60);
      // 捲頁不改選取：還是沒有選取
      await expect(tip).toHaveClass(/is-none/);
      await expect(page.locator('.mx-spread-bar .mx-dots-grp.on')).toHaveCount(0);
      await expect(page.locator('.is-picked')).toHaveCount(0);

      await page.locator('main').evaluate((el) => el.scrollTo(0, 0));
      // 第 4 組：一開始在分頁列後面
      const seg = (await page.locator('.mx-spread-bar .mx-dots-grp').nth(3).boundingBox())!;
      await swipe(page, [box.x + 10, y], [seg.x + seg.width / 2, y]);
      const row = page.locator('.mx-hold-item.is-picked');
      await expect(row).toHaveCount(1);
      const name = (await tip.locator('.t').textContent())!;
      await expect(row).toContainText(name);
      const bar = (await page.locator('.mx-tabbar').boundingBox())!;
      await expect.poll(async () => { const r = (await row.boundingBox())!; return r.y + r.height; }).toBeLessThanOrEqual(bar.y);
      expect((await tip.boundingBox())!.y).toBeGreaterThanOrEqual(60);
      await tip.tap();
      await expect(page.getByRole('dialog', { name: new RegExp(name) })).toBeVisible();
    });

    test('持股圓點：點哪一段，提示框的箭頭就落在那一段裡', async ({ page }) => {
      await openView(page, 'invest/holdings', MOBILE);
      const segs = page.locator('.mx-spread-bar .mx-dots-grp');
      const n = await segs.count();
      expect(n).toBeGreaterThan(3);
      for (let i = 0; i < n; i++) {
        const box = (await segs.nth(i).boundingBox())!;
        await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height - 4);
        await expect(segs.nth(i)).toHaveClass(/ on/);
        const arrow = () => page.locator('.mx-spread-tip').evaluate((el) =>
          el.getBoundingClientRect().left + parseFloat(getComputedStyle(el, '::before').left));
        await expect.poll(async () => { const x = await arrow(); return x >= box.x && x <= box.x + box.width; }).toBe(true);
      }
    });

    for (const size of [MOBILE, { width: 320, height: 640 }]) {
      test(`持股圓點：輕點不捲頁，${size.width} 寬同一個位置再點一下就取消，不會按到別的東西`, async ({ page }) => {
        await openView(page, 'invest/holdings', size);
        const main = page.locator('main');
        const lit = page.locator('.mx-hold-item.is-picked');
        // 這兩檔的列一開始在畫面外：會想捲過去的正是它們
        for (const i of [3, 4]) {
          const box = (await page.locator('.mx-spread-bar .mx-dots-grp').nth(i).boundingBox())!;
          const at = [box.x + box.width / 2, box.y + box.height - 4] as const;
          await page.touchscreen.tap(...at);
          await expect(lit).toHaveCount(1);
          // 等一下再看：平滑捲動會晚一點才開始
          await page.waitForTimeout(400);
          expect(await main.evaluate((el) => el.scrollTop)).toBe(0);
          await page.touchscreen.tap(...at);
          await expect(lit).toHaveCount(0);
          // 再點一次同一段：收回沒有選取的樣子（圓點不拉長、提示框收起來）
          await expect(page.locator('.mx-spread-tip')).toHaveClass(/is-none/);
          await expect(page.locator('.mx-spread-bar .mx-dots-grp.on')).toHaveCount(0);
          await expect(page.locator('[role="dialog"], [role="menu"]')).toHaveCount(0);
          expect(await main.evaluate((el) => el.scrollTop)).toBe(0);
        }
      });
    }
  });

  for (const width of [320, 360, 430]) {
    test(`持股在 ${width} 寬不橫捲，金額沒有被切掉`, async ({ page }) => {
      for (const [view, cells] of [['invest/holdings', '.mx-hold-body :is(.mv, .pl)']] as const) {
        await openView(page, view, { width, height: 800 });
        await expect(page.locator(cells).first()).toBeVisible();
        expect(await page.locator('main').evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
        const cut = await page.locator(cells).evaluateAll((els) =>
          els.filter((el) => el.scrollWidth - el.clientWidth > 1 || el.getBoundingClientRect().right > window.innerWidth - 12).length);
        expect(cut).toBe(0);
      }
    });
  }

  test('持股：八個字的 ETF 名稱寫得完，走勢讓位；市值欄剛好等於最長的金額', async ({ page }) => {
    const data = structuredClone(designData);
    data.snapshot.stocks[1]!.name = '群益台灣精選高息';
    for (const width of [390, 360, 320]) {
      await openView(page, 'invest/holdings', { width, height: 800 }, {}, data);
      const long = page.locator('.mx-hold-item', { hasText: '群益台灣精選高息' });
      await expect(long).toBeVisible();
      await page.evaluate(() => document.fonts.ready);
      expect(await page.locator('.mx-hold-body .name').evaluateAll((els) => els.filter((el) => el.scrollWidth > el.clientWidth).length)).toBe(0);
      // 走勢的右緣對齊成一欄；讓位時只會變窄或整個收到第二行，不會壓到名稱
      const marks = await page.locator('.mx-hold-item').evaluateAll((rows) => rows.map((row) => {
        const [name, mid] = ['.name', '.mid'].map((q) => row.querySelector(q)!.getBoundingClientRect());
        return { shown: mid!.top < name!.bottom, right: Math.round(mid!.right), gap: mid!.left - name!.right };
      }));
      const shown = marks.filter((m) => m.shown);
      expect(shown.length).toBeGreaterThanOrEqual(marks.length - 1);
      expect(new Set(shown.map((m) => m.right)).size).toBe(1);
      expect(Math.min(...shown.map((m) => m.gap))).toBeGreaterThanOrEqual(7);
      const spare = await page.locator('.mx-hold-body .mv').evaluateAll((els) => Math.min(...els.map((el) => {
        const text = document.createRange();
        text.selectNodeContents(el);
        return el.getBoundingClientRect().width - text.getBoundingClientRect().width;
      })));
      expect(spare).toBeGreaterThanOrEqual(0);
      expect(spare).toBeLessThan(2);
    }
  });

  test('持股：無框清單', async ({ page }) => {
    await openView(page, 'invest/holdings', MOBILE);
    await expect(page.locator('.mx-hold-item')).toHaveCount(7);
    await expect(page.locator('.mx-hold-weight')).toHaveText([
      '31.1%', '10.8%', '8.4%', '7.2%', '6.9%', '6.8%', '2.4%',
    ]);
    expect(await page.locator('.mx-hold-item').first().evaluate((el) => getComputedStyle(el).borderTopWidth)).toBe('0px');
    await shoot(page, 'mobile-holdings');
  });
});
