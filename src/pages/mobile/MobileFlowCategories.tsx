import CategoryBars from '../../components/wb/CategoryBars';
import { signed } from '../../format';
import { monthLabel, monthOverMonth, type FlowRow } from '../../selectors/cashflow';
import { shiftMonth } from '../../selectors/dates';
import type { Ledgers, PageProps } from '../types';
import { categoryItems } from '../flow/parts/categories';
import { useFlowMonth } from '../../state/flowMonth';
import { pendingText } from '../../hooks/ledgerStatus';

interface Props extends PageProps {
  flow: FlowRow[] | null;
  /** 只拿來判斷「還在讀」還是「讀不到」（這張卡沒有通知列） */
  ledgers: Pick<Ledgers, 'expenses' | 'incomes' | 'recurringExpenses' | 'repayments'>;
}

/**
 * 手機 收支 › 分類：支出分類佔比 ＋ 相較上個月。月份跟「流水」同一個
 * （在流水翻到 8 月，這裡就是 8 月）。
 */
export default function MobileFlowCategories({ canEdit, open, flow, ledgers }: Props) {
  const [month, current] = useFlowMonth();
  const items = categoryItems(flow, month);
  const mom = flow ? monthOverMonth(flow, month) : null;
  const prev = shiftMonth(month, -1);

  return (
    <section className="m-card fl-m-cats" aria-label="分類佔比">
      <div className="fl-m-cats-head">
        <span>分類佔比 · {monthLabel(month, month.slice(0, 4) !== current.slice(0, 4))}</span>
        {canEdit && (
          <button type="button" className="m-link" onClick={() => open({ kind: 'expenseCategories' })}>
            管理分類
          </button>
        )}
      </div>
      {flow ? (
        <CategoryBars items={items} barHeight={7} gap={13} empty={`${monthLabel(month)}還沒有支出。`} />
      ) : (
        <div className="wb-empty">
          {pendingText([ledgers.expenses, ledgers.incomes, ledgers.recurringExpenses, ledgers.repayments], true)}
        </div>
      )}
      <div className="fl-m-cats-foot">
        <span className="k">相較 {monthLabel(prev)}</span>
        <span className="v">{mom === null ? '—' : signed(mom)}</span>
      </div>
    </section>
  );
}
