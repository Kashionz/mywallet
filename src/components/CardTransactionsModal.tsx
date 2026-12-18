import { useEffect, useMemo, useState } from 'react';
import * as Dialog from 'radix-ui/dialog';
import { api } from '../api';
import { remoteJob } from '../remoteSync';
import { ccyAmount, twdMoney, timeAgo } from '../format';
import {
  canImport,
  filterCardTx,
  groupCardTx,
  unpostedSummary,
  type CardTxFilter,
} from '../selectors/cardTransactions';
import { isoDate, mmdd } from '../selectors/dates';
import type { CardTransaction, CardTransactionsResponse, Liability } from '../types';
import Button from './Button';
import Modal from './Modal';
import Badge from './wb/Badge';
import { FormSegmented, Select, TextInput, cx } from './form';
import { Icon } from './mx/icons';
import { useIsMobile } from '../hooks/useMediaQuery';

interface Props {
  remote?: boolean;
  liability: Liability | null;
  onClose: () => void;
  /** 還沒查過時的「去同步帳戶」 */
  onOpenCashSync: () => void;
  /** 匯入成功：收支那本帳要重抓 */
  onImported?: (count: number) => void;
}

/** 查詢時間：一天內寫「x 分鐘前」，更久寫日期（「52 小時前」沒人算得出是哪天） */
function fetchedLabel(ts: number): string {
  return Date.now() / 1000 - ts < 86400 ? timeAgo(ts) : isoDate(new Date(ts * 1000));
}

function Label({ text, count }: { text: string; count: number | null }) {
  return (
    <>
      {text} {count !== null && <span className="ctx-count num">{count}</span>}
    </>
  );
}

/**
 * 手機的一列：整列都是點擊區（`<label>`），商店名獨佔第一行，日期、卡號、狀態在第二行。
 * 不能勾的列在勾選框的位置放狀態圖示，看得出是「還沒入帳」「記過了」還是退款。
 */
function TapRow({ t, on, onToggle }: { t: CardTransaction; on: boolean; onToggle: () => void }) {
  const selectable = canImport(t);
  const body = (
    <>
      <span className="pick">
        {selectable ? (
          <input type="checkbox" className="mf-checkbox" aria-label={`匯入 ${mmdd(t.date)} ${t.merchant}`} checked={on} onChange={onToggle} />
        ) : (
          <Icon name={t.status === 'unposted' ? 'clock' : t.imported ? 'check' : 'in'} />
        )}
      </span>
      <span className="who">
        <span className="t">{t.merchant}</span>
        <span className="s">
          <span className="num">
            {mmdd(t.date)}
            {t.time && <span className="tm"> {t.time}</span>}
          </span>
          {t.card && <span className="num">…{t.card}</span>}
          {t.foreignCurrency && t.foreignAmount != null && <span className="num">{ccyAmount(t.foreignAmount, t.foreignCurrency)}</span>}
          {t.status === 'unposted' && <span className="warn">未入帳</span>}
          {t.imported && <span>已匯入</span>}
          {t.possibleDuplicate && !t.imported && <span className="warn">收支可能已記</span>}
          {t.amount < 0 && <span>退款</span>}
        </span>
      </span>
      <span className="ctx-amt num">{ccyAmount(t.amount, t.currency)}</span>
    </>
  );
  return (
    <li>{selectable ? <label className={cx('mx-ctx-row', on && 'is-on')}>{body}</label> : <div className="mx-ctx-row is-still">{body}</div>}</li>
  );
}

/**
 * 資金 › 負債 › 展開卡片 › 刷卡明細。列的是最近一次「同步帳戶」查詢時存在本機的明細，
 * 不會重新登入銀行。
 *
 * 可以勾選匯入到收支（變成消費紀錄）。只有**已入帳、金額為正**的列能匯入：未入帳那筆
 * 入帳後商店名稱會變，先匯入的話入帳後會再出現一次；退款在收支沒有對應的形狀。
 * 消費紀錄不扣現金、不改負債 —— 卡費是還款時才扣 —— 所以匯入不會動到任何餘額。
 *
 * 金額是錢的流向：不套 `--up` / `--down`；退款是負數，照原樣寫。
 */
export default function CardTransactionsModal({ remote = false, liability, onClose, onOpenCashSync, onImported }: Props) {
  const [data, setData] = useState<CardTransactionsResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);
  const [filter, setFilter] = useState<CardTxFilter>('all');
  const [query, setQuery] = useState('');
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const [category, setCategory] = useState('其他');
  const [busy, setBusy] = useState(false);
  const mobile = useIsMobile();

  useEffect(() => {
    if (!liability) return;
    let alive = true;
    (remote ? remoteJob<CardTransactionsResponse>('card.transactions', { liabilityId: liability.id }) : api.cardTransactions(liability.id))
      .then((r) => alive && setData(r))
      .catch((e) => alive && setError(e instanceof Error ? e.message : '讀取刷卡明細失敗'));
    return () => {
      alive = false;
    };
  }, [liability?.id]);

  const items = data?.items ?? [];
  const shown = useMemo(() => filterCardTx(items, filter, query), [items, filter, query]);
  const months = useMemo(() => groupCardTx(shown), [shown]);
  const unposted = useMemo(() => unpostedSummary(items), [items]);
  const importable = useMemo(() => items.filter(canImport), [items]);
  const categories = data?.categories?.length ? data.categories : ['其他'];
  const name = liability?.institution ?? '信用卡';

  const toggle = (ids: string[], on: boolean) =>
    setPicked((prev) => {
      const next = new Set(prev);
      for (const id of ids) {
        if (on) next.add(id);
        else next.delete(id);
      }
      return next;
    });

  // 「全選」只選看得到、能匯入、而且收支裡看起來還沒記過的
  const bulk = (rows: CardTransaction[]) => rows.filter((t) => canImport(t) && !t.possibleDuplicate).map((t) => t.id);

  const doImport = async () => {
    if (!liability || picked.size === 0) return;
    setBusy(true);
    setNotice(null);
    try {
      const r = remote ? await remoteJob<import('../types').CardImportResult>('card.import', { liabilityId: liability.id, ids: [...picked], category, version: data?.version })
        : await api.importCardTransactions(liability.id, [...picked], category);
      setData((cur) => (cur ? { ...cur, items: r.items, fetchedAt: r.fetchedAt, partial: r.partial, version: remote ? r.version : cur.version } : cur));
      // 手機：只寫進去一半時，沒寫進去的那幾筆留著勾，「再按一次」才真的只補剩下的
      const done = new Set(r.items.filter((t) => t.imported).map((t) => t.id));
      setPicked(mobile && !r.ok ? new Set([...picked].filter((id) => !done.has(id))) : new Set());
      if (r.imported > 0) onImported?.(r.imported);
      setNotice(
        r.ok
          ? { kind: 'ok', text: `已匯入 ${r.imported} 筆到收支（分類：${category}）。不會改任何餘額。` }
          : {
              kind: 'err',
              text: `匯入到一半失敗：已匯入 ${r.imported} 筆，還有 ${r.remaining} 筆沒寫進去（${r.error ?? '未知錯誤'}）。再按一次只會補剩下的。`,
            },
      );
    } catch (e) {
      setNotice({ kind: 'err', text: e instanceof Error ? e.message : '匯入失敗' });
    } finally {
      setBusy(false);
    }
  };

  const empty = (() => {
    if (!liability) return '這筆負債已經不存在。';
    if (!data) return null;
    if (!data.linked) return '這張卡還沒有綁定銀行帳單。到 資金 › 帳戶 的「同步帳戶」查詢並套用一次，就能看到刷卡明細。';
    if (data.supported === false) return '這家銀行目前只抓得到帳單金額，沒有刷卡明細。';
    if (data.fetchedAt == null) return '還沒有刷卡明細。到「同步帳戶」查詢一次玉山，就會存一份在這台電腦。';
    if (items.length === 0) return '最近一年沒有刷卡紀錄。';
    return null;
  })();

  // 沒抓到的那一段是「不知道」，不是 0 筆
  const unpostedMissing = mobile && Boolean(data?.partial) && unposted.count === 0;
  const noticeLine = notice && (
    <div className={`notice ${notice.kind}`} role={notice.kind === 'err' ? 'alert' : 'status'}>
      {notice.text}
    </div>
  );
  // 手機：勾選時多半已經捲到下面，匯入的結果放在操作列（拇指旁邊），不放在捲不到的最上面。
  // 什麼都沒勾的時候沒有事情可按，操作列整條讓給明細；關閉有右上角的 ×
  const idleFooter = noticeLine ?? (data?.linked && items.length === 0 ? (
    <button type="button" className="btn primary" onClick={onOpenCashSync}>
      重新查詢
    </button>
  ) : undefined);

  return (
    <Modal
      title={`${name} 刷卡明細`}
      description={
        data?.fetchedAt == null
          ? undefined
          : mobile
            ? '勾選後匯入到收支，不會改任何餘額。'
            : '近一年＋還沒入帳的消費。勾選後可以匯入到收支，不會改任何餘額。'
      }
      busy={busy}
      maxWidth={660}
      height={680}
      className="mf-modal ctx-modal lg-modal lg-ctx"
      onClose={onClose}
      footer={
        picked.size > 0 ? (
          <>
            {mobile && noticeLine}
            <label className="ctx-cat">
              <span>分類</span>
              <Select aria-label="匯入的分類" value={category} disabled={busy} onChange={(e) => setCategory(e.target.value)}>
                {categories.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </Select>
            </label>
            <button type="button" className="btn" disabled={busy} onClick={() => setPicked(new Set())}>
              {mobile ? '清除' : '取消勾選'}
            </button>
            <Button className="btn primary" disabled={busy} busy={busy} busyLabel="匯入中…" onClick={() => void doImport()}>
              {`匯入 ${picked.size} 筆到收支`}
            </Button>
          </>
        ) : mobile ? (
          idleFooter
        ) : (
          <>
            {data?.linked && (
              <button type="button" className="btn" onClick={onOpenCashSync}>
                重新查詢
              </button>
            )}
            <Dialog.Close asChild>
              <button type="button" className="btn primary">
                關閉
              </button>
            </Dialog.Close>
          </>
        )
      }
    >
      <div className="mf-stack">
        {error && (
          <div className="notice err" role="alert">
            {error}
          </div>
        )}
        {!mobile && noticeLine}
        {!error && !data && liability && (
          <div className="notice info" role="status">
            讀取中…
          </div>
        )}
        {empty && (
          <div className="notice info" role="status">
            {empty}
          </div>
        )}
        {data?.partial && items.length > 0 && (
          <div className="notice info" role="status">
            上次查詢只抓到一部分明細（未入帳那段可能缺），帳單金額不受影響。
          </div>
        )}

        {items.length > 0 && (
          <>
            {/* 關鍵數字一列（同頁面摘要列的節奏），下面才是篩選與明細 */}
            <dl className="lg-kpis">
              {liability && (
                <div>
                  <dt>本期應繳</dt>
                  <dd className="num">{ccyAmount(liability.balance, liability.currency)}</dd>
                </div>
              )}
              <div>
                <dt>未入帳</dt>
                <dd>
                  <span className="num">{unpostedMissing ? '—' : twdMoney(unposted.total)}</span>
                  <small>
                    {unpostedMissing ? (
                      '這次沒抓到'
                    ) : (
                      <>
                        <span className="num">{unposted.count}</span> 筆
                      </>
                    )}
                  </small>
                </dd>
              </div>
              <div>
                <dt>可匯入</dt>
                <dd>
                  <span className="num">{importable.length}</span>
                  <small>筆</small>
                </dd>
              </div>
              {data?.fetchedAt != null && (
                <div>
                  <dt>查詢時間</dt>
                  <dd className="lg-kpi-text">{fetchedLabel(data.fetchedAt)}</dd>
                  {mobile && data.linked && (
                    <button type="button" className="mx-ctx-again" aria-label="重新查詢" onClick={onOpenCashSync}>
                      <Icon name="sync" />
                    </button>
                  )}
                </div>
              )}
            </dl>

            <div className="ctx-tools">
              <FormSegmented<CardTxFilter>
                aria-label="顯示"
                value={filter}
                onChange={setFilter}
                options={[
                  { value: 'all', label: <Label text="全部" count={items.length} /> },
                  { value: 'importable', label: <Label text="可匯入" count={importable.length} />, disabled: importable.length === 0 },
                  { value: 'unposted', label: <Label text="未入帳" count={unpostedMissing ? null : unposted.count} />, disabled: unposted.count === 0 },
                ]}
              />
              <TextInput
                type="search"
                className="ctx-search"
                placeholder="搜尋商店"
                aria-label="搜尋商店"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
            </div>

            <div className="ctx-bar">
              {filter === 'unposted' ? (
                <span>
                  未入帳合計 <span className="num">{twdMoney(unposted.total)}</span>，入帳後才能匯入
                </span>
              ) : (
                <span>
                  已勾選 <span className="num">{picked.size}</span> 筆
                </span>
              )}
              {bulk(shown).length > 0 && (
                <button type="button" className="m-link" onClick={() => toggle(bulk(shown), true)}>
                  {mobile ? `全部勾選（${bulk(shown).length}）` : `勾選看得到的可匯入（${bulk(shown).length}）`}
                </button>
              )}
            </div>

            {months.length === 0 && <p className="ctx-none">沒有符合的交易。</p>}
            {months.map((m) => {
              const monthIds = bulk(m.items);
              const allOn = monthIds.length > 0 && monthIds.every((id) => picked.has(id));
              return (
                <section key={m.key} className="ctx-month" aria-label={m.label}>
                  <header className="ctx-month-head">
                    <span className="ctx-month-name">
                      {monthIds.length > 0 && (
                        <input
                          type="checkbox"
                          className="mf-checkbox"
                          aria-label={`勾選 ${m.label} 可匯入的消費`}
                          checked={allOn}
                          onChange={() => toggle(monthIds, !allOn)}
                        />
                      )}
                      {m.label}
                      <span className="ctx-month-n">
                        {m.items.length} 筆{mobile && m.hasForeign && ' · 不含外幣'}
                      </span>
                    </span>
                    <span className="num" title={m.hasForeign ? '台幣消費合計，不含外幣列' : '台幣消費合計（退款已抵）'}>
                      {twdMoney(m.total)}
                    </span>
                  </header>
                  <ul className="ctx-list">
                    {m.items.map((t) => {
                      if (mobile) return <TapRow key={t.id} t={t} on={picked.has(t.id)} onToggle={() => toggle([t.id], !picked.has(t.id))} />;
                      const selectable = canImport(t);
                      return (
                        <li key={t.id} className={`ctx-row${picked.has(t.id) ? ' is-on' : ''}`}>
                          <span className="ctx-pick">
                            {selectable && (
                              <input
                                type="checkbox"
                                className="mf-checkbox"
                                aria-label={`匯入 ${mmdd(t.date)} ${t.merchant}`}
                                checked={picked.has(t.id)}
                                onChange={() => toggle([t.id], !picked.has(t.id))}
                              />
                            )}
                          </span>
                          <span className="ctx-date num">
                            {mmdd(t.date)}
                            {t.time && <small>{t.time}</small>}
                          </span>
                          <span className="ctx-main">
                            <span className="ctx-merchant" title={t.merchant}>
                              {t.merchant}
                            </span>
                            <span className="ctx-sub">
                              {t.status === 'unposted' && <Badge tone="warn">未入帳</Badge>}
                              {t.imported && <Badge>已匯入</Badge>}
                              {t.possibleDuplicate && !t.imported && (
                                <Badge tone="warn" title="收支已經有同一天、同金額的消費，可能手動記過了">
                                  收支可能已記
                                </Badge>
                              )}
                              {t.card && <span className="num">…{t.card}</span>}
                              {t.postingDate && <span className="num">入帳 {mmdd(t.postingDate)}</span>}
                              {t.foreignCurrency && t.foreignAmount != null && (
                                <span className="num">{ccyAmount(t.foreignAmount, t.foreignCurrency)}</span>
                              )}
                              {t.amount < 0 && <span>退款</span>}
                            </span>
                          </span>
                          <span className="ctx-amt num">{ccyAmount(t.amount, t.currency)}</span>
                        </li>
                      );
                    })}
                  </ul>
                </section>
              );
            })}
          </>
        )}
      </div>
    </Modal>
  );
}
