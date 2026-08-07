import { useEffect, useState } from 'react';
import { api } from '../api';
import type { BrokerOption, Lot, StockRow } from '../types';
import { money, price } from '../format';
import * as Dialog from 'radix-ui/dialog';
import Modal from './Modal';
import IconButton from './IconButton';

interface DraftLot {
  key: string;
  sheets: string;
  odd: string;
  cost: string;
  broker: string;
}

const toDraft = (lots: Lot[]): DraftLot[] =>
  (lots.length ? lots : [{ shares: 1000, cost: 0 }]).map((l, i) => ({
    key: `${i}-${Math.random().toString(36).slice(2, 7)}`,
    sheets: String(Math.floor((l.shares || 0) / 1000)),
    odd: String(Math.round((l.shares || 0) % 1000)),
    cost: String(l.cost ?? ''),
    broker: l.broker ?? '',
  }));

const num = (v: string): number => {
  const n = Number(String(v).replace(/,/g, '').trim());
  return Number.isFinite(n) ? n : 0;
};

interface Props {
  row: StockRow | null;
  onClose: () => void;
  onSave: (payload: Record<string, unknown>) => Promise<void>;
}

export default function StockModal({ row, onClose, onSave }: Props) {
  const [symbol, setSymbol] = useState(row?.symbol ?? '');
  const [name, setName] = useState(row?.name ?? '');
  const [market, setMarket] = useState(row?.market ?? 'TSE');
  const [dividends, setDividends] = useState(String(row?.dividends ?? 0));
  const [lots, setLots] = useState<DraftLot[]>(toDraft(row?.lots ?? []));
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [options, setOptions] = useState<BrokerOption[]>([]);

  useEffect(() => {
    void api
      .brokers()
      .then((r) => setOptions(r.suggestions))
      .catch(() => setOptions([]));
  }, []);

  const patch = (key: string, field: keyof DraftLot, value: string) =>
    setLots((prev) => prev.map((l) => (l.key === key ? { ...l, [field]: value } : l)));

  const totalShares = lots.reduce((a, l) => a + num(l.sheets) * 1000 + num(l.odd), 0);
  const totalCost = lots.reduce(
    (a, l) => a + (num(l.sheets) * 1000 + num(l.odd)) * num(l.cost),
    0,
  );
  const avg = totalShares ? totalCost / totalShares : 0;

  const submit = async () => {
    if (!symbol.trim()) {
      setErr('請填寫股票代碼');
      return;
    }
    const payload = {
      symbol: symbol.trim(),
      name: name.trim() || symbol.trim(),
      market,
      dividends: num(dividends),
      lots: lots
        .map((l) => ({
          shares: num(l.sheets) * 1000 + num(l.odd),
          cost: num(l.cost),
          broker: l.broker.trim(),
        }))
        .filter((l) => l.shares > 0),
    };
    if (payload.lots.length === 0) {
      setErr('至少要有一筆有效的持有部位');
      return;
    }
    setBusy(true);
    setErr('');
    try {
      await onSave(payload);
    } catch (e) {
      setErr(e instanceof Error ? e.message : '儲存失敗');
    } finally {
      // 成功時 App 會關 modal；409 衝突處理完不關、也不 throw，要解掉 busy
      setBusy(false);
    }
  };

  return (
    <Modal
      title={row ? '編輯持股' : '新增持股'}
      description="可分批輸入不同成本，自動加權平均。1 張 = 1000 股。"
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
            {busy ? '儲存中…' : '儲存'}
          </button>
        </>
      }
    >
      {err && <div className="notice err">{err}</div>}

      <datalist id="broker-options">
        {options.map((o) => (
          <option key={o.code} value={o.label} />
        ))}
      </datalist>

      <div className="field-row">
        <div className="field">
          <label htmlFor="stock-symbol">股票代碼</label>
          <input
            id="stock-symbol"
            value={symbol}
            onChange={(e) => setSymbol(e.target.value)}
            placeholder="例如 2330"
            autoFocus={!row}
          />
        </div>
        <div className="field">
          <label htmlFor="stock-name">名稱（可留空，會用 API 回傳的名稱）</label>
          <input id="stock-name" value={name} onChange={(e) => setName(e.target.value)} placeholder="例如 台積電" />
        </div>
      </div>

      <div className="field-row">
        <div className="field">
          <label htmlFor="stock-market">市場</label>
          <select id="stock-market" value={market} onChange={(e) => setMarket(e.target.value)}>
            <option value="TSE">上市 TSE</option>
            <option value="OTC">上櫃 OTC</option>
            <option value="ESB">興櫃一般板 ESB</option>
            <option value="TIB">創新板 TIB</option>
            <option value="PSB">興櫃戰略新板 PSB</option>
          </select>
        </div>
        <div className="field">
          <label htmlFor="stock-dividends">累積已領股利（元）</label>
          <input
            id="stock-dividends"
            value={dividends}
            onChange={(e) => setDividends(e.target.value)}
            inputMode="decimal"
          />
        </div>
      </div>

      <div className="field">
        <label>持有部位</label>
        <div className="lot-row" style={{ fontSize: 10.5, color: 'var(--ink-3)', marginBottom: 4 }}>
          <span>張數</span>
          <span>零股</span>
          <span>成本價</span>
          <span>券商</span>
          <span />
        </div>
        {lots.map((l) => (
          <div className="lot-row" key={l.key}>
            <input
              value={l.sheets}
              onChange={(e) => patch(l.key, 'sheets', e.target.value)}
              inputMode="numeric"
            />
            <input
              value={l.odd}
              onChange={(e) => patch(l.key, 'odd', e.target.value)}
              inputMode="numeric"
            />
            <input
              value={l.cost}
              onChange={(e) => patch(l.key, 'cost', e.target.value)}
              inputMode="decimal"
            />
            <input
              value={l.broker}
              onChange={(e) => patch(l.key, 'broker', e.target.value)}
              placeholder="未指定"
              list="broker-options"
            />
            <IconButton
              label="移除批次"
              icon="remove"
              onClick={() => setLots((p) => (p.length > 1 ? p.filter((x) => x.key !== l.key) : p))}
            />
          </div>
        ))}
        <button
          className="btn"
          style={{ marginTop: 4 }}
          onClick={() =>
            setLots((p) => [
              ...p,
              {
                key: Math.random().toString(36).slice(2, 9),
                sheets: '1',
                odd: '0',
                cost: '',
                broker: '',
              },
            ])
          }
        >
          ＋ 加一筆
        </button>
      </div>

      <div className="kv">
        <span>合計持有</span>
        <span>
          {money(totalShares)} 股（{(totalShares / 1000).toFixed(3)} 張）
        </span>
      </div>
      <div className="kv">
        <span>總成本 ／ 平均成本</span>
        <span>
          {money(totalCost)} ／ {price(avg)}
        </span>
      </div>

    </Modal>
  );
}
