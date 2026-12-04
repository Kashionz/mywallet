import IconButton from '../../components/IconButton';
import LedgerNotices from '../../components/wb/LedgerNotices';
import { twdMoney } from '../../format';
import { pendingText } from '../../hooks/ledgerStatus';
import { useAccountFlow, type AccountLedgerProps } from '../../hooks/useAccountFlow';
import { accountTitle, monthSummary, signedIn } from '../../selectors/accounts';
import { monthLabel } from '../../selectors/cashflow';
import { mmdd } from '../../selectors/dates';
import { canCashSync, deleteTransfer } from '../pageActions';
import type { PageProps } from '../types';
import { PlusGlyph } from '../../navIcons';
import { AccountList, StatusDot, SyncSources, useSyncSources } from '../funds/AccountParts';
import { accountSync, syncAgo } from '../funds/syncSources';

interface Props extends PageProps, AccountLedgerProps {
  cashId: string | null;
  onSelect: (cashId: string) => void;
  notify?: (text: string) => void;
}

/**
 * 手機 帳戶 › 帳戶與同步：跟桌機同一個順序，單欄 ——
 * 帳戶清單（點選切換）→ 選中帳戶**本月**的現金異動 → 同步來源。
 * 「同步帳戶」「新增帳戶」「換匯／轉帳」在頁首右上的 ⋯（見 routes 的 fundsMenu）。
 *
 * 四本帳任一本還沒有資料（讀取中或讀取失敗），本月變動與筆數都是「—」，
 * 讀取失敗要在流水裡講出來 —— 不能讓少了一本的數字安靜地顯示。
 */
export default function MobileAccounts(props: Props) {
  const { snap, canEdit, open, cashId, onSelect, fx } = props;
  const flow = useAccountFlow(cashId, snap, props);
  const { sources, tdcc, setTdcc } = useSyncSources(props);
  if (!snap) return null;

  if (snap.cash.length === 0) {
    return (
      <div className="fd-m">
        <div className="fd-m-panel">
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
  const inMonth = flow.events.filter((e) => e.date.startsWith(flow.month));
  const net = monthSummary(flow.events, flow.month).net;
  const sync = selected ? accountSync(snap, selected, sources) : null;

  return (
    <div className="fd-m">
      <section className="fd-m-sec" aria-labelledby="fd-m-accts">
        <div className="fd-m-head">
          <h2 className="fd-m-title" id="fd-m-accts">
            帳戶
          </h2>
          <span className="fd-m-meta num">{snap.cash.length} 個</span>
        </div>
        <div className="fd-m-panel">
          <AccountList snap={snap} selectedId={selected?.id ?? null} onSelect={onSelect} sources={sources} />
        </div>
      </section>

      {selected && (
        <section className="fd-m-sec" aria-label={`${accountTitle(selected)} 近期流水`}>
          <div className="fd-m-head">
            <h2 className="fd-m-title">近期流水</h2>
            <span className="fd-m-meta num">
              {monthLabel(flow.month)} · {flow.ready ? inMonth.length : '—'} 筆
            </span>
          </div>
          <div className="fd-m-panel">
            <div className="fd-m-acct-head">
              <span className="r1">
                <span className="t">{accountTitle(selected)}</span>
                {canEdit && (
                  <button type="button" className="m-link" onClick={() => open({ kind: 'cash', row: selected })}>
                    編輯帳戶
                  </button>
                )}
              </span>
              <span className="r2">
                <span>
                  本月變動 <span className="num">{flow.ready ? signedIn(selected, net) : '—'}</span>
                </span>
                {sync ? (
                  <span className="src">
                    {/* 正常就不點燈（綠燈只是雜訊），有狀況才亮 */}{sync.tone !== 'ok' && <StatusDot tone={sync.tone} />}
                    {sync.label} · {syncAgo(sync.lastSyncedAt)}
                  </span>
                ) : (
                  <span>手動</span>
                )}
              </span>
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
              <div key={e.key} className={`fd-m-row${canEdit && e.transfer ? ' with-tools' : ''}`}>
                <span className="d num">{mmdd(e.date)}</span>
                <span className="who">
                  <span className="t">{e.title}</span>
                  <span className="s">
                    {e.category}
                    {e.counterparty ? ` · ${e.counterparty}` : ''}
                  </span>
                </span>
                {/* 工具是自己一格，不進金額那一格 —— 疊在金額底下會把數字頂到列的上緣 */}
                {canEdit && e.transfer && (
                  <span className="tools">
                    <IconButton label="編輯轉帳" icon="edit" onClick={() => open({ kind: 'fx', row: e.transfer })} />
                    <IconButton
                      className="danger"
                      label="刪除轉帳"
                      icon="trash"
                      onClick={() => deleteTransfer(props, fx, e.transfer!)}
                    />
                  </span>
                )}
                <span className={`amt num${e.amount > 0 ? ' in' : ''}`}>{signedIn(selected, e.amount)}</span>
              </div>
            ))}
            {selected.currency !== 'TWD' && (
              <div className="fd-m-foot">
                <span>金額單位 {selected.currency}</span>
                <span className="v">約台幣 {twdMoney(selected.twdValue)}</span>
              </div>
            )}
          </div>
        </section>
      )}

      {canCashSync(props) && (
        <section className="fd-m-sec" aria-labelledby="fd-m-srcs">
          <div className="fd-m-head">
            <h2 className="fd-m-title" id="fd-m-srcs">
              同步來源
            </h2>
          </div>
          <div className="fd-m-panel">
            <SyncSources ctx={props} sources={sources} tdcc={tdcc} onTdcc={setTdcc} notify={props.notify} />
          </div>
        </section>
      )}
    </div>
  );
}
