import { useState } from 'react';
import * as Dialog from 'radix-ui/dialog';
import { useBrokerLabel } from '../../../brokers';
import CloseNow from '../../../components/CloseNow';
import Modal from '../../../components/Modal';
import { Field } from '../../../components/form';
import { UnitAmount } from '../../../components/modals/parts';
import Badge from '../../../components/wb/Badge';
import { isEtfSymbol, twdMoney, pct, pctParen, ratioPct, signed, twdSigned } from '../../../format';
import type { Ledger } from '../../../hooks/useLedger';
import {
  dividendFacts,
  pendingRow,
  perShareText,
  receivedRow,
  type DividendRow,
} from '../../../selectors/dividends';
import { isoYear } from '../../../selectors/dates';
import { TARGET_COLORS, TARGET_LABELS, ppText, targetPctText } from '../../../selectors/rebalance';
import { sellTotals, trendOf } from '../../../selectors/holdings';
import {
  signedAmount,
  summarizeTrades,
  tradeFacts,
  tradePrice,
  tradeYears,
  tradesInYear,
  type Fact,
} from '../../../selectors/trades';
import type {
  AssetCategory,
  DividendRewardsResponse,
  DividendsResponse,
  Snapshot,
  Trade,
  TradesResponse,
} from '../../../types';
import { askVia } from '../../pageActions';
import type { Pending } from '../../types';
import { deleteDividend, deleteTrade, discardReward } from '../actions';
import { HoldingMasked } from '../../../components/TotalsPrivacy';
import { DetailFigs, DetailHero, DetailRows, DetailSection, type Row } from '../../../components/detail/DetailKit';
import { useHoldingAmountsHidden } from '../../../privacy';
import { movableKeys, parseAmount, simMessage, simulate, suggestedMoves, type Moves } from './rebalanceSim';
import type { InvestSheetModal } from './sheetKinds';

interface Props {
  modal: InvestSheetModal;
  snap: Snapshot | null;
  canEdit: boolean;
  open: (modal: Pending) => void;
  close: () => void;
  handleConflict: (e: unknown) => Promise<boolean>;
  trades: Ledger<TradesResponse>;
  dividends: Ledger<DividendsResponse>;
  rewards: Ledger<DividendRewardsResponse>;
}

/**
 * 投資群組的彈出視窗（手機是底部彈出）：交易／股息的列明細、交易累計統計、
 * 再平衡試算。掛在 ModalHost —— 刪除確認要**取代**這個視窗（Pending 是聯集），
 * 所以確認走 `open({ kind: 'confirm' })`，不是頁面的 `ask`。
 */
export default function InvestSheet(props: Props) {
  const { modal } = props;
  switch (modal.kind) {
    case 'tradeDetail':
      return <TradeDetailSheet {...props} tradeId={modal.tradeId} />;
    case 'dividendDetail':
      return <DividendDetailSheet {...props} status={modal.status} id={modal.id} />;
    case 'tradeStats':
      return <TradeStatsSheet {...props} />;
    case 'rebalanceSim':
      return <RebalanceSimSheet {...props} />;
    case 'sellEstimate':
      return <SellEstimateSheet {...props} />;
  }
}

/* ---------- 明細共用：Fact（選擇器給的）→ 髮絲線列 ---------- */

const factRow = (f: Fact): Row => ({
  key: f.key,
  label: f.label,
  value: f.value,
  text: f.text,
  tone: f.tone && f.tone !== 'flat' ? f.tone : undefined,
});

/** 照 key 挑出一組（沒有的 key 略過），保留選擇器給的順序 */
const pick = (facts: readonly Fact[], keys: readonly string[]): Row[] =>
  facts.filter((f) => keys.includes(f.key)).map(factRow);

/* ---------- 交易明細 ---------- */

function TradeDetailSheet({ tradeId, snap, canEdit, open, close, handleConflict, trades }: Props & { tradeId: string }) {
  const brokerLabel = useBrokerLabel();
  const t: Trade | undefined = trades.data?.trades.find((x) => x.id === tradeId);
  // 開著的時候被刪掉（別的裝置）：正常關掉
  if (!t) return trades.data ? <CloseNow close={close} /> : null;
  const buy = t.side === 'buy';
  const cash = t.cashId ? (snap?.cash.find((c) => c.id === t.cashId)?.institution ?? '已刪除的帳戶') : '';
  const facts = tradeFacts(t, cash);
  const realized = facts.find((f) => f.key === 'realized');
  const money = pick(facts, ['amount', 'fee', 'tax', 'net']).map((r) => (r.key === 'net' ? { ...r, strong: true } : r));
  const pnl = pick(facts, ['realized', 'cost']);
  const record = pick(facts, ['cash', 'note']);

  return (
    <Modal
      title={`${t.symbol} ${t.name} ${buy ? '買進' : '賣出'}`}
      head={
        <div className="sd-head">
          <div className="sd-title">
            <span className="code">{t.symbol}</span> <span className="name">{t.name}</span>
          </div>
          <div className="sd-sub">
            <span className="num">{t.date}</span> · {brokerLabel(t.broker)}
          </div>
        </div>
      }
      maxWidth={520}
      onClose={close}
      className="sd-modal sy-modal sy-detail"
      footer={
        canEdit ? (
          <>
            <span className="footer-note">刪除只移除紀錄，不會還原持股或現金。</span>
            <button
              type="button"
              className="btn danger"
              onClick={() => deleteTrade(askVia(open, { kind: 'tradeDetail', tradeId: t.id }), handleConflict, trades, t)}
            >
              刪除這筆紀錄
            </button>
          </>
        ) : undefined
      }
    >
      <div className="sd sy-detail-wrap">
        <div className="sy-summary">
          <DetailHero
            className="sd-num iv-sheet-num"
            label={buy ? '實付' : '實收'}
            value={twdSigned(signedAmount(t))}
            side={<Badge tone={buy ? 'up' : 'down'}>{buy ? '買進' : '賣出'}</Badge>}
          />
          <DetailFigs
            figs={[
              { key: 'qty', label: '股數', value: t.shares.toLocaleString('zh-TW') },
              { key: 'price', label: '成交價', value: tradePrice(t.price, isEtfSymbol(t.symbol)) },
              // 百分比在下面「損益」那一組；這裡只放金額，三格才排得下一行
              ...(realized
                ? [
                    {
                      key: 'realized',
                      label: '已實現',
                      value: t.realized === null ? '—' : twdSigned(t.realized),
                      tone: realized.tone && realized.tone !== 'flat' ? realized.tone : undefined,
                    },
                  ]
                : []),
            ]}
          />
        </div>
        <div className="sy-detail-body">
          <DetailSection title="金額">
            <DetailRows rows={money} />
          </DetailSection>
          {pnl.length > 0 && (
            <DetailSection title="損益">
              <DetailRows rows={pnl} />
            </DetailSection>
          )}
          <DetailSection title="紀錄">
            <DetailRows rows={record} />
          </DetailSection>
        </div>
      </div>
    </Modal>
  );
}

/* ---------- 股息明細 ---------- */

function DividendDetailSheet({
  status,
  id,
  canEdit,
  open,
  close,
  dividends,
  rewards,
}: Props & { status: 'pending' | 'received'; id: string }) {
  const source = status === 'pending' ? rewards.data : dividends.data;
  let row: DividendRow | null = null;
  if (status === 'pending') {
    const r = rewards.data?.rewards.find((x) => x.id === id);
    row = r ? pendingRow(r) : null;
  } else {
    const d = dividends.data?.dividends.find((x) => x.id === id);
    row = d ? receivedRow(d) : null;
  }
  if (!row) return source ? <CloseNow close={close} /> : null;
  const pending = row.status === 'pending';
  const facts = dividendFacts(row);

  return (
    <Modal
      title={`${row.symbol} ${row.name} 股息`}
      head={
        <div className="sd-head">
          <div className="sd-title">
            <span className="code">{row.symbol}</span> <span className="name">{row.name}</span>
          </div>
          <div className="sd-sub">{pending ? '待領 · 還沒入帳' : '已領 · 已入帳'}</div>
        </div>
      }
      maxWidth={520}
      onClose={close}
      className="sd-modal sy-modal sy-detail"
      /* 跟個股明細同一個形狀：主要動作釘在操作列（次要的一次寬、主要的撐滿） */
      footer={
        canEdit && pending && row.reward ? (
          <>
            <span className="footer-note">丟棄只從佇列移除，不動現金。</span>
            <button
              type="button"
              className="btn danger"
              onClick={() => discardReward(askVia(open, { kind: 'dividendDetail', status, id }), rewards, row.reward!)}
            >
              丟棄
            </button>
            <button
              type="button"
              className="btn primary"
              onClick={() => open({ kind: 'dividendClaim', rewardId: row.id })}
            >
              領取
            </button>
          </>
        ) : canEdit && !pending && row.dividend ? (
          <>
            <span className="footer-note">刪除紀錄不會還原現金餘額與該檔累計已領股利。</span>
            <button
              type="button"
              className="btn danger"
              onClick={() => deleteDividend(askVia(open, { kind: 'dividendDetail', status, id }), dividends, row.dividend!)}
            >
              刪除這筆紀錄
            </button>
          </>
        ) : undefined
      }
    >
      <div className="sd sy-detail-wrap">
        <div className="sy-summary">
          <DetailHero
            className="sd-num iv-sheet-num"
            label={pending ? '待領金額' : '入帳金額'}
            value={twdMoney(row.amount)}
            side={<Badge tone={pending ? 'warn' : 'neutral'}>{pending ? '待領' : '已領'}</Badge>}
          />
          <DetailFigs
            figs={[
              { key: 'per', label: '每股', value: perShareText(row.perShare) },
              { key: 'shares', label: '股數', value: row.shares === null ? '—' : row.shares.toLocaleString('zh-TW') },
              { key: 'date', label: pending ? '預計發放' : '入帳日', value: row.date ?? (pending ? '備註未寫' : '—') },
            ]}
          />
        </div>
        <div className="sy-detail-body">
          <DetailSection title={pending ? '登記' : '入帳'}>
            <DetailRows
              rows={[
                { key: 'kind', label: '種類', value: row.kind, text: true },
                ...pick(facts, ['ts', 'cash', 'note']),
              ]}
            />
          </DetailSection>
          {canEdit && pending && <p className="sy-detail-hint">領取時再選入帳的台幣帳戶。</p>}
        </div>
      </div>
    </Modal>
  );
}

/* ---------- 交易累計統計 ---------- */

function TradeStatsSheet({ close, trades }: Props) {
  const data = trades.data;
  const s = data?.summary;
  const current = isoYear(new Date());
  const all = data?.trades ?? [];
  const years = tradeYears(all, current);

  return (
    <Modal
      title="交易統計"
      description="全部交易紀錄的累計數字（手動記錄的部分）"
      maxWidth={600}
      className="mf-modal sy-modal sy-detail"
      onClose={close}
    >
      {!s ? (
        <div className="wb-empty">{trades.error || '讀取中…'}</div>
      ) : (
        <div className="sd sy-detail-wrap">
          <div className="sy-summary">
            <DetailHero
              label="已實現損益（累計）"
              value={<span className={trendOf(s.realized)}>{twdSigned(s.realized)}</span>}
              side={<span className={`pl ${trendOf(s.realized)}`}>{pctParen(s.realizedPct)}</span>}
            />
            <DetailFigs
              figs={[
                {
                  key: 'ytd',
                  label: `${s.year} 年已實現`,
                  value: (
                    <>
                      {twdSigned(s.realizedYtd)} <span className="pct-in">{pctParen(s.realizedYtdPct)}</span>
                    </>
                  ),
                  tone: trendOf(s.realizedYtd),
                },
                { key: 'count', label: '買進 ／ 賣出', value: `${s.buys} ／ ${s.sells} 筆` },
                { key: 'fee', label: '累計手續費', value: twdMoney(s.feeTotal) },
                { key: 'tax', label: '累計交易稅', value: twdMoney(s.taxTotal) },
              ]}
            />
          </div>

          <div className="sy-detail-body">
            <DetailSection title="各年度">
              <div className="iv-years sy-years" role="table" aria-label="各年度">
                <div className="iv-years-head" role="row">
                  <span role="columnheader">年度</span>
                  <span role="columnheader" className="r">筆數</span>
                  <span role="columnheader" className="r">淨投入</span>
                  <span role="columnheader" className="r">費用</span>
                  <span role="columnheader" className="r">已實現</span>
                </div>
                {years.map((y) => {
                  const ys = summarizeTrades(tradesInYear(all, y));
                  return (
                    <div key={y} className="iv-years-row" role="row">
                      <span role="cell" className="num">{y}</span>
                      <span role="cell" className="r num">{ys.count}</span>
                      <span role="cell" className="r num">{twdMoney(ys.netInvested)}</span>
                      <span role="cell" className="r num">{twdMoney(ys.costs)}</span>
                      <span role="cell" className={`r num ${ys.realized === null ? '' : trendOf(ys.realized)}`}>
                        {ys.realized === null ? '—' : twdSigned(ys.realized)}
                      </span>
                    </div>
                  );
                })}
              </div>
            </DetailSection>

            {s.sells > 0 && (
              <p className="sy-detail-hint">
                已實現損益只涵蓋這份清單裡的賣出；報酬率＝已實現 ÷ 賣出部位成本（股數 × 成本價）。已扣賣出手續費與交易稅，但不含當初買進手續費，也不含股利。
              </p>
            )}
          </div>
        </div>
      )}
    </Modal>
  );
}

/* ---------- 再平衡試算 ---------- */

function RebalanceSimSheet({ snap, close }: Props) {
  const [raw, setRaw] = useState<Partial<Record<AssetCategory, string>>>({});
  if (!snap) return null;
  const r = snap.rebalance;
  const keys = movableKeys(r);
  const moves: Moves = Object.fromEntries(keys.map((k) => [k, parseAmount(raw[k] ?? '')]));
  const suggested = suggestedMoves(r);
  const hasSuggestion = keys.some((k) => suggested[k]);
  const sim = simulate(r, moves);
  const spent = keys.reduce((a, k) => a + (moves[k] ?? 0), 0);
  const pct1 = (n: number) => ratioPct(n / 100);
  const cashRow = sim.rows.find((x) => x.key === 'cash');

  const actions = (
    <span className="iv-sim-actions">
      {hasSuggestion && (
        // 帶進去的字就是建議的整數金額（`parseAmount` 吃得下千分位與 U+2212）
        <button
          type="button"
          className="fm-mini"
          onClick={() => setRaw(Object.fromEntries(keys.map((k) => [k, suggested[k] ? signed(suggested[k]) : ''])))}
        >
          套用建議
        </button>
      )}
      {sim.moved && (
        <button type="button" className="fm-link" onClick={() => setRaw({})}>
          清除
        </button>
      )}
    </span>
  );

  return (
    <Modal
      title="再平衡試算"
      description="每一類輸入要買進（正數）或賣出（負數）多少，現金自動補差額，看配置會變成什麼樣。不含手續費與稅。"
      maxWidth={520}
      className="mf-modal sy-modal sy-detail sy-sim"
      onClose={close}
      footer={
        <Dialog.Close asChild>
          <button type="button" className="btn primary">
            完成
          </button>
        </Dialog.Close>
      }
    >
      {!r.enabled ? (
        <div className="wb-empty">設定目標比例後，這裡可以試算要搬多少錢。</div>
      ) : (
        <div className="sd sy-detail-wrap">
          <DetailSection title="買賣金額" aside={hasSuggestion || sim.moved ? actions : undefined}>
          <div className="iv-sim-inputs">
            {keys.map((k) => (
              <Field
                key={k}
                label={`${TARGET_LABELS[k]}買賣金額`}
              >
                <UnitAmount
                  unit="TWD"
                  inputMode="numeric"
                  value={raw[k] ?? ''}
                  placeholder={suggested[k] ? `建議 ${signed(suggested[k])}` : '0'}
                  onChange={(v) => setRaw((cur) => ({ ...cur, [k]: v }))}
                  className="mf-sim-amount"
                />
              </Field>
            ))}
          </div>
          {cashRow && (
            <div className="iv-sim-cash num">
              <span>現金（補差額）</span>
              <b>{spent === 0 ? '0' : twdSigned(-spent)}</b>
            </div>
          )}
          </DetailSection>

          <DetailSection title="調整後配置">

          <div className="iv-sim-table" role="table" aria-label="試算結果">
            <div className="iv-sim-row head" role="row">
              <span role="columnheader">類別</span>
              <span role="columnheader" className="r">
                金額
              </span>
              <span role="columnheader" className="r">
                比重
              </span>
              <span role="columnheader" className="r">
                目標
              </span>
            </div>
            {sim.rows.map((row) => {
              const changed = Math.abs(row.after - row.now) >= 0.5;
              return (
                <div key={row.key} className={`iv-sim-row${row.within ? ' ok' : ' off'}`} role="row">
                  <span role="cell" className="k">
                    <i className="sw" style={{ background: TARGET_COLORS[row.key] }} aria-hidden="true" />
                    {row.label}
                  </span>
                  <span role="cell" className="r">
                    {twdMoney(row.after)}
                    {changed && <span className="was">原 {twdMoney(row.now)}</span>}
                  </span>
                  <span role="cell" className="r">
                    {pct1(row.pctAfter)}
                    {changed && <span className="was">原 {pct1(row.pctNow)}</span>}
                  </span>
                  <span role="cell" className="r t" title={row.within ? '在容許範圍內' : `離目標 ${ppText(row.gap)}`}>
                    {targetPctText(row.targetPct)}
                    <span className={row.within ? 'st is-ok' : 'st'}>
                      {row.within ? (
                        <>
                          <svg viewBox="0 0 24 24" aria-hidden="true">
                            <path d="m6 12.5 4 4 8-9" />
                          </svg>
                          <span className="visually-hidden">在範圍內</span>
                        </>
                      ) : (
                        ppText(row.gap)
                      )}
                    </span>
                  </span>
                </div>
              );
            })}
          </div>

          <div className={`wb-inline-notice iv-sim-notice${sim.invalid ? ' err' : ''}`}>{simMessage(r, sim)}</div>
          </DetailSection>
        </div>
      )}
    </Modal>
  );
}

/* ---------- 全部賣出試算（手機；桌機是持股表 TOTAL 列展開的那一條） ---------- */

function SellEstimateSheet({ snap, close }: Props) {
  const hideAmounts = useHoldingAmountsHidden();
  if (!snap) return null;
  const s = sellTotals(snap);
  const plText = hideAmounts ? pct(s.netUnrealizedPct) : `${twdSigned(s.netUnrealized)} ${pctParen(s.netUnrealizedPct)}`;
  return (
    <Modal
      title="全部賣出試算"
      description="以目前市價全部賣出，扣掉手續費與證交稅之後實際拿到多少。只是試算，不會送出任何委託。"
      maxWidth={480}
      className="mf-modal sy-modal sy-detail"
      onClose={close}
      footer={
        <Dialog.Close asChild>
          <button type="button" className="btn primary">
            完成
          </button>
        </Dialog.Close>
      }
    >
      <div className="sd sy-detail-wrap">
        <div className="sy-summary">
          <DetailHero
            label="實收淨額"
            value={<HoldingMasked>{twdMoney(s.netProceeds)}</HoldingMasked>}
            side={<span className={`pl ${trendOf(s.netUnrealized)}`}>實收損益 {plText}</span>}
          />
        </div>
        <div className="sy-detail-body">
          <DetailSection title="怎麼算">
            <DetailRows
              rows={[
                { key: 'mv', label: '市值', value: <HoldingMasked>{twdMoney(snap.totals.stockMarketValue)}</HoldingMasked> },
                { key: 'fee', label: '手續費', value: `−${twdMoney(s.fee)}` },
                { key: 'tax', label: '證交稅', value: `−${twdMoney(s.tax)}` },
                { key: 'net', label: '實收淨額', value: <HoldingMasked>{twdMoney(s.netProceeds)}</HoldingMasked>, strong: true },
                { key: 'pl', label: '實收損益', value: plText, tone: trendOf(s.netUnrealized) },
              ]}
            />
          </DetailSection>
          <p className="sy-detail-hint">費率照設定裡的手續費折扣與證交稅（ETF 0.1%）；每一檔的明細在個股明細裡。</p>
        </div>
      </div>
    </Modal>
  );
}
