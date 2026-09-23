import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { api } from '../../api';
import type { CashRow, Lot, StockRow, Trade, TradePreview } from '../../types';
import type { TradePreset } from '../../pages/types';
import { money, pctParen, price, sheetLabel, signed } from '../../format';
import { trendOf } from '../../selectors/holdings';
import { useBrokerLabel, useBrokerOptions } from '../../brokers';
import { Chips, Disclosure, Field, FormSegmented, NumberInput, Select, SummaryBlock, TextInput } from '../form';
import { FormError, PickField } from '../modals/parts';
import { usePreview } from '../modals/usePreview';
import { useIsMobile } from '../../hooks/useMediaQuery';
import StockCombobox from './StockCombobox';
import { groupDigits, localToday, num } from './recordUtils';

/** 表單回報給 RecordModal 的狀態（操作列的「儲存」要跟著 disabled） */
export interface FormState {
  canSubmit: boolean;
  busy: boolean;
}

interface Props {
  /** `<form id>`；操作列的「儲存」用 `form=` 指向它 */
  formId: string;
  stocks: StockRow[];
  cash: CashRow[];
  /** 有值 = 編輯模式，表單預填且儲存走 update */
  editing?: Trade | null;
  /** 新增時預先帶好的買賣別／股票／現金帳戶 */
  preset?: TradePreset;
  /** 打開時把焦點放進第一個要填的欄位（這個分頁在前面時才要） */
  autoFocus?: boolean;
  onSave: (payload: Record<string, unknown>) => Promise<void>;
  onState: (state: FormState) => void;
}

type Side = 'buy' | 'sell';

const MANUAL = '__manual__';
const PRESET_SHEETS = [1, 5, 10] as const;
const MARKETS = [
  { value: 'TSE', label: '上市 TSE' },
  { value: 'OTC', label: '上櫃 OTC' },
  { value: 'ESB', label: '興櫃一般板 ESB' },
  { value: 'TIB', label: '創新板 TIB' },
  { value: 'PSB', label: '興櫃戰略新板 PSB' },
] as const;

/**
 * 記一筆 › 交易（也是「編輯交易」的表單）。
 *
 * 設計稿的版面（桌機）：買賣別｜日期 → 股票 → 股數／成交價／手續費 → 券商 → 預估總金額。
 * 手機的底部彈出照設計稿收成：買賣別（整列）→ 股票 → 股數／成交價（兩欄）→ 券商
 * → 預估總金額；日期與手續費／證交稅讓進「更多」—— 三欄的數字格在 354px 內每格
 * 只剩 110px，而費用本來就寫在「預估總金額（含費 x）」那一行了。手填費用或改過
 * 日期時「更多」會自己展開，摘要也講出來，不會有改了卻看不到的狀況。
 * 舊版 TradeModal 的每一個功能都還在，只是**只在用得到時出現**：
 * - 賣出多批的持股 → 股數那列下面出現「從哪些批次賣出」與「全部賣出」
 * - 賣出 → 證交稅成為第四格（同手續費：自動試算，可「修改」）
 * - 買進一個持股裡沒有的代號 → 股票下面出現名稱／市場
 * - 連動現金帳戶、常用張數、備註 → 「更多」（預設帶了現金帳戶或在編輯時自動展開）
 *
 * 不變條件（跟後端 trade_logic 一致，見 CLAUDE.md「交易紀錄」）：
 * - **股數一律填總股數**；整張用常用張數。
 * - **賣出一定要指定批次。** 多批時明確分配每一批的股數，合計等於股數。
 * - **費用試算走後端** `/api/trades/preview`，前端不算 0.1425%。
 * - 這是記帳：只更新本機持倉與流水帳，**不會對券商下單**。
 */
export default function TradeForm({ formId, stocks, cash, editing, preset, autoFocus, onSave, onState }: Props) {
  const brokerLabel = useBrokerLabel();
  const isEdit = Boolean(editing?.id);
  const [side, setSide] = useState<Side>(
    editing ? (editing.side === 'sell' ? 'sell' : 'buy') : (preset?.side ?? 'buy'),
  );
  const [date, setDate] = useState(editing?.date || localToday);
  const [symbol, setSymbol] = useState(editing?.symbol || '');
  const [name, setName] = useState(editing?.name || '');
  const [market, setMarket] = useState('TSE');
  const [lotId, setLotId] = useState(editing?.lotId || '');
  /** 多批賣出時：lotId → 該批賣出股數。總和必須等於上方股數。 */
  const [alloc, setAlloc] = useState<Record<string, string>>({});
  const [sharesText, setSharesText] = useState(() => (editing ? groupDigits(String(Math.round(editing.shares))) : ''));
  const [priceText, setPriceText] = useState(editing ? groupDigits(String(editing.price)) : '');
  const [broker, setBroker] = useState(editing?.broker || '');
  const [manualBroker, setManualBroker] = useState(false);
  // 手續費／證交稅：預設是後端試算的唯讀值，「修改」之後才是手填（留空 = 仍用試算）。
  // 編輯既有紀錄時沿用舊版行為：帶入當初記的值，視為手填。
  const [feeManual, setFeeManual] = useState(isEdit && editing?.fee != null);
  const [feeText, setFeeText] = useState(editing && editing.fee != null ? String(editing.fee) : '');
  const [taxManual, setTaxManual] = useState(isEdit && editing?.tax != null);
  const [taxText, setTaxText] = useState(editing && editing.tax != null ? String(editing.tax) : '');
  const [note, setNote] = useState(editing?.note || '');
  const [cashId, setCashId] = useState(editing?.cashId || preset?.cashId || '');
  const options = useBrokerOptions();
  const [busy, setBusy] = useState(false);
  // `field` 有值 = 這則錯誤屬於某一格；空字串 = 整張表單的錯，畫在最下面
  const [err, setErr] = useState<{ field: string; message: string } | null>(null);
  const feeInput = useRef<HTMLInputElement>(null);
  const taxInput = useRef<HTMLInputElement>(null);
  const brokerInput = useRef<HTMLInputElement>(null);
  const focusNext = useRef<'fee' | 'tax' | 'broker' | null>(null);
  /** 手機（底部彈出）：日期與費用收進「更多」 */
  const sheet = useIsMobile();
  const [moreOpen, setMoreOpen] = useState(Boolean(preset?.cashId || editing?.cashId || editing?.note));

  const twdCash = useMemo(() => cash.filter((c) => (c.currency || 'TWD').toUpperCase() === 'TWD'), [cash]);

  // 「修改」之後把焦點放進剛變成可編輯的那一格
  useEffect(() => {
    const target = focusNext.current;
    focusNext.current = null;
    if (target === 'fee') feeInput.current?.focus();
    else if (target === 'tax') taxInput.current?.focus();
    else if (target === 'broker') brokerInput.current?.focus();
  });

  const sell = side === 'sell';
  const stock = useMemo(() => stocks.find((s) => s.symbol === symbol.trim()) ?? null, [stocks, symbol]);
  const lots = stock?.lots ?? [];
  const multiSell = sell && !isEdit && lots.length > 1;
  const shares = num(sharesText);

  const activeAllocs = useMemo(() => {
    if (!multiSell) return [] as { lotId: string; shares: number; lot: Lot }[];
    return lots
      .map((l) => {
        const id = l.id ?? '';
        return { lotId: id, shares: num(alloc[id] ?? '0'), lot: l };
      })
      .filter((x) => x.lotId && x.shares > 0);
  }, [multiSell, lots, alloc]);

  const allocatedShares = activeAllocs.reduce((sum, a) => sum + a.shares, 0);
  const hasOverAllocation = activeAllocs.some((a) => a.shares > a.lot.shares + 1e-6);
  const allocationMismatch = multiSell && Math.abs(allocatedShares - shares) > 1e-6;
  const singleLot = lots.find((l) => l.id === lotId) ?? (lots.length === 1 ? lots[0]! : null);

  /** 從清單選一檔：帶現價、只有一批時自動選那一批（跟舊版一樣） */
  const pickSymbol = (next: string) => {
    setSymbol(next);
    setLotId('');
    setAlloc({});
    const hit = stocks.find((s) => s.symbol === next);
    if (!hit) return;
    if (hit.hasLivePrice) setPriceText(groupDigits(String(hit.price)));
    if (hit.lots.length === 1) {
      const only = hit.lots[0]!;
      setLotId(only.id ?? '');
      setBroker(only.broker ?? '');
      setManualBroker(false);
    }
  };

  /** 打字：只換代號。換到另一檔時清掉批次（舊批次不屬於新代號） */
  const typeSymbol = (text: string) => {
    const nextHit = stocks.find((s) => s.symbol === text.trim()) ?? null;
    if (nextHit?.id !== stock?.id) {
      setLotId(nextHit && nextHit.lots.length === 1 ? (nextHit.lots[0]!.id ?? '') : '');
      setAlloc({});
    }
    setSymbol(text);
  };

  // 預填股票：跟使用者自己選一樣走 pickSymbol（帶現價、只有一批時自動選批次）
  useEffect(() => {
    if (!editing && preset?.symbol) pickSymbol(preset.symbol);
    // 只在打開時帶一次；之後使用者改什麼都不該被蓋回去
  }, []);

  const setLotShares = (id: string, value: string) => setAlloc((prev) => ({ ...prev, [id]: value }));

  const fillLot = (l: Lot) => {
    const id = l.id ?? '';
    if (id) setLotShares(id, groupDigits(String(Math.round(l.shares))));
  };

  const fillAllLots = () => {
    const next: Record<string, string> = {};
    for (const l of lots) if (l.id) next[l.id] = groupDigits(String(Math.round(l.shares)));
    setAlloc(next);
    setSharesText(groupDigits(String(Math.round(lots.reduce((sum, l) => sum + l.shares, 0)))));
  };

  const fillSingleLotAll = () => {
    if (singleLot) setSharesText(groupDigits(String(Math.round(singleLot.shares))));
  };

  /** 加減整張（1 張 = 1000 股），不低於 0 */
  const addSheets = (delta: number) => setSharesText(groupDigits(String(Math.max(0, shares + delta * 1000))));
  const setSheets = (n: number) => setSharesText(groupDigits(String(Math.max(0, Math.round(n) * 1000))));
  const exactSheets = shares > 0 && shares % 1000 === 0 ? shares / 1000 : null;

  const feeValue = feeManual && feeText.trim() !== '' ? num(feeText) : null;
  const taxValue = sell && taxManual && taxText.trim() !== '' ? num(taxText) : null;

  const previewBody = useMemo((): Record<string, unknown> | null => {
    if (!symbol.trim() || shares <= 0 || num(priceText) <= 0) return null;
    if (sell && !stock) return null;
    const base: Record<string, unknown> = {
      side,
      symbol: symbol.trim(),
      price: num(priceText),
      fee: feeValue,
      tax: taxValue,
      shares,
    };
    if (multiSell) {
      if (activeAllocs.length === 0 || allocationMismatch) return null;
      return { ...base, lotAllocations: activeAllocs.map((a) => ({ lotId: a.lotId, shares: a.shares })) };
    }
    return { ...base, lotId };
  }, [side, sell, stock, symbol, shares, priceText, feeValue, taxValue, multiSell, activeAllocs, allocationMismatch, lotId]);

  // `usePreview` 把結果跟「產生它的那份 body」綁在一起：body 一變（例如剛按下賣出、
  // 批次還沒分配）畫面就先回到「試算中…」，不會出現買進的數字配上賣出的正負號與 0 稅。
  const { pv, pvErr, pending: pvPending } = usePreview<TradePreview>(previewBody, (body, signal) =>
    api.previewTrade(body, signal),
  );

  const lotMissing = sell && !multiSell && !lotId && lots.length !== 1;

  const errorFor = (field: string) => (err?.field === field ? err.message : undefined);
  /** 改動某一格就把那一格的錯誤收掉 */
  const clearErr = (field: string) => setErr((cur) => (cur?.field === field ? null : cur));

  /** 送不出去的理由；`field` 指到該負責的那一格（多批分配那一段沒有 Field，走空字串） */
  const validate = (): { field: string; message: string } | null => {
    if (!symbol.trim())
      return { field: 'symbol', message: sell ? '請從持股選擇要賣出的股票' : '請選擇或填寫股票代碼' };
    if (sell && !stock) return { field: 'symbol', message: `持股裡沒有 ${symbol.trim()}，無法記錄賣出` };
    if (shares <= 0) return { field: 'shares', message: '股數要大於 0' };
    if (num(priceText) <= 0) return { field: 'price', message: '請填寫成交價' };
    if (lotMissing) return { field: 'lot', message: '請指定要從哪一批賣出' };
    if (multiSell && activeAllocs.length === 0) return { field: '', message: '請至少指定一批要賣的持有批次' };
    if (hasOverAllocation) return { field: '', message: '每一批賣出股數不可超過目前持有量' };
    if (multiSell && allocationMismatch) return { field: '', message: '各批分配股數合計要等於上方股數' };
    return null;
  };

  // 操作列的「儲存」只在送出中停用。停用的按鈕不會說自己為什麼停用 —— 少指定一個
  // 批次、分配超過持有量都看不出來；而且它連 Enter 送出都擋掉，下面的
  // `setErr(problem)` 因此永遠跑不到。消費分頁本來就是「按得下去、按了才說」。
  useEffect(() => {
    onState({ canSubmit: !busy, busy });
  }, [busy, onState]);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    const problem = validate();
    if (problem) {
      setErr(problem);
      return;
    }
    if (pv?.warning) {
      setErr({ field: '', message: pv.warning });
      return;
    }
    setBusy(true);
    setErr(null);
    try {
      const payload: Record<string, unknown> = {
        side,
        date,
        symbol: symbol.trim(),
        name: name.trim(),
        market,
        price: num(priceText),
        cashId: cashId || undefined,
        // 新的賣出不帶券商：後端用那一批自己的券商（多批時每一列各自的）
        broker: sell && !isEdit ? '' : broker.trim(),
        note: note.trim(),
        fee: feeValue,
        tax: taxValue,
        shares,
      };
      if (multiSell) {
        payload.lotAllocations = activeAllocs.map((a) => ({ lotId: a.lotId, shares: a.shares }));
      } else {
        // 買進的 lotId 後端不看（買進一律開新批次），照舊版送出；賣出單批時補上那一批
        payload.lotId = sell ? (singleLot?.id ?? lotId) : lotId;
      }
      await onSave(payload);
    } catch (e2) {
      setErr({ field: '', message: e2 instanceof Error ? e2.message : '儲存失敗' });
    } finally {
      setBusy(false);
    }
  };

  /* ---------- 券商 chips ---------- */

  // chips 只列「用得到的」券商：有 API 的、持股裡已經標過的、目前選的。其他（元大、
  // 凱基…）在「手動」的輸入框打名稱（有建議清單），後端會正規化成代碼。
  const codes = options.map((o) => o.code);
  const brokerIsCode = codes.includes(broker.trim());
  const brokerChip = brokerIsCode ? broker.trim() : manualBroker || broker.trim() ? MANUAL : '';
  const usedBrokers = new Set(stocks.flatMap((s) => s.lots.map((l) => (l.broker ?? '').trim())));
  const brokerChips = [
    ...options
      .filter((o) => o.hasApi || usedBrokers.has(o.code) || o.code === broker.trim())
      .map((o) => ({ value: o.code, label: o.label })),
    { value: MANUAL, label: '手動', title: '其他券商，或留空＝未指定（同步時不會動這一批）' },
  ];

  /* ---------- 現金帳戶 ---------- */

  const cashRow = twdCash.find((c) => c.id === cashId) ?? null;

  /* ---------- 預估總金額 ---------- */

  const total = pv ? (sell ? pv.net : -pv.net) : null;
  const detail = pv ? (
    <>
      成交 <span className="num">{money(pv.amount)}</span> · 含費 <span className="num">{money(pv.fee)}</span>
      <span className="num"> ({pv.feeRate.toFixed(3)}%)</span>
      {sell && (
        <>
          {' '}· 稅 <span className="num">{money(pv.tax)}</span>
          {pv.isEtf && '（ETF 0.1%）'}
        </>
      )}
    </>
  ) : pvErr ? (
    `試算失敗：${pvErr}`
  ) : pvPending ? (
    '試算中…'
  ) : (
    '填好股票、股數與成交價後試算'
  );

  const backdated = date !== localToday();
  const moreSummary = [
    // 收進「更多」的東西要在收合時講出來，尤其是已經被改掉的 —— 摘要是它們
    // 唯一的存在證明（日期預設今天、費用預設試算，改過就不是預設值了）
    ...(sheet ? [backdated ? date.replaceAll('-', '/') : '日期'] : []),
    ...(sheet ? [feeManual || taxManual ? '費用（已改）' : '費用'] : []),
    cashRow ? `${sell ? '撥入' : '扣款'}：${cashRow.institution}` : '現金帳戶',
    '常用張數',
    note.trim() ? '備註（已填）' : '備註',
  ].join(' · ');

  // 手填費用／回頭補記舊日期時自動展開，不要讓改過的值躲在收合區裡
  useEffect(() => {
    if (sheet && (feeManual || taxManual || backdated)) setMoreOpen(true);
  }, [sheet, feeManual, taxManual, backdated]);

  // 還在打（有持股以它開頭）時不急著問名稱與市場
  const q = symbol.trim();
  const showNewSymbol =
    !sell && q !== '' && !stock && !stocks.some((s) => s.symbol.startsWith(q) || s.name.includes(q));
  const focusStock = autoFocus && !preset?.symbol;
  const focusShares = autoFocus && Boolean(preset?.symbol) && !isEdit;

  const sideField = (
    <Field label="買賣別" kind="group">
      <FormSegmented<Side>
        options={[
          { value: 'buy', label: '買進', tone: 'up' },
          { value: 'sell', label: '賣出', tone: 'down' },
        ]}
        value={side}
        disabled={isEdit}
        onChange={(next) => {
          setSide(next);
          setAlloc({});
          setErr(null);
        }}
      />
    </Field>
  );

  const dateField = (
    <Field label="日期">
      <TextInput type="date" mono value={date} onChange={(e) => setDate(e.target.value)} />
    </Field>
  );

  const feeField = (
    <Field
      label="手續費"
      aside={
        feeManual ? (
          <button
            type="button"
            className="fm-link"
            aria-label="手續費改回自動試算"
            onClick={() => {
              setFeeManual(false);
              setFeeText('');
            }}
          >
            自動
          </button>
        ) : (
          <button
            type="button"
            className="fm-link"
            aria-label="修改手續費"
            onClick={() => {
              focusNext.current = 'fee';
              setFeeManual(true);
            }}
          >
            修改
          </button>
        )
      }
    >
      {feeManual ? (
        <NumberInput
          ref={feeInput}
          value={feeText}
          onChange={(e) => setFeeText(e.target.value)}
          onBlur={() => setFeeText(groupDigits)}
          placeholder={pv ? money(pv.fee) : '自動'}
        />
      ) : (
        <NumberInput readOnly value={pv ? money(pv.fee) : ''} placeholder="自動" title="依股數與成交價由後端試算" />
      )}
    </Field>
  );

  const taxField = sell ? (
    <Field
      label="證交稅"
      aside={
        taxManual ? (
          <button
            type="button"
            className="fm-link"
            aria-label="證交稅改回自動試算"
            onClick={() => {
              setTaxManual(false);
              setTaxText('');
            }}
          >
            自動
          </button>
        ) : (
          <button
            type="button"
            className="fm-link"
            aria-label="修改證交稅"
            onClick={() => {
              focusNext.current = 'tax';
              setTaxManual(true);
            }}
          >
            修改
          </button>
        )
      }
    >
      {taxManual ? (
        <NumberInput
          ref={taxInput}
          value={taxText}
          onChange={(e) => setTaxText(e.target.value)}
          onBlur={() => setTaxText(groupDigits)}
          placeholder={pv ? money(pv.tax) : '自動'}
        />
      ) : (
        <NumberInput readOnly value={pv ? money(pv.tax) : ''} placeholder="自動" title="股票 0.3%、ETF 0.1%，由後端試算" />
      )}
    </Field>
  ) : null;

  return (
    <form id={formId} className="rec-form" onSubmit={submit} noValidate aria-label="交易">
      {/* 手機：買賣別獨佔一列（設計稿的整寬 segmented），日期讓進「更多」 */}
      {sheet ? (
        sideField
      ) : (
        <div className="rec-grid-2">
          {sideField}
          {dateField}
        </div>
      )}

      <Field label="股票" error={errorFor('symbol')}>
        <StockCombobox
          value={symbol}
          onChange={(text) => {
            typeSymbol(text);
            clearErr('symbol');
          }}
          onPick={(next) => {
            pickSymbol(next);
            clearErr('symbol');
          }}
          stocks={stocks}
          mode={side}
          autoFocus={focusStock}
        />
      </Field>

      {showNewSymbol && (
        <div className="rec-grid-2 rec-new-symbol">
          <Field label="名稱（新代碼才需要）" hint="留空會用行情 API 的名稱">
            <TextInput value={name} onChange={(e) => setName(e.target.value)} placeholder="例如 台積電" />
          </Field>
          <Field label="市場">
            <Select value={market} onChange={(e) => setMarket(e.target.value)}>
              {MARKETS.map((m) => (
                <option key={m.value} value={m.value}>
                  {m.label}
                </option>
              ))}
            </Select>
          </Field>
        </div>
      )}

      {/* 手機彈出不渲染手續費／證交稅（見下面的 `{!sheet && …}`），所以那一列
          實際只有兩格 —— `rec-qty` 讓 CSS 認得出「這一列是股數／成交價」，在彈出
          裡不管買進（3 軌）或賣出（4 軌）都收成同樣的兩軌 */}
      <div className={`rec-qty ${sell ? 'rec-grid-4' : 'rec-grid-3'}`}>
        <Field
          label="股數"
          error={errorFor('shares')}
          aside={exactSheets ? <span className="num">{exactSheets} 張</span> : undefined}
        >
          <NumberInput
            inputMode="numeric"
            value={sharesText}
            onChange={(e) => {
              setSharesText(e.target.value);
              clearErr('shares');
            }}
            onBlur={() => setSharesText(groupDigits)}
            placeholder="0"
            autoFocus={focusShares}
          />
        </Field>
        <Field label="成交價" error={errorFor('price')}>
          <NumberInput
            value={priceText}
            onChange={(e) => {
              setPriceText(e.target.value);
              clearErr('price');
            }}
            onBlur={() => setPriceText(groupDigits)}
            placeholder="0"
          />
        </Field>
        {!sheet && feeField}
        {!sheet && taxField}
      </div>

      {multiSell && stock && (
        <section className="rec-lots" aria-label="賣出批次分配">
          <div className="rec-lots-head">
            <span className="rec-lots-title">從哪些批次賣出</span>
            <span className="rec-lots-sub">可同時分配到多個持有批次</span>
            <button type="button" className="fm-link" onClick={fillAllLots}>
              全部賣出
            </button>
          </div>
          {lots.map((l) => {
            const id = l.id ?? '';
            const raw = alloc[id] ?? '';
            const want = num(raw);
            const over = want > l.shares + 1e-6;
            return (
              <div key={id} className={over ? 'rec-lot is-over' : 'rec-lot'}>
                <span className="rec-lot-who">
                  <span className="b">{brokerLabel(l.broker)}</span>
                  <span className="c">成本 {price(l.cost)}</span>
                </span>
                <span className="rec-lot-hold">持有 {sheetLabel(l.shares)}</span>
                <NumberInput
                  inputMode="numeric"
                  className="rec-lot-input"
                  aria-label={`成本 ${price(l.cost)} 的分配股數`}
                  value={raw}
                  onChange={(e) => setLotShares(id, e.target.value)}
                  onBlur={() => setLotShares(id, groupDigits(raw))}
                  placeholder="0"
                />
                <button type="button" className="fm-link" onClick={() => fillLot(l)} aria-label={`成本 ${price(l.cost)} 這批全賣`}>
                  全賣
                </button>
                <span className="rec-lot-status">
                  {over ? (
                    '超過持有量'
                  ) : want > 0 ? (
                    <>
                      賣 <span className="num">{sheetLabel(want)}</span>
                    </>
                  ) : (
                    '未分配'
                  )}
                </span>
              </div>
            );
          })}
          {activeAllocs.length > 0 && (
            <p className={allocationMismatch || hasOverAllocation ? 'rec-lots-foot is-error' : 'rec-lots-foot'}>
              已分配 <span className="num">{sheetLabel(allocatedShares)}</span> ／ 總股數{' '}
              <span className="num">{sheetLabel(shares)}</span>
              {shares > 0 && allocationMismatch && ' · 各批分配股數合計要等於上方股數'}
            </p>
          )}
        </section>
      )}

      {sell && !multiSell && stock && lots.length > 1 && (
        <Field label="從哪一批賣出" error={errorFor('lot')}>
          <Select
            value={lotId}
            onChange={(e) => {
              setLotId(e.target.value);
              clearErr('lot');
            }}
          >
            <option value="">請選擇</option>
            {lots.map((l) => (
              <option key={l.id} value={l.id ?? ''}>
                {sheetLabel(l.shares)} · 成本 {price(l.cost)} · {brokerLabel(l.broker)}
              </option>
            ))}
          </Select>
        </Field>
      )}

      {sell && !multiSell && singleLot && (
        <div className="rec-lot-one">
          <span>
            批次 · {brokerLabel(singleLot.broker)} · 持有 <span className="num">{sheetLabel(singleLot.shares)}</span> · 成本{' '}
            <span className="num">{price(singleLot.cost)}</span>
          </span>
          <button type="button" className="fm-link" onClick={fillSingleLotAll}>
            這批全賣
          </button>
        </div>
      )}

      {!sell && (
        <Field label="券商" kind="group">
          <Chips
            options={brokerChips}
            value={brokerChip}
            deselectable
            onChange={(v) => {
              if (v === MANUAL) {
                if (brokerIsCode) setBroker('');
                setManualBroker(true);
                focusNext.current = 'broker';
              } else {
                setBroker(v);
                setManualBroker(false);
              }
            }}
          >
            {brokerChip === MANUAL && (
              <TextInput
                ref={brokerInput}
                className="rec-inline-input"
                aria-label="券商名稱"
                value={brokerIsCode ? '' : broker}
                onChange={(e) => setBroker(e.target.value)}
                placeholder="券商名稱，可留空"
                list={`${formId}-brokers`}
              />
            )}
          </Chips>
        </Field>
      )}
      <datalist id={`${formId}-brokers`}>
        {options.map((o) => (
          <option key={o.code} value={o.label} />
        ))}
      </datalist>

      <SummaryBlock
        label="預估總金額"
        value={total === null ? '—' : signed(total)}
        detail={detail}
      >
        {sell && pv?.realized !== null && pv?.realized !== undefined && (
          <div className="fm-summary-row">
            <span>
              已實現損益
              {pv.costBasis != null && (
                <span className="fm-summary-sub">
                  （均成本 <span className="num">{price(pv.costBasis)}</span>）
                </span>
              )}
            </span>
            <span className={`num fm-summary-num ${trendOf(pv.realized)}`}>
              {signed(pv.realized)} {pctParen(pv.realizedPct)}
            </span>
          </div>
        )}
        {pv?.warning ? (
          <div className="fm-summary-warn" role="alert">
            {pv.warning}
          </div>
        ) : null}
      </SummaryBlock>

      <Disclosure summary={moreSummary} open={moreOpen} onOpenChange={setMoreOpen}>
        {/* 手機把日期與費用搬進來（設計稿的彈出沒有這兩格；費用已經寫在
            「預估總金額（含費 x）」那一行）。桌機它們在上面的欄位列裡。 */}
        {sheet && (
          <div className="rec-grid-2">
            {dateField}
            {feeField}
            {taxField}
          </div>
        )}
        {/* 帳戶數量是使用者資料決定的：六個以內是 chips，再多 PickField 自己換成
            下拉 —— 跟換匯／還款／負債的同一個欄位一致（以前這裡是裸 Chips，
            十個帳戶就排成一片 chip 牆）。 */}
        <PickField
          label={sell ? '實收撥入現金帳戶' : '實付從現金帳戶扣款'}
          variant="accent2"
          options={twdCash.map((c) => ({
            value: c.id,
            label: c.institution,
            title: `${c.institution} · TWD ${money(c.amount)}`,
          }))}
          value={cashId}
          onChange={setCashId}
          noneLabel="不調整"
          noneTitle="不調整現金（只改持股）"
          hint={
            twdCash.length === 0
              ? '目前沒有台幣現金帳戶。若要讓總資產跟著交割款變動，請先到資金 › 帳戶新增一筆。'
              : sell
                ? '選了才會把實收淨額加進帳戶；不選的話總資產會少掉賣出部位的市值。'
                : (
                    <>
                      選了才會從帳戶扣實付總額；餘額不足會拒絕記錄。
                      {cashRow && (
                        <>
                          （{cashRow.institution} 目前 <span className="num">{money(cashRow.amount)}</span>）
                        </>
                      )}
                    </>
                  )
          }
        />

        <Field label="常用張數" kind="group">
          <div className="rec-sheets" role="group">
            <button type="button" className="fm-mini" onClick={() => addSheets(-1)} disabled={shares <= 0} title="減 1 張（1000 股）">
              −1 張
            </button>
            <button type="button" className="fm-mini" onClick={() => addSheets(1)} title="加 1 張（1000 股）">
              +1 張
            </button>
            {PRESET_SHEETS.map((n) => (
              <button
                key={n}
                type="button"
                className={exactSheets === n ? 'fm-mini is-on' : 'fm-mini'}
                aria-pressed={exactSheets === n}
                onClick={() => setSheets(n)}
              >
                {n} 張
              </button>
            ))}
          </div>
        </Field>

        <Field label="備註">
          <TextInput value={note} onChange={(e) => setNote(e.target.value)} placeholder="可留空" />
        </Field>
      </Disclosure>

      <FormError>{err && !err.field ? err.message : ''}</FormError>
    </form>
  );
}
