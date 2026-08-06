import { useState } from 'react';
import { motion } from 'motion/react';
import type { StockRow } from '../types';
import { money, pct, pctParen, price, sheetLabel, signed, trendClass } from '../format';
import { useBrokerLabel } from '../brokers';
import { useIsMobile } from '../hooks/useMediaQuery';
import { listItem, listTween, staggerDelay } from '../motion';
import CardList from './list/CardList';
import CardMeta from './list/CardMeta';
import CardRow from './list/CardRow';
import MiniCandle from './MiniCandle';

interface Props {
  rows: StockRow[];
  total: number;
  /** 省略代表唯讀（瀏覽器版），整個動作欄不會出現 */
  onEdit?: (row: StockRow) => void;
  onDelete?: (row: StockRow) => void;
}

/** 現價底下那行小字：說明這個價是哪來的。 */
function quoteCaption(r: StockRow): string {
  if (!r.hasLivePrice) return '成本價估算';
  const parts = [r.priceSourceLabel || '即時'];
  if (r.isClose) parts.push('收盤');
  return parts.join(' · ');
}

/** 報價時間戳。券商回的格式不一，能當日期解析就格式化，不行就原樣顯示。 */
function quoteTime(raw: string | null): string {
  if (!raw) return '—';
  const d = new Date(raw);
  if (Number.isNaN(d.getTime())) return raw;
  const dateOnly = /^\d{4}-\d{2}-\d{2}$/.test(raw.trim());
  return dateOnly
    ? d.toLocaleDateString('zh-TW')
    : d.toLocaleString('zh-TW', { hour12: false });
}

function StockDetail({
  r,
  brokerLabel,
}: {
  r: StockRow;
  brokerLabel: (b?: string) => string;
}) {
  return (
    <div className="detail">
      <div className="detail-block">
        <h4>批次明細</h4>
        <table className="mini">
          <thead>
            <tr>
              <th>券商</th>
              <th>股數</th>
              <th>成本</th>
              <th>投入</th>
              <th>佔本檔</th>
            </tr>
          </thead>
          <tbody>
            {r.lots.map((l, i) => (
              <tr key={l.id ?? i}>
                <td>
                  {brokerLabel(l.broker)}
                  {!l.broker?.trim() && <span className="tag warn">不同步</span>}
                  {l.note && !/^\d{4}-\d{2}-\d{2}\s*買進$/.test(l.note.trim()) && (
                    <div className="note">{l.note}</div>
                  )}
                </td>
                <td>{sheetLabel(l.shares)}</td>
                <td>{price(l.cost)}</td>
                <td>{money(l.shares * l.cost)}</td>
                <td>{r.shares > 0 ? `${((l.shares / r.shares) * 100).toFixed(1)}%` : '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className="detail-block">
        <h4>報價</h4>
        <dl className="kv-list">
          <div>
            <dt>來源</dt>
            <dd className={r.hasLivePrice ? undefined : 'warn-text'}>
              {r.hasLivePrice
                ? r.priceSourceLabel || r.priceSource
                : '無即時報價，以成本價估算'}
            </dd>
          </div>
          <div>
            <dt>狀態</dt>
            <dd>
              {!r.hasLivePrice ? '—' : r.isClose === null ? '未提供' : r.isClose ? '已收盤' : '盤中'}
            </dd>
          </div>
          <div>
            <dt>昨收</dt>
            <dd>{r.previousClose === null ? '—' : price(r.previousClose)}</dd>
          </div>
          <div>
            <dt>報價時間</dt>
            <dd>{quoteTime(r.quoteDate)}</dd>
          </div>
          <div>
            <dt>市場</dt>
            <dd>{r.market || '—'}</dd>
          </div>
        </dl>
      </div>

      <div className="detail-block">
        <h4>全部賣出試算</h4>
        <dl className="kv-list">
          <div>
            <dt>市值</dt>
            <dd>{money(r.marketValue)}</dd>
          </div>
          <div>
            <dt>手續費</dt>
            <dd>−{money(r.sellFee)}</dd>
          </div>
          <div>
            <dt>證交稅{r.isEtf && ' · ETF 0.1%'}</dt>
            <dd>−{money(r.sellTax)}</dd>
          </div>
          <div className="strong">
            <dt>實收淨額</dt>
            <dd>{money(r.netProceeds)}</dd>
          </div>
          <div>
            <dt>實收損益</dt>
            <dd className={trendClass(r.netUnrealized)}>
              {signed(r.netUnrealized)}{' '}
              <span className="pct-in">{pctParen(r.netUnrealizedPct)}</span>
            </dd>
          </div>
        </dl>
      </div>
    </div>
  );
}

function rowActions(editable: boolean, onEdit?: () => void, onDelete?: () => void) {
  if (!editable) return null;
  return (
    <div className="row-actions">
      <button type="button" className="btn ghost icon" title="編輯" onClick={onEdit}>
        ✎
      </button>
      <button type="button" className="btn ghost icon" title="刪除" onClick={onDelete}>
        ✕
      </button>
    </div>
  );
}

export default function StockTable({ rows, total, onEdit, onDelete }: Props) {
  const brokerLabel = useBrokerLabel();
  const isMobile = useIsMobile();
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  const editable = Boolean(onEdit && onDelete);
  const cols = editable ? 9 : 8;

  const toggle = (id: string) => {
    setOpen((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  if (rows.length === 0) {
    return (
      <div className="empty">
        {editable ? '還沒有持股，點右上角「新增持股」。' : '還沒有持股。'}
      </div>
    );
  }

  if (isMobile) {
    return (
      <CardList>
        {rows.map((r, i) => {
          const expanded = open.has(r.id);
          return (
            <CardRow
              key={r.id}
              index={i}
              title={
                <>
                  {r.name}
                  {!r.hasLivePrice && (
                    <span className="tag warn" title="取不到即時報價">
                      無報價
                    </span>
                  )}
                </>
              }
              subtitle={`${r.symbol}${r.lots.length > 1 ? ` · ${r.lots.length} 批` : ''}`}
              primary={money(r.marketValue)}
              secondary={
                <span className={trendClass(r.unrealized)}>
                  {signed(r.unrealized)} · {pct(r.unrealizedPct)}
                </span>
              }
              meta={
                <CardMeta
                  items={[
                    { label: '持有', value: sheetLabel(r.shares) },
                    { label: '均價', value: price(r.avgCost) },
                    { label: '現價', value: price(r.price) },
                    { label: '來源', value: quoteCaption(r) },
                  ]}
                />
              }
              actions={rowActions(
                editable,
                () => onEdit?.(r),
                () => onDelete?.(r),
              )}
              expanded={expanded}
              onToggle={() => toggle(r.id)}
            >
              <StockDetail r={r} brokerLabel={brokerLabel} />
            </CardRow>
          );
        })}
      </CardList>
    );
  }

  return (
    <table className="table">
      <thead>
        <tr>
          <th>商品</th>
          <th>持有</th>
          <th>均價</th>
          <th>現價</th>
          <th>漲跌</th>
          <th>市值</th>
          <th>未實現</th>
          <th>報酬率</th>
          {editable && <th style={{ width: 70 }} />}
        </tr>
      </thead>
      <tbody>
        {rows.map((r, i) => {
          const expanded = open.has(r.id);
          return [
            <motion.tr
              key={r.id}
              variants={listItem}
              initial="initial"
              animate="animate"
              transition={{ ...listTween, delay: staggerDelay(i) }}
            >
              <td>
                <div className="sym-row">
                  <button
                    className="row-toggle"
                    aria-expanded={expanded}
                    title={expanded ? '收起批次明細' : '展開批次明細'}
                    onClick={() => toggle(r.id)}
                  >
                    <svg
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      aria-hidden="true"
                    >
                      <path d="M9 6l6 6-6 6" />
                    </svg>
                  </button>
                  <div className="sym">
                    <span className="n">
                      {r.name}
                      {!r.hasLivePrice && (
                        <span
                          className="tag warn"
                          title="取不到即時報價，現價與市值都是用平均成本估算的"
                        >
                          無報價
                        </span>
                      )}
                    </span>
                    <span className="c">
                      {r.symbol}
                      {r.lots.length > 1 && ` · ${r.lots.length} 批`}
                    </span>
                  </div>
                </div>
                <div className="bar">
                  <span style={{ width: `${total > 0 ? (r.marketValue / total) * 100 : 0}%` }} />
                </div>
              </td>
              <td>{sheetLabel(r.shares)}</td>
              <td>{price(r.avgCost)}</td>
              <td style={{ fontWeight: 600 }}>
                {price(r.price)}
                <div
                  style={{
                    fontSize: 10,
                    fontWeight: 400,
                    color: r.hasLivePrice ? 'var(--ink-3)' : 'var(--warn)',
                  }}
                >
                  {quoteCaption(r)}
                </div>
              </td>
              <td>
                <MiniCandle
                  close={r.price}
                  previousClose={r.previousClose}
                  change={r.change}
                  changePercent={r.changePercent}
                  openPrice={r.openPrice}
                  highPrice={r.highPrice}
                  lowPrice={r.lowPrice}
                  hasLivePrice={r.hasLivePrice}
                />
              </td>
              <td>{money(r.marketValue)}</td>
              <td className={trendClass(r.unrealized)}>{signed(r.unrealized)}</td>
              <td className={trendClass(r.unrealizedPct)}>
                {pct(r.unrealizedPct)}
                {r.dividends > 0 && (
                  <div style={{ fontSize: 10.5, opacity: 0.8 }}>含息 {pct(r.totalPlPct)}</div>
                )}
              </td>
              {editable && (
                <td>
                  {rowActions(
                    true,
                    () => onEdit?.(r),
                    () => onDelete?.(r),
                  )}
                </td>
              )}
            </motion.tr>,

            expanded && (
              <tr key={`${r.id}-detail`} className="detail-row">
                <td colSpan={cols}>
                  <StockDetail r={r} brokerLabel={brokerLabel} />
                </td>
              </tr>
            ),
          ];
        })}
      </tbody>
    </table>
  );
}
