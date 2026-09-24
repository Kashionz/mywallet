import IconButton from '../../components/IconButton';
import LedgerNotices from '../../components/wb/LedgerNotices';
import { useBrokerLabel } from '../../brokers';
import { money, ratioPct } from '../../format';
import { pendingText } from '../../hooks/ledgerStatus';
import { useAccountFlow, type AccountLedgerProps } from '../../hooks/useAccountFlow';
import {
  accountEvents,
  accountTitle,
  cashShare,
  inCurrency,
  monthSummary,
  signedIn,
} from '../../selectors/accounts';
import { monthLabel } from '../../selectors/cashflow';
import { mmdd } from '../../selectors/dates';
import type { CashRow } from '../../types';
import { deleteTransfer } from '../pageActions';
import type { PageProps } from '../types';
import { PlusGlyph } from '../../navIcons';

interface Props extends PageProps, AccountLedgerProps {
  cashId: string | null;
  onSelect: (cashId: string) => void;
}

/** 外幣帳戶一律把幣別寫出來，不然 1,000.00 會被當成台幣 */
const withCode = (c: CashRow, text: string) => (c.currency === 'TWD' ? text : `${c.currency} ${text}`);

/**
 * 手機 資金 › 帳戶：帳戶卡（點選切換）＋ 選中帳戶**本月**的現金異動（跟卡片右下的
 * 本月變動、桌機的近期流水同一個範圍）。
 *
 * 四本帳任一本還沒有資料（讀取中或讀取失敗），每張卡的本月變動都是「—」，
 * 讀取失敗要在流水卡裡講出來 —— 不能讓少了一本的數字安靜地顯示。
 */
export default function MobileAccounts(props: Props) {
  const { snap, canEdit, open, cashId, onSelect, fx } = props;
  const flow = useAccountFlow(cashId, snap, props);
  const brokerLabel = useBrokerLabel();
  if (!snap) return null;

  if (snap.cash.length === 0) {
    return (
      <div className="m-stack">
        <div className="m-card">
          <div className="wb-empty">
            還沒有現金帳戶。
            {canEdit && (
              <button type="button" className="pill primary" onClick={() => open({ kind: 'cash', row: null })}>
                <PlusGlyph strokeWidth={2.1} />
                <span>新增帳戶</span>
              </button>
            )}
          </div>
        </div>
      </div>
    );
  }

  const selected = flow.account;
  const ledgers = {
    trades: props.trades.data,
    dividends: props.dividends.data,
    repayments: props.repayments.data,
    fxTransfers: props.fx.data,
  };
  const fallbackRate = snap.fx.source === 'fallback';
  const inMonth = flow.events.filter((e) => e.date.startsWith(flow.month));

  return (
    <div className="m-stack">
      {snap.cash.map((c) => {
        const on = c.id === selected?.id;
        // 每張卡右下角的本月變動（跟桌機 hero 同一個定義）
        const net = monthSummary(accountEvents(c.id, ledgers, brokerLabel), flow.month).net;
        return (
          <button key={c.id} type="button" className="m-acct" aria-pressed={on} onClick={() => onSelect(c.id)}>
            <span className="m-acct-ind" aria-hidden="true" />
            <span className="who">
              <span className="n">{c.institution}</span>
              <span className="s">
                {c.note || c.currency} · 佔現金 <span className="num">{ratioPct(cashShare(snap, c))}</span>
                {c.currency !== 'TWD' && fallbackRate && ' · 備援匯率'}
                {snap.cashLinks?.[c.id] && ` · ${snap.cashLinks[c.id].label}`}
              </span>
            </span>
            <span className="amt">
              <span className="v">{withCode(c, inCurrency(c, c.amount))}</span>
              <span className="c">{flow.ready ? signedIn(c, net) : '—'}</span>
            </span>
          </button>
        );
      })}

      {selected && (
        <section className="m-card mf" aria-label={`${accountTitle(selected)} 近期流水`}>
          <div className="m-card-title">
            <span className="t">{accountTitle(selected)}</span>
            <span className="m-card-meta num">
              {monthLabel(flow.month)} · {flow.ready ? inMonth.length : '—'} 筆
            </span>
            {canEdit && (
              <button type="button" className="m-link" onClick={() => open({ kind: 'cash', row: selected })}>
                調整餘額
              </button>
            )}
          </div>
          {fx.notice && (
            <div className="wb-inline-notice" role="status">
              {fx.notice}
            </div>
          )}
          <LedgerNotices books={flow.named} errorsOnly />
          {inMonth.length === 0 && (
            <div className="wb-empty">
              {flow.ready ? `${monthLabel(flow.month)}沒有連動這個帳戶的紀錄。` : pendingText(flow.books)}
            </div>
          )}
          {inMonth.map((e) => (
            <div key={e.key} className="mf-row">
              <span className="d">{mmdd(e.date)}</span>
              <span className="who">
                <span className="t">{e.title}</span>
                <span className="s">
                  {e.category}
                  {e.counterparty ? ` · ${e.counterparty}` : ''}
                </span>
              </span>
              {/* 工具是自己一格，不進金額那一格 —— 疊在金額底下會把數字頂到列的
                  上緣，同一欄的數字就只有這一列往上跑 17px，讀起來像是上一列的 */}
              {canEdit && e.transfer && (
                <span className="mf-tools">
                  <IconButton label="編輯轉帳" icon="edit" onClick={() => open({ kind: 'fx', row: e.transfer })} />
                  <IconButton
                    className="danger"
                    label="刪除轉帳"
                    icon="trash"
                    onClick={() => deleteTransfer(props, fx, e.transfer!)}
                  />
                </span>
              )}
              <span className={`amt${e.amount > 0 ? ' in' : ''}`}>{signedIn(selected, e.amount)}</span>
            </div>
          ))}
          {selected.currency !== 'TWD' && (
            <div className="m-card-foot">
              <span className="hint">金額單位 {selected.currency}</span>
              <span className="v">約台幣 {money(selected.twdValue)}</span>
            </div>
          )}
        </section>
      )}
    </div>
  );
}
