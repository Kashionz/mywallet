import { money } from '../../format';
import { currentLabels, ppText, targetPctText } from '../../selectors/rebalance';
import type { Rebalance, RebalanceHolding, RebalanceRow } from '../../types';
import Badge from './Badge';

/**
 * 目標配置：左卡是兩條目標條（實際比重 ＋ 目標刻度線）與一句建議，右卡是
 * 再平衡建議（每一檔賣／買幾股）。總覽 › 目標偏離與投資 › 目標配置共用。
 *
 * 所有金額與比例都來自後端 `compute().rebalance`，這裡只排版；偏離與比重怎麼寫
 * 在 `selectors/rebalance`（跟總覽 KPI、投資 hero 同一份）。
 */

const colorOf = (row: RebalanceRow) => (row.key === 'stock' ? 'var(--accent)' : 'var(--accent-2)');

interface BarProps {
  row: RebalanceRow;
  /**
   * 現值比重的文字（「73.7%」）。由呼叫端用 `currentLabels(rows)` 一次算兩列，
   * 台股與現金才會加起來剛好 100%。
   */
  current: string;
  /** 'lg'：桌機（13px 條、下方現值／目標）；'sm'：手機（12px 條、只有偏離） */
  size?: 'lg' | 'sm';
}

/** 一條目標條：名稱 ＋ 「73.6% → 70%」、實際比重條 ＋ 目標刻度線、下方偏離 */
export function TargetBar({ row, current, size = 'lg' }: BarProps) {
  const over = row.action === 'reduce';
  const under = row.action === 'add';
  // 台股超配是「賣出」；現金超配是把現金「投入台股」—— 現金沒有賣出這回事
  const move = row.key === 'stock' ? '賣出' : '投入台股';
  const gap = over
    ? `超配 ${ppText(row.driftPct)} · ${move} ${money(Math.abs(row.amount))}`
    : under
      ? `低配 ${ppText(row.driftPct)}`
      : '已達標';
  return (
    <div className={`tg-row ${size}`}>
      <div className="top">
        <span className="n">{row.label}</span>
        <span className="p num">
          {current} <span className="t">→ {targetPctText(row.targetPct)}</span>
        </span>
      </div>
      <div className="bar">
        <div className="fill" style={{ width: `${Math.min(100, row.currentPct)}%`, background: colorOf(row) }} />
        <div className="tick" style={{ left: `${Math.min(100, row.targetPct)}%` }} aria-hidden="true" />
      </div>
      <div className="bot num">
        {size === 'lg' && (
          <span className="v">
            現值 {money(row.current)} · 目標 {money(row.targetValue)}
          </span>
        )}
        <span className={`g${over ? ' warn' : ''}`}>{gap}</span>
      </div>
    </div>
  );
}

/** 目標比例「70 / 30」（台股 / 現金） */
export const goalText = (r: Rebalance): string => `${r.targets.stock} / ${r.targets.cash}`;

/** 建議句子的片段：`b` = 粗體（偏離幾 pp、金額），`num` = 等寬數字 */
type HintPart = string | { b: string; num?: boolean };

function hintParts(r: Rebalance): HintPart[] {
  const reduce = r.rows.find((x) => x.action === 'reduce');
  const goal = goalText(r);
  if (!reduce || r.balanced) return [`兩類都在目標 ±${r.band}pp 以內，不需要調整。`];
  const pp = ppText(reduce.driftPct, false);
  const amt = { b: money(Math.abs(reduce.amount)), num: true };
  return reduce.key === 'stock'
    ? ['台股超配 ', { b: pp }, '。賣出約 ', amt, ` 台股轉入現金即可回到 ${goal}。`]
    : ['現金超配 ', { b: pp }, '。以約 ', amt, ` 現金買進台股即可回到 ${goal}。`];
}

/** 一句話的建議（左卡底部的提示塊） */
export function targetHint(r: Rebalance): string {
  return hintParts(r)
    .map((p) => (typeof p === 'string' ? p : p.b))
    .join('');
}

/** 同一句話，偏離與金額加粗（設計稿的寫法） */
function TargetHint({ rebalance }: { rebalance: Rebalance }) {
  return (
    <div className="tg-hint">
      {hintParts(rebalance).map((p, i) =>
        typeof p === 'string' ? (
          p
        ) : (
          <b key={i} className={p.num ? 'num' : undefined}>
            {p.b}
          </b>
        ),
      )}
    </div>
  );
}

interface ListProps {
  rebalance: Rebalance;
  /** 'lg'：桌機四欄表；'sm'：手機（標的＋名稱堆疊） */
  size?: 'lg' | 'sm';
}

/** 再平衡建議：每一檔的動作、股數、金額 ＋ 合計 */
export function RebalanceList({ rebalance, size = 'lg' }: ListProps) {
  const holdings: RebalanceHolding[] | undefined = rebalance.holdings;
  const reduce = rebalance.rows.find((x) => x.action !== 'hold' && x.key === 'stock');
  const sellSide = reduce?.action === 'reduce';
  const total = (holdings ?? []).reduce((a, h) => a + h.amount, 0);

  if (rebalance.balanced || !reduce) {
    return <div className="wb-empty">目前在目標區間內，沒有需要調整的持股。</div>;
  }
  if (!holdings) {
    return (
      <div className="wb-empty">
        建議{sellSide ? '賣出' : '買進'}台股約 {money(Math.abs(reduce.amount))}。更新本機後端後會列出每一檔的建議股數。
      </div>
    );
  }
  return (
    <>
      <div className={`rb-head ${size}`} aria-hidden="true">
        <span>標的</span>
        <span>動作</span>
        <span className="r">股數</span>
        <span className="r">金額</span>
      </div>
      <div className="rb-body">
        {holdings.map((h) => (
          <div key={h.stockId || h.symbol} className={`rb-row ${size}`}>
            <span className="sym">
              <span className="code">{h.symbol}</span>
              <span className="name">{h.name}</span>
            </span>
            <Badge tone={h.action === 'reduce' ? 'down' : 'up'}>{h.action === 'reduce' ? '賣出' : '買進'}</Badge>
            <span className="q">{size === 'sm' ? `${h.shares.toLocaleString('zh-TW')} 股` : h.shares.toLocaleString('zh-TW')}</span>
            <span className="a" title={h.hasLivePrice === false ? '無即時報價，以成本價估算' : undefined}>
              {money(h.amount)}
            </span>
          </div>
        ))}
      </div>
      <div className={size === 'lg' ? 'wb-card-foot rb-foot' : 'm-card-foot rb-foot'}>
        <span className="k">{sellSide ? '合計賣出' : '合計買進'}</span>
        <span className="v">{money(total)}</span>
      </div>
    </>
  );
}

interface Props {
  rebalance: Rebalance;
  /** 左卡標題：總覽「目標偏離」、投資「類別配置」 */
  title: string;
  /** 沒設目標時的「設定目標」入口；省略 = 這裡不能改 */
  onEditTargets?: () => void;
  /**
   * 左卡標題右側的「需調整／已達標」徽章。投資 › 目標配置的 hero 已經用
   * 顏色講了偏離，設計稿那一頁不放；總覽 › 目標偏離放。預設 true。
   */
  showStatus?: boolean;
}

/** 桌機：左 7 右 5 兩張卡 */
export default function TargetsSplit({ rebalance, title, onEditTargets, showStatus = true }: Props) {
  const labels = currentLabels(rebalance.rows);
  if (!rebalance.enabled) {
    return (
      <section className="wb-card tg-empty">
        <div className="wb-empty">
          還沒有設定目標配置。
          {onEditTargets ? (
            <button type="button" className="pill primary" onClick={onEditTargets}>
              設定目標
            </button>
          ) : (
            '請在桌面版 App 設定。'
          )}
        </div>
      </section>
    );
  }

  return (
    <div className="tg-split">
      <section className="wb-card tg-card" aria-label={title}>
        <div className="tg-head">
          <span className="wb-card-title">{title}</span>
          {showStatus &&
            (rebalance.balanced ? (
              <Badge pill>已達標</Badge>
            ) : (
              <Badge pill tone="warn">
                需調整
              </Badge>
            ))}
        </div>
        {rebalance.rows.map((row) => (
          <TargetBar key={row.key} row={row} current={labels[row.key]} />
        ))}
        <TargetHint rebalance={rebalance} />
      </section>

      <section className="wb-card rb-card" aria-label="再平衡建議">
        <div className="rb-title">
          <span className="wb-card-title">再平衡建議</span>
        </div>
        <RebalanceList rebalance={rebalance} />
      </section>
    </div>
  );
}
