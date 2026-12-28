import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type MouseEvent, type PointerEvent, type RefObject } from 'react';
import { identityStyle } from '../../components/wb/identityStyle';
import DayCandle from '../../components/wb/DayCandle';
import { SkeletonRows } from '../../components/wb/Skeleton';
import { Icon } from '../../components/mx/icons';
import { BigAmount, DOTS, Empty, Figures, Hero, PickPill, Screen, Section, Spark, Tile, type Figure } from '../../components/mx/Kit';
import { allocateTicks } from '../../components/mx/ticks';
import { HoldingMasked } from '../../components/TotalsPrivacy';
import { holdingQty, holdingTwdMoney, holdingTwdSigned, pct, qtyLabel, ratioPct, twdMoney, twdSigned } from '../../format';
import { useHoldingAmountsHidden } from '../../privacy';
import {
  dailyCandle, dayPlKnown, holdingCostPl, holdingCostTotals, holdingViews, sortHoldings, trendOf,
  type HoldingView, type HoldSort, type HoldSortKey,
} from '../../selectors/holdings';
import { holdingSegments, moneyEm, shareOf, spreadBase, topShare, type HoldingSegment } from '../../selectors/mobileHoldings';
import type { Snapshot, StockRow } from '../../types';
import type { PageProps } from '../types';

interface Props extends PageProps {
  sort: HoldSort;
  onHoldSort: (key: HoldSortKey) => void;
}

const colorOf = (symbol: string) => `${identityStyle(symbol)['--identity' as keyof CSSProperties]}`;
const nameOf = (r: StockRow) => r.name || r.symbol;

/** 放開刻度後，那一列亮多久：夠眼睛從上面移下來找到它，之後回到安靜的清單 */
const LIT_MS = 2400;

/** 「持股只看 %」時金額都遮住了，依金額排會像亂排：未實現改依報酬率比 */
function rowsInOrder(snap: Snapshot, sort: HoldSort, hide: boolean): StockRow[] {
  const rows = sortHoldings(snap.stocks, sort);
  if (!hide || sort.key !== 'pl') return rows;
  return rows.sort((a, b) => {
    const [x, y] = [holdingCostPl(a).pct, holdingCostPl(b).pct];
    return x === null || y === null ? Number(x === null) - Number(y === null) : (x - y) * sort.dir;
  });
}

/**
 * 手機 投資 › 持股。主數字底下那條刻度就是總資產：一格 1%，每一檔一段，矮的是併在一起的
 * 小部位與現金。手指在上面滑會報出是哪一檔，放開後下面那一列亮一下。
 */
export default function MobileHoldings(props: Props) {
  const { snap, sort, onHoldSort, open } = props;
  const hide = useHoldingAmountsHidden();
  const [picked, setPicked] = useState<string | null>(null);
  const [lit, setLit] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => () => clearTimeout(timer.current), []);
  const mvPx = useWidestMoney(list, snap && !hide ? snap.stocks.map((s) => s.marketValue).join() : '');
  if (!snap) return <Loading />;

  const views = holdingViews(snap, rowsInOrder(snap, sort, hide));
  const ofTotal = spreadBase(snap).of === 'total';
  const rowOf = (id: string) => list.current?.children[views.findIndex((v) => v.row.id === id)] as HTMLElement | undefined;
  // 「其他 N 檔」不逐列上色：整片都亮等於沒有指出任何一列
  const show = (seg: HoldingSegment) => {
    clearTimeout(timer.current);
    setPicked(seg.key);
    setLit(seg.kind === 'holding' ? seg.key : null);
  };
  const release = (seg: HoldingSegment, tapped: boolean, tip: HTMLElement | null) => {
    // 再點一次同一檔：收起來，回到沒有選取的樣子
    if (tapped && picked === seg.key) {
      clearTimeout(timer.current);
      setPicked(null);
      setLit(null);
      return;
    }
    show(seg);
    timer.current = setTimeout(() => setLit(null), LIT_MS);
    // 輕點不捲頁：手指還在原地，捲了之後底下會換成別的控制項，再點一下想取消就會按錯。
    // 提示框本身就是明細的入口，不必捲到那一列；滑選的手指已經離開，才把列帶進來
    if (!tapped && seg.kind === 'holding') reveal(rowOf(seg.key), tip);
  };
  const openStock = (id: string) => {
    // 焦點先交給那一列：關掉明細時會回到它身上
    rowOf(id)?.focus({ preventScroll: true });
    open({ kind: 'stockDetail', stockId: id });
  };

  return (
    <Screen className="mx-holdings">
      <div className="mx-hold-top">
        <Summary snap={snap} />
        <Spread snap={snap} picked={picked} onShow={show} onRelease={release} onCancel={(key) => { setPicked(key); setLit(null); }} onOpen={openStock} />
      </div>
      <Section
        title="我的持股"
        label="持股"
        meta={views.length > 0 ? `${views.length} 檔` : undefined}
        action={views.length > 1 && <SortControls sort={sort} hide={hide} onHoldSort={onHoldSort} />}
      >
        {views.length === 0 ? (
          <Empty icon="trend">還沒有持股。</Empty>
        ) : (
          <div
            className="mx-rows"
            ref={list}
            // 金額遮住時每一列都是一樣長的圓點，不用照真實金額留寬。量到實際寬度之前先用估的
            style={hide ? undefined : { '--mv': mvPx ? `${mvPx}px` : `${Math.max(...views.map((v) => moneyEm(twdMoney(v.row.marketValue)))).toFixed(2)}em` } as CSSProperties}
          >
            {views.map((view) => <HoldingRow key={view.row.id} view={view} share={shareOf(snap, view.row)} ofTotal={ofTotal} lit={lit === view.row.id} open={open} />)}
          </div>
        )}
      </Section>
    </Screen>
  );
}

/**
 * 把那一列捲進看得到的範圍，但不能把使用者正在看的刻度與提示框捲走：捲完提示框會跑到
 * 畫面上緣外面的話就不捲（這時點提示框可以直接開明細）。
 */
function reveal(row: HTMLElement | undefined, tip: HTMLElement | null) {
  const main = row?.closest('main');
  if (!row || !main || !tip) return;
  const pad = getComputedStyle(main);
  const box = main.getBoundingClientRect();
  const need = row.getBoundingClientRect().bottom - (box.bottom - parseFloat(pad.scrollPaddingBottom));
  const room = tip.getBoundingClientRect().top - (box.top + parseFloat(pad.scrollPaddingTop));
  if (!(need > 0) || need > room) return;
  const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  main.scrollBy({ top: need, behavior: still ? 'auto' : 'smooth' });
}

/** snapshot 還沒回來：先把整頁的架子畫好，數字是「—」，資料到了不會突然長出一整頁 */
function Loading() {
  return (
    <Screen className="mx-holdings">
      <div className="mx-hold-top">
        <Hero label="持股市值" big={<BigAmount value={null} mask="holding" />}>
          <Figures className="mx-hold-figs" items={[{ key: 'pl', label: '未實現損益', value: '—' }, { key: 'day', label: '今日', value: '—' }]} />
        </Hero>
        <div className="mx-spread is-loading" aria-hidden="true"><div className="mx-spread-bar" /></div>
      </div>
      <Section title="我的持股" label="持股"><SkeletonRows mobile /></Section>
    </Screen>
  );
}

/** 市值、未實現、今日。任一檔沒有報價時未實現是「—」，不拿成本價湊一個 0；並說是少了幾檔 */
function Summary({ snap }: { snap: Snapshot }) {
  const hide = useHoldingAmountsHidden();
  const { stocks, totals: t } = snap;
  const cost = holdingCostTotals(snap);
  const day = dayPlKnown(stocks) ? { amount: t.dayPl, pct: t.dayPlPct } : { amount: null, pct: null };
  const unpriced = stocks.filter((r) => holdingCostPl(r).amount === null).length;
  const moved = stocks.filter((r) => typeof r.dayPl === 'number').length;
  const figure = (key: string, label: string, v: { amount: number | null; pct: number | null }, gap: string | null): Figure => {
    const rate = v.amount !== null && !hide ? pct(v.pct) : null;
    return {
      key,
      label,
      tone: trendOf(v.amount),
      value: v.amount === null ? '—' : hide ? pct(v.pct) : twdSigned(v.amount),
      note: rate || gap ? <>{rate && <span className={trendOf(v.amount)}>{rate}</span>}{gap && <span>{gap}</span>}</> : undefined,
    };
  };
  return (
    <Hero label="持股市值" big={<BigAmount value={t.stockMarketValue} mask="holding" delta />}>
      <Figures
        className="mx-hold-figs"
        items={[
          figure('pl', '未實現損益', cost, unpriced > 0 ? `${unpriced} 檔無報價` : null),
          // 有的檔沒有昨收：合計只加到拿得到的那幾檔，要講出來，不然會讀成全部
          figure('day', '今日', day, moved > 0 && moved < stocks.length ? `僅 ${moved}／${stocks.length} 檔` : null),
        ]}
      />
    </Hero>
  );
}

/** 手指要橫移超過這個距離才算在滑；以下是輕點，直向則是在捲頁 */
const SLOP = 6;

/**
 * 總資產一列 {@link DOTS} 顆圓點（一顆 4%），一檔一組。相鄰兩檔的識別色可能一樣，所以選中的
 * 那一組拉成直立小膠囊、其他組調淡。手指可以在上面滑著選，不要求點得準；提示框點下去就是
 * 那一檔的明細。
 */
function Spread({ snap, picked, onShow, onRelease, onCancel, onOpen }: {
  snap: Snapshot;
  picked: string | null;
  onShow: (seg: HoldingSegment) => void;
  onRelease: (seg: HoldingSegment, tapped: boolean, tip: HTMLElement | null) => void;
  onCancel: (before: string | null) => void;
  onOpen: (id: string) => void;
}) {
  const bar = useRef<HTMLDivElement>(null);
  const tip = useRef<HTMLButtonElement>(null);
  const press = useRef<{ x: number; y: number; before: string | null; sliding: boolean } | null>(null);
  /** 剛剛那一下是滑的：滑鼠拖完還會補一個 click，不能再當成輕點 */
  const slid = useRef(false);
  const segs = holdingSegments(snap);
  if (segs.length === 0) return null;
  const counts = allocateTicks(segs.map((s) => s.weight), DOTS);
  // 預設沒有選取：圓點都是圓的，點了（或滑了）才把那一檔拉成膠囊、跳出提示框
  const index = segs.findIndex((s) => s.key === picked);
  const active = index < 0 ? null : segs[index]!;
  // 沒選的時候提示框不顯示，但位置照樣留著（拿第一檔的字撐開），點下去時圓點列不會往下跳
  const shown = active ?? segs[0]!;
  const mid = index < 0 ? 0.5 : (counts.slice(0, index).reduce((a, n) => a + n, 0) + counts[index]! / 2) / DOTS;
  const top3 = topShare(snap);
  const ofTotal = spreadBase(snap).of === 'total';

  const at = (e: PointerEvent | MouseEvent): HoldingSegment => {
    const boxes = [...(bar.current?.children ?? [])].map((el) => el.getBoundingClientRect());
    const i = boxes.findIndex((b) => e.clientX <= b.right + 2);
    return segs[i < 0 ? segs.length - 1 : i]!;
  };
  const move = (e: PointerEvent) => {
    const p = press.current;
    if (!p) return;
    if (!p.sliding) {
      const dx = Math.abs(e.clientX - p.x);
      if (dx < SLOP || dx <= Math.abs(e.clientY - p.y)) return;
      p.sliding = true;
      bar.current?.setPointerCapture?.(e.pointerId);
    }
    const seg = at(e);
    if (seg.key !== picked) onShow(seg);
  };
  const up = (e: PointerEvent) => {
    const p = press.current;
    press.current = null;
    slid.current = p?.sliding ?? false;
    if (slid.current) onRelease(at(e), false, tip.current);
  };
  // 輕點等到 click 才算：pointerup 時還分不出是點還是拖到一半放開
  const tap = (e: MouseEvent) => {
    if (!slid.current) onRelease(at(e), true, tip.current);
    slid.current = false;
  };
  // 瀏覽器接手去捲頁了：還原成按下之前那一段，捲頁不該改掉選取
  const cancel = () => {
    const p = press.current;
    press.current = null;
    if (p?.sliding) onCancel(p.before);
  };

  return (
    <div
      className="mx-spread"
      style={{
        '--at': `${mid * 100}%`,
        // 那一組圓點的中央：一顆加一道縫佔 (寬 + 縫) / 顆數
        '--x': `calc((100% + var(--g)) * ${mid.toFixed(4)} - var(--g) / 2)`,
        '--n': DOTS,
      } as CSSProperties}
    >
      {/* 給手指的捷徑，下面每一列都有同樣的明細鈕，所以不進 Tab 順序也不報讀 */}
      <button
        ref={tip}
        type="button"
        tabIndex={-1}
        aria-hidden="true"
        className={`mx-spread-tip${shown.kind === 'holding' ? '' : ' is-plain'}${active ? '' : ' is-none'}`}
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => { if (active?.kind === 'holding') onOpen(active.key); }}
      >
        <span className="t">{shown.label}</span>
        <b>{ratioPct(shown.weight)}</b>
        {shown.kind === 'holding' && <Icon name="chevron" />}
      </button>
      <div
        ref={bar}
        className={`mx-spread-bar mx-dots${active ? ' has-active' : ''}`}
        role="img"
        aria-label={`${ofTotal ? '總資產' : '持股市值'}分布：${segs.map((s) => `${s.label} ${ratioPct(s.weight)}`).join('、')}`}
        onPointerDown={(e) => { if (e.button === 0) press.current = { x: e.clientX, y: e.clientY, before: picked, sliding: false }; }}
        onPointerMove={move}
        onPointerUp={up}
        onPointerCancel={cancel}
        onClick={tap}
      >
        {segs.map((s, i) => (
          <span
            key={s.key}
            data-seg={s.key}
            className={`mx-dots-grp is-${s.kind}${s === active ? ' on' : ''}`}
            style={s.row ? identityStyle(s.row.symbol) : undefined}
          >
            {Array.from({ length: counts[i]! }, (_, k) => <i key={k} style={{ '--k': k } as CSSProperties} />)}
          </span>
        ))}
      </div>
      <p className="mx-spread-foot">
        {/* 現金是負的時候比例改用持股市值算：要講出來，不然加起來對不上總資產 */}
        {!ofTotal && <span>佔持股市值，現金為負不計入</span>}
        {top3 !== null && <span className="top">前三大佔 <b>{ratioPct(top3)}</b></span>}
      </p>
    </div>
  );
}

/**
 * 市值欄要剛好等於最長的那個金額，走勢縮圖才會每一列都在同一條直線上。字寬估算（moneyEm）
 * 換一台機器、換一套字型算繪就差一點，所以畫出來之後量實際的字寬；字型載入完、視窗換寬度
 * （窄螢幕字級不同）再量一次。量不到（測試環境沒有版面）就回 null，沿用估算值。
 */
function useWidestMoney(list: RefObject<HTMLDivElement | null>, key: string): number | null {
  const [px, setPx] = useState<number | null>(null);
  useLayoutEffect(() => {
    const el = list.current;
    if (!el || !key) {
      setPx(null);
      return;
    }
    let live = true;
    const measure = () => {
      if (!live) return;
      let max = 0;
      el.querySelectorAll<HTMLElement>('.mx-hold-body .mv').forEach((mv) => {
        const text = document.createRange();
        text.selectNodeContents(mv);
        // jsdom 的 Range 沒有版面：量不到就當 0，沿用估算值
        max = Math.max(max, text.getBoundingClientRect?.().width ?? 0);
      });
      setPx(max > 0 ? Math.ceil(max * 100) / 100 : null);
    };
    measure();
    void document.fonts?.ready.then(measure);
    window.addEventListener('resize', measure);
    return () => {
      live = false;
      window.removeEventListener('resize', measure);
    };
  }, [list, key]);
  return px;
}

/** 選欄位與換方向分成兩顆：再選一次同一欄不會默默把順序反過來 */
function SortControls({ sort, hide, onHoldSort }: { sort: HoldSort; hide: boolean; onHoldSort: (key: HoldSortKey) => void }) {
  const all: { value: HoldSortKey; label: string; show: boolean }[] = [
    { value: 'mv', label: '市值', show: true },
    { value: 'pl', label: hide ? '報酬率' : '未實現損益', show: true },
    { value: 'code', label: '代號', show: true },
    // 列上沒有股數可以對照時不給選；但現在就是依它排的話，要說得出來
    { value: 'qty', label: '股數', show: !hide },
    // 桌機可以依已領息排序，縮到手機寬度時同樣要說得出現在是依什麼排
    { value: 'div', label: '已領息', show: false },
  ];
  const options = all.filter((o) => o.show || o.value === sort.key);
  const label = options.find((o) => o.value === sort.key)?.label ?? '市值';
  const now = `依${label}排序，目前${sort.dir === 1 ? '由小到大' : '由大到小'}`;
  return (
    <>
      <PickPill label="排序" value={sort.key} options={options} onChange={(key) => { if (key !== sort.key) onHoldSort(key); }} />
      <button type="button" className={`mx-circle mx-hold-dir${sort.dir === 1 ? ' is-asc' : ''}`} aria-label={now} title={now} onClick={() => onHoldSort(sort.key)}>
        <Icon name="arrow" />
      </button>
    </>
  );
}

/** 字牌放得下的字數（Kit 的 Tile 折兩行）；更長的代號在第二行補完整的 */
const TILE_MAX = 8;

/**
 * 兩行：名稱—走勢—市值；佔比與股數—損益。走勢與市值的右緣各自對齊，往下掃就能比；
 * 名稱長的時候走勢讓位（先變窄、再收起），名稱才是認出哪一檔的依據。
 * 佔比的分母跟刻度條同一個（`share`／`ofTotal`），同一屏不會有兩個答案。
 */
function HoldingRow({ view, share, ofTotal, lit, open }: { view: HoldingView; share: number; ofTotal: boolean; lit: boolean } & Pick<Props, 'open'>) {
  const hide = useHoldingAmountsHidden();
  const { row: r, spark, sparkTrend } = view;
  const pl = holdingCostPl(r);
  const unpriced = pl.amount === null;
  const who = r.name ? `${r.symbol} ${r.name}` : r.symbol;
  const label = hide
    ? `${who} 明細：未實現損益 ${unpriced ? '—' : pct(pl.pct)}`
    : `${who} 明細：市值 ${holdingTwdMoney(r.marketValue)}，未實現損益 ${holdingTwdSigned(pl.amount)}${unpriced ? '' : `（${pct(pl.pct)}）`}`;
  return (
    <button
      type="button"
      className={`mx-row mx-hold-item${lit ? ' is-picked' : ''}`}
      style={identityStyle(r.symbol)}
      data-focus-key={`stock:${r.id}`}
      onClick={() => open({ kind: 'stockDetail', stockId: r.id })}
      aria-label={`${label}${unpriced ? '，無報價，市值以成本估' : ''}，佔${ofTotal ? '總資產' : '持股市值'} ${ratioPct(share)}，7 日走勢${spark ? { up: '上漲', down: '下跌', flat: '持平' }[sparkTrend] : '資料不足'}`}
    >
      <Tile text={r.symbol} color={colorOf(r.symbol)} />
      <span className="mx-hold-body">
        <span className="l1">
          <span className="who">
            <span className="name">{nameOf(r)}</span>
            <span className="mid">
              {/* 沒有 7 日收盤（海外股）就畫今天的 K 棒，跟總覽同一種；都沒有就留白 */}
              {spark ? <Spark values={spark} tone={sparkTrend} width={48} height={26} /> : dailyCandle(r) && <DayCandle row={r} />}
            </span>
          </span>
          <span className="mv"><HoldingMasked>{twdMoney(r.marketValue)}</HoldingMasked></span>
        </span>
        <span className="l2">
          <span className="share">
            <b className="mx-hold-weight">{ratioPct(share)}</b>
            {r.symbol.length > TILE_MAX && <span className="code">{r.symbol}</span>}
            {/* 加密貨幣不再接代號：字牌已經寫了 */}
            {!hide && <span className="qty">{r.category === 'crypto' ? holdingQty(r.shares, r) : qtyLabel(r.shares, r)}</span>}
          </span>
          <span className={`pl ${trendOf(pl.amount)}`}>
            {unpriced ? <>—<span className="why">無報價，以成本估</span></> : (
              <>
                {!hide && <span className="amt">{twdSigned(pl.amount)}</span>}
                <span className="pp">{pct(pl.pct)}</span>
              </>
            )}
          </span>
        </span>
      </span>
    </button>
  );
}
