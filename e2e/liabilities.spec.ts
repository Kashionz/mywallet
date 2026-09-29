/**
 * 資金 › 負債（畫面 11 ／ 手機 9）：hero 的到期提醒、負債表展開明細與動作
 * （記一筆還款、忽略本期、編輯、刪除）、還款紀錄的編輯／刪除、今年已還、
 * 版面塞得進 1440×900 與 390×844。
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

const liabRow = (page: Page, name: string) => page.locator('.lb-row', { hasText: name });

test.describe('桌機 1440×900', () => {
  test('hero、負債表、今年已還；「看還款紀錄 →」到還款紀錄頁（設計稿數字）', async ({ page }) => {
    await openView(page, 'funds/liabilities', DESKTOP);
    await expect(page.locator('.wb-eyebrow')).toHaveText('資金 › 負債 · 總餘額');
    await expect(page.locator('.wb-big')).toHaveText('NT$38,957');
    const due = page.locator('.wb-kpi').nth(0);
    await expect(due.locator('.v.warn')).toHaveText('NT$28,457');
    await expect(due.locator('.c')).toHaveText('13 天內到期');
    await expect(page.locator('.wb-kpi').nth(1)).toContainText('2.1%佔總資產');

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

    // 提醒是琥珀、不是漲跌色；徽章也是
    const colors = await page.evaluate(() => {
      const c = (sel: string) => getComputedStyle(document.querySelector(sel)!).color;
      return { due: c('.lb-row .due.warn'), kpi: c('.wb-kpi .v.warn'), badge: c('.lb-kind.warn') };
    });
    expect(colors).toEqual({ due: 'rgb(161, 92, 0)', kpi: 'rgb(161, 92, 0)', badge: 'rgb(161, 92, 0)' });
    expect(await page.locator('main .up, main .down').count()).toBe(0);

    // 還款紀錄拆到自己一頁：這裡只剩負債表與底部的今年已還
    await expect(page.locator('.lb-rrow')).toHaveCount(0);
    await expect(page.locator('.lb .wb-card-foot .v')).toHaveText('NT$32,340');
    await shoot(page, 'liabilities-desktop');

    await page.getByRole('button', { name: '看還款紀錄 →' }).click();
    await expect(page.getByRole('navigation', { name: '資金分頁' }).locator('[aria-current="page"]')).toContainText('還款紀錄');
    await expect(page.locator('.wb-eyebrow')).toHaveText('資金 › 還款紀錄 · 今年已還');
    await expect(page.locator('.wb-big')).toHaveText('NT$32,340');
    await expect(page.locator('.wb-kpi').nth(0)).toContainText('NT$6,500本月已還');
    await expect(page.locator('.wb-kpi').nth(1)).toContainText('NT$60今年利息');
    await expect(page.locator('.lb-rrow')).toHaveCount(5);
    await expect(page.locator('.lb-rrow').first()).toContainText('09/10學貸−NT$1,500NT$1,482NT$18台新銀行');
    await expect(page.locator('.lb .wb-card-foot')).toHaveText('共 5 筆');
    expect(await page.locator('main .up, main .down').count()).toBe(0);
    await shoot(page, 'repayments-desktop');
  });

  test('版面：不捲整頁、欄寬照設計稿、數字等寬靠右', async ({ page }) => {
    await openView(page, 'funds/liabilities', DESKTOP);
    const m = await page.evaluate(() => {
      const main = document.querySelector('.wb-main')!;
      const card = document.querySelector('.wb-card.lb')!.getBoundingClientRect();
      const bal = getComputedStyle(document.querySelector('.lb-row .bal')!);
      return {
        pageScroll: document.documentElement.scrollHeight - innerHeight,
        mainScroll: main.scrollHeight - main.clientHeight,
        cardBottom: Math.round(card.bottom),
        cols: getComputedStyle(document.querySelector('.lb-row')!).gridTemplateColumns.split(' ').slice(0, 5),
        balFont: bal.fontFamily,
        balAlign: bal.textAlign,
        balNums: bal.fontVariantNumeric,
      };
    });
    expect(m.pageScroll).toBeLessThanOrEqual(0);
    expect(m.mainScroll).toBeLessThanOrEqual(0);
    expect(m.cardBottom).toBeLessThanOrEqual(900);
    expect(m.cols).toEqual(['130px', '92px', '104px', '96px', '88px']);
    expect(m.balFont).toContain('SF Mono');
    expect(m.balAlign).toBe('right');
    expect(m.balNums).toBe('tabular-nums');

    // 還款紀錄頁：一樣不捲整頁；日期固定 70px、負債欄隨卡片寬度伸縮、金額固定 104px
    await openView(page, 'funds/repayments', DESKTOP);
    const r = await page.evaluate(() => {
      const main = document.querySelector('.wb-main')!;
      const row = document.querySelector('.lb-rrow')!;
      return {
        pageScroll: document.documentElement.scrollHeight - innerHeight,
        mainScroll: main.scrollHeight - main.clientHeight,
        rcols: getComputedStyle(row).gridTemplateColumns.split(' '),
        rowRight: Math.round(row.getBoundingClientRect().right),
        cardRight: Math.round(document.querySelector('.wb-card.lb')!.getBoundingClientRect().right),
      };
    });
    expect(r.pageScroll).toBeLessThanOrEqual(0);
    expect(r.mainScroll).toBeLessThanOrEqual(0);
    expect(r.rcols).toHaveLength(7);
    expect(r.rcols[0]).toBe('70px');
    expect(parseFloat(r.rcols[1]!)).toBeGreaterThanOrEqual(110);
    expect(r.rcols[2]).toBe('104px');
    // 欄位鋪滿整張卡，不是擠在左邊
    expect(r.cardRight - r.rowRight).toBeLessThanOrEqual(2);
  });

  test('長清單：負債頁與還款紀錄頁各自在卡片裡捲，整頁不捲', async ({ page }) => {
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
    const measure = (body: string) =>
      page.evaluate((sel) => {
        const el = (s: string) => document.querySelector(s)!;
        const main = el('.wb-main');
        return {
          page: document.documentElement.scrollHeight - innerHeight,
          main: main.scrollHeight - main.clientHeight,
          scrolls: el(sel).scrollHeight > el(sel).clientHeight,
          visible: el(sel).clientHeight,
          foot: Math.round(el('.lb .wb-card-foot').getBoundingClientRect().bottom),
        };
      }, body);

    await openView(page, 'funds/liabilities', DESKTOP, data);
    const liab = await measure('.lb-body');
    expect(liab.page).toBeLessThanOrEqual(0);
    expect(liab.main).toBeLessThanOrEqual(0);
    expect(liab.scrolls).toBe(true);
    // 整張卡都給負債表（原本只有一半）
    expect(liab.visible).toBeGreaterThanOrEqual(500);
    expect(liab.foot).toBeLessThanOrEqual(900);
    await shoot(page, 'liabilities-desktop-long');

    await openView(page, 'funds/repayments', DESKTOP, data);
    const rep = await measure('.lb-rbody');
    expect(rep.page).toBeLessThanOrEqual(0);
    expect(rep.main).toBeLessThanOrEqual(0);
    expect(rep.scrolls).toBe(true);
    expect(rep.visible).toBeGreaterThanOrEqual(500);
    expect(rep.foot).toBeLessThanOrEqual(900);
    await shoot(page, 'repayments-desktop-long');
  });

  test('列高跟著表格密度（--rpy）', async ({ page }) => {
    for (const [density, liab, rep] of [
      ['comfortable', '17px', '13px'],
      ['standard', '12px', '8px'],
      ['compact', '9px', '5px'],
    ] as const) {
      await openView(page, 'funds/liabilities', DESKTOP, designData, {}, { 'mywallet.density': density });
      const gotLiab = await page.evaluate(() => getComputedStyle(document.querySelector('.lb-row')!).paddingTop);
      if (density !== 'standard') await shoot(page, `liabilities-desktop-${density}`);
      await openView(page, 'funds/repayments', DESKTOP, designData, {}, { 'mywallet.density': density });
      const gotRep = await page.evaluate(() => getComputedStyle(document.querySelector('.lb-rrow')!).paddingTop);
      expect({ liab: gotLiab, rep: gotRep }).toEqual({ liab, rep });
    }
  });

  test('新增還款（還款紀錄頁）：只有信用卡在提醒 → 還款視窗帶好信用卡與餘額', async ({ page }) => {
    await openView(page, 'funds/repayments', DESKTOP);
    await page.getByRole('button', { name: '新增還款' }).click();
    const dialog = page.getByRole('dialog', { name: '記一筆還款' });
    await expect(dialog).toBeVisible();
    await expect(pickedLiability(dialog)).toHaveAccessibleName('信用卡');
    await expect(dialog.getByLabel(/實付金額/)).toHaveValue('28,457');
    await expect(dialog.getByText('還款後負債餘額')).toBeVisible();
  });

  test('新增債務是 hero 的主鈕（沒有 ⋯、沒有新增還款）→ 開既有的負債視窗', async ({ page }) => {
    await openView(page, 'funds/liabilities', DESKTOP);
    await expect(page.getByRole('button', { name: '新增還款' })).toHaveCount(0);
    await expect(page.locator('.wb-hero').getByRole('button', { name: '更多動作' })).toHaveCount(0);
    await page.getByRole('button', { name: '新增債務' }).click();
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
    const detail = page.locator('.lb-open');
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
    // 兩筆都在提醒：KPI 合計，新增還款不預設帶哪一筆
    await expect(page.locator('.wb-kpi .v.warn')).toHaveText('NT$29,957');
    await loan.click();
    await expect(page.locator('.lb-open')).toContainText('下期應繳 NT$1,500');
    await expect(page.locator('.lb-open')).not.toContainText('未繳');
    await shoot(page, 'liabilities-desktop-pending');
    await page.locator('.lb-open').getByRole('button', { name: '忽略本期' }).click();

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
    await openView(page, 'funds/repayments', DESKTOP, data, {
      'DELETE /api/repayments/:id': async (route, request) => {
        deleted = new URL(request.url()).pathname.split('/').pop()!;
        data.repayments!.repayments = data.repayments!.repayments.filter((r) => r.id !== deleted);
        await fulfillJson(route, { ok: true });
      },
      'GET /api/liabilities': async (route) =>
        fulfillJson(route, { repayments: data.repayments!.repayments, summary: { count: data.repayments!.repayments.length } }),
    });
    const first = page.locator('.lb-rrow').nth(1);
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
    await confirm.getByRole('button', { name: '確定刪除' }).click();
    await expect(page.locator('.lb-rrow')).toHaveCount(4);
    await expect(page.getByText('已刪除還款紀錄（現金與負債餘額未還原）。')).toBeVisible();
    await expect(page.locator('.wb-big')).toHaveText('NT$27,340');
    await expect(page.locator('.lb .wb-card-foot')).toHaveText('共 4 筆');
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
    await expect(page.locator('.lb .wb-card-foot .v')).toHaveText('—');
    // 到期與 KPI 是 snapshot 算的，不必等
    await expect(liabRow(page, '信用卡').locator('.due')).toHaveText('10/05 · 13 天');

    release();
    await expect(liabRow(page, '信用卡').locator('.cap')).toHaveText('本期未繳');
    await expect(liabRow(page, '學貸').locator('.cap')).toHaveText('已還 3 期 · 剩 7 期');
    await expect(page.locator('.lb .wb-card-foot .v')).toHaveText('NT$32,340');
  });

  test('唯讀（雲端沒開寫入）：看得到明細，沒有任何寫入入口', async ({ page }) => {
    const data = withPendingLoan();
    // 雲端唯讀的樣子：不能改資料、也不能直連券商
    data.snapshot.capabilities = { brokerActions: false, remoteSync: false, edit: false };
    await openView(page, 'funds/liabilities', DESKTOP, data);
    await expect(page.getByRole('button', { name: '新增還款' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: '更多動作' })).toHaveCount(0);
    await expect(page.locator('.lb-rrow .row-tools')).toHaveCount(0);
    await liabRow(page, '學貸').click();
    await expect(page.locator('.lb-open')).toContainText('1.775%');
    await expect(page.locator('.lb-actions')).toHaveCount(0);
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
    await expect(page.locator('.lb-mrow')).toHaveCount(5);
    await expect(page.locator('.lb-mfoot')).toHaveText('今年已還NT$32,340');
    const overflow = await page.evaluate(() => {
      const el = document.querySelector('.m-content')!;
      return { content: el.scrollHeight - el.clientHeight, page: document.documentElement.scrollWidth - innerWidth };
    });
    expect(overflow.content).toBeLessThanOrEqual(0);
    expect(overflow.page).toBeLessThanOrEqual(0);
    await shoot(page, 'liabilities-mobile');
  });

  test('點負債卡展開明細與動作；記一筆還款帶這筆', async ({ page }) => {
    await openView(page, 'funds/liabilities', MOBILE);
    const loan = page.getByRole('region', { name: '學貸' });
    await loan.locator('.lb-msum').click();
    await expect(loan.locator('.lb-msum')).toHaveAttribute('aria-expanded', 'true');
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
    await page.locator('.lb-mrow').first().click();
    await expect(page.locator('.lb-mtools')).toContainText('刪除紀錄不還原現金與負債');
    await page.locator('.lb-mtools').getByRole('button', { name: '刪除' }).click();
    await expect(page.getByRole('alertdialog')).toContainText('不還原現金與負債');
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
