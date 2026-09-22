import { useState } from 'react';
import AnimatedNumber from '../../components/AnimatedNumber';
import IconButton from '../../components/IconButton';
import MoreMenu from '../../components/wb/MoreMenu';
import Segmented from '../../components/wb/Segmented';
import WbHero from '../../components/wb/WbHero';
import { money, money2, ratioPct } from '../../format';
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
import { mmdd, shiftMonth } from '../../selectors/dates';
import { accountsMenu, deleteTransfer } from '../pageActions';
import type { PageProps } from '../types';

interface Props extends PageProps, AccountLedgerProps {
  /** 第二層側欄選中的帳戶（App 管，側欄與這頁共用） */
  cashId: string | null;
}

const monthName = (ym: string) => `${Number(ym.slice(5, 7))} 月`;

/**
 * 資金 › 帳戶。hero 是側欄選中的那個帳戶；下面的「近期流水」是這個帳戶
 * **這個月**的現金異動（連動現金的交易、股利、還款、換匯轉帳），可以往前翻月。
 * 支出流水帳不動現金、沒有帳戶欄位，不在這裡 —— 在收支 › 流水。
 */
export default function AccountsPage(props: Props) {
  const { snap, canEdit, open, cashId, fx } = props;
  const [filter, setFilter] = useState<FlowFilter>('all');
  const flow = useAccountFlow(cashId, snap, props);
  const [month, setMonth] = useState<string | null>(null);

  if (!snap) return null;
  const { account, events, loading } = flow;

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

  const shown = month ?? flow.month;
  const isCurrent = shown === flow.month;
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
            value: loading ? '—' : signedIn(account, thisMonth.net),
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
                onClick={() => open({ kind: 'trade', preset: isTwd ? { cashId: account.id } : undefined })}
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
          <span className="wb-card-meta af-month">
            <button
              type="button"
              className="af-step"
              aria-label="上個月"
              onClick={() => setMonth(shiftMonth(shown, -1))}
            >
              ‹
            </button>
            <span>
              {monthName(shown)} · {loading ? '—' : summary.count} 筆
            </span>
            <button
              type="button"
              className="af-step"
              aria-label="下個月"
              disabled={isCurrent}
              onClick={() => setMonth(shiftMonth(shown, 1))}
            >
              ›
            </button>
          </span>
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
              {loading
                ? '讀取中…'
                : filter === 'all'
                  ? `${monthName(shown)}沒有連動這個帳戶的紀錄。交易、股利、還款、換匯轉帳有指定這個帳戶時會列在這裡。`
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
          <span className="k">{monthName(shown)}支出合計</span>
          <span className="v">{loading ? '—' : signedIn(account, summary.outflow)}</span>
        </div>
      </section>
    </div>
  );
}
