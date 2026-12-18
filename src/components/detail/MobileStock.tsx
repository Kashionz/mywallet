import type { CSSProperties, Ref } from 'react';
import type { Snapshot, StockRow } from '../../types';
import { holdingCurrencyPrice, holdingQty, holdingTwdMoney, holdingTwdSigned, pct, pctParen, qtyLabel, ratioPct, twdMoney } from '../../format';
import { useHoldingAmountsHidden } from '../../privacy';
import { dailyCandle, holdingCostPl, holdingViews, investWeight, trendOf } from '../../selectors/holdings';
import { identityStyle } from '../wb/identityStyle';
import { Delta, Panel, Section, TickBar, Tile, type QuickAction } from '../mx/Kit';
import { Icon } from '../mx/icons';
import { lotNote, marketLabel, quoteRows, SellEstimateList } from '../StockDetail';
import { HoldingMasked } from '../TotalsPrivacy';
import { CostRuler, Fold, KvRows, PriceText, PriceTrend, SheetHead } from './MobileKit';

/** 代號、券商的固定識別色（字牌、批次比例條用同一個） */
const identityColor = (label: string): string => String(identityStyle(label)['--identity' as keyof CSSProperties]);

export const StockSheetHead = ({ row }: { row: StockRow }) => (
  <SheetHead
    lead={<Tile text={row.symbol} color={identityColor(row.symbol)} />}
    title={row.name}
    sub={`${row.symbol} · ${marketLabel(row.market)}`}
  />
);

interface Props {
  r: StockRow;
  snap: Snapshot;
  brokerLabel: (b?: string) => string;
  /** 編輯、拆股、刪除；唯讀時是空的，整排不顯示 */
  actions: readonly QuickAction[];
  ref?: Ref<HTMLDivElement>;
}

/**
 * 手機個股明細：先是這檔現在多少錢（單價、漲跌、7 日收盤），再是我手上的部位
 * （市值、離成本多遠），然後批次、報價、賣出試算。
 */
export default function MobileStock({ r, snap, brokerLabel, actions, ref }: Props) {
  const hide = useHoldingAmountsHidden();
  const view = holdingViews(snap, [r])[0]!;
  const pl = holdingCostPl(r);
  const price = holdingCurrencyPrice(r.price, r);
  const facts: { label: string; text: string; mask?: boolean; tone?: string }[] = [
    { label: r.category === 'crypto' ? '數量' : '股數', text: holdingQty(r.shares, r), mask: true },
    { label: '均價', text: holdingCurrencyPrice(r.avgCost, r, true) },
    { label: '佔投資', text: ratioPct(investWeight(snap, r)) },
    { label: '佔總資產', text: ratioPct(view.weight) },
    { label: '已領股息', text: r.dividends ? twdMoney(r.dividends) : '—' },
    // 沒有即時報價時未實現是用成本價估的 0，加上股息會變成看起來很確定的數字
    pl.amount === null
      ? { label: '含息損益', text: '—' }
      : { label: '含息損益', text: hide ? pct(r.totalPlPct) : holdingTwdSigned(r.totalPl), tone: trendOf(r.totalPl) },
  ];

  return (
    <div className="mx-sd" ref={ref}>
      <section className="mx-sd-quote" aria-label="現價">
        <div className="mx-sd-price" style={{ '--len': Math.max(6, price.length).toString() } as CSSProperties}>
          <PriceText text={price} />
        </div>
        {r.hasLivePrice ? <DayChange r={r} /> : <p className="mx-sd-warn">無即時報價，以成本價估算</p>}
        {view.spark && (
          <PriceTrend values={view.spark} tone={view.sparkTrend} avgCost={r.avgCost} costText={holdingCurrencyPrice(r.avgCost, r, true)} format={(n) => holdingCurrencyPrice(n, r)} />
        )}
      </section>

      <section className="mx-sd-pos" aria-label="我的部位">
        <Panel>
          <div className="mx-sd-mv" data-metric="mv">
            <span className="k">市值</span>
            <b><HoldingMasked>{holdingTwdMoney(r.marketValue)}</HoldingMasked></b>
          </div>
          <div className={`mx-sd-pl ${trendOf(pl.amount)}`} data-metric="pl">
            <span className="k">未實現損益</span>{' '}
            <b>{hide ? pct(pl.pct) : <>{holdingTwdSigned(pl.amount)} <span className="s">{pctParen(pl.pct)}</span></>}</b>
          </div>
          {pl.pct !== null && <CostRuler value={pl.pct} tone={trendOf(pl.amount)} />}
          <dl className="mx-sd-facts">
            {facts.map((f) => (
              <div key={f.label}>
                <dt>{f.label}</dt>
                {/* --len：位數多的（加密貨幣的數量、八位數的損益）自動縮字，不斷行 */}
                <dd className={f.tone} style={{ '--len': Math.max(6, f.text.length) } as CSSProperties}>
                  {f.mask ? <HoldingMasked>{f.text}</HoldingMasked> : f.text}
                </dd>
              </div>
            ))}
          </dl>
        </Panel>
      </section>

      {r.lots.length > 0 && <Lots r={r} brokerLabel={brokerLabel} />}

      <Section title="報價">
        {/* 佔總資產已經在上面的部位裡 */}
        <Panel className="mx-kv-panel"><KvRows rows={quoteRows(r).filter((x) => x.key !== 'asset')} /></Panel>
      </Section>

      <Fold
        label="全部賣出試算"
        value={r.hasLivePrice ? <>實收 <HoldingMasked>{twdMoney(r.netProceeds)}</HoldingMasked></> : '以成本價估算'}
        className="mx-sd-sell"
      >
        <SellEstimateList r={r} className="mx-kv" mobile />
      </Fold>

      {actions.length > 0 && <Manage items={actions} />}
    </div>
  );
}

/**
 * 改這檔的紀錄：編輯、拆股、刪除。一兩個月才用一次，所以是最下面一張安靜的清單，
 * 不跟操作列的加碼／賣出搶；刪除排最後、用危險色。
 */
function Manage({ items }: { items: readonly QuickAction[] }) {
  return (
    <div className="mx-sd-manage" role="group" aria-label="管理這檔持股">
      {items.map((a) => (
        <button key={a.key} type="button" data-act={a.key} disabled={a.disabled} onClick={a.onSelect}>
          <Icon name={a.icon} />
          <span>{a.label}</span>
          {a.key !== 'delete' && <Icon name="chevron" className="mx-i go" />}
        </button>
      ))}
    </div>
  );
}

/** 跟昨收（加密貨幣是 24 小時前）比的漲跌。有現價但沒有昨收時寫「—」，不是 0 */
function DayChange({ r }: { r: StockRow }) {
  const label = r.category === 'crypto' ? '24 小時' : '較昨收';
  const change = r.change ?? (r.previousClose === null ? null : r.price - r.previousClose);
  const changePct = dailyCandle(r)?.changePct ?? null;
  if (change === null && changePct === null) return <div className="mx-deltas"><Delta label={label} value="—" /></div>;
  const tone = trendOf(change ?? changePct);
  const sign = tone === 'up' ? '+' : tone === 'down' ? '−' : '';
  // 漲跌的小數位跟單價一樣（1,180 漲 8，不是漲 8.00）
  const price = holdingCurrencyPrice(r.price, r);
  const digits = (price.split('.')[1] ?? '').length;
  const amount = (n: number) => `${price.replace(/[\d,.]+$/, '')}${n.toLocaleString('zh-TW', { minimumFractionDigits: digits, maximumFractionDigits: digits })}`;
  return (
    <div className="mx-deltas">
      <Delta
        metric="change"
        label={label}
        tone={tone}
        value={change === null ? pct(changePct) : `${sign}${amount(Math.abs(change))}`}
        sub={change === null || changePct === null ? undefined : pct(changePct)}
      />
    </div>
  );
}

/** 批次：兩家以上券商時先用刻度講各放多少（一格＝這檔股數的 1%），再逐批列出 */
function Lots({ r, brokerLabel }: { r: StockRow; brokerLabel: (b?: string) => string }) {
  const byBroker = new Map<string, number>();
  for (const l of r.lots) {
    const name = brokerLabel(l.broker);
    byBroker.set(name, (byBroker.get(name) ?? 0) + l.shares);
  }
  const share = (n: number) => (r.shares > 0 ? ratioPct(n / r.shares) : '—');
  // 沒標券商的批次不是一家券商：用灰色，不給識別色
  const color = (broker?: string) => (broker?.trim() ? identityColor(brokerLabel(broker)) : 'var(--ink-4)');
  const parts = [...byBroker].map(([name, shares]) => ({
    key: name, label: name, value: shares, color: color(r.lots.find((l) => brokerLabel(l.broker) === name)?.broker),
  }));
  return (
    <Section title="批次明細" meta={`${r.lots.length} 批`}>
      <Panel className="mx-sd-lots">
        {parts.length > 1 && <TickBar parts={parts} label={`各券商股數：${parts.map((p) => `${p.label} ${share(p.value)}`).join('、')}`} />}
        <ul>
          {r.lots.map((l, i) => (
            <li key={l.id ?? i}>
              <span className="who">
                <span className="t">
                  <i style={{ background: color(l.broker) }} aria-hidden="true" />
                  {brokerLabel(l.broker)}
                  {!l.broker?.trim() && <span className="mx-tag is-warn">不同步</span>}
                </span>
                {r.lots.length > 1 && <span className="s">佔本檔 {share(l.shares)}</span>}
                {lotNote(l.note) && <span className="s">{l.note}</span>}
              </span>
              <span className="val">
                {/* 股數與單價的寫法跟上面的部位一樣，兩處才對得起來（不寫「1 張」） */}
                <b><HoldingMasked>{qtyLabel(l.shares, r)}</HoldingMasked></b>
                <span className="s">@ {holdingCurrencyPrice(l.cost, r, true)}</span>
              </span>
            </li>
          ))}
        </ul>
      </Panel>
    </Section>
  );
}
