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
 * - **賣出一定要指定批次。** 新增多批時可同時勾選多個成本不同的 lot。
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

type LotAlloc = { sheets: string; odd: string };

const today = (): string => {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};

const num = (v: string): number => {
  const n = Number(String(v).replace(/,/g, '').trim());
  return Number.isFinite(n) ? n : 0;
};

const lotShares = (a: LotAlloc | undefined): number =>
  num(a?.sheets ?? '0') * 1000 + num(a?.odd ?? '0');

export default function TradeModal({ stocks, cash, editing, onClose, onSave }: Props) {
  const brokerLabel = useBrokerLabel();
  const [side, setSide] = useState<'buy' | 'sell'>(editing?.side === 'buy' ? 'buy' : 'sell');
  const [date, setDate] = useState(editing?.date || today);
  const [symbol, setSymbol] = useState(editing?.symbol || '');
  const [name, setName] = useState(editing?.name || '');
  const [market, setMarket] = useState('TSE');
  const [lotId, setLotId] = useState(editing?.lotId || '');
  /** 跨批賣出：lotId → 張數／零股。新記賣出用；編輯仍走 lotId + sheets/odd */
  const [alloc, setAlloc] = useState<Record<string, LotAlloc>>({});
  const [sheets, setSheets] = useState(() =>
    editing ? String(Math.floor(editing.shares / 1000)) : '1',
  );
  const [odd, setOdd] = useState(() =>
    editing ? String(Math.round(editing.shares % 1000)) : '0',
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
        return { lotId: id, shares: lotShares(alloc[id]), lot: l };
      })
      .filter((x) => x.lotId && x.shares > 0);
  }, [multiSell, lots, alloc]);

  const shares = multiSell
    ? activeAllocs.reduce((s, a) => s + a.shares, 0)
    : num(sheets) * 1000 + num(odd);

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
        setAlloc({
          [id]: {
            sheets: String(Math.floor(only.shares / 1000)),
            odd: String(Math.round(only.shares % 1000)),
          },
        });
      }
    }
  };

  const setLotAlloc = (id: string, patch: Partial<LotAlloc>) => {
    setAlloc((prev) => {
      const cur = prev[id] ?? { sheets: '0', odd: '0' };
      return { ...prev, [id]: { ...cur, ...patch } };
    });
  };

  const fillLot = (l: Lot) => {
    const id = l.id ?? '';
    if (!id) return;
    setLotAlloc(id, {
      sheets: String(Math.floor(l.shares / 1000)),
      odd: String(Math.round(l.shares % 1000)),
    });
    setBroker(l.broker ?? '');
  };

  const fillAllLots = () => {
    const next: Record<string, LotAlloc> = {};
    for (const l of lots) {
      const id = l.id ?? '';
      if (!id) continue;
      next[id] = {
        sheets: String(Math.floor(l.shares / 1000)),
        odd: String(Math.round(l.shares % 1000)),
      };
    }
    setAlloc(next);
  };

  const fillSingleLotAll = () => {
    if (!singleLot) return;
    setSheets(String(Math.floor(singleLot.shares / 1000)));
    setOdd(String(Math.round(singleLot.shares % 1000)));
  };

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
          <label>買賣別</label>
          <div className="seg-toggle trade-side-toggle">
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
          <label>交易日期</label>
          <input type="date" value={date} onChange={(e) => setDate(e.target.value)} />
        </div>
      </div>

      {sell ? (
        <div className="field">
          <label>賣出哪一檔</label>
          <select value={symbol} onChange={(e) => pickSymbol(e.target.value)}>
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
            <label>股票代碼</label>
            <input
              value={symbol}
              onChange={(e) => setSymbol(e.target.value)}
              placeholder="例如 2330"
              autoFocus
            />
          </div>
          <div className="field">
            <label>名稱（新代碼才需要，留空會用 API 名稱）</label>
            <input value={name} onChange={(e) => setName(e.target.value)} placeholder="例如 台積電" />
          </div>
        </div>
      )}

      {/* 新記賣出：多批配置；編輯仍單選 */}
      {multiSell && stock && (
        <div className="field">
          <label>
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
          </label>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginTop: 6 }}>
            {lots.map((l) => {
              const id = l.id ?? '';
              const a = alloc[id] ?? { sheets: '0', odd: '0' };
              const want = lotShares(a);
              const over = want > l.shares + 1e-6;
              return (
                <div
                  key={id}
                  style={{
                    display: 'grid',
                    gridTemplateColumns: '1fr auto auto auto',
                    gap: 8,
                    alignItems: 'center',
                    padding: '8px 10px',
                    borderRadius: 8,
                    background: 'var(--surface-2, rgba(0,0,0,0.04))',
                    border: over ? '1px solid var(--down)' : '1px solid transparent',
                  }}
                >
                  <div style={{ minWidth: 0 }}>
                    <div style={{ fontSize: 13, fontWeight: 600 }}>
                      成本 {price(l.cost)} · {brokerLabel(l.broker)}
                    </div>
                    <div style={{ fontSize: 11.5, color: 'var(--ink-3)' }}>
                      持有 {sheetLabel(l.shares)}
                      {over && ' · 超過持有量'}
                    </div>
                  </div>
                  <label style={{ fontSize: 11, color: 'var(--ink-3)' }}>
                    張
                    <input
                      style={{ width: 56, marginLeft: 4 }}
                      value={a.sheets}
                      onChange={(e) => setLotAlloc(id, { sheets: e.target.value })}
                      inputMode="numeric"
                    />
                  </label>
                  <label style={{ fontSize: 11, color: 'var(--ink-3)' }}>
                    零股
                    <input
                      style={{ width: 56, marginLeft: 4 }}
                      value={a.odd}
                      onChange={(e) => setLotAlloc(id, { odd: e.target.value })}
                      inputMode="numeric"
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
          <label>從哪一批賣出</label>
          <select value={lotId} onChange={(e) => setLotId(e.target.value)}>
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
            <label>市場</label>
            <select value={market} onChange={(e) => setMarket(e.target.value)}>
              <option value="TSE">上市 TSE</option>
              <option value="OTC">上櫃 OTC</option>
              <option value="ESB">興櫃一般板 ESB</option>
              <option value="TIB">創新板 TIB</option>
              <option value="PSB">興櫃戰略新板 PSB</option>
            </select>
          </div>
          <div className="field">
            <label>券商</label>
            <input
              value={broker}
              onChange={(e) => setBroker(e.target.value)}
              placeholder="未指定"
              list="trade-broker-options"
            />
          </div>
        </div>
      )}

      {/* 買進／編輯賣出：單一股數；新記多批賣出股數已在上面各批填 */}
      {(!multiSell || !stock) && (
        <div className="field-row">
          <div className="field">
            <label>張數</label>
            <input value={sheets} onChange={(e) => setSheets(e.target.value)} inputMode="numeric" />
          </div>
          <div className="field">
            <label>零股</label>
            <input value={odd} onChange={(e) => setOdd(e.target.value)} inputMode="numeric" />
          </div>
        </div>
      )}

      <div className="field-row">
        <div className="field">
          <label>成交價（每股）</label>
          <input
            value={priceText}
            onChange={(e) => setPriceText(e.target.value)}
            inputMode="decimal"
            placeholder="例如 1105"
          />
        </div>
        <div className="field">
          <label>備註</label>
          <input value={note} onChange={(e) => setNote(e.target.value)} placeholder="可留空" />
        </div>
      </div>

      <div className="field-row">
        <div className="field">
          <label>手續費（留空自動試算）</label>
          <input value={feeText} onChange={(e) => setFeeText(e.target.value)} inputMode="decimal" />
        </div>
        <div className="field">
          <label>{sell ? '交易稅（留空自動試算）' : '交易稅（買進不收）'}</label>
          <input
            value={taxText}
            onChange={(e) => setTaxText(e.target.value)}
            inputMode="decimal"
            disabled={!sell}
          />
        </div>
      </div>

      <div className="field">
        <label>{sell ? '實收撥入現金帳戶' : '實付從現金帳戶扣款'}</label>
        <select value={cashId} onChange={(e) => setCashId(e.target.value)}>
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

      {sell && isEdit && singleLot && (
        <button className="btn" style={{ marginBottom: 12 }} onClick={fillSingleLotAll}>
          這批全部賣出（{sheetLabel(singleLot.shares)}）
        </button>
      )}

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
