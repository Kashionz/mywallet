import { useState } from 'react';
import { motion } from 'motion/react';
import type { StockRow } from '../types';
import { money, pct, price, sheetLabel, signed, trendClass } from '../format';
import { useBrokerLabel } from '../brokers';
import { useIsMobile } from '../hooks/useMediaQuery';
import { listItem, listTween, staggerDelay } from '../motion';
import CardList from './list/CardList';
import CardMeta from './list/CardMeta';
import CardRow from './list/CardRow';
import MiniCandle from './MiniCandle';
import IconButton from './IconButton';
import StockDetail from './StockDetail';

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

function rowActions(editable: boolean, onEdit?: () => void, onDelete?: () => void) {
  if (!editable) return null;
  return (
    <div className="row-actions">
      <IconButton label="編輯" icon="edit" onClick={onEdit} />
      <IconButton label="刪除" icon="trash" onClick={onDelete} />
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
