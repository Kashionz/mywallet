/**
 * 帳戶 › 負債與還款（2026-12 改版：負債表與還款紀錄併成一頁）：摘要列的到期提醒、
 * 負債表展開明細與動作（記一筆還款、忽略本期、編輯、刪除）、還款紀錄的編輯／刪除、
 * 今年已還、設計稿資料在 1440×900 與 390×844 不用捲。
 *
 * 要順便存截圖：`SHOTS_DIR=/some/dir E2E_PORT=1443 npx playwright test e2e/liabilities.spec.ts`
 */
import path from 'node:path';
import { expect, test, type Locator, type Page, type Request } from '@playwright/test';
import { DESIGN_IDS, DESIGN_NOW, DESIGN_TIMEZONE, designData } from './fixtures/design-data';
import { collectPageErrors, fulfillJson, mockApi, type MockApi, type MockApiOptions } from './fixtures/mock-api';
import type { ApiData } from './fixtures/mock-api';
import type { Liability } from '../src/types';

const SHOTS_DIR = process.env.SHOTS_DIR ? path.resolve(process.env.SHOTS_DIR) : '';

const DESKTOP = { width: 1440, height: 900 };
const MOBILE = { width: 390, height: 844 };

test.use({
  locale: 'zh-TW',
  timezoneId: DESIGN_TIMEZONE,
  contextOptions: { reducedMotion: 'reduce' },
});

let api: MockApi;
let errors: string[];

/** 還款視窗的「負債」是 chips（radiogroup）：選中的那一顆就是帶進來的負債 */
const pickedLiability = (dialog: Locator) =>
  dialog.getByRole('radiogroup', { name: '負債' }).getByRole('radio', { checked: true });

test.beforeEach(({ page }) => {
  errors = collectPageErrors(page);
});

test.afterEach(() => {
  expect(api.unmocked, '有請求沒被 mock 到').toEqual([]);
  expect(errors, errors.join('\n')).toEqual([]);
});

/** 還款視窗一打開就會試算（250ms debounce） */
const previewOverride: MockApiOptions['overrides'] = {
  'POST /api/repayments/preview': async (route, request) => {
    const body = request.postDataJSON() as { liabilityId: string; amount: number; cashId: string };
    const l = designData.snapshot.liabilities.find((x) => x.id === body.liabilityId)!;
    await fulfillJson(route, {
      date: '2026-09-22',
      liabilityId: l.id,
      liabilityName: l.institution,
      cashId: body.cashId,
      cashInstitution: '台新銀行',
      currency: 'TWD',
      amount: body.amount,
      interest: 0,
      principal: body.amount,
      balanceBefore: l.balance,
      balanceAfter: l.balance - body.amount,
      cashBefore: 268_400,
      cashAfter: 268_400 - body.amount,
      warning: '',
      note: '',
    });
  },
};

async function openView(
  page: Page,
  view: string,
  size: { width: number; height: number },
  data: ApiData = designData,
  overrides: MockApiOptions['overrides'] = {},
  extra: Record<string, string> = {},
) {
  api = await mockApi(page, data, { overrides: { ...previewOverride, ...overrides } });
  await page.clock.setFixedTime(DESIGN_NOW);
  await page.setViewportSize(size);
  await page.addInitScript(
    ([v, more]) => {
      localStorage.setItem('mywallet.view', v);
      for (const [k, val] of Object.entries(more)) localStorage.setItem(k, val);
    },
    [view, extra] as const,
  );
  await page.goto('/', { waitUntil: 'networkidle' });
  await expect(page.locator('main').getByText('還款紀錄').first()).toBeVisible();
}

async function shoot(page: Page, name: string) {
  if (!SHOTS_DIR) return;
  await page.waitForTimeout(400);
  await page.screenshot({ path: path.join(SHOTS_DIR, `${name}.png`), animations: 'disabled' });
}

/** 學貸本期（9/10）沒繳：後端 `due_status` 會回這個 */
function withPendingLoan(): ApiData {
  const data = structuredClone(designData);
  data.snapshot.liabilities = data.snapshot.liabilities.map((l): Liability =>
    l.id === DESIGN_IDS.loan
      ? {
          ...l,
          due: { tracked: true, dueDate: '2026-09-10', paid: false, pending: true, suggested: 1_500, overduePeriods: 0, lastRepaidDate: '2026-08-10' },
        }
      : l,
  );
  return data;
}

/** 負債表的一列（不含展開的明細列：學貸的備註「就學貸款」也有「學貸」兩個字） */
const liabRow = (page: Page, name: string) =>
  page.getByRole('table', { name: '負債', exact: true }).locator('.fd-lrow', { hasText: name });
/** 展開的明細（負債表裡接在那一列下面的整寬列） */
const liabDetail = (page: Page) => page.getByRole('table', { name: '負債', exact: true }).locator('.fd-open');
/** 還款紀錄表的資料列（不含表頭） */
const repRows = (page: Page) => page.getByRole('table', { name: '還款紀錄' }).getByRole('rowgroup').getByRole('row');
/** 頁面摘要列：主數字＋次要數字（dt 是說明、dd 是數字） */
const summary = (page: Page) => page.getByRole('region', { name: '負債總額' });
const stat = (page: Page, caption: string | RegExp) =>
  summary(page).locator('.ps-stat').filter({ has: page.locator('dt', { hasText: caption }) }).locator('dd');
/** 還款紀錄段標題右邊的「本月已還 · 共 N 筆」 */
const repMeta = (page: Page) =>
  page.getByRole('region', { name: '還款紀錄' }).locator('.fd-sec-meta');

/** token 的值可能是 color-mix()，要掛到元素上才解得出 rgb() */
const varColor = (page: Page, name: string) =>
  page.evaluate((n) => {
    const el = document.createElement('span');
    el.style.color = `var(${n})`;
    document.body.append(el);
    const v = getComputedStyle(el).color;
    el.remove();
    return v;
  }, name);

test.describe('桌機 1440×900', () => {
  test('摘要列、負債表、還款紀錄在同一頁（設計稿數字）', async ({ page }) => {
    await openView(page, 'funds/liabilities', DESKTOP);
    await expect(page.getByRole('navigation', { name: '帳戶分頁' }).locator('[aria-current="page"]')).toContainText('負債與還款');
    await expect(summary(page).locator('.ps-value')).toHaveText('NT$38,957');
    await expect(stat(page, '13 天內到期')).toHaveText('NT$28,457');
    await expect(stat(page, '13 天內到期')).toHaveClass(/warn/);
    await expect(stat(page, '今年已還')).toHaveText('NT$32,340');
    await expect(stat(page, '今年利息')).toHaveText('NT$60');
    await expect(stat(page, '佔總資產')).toHaveText('2.1%');

    const card = liabRow(page, '信用卡');
    await expect(card.locator('.lb-kind')).toHaveText('信用卡');
    await expect(card.locator('.bal')).toHaveText('NT$28,457');
    // 應繳：信用卡是餘額、學貸是月付
    await expect(card.locator('.per')).toHaveText('NT$28,457');
    await expect(card.locator('.due')).toHaveText('10/05 · 13 天');
    await expect(card.locator('.cap')).toHaveText('本期未繳');
    const loan = liabRow(page, '學貸');
    await expect(loan.locator('.per')).toHaveText('NT$1,500');
    await expect(loan.locator('.due')).toHaveText('每月 10 日');
    await expect(loan.locator('.cap')).toHaveText('已還 3 期 · 剩 7 期');

    // 提醒是琥珀（--warn）、不是漲跌色；徽章也是
    const warn = await varColor(page, '--warn');
    await expect(card.locator('.due')).toHaveCSS('color', warn);
    await expect(stat(page, '13 天內到期')).toHaveCSS('color', warn);
    await expect(card.locator('.lb-kind')).toHaveCSS('color', warn);
    expect(await page.locator('main .up, main .down').count()).toBe(0);

    // 還款紀錄併進同一頁（舊的「看還款紀錄 →」分頁沒了）：負債表下面一段
    await expect(page.getByRole('button', { name: '看還款紀錄 →' })).toHaveCount(0);
    await expect(repRows(page)).toHaveCount(5);
    await expect(repRows(page).first()).toContainText('09/10學貸−NT$1,500NT$1,482NT$18台新銀行');
    await expect(repMeta(page)).toHaveText('本月已還 NT$6,500 · 共 5 筆');
    await shoot(page, 'liabilities-desktop');
  });

  test('版面：設計稿資料不捲；表頭跟資料欄對齊、鋪滿整寬，數字等寬靠右', async ({ page }) => {
    await openView(page, 'funds/liabilities', DESKTOP);
    const m = await page.evaluate(() => {
      const main = document.querySelector('.wb-main')!;
      const cols = (el: Element) => getComputedStyle(el).gridTemplateColumns;
      const lia = document.querySelector('.fd-lia')!;
      const reps = document.querySelector('.fd-reps')!;
      const liaRow = lia.querySelector('.fd-lrow')!;
      const repRow = reps.querySelector('[role="rowgroup"] .fd-tr')!;
      const bal = getComputedStyle(liaRow.querySelector('.bal')!);
      const amt = getComputedStyle(repRow.querySelector('.amt')!);
      const right = (el: Element) => Math.round(el.getBoundingClientRect().right);
      return {
        pageScroll: document.documentElement.scrollHeight - innerHeight,
        mainScroll: main.scrollHeight - main.clientHeight,
        liaAligned: cols(lia.querySelector('.fd-thead')!) === cols(liaRow),
        repAligned: cols(reps.querySelector('.fd-thead')!) === cols(repRow),
        liaCols: cols(liaRow).split(' ').length,
        liaFill: right(lia) - right(liaRow),
        repFill: right(reps) - right(repRow),
        bal: [bal.textAlign, bal.fontVariantNumeric],
        amt: [amt.textAlign, amt.fontVariantNumeric],
      };
    });
    expect(m.pageScroll).toBeLessThanOrEqual(0);
    expect(m.mainScroll).toBeLessThanOrEqual(0);
    expect(m.liaAligned).toBe(true);
    expect(m.repAligned).toBe(true);
    expect(m.liaCols).toBe(6);
    // 欄位鋪滿整寬，不是擠在左邊
    expect(m.liaFill).toBeLessThanOrEqual(2);
    expect(m.repFill).toBeLessThanOrEqual(2);
    expect(m.bal).toEqual(['right', 'tabular-nums']);
    expect(m.amt).toEqual(['right', 'tabular-nums']);
  });

  test('長清單：整頁（內容區）往下捲，表格不在卡片裡各自捲', async ({ page }) => {
    const data = structuredClone(designData);
    const base = data.snapshot.liabilities[1]!;
    data.snapshot.liabilities = [
      ...data.snapshot.liabilities,
      ...Array.from({ length: 20 }, (_, i): Liability => ({ ...base, id: `lia-x${i}`, institution: `車貸 ${i + 1}` })),
    ];
    const r0 = data.repayments!.repayments[0]!;
    data.repayments!.repayments = [
      ...data.repayments!.repayments,
      ...Array.from({ length: 40 }, (_, i) => ({ ...r0, id: `rep-x${i}`, ts: r0.ts - i - 1, date: `2026-0${1 + (i % 6)}-15` })),
    ];
    await openView(page, 'funds/liabilities', DESKTOP, data);
    await expect(repRows(page)).toHaveCount(45);
    const m = await page.evaluate(() => {
      const main = document.querySelector('.wb-main')!;
      // 表格與它的祖先（到 .wb-main 為止）都沒有自己的捲軸
      const innerScroll = [...document.querySelectorAll('.wb-main [role="table"]')].some((t) => {
        for (let el: Element | null = t; el && el !== main; el = el.parentElement) {
          const oy = getComputedStyle(el).overflowY;
          if ((oy === 'auto' || oy === 'scroll') && el.scrollHeight > el.clientHeight) return true;
        }
        return false;
      });
      return {
        page: document.documentElement.scrollHeight - innerHeight,
        mainScrolls: main.scrollHeight > main.clientHeight,
        innerScroll,
      };
    });
    expect(m.page).toBeLessThanOrEqual(0);
    expect(m.mainScrolls).toBe(true);
    expect(m.innerScroll).toBe(false);
    // 捲到底看得到最後一筆還款
    await repRows(page).last().scrollIntoViewIfNeeded();
    await expect(repRows(page).last()).toBeInViewport();
    await shoot(page, 'liabilities-desktop-long');
  });

  test('列高跟著表格密度（--rpy）', async ({ page }) => {
    for (const [density, rpy] of [
      ['comfortable', '13px'],
      ['standard', '9px'],
      ['compact', '5px'],
    ] as const) {
      await openView(page, 'funds/liabilities', DESKTOP, designData, {}, { 'mywallet.density': density });
      const got = {
        liab: await liabRow(page, '學貸').evaluate((el) => getComputedStyle(el).paddingTop),
        rep: await repRows(page).first().evaluate((el) => getComputedStyle(el).paddingTop),
      };
      if (density !== 'standard') await shoot(page, `liabilities-desktop-${density}`);
      expect(got).toEqual({ liab: rpy, rep: rpy });
    }
  });

  test('新增還款（舊的還款紀錄頁位置帶到負債與還款）：只有信用卡在提醒 → 還款視窗帶好信用卡與餘額', async ({ page }) => {
    await openView(page, 'funds/repayments', DESKTOP);
    await page.getByRole('button', { name: '新增還款' }).click();
    const dialog = page.getByRole('dialog', { name: '記一筆還款' });
    await expect(dialog).toBeVisible();
    await expect(pickedLiability(dialog)).toHaveAccessibleName('信用卡');
    await expect(dialog.getByLabel(/實付金額/)).toHaveValue('28,457');
    await expect(dialog.getByText('還款後負債餘額')).toBeVisible();
  });

  test('新增還款是摘要列的主鈕；新增債務在負債段標題右邊 → 開既有的負債視窗', async ({ page }) => {
    await openView(page, 'funds/liabilities', DESKTOP);
    await expect(summary(page).getByRole('button', { name: '新增還款' })).toHaveClass(/primary/);
    // 本機沒有可同步的銀行：⋯ 裡沒東西，就不畫 ⋯
    await expect(summary(page).getByRole('button', { name: '更多動作' })).toHaveCount(0);
    await expect(summary(page).getByRole('button', { name: '新增債務' })).toHaveCount(0);
    await page.getByRole('region', { name: /^負債\s*\d+$/ }).getByRole('button', { name: '新增債務' }).click();
    await expect(page.getByRole('dialog', { name: '新增債務' })).toBeVisible();
  });

  test('點一列展開明細；記一筆還款帶這筆、編輯開負債視窗、刪除要確認', async ({ page }) => {
    let deleted = '';
    const data = structuredClone(designData);
    await openView(page, 'funds/liabilities', DESKTOP, data, {
      'DELETE /api/liabilities/:id': async (route, request) => {
        deleted = new URL(request.url()).pathname.split('/').pop()!;
        const next = structuredClone(data.snapshot);
        next.liabilities = next.liabilities.filter((l) => l.id !== deleted);
        next.totals.liabilities = next.liabilities.reduce((a, l) => a + l.twdValue, 0);
        await fulfillJson(route, next);
      },
    });
    const loan = liabRow(page, '學貸');
    await loan.click();
    await expect(loan).toHaveAttribute('aria-expanded', 'true');
    const detail = liabDetail(page);
    await expect(detail).toContainText('1.775%');
    await expect(detail).toContainText('7 期');
    await expect(detail).toContainText('就學貸款，共 29 期');
    await expect(detail).toContainText('下期應繳 NT$1,500');
    await expect(detail).not.toContainText('最近還款');
    // 本期已繳：沒有東西可以忽略
    await expect(detail.getByRole('button', { name: '忽略本期' })).toHaveCount(0);
    await shoot(page, 'liabilities-desktop-expanded');

    await detail.getByRole('button', { name: '記一筆還款' }).click();
    const pay = page.getByRole('dialog', { name: '記一筆還款' });
    await expect(pickedLiability(pay)).toHaveAccessibleName('學貸');
    await expect(pay.getByLabel(/實付金額/)).toHaveValue('1,500');
    await pay.getByRole('button', { name: '取消' }).click();
    await expect(pay).toHaveCount(0);

    await detail.getByRole('button', { name: '編輯' }).click();
    const edit = page.getByRole('dialog', { name: '編輯債務' });
    await expect(edit).toBeVisible();
    await edit.getByRole('button', { name: '取消' }).click();
    await expect(edit).toHaveCount(0);

    await detail.getByRole('button', { name: '刪除' }).click();
    const confirm = page.getByRole('alertdialog');
    await expect(confirm).toContainText('既有的還款紀錄會保留');
    await confirm.getByRole('button', { name: '確定刪除' }).click();
    await expect(liabRow(page, '學貸')).toHaveCount(0);
    expect(deleted).toBe(DESIGN_IDS.loan);
  });

  test('忽略本期：PUT 整筆負債（剩餘期數、繳款日、扣款帳戶都在），提醒消失', async ({ page }) => {
    const data = withPendingLoan();
    let body: Record<string, unknown> | null = null;
    await openView(page, 'funds/liabilities', DESKTOP, data, {
      'PUT /api/liabilities/:id': async (route, request: Request) => {
        body = request.postDataJSON();
        const next = structuredClone(designData.snapshot);
        next.liabilities = next.liabilities.map((l) =>
          l.id === DESIGN_IDS.loan ? { ...l, dueAckDate: '2026-09-10', due: { ...l.due, dueDate: '2026-09-10', paid: true, pending: false } } : l,
        );
        await fulfillJson(route, next);
      },
    });
    const loan = liabRow(page, '學貸');
    await expect(loan.locator('.due')).toHaveText('09/10 · 逾期');
    await expect(loan.locator('.due')).toHaveClass(/warn/);
    // 兩筆都在提醒：摘要列的待繳是合計，新增還款不預設帶哪一筆
    await expect(summary(page).locator('.ps-stat dd.warn')).toHaveText('NT$29,957');
    await loan.click();
    await expect(liabDetail(page)).toContainText('下期應繳 NT$1,500');
    await expect(liabDetail(page)).not.toContainText('未繳');
    await shoot(page, 'liabilities-desktop-pending');
    await liabDetail(page).getByRole('button', { name: '忽略本期' }).click();

    await expect(loan.locator('.due')).toHaveText('每月 10 日');
    expect(body).toEqual({
      kind: 'loan',
      institution: '學貸',
      currency: 'TWD',
      balance: 10_500,
      rate: 1.775,
      monthlyPayment: 1_500,
      termMonths: 7,
      dueDay: 10,
      cashId: DESIGN_IDS.cash.taishin,
      dueAckDate: '2026-09-10',
      note: '就學貸款，共 29 期',
      version: 1,
    });
    await expect(page.getByText(/已忽略「學貸」這期的提醒/)).toBeVisible();
  });

  test('還款紀錄：hover 出編輯／刪除；刪除講明不還原，確定後重載', async ({ page }) => {
    const data = structuredClone(designData);
    let deleted = '';
    await openView(page, 'funds/liabilities', DESKTOP, data, {
      'DELETE /api/repayments/:id': async (route, request) => {
        deleted = new URL(request.url()).pathname.split('/').pop()!;
        data.repayments!.repayments = data.repayments!.repayments.filter((r) => r.id !== deleted);
        await fulfillJson(route, { ok: true });
      },
      'GET /api/liabilities': async (route) =>
        fulfillJson(route, { repayments: data.repayments!.repayments, summary: { count: data.repayments!.repayments.length } }),
    });
    const first = repRows(page).nth(1);
    const tools = first.locator('.row-tools');
    await expect(tools).toHaveCSS('opacity', '0');
    await first.hover();
    await expect(tools).toHaveCSS('opacity', '1');
    await shoot(page, 'liabilities-desktop-row-tools');

    await tools.getByRole('button', { name: '編輯還款紀錄' }).click();
    const edit = page.getByRole('dialog', { name: '編輯還款紀錄' });
    await expect(edit.getByLabel(/實付金額/)).toHaveValue('5,000');
    await edit.getByRole('button', { name: '取消' }).click();
    await expect(edit).toHaveCount(0);

    await first.hover();
    await tools.getByRole('button', { name: '刪除還款紀錄' }).click();
    const confirm = page.getByRole('alertdialog');
    await expect(confirm).toContainText('不還原現金與負債');
    await shoot(page, 'liabilities-desktop-delete-confirm');
    await confirm.getByRole('button', { name: '確定刪除' }).click();
    await expect(repRows(page)).toHaveCount(4);
    await expect(page.locator('.wb-toast')).toHaveText('已刪除還款紀錄（現金與負債餘額未還原）');
    await expect(stat(page, '今年已還')).toHaveText('NT$27,340');
    await expect(repMeta(page)).toContainText('共 4 筆');
    expect(deleted).toBe(designData.repayments!.repayments.find((r) => r.date === '2026-09-05')!.id);
    // 待繳狀態拿還款紀錄算：刪完要重拉 snapshot
    expect(api.requests.filter((r) => r.startsWith('GET /api/snapshot')).length).toBeGreaterThanOrEqual(2);
  });

  test('還款紀錄還在讀：進度與今年已還是「—」，不閃「本期未繳」「0 / 7 期」', async ({ page }) => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    // 不走 openView：它等 networkidle，而這裡故意讓一個請求一直掛著
    api = await mockApi(page, designData, {
      overrides: {
        'GET /api/liabilities': async (route) => {
          await gate;
          await fulfillJson(route, designData.repayments);
        },
      },
    });
    await page.clock.setFixedTime(DESIGN_NOW);
    await page.setViewportSize(DESKTOP);
    await page.addInitScript(() => localStorage.setItem('mywallet.view', 'funds/liabilities'));
    await page.goto('/');
    await expect(liabRow(page, '信用卡').locator('.cap')).toHaveText('—');
    await expect(liabRow(page, '學貸').locator('.cap')).toHaveText('—');
    await expect(stat(page, '今年已還')).toHaveText('—');
    // 到期與摘要列的待繳是 snapshot 算的，不必等
    await expect(liabRow(page, '信用卡').locator('.due')).toHaveText('10/05 · 13 天');

    release();
    await expect(liabRow(page, '信用卡').locator('.cap')).toHaveText('本期未繳');
    await expect(liabRow(page, '學貸').locator('.cap')).toHaveText('已還 3 期 · 剩 7 期');
    await expect(stat(page, '今年已還')).toHaveText('NT$32,340');
  });

  test('唯讀（雲端沒開寫入）：看得到明細，沒有任何寫入入口', async ({ page }) => {
    const data = withPendingLoan();
    // 雲端唯讀的樣子：不能改資料、也不能直連券商
    data.snapshot.capabilities = { brokerActions: false, remoteSync: false, edit: false };
    await openView(page, 'funds/liabilities', DESKTOP, data);
    await expect(page.getByRole('button', { name: '新增還款' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: '新增債務' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: '更多動作' })).toHaveCount(0);
    await expect(page.getByRole('table', { name: '還款紀錄' }).locator('.row-tools')).toHaveCount(0);
    await liabRow(page, '學貸').click();
    await expect(liabDetail(page)).toContainText('1.775%');
    await expect(liabDetail(page).getByRole('button')).toHaveCount(0);
  });
});

test.describe('手機 390×844', () => {
  test('負債卡、還款紀錄 5 筆、今年已還；塞得進一個畫面', async ({ page }) => {
    await openView(page, 'funds/liabilities', MOBILE);
    const card = page.getByRole('region', { name: '信用卡' });
    await expect(card.locator('.bal')).toHaveText('−NT$28,457');
    await expect(card.locator('.due')).toHaveText('10/05 · 13 天');
    await expect(card.locator('.per')).toHaveText('應繳 NT$28,457');
    await expect(card.locator('.cap')).toHaveText('本期未繳');
    const loan = page.getByRole('region', { name: '學貸' });
    await expect(loan.locator('.bal')).toHaveText('−NT$10,500');
    await expect(loan.locator('.due')).toHaveText('每月 10 日');
    await expect(loan.locator('.per')).toHaveText('應繳 NT$1,500');
    await expect(loan.locator('.cap')).toHaveText('已還 3 期 · 剩 7 期');
    const log = page.getByRole('region', { name: '還款紀錄' });
    await expect(log.locator('.fd-m-row')).toHaveCount(5);
    await expect(log.locator('.fd-m-foot')).toHaveText('今年已還NT$32,340');
    // 塞得進一個畫面：不捲就看得到還款紀錄的最後一列（今年已還），沒被底部 tab 列與 ＋ 蓋住；
    // 也沒有橫向捲動。（內容區底部留給 tab 列的空白另算，不用剛好等於 0）
    const fit = await page.evaluate(() => {
      const tabbar = document.querySelector('nav[aria-label="主選單"]')!;
      const covers = [tabbar, ...tabbar.querySelectorAll('button, a')].map((el) => el.getBoundingClientRect().top);
      return {
        foot: document.querySelector('.fd-m-foot')!.getBoundingClientRect().bottom,
        cover: Math.min(...covers),
        page: document.documentElement.scrollWidth - innerWidth,
      };
    });
    expect(fit.foot).toBeLessThanOrEqual(fit.cover);
    expect(fit.page).toBeLessThanOrEqual(0);
    await shoot(page, 'liabilities-mobile');
  });

  test('點負債卡展開明細與動作；記一筆還款帶這筆', async ({ page }) => {
    await openView(page, 'funds/liabilities', MOBILE);
    const loan = page.getByRole('region', { name: '學貸' });
    const head = loan.getByRole('button', { expanded: false });
    await head.click();
    await expect(loan.locator('.fd-m-lia')).toHaveAttribute('aria-expanded', 'true');
    await expect(loan.locator('.lb-detail')).toContainText('1.775%');
    await shoot(page, 'liabilities-mobile-expanded');
    await loan.getByRole('button', { name: '記一筆還款' }).click();
    const pay = page.getByRole('dialog', { name: '記一筆還款' });
    await expect(pickedLiability(pay)).toHaveAccessibleName('學貸');
  });

  test('點一筆還款出編輯／刪除；刪除要確認', async ({ page }) => {
    await openView(page, 'funds/liabilities', MOBILE, designData, {
      'DELETE /api/repayments/:id': async (route) => fulfillJson(route, { ok: true }),
    });
    const log = page.getByRole('region', { name: '還款紀錄' });
    await log.getByRole('button', { name: /：編輯或刪除$/ }).first().click();
    const tools = log.locator('.fd-m-tools');
    await expect(tools).toContainText('刪除紀錄不還原現金與負債');
    await expect(tools.getByRole('button', { name: '編輯' })).toBeVisible();
    await tools.getByRole('button', { name: '刪除' }).click();
    await expect(page.getByRole('alertdialog')).toContainText('不還原現金與負債');
    await shoot(page, 'liabilities-mobile-delete-confirm');
    await page.getByRole('alertdialog').getByRole('button', { name: '取消' }).click();
  });

  test('hero ⋯：新增還款（帶信用卡）、新增債務', async ({ page }) => {
    await openView(page, 'funds/liabilities', MOBILE);
    await page.getByRole('button', { name: '更多動作' }).click();
    await expect(page.getByRole('menuitem', { name: '新增債務' })).toBeVisible();
    await page.getByRole('menuitem', { name: '新增還款' }).click();
    const pay = page.getByRole('dialog', { name: '記一筆還款' });
    await expect(pickedLiability(pay)).toHaveAccessibleName('信用卡');
  });
});
