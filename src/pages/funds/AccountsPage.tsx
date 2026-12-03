import { useState } from 'react';
import AnimatedNumber from '../../components/AnimatedNumber';
import IconButton from '../../components/IconButton';
import MoreMenu from '../../components/wb/MoreMenu';
import Segmented from '../../components/wb/Segmented';
import { MonthStepper } from '../../components/wb/Stepper';
import WbHero from '../../components/wb/WbHero';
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
import { accountsMenu, canCashSync, deleteTransfer } from '../pageActions';
import { timeAgo } from '../../format';
import type { PageProps } from '../types';
import { PencilGlyph, PlusGlyph, RefreshGlyph } from '../../navIcons';

interface Props extends PageProps, AccountLedgerProps {
  /** 第二層側欄選中的帳戶（App 管，側欄與這頁共用） */
  cashId: string | null;
}

/**
 * 資金 › 帳戶。hero 是側欄選中的那個帳戶；下面的「近期流水」是這個帳戶
 * **這個月**的現金異動（連動現金的交易、股利、還款、換匯轉帳），可以往前翻到
 * 這個帳戶最早有紀錄的月（不是今年的月份會帶年份，免得去年 9 月看起來像本月）。
 * 支出流水帳不動現金、沒有帳戶欄位，不在這裡 —— 在收支 › 流水。
 *
 * 四本帳任一本還沒有資料（讀取中或讀取失敗），本月變動、筆數與支出合計都是
 * 「—」，也不說「沒有紀錄」—— 少了一本的數字是錯的，而且錯得看不出來。
 */
export default function AccountsPage(props: Props) {
  const { snap, canEdit, open, cashId, fx } = props;
  const [filter, setFilter] = useState<FlowFilter>('all');
  const flow = useAccountFlow(cashId, snap, props);
  const [month, setMonth] = useState<string | null>(null);

  if (!snap) return null;
  const { account, events, ready } = flow;

  if (!account) {
    return (
      <div className="wb-page">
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
  const fallbackRate = !isTwd && snap.fx.source === 'fallback';
  // 這列綁了外部來源（永豐交割戶…）：小標寫出來源與上次同步時間
  const link = snap.cashLinks?.[account.id];

  return (
    <div className="wb-page">
      <WbHero
        maskValue
        eyebrow={
          <>
            {accountTitle(account)}
            {!isTwd && ` · ${account.currency}`}
            {link && ` · ${link.label}${link.lastSyncedAt ? `，${timeAgo(link.lastSyncedAt)}同步` : ''}`}
          </>
        }
        value={isTwd ? <AnimatedNumber key={account.id} value={account.amount} /> : `${account.currency} ${money2(account.amount)}`}
        valueTitle={isTwd ? undefined : `約台幣 ${twdMoney(account.twdValue)}`}
        kpis={[
          {
            key: 'chg',
            value: ready ? signedIn(account, thisMonth.net) : '—',
            caption: '本月變動',
            title: '這個月連動這個帳戶的記帳淨額（交易、股利、還款、換匯轉帳）；手動調整餘額不計入',
          },
          { key: 'share', value: ratioPct(cashShare(snap, account)), caption: '佔現金' },
        ]}
        note={
          fallbackRate ? (
            <>
              匯率為離線備援值，台幣換算約 <span className="num">{twdMoney(account.twdValue)}</span> 僅供參考。
            </>
          ) : undefined
        }
        actions={
          <>
            <MoreMenu items={accountsMenu(props, account)} />
            {canCashSync(props) && (
              <button type="button" className="pill" onClick={() => open({ kind: 'cashSync' })}>
                <RefreshGlyph />
                <span>同步帳戶</span>
              </button>
            )}
            {canEdit && snap.cash.length >= 2 && (
              <button type="button" className="pill" onClick={() => open({ kind: 'fx' })}>
                <span>換匯／轉帳</span>
              </button>
            )}
            {canEdit && (
              <button type="button" className="pill" onClick={() => open({ kind: 'cash', row: account })}>
                <PencilGlyph />
                <span>編輯帳戶</span>
              </button>
            )}
            {canEdit && (
              <button
                type="button"
                className="pill primary"
                onClick={() => open({ kind: 'record', tab: 'trade', preset: isTwd ? { cashId: account.id } : undefined })}
              >
                <PlusGlyph strokeWidth={2.1} />
                <span>記一筆</span>
              </button>
            )}
          </>
        }
      />

      <section className="wb-card af" aria-label="近期流水">
        <div className="wb-card-head">
          <h2 className="wb-card-title">近期流水</h2>
          <Segmented options={FLOW_FILTERS} value={filter} onChange={setFilter} label="篩選收支" />
          <MonthStepper
            className="wb-card-meta"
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
        <div className="af-table" role="table" aria-label="近期流水">
          <div className="af-head" role="row">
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
          <div className="af-body" role="rowgroup">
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
              <div className="af-row" key={e.key} role="row">
                <span role="cell" className="d">
                  {mmdd(e.date)}
                </span>
                <span role="cell" className="t" title={e.title}>
                  {e.title}
                </span>
                <span role="cell">
                  <span className="chip">{e.category}</span>
                </span>
                <span role="cell" className="acc">
                  {e.counterparty || '—'}
                </span>
                <span role="cell" className={`amt${e.amount > 0 ? ' in' : ''}`}>
                  {signedIn(account, e.amount)}
                </span>
                <span role="cell" className="af-bar">
                  <span
                    className={`fill${e.amount > 0 ? ' in' : ''}`}
                    style={{ width: `${Math.min(100, (Math.abs(e.amount) / maxAbs) * 100).toFixed(1)}%` }}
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
                    <span role="cell" className="visually-hidden" />
                  ))}
              </div>
            ))}
          </div>
        </div>

        <div className="wb-card-foot">
          <span className="k">{label(shown)}支出合計</span>
          <span className="v">{ready ? signedIn(account, summary.outflow) : '—'}</span>
        </div>
      </section>
    </div>
  );
}
