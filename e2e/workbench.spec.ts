/**
 * 工作台畫面的互動：投資 › 持股（排序、明細彈窗、賣出試算）、帳戶 › 帳戶與同步
 * （帳戶清單切換帳戶、篩選收支）、手機個股明細（點列 → 底部彈出 → 加碼帶入記一筆）。
 *
 * 2026-12 改版：頁面主數字在摘要列（PageSummary 的 `.ps-value`），隱藏總額的眼睛在
 * 頁首（PageHeader 右側），名稱跟著群組（投資「市值」、帳戶「可動用現金」、收支「本月淨流入」）。
 */
import path from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { DESIGN_NOW, DESIGN_TIMEZONE, designData } from './fixtures/design-data';
import { collectPageErrors, mockApi, type MockApi } from './fixtures/mock-api';

const SHOTS_DIR = process.env.SHOTS_DIR ? path.resolve(process.env.SHOTS_DIR) : '';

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

async function openView(page: Page, view: string, size: { width: number; height: number }) {
  await page.setViewportSize(size);
  await page.addInitScript((v) => localStorage.setItem('mywallet.view', v), view);
  await page.goto('/', { waitUntil: 'networkidle' });
}

async function shoot(page: Page, name: string) {
  if (!SHOTS_DIR) return;
  await page.waitForTimeout(400);
  await page.screenshot({ path: path.join(SHOTS_DIR, `${name}.png`), animations: 'disabled' });
}

const DESKTOP = { width: 1320, height: 864 };
const MOBILE = { width: 390, height: 844 };

const codesInTable = (page: Page) =>
  page.locator('.ht-row .c-sym .code').allInnerTexts();

/** 頁首眼睛的名稱：「隱藏」＋這個群組的總額是什麼 */
const EYE: Record<string, string> = { invest: '隱藏市值', funds: '隱藏可動用現金', flow: '隱藏本月淨流入' };

test.describe('頁首金額隱私', () => {
  for (const view of ['invest/holdings', 'funds/accounts', 'funds/liabilities', 'flow/ledger']) {
    test(`${view}：摘要列主數字跟著眼睛隱藏，重載後維持設定，再按恢復`, async ({ page }) => {
      await openView(page, view, DESKTOP);
      const big = page.locator('.ps-value');
      await expect(big).toContainText('NT$');
      const amount = await big.innerText();
      const title = await big.getAttribute('title');
      const eye = page.locator('.ph-actions').getByRole('button', { name: EYE[view.split('/')[0]!]! });

      await eye.click();
      await expect(eye).toHaveAttribute('aria-pressed', 'true');
      await expect(big).toHaveText('••••••已隱藏');
      await expect(big).not.toHaveAttribute('title');

      await page.reload({ waitUntil: 'networkidle' });
      await expect(big).toHaveText('••••••已隱藏');
      await expect(big).not.toHaveAttribute('title');
      await eye.click();
      await expect(big).toHaveText(amount);
      if (title !== null) await expect(big).toHaveAttribute('title', title);
    });
  }

  test('切換投資與帳戶、切換帳戶與子頁時，主數字維持隱藏', async ({ page }) => {
    await openView(page, 'invest/holdings', DESKTOP);
    await page.getByRole('button', { name: '隱藏市值' }).click();
    await page.getByRole('navigation', { name: '主導覽' }).getByRole('button', { name: '帳戶', exact: true }).click();
    await expect(page.locator('.ps-value')).toHaveText('••••••已隱藏');
    await page.getByRole('button', { name: /永豐證券/ }).click();
    const detail = page.getByRole('region', { name: '永豐證券 · 交割戶 3302' });
    await expect(detail).toBeVisible();
    await expect(page.locator('.ps-value')).toHaveText('••••••已隱藏');
    // 選中帳戶的餘額也是總額類數字，一起遮
    await expect(detail.locator('.fd-fig.main dd')).toHaveText('••••••已隱藏');
    await page.getByRole('navigation', { name: '帳戶分頁' }).getByRole('button', { name: '負債與還款' }).click();
    await expect(page.locator('.ps-value')).toHaveText('••••••已隱藏');
    await expect(page.locator('.ps-value')).not.toHaveAttribute('title');
  });
});

test.describe('投資 › 持股', () => {
  for (const width of [1320, 1440, 1920]) {
    for (const view of ['invest/holdings', 'overview/home']) {
      test(`${view}：${width} 寬移除今日損益後，欄寬均衡、沒有空欄且表頭對齊`, async ({ page }) => {
        await openView(page, view, { width, height: 900 });
        const table = page.getByRole('table', { name: '持股明細' });
        await expect(table.getByRole('columnheader', { name: '今日損益' })).toHaveCount(0);
        const metrics = await table.evaluate((el) => {
          const head = Array.from(el.querySelectorAll('.ht-head > [role="columnheader"]')).map((c) => c.getBoundingClientRect());
          const row = Array.from(el.querySelectorAll('.ht-row:first-child > [role="cell"]')).map((c) => c.getBoundingClientRect());
          return {
            headCount: head.length,
            rowCount: row.length,
            ratio: Math.max(...head.map((c) => c.width)) / Math.min(...head.map((c) => c.width)),
            gaps: head.slice(1).map((c, i) => c.left - head[i]!.right),
            alignment: row.map((c, i) => Math.abs(c.right - head[i]!.right)),
            overflow: el.scrollWidth - el.clientWidth,
          };
        });
        expect(metrics.headCount).toBe(view === 'invest/holdings' ? 9 : 8);
        expect(metrics.rowCount).toBe(metrics.headCount);
        // 舊版只讓首尾兩欄吃剩餘寬度，最寬欄會超過最窄欄的三倍。
        expect(metrics.ratio, JSON.stringify(metrics)).toBeLessThanOrEqual(2.2);
        for (const gap of metrics.gaps) expect(gap).toBeCloseTo(10, 0);
        for (const offset of metrics.alignment) expect(offset).toBeLessThanOrEqual(1);
        expect(metrics.overflow).toBeLessThanOrEqual(1);
        await shoot(page, `holdings-spacing-${view.replace('/', '-')}-${width}`);
      });
    }
  }

  test('頁首的眼睛可隱藏並重新顯示摘要列市值', async ({ page }) => {
    await openView(page, 'invest/holdings', DESKTOP);
    const value = page.locator('.ps-value');
    const eye = page.locator('.ph-actions').getByRole('button', { name: '隱藏市值' });
    // 眼睛只有頁首那一顆，摘要列的動作列不重複放
    await expect(page.locator('.ps-actions .totals-eye')).toHaveCount(0);
    await expect(value).toContainText('NT$');
    const visibleValue = await value.innerText();

    await eye.click();
    await expect(eye).toHaveAttribute('aria-pressed', 'true');
    await expect(value).toContainText('••••••');
    await expect(value).not.toContainText(visibleValue);

    await eye.click();
    await expect(eye).toHaveAttribute('aria-pressed', 'false');
    await expect(value).toHaveText(visibleValue);
  });

  test('表頭排序：預設市值降冪、同欄反轉、換欄降冪、均價不能點', async ({ page }) => {
    await openView(page, 'invest/holdings', DESKTOP);
    await expect(page.getByRole('columnheader', { name: '市值 ↓' })).toHaveAttribute('aria-sort', 'descending');
    expect(await codesInTable(page)).toEqual(['2330', '2603', '0050', '2882', '2454', '2412', '3008']);

    await page.getByRole('button', { name: '股數', exact: true }).click();
    expect(await codesInTable(page)).toEqual(['2882', '2603', '2412', '0050', '2330', '2454', '3008']);
    await page.getByRole('button', { name: '股數 ↓' }).click();
    await expect(page.getByRole('columnheader', { name: '股數 ↑' })).toHaveAttribute('aria-sort', 'ascending');
    expect((await codesInTable(page))[0]).toBe('3008');

    await page.getByRole('button', { name: '股票', exact: true }).click();
    expect(await codesInTable(page)).toEqual(['0050', '2330', '2412', '2454', '2603', '2882', '3008']);

    // 均價、現價、7 日不是按鈕
    await expect(page.getByRole('columnheader', { name: '均價' }).getByRole('button')).toHaveCount(0);
  });

  test('點一列開個股明細彈窗；TOTAL 列仍展開全部賣出試算', async ({ page }) => {
    await openView(page, 'invest/holdings', DESKTOP);
    const row = page.locator('.ht-row', { hasText: '2330' });
    await row.click();
    const detail = page.getByRole('dialog', { name: '2330 台積電' });
    await expect(detail).toBeVisible();
    await expect(detail.locator('.sd-num .pl')).toHaveText('未實現損益 +NT$50,000 (+9.26%)');
    await expect(detail.getByRole('region', { name: '近期價格走勢' })).toHaveCount(0);
    await expect(detail.getByRole('heading', { name: '批次明細' })).toBeVisible();
    await expect(detail.getByRole('heading', { name: '報價' })).toBeVisible();
    await expect(detail.getByText(/^(交易)?狀態$/)).toHaveCount(0);
    await expect(detail.getByText('報價時間')).toBeVisible();
    await expect(detail.getByRole('heading', { name: '全部賣出試算' })).toBeVisible();
    await expect(detail.getByRole('button', { name: '編輯持股' })).toBeVisible();
    await expect(page.locator('.ht-detail')).toHaveCount(0);
    await shoot(page, 'invest-holdings-detail');
    await detail.getByRole('button', { name: '關閉' }).click();
    await expect(detail).toHaveCount(0);
    await expect(row).toBeFocused();
    await page.locator('.ht-total').click();
    await expect(page.locator('.ht-total .t-pl')).toHaveText('+NT$23,200(+1.69%)');
    await expect(page.locator('.ht-sell')).toContainText('實收淨額');
  });

  test('摘要列的「新增持股」鈕開新增視窗；⋯ 選單不重複放', async ({ page }) => {
    await openView(page, 'invest/holdings', DESKTOP);
    const actions = page.locator('.ps-actions');
    await expect(actions.getByRole('button', { name: '新增交易' })).toHaveCount(0);
    await page.getByRole('button', { name: '更多動作' }).click();
    await expect(page.getByRole('menuitem', { name: '新增持股' })).toHaveCount(0);
    await page.keyboard.press('Escape');
    await actions.getByRole('button', { name: '新增持股' }).click();
    await expect(page.getByRole('dialog', { name: '新增持股' })).toBeVisible();
  });
});

test.describe('帳戶 › 帳戶與同步', () => {
  test('帳戶清單切換帳戶，明細與近期流水跟著換；篩選收入', async ({ page }) => {
    await openView(page, 'funds/accounts', DESKTOP);
    const accounts = page.getByRole('list', { name: '帳戶' }).locator('.fd-acct');
    // 台幣帳戶右下是佔現金的比例
    await expect(accounts.first().locator('.amt .c')).toHaveText('53.7%');
    await expect(accounts.last().locator('.amt .c')).toHaveText('6.2%');
    await expect(accounts.first()).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('#fd-detail-title')).toHaveText('台新銀行 · 活存 0021');
    const rows = page.getByRole('table', { name: '近期流水' }).locator('.fd-tr');
    // 只列這個月（9/10、9/05 還款、9/03 轉出）；往前翻到 8 月
    await expect(rows).toHaveCount(3);
    await page.getByRole('button', { name: '上個月' }).click();
    await expect(rows).toHaveCount(2);
    await expect(page.getByRole('button', { name: '下個月' })).toBeEnabled();
    await page.getByRole('button', { name: '下個月' }).click();
    await expect(page.getByRole('button', { name: '下個月' })).toBeDisabled();

    await page.getByRole('button', { name: /永豐證券/ }).click();
    await expect(page.locator('#fd-detail-title')).toHaveText('永豐證券 · 交割戶 3302');
    await expect(rows.first()).toContainText('2330 台積電');

    await page.getByRole('group', { name: '篩選收支' }).getByRole('button', { name: '收入' }).click();
    const amounts = await rows.locator('.amt').allInnerTexts();
    expect(amounts.length).toBeGreaterThan(0);
    expect(amounts.every((a) => a.startsWith('+'))).toBe(true);
    await shoot(page, 'funds-accounts-sinopac-in');
  });
});

test.describe('手機', () => {
  test('持股列 → 個股明細彈出 → 加碼帶入記一筆', async ({ page }) => {
    await openView(page, 'invest/holdings', MOBILE);
    await page.getByRole('button', { name: '2603 長榮 明細' }).click();
    const sheet = page.getByRole('dialog', { name: '2603 長榮' });
    await expect(sheet).toBeVisible();
    await expect(sheet.locator('[data-metric="pl"]')).toHaveText('未實現損益 −NT$31,000 (−13.14%)');
    await expect(sheet.getByText('佔投資')).toBeVisible();
    await expect(sheet.getByRole('heading', { name: '批次明細' })).toBeVisible();
    await shoot(page, 'mobile-stock-detail');

    await sheet.getByRole('button', { name: '加碼' }).click();
    const record = page.getByRole('dialog', { name: '記一筆' });
    await expect(record).toBeVisible();
    await expect(record.getByRole('tab', { name: '交易' })).toHaveAttribute('aria-selected', 'true');
    await expect(record.getByRole('radio', { name: '買進' })).toHaveAttribute('aria-checked', 'true');
    await expect(record.getByRole('combobox', { name: '股票' })).toHaveValue('2603');
  });

  test('手機 hero 的 ⋯：持股頁有新增持股與同步庫存', async ({ page }) => {
    await openView(page, 'invest/holdings', MOBILE);
    await page.getByRole('button', { name: '更多動作' }).click();
    await expect(page.getByRole('menuitem', { name: '新增持股' })).toBeVisible();
    await expect(page.getByRole('menuitem', { name: '同步庫存' })).toBeVisible();
  });

  test('帳戶卡疊成一疊：點收著的那張就攤開它，攤開的卡上有編輯帳戶', async ({ page }) => {
    await openView(page, 'funds/accounts', MOBILE);
    const stack = page.getByRole('list', { name: '帳戶' });
    const items = stack.locator(':scope > li');
    // 一次只攤開一張（預設第一張）；不是橫向捲動的一排
    await expect(stack.locator(':scope > li.is-open')).toHaveCount(1);
    await expect(items.first()).toHaveClass(/is-open/);
    await expect(items.last()).toHaveClass(/is-last/);
    expect(await stack.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);

    const card = stack.getByRole('button', { name: /^國泰世華/ });
    await expect(card).toHaveAttribute('aria-pressed', 'false');
    // 收著的卡只露出上緣那一條（下半截被後一張蓋住）：點露出來的地方
    await card.click({ position: { x: 40, y: 20 } });
    await expect(card).toHaveAttribute('aria-pressed', 'true');
    await expect(stack.locator(':scope > li.is-open')).toHaveCount(1);
    await expect(stack.locator(':scope > li.is-open')).toContainText('國泰世華');
    await expect(items.first()).not.toHaveClass(/is-open/);
    // 手機沒有「本月變動」口袋了：流水在桌機
    await expect(page.getByRole('region', { name: /本月變動$/ })).toHaveCount(0);

    // 編輯鈕只在攤開的那張上
    await expect(stack.getByRole('button', { name: /^編輯帳戶：/ })).toHaveCount(1);
    await stack.getByRole('button', { name: /^編輯帳戶：國泰世華/ }).click();
    const dlg = page.getByRole('dialog', { name: '編輯帳戶' });
    await expect(dlg).toBeVisible();
    await expect(dlg.getByLabel('帳戶名稱')).toHaveValue(/國泰世華/);
  });
});
