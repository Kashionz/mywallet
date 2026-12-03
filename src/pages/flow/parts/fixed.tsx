import type { BadgeTone } from '../../../components/wb/Badge';
import Switch from '../../../components/wb/Switch';
import { isoMonth } from '../../../selectors/dates';
import {
  dueRows,
  fixedCounts,
  fixedRows,
  monthlyFixed,
  type FixedKind,
  type FixedRow,
} from '../../../selectors/recurring';
import type { Ledgers, PageProps } from '../../types';
import { fixedRowTarget, switchTitle } from '../actions';

/** 固定收支的類型徽章：收入次色、支出中性、還款琥珀（設計稿畫面 13） */
export const KIND_BADGE: Record<FixedKind, { label: string; tone: BadgeTone }> = {
  income: { label: '收入', tone: 'accent2' },
  expense: { label: '支出', tone: 'neutral' },
  repayment: { label: '還款', tone: 'warn' },
};

type DataProps = Pick<PageProps, 'snap'> & { ledgers: Pick<Ledgers, 'incomes' | 'recurringExpenses'> };

/** 固定收支（桌機、手機）共用的資料：表格列、筆數、待確認、每月固定淨額 */
export function fixedData(props: DataProps, now: Date = new Date()) {
  const incomes = props.ledgers.incomes.data;
  const recurringExpenses = props.ledgers.recurringExpenses.data;
  const books = { incomes, recurringExpenses };
  /** 兩本規則都回來了嗎。還沒的話整張表（含待確認、筆數）先不列 —— 只列一半會讓
   *  「啟用中 3 條」之後跳成 4 條；hero 與合計顯示「—」而不是少算一本的數字 */
  const ready = Boolean(incomes && recurringExpenses);
  const rows = ready ? fixedRows(books, props.snap, now) : [];
  return {
    ready,
    rows,
    counts: fixedCounts(rows),
    due: ready ? dueRows(books, props.snap, now) : [],
    fixed: monthlyFixed(books, props.snap?.fx.rates, isoMonth(now)),
  };
}

/**
 * 名稱格滑過去的完整說明：分類、收款對象、期間、備註（設計稿的表沒有這些
 * 欄，舊版規則列有）。
 */
export function ruleDetail(row: FixedRow): string | undefined {
  const rule = row.income ?? row.expense;
  if (!rule) return row.liability ? `負債月付金 · ${row.liability.note || row.liability.institution}` : undefined;
  const merchant = row.expense?.merchant;
  const period = `${rule.startMonth.replace('-', '/')} 起${rule.endMonth ? `，至 ${rule.endMonth.replace('-', '/')}` : ''}`;
  return [rule.category, merchant, period, rule.note].filter(Boolean).join(' · ');
}

type NavProps = Pick<PageProps, 'canEdit' | 'open' | 'goto'>;

/** 這一列點得動嗎：還款列一律可以（只是換頁）；規則要能編輯、而且不是停用的 */
export function clickable(row: FixedRow, canEdit: boolean): boolean {
  const target = fixedRowTarget(row);
  return target === 'liabilities' || (target !== null && canEdit);
}

/** 點一列：規則開編輯視窗、還款列去 資金 › 負債 */
export function openFixedRow(props: NavProps, row: FixedRow): void {
  const target = fixedRowTarget(row);
  if (target === 'liabilities') props.goto({ group: 'funds', sub: 'liabilities' });
  else if (target && props.canEdit) props.open(target);
}

interface SwitchProps {
  row: FixedRow;
  canEdit: boolean;
  onArchive: (row: FixedRow) => void;
}

/**
 * 狀態開關。啟用中 → 關掉 = 停用（先確認）；停用／已結束的不能再打開
 * （disabled，滑過去有說明）；還款列與唯讀模式只顯示狀態。
 */
export function RuleSwitch({ row, canEdit, onArchive }: SwitchProps) {
  const on = row.status === 'on';
  const locked = !on && !row.liability;
  const onChange = locked
    ? () => undefined
    : canEdit && on && !row.liability
      ? (next: boolean) => {
          if (!next) onArchive(row);
        }
      : undefined;
  return (
    // 開關在可以點的列裡面：點開關不要順便打開編輯視窗
    // disabled 的按鈕在某些瀏覽器不顯示 title，外層也掛一份
    <span
      className="fl-sw"
      title={switchTitle(row, canEdit)}
      onClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => e.stopPropagation()}
    >
      <Switch
        checked={on}
        label={`${row.name} 啟用狀態`}
        onText={row.liability ? '來自負債' : '啟用'}
        offText={row.status === 'ended' ? '已結束' : '停用'}
        title={switchTitle(row, canEdit)}
        disabled={locked}
        onChange={onChange}
      />
    </span>
  );
}
