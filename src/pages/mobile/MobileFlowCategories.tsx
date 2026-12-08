import { ratioPct, twdMoney, twdSigned } from '../../format';
import { monthFlow, monthLabel, monthOverMonth, type FlowRow } from '../../selectors/cashflow';
import { shiftMonth } from '../../selectors/dates';
import type { Ledgers, PageProps } from '../types';
import { categoryCompare, deltaText, drillCategory } from '../flow/parts/categories';
import FlowMonth from '../flow/parts/FlowMonth';
import { useFlowMonth } from '../../state/flowMonth';
import { pendingText } from '../../hooks/ledgerStatus';
import { fillStyle } from '../../components/wb/barFill';

interface Props extends PageProps {
  flow: FlowRow[] | null;
  /** 只拿來判斷「還在讀」還是「讀不到」（這一頁沒有通知列） */
  ledgers: Pick<Ledgers, 'expenses' | 'incomes' | 'recurringExpenses' | 'repayments'>;
}

/**
 * 手機 收支 › 分類，跟桌機同樣的內容：月份 → 每個支出分類（金額、佔比條、筆數、
 * 跟上個月比）→ 合計與相較上月。點一個分類到流水、只看它。月份跟「流水」同一個。
 * 增減用中性色（收支不是漲跌）。
 */
export default function MobileFlowCategories(props: Props) {
  const { canEdit, open, flow, ledgers } = props;
  const [month, current] = useFlowMonth();
  const rows = categoryCompare(flow, month);
  const m = flow ? monthFlow(flow, month) : null;
  const mom = flow ? monthOverMonth(flow, month) : null;
  const prev = shiftMonth(month, -1);

  return (
    <div className="fl-m-page">
      <div className="fl-m-bar">
        <FlowMonth flow={flow} className="fl-m-month" />
        {canEdit && (
          <button type="button" className="m-link" onClick={() => open({ kind: 'expenseCategories' })}>
            管理分類
          </button>
        )}
      </div>
      <section className="fl-m-sec fl-m-cats" aria-label="分類佔比">
        <div className="fl-m-sec-head">
          <h2 className="fl-m-h">分類佔比 · {monthLabel(month, current)}</h2>
        </div>
        {!flow ? (
          <div className="wb-empty">
            {pendingText([ledgers.expenses, ledgers.incomes, ledgers.recurringExpenses, ledgers.repayments], true)}
          </div>
        ) : rows.length === 0 ? (
          <div className="wb-empty">{monthLabel(month)}還沒有支出。</div>
        ) : (
          <div className="fl-m-cat-list">
            {rows.map((row) => {
              const body = (
                <>
                  <span className="row">
                    <span className="n">
                      <s style={{ background: row.color }} aria-hidden="true" />
                      {row.label}
                    </span>
                    <span className="v num">{twdMoney(row.amount)}</span>
                  </span>
                  <span className="track" aria-hidden="true">
                    <span
                      className="fill fx-fill"
                      style={fillStyle(row.share * 100, { background: row.color })}
                    />
                  </span>
                  <span className="s">
                    <span className="num">{ratioPct(row.share)}</span> · <span className="num">{row.count}</span> 筆
                    {row.delta !== null && (
                      <>
                        {' '}
                        · 較上月 <span className="num">{deltaText(row.delta)}</span>
                      </>
                    )}
                  </span>
                </>
              );
              return row.amount > 0 ? (
                <button
                  key={row.key}
                  type="button"
                  className="wb-cat fl-m-cat"
                  aria-label={`${row.label} ${twdMoney(row.amount)}：看這個分類的流水`}
                  onClick={() => drillCategory(props, row.key)}
                >
                  {body}
                </button>
              ) : (
                <div key={row.key} className="wb-cat fl-m-cat gone">
                  {body}
                </div>
              );
            })}
          </div>
        )}
        <div className="fl-m-cats-foot">
          <span className="k">相較 {monthLabel(prev)}</span>
          <span className="v">{mom === null ? '—' : twdSigned(mom)}</span>
        </div>
        <div className="fl-m-foot">
          <span className="k">合計（不含還款）</span>
          <span className="v">{m ? twdMoney(m.expense) : '—'}</span>
        </div>
      </section>
    </div>
  );
}
