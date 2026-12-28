import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { api } from '../../api';
import type { CashRow, Lot, StockRow, TradePreview } from '../../types';
import type { TradePreset } from '../../modalTypes';
import { money, twdMoney, pctParen, ratePct, sheetLabel, trimPct, twdPrice, twdSigned } from '../../format';
import { trendOf } from '../../selectors/holdings';
import { useBrokerLabel, useBrokerOptions } from '../../brokers';
import { Chips, Disclosure, Field, FormSegmented, NumberInput, Select, SummaryBlock, TextInput } from '../form';
import { FormError, PickField } from '../modals/parts';
import { AmountInput, Cells, DateCell } from '../modals/mobile';
import { usePreview } from '../modals/usePreview';
import { useIsMobile } from '../../hooks/useMediaQuery';
import StockCombobox from './StockCombobox';
import { groupDigits, localToday, num } from './recordUtils';

/** 表單回報給 RecordModal 的狀態（操作列的「儲存」要跟著 disabled） */
export interface FormState {
  canSubmit: boolean;
  busy: boolean;
  /** 有打進去、還沒儲存的東西（手機誤觸遮罩時要先問一聲） */
  dirty?: boolean;
}

interface Props {
  /** `<form id>`；操作列的「儲存」用 `form=` 指向它 */
  formId: string;
  stocks: StockRow[];
  cash: CashRow[];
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

/**
 * 記一筆 › 交易。交易紀錄不可編輯（CLAUDE.md「交易紀錄」：要修正就刪掉重記），
 * 所以這份表單只有新增。
 *
 * 版面（2026-12 改版，一欄一個問題、照填寫順序）：買賣別 → 股票 → 股數／成交價／
 * 手續費（同一件事的三格才並排）→ 批次或券商 → 「更多」→ 預估實付／實收（彙總塊
 * 一定在操作列正上方：結果先講）。
 * 日期收進「更多」（桌機手機都是）：預設今天、很少改，跟買賣別並排不是同一件事。
 * 手機另外把手續費／證交稅也讓進「更多」—— 三欄的數字格在 354px 內每格只剩
 * 110px，而費用本來就寫在彙總塊「含費 x」那一行了。手填費用或改過日期時「更多」
 * 會自己展開，摘要也講出來，不會有改了卻看不到的狀況。
 * 手機的順序一樣，只是欄位收進白面（`Cells`），常用張數提到股數正下方（一個拇指
 * 就能填完），彙總塊換成收據：成交、手續費、稅逐行列，合計在最下面。
 * 舊版 TradeModal 的每一個功能都還在，只是**只在用得到時出現**：
 * - 賣出多批的持股 → 股數那列下面出現「從哪些批次賣出」與「全部賣出」
 * - 賣出 → 證交稅成為第四格（同手續費：自動試算，可「修改」）
 * - 買進一個持股裡沒有的代號 → 股票下面出現名稱（不問市場：記帳只有台股，板別
 *   後端不看，新代碼一律 `TSE`，跟新增持股視窗一樣）
 * - 連動現金帳戶、常用張數、備註 → 「更多」（預設帶了現金帳戶時自動展開）
 *
 * 不變條件（跟後端 trade_logic 一致，見 CLAUDE.md「交易紀錄」）：
 * - **股數一律填總股數**；整張用常用張數。
 * - **賣出一定要指定批次。** 多批時明確分配每一批的股數，合計等於股數。
 * - **費用試算走後端** `/api/trades/preview`，前端不算 0.1425%。
 * - 這是記帳：只更新本機持倉與流水帳，**不會對券商下單**。
 */
export default function TradeForm({ formId, stocks, cash, preset, autoFocus, onSave, onState }: Props) {
  const brokerLabel = useBrokerLabel();
  const [side, setSide] = useState<Side>(preset?.side ?? 'buy');
  const [date, setDate] = useState(localToday);
  const [symbol, setSymbol] = useState('');
  const [name, setName] = useState('');
  const [lotId, setLotId] = useState('');
  /** 多批賣出時：lotId → 該批賣出股數。總和必須等於上方股數。 */
  const [alloc, setAlloc] = useState<Record<string, string>>({});
  const [sharesText, setSharesText] = useState('');
  const [priceText, setPriceText] = useState('');
  const [broker, setBroker] = useState('');
  const [manualBroker, setManualBroker] = useState(false);
  /** 定期定額買進：手續費照券商的定期定額費率（例如每筆 1 元） */
  const [dca, setDca] = useState(false);
  // 手續費／證交稅：預設是後端試算的唯讀值，「修改」之後才是手填（留空 = 仍用試算）
  const [feeManual, setFeeManual] = useState(false);
  const [feeText, setFeeText] = useState('');
  const [taxManual, setTaxManual] = useState(false);
  const [taxText, setTaxText] = useState('');
  const [note, setNote] = useState('');
  const [cashId, setCashId] = useState(preset?.cashId || '');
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
  const [moreOpen, setMoreOpen] = useState(Boolean(preset?.cashId));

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
  const multiSell = sell && lots.length > 1;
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
    if (preset?.symbol) pickSymbol(preset.symbol);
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
      // 手續費照券商費率算；賣出不帶，後端看賣的是哪家的批次
      broker: sell ? '' : broker.trim(),
      dca: !sell && dca,
    };
    if (multiSell) {
      if (activeAllocs.length === 0 || allocationMismatch) return null;
      return { ...base, lotAllocations: activeAllocs.map((a) => ({ lotId: a.lotId, shares: a.shares })) };
    }
    return { ...base, lotId };
  }, [side, sell, stock, symbol, shares, priceText, feeValue, taxValue, broker, dca, multiSell, activeAllocs, allocationMismatch, lotId]);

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
    if (sell && !stock)
      return { field: 'symbol', message: `持股裡沒有 ${symbol.trim()}，賣出只能從清單裡的持股挑選` };
    if (shares <= 0) return { field: 'shares', message: '股數要大於 0（填總股數，1 張 = 1,000 股）' };
    if (num(priceText) <= 0) return { field: 'price', message: '請填寫成交價（每股價格）' };
    if (sheet && !date) return { field: 'date', message: '請選擇交易日期' };
    if (lotMissing) return { field: 'lot', message: '請選擇要從哪一批賣出' };
    if (multiSell && activeAllocs.length === 0) return { field: '', message: '請至少指定一批要賣的持有批次' };
    if (hasOverAllocation)
      return { field: '', message: '有一批的賣出股數超過持有量，請改小，或按那一批的「全賣」' };
    if (multiSell && allocationMismatch)
      return {
        field: '',
        message: `各批合計 ${sheetLabel(allocatedShares)}，跟上方股數 ${sheetLabel(shares)}不同，請調整其中一邊`,
      };
    return null;
  };

  // 操作列的「儲存」只在送出中停用。停用的按鈕不會說自己為什麼停用 —— 少指定一個
  // 批次、分配超過持有量都看不出來；而且它連 Enter 送出都擋掉，下面的
  // `setErr(problem)` 因此永遠跑不到。消費分頁本來就是「按得下去、按了才說」。
  // 預填的股票不算；帶出來的現價也不算，那是跟著股票來的
  const dirty =
    symbol.trim() !== (preset?.symbol ?? '') ||
    [sharesText, name, note, feeText, taxText, ...Object.values(alloc)].some((v) => v.trim() !== '');
  useEffect(() => {
    onState({ canSubmit: !busy, busy, dirty });
  }, [busy, dirty, onState]);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    const problem = validate();
    if (problem) {
      setErr(problem);
      if (problem.field === 'date') setMoreOpen(true);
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
        market: 'TSE',
        price: num(priceText),
        cashId: cashId || undefined,
        // 賣出不帶券商：後端用那一批自己的券商（多批時每一列各自的）
        broker: sell ? '' : broker.trim(),
        dca: !sell && dca,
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
  // 連動了現金帳戶：彙總塊多講一行「扣款後／撥入後」的餘額（後端試算的淨額加上目前餘額）
  const cashAfter = cashRow && total !== null ? cashRow.amount + total : null;
  const short = cashAfter !== null && cashAfter < 0;
  /** 手機的收據：同樣的數字，一行一項 */
  // 試算中先把每一列佔好（值寫「—」），數字回來時整張單子不會跳高
  const receipt: { key: string; label: string; note?: string; value: string }[] = !sheet
    ? []
    : pvPending
      ? ['成交金額', '手續費', ...(sell ? ['證交稅', '均成本', '已實現損益'] : []), ...(cashRow ? [`${cashRow.institution} ${sell ? '撥入後' : '扣款後'}`] : [])].map((label) => ({ key: label, label, value: '—' }))
      : pv
        ? [
            { key: 'amount', label: '成交金額', value: twdMoney(pv.amount) },
            {
              key: 'fee',
              label: '手續費',
              note: [trimPct(pv.feeRate, 4), pv.feeBroker ? brokerLabel(pv.feeBroker) : '', pv.dca ? '定期定額' : ''].filter(Boolean).join(' · '),
              value: twdMoney(pv.fee),
            },
            ...(sell ? [{ key: 'tax', label: '證交稅', note: pv.isEtf ? 'ETF 0.1%' : undefined, value: twdMoney(pv.tax) }] : []),
            ...(sell && pv.realized != null && pv.costBasis != null ? [{ key: 'cost', label: '均成本', value: twdPrice(pv.costBasis) }] : []),
          ]
        : [];
  const needAlloc = multiSell && shares > 0 && num(priceText) > 0 && (activeAllocs.length === 0 || allocationMismatch || hasOverAllocation);
  const detail = pv && sheet ? undefined : pv ? (
    <>
      成交 <span className="num">{twdMoney(pv.amount)}</span> · 含費 <span className="num">{twdMoney(pv.fee)}</span>
      <span className="num"> ({ratePct(pv.feeRate, 3)})</span>
      {pv.feeBroker ? ` · ${brokerLabel(pv.feeBroker)}${pv.dca ? '定期定額' : ''}費率` : pv.dca ? ' · 定期定額' : ''}
      {sell && (
        <>
          {' '}· 稅 <span className="num">{twdMoney(pv.tax)}</span>
          {pv.isEtf && '（ETF 0.1%）'}
        </>
      )}
    </>
  ) : pvErr ? (
    `試算失敗：${pvErr}`
  ) : pvPending ? (
    '試算中…'
  ) : sheet && needAlloc ? (
    // 批次多的時候清單最下面的說明在畫面外，差多少寫在釘住的這一張
    hasOverAllocation ? (
      '有一批超過持有量'
    ) : (
      <>
        {allocatedShares > shares ? '多分配了' : '還沒分配'}{' '}
        <span className="num">{sheetLabel(Math.abs(allocatedShares - shares))}</span>
        {allocatedShares > 0 && (
          // 分配好了才發現股數沒填對：反過來讓股數跟著分配走
          <button type="button" className="fm-link" onClick={() => setSharesText(groupDigits(String(allocatedShares)))}>
            把股數改成 <span className="num">{sheetLabel(allocatedShares)}</span>
          </button>
        )}
      </>
    )
  ) : multiSell && symbol.trim() && shares > 0 && num(priceText) > 0 && (activeAllocs.length === 0 || allocationMismatch) ? (
    // 股票、股數、成交價都填了，缺的是批次分配 —— 講缺的那一樣，不要叫人去填已經填好的欄位
    <>
      分配好要賣的批次後試算
      {shares > allocatedShares && (
        <>
          （尚有 <span className="num">{sheetLabel(shares - allocatedShares)}</span> 未分配）
        </>
      )}
    </>
  ) : (
    '填好股票、股數與成交價後試算'
  );

  const backdated = date !== localToday();
  const moreSummary = [
    // 收進「更多」的東西要在收合時講出來，尤其是已經被改掉的 —— 摘要是它們
    // 唯一的存在證明（日期預設今天、費用預設試算，改過就不是預設值了）
    `日期 ${backdated ? date.replaceAll('-', '/') : '今天'}`,
    ...(sheet ? [feeManual || taxManual ? '費用（已改）' : '費用'] : []),
    cashRow ? `${sell ? '撥入' : '扣款'}：${cashRow.institution}` : '現金帳戶',
    ...(sheet ? [] : ['常用張數']),
    note.trim() ? '備註（已填）' : '備註',
  ].join(' · ');

  // 手填費用（手機）／回頭補記舊日期時自動展開，不要讓改過的值躲在收合區裡
  useEffect(() => {
    if (backdated || (sheet && (feeManual || taxManual))) setMoreOpen(true);
  }, [sheet, feeManual, taxManual, backdated]);

  // 還在打（有持股以它開頭）時不急著問名稱
  const q = symbol.trim();
  const showNewSymbol =
    !sell && q !== '' && !stock && !stocks.some((s) => s.symbol.startsWith(q) || s.name.includes(q));
  const focusStock = autoFocus && !preset?.symbol;
  const focusShares = autoFocus && Boolean(preset?.symbol);

  const sideField = (
    <Field label="買賣別" kind="group" className="rx-side">
      <FormSegmented<Side>
        options={[
          { value: 'buy', label: '買進', tone: 'up' },
          { value: 'sell', label: '賣出', tone: 'down' },
        ]}
        value={side}
        onChange={(next) => {
          setSide(next);
          setAlloc({});
          setErr(null);
        }}
      />
    </Field>
  );

  const dateField = sheet ? (
    <DateCell
      value={date}
      error={errorFor('date')}
      onChange={(v) => {
        setDate(v);
        clearErr('date');
      }}
    />
  ) : (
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

  const sheetsField = (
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
  );

  return (
    <form id={formId} className={sheet ? 'rec-form mx-trade' : 'rec-form'} onSubmit={submit} noValidate aria-label="交易">
      {sideField}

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
        <Cells>
          <Field label="名稱（新代碼才需要）" hint="留空會用行情 API 的名稱">
            <TextInput value={name} onChange={(e) => setName(e.target.value)} placeholder="例如 台積電" />
          </Field>
        </Cells>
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
          {sheet ? (
            <AmountInput
              inputMode="numeric"
              value={sharesText}
              onText={(v) => {
                setSharesText(v);
                clearErr('shares');
              }}
              placeholder="0"
              autoFocus={focusShares}
            />
          ) : (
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
          )}
        </Field>
        <Field label="成交價" error={errorFor('price')}>
          {sheet ? (
            <AmountInput
              value={priceText}
              onText={(v) => {
                setPriceText(v);
                clearErr('price');
              }}
              placeholder="0"
            />
          ) : (
            <NumberInput
              value={priceText}
              onChange={(e) => {
                setPriceText(e.target.value);
                clearErr('price');
              }}
              onBlur={() => setPriceText(groupDigits)}
              placeholder="0"
            />
          )}
        </Field>
        {!sheet && feeField}
        {!sheet && taxField}
      </div>
      {sheet && sheetsField}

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
                  <span className="c">成本 {twdPrice(l.cost)}</span>
                </span>
                <span className="rec-lot-hold">持有 {sheetLabel(l.shares)}</span>
                {sheet ? (
                  <AmountInput
                    inputMode="numeric"
                    className="rec-lot-input"
                    aria-label={`成本 ${twdPrice(l.cost)} 的分配股數`}
                    value={raw}
                    onText={(v) => setLotShares(id, v)}
                    placeholder="0"
                  />
                ) : (
                  <NumberInput
                    inputMode="numeric"
                    className="rec-lot-input"
                    aria-label={`成本 ${twdPrice(l.cost)} 的分配股數`}
                    value={raw}
                    onChange={(e) => setLotShares(id, e.target.value)}
                    onBlur={() => setLotShares(id, groupDigits(raw))}
                    placeholder="0"
                  />
                )}
                <button type="button" className="fm-link" onClick={() => fillLot(l)} aria-label={`成本 ${twdPrice(l.cost)} 這批全賣`}>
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

      <datalist id={`${formId}-brokers`}>
        {options.map((o) => (
          <option key={o.code} value={o.label} />
        ))}
      </datalist>
      <Cells>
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
                  {sheetLabel(l.shares)} · 成本 {twdPrice(l.cost)} · {brokerLabel(l.broker)}
                </option>
              ))}
            </Select>
          </Field>
        )}

        {sell && !multiSell && singleLot && (
          <div className="rec-lot-one">
            <span>
              批次 · {brokerLabel(singleLot.broker)} · 持有 <span className="num">{sheetLabel(singleLot.shares)}</span> · 成本{' '}
              <span className="num">{twdPrice(singleLot.cost)}</span>
            </span>
            <button type="button" className="fm-link" onClick={fillSingleLotAll}>
              這批全賣
            </button>
          </div>
        )}

        {!sell && (
          <Field label="券商" kind="group" className={sheet ? 'mx-inline' : undefined}>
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
        {!sell && (
          <Field label="買進方式" kind="group" className={sheet ? 'mx-inline' : undefined}>
            <Chips
              options={[
                { value: 'normal', label: '一般' },
                { value: 'dca', label: '定期定額', title: '手續費照這家券商的定期定額費率（設定 › 費率）' },
              ]}
              value={dca ? 'dca' : 'normal'}
              onChange={(v) => setDca(v === 'dca')}
            />
          </Field>
        )}

        <Disclosure summary={moreSummary} open={moreOpen} onOpenChange={setMoreOpen}>
          {/* 日期一律在這裡；手機另外把費用搬進來（費用已經寫在下面的收據裡）。
              桌機的費用在上面的股數那一列。 */}
          <div className="rec-grid-2">
            {dateField}
            {sheet && feeField}
            {sheet && taxField}
          </div>
          {/* 帳戶數量是使用者資料決定的：六個以內是 chips，再多 PickField 自己換成
              下拉 —— 跟換匯／還款／負債的同一個欄位一致（以前這裡是裸 Chips，
              十個帳戶就排成一片 chip 牆）。 */}
          <PickField
            label={sell ? '實收撥入現金帳戶' : '實付從現金帳戶扣款'}
            variant="accent2"
            options={twdCash.map((c) => ({
              value: c.id,
              label: c.institution,
              title: `${c.institution} · ${twdMoney(c.amount)}`,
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
                            （{cashRow.institution} 目前 <span className="num">{twdMoney(cashRow.amount)}</span>）
                          </>
                        )}
                      </>
                    )
            }
          />

          {!sheet && sheetsField}

          <Field label="備註">
            <TextInput value={note} onChange={(e) => setNote(e.target.value)} placeholder="可留空" />
          </Field>
        </Disclosure>
      </Cells>

      <SummaryBlock
        label={sell ? '預估實收' : '預估實付'}
        value={total === null ? '—' : twdSigned(total)}
        detail={detail}
        live={needAlloc || pvPending}
        alert={
          pv?.warning ||
          (sheet && short && cashAfter !== null ? (
            <>
              {cashRow!.institution} {sell ? '撥入後' : '扣款後'} <span className="num">{twdMoney(cashAfter)}</span>，餘額不足，儲存會被拒絕
            </>
          ) : undefined)
        }
      >
        {receipt.map((r) => (
          <div key={r.key} className="fm-summary-row">
            <span>
              {r.label}
              {r.note && <> <span className="fm-summary-sub">{r.note}</span></>}
            </span>
            <span className="num fm-summary-num">{r.value}</span>
          </div>
        ))}
        {sell && pv?.realized !== null && pv?.realized !== undefined && (
          <div className="fm-summary-row">
            <span>
              已實現損益
              {!sheet && pv.costBasis != null && (
                <span className="fm-summary-sub">
                  （均成本 <span className="num">{twdPrice(pv.costBasis)}</span>）
                </span>
              )}
            </span>
            <span className={`num fm-summary-num ${trendOf(pv.realized)}`}>
              {twdSigned(pv.realized)} {pctParen(pv.realizedPct)}
            </span>
          </div>
        )}
        {cashRow && pv && total !== null && (
          <div className={short ? 'fm-summary-row rx-cash-short' : 'fm-summary-row'}>
            <span>
              {cashRow.institution} {sell ? '撥入後' : '扣款後'}
              {!sheet && short && <span className="fm-summary-sub"> · 餘額不足，儲存會被拒絕</span>}
            </span>
            <span className="num fm-summary-num">{cashAfter === null ? '—' : twdMoney(cashAfter)}</span>
          </div>
        )}
      </SummaryBlock>

      <FormError>{err && !err.field ? err.message : ''}</FormError>
    </form>
  );
}
