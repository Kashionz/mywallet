/**
 * 投資 › 持股／交易／股息／配置／模擬（桌機 1440×900、手機 390×844）：篩選、年份、
 * 展開列、列尾工具（刪除／領取／丟棄）、⋯ 選單、彈出視窗。資料是設計稿資料集。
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

test.describe('桌機 投資 › 股息', () => {
  test('摘要列合計／已領／待領；待領在上；展開看入帳帳戶', async ({ page }) => {
    await openView(page, 'invest/dividends', DESKTOP);
    await expect(page.locator('.ps-label')).toHaveText('今年股息');
    await expect(page.locator('.ps-value')).toHaveText('NT$12,500');
    await expect(page.locator('.ps-stat').nth(1)).toContainText('待領 · 2 筆');
    const rows = page.locator('.iv-dt-row');
    await expect(rows).toHaveCount(4);
    await expect(rows.nth(0)).toContainText('2330');
    await expect(rows.nth(0)).toContainText('7.00');
    await expect(rows.nth(0)).toContainText('待領');
    await expect(rows.nth(0)).toContainText('09/25');
    await expect(rows.nth(3)).toContainText('已領');
    await expect(page.locator('.iv-dt .iv-foot')).toContainText('2026 合計');
    await shoot(page, 'desktop-dividends');

    await rows.nth(2).click();
    await expect(page.locator('.iv-dt-detail')).toContainText('國泰世華');
  });

  test('列尾：領取開入帳視窗、丟棄與刪除要確認；登記股利', async ({ page }) => {
    await openView(page, 'invest/dividends', DESKTOP, {
      overrides: { ...deleted('DELETE /api/dividend-rewards/:id'), ...deleted('DELETE /api/dividends/:id') },
    });
    const pending = page.locator('.iv-dt-row', { hasText: '2412' });
    await pending.hover();
    await shoot(page, 'desktop-dividends-hover');
    await pending.getByRole('button', { name: '領取' }).click();
    await expect(page.getByRole('dialog', { name: /領取「中華電」/ })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0);

    await pending.hover();
    await pending.getByRole('button', { name: '丟棄 2412 待領' }).click();
    const confirm = page.getByRole('alertdialog');
    await expect(confirm).toContainText('不會動到現金');
    await confirm.getByRole('button', { name: '確定刪除' }).click();
    await expect(confirm).toHaveCount(0);
    expect(api.requests.some((r) => r.startsWith('DELETE /api/dividend-rewards/'))).toBe(true);

    const received = page.locator('.iv-dt-row', { hasText: '2882' });
    await received.hover();
    await received.getByRole('button', { name: /刪除 2026-08-05 2882/ }).click();
    await expect(page.getByRole('alertdialog')).toContainText('都不會還原');
    await page.getByRole('alertdialog').getByRole('button', { name: '取消' }).click();

    await page.getByRole('button', { name: '登記股利' }).click();
    await expect(page.getByRole('dialog', { name: '新增待領' })).toBeVisible();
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
  test('永豐成交併入手機交易清單，唯讀時可展開但不能刪除', async ({ page }) => {
    const deal: BrokerDeal = {
      id: 'sinopac-mobile', broker: 'sinopac', date: '2026-09-22', ts: 1790042400,
      side: 'buy', symbol: '2330', shares: 1000, price: 100, orderLot: 'Common',
    };
    await openView(page, 'invest/trades', MOBILE, {}, {
      ...readOnly, brokerDeals: { deals: [deal] },
    });
    const card = page.locator('.iv-m');
    const row = card.locator('.iv-mt-row.broker-deal-row');
    await expect(row).toHaveCount(1);
    await expect(row).toContainText('2330');
    await row.click();
    await expect(card.locator('.iv-mt-broker-detail')).toContainText('整股');
    await expect(card.locator('.iv-mt-broker-detail')).toContainText('券商未提供');
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(card.getByRole('button', { name: '同步紀錄' })).toHaveCount(0);
    expect(await card.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
    if (SHOTS_DIR) await row.screenshot({ path: path.join(SHOTS_DIR, 'broker-deals-mobile.png'), animations: 'disabled' });
  });

  test('交易：篩選、點列開明細、⋯ 有累計統計', async ({ page }) => {
    await openView(page, 'invest/trades', MOBILE);
    await expect(page.locator('.iv-m .m-card-title').getByRole('button', { name: '同步紀錄' })).toBeVisible();
    await expect(page.getByText('永豐券商成交', { exact: true })).toHaveCount(0);
    expect(await page.locator('.iv-m').evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
    await expect(page.locator('.iv-mt-row')).toHaveCount(7);
    await expect(page.locator('.iv-mt-row').first()).toContainText('100 股 @ NT$1,150');
    await expect(page.locator('.iv-m .m-card-foot')).toContainText('顯示 7 / 7 筆');
    await shoot(page, 'mobile-trades');
    await page.getByRole('group', { name: '篩選買賣' }).getByRole('button', { name: '賣出' }).click();
    await expect(page.locator('.iv-mt-row')).toHaveCount(1);
    await expect(page.locator('.iv-m .m-card-foot')).toContainText('顯示 1 / 7 筆');

    await page.getByRole('button', { name: /2603 長榮 明細/ }).click();
    const sheet = page.getByRole('dialog', { name: '2603 長榮 賣出' });
    await expect(sheet).toContainText('已實現');
    await expect(sheet).toContainText('+NT$8,420');
    await expect(sheet.getByRole('button', { name: '刪除這筆紀錄' })).toBeVisible();
    await shoot(page, 'mobile-trade-sheet');
    await sheet.getByRole('button', { name: '刪除這筆紀錄' }).click();
    await expect(page.getByRole('alertdialog')).toContainText('不會還原持股或現金');
    await page.getByRole('alertdialog').getByRole('button', { name: '取消' }).click();
    // 取消 = 什麼都沒變：回到剛剛那張交易明細，不是連明細一起關掉
    await expect(page.getByRole('alertdialog')).toHaveCount(0);
    await expect(sheet).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(sheet).toHaveCount(0);

    await page.getByRole('button', { name: '更多動作' }).click();
    await expect(page.getByRole('menuitem', { name: '累計統計' })).toBeVisible();
  });

  test('目標：兩條目標條、再平衡建議；⋯ 調整目標與再平衡試算', async ({ page }) => {
    await openView(page, 'invest/allocation', MOBILE);
    await expect(page.locator('.iv-mg-title')).toContainText('70 / 30');
    await expect(page.locator('.iv-mg .tgb-row')).toHaveCount(2);
    await expect(page.getByRole('group', { name: '台股' })).toContainText('比目標多 NT$68,680 · 建議賣出');
    expect(await page.locator('.iv-mg').evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    await expect(page.locator('.iv-mrb .rb-foot')).toContainText('合計賣出');
    await shoot(page, 'mobile-targets');
    await page.getByRole('button', { name: '更多動作' }).click();
    await expect(page.getByRole('menuitem', { name: '調整目標' })).toBeVisible();
    await page.getByRole('menuitem', { name: '再平衡試算' }).click();
    await expect(page.getByRole('dialog', { name: '再平衡試算' })).toBeVisible();
  });

  test('目標：直接在列上調、儲存列黏在 tab bar 上方、儲存送四個鍵', async ({ page }) => {
    let body: Record<string, unknown> | null = null;
    await openView(page, 'invest/allocation', MOBILE, {
      overrides: {
        'POST /api/targets': async (route) => {
          body = route.request().postDataJSON();
          await fulfillJson(route, designData.snapshot);
        },
      },
    });
    const stock = page.getByRole('group', { name: '台股' });
    const plus = stock.getByRole('button', { name: '台股目標加 1%' });
    // 觸控目標 40px
    expect((await plus.boundingBox())!.height).toBeGreaterThanOrEqual(40);
    for (let i = 0; i < 4; i++) await plus.click();
    await expect(page.locator('.iv-mg-title')).toContainText('74 / 26');
    await expect(page.getByRole('group', { name: '現金' })).toContainText('26%');
    await expect(page.locator('.iv-mrb .rb-row')).toHaveCount(0);

    // 儲存列看得到，而且沒有被 tab bar 蓋住
    const save = page.locator('.tgb-save');
    await expect(save).toBeInViewport({ ratio: 1 });
    const bar = (await page.locator('.m-tabbar').boundingBox())!;
    const box = (await save.boundingBox())!;
    expect(box.y + box.height).toBeLessThanOrEqual(bar.y);
    await shoot(page, 'mobile-targets-draft');

    await save.getByRole('button', { name: '儲存目標' }).click();
    await expect(save).toHaveCount(0);
    expect(body).toMatchObject({ stock: 74, usStock: 0, crypto: 0, cash: 26 });
    await expect(page.locator('.iv-mrb .rb-row').first()).toContainText('2330');
  });

  test('配置：目標配置、資產配置分析、再平衡監控都在，單欄不橫捲', async ({ page }) => {
    await openView(page, 'invest/allocation', MOBILE);
    await expect(page.getByRole('region', { name: '類別配置' })).toBeVisible();
    await expect(page.getByRole('region', { name: '再平衡建議' })).toBeVisible();
    await expect(page.getByRole('region', { name: '資產配置分析' })).toHaveCount(1);
    await expect(page.getByRole('region', { name: '再平衡監控' })).toHaveCount(1);
    expect(await page.locator('.iv-mstack').evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    await page.getByRole('region', { name: '再平衡監控' }).scrollIntoViewIfNeeded();
    await shoot(page, 'mobile-allocation-bottom');
  });

  test('持股與模擬：無框清單；模擬的期末預估黏在上面', async ({ page }) => {
    await openView(page, 'invest/holdings', MOBILE);
    await expect(page.locator('.mh-row')).toHaveCount(7);
    expect(await page.locator('.mh').evaluate((el) => getComputedStyle(el).borderTopWidth)).toBe('0px');
    await shoot(page, 'mobile-holdings');
    await page.getByRole('navigation', { name: '子頁' }).getByRole('button', { name: '模擬' }).click();
    await expect(page.locator('.sim.is-mobile .sim-kpi')).toHaveCount(4);
    await expect(page.locator('.sim-sticky-bar')).toBeVisible();
    await shoot(page, 'mobile-simulate');
  });

  test('股息：點待領開明細 → 領取；⋯ 登記股利', async ({ page }) => {
    await openView(page, 'invest/dividends', MOBILE);
    await expect(page.locator('.iv-md-row')).toHaveCount(4);
    await expect(page.locator('.iv-md-row').first()).toContainText('每股 NT$7.00 × 500');
    await expect(page.locator('.iv-m .m-card-foot')).toContainText('今年合計');
    await shoot(page, 'mobile-dividends');

    await page.getByRole('button', { name: /2330 台積電 待領/ }).click();
    const sheet = page.getByRole('dialog', { name: '2330 台積電 股息' });
    await expect(sheet).toContainText('預計發放');
    await shoot(page, 'mobile-dividend-sheet');
    await sheet.getByRole('button', { name: '領取' }).click();
    await expect(page.getByRole('dialog', { name: /領取「台積電」/ })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0);

    await page.getByRole('button', { name: '更多動作' }).click();
    await page.getByRole('menuitem', { name: '登記股利' }).click();
    await expect(page.getByRole('dialog', { name: '新增待領' })).toBeVisible();
  });
});
