import { Fragment } from 'react';
import { holdingPrice, twdMoney, qtyLabel } from '../../format';
import {
  TARGET_COLORS,
  TARGET_LABELS,
  cashDestination,
  currentLabels,
  goalText,
  ppText,
  targetPctText,
} from '../../selectors/rebalance';
import type { AssetCategory, Rebalance, RebalanceHolding, RebalanceRow } from '../../types';
import Badge from './Badge';
import MoreMenu, { type MoreItem } from './MoreMenu';
import { fillStyle } from './barFill';

/**
 * 目標配置：左卡是各類的目標條（實際比重 ＋ 目標刻度線）與一句建議，右卡是
 * 再平衡建議（每一檔賣／買幾股）。總覽 › 目標偏離與投資 › 目標配置共用。
 *
 * 類別：台股、美股、加密貨幣、現金。後端只在設了目標或有持股時才給美股／加密
 * 貨幣那一列，所以只用台股與現金的人看到的跟以前一模一樣。
 *
 * 所有金額與比例都來自後端 `compute().rebalance`，這裡只排版；偏離與比重怎麼寫
 * 在 `selectors/rebalance`（跟總覽 KPI、投資 hero 同一份）。
 */

interface BarProps {
  row: RebalanceRow;
  /**
   * 現值比重的文字（「73.7%」）。由呼叫端用 `currentLabels(rows)` 一次算全部，
   * 各類才會加起來剛好 100%。
   */
  current: string;
  /**
   * 現金超配時錢要去哪（「投入台股」「投入美股、加密貨幣」）。由呼叫端用
   * `cashDestination(rows)` 算；省略 =「投入台股」。
   */
  cashTo?: string;
  /** 'lg'：桌機（13px 條、下方現值／目標）；'sm'：手機（12px 條、只有偏離） */
  size?: 'lg' | 'sm';
}

/** 一條目標條：名稱 ＋ 「73.6% → 70%」、實際比重條 ＋ 目標刻度線、下方偏離 */
export function TargetBar({ row, current, cashTo = '投入台股', size = 'lg' }: BarProps) {
  const over = row.action === 'reduce';
  const under = row.action === 'add';
  // 股票類超配是「賣出」；現金超配是把現金「投入」低配的那幾類 —— 現金沒有賣出這回事
  const move = row.key === 'cash' ? cashTo : '賣出';
  const gap = over
    ? `超配 ${ppText(row.driftPct)} · ${move} ${twdMoney(Math.abs(row.amount))}`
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
        <div
          className="fill fx-fill"
          style={fillStyle(row.currentPct, { background: TARGET_COLORS[row.key] ?? 'var(--accent)' })}
        />
        <div className="tick" style={{ left: `${Math.min(100, row.targetPct)}%` }} aria-hidden="true" />
      </div>
      <div className="bot num">
        {size === 'lg' && (
          <span className="v">
            現值 {twdMoney(row.current)} · 目標 {twdMoney(row.targetValue)}
          </span>
        )}
        <span className={`g${over ? ' warn' : ''}`}>{gap}</span>
      </div>
    </div>
  );
}

/** 建議句子的片段：`b` = 粗體（偏離幾 pp、金額），`num` = 等寬數字 */
type HintPart = string | { b: string; num?: boolean };

function hintParts(r: Rebalance): HintPart[] {
  const reduce = r.rows.filter((x) => x.action === 'reduce');
  const add = r.rows.filter((x) => x.action === 'add');
  const goal = goalText(r);
  if (reduce.length === 0 || r.balanced) {
    return [`${r.rows.length === 2 ? '兩類' : '各類'}都在目標 ±${r.band}pp 以內，不需要調整。`];
  }

  // 只有台股／現金兩類：沿用原本的句子
  if (r.rows.length === 2 && reduce.length === 1) {
    const one = reduce[0]!;
    const pp = ppText(one.driftPct, false);
    const amt = { b: twdMoney(Math.abs(one.amount)), num: true };
    return one.key === 'stock'
      ? ['台股超配 ', { b: pp }, '。賣出約 ', amt, ` 台股轉入現金即可回到 ${goal}。`]
      : ['現金超配 ', { b: pp }, '。以約 ', amt, ` 現金買進台股即可回到 ${goal}。`];
  }

  // 多類：「加密貨幣超配 5.2pp（約 166,400）；美股低配 3.1pp（約 99,200）。照右邊的建議調整即可回到 …」
  const list = (rows: RebalanceRow[], word: string): HintPart[] =>
    rows.flatMap((x, i) => [
      `${i ? '、' : ''}${x.label}${word} `,
      { b: ppText(x.driftPct, false) },
      '（約 ',
      { b: twdMoney(Math.abs(x.amount)), num: true },
      '）',
    ]);
  return [
    ...list(reduce, '超配'),
    ...(add.length ? ['；', ...list(add, '低配')] : []),
    `。照右邊的建議調整即可回到 ${goal}。`,
  ];
}

/** 一句話的建議（左卡底部的提示塊）：偏離與金額加粗（設計稿的寫法） */
export function TargetHint({ rebalance }: { rebalance: Rebalance }) {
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

/** 一列建議的數量：股票只寫數字（欄名已經是股數）；加密貨幣到小數六位 */
function holdingQtyText(h: RebalanceHolding): string {
  if (h.category === 'crypto') return qtyLabel(h.shares, { category: 'crypto' });
  return h.shares.toLocaleString('zh-TW', { maximumFractionDigits: 4 });
}

/** 把後端的逐檔建議整理成畫面要的幾個合計（桌機表格、手機清單共用） */
export function rebalanceSummary(rebalance: Rebalance) {
  const holdings: RebalanceHolding[] | undefined = rebalance.holdings;
  // 要動的股票類別（台股、美股、加密貨幣）；現金那一列沒有逐檔可言
  const moves = rebalance.rows.filter((x) => x.action !== 'hold' && x.key !== 'cash');
  const list = holdings ?? [];
  const total = (action: 'reduce' | 'add') => list.filter((h) => h.action === action).reduce((a, h) => a + h.amount, 0);
  return {
    holdings,
    moves,
    /** 沒有要調整的：已達標，或只有現金那一列超出 */
    idle: Boolean(rebalance.balanced) || moves.length === 0,
    sold: total('reduce'),
    bought: total('add'),
    grouped: new Set(list.map((h) => h.category ?? 'stock')).size > 1,
    // 要動、卻一檔都沒有的類別（例如設了美股目標但還沒有美股）：講一句要買多少
    empty: moves.filter((m) => !list.some((h) => (h.category ?? 'stock') === m.key)),
  };
}

/** 再平衡建議（桌機四欄表）：每一檔的動作、股數、金額 ＋ 合計（多個類別時依類別分段） */
export function RebalanceList({ rebalance }: { rebalance: Rebalance }) {
  const { holdings, moves, idle, sold, bought, grouped, empty } = rebalanceSummary(rebalance);

  if (idle) {
    return <div className="wb-empty">目前在目標區間內，沒有需要調整的持股。</div>;
  }
  if (!holdings) {
    return (
      <div className="wb-empty">
        建議
        {moves
          .map((m) => `${m.action === 'reduce' ? '賣出' : '買進'}${m.label}約 ${twdMoney(Math.abs(m.amount))}`)
          .join('、')}
        。更新本機後端後會列出每一檔的建議股數。
      </div>
    );
  }

  const anyCrypto = holdings.some((h) => h.category === 'crypto');

  return (
    <>
      <div className="rb-head lg" aria-hidden="true">
        <span>標的</span>
        <span>動作</span>
        <span className="r">{anyCrypto ? '數量' : '股數'}</span>
        <span className="r">金額</span>
      </div>
      <div className="rb-body">
        {holdings.map((h, i) => {
          const cat: AssetCategory = h.category ?? 'stock';
          const first = grouped && (i === 0 || (holdings[i - 1]!.category ?? 'stock') !== cat);
          return (
            <Fragment key={h.stockId || h.symbol}>
              {first && <div className="rb-group">{TARGET_LABELS[cat]}</div>}
              <div className="rb-row lg">
                <span className="sym">
                  <span className="code">{h.symbol}</span>
                  <span className="name">{h.name}</span>
                </span>
                <Badge tone={h.action === 'reduce' ? 'down' : 'up'}>{h.action === 'reduce' ? '賣出' : '買進'}</Badge>
                <span className="q">{holdingQtyText(h)}</span>
                <span
                  className="a"
                  title={
                    h.hasLivePrice === false
                      ? '無即時報價，以成本價估算'
                      : h.currency === 'USD'
                        ? `每單位 ${holdingPrice(h.price, h)}，以即時匯率換成台幣`
                        : undefined
                  }
                >
                  {twdMoney(h.amount)}
                </span>
              </div>
            </Fragment>
          );
        })}
        {empty.map((m) => (
          <div key={m.key} className="rb-note">
            {m.label}：還沒有持股，{m.action === 'add' ? '買進' : '賣出'}約 {twdMoney(Math.abs(m.amount))}
          </div>
        ))}
      </div>
      <div className="wb-card-foot rb-foot">
        {sold > 0 && bought > 0 ? (
          <>
            <span className="rb-sum">
              <span className="k">合計賣出</span>
              <span className="v">{twdMoney(sold)}</span>
            </span>
            <span className="rb-sum">
              <span className="k">合計買進</span>
              <span className="v">{twdMoney(bought)}</span>
            </span>
          </>
        ) : (
          <>
            <span className="k">{bought > 0 ? '合計買進' : '合計賣出'}</span>
            <span className="v">{twdMoney(bought > 0 ? bought : sold)}</span>
          </>
        )}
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
  /** 前往「投資 › 目標配置」就地調整與試算的快捷按鈕 */
  onManageTargets?: () => void;
  /**
   * 左卡標題右側的「需調整／已達標」徽章。投資 › 目標配置的 hero 已經用
   * 顏色講了偏離，設計稿那一頁不放；總覽 › 目標偏離放。預設 true。
   */
  showStatus?: boolean;
  /** 左卡標題列最右邊的「⋯」（總覽 › 資產配置：那一頁沒有 hero，調整目標／再平衡試算放這裡） */
  menu?: readonly MoreItem[];
}

/** 桌機：左 7 右 5 兩張卡 */
export default function TargetsSplit({
  rebalance,
  title,
  onEditTargets,
  onManageTargets,
  showStatus = true,
  menu,
}: Props) {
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
          <h2 className="wb-card-title">{title}</h2>
          <span className="tg-head-r">
            {showStatus &&
              (rebalance.balanced ? (
                <Badge pill>已達標</Badge>
              ) : (
                <Badge pill tone="warn">
                  需調整
                </Badge>
              ))}
            {onManageTargets && (
              <button type="button" className="ov-link" onClick={onManageTargets}>
                調整目標 →
              </button>
            )}
            {menu && menu.length > 0 && <MoreMenu items={menu} />}
          </span>
        </div>
        {rebalance.rows.map((row) => (
          <TargetBar key={row.key} row={row} current={labels[row.key]} cashTo={cashDestination(rebalance.rows)} />
        ))}
        <TargetHint rebalance={rebalance} />
      </section>

      <section className="wb-card rb-card" aria-label="再平衡建議">
        <div className="rb-title">
          <h2 className="wb-card-title">再平衡建議</h2>
        </div>
        <RebalanceList rebalance={rebalance} />
      </section>
    </div>
  );
}
