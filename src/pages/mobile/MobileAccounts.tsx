import { useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties, type MouseEvent } from 'react';
import { useReducedMotion } from 'motion/react';
import { cx } from '../../components/form';
import { Icon } from '../../components/mx/icons';
import {
  BigAmount, Empty, Figures, Hero, Screen, Section, TextButton, TickBar, moneyParts,
  } from '../../components/mx/Kit';
import { Masked } from '../../components/TotalsPrivacy';
import { identityStyle } from '../../components/wb/identityStyle';
import LedgerNotices from '../../components/wb/LedgerNotices';
import { ratioPct, twdMoney } from '../../format';
import { useAccountFlow, type AccountLedgerProps } from '../../hooks/useAccountFlow';
import { accountTitle, cashShare, inCurrency, monthSummary, signedIn } from '../../selectors/accounts';
import type { CashRow, Snapshot } from '../../types';
import { useSyncSources } from '../funds/AccountParts';
import type { LiabilityScreenProps } from '../funds/LiabilitiesParts';
import { FundsWait } from '../funds/MobileParts';
import { MobileDebts } from './MobileLiabilities';
import { accountSync, syncAgo, type SyncSourceRow } from '../funds/syncSources';
import type { PageProps } from '../types';

interface Props extends PageProps, AccountLedgerProps {
  cashId: string | null;
  onSelect: (cashId: string) => void;
  notify?: (text: string) => void;
}

/**
 * 手機 帳戶：可動用多少 → 一個皮夾（每個帳戶一張卡，選中的那張插在口袋裡，口袋上寫它這個月的
 * 變動）→ 負債。手機只拿來看，流水、同步來源與還款紀錄在桌機；同步帳戶、換匯在頁首的 ⋯。
 *
 * 三本帳任一本還沒有資料（讀取中或讀取失敗），本月變動是「—」，不是少算一本的數字。
 */
export default function MobileAccounts(props: Props & Pick<LiabilityScreenProps, 'repayments' | 'reloadSnapshot' | 'onError'>) {
  const { snap, canEdit, open, cashId, onSelect } = props;
  const flow = useAccountFlow(cashId, snap, props);
  const { sources } = useSyncSources(props);
  if (!snap) return <FundsWait label="可動用現金" figures={['現金', '負債']} className="mx-acct" />;

  const { cashTwd, liabilities } = snap.totals;
  const selected = flow.account;

  return (
    <Screen className="mx-acct">
      <Hero label="可動用現金" big={<BigAmount value={cashTwd - liabilities} />}>
        <Figures
          items={[
            { key: 'cash', label: '現金', value: <Masked>{twdMoney(cashTwd)}</Masked> },
            // 溢繳的信用卡會讓負債合計是負的：取反號，不是在前面補一個「−」
            { key: 'lia', label: '負債', value: <Masked>{twdMoney(0 - liabilities)}</Masked> },
          ]}
        />
      </Hero>

      {selected ? (
        <div className="mx-wallet">
          <Wallet snap={snap} selectedId={selected.id} onSelect={onSelect} sources={sources} />
          <Pocket key={selected.id} {...props} snap={snap} account={selected} flow={flow} />
        </div>
      ) : (
        <Section title="帳戶">
          <Empty
            icon="wallet"
            action={canEdit && <TextButton className="is-primary" onClick={() => open({ kind: 'cash', row: null })}><Icon name="plus" />新增帳戶</TextButton>}
          >
            還沒有現金帳戶。
          </Empty>
        </Section>
      )}

      <MobileDebts {...props} />
    </Screen>
  );
}

/* ---------- 皮夾 ---------- */

/** 滑動停下來多久才算選定：滑過中間幾張時，下面的流水不要跟著一張一張換 */
const SETTLE_MS = 140;
/** 自動捲到某一張：途中經過的卡不算選取。捲動事件停了這麼久就是到了；一個事件都沒有最多等 700ms */
const GLIDE_END_MS = 160;
const GLIDE_MAX_MS = 700;
/** 刻度上一段至少這麼寬才點得準；更窄的段跟鄰居借位置 */
const MIN_HIT = 24;

const CHARTS = 8;

/**
 * 每個帳戶在這一頁的顏色（--chart-n 的 n）：先用機構自己的識別色，撞到前面用過的就往後找
 * 一個。刻度條沒有文字圖例，只靠顏色對到底下的卡，兩個同色的帳戶會分不出誰是誰。
 */
function accountColors(cash: readonly CashRow[]): Map<string, number> {
  const used = new Set<number>();
  return new Map(
    cash.map((c) => {
      let n = Number(/chart-(\d)/.exec(String(Object.values(identityStyle(c.institution))[0]))?.[1] ?? 1);
      while (used.size < CHARTS && used.has(n)) n = (n % CHARTS) + 1;
      used.add(n);
      return [c.id, n];
    }),
  );
}

function Wallet({ snap, selectedId, onSelect, sources }: {
  snap: Snapshot;
  selectedId: string;
  onSelect: (cashId: string) => void;
  sources: readonly SyncSourceRow[];
}) {
  const { cash } = snap;
  const reduce = useReducedMotion();
  const strip = useRef<HTMLUListElement>(null);
  /** 正在滑的時候，手指底下是哪一張（還沒選定）；刻度與卡片先跟著動 */
  const [passing, setPassing] = useState<string | null>(null);
  const settle = useRef<number | undefined>(undefined);
  /** 點卡片或刻度之後的自動捲動：途中經過的卡不算選取 */
  const gliding = useRef<number | undefined>(undefined);
  const [glides, setGlides] = useState(false);
  /** 手指還按著：停住不動也不選定，更不能動它的捲動位置 */
  const touching = useRef(false);
  /** 這次選取是滑出來的：位置交給 scroll-snap 對齊，不要再寫一次 */
  const swipedTo = useRef<string | null>(null);
  const shown = passing ?? selectedId;
  const order = cash.map((c) => c.id).join();

  const leftOf = (i: number): number => {
    const cards = strip.current?.children;
    const card = cards?.[i] as HTMLElement | undefined;
    return card ? card.offsetLeft - (cards![0] as HTMLElement).offsetLeft : 0;
  };
  const stopGlide = () => {
    window.clearTimeout(gliding.current);
    gliding.current = undefined;
    setGlides(false);
  };
  /** 捲到某一張，途中不選取 */
  const glideTo = (id: string) => {
    window.clearTimeout(settle.current);
    stopGlide();
    setPassing(null);
    const el = strip.current;
    const left = leftOf(cash.findIndex((c) => c.id === id));
    if (!el) return;
    // 已經在位置上也要擋：焦點移進來時瀏覽器自己先捲好了，捲動事件下一格才到，不擋就變成選取
    gliding.current = window.setTimeout(stopGlide, GLIDE_MAX_MS);
    if (Math.abs(el.scrollLeft - left) <= 1) return;
    setGlides(true);
    el.scrollTo?.({ left, behavior: reduce ? 'auto' : 'smooth' });
  };
  const pick = (id: string) => {
    glideTo(id);
    if (id !== selectedId) onSelect(id);
  };

  /** 放手而且停下來之後才選定 */
  const armSettle = (id: string) => {
    window.clearTimeout(settle.current);
    if (touching.current) return;
    settle.current = window.setTimeout(() => {
      setPassing(null);
      if (id === selectedId) return;
      swipedTo.current = id;
      onSelect(id);
    }, SETTLE_MS);
  };
  const onScroll = () => {
    const el = strip.current;
    if (gliding.current !== undefined) {
      window.clearTimeout(gliding.current);
      gliding.current = window.setTimeout(stopGlide, GLIDE_END_MS);
      return;
    }
    if (!el) return;
    let at = 0;
    cash.forEach((_, i) => {
      if (Math.abs(leftOf(i) - el.scrollLeft) < Math.abs(leftOf(at) - el.scrollLeft)) at = i;
    });
    const id = cash[at]!.id;
    setPassing(id);
    armSettle(id);
  };
  // 用 touch 不用 pointer：橫滑一開始瀏覽器就會發 pointercancel，手指其實還在
  const onTouchStart = () => {
    touching.current = true;
    window.clearTimeout(settle.current);
    stopGlide();
  };
  const onTouchEnd = () => {
    touching.current = false;
    if (passing) armSettle(passing);
  };

  // 從別頁帶著帳戶進來、或選中的帳戶被刪掉：把那張卡放到看得到的位置。只看帳戶的順序，
  // 不看金額 —— 每次輪詢都是新的陣列，跟著它跑會把滑到一半的卡拉回起點
  useLayoutEffect(() => {
    const el = strip.current;
    const swiped = swipedTo.current === selectedId;
    swipedTo.current = null;
    if (!el || swiped || touching.current || passing !== null || gliding.current !== undefined) return;
    const left = leftOf(cash.findIndex((c) => c.id === selectedId));
    if (Math.abs(el.scrollLeft - left) > 1) el.scrollLeft = left;
  }, [selectedId, order]);

  useEffect(() => () => {
    window.clearTimeout(settle.current);
    window.clearTimeout(gliding.current);
  }, []);

  // 負餘額會讓其他帳戶的佔比合計大於 100%，一格就不再是 1%：刻度不畫、佔比也不寫
  const whole = snap.totals.cashTwd > 0 && cash.every((c) => c.twdValue >= 0);
  const colors = accountColors(cash);
  const fallbackRate = snap.fx.source === 'fallback';

  /** 點比例條：看離哪一組圓點的中心最近（以組寬為單位，只有一顆的組至少算 24px 寬） */
  const onPickTick = (e: MouseEvent<HTMLDivElement>) => {
    let best = { id: selectedId, d: Infinity };
    e.currentTarget.querySelectorAll<HTMLElement>('[data-seg]').forEach((el) => {
      const b = el.getBoundingClientRect();
      const d = Math.abs(e.clientX - (b.left + b.width / 2)) / Math.max(b.width, MIN_HIT);
      if (d < best.d) best = { id: el.dataset.seg!, d };
    });
    pick(best.id);
  };

  return (
    <Section title="帳戶" meta={`${cash.length} 個`} className="mx-purse">
      {whole && (
        // 鍵盤與報讀器走底下的卡片；這裡是手指的捷徑
        <div className="mx-purse-bar" onClick={onPickTick}>
          <TickBar
            parts={cash.map((c) => ({ key: c.id, label: accountTitle(c), value: c.twdValue, color: `var(--k${colors.get(c.id)})` }))}
            label={`各帳戶佔現金：${cash.map((c) => `${accountTitle(c)} ${ratioPct(cashShare(snap, c))}`).join('、')}`}
            active={shown}
          />
        </div>
      )}
      <ul
        // 移動中的卡從口袋抽出來，停好才插回去：橫著走的時候插著，會從口袋右緣外面露出一截
        className={cx('mx-purse-cards', (passing !== null || glides) && 'is-moving')}
        aria-label="帳戶"
        ref={strip}
        onScroll={onScroll}
        onWheel={stopGlide}
        onTouchStart={onTouchStart}
        onTouchEnd={onTouchEnd}
        onTouchCancel={onTouchEnd}
        // 鍵盤走過去看的那張沒有選取：焦點離開皮夾就捲回選中的，口袋與流水才接得上。
        // 手指正在滑（passing）的話位置是它的，不插手
        onBlur={(e) => {
          if (passing === null && !e.currentTarget.contains(e.relatedTarget)) glideTo(selectedId);
        }}
      >
        {cash.map((c) => (
          <li key={c.id}>
            <BankCard
              row={c}
              on={c.id === shown}
              color={`var(--k${colors.get(c.id)})`}
              share={whole ? ratioPct(cashShare(snap, c)) : null}
              source={sourceLine(snap, c, sources)}
              fallbackRate={fallbackRate}
              onClick={() => pick(c.id)}
              onFocusVisible={() => glideTo(c.id)}
            />
          </li>
        ))}
      </ul>
    </Section>
  );
}

/**
 * 卡片左下那一句：哪裡來的、多久以前。來源出問題就改講出了什麼事。
 * snapshot 沒有 `cashLinks`（雲端）= 不知道有沒有綁，不寫；寫「手動」就是假的。
 */
function sourceLine(snap: Snapshot, row: CashRow, sources: readonly SyncSourceRow[]): { text: string; warn?: boolean } | null {
  if (!snap.cashLinks) return null;
  const sync = accountSync(snap, row, sources);
  if (!sync) return { text: '手動' };
  const status = sources.find((s) => s.code === snap.cashLinks![row.id]?.source)?.status;
  return status?.tone === 'warn' ? { text: status.text, warn: true } : { text: `${sync.label} · ${syncAgo(sync.lastSyncedAt)}` };
}

function BankCard({ row, on, color, share, source, fallbackRate, onClick, onFocusVisible }: {
  row: CashRow;
  on: boolean;
  color: string;
  /** null = 算不出佔比（有負餘額），不寫 */
  share: string | null;
  source: { text: string; warn?: boolean } | null;
  fallbackRate: boolean;
  onClick: () => void;
  /** 鍵盤走到這張：捲到看得見，但不選取（選取要按 Enter） */
  onFocusVisible: () => void;
}) {
  const id = useId();
  return (
    <button
      type="button"
      className="mx-bank"
      style={{ '--f': color } as CSSProperties}
      aria-pressed={on}
      aria-label={accountTitle(row)}
      aria-describedby={`${id}a ${id}b`}
      onClick={onClick}
      onFocus={(e) => e.currentTarget.matches(':focus-visible') && onFocusVisible()}
    >
      <span className="mx-bank-top">
        <span className="who">
          <span className="t">{row.institution}</span>
          {row.note && <span className="memo">{row.note}</span>}
        </span>
        {/* 晶片：這是一張卡。手邊現金與手動帳戶也一樣，皮夾裡每張都長得像卡 */}
        <svg className="chip" viewBox="0 0 34 26" aria-hidden="true">
          <rect x=".9" y=".9" width="32.2" height="24.2" rx="6" />
          <path d="M1 9h9.5q2 0 2 2v4q0 2-2 2H1M33 9h-9.5q-2 0-2 2v4q0 2 2 2H33M12.5 9V1M21.5 9V1M12.5 17v8M21.5 17v8" />
        </svg>
      </span>
      <span className="mx-bank-amt" id={`${id}a`}>
        <span className="amt"><Masked>{moneyParts(inCurrency(row, row.amount))}</Masked></span>
        {row.currency !== 'TWD' && <span className="twd">≈ <Masked>{twdMoney(row.twdValue)}</Masked>{fallbackRate && '＊'}</span>}
      </span>
      <span className="mx-bank-bot" id={`${id}b`}>
        {source && (
          <span className={cx('src', source.warn && 'is-warn')}>
            {source.warn && <Icon name="lock" />}
            <span>{source.text}</span>
          </span>
        )}
        {share && <span className="share">佔現金 {share}</span>}
      </span>
    </button>
  );
}

/* ---------- 口袋與流水 ---------- */

/** 口袋：選中那個帳戶這個月的變動、編輯帳戶。外幣帳戶用備援匯率時要講 */
function Pocket({ account, flow, snap, canEdit, open }: Props & { account: CashRow; flow: ReturnType<typeof useAccountFlow>; snap: Snapshot }) {
  const title = accountTitle(account);
  const net = monthSummary(flow.events, flow.month).net;
  return (
    <section className="mx-sec mx-acct-flow" aria-label={`${title} 本月變動`}>
      <div className="mx-pocket">
        <span className="who">
          <span className="t">本月變動 · {title}</span>
          <span className="net"><b>{flow.ready ? <Masked>{signedIn(account, net)}</Masked> : '—'}</b></span>
        </span>
        {canEdit && <TextButton onClick={() => open({ kind: 'cash', row: account })}>編輯帳戶</TextButton>}
        {account.currency !== 'TWD' && snap.fx.source === 'fallback' && <span className="rate">＊匯率為離線備援值，僅供參考</span>}
      </div>
      <LedgerNotices books={flow.named} errorsOnly />
    </section>
  );
}
