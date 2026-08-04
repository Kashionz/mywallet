import { useEffect, useMemo, useState } from 'react';
import { api } from '../api';
import type { BrokerOption, CashRow, StockRow, Trade, TradePreview } from '../types';
import { money, price, sheetLabel, signed, trendClass } from '../format';
import { useBrokerLabel } from '../brokers';
import * as Dialog from 'radix-ui/dialog';
import Modal from './Modal';

/**
 * 記一筆交易（或編輯既有紀錄）。
 *
 * - **賣出一定要選批次。** 減碼是從某一批扣，不是從總池扣。
 * - **費用試算走後端。** 費率在 config.ini。
 * - **可選台幣現金帳戶。** 有選才加減 net。
 * - **編輯**會先反轉舊影響再套用新內容；持股已被同步改掉時後端會拒絕。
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

export default function TradeModal({ stocks, cash, editing, onClose, onSave }: Props) {
  const brokerLabel = useBrokerLabel();
  const [side, setSide] = useState<'buy' | 'sell'>(editing?.side === 'buy' ? 'buy' : 'sell');
  const [date, setDate] = useState(editing?.date || today);
  const [symbol, setSymbol] = useState(editing?.symbol || '');
  const [name, setName] = useState(editing?.name || '');
  const [market, setMarket] = useState('TSE');
  const [lotId, setLotId] = useState(editing?.lotId || '');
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

  // 成交淨額是台幣，只列出 TWD 帳戶避免誤塞外幣
  const twdCash = useMemo(
    () => cash.filter((c) => (c.currency || 'TWD').toUpperCase() === 'TWD'),
    [cash],
  );

  const isEdit = Boolean(editing?.id);

  useEffect(() => {
    void api
      .brokers()
      .then((r) => setOptions(r.suggestions))
      .catch(() => setOptions([]));
  }, []);

  const stock = useMemo(() => stocks.find((s) => s.symbol === symbol) ?? null, [stocks, symbol]);
  const lots = stock?.lots ?? [];
  const lot = lots.find((l) => l.id === lotId) ?? null;
  const shares = num(sheets) * 1000 + num(odd);

  /** 選定商品：帶入現價當預設成交價，只有一批就順便選好。 */
  const pickSymbol = (next: string) => {
    setSymbol(next);
    setLotId('');
    const hit = stocks.find((s) => s.symbol === next);
    if (!hit) return;
    if (hit.hasLivePrice) setPriceText(String(hit.price));
    if (hit.lots.length === 1) {
      setLotId(hit.lots[0].id ?? '');
      setBroker(hit.lots[0].broker ?? '');
    }
  };

  const pickLot = (id: string) => {
    setLotId(id);
    const hit = lots.find((l) => l.id === id);
    if (hit) setBroker(hit.broker ?? '');
  };

  /** 把這批全部賣掉。減碼最常見的終點就是「這批清掉」。 */
  const fillAll = () => {
    if (!lot) return;
    setSheets(String(Math.floor(lot.shares / 1000)));
    setOdd(String(Math.round(lot.shares % 1000)));
  };

  // 輸入停下來才試算。本機後端很快，但每個按鍵都打一次沒有意義
  useEffect(() => {
    if (!symbol.trim() || shares <= 0 || num(priceText) <= 0) {
      setPv(null);
      return;
    }
    let alive = true;
    const id = window.setTimeout(() => {
      void api
        .previewTrade({
          side,
          symbol: symbol.trim(),
          shares,
          price: num(priceText),
          lotId,
          fee: feeText.trim() === '' ? null : num(feeText),
          tax: taxText.trim() === '' ? null : num(taxText),
        })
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
  }, [side, symbol, shares, priceText, lotId, feeText, taxText]);

  const submit = async () => {
    if (!symbol.trim()) {
      setErr('請選擇或填寫股票代碼');
      return;
    }
    if (shares <= 0) {
      setErr('股數要大於 0');
      return;
    }
    if (num(priceText) <= 0) {
      setErr('請填寫成交價');
      return;
    }
    if (side === 'sell' && !lotId && lots.length !== 1) {
      setErr('請指定要從哪一批賣出');
      return;
    }

    setBusy(true);
    setErr('');
    try {
      await onSave({
        side,
        date,
        symbol: symbol.trim(),
        name: name.trim(),
        market,
        shares,
        price: num(priceText),
        lotId,
        cashId: cashId || undefined,
        broker: broker.trim(),
        note: note.trim(),
        fee: feeText.trim() === '' ? null : num(feeText),
        tax: taxText.trim() === '' ? null : num(taxText),
      });
    } catch (e) {
      setErr(e instanceof Error ? e.message : '儲存失敗');
    } finally {
      // 成功時 App 會關 modal；409 衝突處理完不關、也不 throw，要解掉 busy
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
          : '紀錄會扣加持倉；若選了台幣現金帳戶，實收／實付會一併加減。不會對券商下單。'
      }
      maxWidth={620}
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
          <div className="seg-toggle">
            <button className={sell ? 'on' : ''} onClick={() => setSide('sell')}>
              賣出
            </button>
            <button className={!sell ? 'on' : ''} onClick={() => setSide('buy')}>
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

      {sell && stock && (
        <div className="field">
          <label>從哪一批賣出</label>
          <select value={lotId} onChange={(e) => pickLot(e.target.value)}>
            <option value="">請選擇</option>
            {lots.map((l) => (
              <option key={l.id} value={l.id ?? ''}>
                {sheetLabel(l.shares)} · 成本 {price(l.cost)} · {brokerLabel(l.broker)}
              </option>
            ))}
          </select>
          {lots.length > 1 && (
            <p className="hint" style={{ marginTop: 5 }}>
              一筆紀錄只會扣一批。要跨批賣出請分開記錄，否則券商標記會對不上庫存。
            </p>
          )}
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

      <div className="field-row">
        <div className="field">
          <label>成交價（每股，不含手續費）</label>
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
          <label>{sell ? '證交稅（留空自動試算）' : '證交稅（買進不收）'}</label>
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

      {sell && lot && (
        <button className="btn" style={{ marginBottom: 12 }} onClick={fillAll}>
          這批全部賣出（{sheetLabel(lot.shares)}）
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
              {/* 20 元最低收費會讓小額交易的實際費率遠高於 0.1425%，
                  這是減碼時最容易忽略的成本 */}
              <span className="pct-in"> ({pv.feeRate.toFixed(3)}%)</span>
            </span>
          </div>
          {sell && (
            <div className="kv">
              <span>證交稅{pv.isEtf && '（ETF 0.1%）'}</span>
              <span>{money(pv.tax)}</span>
            </div>
          )}
          <div className="kv">
            <span>{sell ? '實收淨額' : '實付總額'}</span>
            <span style={{ fontWeight: 600 }}>{money(pv.net)}</span>
          </div>
          {sell && pv.realized !== null && (
            <div className="kv">
              <span>已實現損益（成本 {price(pv.costBasis)}）</span>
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
