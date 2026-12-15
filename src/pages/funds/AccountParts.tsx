import { identityStyle } from '../../components/wb/identityStyle';
import { useEffect, useState } from 'react';
import { api } from '../../api';
import TdccLoginPanel from '../../components/TdccLoginPanel';
import { Masked } from '../../components/TotalsPrivacy';
import { twdMoney, ratioPct } from '../../format';
import { accountTitle, cashShare, inCurrency } from '../../selectors/accounts';
import type { CashRow, Snapshot, TdccStatus } from '../../types';
import { canCashSync } from '../pageActions';
import type { PageProps } from '../types';
import { accountSync, syncAgo, syncSources, type SyncSourceRow } from './syncSources';
import Collapse from '../../components/Collapse';

/*
 * 帳戶與同步：桌機與手機共用的零件 —— 帳戶清單、同步來源清單、集保狀態。
 * 版面差別（桌機清單＋明細兩欄、手機單欄）在各自的頁面裡排。
 */

type Ctx = Pick<PageProps, 'snap' | 'canEdit' | 'canBroker' | 'open'>;

/**
 * 集保的連線狀態：只有本機後端、而且能同步帳戶時才去讀（雲端沒有這個端點）。
 * 讀失敗不擋畫面 —— 狀態列寫「—」，從同步視窗進去一樣能重新登入。
 */
export function useTdccStatus(ctx: Ctx): [TdccStatus | null, (next: TdccStatus) => void] {
  const [status, setStatus] = useState<TdccStatus | null>(null);
  const enabled = ctx.canBroker && canCashSync(ctx) && ctx.snap?.cashLinks !== undefined;
  useEffect(() => {
    if (!enabled) return;
    let alive = true;
    api
      .tdccStatus()
      .then((next) => alive && setStatus(next))
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [enabled]);
  return [enabled ? status : null, setStatus];
}

/** 這一頁的同步來源（已經綁過的來源＋設定過的集保） */
export function useSyncSources(ctx: Ctx): {
  sources: SyncSourceRow[];
  tdcc: TdccStatus | null;
  setTdcc: (next: TdccStatus) => void;
} {
  const [tdcc, setTdcc] = useTdccStatus(ctx);
  const sources = ctx.snap ? syncSources(ctx.snap, tdcc) : [];
  return { sources, tdcc, setTdcc };
}

/** 狀態點：ok 綠（成功色，不是漲跌色）、warn 琥珀、muted 灰 */
export function StatusDot({ tone }: { tone: 'ok' | 'warn' | 'muted' }) {
  return <span className={`fd-dot ${tone}`} aria-hidden="true" />;
}

interface ListProps {
  snap: Snapshot;
  selectedId: string | null;
  onSelect: (cashId: string) => void;
  sources: readonly SyncSourceRow[];
  /** 帳戶清單的無障礙名稱 */
  label?: string;
}

/**
 * 帳戶清單（Monarch 式的左欄）：每列＝機構與備註、原幣餘額、外幣的台幣換算或佔現金、
 * 同步來源與上次同步。點一列換右邊（手機是下面）的明細。
 */
export function AccountList({ snap, selectedId, onSelect, sources, label = '帳戶' }: ListProps) {
  const fallbackRate = snap.fx.source === 'fallback';
  return (
    <ul className="fd-accts" aria-label={label}>
      {snap.cash.map((c) => (
        <li key={c.id}>
          <AccountRow
            row={c}
            snap={snap}
            on={c.id === selectedId}
            onSelect={onSelect}
            sources={sources}
            fallbackRate={fallbackRate}
          />
        </li>
      ))}
    </ul>
  );
}

function AccountRow({
  row,
  snap,
  on,
  onSelect,
  sources,
  fallbackRate,
}: {
  row: CashRow;
  snap: Snapshot;
  on: boolean;
  onSelect: (cashId: string) => void;
  sources: readonly SyncSourceRow[];
  fallbackRate: boolean;
}) {
  const foreign = row.currency !== 'TWD';
  const sync = accountSync(snap, row, sources);
  const share = cashShare(snap, row);
  return (
    <button
      type="button"
      className="fd-acct"
      style={identityStyle(row.institution)}
      aria-pressed={on}
      aria-label={accountTitle(row)}
      onClick={() => onSelect(row.id)}
    >
      <span className="who">
        <span className="n">
          <span className="t">{row.institution}</span>
          {foreign && <span className="ccy">{row.currency}</span>}
          {/* 備註（「工作」「活存 0021」）是這個帳戶的標籤：跟名稱放一起，下面那行只講同步 */}
          {row.note && <span className="memo">{row.note}</span>}
        </span>
        <span className="s">
          {sync ? (
            <span className="src" title={`同步自 ${sync.label}`}>
              {/* 正常就不點燈（綠燈只是雜訊），有狀況才亮 */}{sync.tone !== 'ok' && <StatusDot tone={sync.tone} />}
              {sync.label} · {syncAgo(sync.lastSyncedAt)}
            </span>
          ) : (
            <span className="src manual">手動</span>
          )}
        </span>
      </span>
      <span className="amt">
        <span className="v num">
          <Masked>{inCurrency(row, row.amount)}</Masked>
        </span>
        <span className="c num" title={foreign && fallbackRate ? '匯率為離線備援值，僅供參考' : undefined}>
          {foreign ? (
            <>
              ≈ <Masked>{twdMoney(row.twdValue)}</Masked>
              {fallbackRate && '＊'}
            </>
          ) : (
            ratioPct(share)
          )}
        </span>
      </span>
    </button>
  );
}

interface SourcesProps {
  ctx: Ctx & Pick<PageProps, 'apply'>;
  sources: readonly SyncSourceRow[];
  tdcc: TdccStatus | null;
  onTdcc: (next: TdccStatus) => void;
  /** 集保重新登入成功之後（後端已經抓好餘額）：提示一行 */
  notify?: (text: string) => void;
}

/**
 * 同步來源：每個來源一列 —— 名稱、綁了哪些帳戶、上次同步、狀態，右邊一顆動作。
 * 券商沒登入 → 設定 › 券商連線；集保失效或在等驗證碼 → 就地展開既有的集保登入
 * （密碼＋驗證碼）；其餘開「同步帳戶」視窗（玉山／國泰的網銀密碼與 OTP 在那裡輸入）。
 *
 * 只在能同步帳戶的環境出現（本機後端；雲端有遠端同步工具時也行）。
 */
export function SyncSources({ ctx, sources, tdcc, onTdcc, notify }: SourcesProps) {
  const [tdccOpen, setTdccOpen] = useState(false);
  if (!canCashSync(ctx)) return null;

  return (
    <div className="fd-srcs">
      {sources.length === 0 ? (
        <p className="fd-srcs-empty">
          還沒有連結任何來源。按「同步帳戶」選永豐、富邦、集保或網銀，第一次會請你把來源帳戶對應到這裡的帳戶。
        </p>
      ) : (
        <ul className="fd-srclist" aria-label="同步來源">
          {sources.map((s) => {
            const open = s.code === 'tdcc' && tdccOpen;
            return (
              <li key={s.code} className={`fd-src${s.status.tone === 'warn' ? ' is-warn' : ''}`}>
                <div className="fd-src-row">
                  <StatusDot tone={s.status.tone} />
                  <span className="who">
                    <span className="n">{s.label}</span>
                    <span className="s">
                      <span className={`st ${s.status.tone}`}>{s.status.text}</span>
                      {' · '}
                      {syncAgo(s.lastSyncedAt)}
                      {s.linked.length > 0 && ` · ${s.linked.join('、')}`}
                    </span>
                  </span>
                  {ctx.canEdit && (
                    <button
                      type="button"
                      className={`pill sm${s.status.tone === 'warn' && !open ? ' primary' : ''}`}
                      aria-expanded={s.status.action === 'tdccLogin' ? open : undefined}
                      aria-label={`${s.label}：${s.status.actionLabel}`}
                      onClick={() => {
                        if (s.status.action === 'tdccLogin') setTdccOpen((v) => !v);
                        else if (s.status.action === 'brokerLogin') ctx.open({ kind: 'settings', view: 'connection' });
                        else ctx.open({ kind: 'cashSync' });
                      }}
                    >
                      {open ? '收起' : s.status.actionLabel}
                    </button>
                  )}
                </div>
                <Collapse open={open}>
                  <div className="fd-src-login">
                    <TdccLoginPanel
                      variant="inline"
                      status={tdcc}
                      onChanged={onTdcc}
                      onConnected={() => {
                        setTdccOpen(false);
                        notify?.('集保已重新連線。按「同步帳戶」選集保，把最新餘額帶進來。');
                      }}
                    />
                  </div>
                </Collapse>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
