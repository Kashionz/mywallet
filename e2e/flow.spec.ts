/**
 * 收支群組：流水、固定收支、分類、現金流（桌機與手機，2026-12 改版的排版）。餵設計稿資料集（README 的數字），時間固定在 2026-09-22 台北。
 *
 * 寫入端點一律用 overrides 補（mockApi 沒 mock 到的非 GET 會回 405 並記下來），
 * 所以「按了確定才打端點」「打的是哪個端點」都驗得到。
 */
import { expect, test, type Page, type Route } from '@playwright/test';
import type { ApiData } from './fixtures/mock-api';
import { DESIGN_NOW, DESIGN_TIMEZONE, designData } from './fixtures/design-data';
import { collectPageErrors, fulfillJson, mockApi, type MockApi } from './fixtures/mock-api';

test.use({
  locale: 'zh-TW',
  timezoneId: DESIGN_TIMEZONE,
  contextOptions: { reducedMotion: 'reduce' },
});

const DESKTOP = { width: 1440, height: 900 };
const MOBILE = { width: 390, height: 844 };

let api: MockApi;
let errors: string[];
/** 寫入端點打進來的請求（`'POST /api/...'`） */
let writes: string[];

const ok = (body: unknown = { ok: true }) => async (route: Route) => {
  writes.push(`${route.request().method()} ${new URL(route.request().url()).pathname}`);
  await fulfillJson(route, body);
};

const WRITE_OVERRIDES = {
  'DELETE /api/expenses/:id': ok({ ok: true, removed: 'x' }),
  'POST /api/expense-categories': ok({ categories: [] }),
  'DELETE /api/expense-categories': ok({ categories: [] }),
  'POST /api/recurring-expenses/:id/archive': ok({ rule: {} }),
  'POST /api/recurring-incomes/:id/archive': ok({ rule: {} }),
  'POST /api/recurring-incomes/:id/periods/:period/skip': ok({ occurrence: {} }),
  'POST /api/recurring-expenses/:id/periods/:period/skip': ok({ occurrence: {} }),
};

async function start(
  page: Page, view: string, size: { width: number; height: number }, data: ApiData = designData,
  overrides: Record<string, (route: Route) => Promise<void>> = {},
) {
  errors = collectPageErrors(page);
  writes = [];
  api = await mockApi(page, data, { overrides: { ...WRITE_OVERRIDES, ...overrides } });
  await page.clock.setFixedTime(DESIGN_NOW);
  await page.setViewportSize(size);
  await page.addInitScript((v) => localStorage.setItem('mywallet.view', v), view);
  await page.goto('/', { waitUntil: 'networkidle' });
}

test.afterEach(() => {
  expect(api.unmocked, '有請求沒被 mock 到').toEqual([]);
  expect(errors, errors.join('\n')).toEqual([]);
});

/** 薪資 9 月還沒確認、房租 9 月還沒付 → 待確認兩筆 */
function withDue(): ApiData {
  const data = structuredClone(designData);
  const salary = data.incomes!.rules[0]!;
  data.incomes!.occurrences = data.incomes!.occurrences.filter((o) => o.period !== '2026-09');
  data.incomes!.due = [{ recurringIncomeId: salary.id, period: '2026-09', dueDate: '2026-09-05', state: 'overdue' }];
  const rent = data.recurringExpenses!.rules.find((r) => r.name === '房租')!;
  data.recurringExpenses!.occurrences = data.recurringExpenses!.occurrences.filter(
    (o) => !(o.recurringExpenseId === rent.id && o.period === '2026-09'),
  );
  data.recurringExpenses!.due = [
    { recurringExpenseId: rent.id, period: '2026-09', dueDate: '2026-09-01', state: 'overdue' },
  ];
  return data;
}

const ledgerRows = (page: Page) => page.locator('.fl-ledger .fl-row');
const ledgerFoot = (page: Page) => page.locator('.fl-ledger .fl-foot');
const summaryStats = (page: Page) => page.locator('.ps-stat dd');

for (const size of [DESKTOP, MOBILE]) {
  test(`待繳學貸可確認或略過本期提醒 ${size.width}`, async ({ page }) => {
    const data = structuredClone(designData);
    const loan = data.snapshot.liabilities.find((l) => l.kind === 'loan')!;
    loan.due = { tracked: true, pending: true, dueDate: '2026-09-10', nextDueDate: '2026-09-10', suggested: 1500 };
    await start(page, 'flow/recurring', size, data, {
      // 這裡驗證入口與略過，不驗證還款試算；沿用既有學貸還款 fixture。
      'POST /api/repayments/preview': async (route) => {
        const repayment = data.repayments!.repayments.find((r) => r.liabilityId === loan.id)!;
        await fulfillJson(route, { ...repayment, warning: '' });
      },
      'PUT /api/liabilities/:id': async (route) => {
        const payload = route.request().postDataJSON();
        expect(payload).toMatchObject({
          balance: loan.balance, termMonths: loan.termMonths, cashId: loan.cashId,
          dueAckDate: '2026-09-10', version: data.snapshot.version,
        });
        writes.push(`PUT /api/liabilities/${loan.id}`);
        data.snapshot = {
          ...data.snapshot, version: (data.snapshot.version ?? 0) + 1,
          liabilities: data.snapshot.liabilities.map((l) => l.id === loan.id
            ? { ...l, dueAckDate: payload.dueAckDate, due: { ...l.due, pending: false } } : l),
        };
        await fulfillJson(route, data.snapshot);
      },
    });
    const due = page.getByLabel('待確認');
    await expect(due).toContainText('學貸');
    await expect(due.getByRole('button', { name: '略過' })).toHaveCount(1);
    await due.getByRole('button', { name: '確認', exact: true }).click();
    await expect(page.getByRole('dialog')).toBeVisible();
    await expect(page.getByRole('dialog').getByLabel('實付金額（TWD）')).toHaveValue('1,500');
    expect(writes).toEqual([]);
    await page.getByRole('dialog').getByRole('button', { name: '關閉' }).click();
    await due.getByRole('button', { name: '略過' }).click();
    const confirm = page.getByRole('alertdialog', { name: '略過本期' });
    await expect(confirm).toContainText('不記錄還款、不扣現金、不改負債餘額');
    expect(writes).toEqual([]);
    await confirm.getByRole('button', { name: '略過這一期' }).click();
    await expect(due).toHaveCount(0);
    expect(writes).toEqual([`PUT /api/liabilities/${loan.id}`]);
  });
}

test.describe('桌機 收支 › 流水', () => {
  test('摘要列、24 筆、表尾、支出分類與相較上月（設計稿數字）', async ({ page }) => {
    await start(page, 'flow/ledger', DESKTOP);
    await expect(page.getByRole('region', { name: '9 月淨流入' })).toBeVisible();
    await expect(page.locator('.wb-eyebrow')).toHaveCount(0);
    await expect(page.locator('.ps-value')).toHaveText('+NT$20,220');
    await expect(summaryStats(page)).toHaveText(['NT$68,000', 'NT$41,280', 'NT$6,500']);
    await expect(ledgerRows(page)).toHaveCount(24);
    await expect(ledgerFoot(page)).toContainText('顯示 24 / 24 筆');
    await expect(ledgerFoot(page)).toContainText('−NT$41,280');
    await expect(page.locator('.fl-cats .fl-share-item .n')).toHaveText(['居住', '生活', '餐飲', '交通', '其他', '訂閱']);
    await expect(page.locator('.fl-cats-foot')).toHaveText(/相較 8 月\s*−NT\$3,140/);
    // 薪資用次色，不是漲跌色
    const salary = ledgerRows(page).filter({ hasText: '薪資' }).locator('.amt');
    await expect(salary).toHaveText('+NT$68,000');
    await expect(salary).toHaveClass(/\bin\b/);
  });

  test('1440×900 不捲整頁：流水表在自己的區塊裡捲；金額欄等寬數字、右對齊；表格整寬', async ({ page }) => {
    await start(page, 'flow/ledger', DESKTOP);
    const m = await page.evaluate(() => {
      const main = document.querySelector('.wb-main') as HTMLElement;
      const body = document.querySelector('.fl-body') as HTMLElement;
      const amt = getComputedStyle(document.querySelector('.fl-row .amt')!);
      const ledger = document.querySelector('.fl-ledger')!.getBoundingClientRect();
      const page = document.querySelector('.fl-page')!.getBoundingClientRect();
      return {
        fullWidth: Math.abs(ledger.width - page.width) <= 1,
        mainOverflow: main.scrollHeight - main.clientHeight,
        bodyScrolls: body.scrollHeight > body.clientHeight,
        nums: amt.fontVariantNumeric,
        align: amt.textAlign,
        pageScroll: document.documentElement.scrollHeight - window.innerHeight,
      };
    });
    expect(m.mainOverflow).toBeLessThanOrEqual(1);
    expect(m.pageScroll).toBeLessThanOrEqual(1);
    expect(m.bodyScrolls).toBe(true);
    expect(m.fullWidth).toBe(true);
    expect(m.nums).toContain('tabular-nums');
    expect(m.align).toBe('right');
  });

  test('篩選、搜尋、點分類、換月', async ({ page }) => {
    await start(page, 'flow/ledger', DESKTOP);
    const seg = page.getByRole('group', { name: '篩選收支' });
    await seg.getByRole('button', { name: '收入' }).click();
    await expect(ledgerRows(page)).toHaveCount(1);
    await expect(ledgerFoot(page)).toContainText('顯示 1 / 24 筆');
    await seg.getByRole('button', { name: '全部' }).click();

    await page.getByRole('searchbox', { name: '搜尋流水' }).fill('全聯');
    await expect(ledgerRows(page)).toHaveCount(1);
    await expect(ledgerRows(page).first()).toContainText('全聯福利中心');
    await page.getByRole('searchbox', { name: '搜尋流水' }).fill('');

    await page.locator('.fl-cats').getByRole('button', { name: /餐飲/ }).click();
    await expect(ledgerRows(page)).toHaveCount(6);
    await page.getByRole('button', { name: '取消分類篩選 餐飲' }).click();
    await expect(ledgerRows(page)).toHaveCount(24);

    await expect(page.getByRole('button', { name: '下個月' })).toBeDisabled();
    await page.getByRole('button', { name: '上個月' }).click();
    await expect(page.getByRole('region', { name: '8 月淨流入' })).toBeVisible();
    await expect(page.locator('.fl-cats-foot')).toContainText('相較 7 月');
    const dates = await ledgerRows(page).locator('.d').allInnerTexts();
    expect(dates.every((d) => d.startsWith('08/'))).toBe(true);
  });

  test('列工具：編輯開既有視窗；刪除先確認、確定才打 DELETE；還款到負債頁', async ({ page }) => {
    await start(page, 'flow/ledger', DESKTOP);
    const lunch = ledgerRows(page).filter({ has: page.locator('.t', { hasText: /^午餐$/ }) });
    await lunch.hover();
    await lunch.getByRole('button', { name: '編輯 午餐' }).click();
    await expect(page.getByRole('dialog', { name: '編輯消費' })).toBeVisible();
    await expect(page.getByRole('dialog').getByLabel('項目')).toHaveValue('午餐');
    await page.getByRole('dialog').getByRole('button', { name: '關閉' }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);

    await lunch.hover();
    await lunch.getByRole('button', { name: '刪除 午餐' }).click();
    const confirm = page.getByRole('alertdialog', { name: '刪除支出' });
    await expect(confirm).toContainText('現金與淨資產都不會變動');
    expect(writes).toEqual([]);
    await confirm.getByRole('button', { name: '確定刪除' }).click();
    await expect(confirm).toHaveCount(0);
    expect(writes).toEqual(['DELETE /api/expenses/' + designData.expenses!.expenses.find((e) => e.title === '午餐')!.id]);
    await expect(page.locator('.wb-toast')).toHaveText('已刪除支出');

    const loan = ledgerRows(page).filter({ hasText: '學貸還款' });
    await loan.hover();
    await expect(loan.getByRole('button', { name: /刪除|編輯/ })).toHaveCount(0);
    await loan.getByRole('button', { name: '到負債' }).click();
    await expect(page.getByRole('navigation', { name: '帳戶分頁' }).locator('[aria-current="page"]')).toContainText('負債');
  });

  test('管理分類：新增、就地確認刪除', async ({ page }) => {
    await start(page, 'flow/ledger', DESKTOP);
    await page.getByRole('button', { name: '管理分類' }).click();
    const dialog = page.getByRole('dialog', { name: '管理分類' });
    await expect(dialog.getByRole('button', { name: '刪除分類 餐飲' })).toBeVisible();
    await dialog.getByRole('textbox', { name: '新增分類' }).fill('攝影器材');
    await dialog.getByRole('button', { name: '新增' }).click();
    await expect.poll(() => writes).toEqual(['POST /api/expense-categories']);

    await dialog.getByRole('button', { name: '刪除分類 訂閱' }).click();
    await expect(dialog.getByRole('alert')).toContainText('那些紀錄不會變更');
    await dialog.getByRole('button', { name: '刪除', exact: true }).click();
    await expect.poll(() => writes).toEqual(['POST /api/expense-categories', 'DELETE /api/expense-categories']);
  });

  test('記一筆與 ⋯：消費視窗、新增固定收入', async ({ page }) => {
    await start(page, 'flow/ledger', DESKTOP);
    await page.getByRole('button', { name: '記一筆' }).last().click();
    await expect(page.getByRole('dialog', { name: '記一筆' })).toBeVisible();
    await expect(page.getByRole('tab', { name: '收支' })).toHaveAttribute('aria-selected', 'true');
    await page.getByRole('dialog').getByRole('button', { name: '關閉' }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await page.getByRole('button', { name: '更多動作' }).click();
    await expect(page.getByRole('menuitem')).toHaveText(['新增固定收入', '新增固定支出', '管理分類']);
    await page.getByRole('menuitem', { name: '新增固定收入' }).click();
    await expect(page.getByRole('dialog', { name: '新增固定收入' })).toBeVisible();
  });
});

test.describe('桌機 收支 › 固定收支', () => {
  const ruleRows = (page: Page) => page.locator('.fl-fbody .fl-frow');

  test('摘要列、本期、規則與已停用（設計稿順序與數字）、表尾', async ({ page }) => {
    await start(page, 'flow/recurring', DESKTOP);
    await expect(page.getByRole('region', { name: '每月固定淨額' })).toBeVisible();
    await expect(page.locator('.ps-value')).toHaveText('+NT$49,610');
    await expect(summaryStats(page)).toHaveText(['NT$68,000', 'NT$18,390', '0 筆']);
    await expect(page.getByRole('rowgroup', { name: '本期已處理' }).getByRole('row')).toHaveCount(4);
    await expect(page.getByRole('region', { name: '已停用' })).toContainText('健身房');
    await expect(ruleRows(page).locator('.n')).toHaveText(['薪資', '房租', '學貸', 'Netflix', '健身房']);
    await expect(ruleRows(page).locator('.a')).toHaveText(['+NT$68,000', '−NT$18,000', '−NT$1,500', '−NT$390', '−NT$899']);
    await expect(ruleRows(page).locator('.x')).toHaveText(['10/05', '10/01', '10/10', '10/20', '—']);
    await expect(ruleRows(page).last()).toHaveCSS('opacity', '0.55');
    const foot = page.locator('.fl-fixed .fl-foot');
    await expect(foot).toContainText('啟用中 4 條 · 停用 1 條');
    await expect(foot).toContainText('+NT$49,610 / 月');
    await expect(page.getByRole('rowgroup', { name: '待確認' })).toHaveCount(0);
  });

  test('開關：關掉先確認（確認鈕寫「停用」）→ 打 archive；停用的不能再開', async ({ page }) => {
    await start(page, 'flow/recurring', DESKTOP);
    await expect(page.getByRole('switch', { name: '健身房 啟用狀態' })).toBeDisabled();
    await page.getByRole('switch', { name: 'Netflix 啟用狀態' }).click();
    const confirm = page.getByRole('alertdialog', { name: '停用固定支出' });
    await expect(confirm).toContainText('不能重新啟用');
    await expect(page.getByRole('dialog', { name: '編輯固定支出' })).toHaveCount(0);
    await confirm.getByRole('button', { name: '停用', exact: true }).click();
    await expect(confirm).toHaveCount(0);
    const netflix = designData.recurringExpenses!.rules.find((r) => r.name === 'Netflix')!;
    expect(writes).toEqual([`POST /api/recurring-expenses/${netflix.id}/archive`]);
  });

  test('點一列：規則開編輯視窗；學貸（還款列）到負債頁', async ({ page }) => {
    await start(page, 'flow/recurring', DESKTOP);
    await ruleRows(page).filter({ hasText: '房租' }).locator('.n').click();
    await expect(page.getByRole('dialog', { name: '編輯固定支出' })).toBeVisible();
    await page.getByRole('dialog').getByRole('button', { name: '關閉' }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await ruleRows(page).filter({ hasText: '學貸' }).locator('.n').click();
    await expect(page.getByRole('navigation', { name: '帳戶分頁' }).locator('[aria-current="page"]')).toContainText('負債');
  });

  test('新增規則：先選收入或支出', async ({ page }) => {
    await start(page, 'flow/recurring', DESKTOP);
    await page.getByRole('button', { name: '新增規則' }).click();
    await expect(page.getByRole('menuitem')).toHaveText(['新增固定收入', '新增固定支出']);
    await page.getByRole('menuitem', { name: '新增固定支出' }).click();
    await expect(page.getByRole('dialog', { name: '新增固定支出' })).toBeVisible();
  });

  test('待確認：確認收到開既有視窗；略過先確認再打 skip', async ({ page }) => {
    await start(page, 'flow/recurring', DESKTOP, withDue());
    const strip = page.getByRole('rowgroup', { name: '待確認' });
    await expect(strip).toContainText('待確認 · 2 筆');
    await expect(strip.getByRole('row')).toHaveCount(2);
    await expect(strip.getByRole('row').first()).toContainText('房租');
    await expect(strip.getByRole('row').first()).toContainText('逾期');

    await strip.getByRole('row').filter({ hasText: '薪資' }).getByRole('button', { name: '確認', exact: true }).click();
    await expect(page.getByRole('dialog', { name: '確認 2026-09 收入' })).toBeVisible();
    await page.getByRole('dialog').getByRole('button', { name: '關閉' }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);

    await strip.getByRole('row').filter({ hasText: '房租' }).getByRole('button', { name: '略過' }).click();
    const confirm = page.getByRole('alertdialog', { name: '略過本期' });
    await expect(confirm).toContainText('不會計入支出');
    await confirm.getByRole('button', { name: '略過這一期' }).click();
    await expect(confirm).toHaveCount(0);
    const rent = designData.recurringExpenses!.rules.find((r) => r.name === '房租')!;
    expect(writes).toEqual([`POST /api/recurring-expenses/${rent.id}/periods/2026-09/skip`]);
  });
});

test.describe('桌機 收支 › 分類', () => {
  test('摘要列與明細；點一列到流水、只看這個分類（同一個月）', async ({ page }) => {
    await start(page, 'flow/categories', DESKTOP);
    await expect(page.getByRole('region', { name: '9 月支出' })).toBeVisible();
    await expect(page.locator('.ps-value')).toHaveText('NT$41,280');
    await expect(summaryStats(page)).toHaveText(['−NT$3,140', '居住 43.6%', '6 個']);
    const rows = page.locator('.fl-crow');
    await expect(rows.locator('.n')).toHaveText(['居住', '生活', '餐飲', '交通', '其他', '訂閱']);
    await expect(rows.nth(1).locator('.dl')).toHaveText('−NT$1,139');
    await rows.filter({ hasText: '餐飲' }).click();
    await expect(page.getByRole('region', { name: '9 月淨流入' })).toBeVisible();
    await expect(page.getByRole('button', { name: '取消分類篩選 餐飲' })).toBeVisible();
    await expect(ledgerRows(page)).toHaveCount(6);
  });
});

test.describe('桌機 收支 › 現金流', () => {
  test('摘要列、本月現金流、分類佔比、近 6 個月（中性色）', async ({ page }) => {
    await start(page, 'flow/cashflow', DESKTOP);
    await expect(page.getByRole('region', { name: '9 月淨流入' })).toBeVisible();
    await expect(summaryStats(page)).toHaveText(['NT$68,000', 'NT$41,280', 'NT$6,500', '29.7%']);
    const flow = page.getByRole('region', { name: '本月現金流' });
    await expect(flow.locator('.ov-flow-foot .v')).toHaveText('+NT$20,220');
    await expect(page.getByRole('region', { name: '分類佔比' }).locator('.ov-flow-foot .v')).toHaveText('−NT$3,140');
    const trend = page.getByRole('table', { name: '近 6 個月收支' }).locator('.fl-trow');
    await expect(trend.locator('.mo')).toHaveText(['9 月', '8 月', '7 月']);
    await expect(trend.nth(1).locator('.net')).toHaveText('−NT$760');
    await expect(trend.nth(1).locator('.net')).not.toHaveClass(/up|down/);
    await page.getByRole('region', { name: '分類佔比' }).getByRole('button', { name: /交通/ }).click();
    await expect(page.getByRole('button', { name: '取消分類篩選 交通' })).toBeVisible();
  });
});

test.describe('手機 收支', () => {
  test('流水：列、篩選、展開 → 編輯（底部彈出）', async ({ page }) => {
    await start(page, 'flow/ledger', MOBILE);
    const rows = page.locator('.fl-m-row');
    await expect(rows).toHaveCount(24);
    await expect(rows.first()).toContainText('餐飲 · 自助餐');
    await expect(page.locator('.fl-m-foot')).toContainText('顯示 24 / 24 筆');
    await expect(page.locator('.fl-m-foot')).toContainText('−NT$41,280');
    await page.getByRole('group', { name: '篩選收支' }).getByRole('button', { name: '收入' }).click();
    await expect(rows).toHaveCount(1);
    await rows.first().click();
    await page.getByRole('button', { name: '編輯', exact: true }).click();
    await expect(page.getByRole('dialog', { name: '編輯收入紀錄' })).toBeVisible();
    // 沒有橫向捲動
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
  });

  test('流水：往左滑露出編輯／刪除；刪除照舊先確認；點別處收起、點一下照舊展開', async ({ page }) => {
    await start(page, 'flow/ledger', MOBILE);
    const swipeLeft = async (index: number, dx: number) => {
      const box = (await page.locator('.fl-m-row').nth(index).boundingBox())!;
      const y = box.y + box.height / 2;
      const x0 = box.x + box.width - 24;
      await page.mouse.move(x0, y);
      await page.mouse.down();
      await page.mouse.move(x0 - 12, y, { steps: 3 });
      await page.mouse.move(x0 - dx, y, { steps: 8 });
      await page.mouse.up();
    };
    const lunch = page.locator('.fx-swipe').filter({ hasText: '午餐' });
    // 滑不到一半 → 彈回、後面的按鈕收掉；放手不算點一下（沒有展開）
    await swipeLeft(0, 40);
    await expect(lunch.locator('.fx-swipe-acts')).toHaveCount(0);
    await expect(page.locator('.fl-m-row').first()).toHaveAttribute('aria-expanded', 'false');
    // 滑過一半 → 停在打開；按鈕不在無障礙樹裡（不跟明細的編輯／刪除重複）
    await swipeLeft(0, 120);
    const acts = lunch.locator('.fx-swipe-acts');
    await expect(acts).toHaveAttribute('aria-hidden', 'true');
    await expect(acts.locator('button')).toHaveText(['編輯', '刪除']);
    await expect(page.locator('.fl-m-row').first()).toHaveAttribute('aria-expanded', 'false');
    // 另一列滑開 → 前一列收起（同時只開一列）
    await swipeLeft(2, 120);
    await expect(acts).toHaveCount(0);
    // 點別處 → 收起
    await page.locator('.fl-m-h', { hasText: '流水' }).click();
    await expect(page.locator('.fx-swipe-acts')).toHaveCount(0);
    // 點一下照舊展開明細
    await page.locator('.fl-m-row').first().click();
    await expect(page.locator('.fl-m-row').first()).toHaveAttribute('aria-expanded', 'true');
    await page.locator('.fl-m-row').first().click();
    // 刪除：走原本的確認框，按了確定才打端點
    await swipeLeft(0, 120);
    await acts.getByText('刪除').click();
    const confirm = page.getByRole('alertdialog', { name: '刪除支出' });
    await expect(confirm).toContainText('現金與淨資產都不會變動');
    expect(writes).toEqual([]);
    await confirm.getByRole('button', { name: '確定刪除' }).click();
    await expect(confirm).toHaveCount(0);
    expect(writes).toEqual(['DELETE /api/expenses/' + designData.expenses!.expenses.find((e) => e.title === '午餐')!.id]);
    // 還款列（只有「到負債頁」）不能滑
    await expect(page.locator('.fx-swipe').filter({ hasText: '學貸還款' })).toHaveCount(0);
  });

  test('流水：桌機寬度沒有滑動列', async ({ page }) => {
    // 手機版面的頁面在 721px 以上不會出現；這裡只確認桌機的流水表沒有被包進滑動外框
    await start(page, 'flow/ledger', DESKTOP);
    await expect(ledgerRows(page).first()).toBeVisible();
    await expect(page.locator('.fx-swipe')).toHaveCount(0);
  });

  test('流水：放大鏡搜尋、換月', async ({ page }) => {
    await start(page, 'flow/ledger', MOBILE);
    await page.getByRole('button', { name: '搜尋流水' }).click();
    await page.getByRole('searchbox', { name: '搜尋關鍵字' }).fill('房東');
    await expect(page.locator('.fl-m-row')).toHaveCount(1);
    await page.getByRole('button', { name: '搜尋流水' }).click();
    await expect(page.locator('.fl-m-row')).toHaveCount(24);
    await page.getByRole('button', { name: '上個月' }).click();
    await expect(page.locator('.fl-m-month')).toContainText('8 月');
    await expect(page.locator('.fl-m-row').first()).toContainText('08/');
  });

  test('⋯：記一筆收支、新增規則、管理分類', async ({ page }) => {
    await start(page, 'flow/ledger', MOBILE);
    await page.getByRole('button', { name: '更多動作' }).click();
    await expect(page.getByRole('menuitem')).toHaveText(['記一筆收支', '新增固定收入', '新增固定支出', '管理分類']);
    await page.getByRole('menuitem', { name: '記一筆收支' }).click();
    await expect(page.getByRole('dialog', { name: '記一筆' })).toBeVisible();
    await expect(page.getByRole('tab', { name: '收支' })).toHaveAttribute('aria-selected', 'true');
  });

  test('固定：列、表尾、關開關先確認', async ({ page }) => {
    await start(page, 'flow/recurring', MOBILE);
    await expect(page.locator('.fl-m-rrow .t')).toHaveText(['薪資', '房租', '學貸', 'Netflix', '健身房']);
    await expect(page.locator('.fl-m-rrow').first()).toContainText('每月 5 日 · 下次 10/05');
    await expect(page.locator('.fl-m-foot')).toContainText('啟用 4 · 停用 1');
    await expect(page.locator('.fl-m-foot')).toContainText('+NT$49,610 / 月');
    await page.getByRole('switch', { name: '房租 啟用狀態' }).click();
    await expect(page.getByRole('alertdialog', { name: '停用固定支出' })).toBeVisible();
  });

  test('分類：六條、相較 8 月 −3,140、管理分類', async ({ page }) => {
    await start(page, 'flow/categories', MOBILE);
    await expect(page.getByText('分類佔比 · 9 月')).toBeVisible();
    await expect(page.locator('.fl-m-cats .wb-cat')).toHaveCount(6);
    await expect(page.locator('.fl-m-cats-foot')).toHaveText(/相較 8 月\s*−NT\$3,140/);
    await page.getByRole('button', { name: '管理分類' }).click();
    await expect(page.getByRole('dialog', { name: '管理分類' })).toBeVisible();
  });

  test('分類：點一個分類 → 流水只看它', async ({ page }) => {
    await start(page, 'flow/categories', MOBILE);
    await page.getByRole('button', { name: '餐飲 NT$6,100：看這個分類的流水' }).click();
    await expect(page.getByRole('button', { name: '取消分類篩選 餐飲' })).toBeVisible();
    await expect(page.locator('.fl-m-row')).toHaveCount(6);
  });

  test('現金流：本月三條、分類、近 6 個月；沒有橫向捲動', async ({ page }) => {
    await start(page, 'flow/cashflow', MOBILE);
    await expect(page.getByRole('region', { name: '9 月現金流' })).toContainText('+NT$20,220');
    await expect(page.locator('.fl-m-trow')).toHaveCount(3);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
  });
});
