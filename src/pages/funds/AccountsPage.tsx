import { useState } from 'react';
import AnimatedNumber from '../../components/AnimatedNumber';
import IconButton from '../../components/IconButton';
import MoreMenu from '../../components/wb/MoreMenu';
import Segmented from '../../components/wb/Segmented';
import { MonthStepper } from '../../components/wb/Stepper';
import WbHero from '../../components/wb/WbHero';
import { money, money2, ratioPct } from '../../format';
import { pendingText } from '../../hooks/ledgerStatus';
import { useAccountFlow, type AccountLedgerProps } from '../../hooks/useAccountFlow';
import {
  FLOW_FILTERS,
  accountTitle,
  cashShare,
  filterEvents,
  monthSummary,
  signedIn,
  type FlowFilter,
} from '../../selectors/accounts';
import { monthBounds, monthLabel } from '../../selectors/cashflow';
import { mmdd } from '../../selectors/dates';
import { accountsMenu, deleteTransfer } from '../pageActions';
import type { PageProps } from '../types';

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
              新增帳戶
            </button>
          )}
        </div>
      </div>
    );
  }

  const bounds = monthBounds(events, flow.month);
  // 換了帳戶（範圍變了）或還在讀：選的月不在範圍內就先看本月，選擇本身留著
  const shown = month && month >= bounds.min && month <= bounds.max ? month : flow.month;
  const label = (ym: string) => monthLabel(ym, ym.slice(0, 4) !== flow.month.slice(0, 4));
  const inMonth = events.filter((e) => e.date.startsWith(shown));
  const summary = monthSummary(events, shown);
  const thisMonth = monthSummary(events, flow.month);
  const rows = filterEvents(inMonth, filter);
  const maxAbs = Math.max(1, ...rows.map((e) => Math.abs(e.amount)));
  const isTwd = account.currency === 'TWD';
  const fallbackRate = !isTwd && snap.fx.source === 'fallback';

  return (
    <div className="wb-page">
      <WbHero
        eyebrow={
          <>
            {accountTitle(account)}
            {!isTwd && ` · ${account.currency}`}
          </>
        }
        value={isTwd ? <AnimatedNumber value={account.amount} /> : money2(account.amount)}
        valueTitle={isTwd ? undefined : `約台幣 ${money(account.twdValue)}`}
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
              匯率為離線備援值，台幣換算約 <span className="num">{money(account.twdValue)}</span> 僅供參考。
            </>
          ) : undefined
        }
        actions={
          <>
            <MoreMenu items={accountsMenu(props, account)} />
            {canEdit && (
              <button type="button" className="pill" onClick={() => open({ kind: 'cash', row: account })}>
                調整餘額
              </button>
            )}
            {canEdit && (
              <button
                type="button"
                className="pill primary"
                onClick={() => open({ kind: 'record', tab: 'trade', preset: isTwd ? { cashId: account.id } : undefined })}
              >
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" aria-hidden="true">
                  <path d="M12 5.5v13M5.5 12h13" />
                </svg>
                <span>記一筆</span>
              </button>
            )}
          </>
        }
      />

      <section className="wb-card af" aria-label="近期流水">
        <div className="wb-card-head">
          <span className="wb-card-title">近期流水</span>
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

        {fx.notice && <div className="wb-inline-notice">{fx.notice}</div>}
        {flow.error && <div className="wb-inline-notice err">{flow.error}</div>}

        <div className="af-head">
          <span>日期</span>
          <span>項目</span>
          <span>分類</span>
          <span>對象</span>
          <span className="r">金額</span>
          <span>佔本月</span>
        </div>
        <div className="af-body">
          {rows.length === 0 && (
            <div className="wb-empty">
              {!ready
                ? pendingText(flow.books)
                : filter === 'all'
                  ? `${label(shown)}沒有連動這個帳戶的紀錄。交易、股利、還款、換匯轉帳有指定這個帳戶時會列在這裡。`
                  : '沒有符合的紀錄。'}
            </div>
          )}
          {rows.map((e) => (
            <div className="af-row" key={e.key}>
              <span className="d">{mmdd(e.date)}</span>
              <span className="t" title={e.title}>
                {e.title}
              </span>
              <span className="chip">{e.category}</span>
              <span className="acc">{e.counterparty || '—'}</span>
              <span className={`amt${e.amount > 0 ? ' in' : ''}`}>{signedIn(account, e.amount)}</span>
              <span className="af-bar">
                <span
                  className={`fill${e.amount > 0 ? ' in' : ''}`}
                  style={{ width: `${Math.min(100, (Math.abs(e.amount) / maxAbs) * 100).toFixed(1)}%` }}
                />
              </span>
              {canEdit && e.transfer && (
                <span className="row-tools">
                  <IconButton label="編輯轉帳" icon="edit" onClick={() => open({ kind: 'fx', row: e.transfer })} />
                  <IconButton
                    className="danger"
                    label="刪除轉帳"
                    icon="trash"
                    onClick={() => deleteTransfer(props, fx, e.transfer!)}
                  />
                </span>
              )}
            </div>
          ))}
        </div>

        <div className="wb-card-foot">
          <span className="k">{label(shown)}支出合計</span>
          <span className="v">{ready ? signedIn(account, summary.outflow) : '—'}</span>
        </div>
      </section>
    </div>
  );
}
