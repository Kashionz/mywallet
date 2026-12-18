import { Fragment, useEffect, useId, useMemo, useRef, useState, type FormEvent } from 'react';
import { api } from '../api';
import type { HoldingPreview, Lot, StockRow } from '../types';
import { ccyAmount, holdingPrice, holdingQty, money, sheetsDecimal, twdMoney, twdPrice } from '../format';
import { useBrokerOptions } from '../brokers';
import Modal from './Modal';
import IconButton from './IconButton';
import { Icon } from './mx/icons';
import { Disclosure, Field, FormSegmented, NumberInput, SummaryBlock, TextInput, useDirty, useFieldError } from './form';
import { AmountInput, Cells } from './modals/mobile';
import { FormError, FormFooter } from './modals/parts';
import { usePreview } from './modals/usePreview';
import { groupDigits, num } from './record/recordUtils';
import { useIsMobile } from '../hooks/useMediaQuery';

interface DraftLot {
  key: string;
  shares: string;
  cost: string;
  broker: string;
  /** 定期定額買進的批次（美股的買進手續費照定期定額費率） */
  dca: boolean;
}

/**
 * 畫面上的「市場」分四種：台股／美股／英股／加密貨幣。台股的板別（上市、上櫃、興櫃…）
 * 後端算市值、抓報價、同步時都不看（`portfolio.category_of`：不是 US／UK／CRYPTO 就是
 * 台股），讓人選只是多一個不知道該選哪個的下拉。新增的台股一律存 `TSE`；編輯時
 * 原本的板別照舊送回去（見 `marketOf`）。
 *
 * 美股、英股與加密貨幣以 USD 計價、數量可以有小數。英股只支援倫敦的 USD 交易線
 * （VALU，不是英鎊線 VALL）；美股與英股在配置裡同屬「海外股」。美股、英股的成本含
 * 買進手續費（英股 0.15%；美股個股 0.08%、ETF 每批 3 美元）：彙總塊的手續費與含費
 * 均價打後端 `/api/holdings/preview`，前端不算費率、也不判斷是不是 ETF。
 */
type Kind = 'TW' | 'US' | 'UK' | 'CRYPTO';
const KINDS: { value: Kind; label: string }[] = [
  { value: 'TW', label: '台股' },
  { value: 'US', label: '美股' },
  { value: 'UK', label: '英股' },
  { value: 'CRYPTO', label: '加密貨幣' },
];
const kindOf = (market: string | undefined): Kind => {
  const m = (market ?? '').trim().toUpperCase();
  return m === 'US' || m === 'UK' || m === 'CRYPTO' ? m : 'TW';
};

const newLot = (): DraftLot => ({
  key: Math.random().toString(36).slice(2, 9),
  shares: '',
  cost: '',
  broker: '',
  dca: false,
});

// 千分位跟這個視窗裡其他數字欄一樣（累積已領股利、下面的彙總塊）
const toDraft = (lots: Lot[]): DraftLot[] =>
  lots.length
    ? lots.map((l) => ({
        ...newLot(),
        shares: l.shares ? groupDigits(String(l.shares)) : '',
        cost: l.cost == null ? '' : groupDigits(String(l.cost)),
        broker: l.broker ?? '',
        dca: Boolean(l.dca),
      }))
    : [newLot()];

interface Props {
  row: StockRow | null;
  onClose: () => void;
  onSave: (payload: Record<string, unknown>) => Promise<void>;
}

/**
 * 新增／編輯持股（批次編輯器）。記一筆是「記帳」，這裡是直接改持倉數字 ——
 * 多券商的批次（lot.broker）只能在這裡標。
 *
 * 560px：市場（台股／美股／英股／加密貨幣）→ 代碼｜名稱 → 持有部位（每批 股數／成本價／
 * 券商，髮絲線分隔的列，不套外框）→「更多」（累積已領股利，新增時很少用到）→
 * 平均成本（彙總塊，在操作列正上方）。
 *
 * 股數只有一格（不分張數／零股）：跟記一筆的交易分頁一樣，張數寫在彙總塊裡。
 * 新的一批是空的 —— 以前預設 1 張，只打代碼就存會多出一筆成本 0 的 1,000 股。
 */
export default function StockModal({ row, onClose, onSave }: Props) {
  const base = useId().replace(/:/g, '');
  const formId = `stock-${base}`;
  const [symbol, setSymbol] = useState(row?.symbol ?? '');
  const [name, setName] = useState(row?.name ?? '');
  const [kind, setKind] = useState<Kind>(kindOf(row?.market));
  const foreign = kind !== 'TW';
  const crypto = kind === 'CRYPTO';
  const uk = kind === 'UK';
  // 成本含買進手續費的市場
  const feed = kind === 'UK' || kind === 'US';
  // 編輯台股時保留原本的板別（OTC、ESB…）；其餘台股一律 TSE
  const marketOf = (k: Kind) => (k !== 'TW' ? k : row && kindOf(row.market) === 'TW' ? row.market : 'TSE');
  const priced = { currency: foreign ? 'USD' : 'TWD', category: crypto ? 'crypto' : foreign ? 'usStock' : 'stock' };
  const [dividends, setDividends] = useState(groupDigits(String(row?.dividends ?? 0)));
  const [lots, setLots] = useState<DraftLot[]>(() => toDraft(row?.lots ?? []));
  const [busy, setBusy] = useState(false);
  const { err, setErr, errorFor, clearErr } = useFieldError();
  const options = useBrokerOptions();
  // 手機每一批是一張自己的白面，欄名跟著每一批寫（共用的欄名列捲走就看不到了）
  const narrow = useIsMobile();

  // 券商欄顯示**名稱**（永豐），不是內部代碼（sinopac）—— 同一批 lot 在記一筆的
  // 批次清單就是名稱，兩個視窗不該長不一樣。清單是非同步來的，所以在它到了之後
  // 才改寫草稿；認不出來的代碼原樣留著（CLAUDE.md：不要「清理」掉）。
  // 空字串＝未指定要保持空字串：轉成「未指定」會把一批受保護的未標記 lot
  // 變成標了一個認不出的券商，違反同步規則 3。
  useEffect(() => {
    if (!options.length) return;
    const byCode = new Map(options.map((o) => [o.code, o.label]));
    setLots((prev) =>
      prev.map((l) => (l.broker && byCode.has(l.broker) ? { ...l, broker: byCode.get(l.broker)! } : l)),
    );
  }, [options]);

  // 券商不算：上面那段會自己把代碼改寫成名稱
  const dirty = useDirty([symbol, name, dividends, lots.map((l) => [l.shares, l.cost, l.dca])]);

  /*
   * 手機：× 就在拇指滑過的地方，一按整批 400 股就沒了。移除後原位留一列「復原」，
   * 5 秒或動了別的東西才收掉；空白的批次沒東西好復原，直接移除。
   */
  const [removed, setRemoved] = useState<{ lot: DraftLot; at: number } | null>(null);
  useEffect(() => {
    if (!removed) return;
    const t = window.setTimeout(() => setRemoved(null), 5000);
    return () => window.clearTimeout(t);
  }, [removed]);
  const lotsRef = useRef<HTMLElement>(null);
  /** 下一次畫完之後要拿到焦點的那一格（新的一批的股數、「復原」） */
  const focusNext = useRef<string | null>(null);
  useEffect(() => {
    const want = focusNext.current;
    focusNext.current = null;
    if (want) lotsRef.current?.querySelector<HTMLElement>(want)?.focus();
  });
  const removeLot = (lot: DraftLot) => {
    const at = lots.indexOf(lot);
    setLots((p) => (p.length > 1 ? p.filter((x) => x.key !== lot.key) : p));
    if (!narrow) return;
    const filled = num(lot.shares) > 0 || num(lot.cost) > 0;
    setRemoved(filled ? { lot, at } : null);
    focusNext.current = filled ? '.mx-lot-undo button' : `[data-lot="${Math.min(at, lots.length - 2)}"] .mf-lot-remove`;
  };
  const undoRemove = () => {
    if (!removed) return;
    setLots((p) => [...p.slice(0, removed.at), removed.lot, ...p.slice(removed.at)]);
    focusNext.current = `[data-lot="${removed.at}"] .mf-lot-remove`;
    setRemoved(null);
  };
  const addLot = () => {
    if (narrow) {
      setRemoved(null);
      focusNext.current = `[data-lot="${lots.length}"] input`;
    }
    setLots((p) => [...p, newLot()]);
  };

  const patch = <K extends keyof DraftLot>(key: string, field: K, value: DraftLot[K]) =>
    setLots((prev) => prev.map((l) => (l.key === key ? { ...l, [field]: value } : l)));
  const undoRow = (at: number) =>
    removed?.at === at && (
      <div className="mx-lot-undo" role="status">
        <span>
          已移除 <span className="num">{removed.lot.shares || '0'}</span> {crypto ? '' : '股'}
        </span>
        <button type="button" className="fm-link" onClick={undoRemove}>
          復原
        </button>
      </div>
    );

  // 美股、英股的買進手續費。body 放代碼（美股要分 ETF）、股數、成本價與券商（費率依券商）
  const feeSymbol = symbol.trim().toUpperCase();
  const previewBody = useMemo(() => {
    if (!feed) return null;
    const priced = lots
      .map((l) => ({ shares: num(l.shares), cost: num(l.cost), broker: l.broker.trim(), dca: l.dca }))
      .filter((l) => l.shares > 0);
    return priced.length ? { market: kind, symbol: feeSymbol, lots: priced } : null;
  }, [feed, kind, feeSymbol, lots]);
  const { pv, pvErr } = usePreview<HoldingPreview>(previewBody, (body, signal) => api.previewHolding(body, signal));
  const feeAmount = (n: number | undefined) => (pv && n != null ? ccyAmount(n, 'USD') : '—');

  const totalShares = lots.reduce((a, l) => a + num(l.shares), 0);
  const totalCost = lots.reduce((a, l) => a + num(l.shares) * num(l.cost), 0);
  const avg = totalShares ? totalCost / totalShares : 0;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    if (!symbol.trim()) {
      setErr({ field: 'symbol', message: crypto ? '請填寫幣種' : '請填寫股票代碼' });
      return;
    }
    // 美股代碼、幣種一律大寫（後端也會轉，這裡先轉讓名稱預設值一致）
    const code = foreign ? symbol.trim().toUpperCase() : symbol.trim();
    const payload = {
      symbol: code,
      name: name.trim() || code,
      market: marketOf(kind),
      dividends: num(dividends),
      lots: lots
        .map((l) => ({
          shares: num(l.shares),
          cost: num(l.cost),
          broker: l.broker.trim(),
          dca: l.dca,
        }))
        .filter((l) => l.shares > 0),
    };
    if (payload.lots.length === 0) {
      setErr({ field: '', message: crypto ? '請填寫持有數量：至少一批的數量要大於 0' : '請填寫持有股數：至少一批的股數要大於 0' });
      return;
    }
    setBusy(true);
    setErr(null);
    try {
      await onSave(payload);
    } catch (e2) {
      setErr({ field: '', message: e2 instanceof Error ? e2.message : '儲存失敗' });
    } finally {
      // 成功時 App 會關 modal；409 衝突處理完不關、也不 throw，要解掉 busy
      setBusy(false);
    }
  };

  const brokersId = `${base}-brokers`;
  const lotsTitle = `${base}-lots`;
  const qtyName = crypto ? '數量' : '股數';

  return (
    <Modal
      title={row ? '編輯持股' : '新增持股'}
      maxWidth={560}
      className="mf-modal rx-stock"
      dirty={dirty}
      busy={busy}
      onClose={onClose}
      footer={<FormFooter formId={formId} busy={busy} label="儲存" />}
    >
      <form id={formId} className="rec-form" onSubmit={submit} noValidate aria-label="持股">
        <datalist id={brokersId}>
          {options.map((o) => (
            <option key={o.code} value={o.label} />
          ))}
        </datalist>

        <Field label="市場" kind="group">
          <FormSegmented<Kind> options={KINDS} value={kind} onChange={setKind} />
        </Field>

        <Cells>
          <div className="rec-grid-2">
            <Field label={crypto ? '幣種' : '股票代碼'} error={errorFor('symbol')}>
              <TextInput
                mono
                value={symbol}
                onChange={(e) => {
                  setSymbol(e.target.value);
                  clearErr('symbol');
                }}
                placeholder={crypto ? '例如 BTC' : uk ? '例如 VALU' : foreign ? '例如 AAPL' : '例如 2330'}
                autoFocus={!row}
              />
            </Field>
            <Field label="名稱" aside={<span title="留空會用行情 API 回傳的名稱">可留空</span>}>
              <TextInput
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder={
                  crypto ? '例如 比特幣' : uk ? '例如 Vanguard FTSE Global All-Cap' : foreign ? '例如 Apple' : '例如 台積電'
                }
              />
            </Field>
          </div>
        </Cells>

        <section ref={lotsRef} className="mf-lots" aria-labelledby={lotsTitle}>
          <div className="mf-lots-head">
            <span id={lotsTitle} className="fm-label">
              持有部位
            </span>
            <span className="fm-aside">
              <span className="num">{lots.length}</span> 批
            </span>
          </div>
          <div className="mf-lot mf-lot-cols" aria-hidden="true">
            <span>{qtyName}</span>
            <span>{foreign ? '成本價（USD）' : '成本價'}</span>
            <span>{foreign ? '券商／平台' : '券商'}</span>
            <span />
          </div>
          {lots.map((l, i) => {
            const n = `第 ${i + 1} 批`;
            return (
              <Fragment key={l.key}>
                {undoRow(i)}
                <div className="mf-lot" data-lot={i} role="group" aria-label={n}>
                  {narrow && (
                    <div className="mx-lot-names" aria-hidden="true">
                      <b>{n}</b>
                      <span>{qtyName}</span>
                      <span>{foreign ? '成本價（USD）' : '成本價'}</span>
                      <span>{foreign ? '券商／平台' : '券商'}</span>
                    </div>
                  )}
                  {narrow ? (
                    <>
                      <AmountInput
                        inputMode={foreign ? 'decimal' : 'numeric'}
                        aria-label={`${n} ${qtyName}`}
                        value={l.shares}
                        onText={(v) => {
                          patch(l.key, 'shares', v);
                          clearErr('');
                        }}
                        placeholder="0"
                      />
                      <AmountInput
                        aria-label={`${n} 成本價`}
                        value={l.cost}
                        onText={(v) => patch(l.key, 'cost', v)}
                        placeholder="0"
                      />
                    </>
                  ) : (
                    <>
                      <NumberInput
                        inputMode={foreign ? 'decimal' : 'numeric'}
                        aria-label={`${n} ${qtyName}`}
                        value={l.shares}
                        onChange={(e) => {
                          patch(l.key, 'shares', e.target.value);
                          clearErr('');
                        }}
                        onBlur={() => patch(l.key, 'shares', groupDigits(l.shares))}
                        placeholder={foreign ? '0' : '1 張 = 1,000'}
                      />
                      <NumberInput
                        aria-label={`${n} 成本價`}
                        value={l.cost}
                        onChange={(e) => patch(l.key, 'cost', e.target.value)}
                        onBlur={() => patch(l.key, 'cost', groupDigits(l.cost))}
                        placeholder="每股成本"
                      />
                    </>
                  )}
                  <TextInput
                    aria-label={`${n} 券商`}
                    value={l.broker}
                    onChange={(e) => patch(l.key, 'broker', e.target.value)}
                    placeholder="未指定"
                    list={brokersId}
                  />
                  <IconButton
                    label={`移除${n}`}
                    icon="remove"
                    className="mf-lot-remove"
                    disabled={lots.length <= 1}
                    title={lots.length <= 1 ? '至少要留一批' : undefined}
                    onClick={() => removeLot(l)}
                  />
                  {/* 只有美股有定期定額的費率（英股沒有；台股成本不含手續費） */}
                  {kind === 'US' && (
                    <label className="mf-check" style={{ gridColumn: '1 / -1' }}>
                      <input
                        type="checkbox"
                        className="mf-checkbox"
                        checked={l.dca}
                        onChange={(e) => patch(l.key, 'dca', e.target.checked)}
                        aria-label={`${n} 定期定額`}
                      />
                      <span>定期定額買進（手續費照券商的定期定額費率）</span>
                    </label>
                  )}
                </div>
              </Fragment>
            );
          })}
          {undoRow(lots.length)}
          {narrow ? (
            <button type="button" className="rx-add-row" aria-label="＋ 加一批" onClick={addLot}>
              <Icon name="plus" />
              加一批
            </button>
          ) : (
            <button type="button" className="rx-add-row" onClick={addLot}>
              ＋ 加一批
            </button>
          )}
          <p className="fm-hint rx-lots-hint">券商留空＝未指定，同步時不會動這一批。</p>
        </section>


        <Disclosure summary="累積已領股利" defaultOpen={Boolean(row?.dividends)}>
          <Field label={foreign ? '累積已領股利（台幣）' : '累積已領股利（元）'}>
            <NumberInput
              value={dividends}
              onChange={(e) => setDividends(e.target.value)}
              onBlur={() => setDividends(groupDigits)}
            />
          </Field>
        </Disclosure>

        <SummaryBlock
          label={feed ? '平均成本（含手續費）' : '平均成本'}
          value={
            // 還沒填股數 = 沒有平均成本可講，不是 0 元
            totalShares <= 0
              ? '—'
              : feed
                ? pv
                  ? holdingPrice(pv.avgCost, priced)
                  : '—'
                : foreign
                  ? holdingPrice(avg, priced)
                  : twdPrice(avg)
          }
          detail={
            narrow && totalShares <= 0 ? (
              `填好${qtyName}與成本價後試算`
            ) : foreign ? (
              <>
                合計 <span className="num">{holdingQty(totalShares, priced)}</span>
                {crypto ? '' : ' 股'}
              </>
            ) : (
              <>
                合計 <span className="num">{money(totalShares)}</span> 股
                <span className="rx-sheets">
                  （<span className="num">{sheetsDecimal(totalShares, 3)}</span> 張）
                </span>
              </>
            )
          }
        >
          {narrow && totalShares <= 0 ? null : (
            <>
              {feed && (
                <>
                  <div className="fm-summary-row">
                    <span>成交金額</span>
                    <span className="num fm-summary-num">{feeAmount(pv?.amount)}</span>
                  </div>
                  <div className="fm-summary-row">
                    <span>買進手續費 · {pv?.feeNote ?? '—'}</span>
                    <span className="num fm-summary-num">{feeAmount(pv?.fee)}</span>
                  </div>
                </>
              )}
              <div className="fm-summary-row">
                <span>總成本</span>
                <span className="num fm-summary-num">
                  {totalShares <= 0
                    ? '—'
                    : feed
                      ? feeAmount(pv?.total)
                      : foreign
                        ? ccyAmount(totalCost, 'USD')
                        : twdMoney(totalCost)}
                </span>
              </div>
              {feed && pvErr && <div className="fm-summary-row">試算失敗：{pvErr}</div>}
            </>
          )}
        </SummaryBlock>

        <FormError>{err && !err.field ? err.message : ''}</FormError>
      </form>
    </Modal>
  );
}
