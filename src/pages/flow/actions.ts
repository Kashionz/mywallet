import { api } from '../../api';
import type { MoreItem } from '../../components/wb/MoreMenu';
import { flowAmountText, type FlowRow } from '../../selectors/cashflow';
import { ackPayload } from '../../selectors/liabilities';
import type { DueRow, FixedRow } from '../../selectors/recurring';
import { askVia } from '../pageActions';
import type { Ledgers, PageProps, Pending } from '../types';

/**
 * 收支群組的動作：編輯／刪除一列流水、確認／略過一期、停用規則，以及
 * 設計稿沒畫、但既有功能需要的入口（桌機 hero 的 ⋯、手機 hero 的 ⋯）。
 *
 * 刪除一律講清楚「什麼會變、什麼不會變」：收支流水帳本來就不動現金，
 * 刪掉也不會還原或扣回任何餘額（CLAUDE.md：刪除紀錄不還原持倉／現金／負債）。
 */

type Ctx = Pick<PageProps, 'canEdit' | 'open' | 'ask' | 'handleConflict'>;
type FlowLedgers = Pick<Ledgers, 'expenses' | 'incomes' | 'recurringExpenses'>;

/**
 * 寫入失敗時：409（別處改過）交給 App 提示並重拉；其他錯誤照舊往上丟，
 * 確認框留著、可以再按一次（跟交易紀錄、帳戶的刪除同一套）。
 */
async function guarded(ctx: Ctx, work: () => Promise<void>): Promise<void> {
  try {
    await work();
  } catch (e) {
    if (await ctx.handleConflict(e)) return;
    throw e;
  }
}

/* ---------- 入口 ---------- */

/** 新增規則的兩個選項（桌機「新增規則」鈕、手機 ⋯ 共用） */
export function ruleItems(ctx: Ctx): MoreItem[] {
  if (!ctx.canEdit) return [];
  return [
    { key: 'income-rule', label: '新增固定收入', onSelect: () => ctx.open({ kind: 'incomeRule' }) },
    { key: 'expense-rule', label: '新增固定支出', onSelect: () => ctx.open({ kind: 'expenseRule' }) },
  ];
}

const categoriesItem = (ctx: Ctx): MoreItem => ({
  key: 'categories',
  label: '管理分類',
  onSelect: () => ctx.open({ kind: 'expenseCategories' }),
});

const recordItem = (ctx: Ctx): MoreItem => ({
  key: 'record',
  label: '記一筆收支',
  onSelect: () => ctx.open({ kind: 'record', tab: 'expense' }),
});

/** 桌機 流水 hero 的 ⋯（「記一筆」已經是主鈕） */
export function ledgerMenu(ctx: Ctx): MoreItem[] {
  if (!ctx.canEdit) return [];
  return [...ruleItems(ctx), categoriesItem(ctx)];
}

/**
 * 手機 hero 的 ⋯。手機的 ＋ 開的是記一筆的交易分頁，這裡直接開到收支分頁；
 * 固定收支沒有 hero 鈕列，新增規則也在這裡。
 */
export function mobileFlowMenu(ctx: Ctx, sub: string): MoreItem[] {
  if (!ctx.canEdit) return [];
  switch (sub) {
    case 'ledger':
      return [recordItem(ctx), ...ruleItems(ctx), categoriesItem(ctx)];
    case 'recurring':
      return [...ruleItems(ctx), recordItem(ctx)];
    case 'categories':
      return [categoriesItem(ctx), recordItem(ctx)];
    case 'cashflow':
      return [recordItem(ctx), categoriesItem(ctx)];
    default:
      return [];
  }
}

/* ---------- 流水的一列 ---------- */

/** 這一列能開哪個編輯視窗。略過的那一期與還款沒有（還款在負債頁改） */
export function editTarget(row: FlowRow): Pending {
  if (row.expense) return { kind: 'expense', row: row.expense };
  if (row.incomeOccurrence && row.status === 'received') return { kind: 'incomeReceive', row: row.incomeOccurrence };
  if (row.expenseOccurrence && row.status === 'paid') return { kind: 'expensePay', row: row.expenseOccurrence };
  return null;
}

/** 刪得掉嗎：還款不行（會動現金與負債，要去負債頁處理） */
export const canDelete = (row: FlowRow): boolean =>
  Boolean(row.expense || row.incomeOccurrence || row.expenseOccurrence);

export function deleteFlowRow(ctx: Ctx, ledgers: FlowLedgers, row: FlowRow): void {
  const amount = flowAmountText(row);
  if (row.expense) {
    const id = row.expense.id;
    const income = row.expense.kind === 'income';
    ctx.ask(
      income ? '刪除收入' : '刪除支出',
      income
        ? `確定刪除 ${row.date}「${row.title}」${amount}？\n\n這筆收入本來就沒有存進現金，刪除後現金與淨資產都不會變動。`
        : `確定刪除 ${row.date}「${row.title}」${amount}？\n\n消費紀錄本來就不扣現金，刪除後現金與淨資產都不會變動。`,
      () =>
        guarded(ctx, async () => {
          await api.deleteExpense(id);
          ledgers.expenses.setNotice(income ? '已刪除收入。' : '已刪除支出。');
          await ledgers.expenses.reload();
        }),
    );
    return;
  }
  const skipped = row.status === 'skipped';
  if (row.incomeOccurrence) {
    const o = row.incomeOccurrence;
    ctx.ask(
      skipped ? '刪除略過紀錄' : '刪除收入紀錄',
      `確定刪除「${o.sourceName}」${o.period} 的${skipped ? '略過' : `收到 ${amount} `}紀錄？\n\n` +
        `刪除後 ${o.period} 會重新出現在待確認清單。收入流水本來就沒有存進現金，現金餘額不會變動。`,
      () =>
        guarded(ctx, async () => {
          await api.deleteIncomeOccurrence(o.id);
          ledgers.incomes.setNotice(`已刪除紀錄，${o.period} 回到待確認。`);
          await ledgers.incomes.reload();
        }),
    );
    return;
  }
  if (row.expenseOccurrence) {
    const o = row.expenseOccurrence;
    ctx.ask(
      skipped ? '刪除略過紀錄' : '刪除固定支出紀錄',
      `確定刪除「${o.itemName}」${o.period} 的${skipped ? '略過' : `支付 ${amount} `}紀錄？\n\n` +
        `刪除後 ${o.period} 會重新出現在待確認清單。固定支出流水本來就沒有扣現金，現金餘額不會變動。`,
      () =>
        guarded(ctx, async () => {
          await api.deleteExpenseOccurrence(o.id);
          ledgers.recurringExpenses.setNotice(`已刪除紀錄，${o.period} 回到待確認。`);
          await ledgers.recurringExpenses.reload();
        }),
    );
  }
}

/* ---------- 固定收支 ---------- */

/** 確認收到／確認支付／確認還款：開既有的記帳視窗 */
export function confirmDue(ctx: Ctx, due: DueRow): void {
  if (due.income) ctx.open({ kind: 'incomeReceive', rule: due.income, period: due.period });
  else if (due.expense) ctx.open({ kind: 'expensePay', rule: due.expense, period: due.period });
  else if (due.liability) {
    ctx.open({ kind: 'repayment', preset: { liabilityId: due.liability.id, amount: Math.abs(due.amount) } });
  }
}

/**
 * 不是刪除的確認（略過、停用）：共用的確認框預設寫「確定刪除」，這裡換成
 * 真正會發生的事，不然按下去之前會以為要刪東西。
 */
function confirmAction(ctx: Ctx, title: string, body: string, confirmLabel: string, run: () => Promise<void>) {
  askVia(ctx.open)(title, body, () => guarded(ctx, run), confirmLabel);
}

export function skipDue(ctx: Ctx & Pick<PageProps, 'snap' | 'apply'>, ledgers: FlowLedgers, due: DueRow): void {
  if (!ctx.canEdit) return;
  if (due.liability) {
    const liability = due.liability;
    const payload = ackPayload(liability);
    if (!payload) return;
    confirmAction(
      ctx,
      '略過本期',
      `確定略過「${due.name}」${due.period} 的還款提醒？\n\n` +
        '只取消本期提醒，不記錄還款、不扣現金、不改負債餘額；下一期到期仍會提示。',
      '略過這一期',
      async () => {
        ctx.apply(await api.updateLiability(liability.id, payload, ctx.snap?.version));
      },
    );
    return;
  }
  const income = due.kind === 'income';
  confirmAction(
    ctx,
    '略過本期',
    `確定略過「${due.name}」${due.period}？\n\n這一期不會計入${income ? '收入' : '支出'}，也不再列在待確認。` +
      '之後要補記，到流水刪掉這筆「略過」紀錄即可。',
    '略過這一期',
    async () => {
      if (due.income) {
        await api.skipIncome(due.income.id, due.period);
        ledgers.incomes.setNotice('已略過本期收入。');
        await ledgers.incomes.reload();
      } else if (due.expense) {
        await api.skipRecurringExpense(due.expense.id, due.period);
        ledgers.recurringExpenses.setNotice('已略過本期支出。');
        await ledgers.recurringExpenses.reload();
      }
    },
  );
}

/** 開關 on → off：停用（archive）。之前沒處理的期別仍會留在待確認 */
export function archiveRule(ctx: Ctx, ledgers: FlowLedgers, row: FixedRow): void {
  const income = row.kind === 'income';
  confirmAction(
    ctx,
    income ? '停用固定收入' : '停用固定支出',
    `停用「${row.name}」後不再產生之後的待確認項目，歷史流水會保留；到這個月為止還沒處理的期別仍可確認或略過。\n\n` +
      '停用後不能重新啟用，之後需要時請新增一條規則。',
    '停用',
    async () => {
      if (row.income) {
        await api.archiveRecurringIncome(row.income.id);
        ledgers.incomes.setNotice('已停用固定收入。');
        await ledgers.incomes.reload();
      } else if (row.expense) {
        await api.archiveRecurringExpense(row.expense.id);
        ledgers.recurringExpenses.setNotice('已停用固定支出。');
        await ledgers.recurringExpenses.reload();
      }
    },
  );
}

/** 點一列：規則開編輯視窗；還款列去負債頁；停用的規則不能編輯（跟舊版一樣） */
export function fixedRowTarget(row: FixedRow): Pending | 'liabilities' | null {
  if (row.liability) return 'liabilities';
  if (row.status === 'off') return null;
  if (row.income) return { kind: 'incomeRule', row: row.income };
  if (row.expense) return { kind: 'expenseRule', row: row.expense };
  return null;
}

/** 開關旁邊的說明 */
export function switchTitle(row: FixedRow, canEdit: boolean): string | undefined {
  if (row.liability) return '負債的月付金，到 資金 › 負債 修改';
  if (row.status === 'off') return '已停用的規則不能重新啟用（停用時已鎖定結束月份）；需要時請新增一條規則';
  if (row.status === 'ended') return '已過結束月份，不會再產生新的一期；要延長請編輯規則的結束月份';
  return canEdit ? '關閉 = 停用這條規則' : undefined;
}
