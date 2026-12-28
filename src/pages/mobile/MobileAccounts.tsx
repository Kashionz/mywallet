import { useId, type CSSProperties, type MouseEvent } from 'react';
import { cx } from '../../components/form';
import { Icon } from '../../components/mx/icons';
import {
  BigAmount, Empty, Figures, Hero, Screen, Section, TextButton, TickBar, moneyParts,
  } from '../../components/mx/Kit';
import { Masked } from '../../components/TotalsPrivacy';
import { identityStyle } from '../../components/wb/identityStyle';
import { ratioPct, twdMoney } from '../../format';
import type { AccountLedgerProps } from '../../hooks/useAccountFlow';
import { accountTitle, cashShare, inCurrency, pickAccount } from '../../selectors/accounts';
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
 * 手機 帳戶：可動用多少 → 一疊卡（像 Apple 錢包：每個帳戶一張，疊起來只露出上緣的名稱與餘額，
 * 點哪張就把那張整張攤開）→ 負債。手機只拿來看，流水、同步來源與還款紀錄在桌機；
 * 同步帳戶、換匯在頁首的 ⋯，編輯帳戶在攤開那張卡的右上角。
 */
export default function MobileAccounts(props: Props & Pick<LiabilityScreenProps, 'repayments' | 'reloadSnapshot' | 'onError'>) {
  const { snap, canEdit, open, cashId, onSelect } = props;
  const { sources } = useSyncSources(props);
  if (!snap) return <FundsWait label="可動用現金" figures={['現金', '負債']} className="mx-acct" />;

  const { cashTwd, liabilities } = snap.totals;
  const selected = pickAccount(snap, cashId);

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
        <Wallet
          snap={snap}
          selectedId={selected.id}
          onSelect={onSelect}
          sources={sources}
          onEdit={canEdit ? (row) => open({ kind: 'cash', row }) : undefined}
        />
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

/* ---------- 錢包：一疊卡 ---------- */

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

function Wallet({ snap, selectedId, onSelect, sources, onEdit }: {
  snap: Snapshot;
  selectedId: string;
  onSelect: (cashId: string) => void;
  sources: readonly SyncSourceRow[];
  /** 省略 = 唯讀，攤開的卡上不放編輯鈕 */
  onEdit?: (row: CashRow) => void;
}) {
  const { cash } = snap;
  // 負餘額會讓其他帳戶的佔比合計大於 100%，一顆就不再是 4%：圓點不畫、佔比也不寫
  const whole = snap.totals.cashTwd > 0 && cash.every((c) => c.twdValue >= 0);
  const colors = accountColors(cash);
  const fallbackRate = snap.fx.source === 'fallback';
  const foreign = cash.some((c) => c.currency !== 'TWD');

  /** 點比例條：看離哪一組圓點的中心最近（以組寬為單位，只有一顆的組至少算 24px 寬） */
  const onPickTick = (e: MouseEvent<HTMLDivElement>) => {
    let best = { id: selectedId, d: Infinity };
    e.currentTarget.querySelectorAll<HTMLElement>('[data-seg]').forEach((el) => {
      const b = el.getBoundingClientRect();
      const d = Math.abs(e.clientX - (b.left + b.width / 2)) / Math.max(b.width, MIN_HIT);
      if (d < best.d) best = { id: el.dataset.seg!, d };
    });
    if (best.id !== selectedId) onSelect(best.id);
  };

  return (
    <Section title="帳戶" meta={`${cash.length} 個`} className="mx-purse">
      {whole && (
        // 鍵盤與報讀器走底下的卡片；這裡是手指的捷徑
        <div className="mx-purse-bar" onClick={onPickTick}>
          <TickBar
            parts={cash.map((c) => ({ key: c.id, label: accountTitle(c), value: c.twdValue, color: `var(--k${colors.get(c.id)})` }))}
            label={`各帳戶佔現金：${cash.map((c) => `${accountTitle(c)} ${ratioPct(cashShare(snap, c))}`).join('、')}`}
            active={selectedId}
          />
        </div>
      )}
      {/* 卡片照帳戶順序往下疊，後一張蓋住前一張的下半截；選中的那張撐開到整張，後面的往下讓 */}
      <ul className="mx-purse-cards" aria-label="帳戶">
        {cash.map((c, i) => (
          <li key={c.id} className={cx(c.id === selectedId && 'is-open', i === cash.length - 1 && 'is-last')} style={{ '--i': i } as CSSProperties}>
            <BankCard
              row={c}
              on={c.id === selectedId}
              color={`var(--k${colors.get(c.id)})`}
              share={whole ? ratioPct(cashShare(snap, c)) : null}
              source={sourceLine(snap, c, sources)}
              fallbackRate={fallbackRate}
              onClick={() => { if (c.id !== selectedId) onSelect(c.id); }}
            />
            {onEdit && c.id === selectedId && (
              <button type="button" className="mx-bank-edit" title="編輯帳戶" aria-label={`編輯帳戶：${accountTitle(c)}`} onClick={() => onEdit(c)}>
                <Icon name="edit" />
              </button>
            )}
          </li>
        ))}
      </ul>
      {foreign && fallbackRate && <p className="mx-purse-note">＊匯率為離線備援值，僅供參考</p>}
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

function BankCard({ row, on, color, share, source, fallbackRate, onClick }: {
  row: CashRow;
  on: boolean;
  color: string;
  /** null = 算不出佔比（有負餘額），不寫 */
  share: string | null;
  source: { text: string; warn?: boolean } | null;
  fallbackRate: boolean;
  onClick: () => void;
}) {
  const id = useId();
  const amount = <Masked>{moneyParts(inCurrency(row, row.amount))}</Masked>;
  return (
    <button
      type="button"
      className="mx-bank"
      style={{ '--f': color } as CSSProperties}
      aria-pressed={on}
      aria-label={accountTitle(row)}
      aria-describedby={`${id}a ${id}b`}
      onClick={onClick}
    >
      <span className="mx-bank-top">
        <span className="who">
          <span className="t">{row.institution}</span>
          {row.note && <span className="memo">{row.note}</span>}
        </span>
        {/* 疊著的時候只看得到上緣：餘額跟名稱同一行 */}
        <span className="peek" aria-hidden="true">{amount}</span>
      </span>
      <span className="mx-bank-amt" id={`${id}a`}>
        <span className="amt">{amount}</span>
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
