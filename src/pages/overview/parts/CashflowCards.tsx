import CategoryBars from '../../../components/wb/CategoryBars';
import { twdMoney, twdSigned } from '../../../format';
import { pendingText } from '../../../hooks/ledgerStatus';
import type { Ledger } from '../../../hooks/useLedger';
import { categoryColor, categoryShares, monthFlow, monthOverMonth, type FlowRow } from '../../../selectors/cashflow';
import { isoMonth, shiftMonth } from '../../../selectors/dates';
import { cashflowBars } from '../../../selectors/overview';

interface Props {
  /** 四本收支帳合成的流水；任一本還沒回來 → null */
  flow: readonly FlowRow[] | null;
  /**
   * 組成 `flow` 的四本帳（支出、固定收入、固定支出、還款）。`flow` 是 null 時
   * 用來分辨「還在讀」與「讀取失敗」—— 總覽沒有通知列，失敗要在卡片裡講出來。
   */
  books: readonly Pick<Ledger<unknown>, 'error'>[];
  now: Date;
}

const monthNo = (ym: string) => Number(ym.slice(5, 7));

/**
 * 總覽 › 現金流：左 5 右 7。左卡是本月收入／支出／還款三條與淨流入，
 * 右卡是本月支出的分類佔比與「相較上月」。
 *
 * 收入用次色，支出與還款是中性灰 —— 錢進出不是「漲跌」，淨流入與相較上月
 * 也不套漲跌色。
 */
export default function CashflowCards({ flow, books, now }: Props) {
  const month = isoMonth(now);
  const m = flow ? monthFlow(flow, month) : null;
  const bars = cashflowBars(m ?? { income: 0, expense: 0, repayment: 0, net: 0, count: 0, skipped: 0 });
  const cats = flow
    ? categoryShares(flow, month).map((c, i) => ({
        key: c.category,
        label: c.category,
        amount: c.amount,
        share: c.share,
        color: categoryColor(i),
      }))
    : [];
  const mom = flow ? monthOverMonth(flow, month) : null;
  const prev = monthNo(shiftMonth(month, -1));

  return (
    <div className="ov-flow">
      <section className="wb-card ov-flow-card" aria-label="本月現金流">
        <h2 className="wb-card-title">本月現金流</h2>
        <div className="ov-fbars">
          {bars.map((b) => (
            <div key={b.key} className={`ov-fbar ${b.key}`}>
              <span className="k">{b.label}</span>
              <span className="track">
                <span className="fill" style={{ width: `${(b.ratio * 100).toFixed(1)}%` }} />
              </span>
              <span className="v num">{m ? twdMoney(b.amount) : '—'}</span>
            </div>
          ))}
        </div>
        <div className="ov-flow-foot big">
          <span className="k">淨流入</span>
          <span className="v num" title={m ? `${m.count} 筆收支（含略過 ${m.skipped} 期）` : undefined}>
            {m ? twdSigned(m.net) : '—'}
          </span>
        </div>
      </section>

      <section className="wb-card ov-cat-card" aria-label="分類佔比">
        <h2 className="wb-card-title">
          分類佔比 · <span className="num">{monthNo(month)}</span> 月
        </h2>
        <div className="ov-cat-body">
          {flow ? (
            <CategoryBars items={cats} barHeight={8} gap={13} />
          ) : (
            <div className="wb-empty">{pendingText(books, true)}</div>
          )}
        </div>
        <div className="ov-flow-foot">
          <span className="k">
            相較 <span className="num">{prev}</span> 月
          </span>
          <span
            className="v num"
            title={mom === null ? '上個月還沒有任何紀錄' : '本月支出 − 上月支出（含固定支出，不含還款）'}
          >
            {mom === null ? '—' : twdSigned(mom)}
          </span>
        </div>
      </section>
    </div>
  );
}
