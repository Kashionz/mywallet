import type { CSSProperties } from 'react';
import CategoryBars from '../../../components/wb/CategoryBars';
import { twdMoney, twdSigned } from '../../../format';
import { pendingText } from '../../../hooks/ledgerStatus';
import type { Ledger } from '../../../hooks/useLedger';
import { categoryColor, categoryShares, monthFlow, monthOverMonth, type FlowRow } from '../../../selectors/cashflow';
import { isoMonth, shiftMonth } from '../../../selectors/dates';
import { cashflowWaterfall, type WaterfallBar } from '../../../selectors/overview';

interface Props {
  /** 四本收支帳合成的流水；任一本還沒回來 → null */
  flow: readonly FlowRow[] | null;
  /**
   * 組成 `flow` 的四本帳（支出、固定收入、固定支出、還款）。`flow` 是 null 時
   * 用來分辨「還在讀」與「讀取失敗」—— 總覽沒有通知列，失敗要在區塊裡講出來。
   */
  books: readonly Pick<Ledger<unknown>, 'error'>[];
  now: Date;
  /** 看哪個月（YYYY-MM）；省略 = `now` 那個月（總覽的用法） */
  month?: string;
  /** 給了就能點分類（收支 › 現金流：點了到流水只看這個分類）；省略是純顯示 */
  onCategory?: (key: string) => void;
}

const monthNo = (ym: string) => Number(ym.slice(5, 7));

const pctVar = (n: number) => `${Math.round(n * 100) / 100}%`;

/**
 * 瀑布一段的裁切（27-fx-content.css）：填色佔滿軌道，`inset(0 r 0 l)` 露出
 * start..end；`--wf-l0／--wf-r0` 是進場起點 —— 寬 0、貼在長出來的那一邊。
 * `--wf-i` 是由上往下的順序（每段晚 0.06s）。
 */
function waterfallStyle(b: WaterfallBar, i: number): CSSProperties {
  const anchor = b.grow === 'left' ? b.start : b.end;
  return {
    '--wf-l': pctVar(b.start),
    '--wf-r': pctVar(100 - b.end),
    '--wf-l0': pctVar(anchor),
    '--wf-r0': pctVar(100 - anchor),
    '--wf-i': i,
  } as CSSProperties;
}

/**
 * 一個月的現金流：左邊收入 → 支出 → 還款 → 淨流入的橫向瀑布（`cashflowWaterfall`）
 * 與淨流入，右邊支出的分類佔比與「相較上月」。總覽與 收支 › 現金流 共用。
 *
 * 收入用次色，支出與還款是中性灰 —— 錢進出不是「漲跌」，淨流入與相較上月
 * 也不套漲跌色。不用外框卡片：兩個區塊靠標題下的髮絲線分開。
 */
export default function CashflowCards({ flow, books, now, month: picked, onCategory }: Props) {
  const current = isoMonth(now);
  const month = picked ?? current;
  const m = flow ? monthFlow(flow, month) : null;
  const wf = cashflowWaterfall(m ?? { income: 0, expense: 0, repayment: 0, net: 0, count: 0, skipped: 0 });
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
  const title = month === current ? '本月現金流' : `${monthNo(month)} 月現金流`;

  return (
    <div className="ov-flow">
      <section className="ov-flow-card" aria-label={title}>
        <div className="fl-sec-head">
          <h2 className="fl-h">{title}</h2>
        </div>
        {/* 資料到了才換 key 重掛一次：進場的「長出來」在真的有數字時播（讀取中是空軌道），
            之後輪詢重畫、換月都是同一批節點，只跑位置的過渡 */}
        <div
          key={m ? 'ready' : 'pending'}
          className="ov-fbars fx-wf"
          style={{ '--wf-zero': `${wf.zero}%` } as CSSProperties}
        >
          {wf.bars.map((b, i) => (
            <div key={b.key} className={`ov-fbar ${b.key}${b.key === 'net' && b.amount < 0 ? ' neg' : ''}`}>
              <span className="k">{b.label}</span>
              <span className="track">
                {wf.negative && <i className="fx-wf-zero" aria-hidden="true" />}
                <span className="fill fx-wf-fill" style={waterfallStyle(b, i)} />
              </span>
              <span className="v num">{m ? (b.key === 'net' ? twdSigned(b.amount) : twdMoney(b.amount)) : '—'}</span>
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

      <section className="ov-cat-card" aria-label="分類佔比">
        <div className="fl-sec-head">
          <h2 className="fl-h">
            分類佔比 · <span className="num">{monthNo(month)}</span> 月
          </h2>
        </div>
        <div className="ov-cat-body">
          {flow ? (
            <CategoryBars items={cats} barHeight={8} gap={13} onSelect={onCategory} />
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
            title={mom === null ? '上個月還沒有任何紀錄' : '這個月支出 − 上月支出（含固定支出，不含還款）'}
          >
            {mom === null ? '—' : twdSigned(mom)}
          </span>
        </div>
      </section>
    </div>
  );
}
