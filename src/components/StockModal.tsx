import { useEffect, useId, useState, type FormEvent } from 'react';
import type { Lot, StockRow } from '../types';
import { ccyAmount, holdingPrice, holdingQty, money, twdMoney, twdPrice } from '../format';
import { useBrokerOptions } from '../brokers';
import Modal from './Modal';
import IconButton from './IconButton';
import { Field, NumberInput, Select, SummaryBlock, TextInput } from './form';
import { FormError, FormFooter } from './modals/parts';
import { groupDigits, num } from './record/recordUtils';
import { useIsMobile } from '../hooks/useMediaQuery';

interface DraftLot {
  key: string;
  sheets: string;
  odd: string;
  cost: string;
  broker: string;
}

/**
 * 美股與加密貨幣：以 USD 計價、數量可以有小數，沒有「張」。草稿把整個數量放在
 * `odd`、`sheets` 固定 0，送出時 `sheets × 1000 + odd` 兩種市場同一條算式。
 */
const FOREIGN_MARKETS = ['US', 'CRYPTO'];
const isForeign = (market: string) => FOREIGN_MARKETS.includes(market);

const toDraft = (lots: Lot[], foreign: boolean): DraftLot[] =>
  (lots.length ? lots : [{ shares: foreign ? 0 : 1000, cost: 0 }]).map((l, i) => ({
    key: `${i}-${Math.random().toString(36).slice(2, 7)}`,
    sheets: foreign ? '0' : String(Math.floor((l.shares || 0) / 1000)),
    odd: foreign ? (l.shares ? String(l.shares) : '') : String(Math.round((l.shares || 0) % 1000)),
    // 千分位跟這個視窗裡其他數字欄一樣（累積已領股利、下面的彙總塊）
    cost: l.cost == null ? '' : groupDigits(String(l.cost)),
    broker: l.broker ?? '',
  }));

/** 換市場時把數量搬到另一種格式（張＋零股 ⇄ 一個數量），不讓已經填的股數消失 */
const convertDraft = (lots: DraftLot[], toForeign: boolean): DraftLot[] =>
  lots.map((l) => {
    const shares = num(l.sheets) * 1000 + num(l.odd);
    return toForeign
      ? { ...l, sheets: '0', odd: shares ? String(shares) : '' }
      : { ...l, sheets: String(Math.floor(shares / 1000)), odd: String(Math.round(shares % 1000)) };
  });

const MARKETS = [
  { value: 'TSE', label: '上市 TSE' },
  { value: 'OTC', label: '上櫃 OTC' },
  { value: 'ESB', label: '興櫃一般板 ESB' },
  { value: 'TIB', label: '創新板 TIB' },
  { value: 'PSB', label: '興櫃戰略新板 PSB' },
  { value: 'US', label: '美股（USD）' },
  { value: 'CRYPTO', label: '加密貨幣（USD）' },
];

interface Props {
  row: StockRow | null;
  onClose: () => void;
  onSave: (payload: Record<string, unknown>) => Promise<void>;
}

/**
 * 新增／編輯持股（批次編輯器）。記一筆是「記帳」，這裡是直接改持倉數字 ——
 * 多券商的批次（lot.broker）只能在這裡標。
 *
 * 560px：代碼｜名稱 → 市場｜累積已領股利 → 持有部位（每批 張數／零股／成本價／券商）
 * → 平均成本（彙總塊）。
 */
export default function StockModal({ row, onClose, onSave }: Props) {
  const base = useId().replace(/:/g, '');
  const formId = `stock-${base}`;
  const [symbol, setSymbol] = useState(row?.symbol ?? '');
  const [name, setName] = useState(row?.name ?? '');
  const [market, setMarket] = useState(row?.market ?? 'TSE');
  const foreign = isForeign(market);
  const crypto = market === 'CRYPTO';
  const priced = { currency: foreign ? 'USD' : 'TWD', category: crypto ? 'crypto' : foreign ? 'usStock' : 'stock' };
  const [dividends, setDividends] = useState(groupDigits(String(row?.dividends ?? 0)));
  const [lots, setLots] = useState<DraftLot[]>(() => toDraft(row?.lots ?? [], isForeign(row?.market ?? 'TSE')));

  const changeMarket = (next: string) => {
    if (isForeign(next) !== foreign) setLots((prev) => convertDraft(prev, isForeign(next)));
    setMarket(next);
  };
  const [busy, setBusy] = useState(false);
  // `field` 有值 = 這則錯誤屬於某一格；空字串 = 整張表單的錯，畫在最下面
  const [err, setErr] = useState<{ field: string; message: string } | null>(null);

  const errorFor = (field: string) => (err?.field === field ? err.message : undefined);
  /** 改動某一格就把那一格的錯誤收掉 */
  const clearErr = (field: string) => setErr((cur) => (cur?.field === field ? null : cur));
  const options = useBrokerOptions();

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

  const patch = (key: string, field: keyof DraftLot, value: string) =>
    setLots((prev) => prev.map((l) => (l.key === key ? { ...l, [field]: value } : l)));

  const totalShares = lots.reduce((a, l) => a + num(l.sheets) * 1000 + num(l.odd), 0);
  const totalCost = lots.reduce(
    (a, l) => a + (num(l.sheets) * 1000 + num(l.odd)) * num(l.cost),
    0,
  );
  const avg = totalShares ? totalCost / totalShares : 0;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    if (!symbol.trim()) {
      setErr({ field: 'symbol', message: '請填寫股票代碼' });
      return;
    }
    // 美股代碼、幣種一律大寫（後端也會轉，這裡先轉讓名稱預設值一致）
    const code = foreign ? symbol.trim().toUpperCase() : symbol.trim();
    const payload = {
      symbol: code,
      name: name.trim() || code,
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
      setErr({ field: '', message: '至少要有一筆有效的持有部位' });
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
  // 手機把每一批折成兩列（張數／零股／成本價，然後券商整寬）：五格並排在 354px
  // 內每格只剩 50–100px，成本價會被截成「1,06…」。券商那一列沒有欄名在上面對齊，
  // 所以改由 placeholder 說明它是什麼。
  const narrow = useIsMobile();

  return (
    <Modal
      title={row ? '編輯持股' : '新增持股'}
      description={
        foreign
          ? `可分批輸入不同成本，自動加權平均。成本以 USD 計，報價來自 ${crypto ? 'Binance' : 'Yahoo Finance'}，以即時匯率換成台幣。`
          : '可分批輸入不同成本，自動加權平均。1 張 = 1000 股。'
      }
      maxWidth={560}
      className="mf-modal"
      onClose={onClose}
      footer={<FormFooter formId={formId} busy={busy} label="儲存" />}
    >
      <form id={formId} className="rec-form" onSubmit={submit} noValidate aria-label="持股">
        <datalist id={brokersId}>
          {options.map((o) => (
            <option key={o.code} value={o.label} />
          ))}
        </datalist>

        <div className="rec-grid-2">
          <Field label="股票代碼" error={errorFor('symbol')}>
            <TextInput
              mono
              value={symbol}
              onChange={(e) => {
                setSymbol(e.target.value);
                clearErr('symbol');
              }}
              placeholder={crypto ? '例如 BTC' : foreign ? '例如 AAPL' : '例如 2330'}
              autoFocus={!row}
            />
          </Field>
          <Field label="名稱" aside={<span title="留空會用行情 API 回傳的名稱">可留空</span>}>
            <TextInput
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder={crypto ? '例如 比特幣' : foreign ? '例如 Apple' : '例如 台積電'}
            />
          </Field>
        </div>

        <div className="rec-grid-2">
          <Field label="市場">
            <Select value={market} onChange={(e) => changeMarket(e.target.value)}>
              {MARKETS.map((m) => (
                <option key={m.value} value={m.value}>
                  {m.label}
                </option>
              ))}
            </Select>
          </Field>
          <Field label={foreign ? '累積已領股利（台幣）' : '累積已領股利（元）'}>
            <NumberInput
              value={dividends}
              onChange={(e) => setDividends(e.target.value)}
              onBlur={() => setDividends(groupDigits)}
            />
          </Field>
        </div>

        <section className="mf-lots" aria-labelledby={lotsTitle}>
          <div className="mf-lots-head">
            <span id={lotsTitle} className="fm-label">
              持有部位
            </span>
            <span className="fm-aside">券商留空＝未指定，同步時不會動這一批</span>
          </div>
          {/* 美股／加密貨幣只有一個數量欄：第一格藏起來、數量跨兩欄，
              格子數不變（手機版的兩行排版靠 nth-child 對位） */}
          <div className={`mf-lot mf-lot-cols${foreign ? ' one-qty' : ''}`} aria-hidden="true">
            {foreign ? (
              <>
                <span className="mf-lot-skip" />
                <span className="mf-lot-qty">{crypto ? '數量' : '股數'}</span>
              </>
            ) : (
              <>
                <span>張數</span>
                <span>零股</span>
              </>
            )}
            <span>{foreign ? '成本價（USD）' : '成本價'}</span>
            <span>{foreign ? '券商／平台' : '券商'}</span>
            <span />
          </div>
          {lots.map((l, i) => {
            const n = `第 ${i + 1} 批`;
            return (
              <div className={`mf-lot${foreign ? ' one-qty' : ''}`} key={l.key} role="group" aria-label={n}>
                {foreign ? (
                  <>
                    <span className="mf-lot-skip" aria-hidden="true" />
                    <NumberInput
                      inputMode="decimal"
                      className="mf-lot-qty"
                      aria-label={`${n} ${crypto ? '數量' : '股數'}`}
                      value={l.odd}
                      onChange={(e) => patch(l.key, 'odd', e.target.value)}
                    />
                  </>
                ) : (
                  <>
                    <NumberInput
                      inputMode="numeric"
                      aria-label={`${n} 張數`}
                      value={l.sheets}
                      onChange={(e) => patch(l.key, 'sheets', e.target.value)}
                    />
                    <NumberInput
                      inputMode="numeric"
                      aria-label={`${n} 零股`}
                      value={l.odd}
                      onChange={(e) => patch(l.key, 'odd', e.target.value)}
                    />
                  </>
                )}
                <NumberInput
                  aria-label={`${n} 成本價`}
                  value={l.cost}
                  onChange={(e) => patch(l.key, 'cost', e.target.value)}
                  onBlur={() => patch(l.key, 'cost', groupDigits(l.cost))}
                />
                <TextInput
                  aria-label={`${n} 券商`}
                  value={l.broker}
                  onChange={(e) => patch(l.key, 'broker', e.target.value)}
                  placeholder={narrow ? (foreign ? '券商／平台（可留空）' : '券商（留空＝未指定）') : '未指定'}
                  list={brokersId}
                />
                <IconButton
                  label={`移除${n}`}
                  icon="remove"
                  className="mf-lot-remove"
                  disabled={lots.length <= 1}
                  title={lots.length <= 1 ? '至少要留一批' : undefined}
                  onClick={() => setLots((p) => (p.length > 1 ? p.filter((x) => x.key !== l.key) : p))}
                />
              </div>
            );
          })}
          <button
            type="button"
            className="fm-link mf-lots-add"
            onClick={() =>
              setLots((p) => [
                ...p,
                {
                  key: Math.random().toString(36).slice(2, 9),
                  sheets: foreign ? '0' : '1',
                  odd: foreign ? '' : '0',
                  cost: '',
                  broker: '',
                },
              ])
            }
          >
            ＋ 加一筆
          </button>
        </section>

        {foreign ? (
          <SummaryBlock
            label="平均成本"
            value={holdingPrice(avg, priced)}
            detail={
              <>
                合計 <span className="num">{holdingQty(totalShares, priced)}</span>
                {crypto ? '' : ' 股'}
              </>
            }
          >
            <div className="fm-summary-row">
              <span>總成本</span>
              <span className="num fm-summary-num">{ccyAmount(totalCost, 'USD')}</span>
            </div>
          </SummaryBlock>
        ) : (
          <SummaryBlock
            label="平均成本"
            value={twdPrice(avg)}
            detail={
              <>
                合計 <span className="num">{money(totalShares)}</span> 股（
                <span className="num">{(totalShares / 1000).toFixed(3)}</span> 張）
              </>
            }
          >
            <div className="fm-summary-row">
              <span>總成本</span>
              <span className="num fm-summary-num">{twdMoney(totalCost)}</span>
            </div>
          </SummaryBlock>
        )}

        <FormError>{err && !err.field ? err.message : ''}</FormError>
      </form>
    </Modal>
  );
}
