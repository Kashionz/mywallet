/** Mac 遠端桌面與手機共用的同步入口；全程攔截 API，不連真券商。 */
import { expect, test } from '@playwright/test';
import { designData } from './fixtures/design-data';
import { mockApi, fulfillJson, collectPageErrors } from './fixtures/mock-api';

for (const [label, viewport] of [['桌面', { width: 1440, height: 900 }], ['手機', { width: 390, height: 844 }]] as const) {
  test(`${label}：信用卡套用帶預覽版本與選定 key，不帶金額或綁定`, async ({ page }) => {
    const sent: { kind: string; payload: Record<string, unknown> }[] = [];
    const api = await mockApi(page, { ...designData, snapshot: { ...designData.snapshot, version: 99,
      capabilities: { brokerActions: false, edit: true, remoteSync: true, remoteSyncTools: true } } }, {
      overrides: { 'POST /api/jobs': (route, request) => {
        const body = request.postDataJSON() as typeof sent[number];
        sent.push(body);
        const result = body.kind === 'cash.plan' ? {
          ok: true, source: 'esun', version: 4, items: [], recommended: [], counts: {}, actionable: [], candidates: {},
          cards: { source: 'esun', counts: { update: 1 }, actionable: ['fixture-card'], recommended: ['fixture-card'], candidates: {},
            items: [{ key: 'fixture-card', label: '測試信用卡', currency: 'TWD', sourceAmount: 200, localAmount: 100,
              liabilityId: 'fixture-lia', institution: '測試', diff: 100, action: 'update', hint: '' }] },
        } : { cardSyncResult: { source: 'esun', updated: [{ liabilityId: 'fixture-lia', key: 'fixture-card', label: '測試', before: 100, after: 200 }], created: [], count: 1 } };
        return fulfillJson(route, { id: 'j', ...body, status: 'done', error: '', result });
      } },
    });
    await page.setViewportSize(viewport);
    await page.addInitScript(() => localStorage.setItem('mywallet.view', 'funds/liabilities'));
    await page.goto('/', { waitUntil: 'networkidle' });
    if (label === '手機') {
      await page.getByRole('button', { name: '更多動作', exact: true }).first().click();
      await page.getByRole('menuitem', { name: '同步負債', exact: true }).click();
    } else await page.getByRole('button', { name: '同步負債', exact: true }).click();
    await page.getByRole('button', { name: '套用 1 個項目' }).click();
    await expect.poll(() => sent.find((j) => j.kind === 'cash.apply')?.payload).toEqual({
      source: 'esun', keys: [], cardKeys: ['fixture-card'], version: 4,
    });
    expect(api.unmocked).toEqual([]);
  });

  test(`${label}：銀行與信用卡入口走 Windows 佇列、不送登入憑證`, async ({ page }) => {
    const errors = collectPageErrors(page);
    const sent: { kind: string; payload: Record<string, unknown> }[] = [];
    const api = await mockApi(page, { ...designData, snapshot: { ...designData.snapshot,
      cashLinks: undefined, liabilityLinks: undefined,
      capabilities: { brokerActions: false, edit: true, remoteSync: true, remoteSyncTools: true } } }, {
      overrides: { 'POST /api/jobs': (route, request) => {
        const body = request.postDataJSON() as typeof sent[number];
        sent.push(body);
        return fulfillJson(route, { id: 'j', ...body, status: 'done', error: '', result: {
          ok: false, source: body.payload.source, errorCode: 'ESUN_NEEDS_QUERY', error: '請在 Windows 登入並查詢銀行',
          items: [], recommended: [], counts: {}, actionable: [], candidates: {}, needsCredentials: true,
        } });
      } },
    });
    await page.setViewportSize(viewport);
    await page.addInitScript(() => localStorage.setItem('mywallet.view', 'funds/liabilities'));
    await page.goto('/', { waitUntil: 'networkidle' });
    if (label === '手機') {
      await page.getByRole('button', { name: '更多動作', exact: true }).first().click();
      await page.getByRole('menuitem', { name: '同步負債', exact: true }).click();
    } else await page.getByRole('button', { name: '同步負債', exact: true }).click();
    await expect(page.getByRole('dialog')).toBeVisible();
    await expect(page.getByText('請在 Windows 登入並查詢銀行')).toBeVisible();
    await expect(page.getByLabel('網銀密碼')).toHaveCount(0);
    expect(sent).toEqual([{ kind: 'cash.plan', payload: { source: 'esun' } }]);
    expect(api.unmocked).toEqual([]);
    expect(errors).toEqual([]);
  });

  test(`${label}：永豐成交同步使用遠端指令`, async ({ page }) => {
    const sent: string[] = [];
    const api = await mockApi(page, { ...designData, snapshot: { ...designData.snapshot,
      capabilities: { brokerActions: false, edit: true, remoteSync: true, remoteSyncTools: true } } }, {
      overrides: { 'POST /api/jobs': (route, request) => {
        const body = request.postDataJSON() as { kind: string };
        sent.push(body.kind);
        return fulfillJson(route, { id: 'j', ...body, status: 'done', error: '', result: { added: 0 } });
      } },
    });
    await page.setViewportSize(viewport);
    await page.addInitScript(() => localStorage.setItem('mywallet.view', 'invest/trades'));
    await page.goto('/', { waitUntil: 'networkidle' });
    await page.getByRole('button', { name: '同步紀錄', exact: true }).click();
    await expect(page.getByText(/本次沒有新增成交/)).toBeVisible();
    expect(sent).toEqual(['deals.sync']);
    expect(api.unmocked).toEqual([]);
  });
}
