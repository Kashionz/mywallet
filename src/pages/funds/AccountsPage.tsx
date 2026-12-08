import { useState } from 'react';
import AnimatedNumber from '../../components/AnimatedNumber';
import IconButton from '../../components/IconButton';
import { Masked } from '../../components/TotalsPrivacy';
import MoreMenu, { type MoreItem } from '../../components/wb/MoreMenu';
import PageSummary from '../../components/wb/PageSummary';
import Segmented from '../../components/wb/Segmented';
import { MonthStepper } from '../../components/wb/Stepper';
import LedgerNotices from '../../components/wb/LedgerNotices';
import { EmptyRow, ToolsHead } from '../../components/wb/Table';
import { twdMoney, money2, ratioPct } from '../../format';
import { pendingText } from '../../hooks/ledgerStatus';
import { useAccountFlow, type AccountLedgerProps } from '../../hooks/useAccountFlow';
import {
  FLOW_FILTERS,
  accountTitle,
  cashShare,
  filterEvents,
  monthShare,
  monthSummary,
  signedIn,
  type FlowFilter,
} from '../../selectors/accounts';
import { monthBounds, monthLabel } from '../../selectors/cashflow';
import { mmdd } from '../../selectors/dates';
import { canCashSync, deleteAccount, deleteTransfer } from '../pageActions';
import type { PageProps } from '../types';
import { PencilGlyph, PlusGlyph, RefreshGlyph } from '../../navIcons';
import { AccountList, StatusDot, SyncSources, useSyncSources } from './AccountParts';
import { accountSync, syncAgo } from './syncSources';
import { fillStyle } from '../../components/wb/barFill';

interface Props extends PageProps, AccountLedgerProps {
  /** 選中的帳戶（App 管：從別頁點帳戶進來時也停在那一個） */
  cashId: string | null;
  onCashId: (cashId: string) => void;
  notify?: (text: string) => void;
}

/**
 * 帳戶 › 帳戶與同步（桌機）。清單＋明細：
 *
 * - 摘要列：現金總額（台幣換算）、帳戶數、外幣部位、最近一次同步；主動作「同步帳戶」。
 * - 左欄：帳戶清單（餘額、幣別、台幣換算、同步來源與上次同步），下面是同步來源的狀態與
 *   重新登入／驗證碼的入口。
 * - 右欄：選中帳戶的餘額、本月變動、佔現金，與**這個月**的現金異動（連動現金的交易、股利、
 *   還款、換匯轉帳），可以往前翻到這個帳戶最早有紀錄的月。支出流水帳不動現金，不在這裡。
 *
 * 四本帳任一本還沒有資料（讀取中或讀取失敗），本月變動、筆數與支出合計都是「—」，
 * 也不說「沒有紀錄」—— 少了一本的數字是錯的，而且錯得看不出來。
 */
export default function AccountsPage(props: Props) {
  const { snap, canEdit, open, cashId, onCashId } = props;
  const [filter, setFilter] = useState<FlowFilter>('all');
  const flow = useAccountFlow(cashId, snap, props);
  const [month, setMonth] = useState<string | null>(null);
  const { sources, tdcc, setTdcc } = useSyncSources(props);

  if (!snap) return null;
  const { account, events, ready } = flow;
  const canSync = canCashSync(props);

  if (!account) {
    return (
      <div className="fd-page">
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
    );
  }

  const foreignTwd = snap.cash.filter((c) => c.currency !== 'TWD').reduce((a, c) => a + c.twdValue, 0);
  const lastSync = Math.max(0, ...Object.values(snap.cashLinks ?? {}).map((l) => l.lastSyncedAt ?? 0));
  const fallbackRate = foreignTwd > 0 && snap.fx.source === 'fallback';

  // 摘要列：同步帳戶是主動作（能同步時），其餘收進 ⋯
  const pageMenu: MoreItem[] = canEdit
    ? [
        ...(canSync ? [{ key: 'add', label: '新增帳戶', onSelect: () => open({ kind: 'cash', row: null }) }] : []),
        ...(snap.cash.length >= 2 ? [{ key: 'fx', label: '換匯／轉帳', onSelect: () => open({ kind: 'fx' }) }] : []),
      ]
    : [];

  return (
    <div className="fd-page">
      <PageSummary
        label="現金總額"
        maskValue
        value={<AnimatedNumber value={snap.totals.cashTwd} />}
        valueTitle="所有現金帳戶換成台幣的合計（外幣用快照時的匯率）"
        stats={[
          { key: 'n', caption: '帳戶', value: `${snap.cash.length} 個` },
          ...(foreignTwd > 0
            ? [{ key: 'fx', caption: '外幣約', value: <Masked>{twdMoney(foreignTwd)}</Masked>, title: '外幣帳戶的台幣換算合計' }]
            : []),
          ...(canSync
            ? [{ key: 'sync', caption: '最近同步', value: lastSync > 0 ? syncAgo(lastSync) : '尚未同步' }]
            : []),
        ]}
        note={fallbackRate ? '匯率為離線備援值，外幣的台幣換算僅供參考。' : undefined}
        actions={
          <>
            <MoreMenu items={pageMenu} />
            {canSync ? (
              <button type="button" className="pill primary" onClick={() => open({ kind: 'cashSync' })}>
                <RefreshGlyph />
                <span>同步帳戶</span>
              </button>
            ) : (
              canEdit && (
                <button type="button" className="pill primary" onClick={() => open({ kind: 'cash', row: null })}>
                  <PlusGlyph strokeWidth={2.1} />
                  <span>新增帳戶</span>
                </button>
              )
            )}
          </>
        }
      />

      <div className="fd-split">
        <div className="fd-side">
          <section className="fd-sec" aria-labelledby="fd-accts-title">
            <div className="fd-sec-head">
              <h2 className="fd-sec-title" id="fd-accts-title">
                帳戶<span className="fd-count">{snap.cash.length}</span>
              </h2>
            </div>
            <AccountList snap={snap} selectedId={account.id} onSelect={onCashId} sources={sources} />
          </section>

          {canSync && (
            <section className="fd-sec" aria-labelledby="fd-srcs-title">
              <div className="fd-sec-head">
                <h2 className="fd-sec-title" id="fd-srcs-title">
                  同步來源
                </h2>
              </div>
              <SyncSources ctx={props} sources={sources} tdcc={tdcc} onTdcc={setTdcc} notify={props.notify} />
            </section>
          )}
        </div>

        <AccountDetail
          key={account.id}
          {...props}
          account={account}
          events={events}
          ready={ready}
          flow={flow}
          filter={filter}
          setFilter={setFilter}
          month={month}
          setMonth={setMonth}
          sources={sources}
        />
      </div>
    </div>
  );
}

type Flow = ReturnType<typeof useAccountFlow>;

function AccountDetail(
  props: Props & {
    account: NonNullable<Flow['account']>;
    events: Flow['events'];
    ready: boolean;
    flow: Flow;
    filter: FlowFilter;
    setFilter: (f: FlowFilter) => void;
    month: string | null;
    setMonth: (m: string | null) => void;
    sources: ReturnType<typeof useSyncSources>['sources'];
  },
) {
  const { snap, canEdit, open, fx, account, events, ready, flow, filter, setFilter, month, setMonth, sources } = props;
  if (!snap) return null;
  const bounds = monthBounds(events, flow.month);
  // 換了帳戶（範圍變了）或還在讀：選的月不在範圍內就先看本月，選擇本身留著
  const shown = month && month >= bounds.min && month <= bounds.max ? month : flow.month;
  const label = (ym: string) => monthLabel(ym, flow.month);
  const inMonth = events.filter((e) => e.date.startsWith(shown));
  const summary = monthSummary(events, shown);
  const thisMonth = monthSummary(events, flow.month);
  const rows = filterEvents(inMonth, filter);
  const maxAbs = Math.max(1, ...rows.map((e) => Math.abs(e.amount)));
  // 表格欄數：6 欄 ＋ 能改資料時列尾的轉帳工具（空白列的 colspan 用）
  const cols = canEdit ? 7 : 6;
  const isTwd = account.currency === 'TWD';
  const sync = accountSync(snap, account, sources);

  return (
    <section className="fd-detail" aria-labelledby="fd-detail-title">
      <div className="fd-detail-head">
        <div className="fd-detail-name">
          <h2 className="fd-detail-title" id="fd-detail-title">
            {accountTitle(account)}
          </h2>
          <span className="fd-detail-meta">
            {account.currency}
            {' · '}
            {sync ? (
              <span className="src">
                {/* 正常就不點燈（綠燈只是雜訊），有狀況才亮 */}{sync.tone !== 'ok' && <StatusDot tone={sync.tone} />}
                同步自 {sync.label} · {syncAgo(sync.lastSyncedAt)}
              </span>
            ) : (
              '手動'
            )}
          </span>
        </div>
        {canEdit && (
          <div className="fd-detail-actions">
            <MoreMenu
              items={[{ key: 'del', label: '刪除這個帳戶', danger: true, onSelect: () => deleteAccount(props, account) }]}
            />
            <button type="button" className="pill" onClick={() => open({ kind: 'cash', row: account })}>
              <PencilGlyph />
              <span>編輯帳戶</span>
            </button>
            <button
              type="button"
              className="pill"
              onClick={() => open({ kind: 'record', tab: 'trade', preset: isTwd ? { cashId: account.id } : undefined })}
            >
              <PlusGlyph strokeWidth={2.1} />
              <span>記一筆</span>
            </button>
          </div>
        )}
      </div>

      <dl className="fd-figs">
        <div className="fd-fig main">
          <dt>餘額</dt>
          <dd className="num" title={isTwd ? undefined : `約台幣 ${twdMoney(account.twdValue)}`}>
            <Masked>{isTwd ? twdMoney(account.amount) : `${account.currency} ${money2(account.amount)}`}</Masked>
          </dd>
        </div>
        {!isTwd && (
          <div className="fd-fig">
            <dt>台幣約</dt>
            <dd className="num">
              <Masked>{twdMoney(account.twdValue)}</Masked>
            </dd>
          </div>
        )}
        <div
          className="fd-fig"
          title="這個月連動這個帳戶的記帳淨額（交易、股利、還款、換匯轉帳）；手動調整餘額不計入"
        >
          <dt>本月變動</dt>
          <dd className="num">{ready ? signedIn(account, thisMonth.net) : '—'}</dd>
        </div>
        <div className="fd-fig">
          <dt>佔現金</dt>
          <dd className="num">{ratioPct(cashShare(snap, account))}</dd>
        </div>
      </dl>

      <div className="fd-sec-head fd-flow-head">
        <h3 className="fd-sec-title">近期流水</h3>
        <Segmented options={FLOW_FILTERS} value={filter} onChange={setFilter} label="篩選收支" />
        <MonthStepper
          className="fd-flow-month"
          month={shown}
          min={bounds.min}
          max={bounds.max}
          onChange={(m) => setMonth(m === flow.month ? null : m)}
        >
          {label(shown)} · {ready ? summary.count : '—'} 筆
        </MonthStepper>
      </div>

      {fx.notice && (
        <div className="wb-inline-notice" role="status">
          {fx.notice}
        </div>
      )}
      <LedgerNotices books={flow.named} errorsOnly />

      {/* ARIA 表格（跟其他工作台表格同一套，見 wb/Table.tsx）：每一列的格數跟表頭一樣，
          能改資料時列尾的轉帳工具也是一格（沒有工具的列放一個空格） */}
      <div className={`fd-table fd-flow${canEdit ? ' has-tools' : ''}`} role="table" aria-label="近期流水">
        <div className="fd-thead" role="row">
          <span role="columnheader">日期</span>
          <span role="columnheader">項目</span>
          <span role="columnheader">分類</span>
          <span role="columnheader">對象</span>
          <span role="columnheader" className="r">
            金額
          </span>
          <span role="columnheader">佔本月</span>
          {canEdit && <ToolsHead />}
        </div>
        <div role="rowgroup">
          {rows.length === 0 && (
            <EmptyRow cols={cols}>
              {!ready
                ? pendingText(flow.books)
                : filter === 'all'
                  ? `${label(shown)}沒有連動這個帳戶的紀錄。交易、股利、還款、換匯轉帳有指定這個帳戶時會列在這裡。`
                  : '沒有符合的紀錄。'}
            </EmptyRow>
          )}
          {rows.map((e) => (
            <div className="fd-tr" key={e.key} role="row">
              <span role="cell" className="d">
                {mmdd(e.date)}
              </span>
              <span role="cell" className="t" title={e.title}>
                {e.title}
              </span>
              <span role="cell" className="cat">
                {e.category}
              </span>
              <span role="cell" className="acc">
                {e.counterparty || '—'}
              </span>
              <span role="cell" className={`amt${e.amount > 0 ? ' in' : ''}`}>
                {signedIn(account, e.amount)}
              </span>
              <span role="cell" className="fd-share">
                <span
                  className={`fill fx-fill${e.amount > 0 ? ' in' : ''}`}
                  style={fillStyle((Math.abs(e.amount) / maxAbs) * 100)}
                />
                <span className="visually-hidden">{ratioPct(monthShare(e.amount, summary))}</span>
              </span>
              {canEdit &&
                (e.transfer ? (
                  <span role="cell" className="row-tools">
                    <IconButton label="編輯轉帳" icon="edit" onClick={() => open({ kind: 'fx', row: e.transfer })} />
                    <IconButton
                      className="danger"
                      label="刪除轉帳"
                      icon="trash"
                      onClick={() => deleteTransfer(props, fx, e.transfer!)}
                    />
                  </span>
                ) : (
                  <span role="cell" className="row-tools" />
                ))}
            </div>
          ))}
        </div>
      </div>

      <div className="fd-foot">
        <span className="k">{label(shown)}支出合計</span>
        <span className="v num">{ready ? signedIn(account, summary.outflow) : '—'}</span>
      </div>
    </section>
  );
}
