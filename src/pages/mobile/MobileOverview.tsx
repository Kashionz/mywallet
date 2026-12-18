import { useEffect, useRef, useState, type CSSProperties, type ReactNode, type UIEvent } from 'react';
import { identityStyle } from '../../components/wb/identityStyle';
import { HoldingMasked, Masked } from '../../components/TotalsPrivacy';
import { Icon } from '../../components/mx/icons';
import {
  BigAmount, Delta, Empty, ENTITY, Hero, Row, Rows, Screen, Section, Spark, TextButton, TickBar, Tile,
} from '../../components/mx/Kit';
import { scrollBehavior } from '../../components/mx/scroll';
import { holdingTwdMoney, holdingTwdSigned, pct, qtyLabel, ratioPct, twdMoney, twdSigned } from '../../format';
import { useHoldingAmountsHidden } from '../../privacy';
import { monthFlow } from '../../selectors/cashflow';
import { isoMonth } from '../../selectors/dates';
import { dailyCandle, holdingCostPl, holdingCostTotals, holdingViews, sortHoldings, toneClass, trendOf } from '../../selectors/holdings';
import { categoryTrend, rowsOf } from '../../selectors/mobile';
import { keyStats, rangeKpi, structureSplit, type KeyStat } from '../../selectors/overview';
import { shareLabelList } from '../../selectors/rebalance';
import { mobileHero } from '../../selectors/shell';
import { tradeMarks } from '../../selectors/tradeMarks';
import { liabilityDue } from '../../selectors/upcoming';
import type { Snapshot, StockRow, TargetKey, Trade } from '../../types';
import RangeTabs from '../overview/parts/RangeTabs';
import SinceLastVisit from '../overview/parts/SinceLastVisit';
import TrendChart from '../overview/TrendChart';
import { useTrend, type TrendState } from '../overview/useTrend';
import type { ScreenProps } from '../types';

/** 手機只有總覽首頁（AI 健檢在桌機） */
export default function MobileOverview(props: ScreenProps) {
  return <Home {...props} />;
}

/**
 * 首頁由上到下：現在有多少（淨資產、今日、走勢）→ 錢放在哪（資產組成）→ 損益與本月收支 →
 * 持股前幾檔。手機只拿來看資產，待辦與捷徑留在桌機（記一筆在底部的圓鈕）。
 */
function Home(props: ScreenProps) {
  const { snap, flow, ledgers, goto } = props;
  const trend = useTrend({
    historyRevision: props.historyRevision,
    history90: props.history90,
    trend90: props.trend90,
    enabled: Boolean(snap),
  });
  const now = new Date();
  const hero = mobileHero('overview', snap, now);
  const day = hero.kpis[0]!;
  // 新區間還沒回來時畫的是舊的那段，文字要照舊的那段講，不能把 90 天的數字標成 1 年
  const range = rangeKpi(snap ? trend.series : null, trend.seriesRange);
  const stale = trend.range !== trend.seriesRange;
  const month = flow ? monthFlow(flow, isoMonth(now)) : null;
  const trades = ledgers.trades.data?.trades ?? null;
  const broken = [ledgers.expenses, ledgers.incomes, ledgers.recurringExpenses, ledgers.repayments].filter((l) => l.error && !l.data);

  return (
    <Screen className="mx-home">
      <div className="mx-home-top">
        <Hero label="淨資產" align="center" big={<BigAmount value={hero.big} delta />}>
          <div className="mx-deltas">
            <Delta metric="day" tone={day.tone} label={day.caption} value={day.value} />
          </div>
          <SinceLastVisit netWorth={snap?.totals.netWorth ?? null} className="mx-sub" />
        </Hero>
        <section aria-label="走勢">
          <div className="mx-trend" aria-busy={stale || undefined}>
            <svg width="0" height="0" aria-hidden="true" style={{ position: 'absolute' }}>
              <linearGradient id="mx-trend-fade" x1="0" x2="0" y1="0" y2="1">
                <stop className="from" offset="0" stopColor="var(--accent)" />
                <stop offset="1" stopColor="var(--accent)" stopOpacity="0" />
              </linearGradient>
            </svg>
            <TrendChart variant="hero" compact trend={trend} trades={trades} />
            <TrendKey trend={trend} trades={trades} />
          </div>
          {/* 這個區間變了多少，跟區間鈕放一起：換區間時數字跟著換 */}
          <div className="mx-ranges">
            <span className="mx-range-kpi" data-metric="range" aria-busy={stale || undefined}>
              <b className={toneClass(range.tone).trim() || undefined}>{range.value}</b>
              <span>{range.label} {range.pct}</span>
            </span>
            <RangeTabs value={trend.range} onChange={trend.setRange} />
          </div>
        </section>
      </div>
      {!snap && <Waiting />}
      {snap && (
        <>
          <Composition snap={snap} goto={goto} />
          <Stats snap={snap} month={month} broken={broken.length > 0} retry={() => broken.forEach((l) => void l.reload())} />
          <Holdings {...props} />
        </>
      )}
    </Screen>
  );
}

/**
 * 走勢圖上三種記號是什麼。只列這一段真的畫出來的；位置一直留著，資料回來時下面不會跳。
 */
function TrendKey({ trend: { series, range }, trades }: { trend: TrendState; trades: readonly Trade[] | null }) {
  // 只有一天：沒有線也沒有基準可比，講什麼時候會有
  if (series?.dates.length === 1) return <div className="mx-trend-key is-first">今天開始記錄，明天會有走勢</div>;
  // 「全部」不畫買賣點（TrendChart 的 compact），圖例也不列
  const marks = series && range !== 'ALL' ? tradeMarks(series.dates, trades) : [];
  // 跟 trendGeometry 的 showContext 同一個條件：有淨資產紀錄、但這段有些日子還沒有 → 早期畫的是總資產線
  const early = Boolean(series?.net.some((v) => v !== null) && series.net.some((v) => v === null));
  return (
    <div className="mx-trend-key">
      {early && <span><i className="net" aria-hidden="true" />淨資產</span>}
      {early && <span><i className="early" aria-hidden="true" />總資產（早期）</span>}
      {series?.cost.some((v) => v !== null) && <span><i className="cost" aria-hidden="true" />成本基準</span>}
      {marks.some((m) => m.buys > 0) && <span><i className="buy" aria-hidden="true" />買進</span>}
      {marks.some((m) => m.sells > 0) && <span><i className="sell" aria-hidden="true" />賣出</span>}
    </div>
  );
}

/** 第一份資料還沒回來：照真內容的位置與高度留白，回來時不會整頁往下推 */
const Waiting = () => (
  <div className="mx-home-wait" aria-hidden="true">
    <i className="h" />
    <i className="bar" />
    <div className="cards"><i /><i /></div>
  </div>
);

/* ---------- 資產組成 ---------- */

const FILL: Record<TargetKey | 'lia', CSSProperties> = {
  stock: { '--f': 'var(--ef-stock)', '--o': 'var(--eo-stock)' } as CSSProperties,
  usStock: { '--f': 'var(--ef-us)', '--o': 'var(--eo-us)' } as CSSProperties,
  crypto: { '--f': 'var(--ef-crypto)', '--o': 'var(--eo-crypto)' } as CSSProperties,
  cash: { '--f': 'var(--ef-cash)', '--o': 'var(--eo-cash)' } as CSSProperties,
  lia: { '--f': 'var(--ef-lia)', '--o': 'var(--eo-lia)' } as CSSProperties,
};

interface CardLine { key: string; name: string; value: ReactNode }

/** 卡片中段沒有走勢可畫時（現金、海外股、負債）放這一類最大的兩筆，不畫假的線 */
const Lines = ({ items }: { items: readonly CardLine[] }) => (
  <span className="mx-asset-lines">
    {items.slice(0, 2).map((l) => <span key={l.key}><span className="n">{l.name}</span><span>{l.value}</span></span>)}
  </span>
);

const cashLines = (snap: Snapshot): CardLine[] =>
  [...snap.cash].sort((a, b) => b.twdValue - a.twdValue)
    .map((c) => ({ key: c.id, name: c.institution, value: <Masked>{twdMoney(c.twdValue)}</Masked> }));

const stockLines = (rows: readonly StockRow[], total: number, hide: boolean): CardLine[] =>
  [...rows].sort((a, b) => b.marketValue - a.marketValue)
    .map((r) => ({ key: r.id, name: r.symbol, value: hide ? ratioPct(r.marketValue / total) : qtyLabel(r.shares, r) }));

/** 負債不是資產的一塊：卡放最後、不佔刻度。中段是最近要繳的兩筆 */
function DebtCard({ snap, goto }: { snap: Snapshot } & Pick<ScreenProps, 'goto'>) {
  const now = new Date();
  const due = snap.liabilities
    .flatMap((l) => liabilityDue(l, now) ?? [])
    .sort((a, b) => (a.days ?? 0) - (b.days ?? 0))
    .map((d) => ({ key: d.key, name: d.name, value: d.sub.split(' · ')[0] }));
  return (
    <button type="button" className="mx-asset" style={FILL.lia} onClick={() => goto({ group: 'funds', sub: 'accounts' })}>
      <span className="mx-asset-top">
        <span className="mx-asset-ic"><Icon name={ENTITY.liability.icon} /></span>
        <span><b>負債</b><span className="c">{snap.liabilities.length} 筆{due.length > 0 && '，下次繳款'}</span></span>
      </span>
      <Lines items={due} />
      <span className="mx-asset-bot"><span className="v"><Masked>−{twdMoney(snap.totals.liabilities)}</Masked></span></span>
    </button>
  );
}

/**
 * 100 根刻度＝總資產，一根 1%。下面的卡是它的圖例：滑到哪一張，刻度上那一段就站起來；
 * 點刻度也會把那張卡滑過來。
 */
function Composition({ snap, goto }: { snap: Snapshot } & Pick<ScreenProps, 'goto'>) {
  const hide = useHoldingAmountsHidden();
  const t = snap.totals;
  // 沒有錢的類別不出卡片，也不佔刻度。比例用這幾段自己的和當分母：後端的總資產與各類市值
  // 各自捨入過，差一分錢就湊不到 100%
  const split = (structureSplit(t)?.segments ?? []).filter((s) => s.value > 0);
  const sum = split.reduce((a, s) => a + s.value, 0);
  const texts = shareLabelList(split.map((s) => s.value / sum));
  // 刻度至少畫一格，字也不寫「0.0%」
  const segments = split.map((s, i) => ({ ...s, text: texts[i] === '0.0%' ? '<0.1%' : texts[i]! }));
  const strip = useRef<HTMLUListElement>(null);
  const [index, setIndex] = useState(0);
  /** 點刻度之後卡片還在滑：途中經過的卡不改選取，不然刻度會來回跳 */
  const aiming = useRef(0);
  const aim = () => {
    window.clearTimeout(aiming.current);
    aiming.current = window.setTimeout(() => (aiming.current = 0), 160);
  };
  const release = () => {
    window.clearTimeout(aiming.current);
    aiming.current = 0;
  };
  useEffect(() => release, []);

  const onScroll = (e: UIEvent<HTMLUListElement>) => {
    if (aiming.current) return aim();
    const el = e.currentTarget;
    const cards = [...el.children] as HTMLElement[];
    const pad = cards[0]?.offsetLeft ?? 0;
    // 捲到底時最後一張可能貼不到左緣：底就是最後一張
    const end = el.scrollLeft >= el.scrollWidth - el.clientWidth - 2;
    const at = end ? cards.length - 1 : cards.findIndex((c) => c.offsetLeft - pad + c.offsetWidth / 2 > el.scrollLeft);
    if (at >= 0 && at !== index) setIndex(at);
  };
  const pick = (key: string) => {
    const i = segments.findIndex((s) => s.key === key);
    const card = strip.current?.children[i] as HTMLElement | undefined;
    const first = strip.current?.children[0] as HTMLElement | undefined;
    aim();
    if (card && first) strip.current?.scrollTo?.({ left: card.offsetLeft - first.offsetLeft, behavior: scrollBehavior() });
    setIndex(i);
  };

  const total = <span className="mx-total">總資產 <b><Masked>{twdMoney(t.total)}</Masked></b></span>;
  if (segments.length === 0) {
    return (
      <Section title="資產組成" action={total} className="mx-comp">
        <Empty icon="wallet">還沒有資產。新增帳戶或持股後，這裡會顯示錢放在哪裡。</Empty>
        {t.liabilities > 0 && <DebtCard snap={snap} goto={goto} />}
      </Section>
    );
  }
  return (
    <Section title="資產組成" action={total} className="mx-comp">
      <TickBar
        parts={segments.map((s) => ({ key: s.key, label: s.label, value: s.value, color: ENTITY[s.key].color }))}
        label={`資產組成：${segments.map((s) => `${s.label} ${s.text}`).join('、')}`}
        active={segments[index]?.key ?? null}
        onPick={pick}
      />
      <ul className="mx-comp-cards" ref={strip} onScroll={onScroll} onPointerDown={release}>
        {segments.map((s) => {
          const cash = s.key === 'cash';
          const rows = rowsOf(snap.stocks, s.key);
          const line = categoryTrend(snap, s.key);
          return (
            <li key={s.key} data-seg={s.key}>
              <button type="button" className="mx-asset" style={FILL[s.key]} onClick={() => goto(cash ? { group: 'funds', sub: 'accounts' } : { group: 'invest', sub: 'holdings' })}>
                <span className="mx-asset-top">
                  <span className="mx-asset-ic"><Icon name={ENTITY[s.key].icon} /></span>
                  <span><b>{s.label}</b><span className="c">{cash ? `${snap.cash.length} 個帳戶` : `${rows.length} 檔`}</span></span>
                </span>
                {line ? <Spark values={line} tone="plain" width={200} height={60} /> : <Lines items={cash ? cashLines(snap) : stockLines(rows, t.total, hide)} />}
                <span className="mx-asset-bot">
                  <span className="v">{cash ? <Masked>{twdMoney(s.value)}</Masked> : <HoldingMasked><Masked>{twdMoney(s.value)}</Masked></HoldingMasked>}</span>
                  <span className="p">{s.text}</span>
                </span>
              </button>
            </li>
          );
        })}
        {t.liabilities > 0 && <li><DebtCard snap={snap} goto={goto} /></li>}
      </ul>
    </Section>
  );
}

/* ---------- 三個累計數字 ---------- */

const Line = ({ k, children }: { k: string; children: ReactNode }) => (
  <span className="ln"><span>{k}</span> <b>{children}</b></span>
);

/** 主數字下面那幾行：算式拆成一項一行（或一欄），不把整句塞進一段會折行的字 */
function Stats({ snap, month, broken, retry }: {
  snap: Snapshot;
  month: ReturnType<typeof monthFlow> | null;
  /** 四本收支帳有任一本讀取失敗（不是還在讀） */
  broken: boolean;
  retry: () => void;
}) {
  const hide = useHoldingAmountsHidden();
  const t = snap.totals;
  // 有一檔沒報價，合計就不是損益（那一檔用成本價估算，等於當成 0）。跟投資 › 持股同一條規則
  const unpriced = snap.stocks.filter((r) => holdingCostPl(r).amount === null).length;
  const known = snap.stocks.length === 0 || holdingCostTotals(snap).amount !== null;

  const note: Record<KeyStat['key'], ReactNode> = {
    unrealized: known ? (
      <Line k="扣除賣出手續費與證交稅後">{hide ? pct(t.netUnrealizedPct) : <Masked>{twdSigned(t.netUnrealized)}</Masked>}</Line>
    ) : (
      `有 ${unpriced} 檔沒有即時報價，無法計算`
    ),
    dividends: hide ? '持股金額已設定只看 %' : (
      <Line k="含息報酬">{known ? <><Masked>{twdSigned(t.totalPl)}</Masked>{' '}<span className="p">{pct(t.totalPlPct)}</span></> : '—'}</Line>
    ),
    monthNet: month ? (
      <span className="eq">
        <span><span>收入</span> <b><Masked>{twdMoney(month.income)}</Masked></b></span>{' '}
        <i>−</i>{' '}
        <span><span>支出</span> <b><Masked>{twdMoney(month.expense)}</Masked></b></span>{' '}
        <i>−</i>{' '}
        <span><span>還款</span> <b><Masked>{twdMoney(month.repayment)}</Masked></b></span>
      </span>
    ) : broken ? (
      <span className="bad">收支流水帳讀取失敗<TextButton onClick={retry}>重試</TextButton></span>
    ) : (
      '收支流水帳載入中'
    ),
  };
  return (
    <Section title="損益與現金流">
      <dl className="mx-stats">
        {keyStats(snap, month, hide).map((k) => {
          const off = k.key === 'unrealized' && !known;
          return (
            <div key={k.key} className="mx-stat" data-kpi={k.key}>
              <dt>
                {k.label}
                {k.key === 'unrealized' && known && !hide && <> <span className="p">{pct(t.unrealizedPct)}</span></>}
              </dt>
              <dd className={off ? undefined : toneClass(k.tone).trim() || undefined}>{off ? '—' : k.masked ? <Masked>{k.value}</Masked> : k.value}</dd>
              <dd className="note">{note[k.key]}</dd>
            </div>
          );
        })}
      </dl>
    </Section>
  );
}

/* ---------- 持股 ---------- */

const TOP = 5;

function Holdings({ snap, holdSort, open, goto }: ScreenProps) {
  const hide = useHoldingAmountsHidden();
  if (!snap) return null;
  const views = holdingViews(snap, sortHoldings(snap.stocks, holdSort)).slice(0, TOP);
  const n = snap.stocks.length;
  return (
    <Section
      title="持股"
      label="持股"
      meta={n > TOP ? `前 ${TOP} 檔，共 ${n} 檔` : `共 ${n} 檔`}
      action={<TextButton onClick={() => goto({ group: 'invest', sub: 'holdings' })}>全部持股</TextButton>}
    >
      {views.length === 0 && <Empty icon="trend">還沒有持股。</Empty>}
      <Rows>
        {views.map(({ row: r, weight, spark, sparkTrend }) => {
          const pl = holdingCostPl(r);
          const plPct = pl.pct === null ? '—' : pct(pl.pct);
          // 有些來源只給現價與昨收、沒給漲跌幅：跟持股表的 K 棒同一個算法
          const day = pct(dailyCandle(r)?.changePct);
          const share = ratioPct(weight);
          return (
            <Row
              key={r.id}
              className={r.marketValue >= 1e7 ? 'mx-hold-row is-long' : 'mx-hold-row'}
              style={identityStyle(r.symbol)}
              lead={<Tile text={r.symbol} color={`${identityStyle(r.symbol)['--identity' as keyof CSSProperties]}`} />}
              title={r.name}
              // 放不下時股數整段收起來，不留半截數字
              sub={<><b>{weight > 0 && share === '0.0%' ? '<0.1%' : share}</b>{!hide && <> <span>{qtyLabel(r.shares, r)}</span></>}</>}
              // 走勢線是近 7 日，下面那行是今天；沒有 7 日收盤的就只有今天
              mid={(
                <span className="mx-hold-day">
                  {spark && <Spark values={spark} tone={sparkTrend} />}
                  <span className="d">{day}</span>
                </span>
              )}
              value={<HoldingMasked>{twdMoney(r.marketValue)}</HoldingMasked>}
              note={<span className={trendOf(pl.amount)}>{hide ? plPct : pl.amount === null ? '—' : twdSigned(pl.amount)}</span>}
              data-focus-key={`stock:${r.id}`}
              onClick={() => open({ kind: 'stockDetail', stockId: r.id })}
              aria-label={
                hide
                  ? `${r.symbol} ${r.name} 明細：未實現 ${plPct}`
                  : `${r.symbol} ${r.name} 明細：市值 ${holdingTwdMoney(r.marketValue)}，未實現 ${holdingTwdSigned(pl.amount)}，今日 ${day}`
              }
            />
          );
        })}
      </Rows>
    </Section>
  );
}
