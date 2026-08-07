import { useEffect, useMemo, useState } from 'react';
import { api } from '../api';
import type { BrokerOption, CashRow, Lot, StockRow, Trade, TradePreview } from '../types';
import { money, price, sheetLabel, signed, trendClass } from '../format';
import { useBrokerLabel } from '../brokers';
import * as Dialog from 'radix-ui/dialog';
import Modal from './Modal';

/**
 * 記一筆交易（或編輯既有紀錄）。
 *
 * - **股數一律填總股數**（例如 7335），不再拆張／零股；整張可用快捷鈕。
 * - **賣出一定要指定批次。** 新增多批時可同時填多個成本不同的 lot。
 * - **費用試算走後端。** 跨批時費稅依股數比例拆到各流水列。
 * - **可選台幣現金帳戶。** 有選才加減 net。
 * - **編輯**仍是單批；跨批是新記帳才有。
 */

interface Props {
  stocks: StockRow[];
  cash: CashRow[];
  /** 有值 = 編輯模式，表單預填且儲存走 update */
  editing?: Trade | null;
  onClose: () => void;
  onSave: (payload: Record<string, unknown>) => Promise<void>;
}

const today = (): string => {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};

const num = (v: string): number => {
  const n = Number(String(v).replace(/,/g, '').trim());
  return Number.isFinite(n) ? n : 0;
};

/** 顯示在輸入框旁：與 sheetLabel 一致的人話 */
const sharesHint = (shares: number): string => {
  if (shares <= 0) return '';
  return sheetLabel(shares);
};

export default function TradeModal({ stocks, cash, editing, onClose, onSave }: Props) {
  const brokerLabel = useBrokerLabel();
  const [side, setSide] = useState<'buy' | 'sell'>(editing?.side === 'buy' ? 'buy' : 'sell');
  const [date, setDate] = useState(editing?.date || today);
  const [symbol, setSymbol] = useState(editing?.symbol || '');
  const [name, setName] = useState(editing?.name || '');
  const [market, setMarket] = useState('TSE');
  const [lotId, setLotId] = useState(editing?.lotId || '');
  /** 跨批賣出：lotId → 股數字串。新記賣出用；編輯仍走 lotId + sharesText */
  const [alloc, setAlloc] = useState<Record<string, string>>({});
  const [sharesText, setSharesText] = useState(() =>
    editing ? String(Math.round(editing.shares)) : '1000',
  );
  const [priceText, setPriceText] = useState(editing ? String(editing.price) : '');
  const [broker, setBroker] = useState(editing?.broker || '');
  const [feeText, setFeeText] = useState(
    editing && editing.fee != null ? String(editing.fee) : '',
  );
  const [taxText, setTaxText] = useState(
    editing && editing.tax != null ? String(editing.tax) : '',
  );
  const [note, setNote] = useState(editing?.note || '');
  const [cashId, setCashId] = useState(editing?.cashId || '');
  const [options, setOptions] = useState<BrokerOption[]>([]);
  const [pv, setPv] = useState<TradePreview | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');

  const twdCash = useMemo(
    () => cash.filter((c) => (c.currency || 'TWD').toUpperCase() === 'TWD'),
    [cash],
  );

  const isEdit = Boolean(editing?.id);
  const multiSell = side === 'sell' && !isEdit;

  useEffect(() => {
    void api
      .brokers()
      .then((r) => setOptions(r.suggestions))
      .catch(() => setOptions([]));
  }, []);

  const stock = useMemo(() => stocks.find((s) => s.symbol === symbol) ?? null, [stocks, symbol]);
  const lots = stock?.lots ?? [];

  const activeAllocs = useMemo(() => {
    if (!multiSell) return [] as { lotId: string; shares: number; lot: Lot }[];
    return lots
      .map((l) => {
        const id = l.id ?? '';
        return { lotId: id, shares: num(alloc[id] ?? '0'), lot: l };
      })
      .filter((x) => x.lotId && x.shares > 0);
  }, [multiSell, lots, alloc]);

  /** 單一股數欄位上的數字（加減張、快捷、disabled 都以它為準） */
  const typedShares = num(sharesText);

  /** 送出／試算用的總股數：跨批賣出加總各批，其餘用輸入框 */
  const shares = multiSell
    ? activeAllocs.reduce((s, a) => s + a.shares, 0)
    : typedShares;

  const singleLot = lots.find((l) => l.id === lotId) ?? null;

  const pickSymbol = (next: string) => {
    setSymbol(next);
    setLotId('');
    setAlloc({});
    const hit = stocks.find((s) => s.symbol === next);
    if (!hit) return;
    if (hit.hasLivePrice) setPriceText(String(hit.price));
    if (hit.lots.length === 1) {
      const only = hit.lots[0];
      const id = only.id ?? '';
      setLotId(id);
      setBroker(only.broker ?? '');
      if (multiSell && id) {
        setAlloc({ [id]: String(Math.round(only.shares)) });
      }
    }
  };

  const setLotShares = (id: string, value: string) => {
    setAlloc((prev) => ({ ...prev, [id]: value }));
  };

  const fillLot = (l: Lot) => {
    const id = l.id ?? '';
    if (!id) return;
    setLotShares(id, String(Math.round(l.shares)));
    setBroker(l.broker ?? '');
  };

  const fillAllLots = () => {
    const next: Record<string, string> = {};
    for (const l of lots) {
      const id = l.id ?? '';
      if (!id) continue;
      next[id] = String(Math.round(l.shares));
    }
    setAlloc(next);
  };

  const fillSingleLotAll = () => {
    if (!singleLot) return;
    setSharesText(String(Math.round(singleLot.shares)));
  };

  /** 加減整張（1 張 = 1000 股），不低於 0；一律依輸入框，不吃跨批合計 */
  const addSheets = (delta: number) => {
    setSharesText(String(Math.max(0, typedShares + delta * 1000)));
  };

  /** 直接設成 N 張 */
  const setSheets = (n: number) => {
    setSharesText(String(Math.max(0, Math.round(n) * 1000)));
  };

  const exactSheets =
    typedShares > 0 && typedShares % 1000 === 0 ? typedShares / 1000 : null;
  const PRESET_SHEETS = [1, 5, 10] as const;
  /** 已是 0 就不能再減；有股數（含不到一張）都可按，按了至少扣到 0 */
  const canMinusSheet = typedShares > 0;

  const previewBody = useMemo((): Record<string, unknown> | null => {
    if (!symbol.trim() || shares <= 0 || num(priceText) <= 0) return null;
    const base: Record<string, unknown> = {
      side,
      symbol: symbol.trim(),
      price: num(priceText),
      fee: feeText.trim() === '' ? null : num(feeText),
      tax: taxText.trim() === '' ? null : num(taxText),
    };
    if (multiSell) {
      if (activeAllocs.length === 0) return null;
      return {
        ...base,
        lotAllocations: activeAllocs.map((a) => ({ lotId: a.lotId, shares: a.shares })),
      };
    }
    return {
      ...base,
      shares,
      lotId,
    };
  }, [side, symbol, shares, priceText, feeText, taxText, multiSell, activeAllocs, lotId]);

  useEffect(() => {
    if (!previewBody) {
      setPv(null);
      return;
    }
    let alive = true;
    const id = window.setTimeout(() => {
      void api
        .previewTrade(previewBody)
        .then((r) => {
          if (alive) setPv(r);
        })
        .catch(() => {
          if (alive) setPv(null);
        });
    }, 220);
    return () => {
      alive = false;
      window.clearTimeout(id);
    };
  }, [previewBody]);

  const submit = async () => {
    if (!symbol.trim()) {
      setErr('請選擇或填寫股票代碼');
      return;
    }
    if (shares <= 0) {
      setErr(multiSell ? '請至少填一批要賣的股數' : '股數要大於 0');
      return;
    }
    if (num(priceText) <= 0) {
      setErr('請填寫成交價');
      return;
    }
    if (side === 'sell' && !multiSell && !lotId && lots.length !== 1) {
      setErr('請指定要從哪一批賣出');
      return;
    }
    if (multiSell && activeAllocs.length === 0) {
      setErr('請至少指定一批要賣的持有批次');
      return;
    }

    setBusy(true);
    setErr('');
    try {
      const payload: Record<string, unknown> = {
        side,
        date,
        symbol: symbol.trim(),
        name: name.trim(),
        market,
        price: num(priceText),
        cashId: cashId || undefined,
        broker: broker.trim(),
        note: note.trim(),
        fee: feeText.trim() === '' ? null : num(feeText),
        tax: taxText.trim() === '' ? null : num(taxText),
      };
      if (multiSell) {
        payload.lotAllocations = activeAllocs.map((a) => ({
          lotId: a.lotId,
          shares: a.shares,
        }));
      } else {
        payload.shares = shares;
        payload.lotId = lotId;
      }
      await onSave(payload);
    } catch (e) {
      setErr(e instanceof Error ? e.message : '儲存失敗');
    } finally {
      setBusy(false);
    }
  };

  const sell = side === 'sell';
  // 單一欄位旁的提示看輸入框；跨批有 stock 時用合計（該 UI 不會畫這行 label）
  const sharesLabel = sharesHint(multiSell && stock ? shares : typedShares);

  return (
    <Modal
      title={isEdit ? '編輯交易紀錄' : '記一筆交易'}
      description={
        isEdit
          ? '儲存時會先還原這筆對持股／現金的影響，再套用新內容。若持股已被同步改過，可能無法安全編輯。不會對券商下單。'
          : sell
            ? '可同時從多批不同成本賣出；費稅按股數比例拆到各流水。選了台幣帳戶會一併入帳。不會對券商下單。'
            : '紀錄會扣加持倉；若選了台幣現金帳戶，實收／實付會一併加減。不會對券商下單。'
      }
      maxWidth={640}
      onClose={onClose}
      footer={
        <>
          <span className="grow" />
          <Dialog.Close asChild>
            <button className="btn" disabled={busy}>
              取消
            </button>
          </Dialog.Close>
          <button className="btn primary" onClick={submit} disabled={busy}>
            {busy ? '儲存中…' : isEdit ? '儲存修改' : '記錄'}
          </button>
        </>
      }
    >
      {err && <div className="notice err">{err}</div>}

      <datalist id="trade-broker-options">
        {options.map((o) => (
          <option key={o.code} value={o.label} />
        ))}
      </datalist>

      <div className="field-row">
        <div className="field">
          <div id="trade-side-label" className="field-label">
            買賣別
          </div>
          <div className="seg-toggle trade-side-toggle" role="group" aria-labelledby="trade-side-label">
            <button
              type="button"
              className={sell ? 'on down' : ''}
              onClick={() => {
                setSide('sell');
                setAlloc({});
              }}
              disabled={isEdit}
            >
              賣出
            </button>
            <button
              type="button"
              className={!sell ? 'on up' : ''}
              onClick={() => {
                setSide('buy');
                setAlloc({});
              }}
              disabled={isEdit}
            >
              買進
            </button>
          </div>
        </div>
        <div className="field">
          <label htmlFor="trade-date">交易日期</label>
          <input id="trade-date" type="date" value={date} onChange={(e) => setDate(e.target.value)} />
        </div>
      </div>

      {sell ? (
        <div className="field">
          <label htmlFor="trade-sell-symbol">賣出哪一檔</label>
          <select id="trade-sell-symbol" value={symbol} onChange={(e) => pickSymbol(e.target.value)}>
            <option value="">請選擇</option>
            {stocks.map((s) => (
              <option key={s.id} value={s.symbol}>
                {s.name} {s.symbol}（{sheetLabel(s.shares)}）
              </option>
            ))}
          </select>
        </div>
      ) : (
        <div className="field-row">
          <div className="field">
            <label htmlFor="trade-symbol">股票代碼</label>
            <input
              id="trade-symbol"
              value={symbol}
              onChange={(e) => setSymbol(e.target.value)}
              placeholder="例如 2330"
              autoFocus
            />
          </div>
          <div className="field">
            <label htmlFor="trade-name">名稱（新代碼才需要，留空會用 API 名稱）</label>
            <input id="trade-name" value={name} onChange={(e) => setName(e.target.value)} placeholder="例如 台積電" />
          </div>
        </div>
      )}

      {/* 新記賣出：多批配置；編輯仍單選 */}
      {multiSell && stock && (
        <div className="field">
          <div id="trade-lot-label" className="field-label">
            從哪些批次賣出
            {lots.length > 1 && (
              <button
                type="button"
                className="btn ghost"
                style={{ marginLeft: 8, fontSize: 12, padding: '2px 8px' }}
                onClick={fillAllLots}
              >
                全部賣光
              </button>
            )}
          </div>
          <div className="trade-lot-list" aria-labelledby="trade-lot-label">
            {lots.map((l) => {
              const id = l.id ?? '';
              const raw = alloc[id] ?? '';
              const want = num(raw);
              const over = want > l.shares + 1e-6;
              return (
                <div
                  key={id}
                  className={`trade-lot-row${over ? ' over' : ''}`}
                >
                  <div className="trade-lot-meta">
                    <div className="trade-lot-title">
                      成本 {price(l.cost)} · {brokerLabel(l.broker)}
                    </div>
                    <div className="trade-lot-sub">
                      持有 {sheetLabel(l.shares)}
                      {want > 0 && !over && ` · 賣 ${sheetLabel(want)}`}
                      {over && ' · 超過持有量'}
                    </div>
                  </div>
                  <label className="trade-lot-shares">
                    <span>股數</span>
                    <input
                      value={raw}
                      onChange={(e) => setLotShares(id, e.target.value)}
                      inputMode="numeric"
                      placeholder="0"
                    />
                  </label>
                  <button type="button" className="btn ghost" onClick={() => fillLot(l)}>
                    全賣
                  </button>
                </div>
              );
            })}
          </div>
          {activeAllocs.length > 0 && (
            <p className="hint" style={{ marginTop: 8 }}>
              合計賣出 {sheetLabel(shares)}
              {activeAllocs.length > 1 ? ` · ${activeAllocs.length} 批` : ''}
            </p>
          )}
        </div>
      )}

      {sell && isEdit && stock && (
        <div className="field">
          <label htmlFor="trade-lot">從哪一批賣出</label>
          <select id="trade-lot" value={lotId} onChange={(e) => setLotId(e.target.value)}>
            <option value="">請選擇</option>
            {lots.map((l) => (
              <option key={l.id} value={l.id ?? ''}>
                {sheetLabel(l.shares)} · 成本 {price(l.cost)} · {brokerLabel(l.broker)}
              </option>
            ))}
          </select>
        </div>
      )}

      {!sell && (
        <div className="field-row">
          <div className="field">
            <label htmlFor="trade-market">市場</label>
            <select id="trade-market" value={market} onChange={(e) => setMarket(e.target.value)}>
              <option value="TSE">上市 TSE</option>
              <option value="OTC">上櫃 OTC</option>
              <option value="ESB">興櫃一般板 ESB</option>
              <option value="TIB">創新板 TIB</option>
              <option value="PSB">興櫃戰略新板 PSB</option>
            </select>
          </div>
          <div className="field">
            <label htmlFor="trade-broker">券商</label>
            <input
              id="trade-broker"
              value={broker}
              onChange={(e) => setBroker(e.target.value)}
              placeholder="未指定"
              list="trade-broker-options"
            />
          </div>
        </div>
      )}

      {/* 買進／編輯賣出：單一總股數；新記多批賣出已在各批填 */}
      {(!multiSell || !stock) && (
        <div className="field">
          <div className="field-label">
            股數
            {sharesLabel ? (
              <span className="field-inline-hint">（{sharesLabel}）</span>
            ) : null}
          </div>
          <div className="trade-share-input-row">
            <button
              type="button"
              className="btn ghost trade-share-step"
              onClick={() => addSheets(-1)}
              disabled={!canMinusSheet}
              title="減 1 張（1000 股）"
            >
              −1 張
            </button>
            <input
              id="trade-shares"
              value={sharesText}
              onChange={(e) => setSharesText(e.target.value)}
              inputMode="numeric"
              placeholder="例如 1000 或 7335"
              className="trade-share-input"
            />
            <button
              type="button"
              className="btn ghost trade-share-step"
              onClick={() => addSheets(1)}
              title="加 1 張（1000 股）"
            >
              +1 張
            </button>
          </div>
          <div className="trade-share-tools">
            <div className="trade-share-presets" role="group" aria-label="常用張數">
              {PRESET_SHEETS.map((n) => (
                <button
                  key={n}
                  type="button"
                  className={`btn ghost chip${exactSheets === n ? ' on' : ''}`}
                  onClick={() => setSheets(n)}
                >
                  {n} 張
                </button>
              ))}
            </div>
            {sell && isEdit && singleLot && (
              <button type="button" className="btn ghost chip" onClick={fillSingleLotAll}>
                這批全賣（{sheetLabel(singleLot.shares)}）
              </button>
            )}
          </div>
          <p className="hint" style={{ marginTop: 5 }}>
            可直接填總股數（如 7335）。左右調整張、下方一鍵設成整張。
          </p>
        </div>
      )}

      <div className="field-row">
        <div className="field">
          <label htmlFor="trade-price">成交價（每股）</label>
          <input
            id="trade-price"
            value={priceText}
            onChange={(e) => setPriceText(e.target.value)}
            inputMode="decimal"
            placeholder="例如 1105"
          />
        </div>
        <div className="field">
          <label htmlFor="trade-note">備註</label>
          <input id="trade-note" value={note} onChange={(e) => setNote(e.target.value)} placeholder="可留空" />
        </div>
      </div>

      <div className="field-row">
        <div className="field">
          <label htmlFor="trade-fee">手續費（留空自動試算）</label>
          <input id="trade-fee" value={feeText} onChange={(e) => setFeeText(e.target.value)} inputMode="decimal" />
        </div>
        <div className="field">
          <label htmlFor="trade-tax">{sell ? '交易稅（留空自動試算）' : '交易稅（買進不收）'}</label>
          <input
            id="trade-tax"
            value={taxText}
            onChange={(e) => setTaxText(e.target.value)}
            inputMode="decimal"
            disabled={!sell}
          />
        </div>
      </div>

      <div className="field">
        <label htmlFor="trade-cash">{sell ? '實收撥入現金帳戶' : '實付從現金帳戶扣款'}</label>
        <select id="trade-cash" value={cashId} onChange={(e) => setCashId(e.target.value)}>
          <option value="">不調整現金（只改持股）</option>
          {twdCash.map((c) => (
            <option key={c.id} value={c.id}>
              {c.institution} · TWD {money(c.amount)}
            </option>
          ))}
        </select>
        {twdCash.length === 0 ? (
          <p className="hint" style={{ marginTop: 5 }}>
            目前沒有台幣現金帳戶。若要讓總資產跟著交割款變動，請先到現金頁新增一筆。
          </p>
        ) : (
          <p className="hint" style={{ marginTop: 5 }}>
            {sell
              ? '選了才會把實收淨額加進帳戶；不選的話總資產會少掉賣出部位的市值。'
              : '選了才會從帳戶扣實付總額；餘額不足會拒絕記錄。'}
          </p>
        )}
      </div>

      {pv?.warning && <div className="notice err">{pv.warning}</div>}

      {pv && (
        <>
          <div className="kv">
            <span>成交金額</span>
            <span>{money(pv.amount)}</span>
          </div>
          <div className="kv">
            <span>手續費</span>
            <span>
              {money(pv.fee)}
              <span className="pct-in"> ({pv.feeRate.toFixed(3)}%)</span>
            </span>
          </div>
          {sell && (
            <div className="kv">
              <span>交易稅{pv.isEtf && '（ETF 0.1%）'}</span>
              <span>{money(pv.tax)}</span>
            </div>
          )}
          <div className="kv">
            <span>{sell ? '實收淨額' : '實付總額'}</span>
            <span style={{ fontWeight: 600 }}>{money(pv.net)}</span>
          </div>
          {sell && pv.realized !== null && (
            <div className="kv">
              <span>
                已實現損益
                {pv.costBasis != null && `（均成本 ${price(pv.costBasis)}）`}
                {activeAllocs.length > 1 && ` · ${activeAllocs.length} 批`}
              </span>
              <span className={trendClass(pv.realized)}>
                {signed(pv.realized)}
                {pv.realizedPct !== null && (
                  <span className="pct-in"> ({pv.realizedPct.toFixed(2)}%)</span>
                )}
              </span>
            </div>
          )}
        </>
      )}
    </Modal>
  );
}
