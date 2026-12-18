import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { api } from '../../api';
import type { FeeBroker, FeeProfile, FeeTable, Snapshot } from '../../types';
import { useIsMobile } from '../../hooks/useMediaQuery';
import { revealFirstError } from '../../hooks/useSheetBody';
import { Field, NumberInput, cx, type FieldControlProps, type NumberInputProps } from '../form';
import { Notice, Section, type Msg } from './parts';
import { TAX_TEXT, feeProfileOf, type FeeCode } from './settingsText';

export interface FeesFormState {
  busy: boolean;
  canSubmit: boolean;
}

interface Props {
  code: FeeCode;
  fees: FeeTable | undefined;
  /** 只有桌面版（直連本機後端）能改：費率存在本機 config.ini，雲端跟著 snapshot 走 */
  editable: boolean;
  formId: string;
  onState: (state: FeesFormState) => void;
  onSaved: (snapshot: Snapshot) => void;
  /**
   * 手機：還沒儲存的修改由設定頁幫每一家各留一份（切換券商、返回首頁再回來都在）。
   * 呼叫端要用 `key={code}` 掛載，換一家就是重新開一張表。
   */
  saved?: FeeDraft;
  onDraft?: (code: FeeCode, draft: FeeDraft | undefined) => void;
}

/** 表單裡的字串（使用者看到的單位：折、%、元），送出時才換回後端的小數 */
export interface FeeDraft {
  twDiscount: string;
  twMinFee: string;
  usRate: string;
  usEtfFee: string;
  usMinFee: string;
  ukRate: string;
  ukMinFee: string;
  /** 定期定額：留空 = 照一般費率 */
  twDcaFee: string;
  usDcaRate: string;
  usDcaFee: string;
}

/** 「每筆最低手續費（US$）」→ 名稱與單位分開：手機把單位寫在數字旁邊，不用左右對照 */
function splitUnit(label: string): { name: string; unit: string; lead: boolean } {
  const m = /^(.+)（(折|元|%|US\$)）$/.exec(label);
  return { name: m?.[1] ?? label, unit: m?.[2] ?? '', lead: m?.[2] === 'US$' };
}

/** 數字＋單位。留空時顯示的是「照費率」這種說明，單位先收起來 */
function FeeInput({ unit, lead, ...rest }: { unit: string; lead: boolean } & NumberInputProps & FieldControlProps) {
  const shown = unit && (rest.value !== '' || !rest.placeholder) ? <i aria-hidden="true">{unit}</i> : null;
  return (
    <span className="mx-fee-num">
      {lead && shown}
      <NumberInput {...rest} />
      {!lead && shown}
    </span>
  );
}

/** 浮點誤差收掉（0.0008 × 100 = 0.08000000000000002） */
const clean = (n: number) => String(Number(n.toFixed(6)));
/** null / undefined（沒有這項）→ 空字串 */
const opt = (n: number | null | undefined, scale = 1) => (n == null ? '' : clean(n * scale));

function toDraft(p: FeeProfile): FeeDraft {
  return {
    twDiscount: clean(p.twDiscount * 10),
    twMinFee: clean(p.twMinFee),
    usRate: clean(p.usRate * 100),
    usEtfFee: p.usEtfFee == null ? '' : clean(p.usEtfFee),
    usMinFee: clean(p.usMinFee),
    ukRate: clean(p.ukRate * 100),
    ukMinFee: clean(p.ukMinFee),
    twDcaFee: opt(p.twDcaFee),
    usDcaRate: opt(p.usDcaRate, 100),
    usDcaFee: opt(p.usDcaFee),
  };
}

type Errors = Partial<Record<keyof FeeDraft, string>>;

function parseNum(text: string): number | null {
  const t = text.replace(/,/g, '').trim();
  if (t === '') return null;
  const n = Number(t);
  return Number.isFinite(n) ? n : null;
}

/** 檢查並換成後端的單位。範圍跟後端 `fees._BOUNDS` 一致（後端會再夾一次） */
function fromDraft(d: FeeDraft): { profile: FeeProfile | null; errors: Errors } {
  const errors: Errors = {};
  const need = (key: keyof FeeDraft, lo: number, hi: number, msg: string): number => {
    const n = parseNum(d[key]);
    if (n == null || n < lo || n > hi) {
      errors[key] = msg;
      return 0;
    }
    return n;
  };
  const twDiscount = need('twDiscount', 0.1, 10, '請填 0.1～10 折（10 = 無折扣）');
  const twMinFee = need('twMinFee', 0, 1000, '請填 0～1,000 元');
  const usRate = need('usRate', 0, 5, '請填 0～5%');
  const usMinFee = need('usMinFee', 0, 1000, '請填 0～1,000 美元');
  const ukRate = need('ukRate', 0, 5, '請填 0～5%');
  const ukMinFee = need('ukMinFee', 0, 1000, '請填 0～1,000');
  /** 留空 = null（沒有均一價／照一般費率） */
  const optional = (key: keyof FeeDraft, lo: number, hi: number, msg: string): number | null =>
    d[key].trim() === '' ? null : need(key, lo, hi, msg);
  const usEtfFee = optional('usEtfFee', 0, 1000, '請填 0～1,000 美元，或留空');
  const twDcaFee = optional('twDcaFee', 0, 1000, '請填 0～1,000 元，或留空');
  const usDcaRate = optional('usDcaRate', 0, 5, '請填 0～5%，或留空');
  const usDcaFee = optional('usDcaFee', 0, 1000, '請填 0～1,000 美元，或留空');
  if (Object.keys(errors).length) return { profile: null, errors };
  return {
    profile: {
      twDiscount: Number((twDiscount / 10).toFixed(6)),
      twMinFee,
      usRate: Number((usRate / 100).toFixed(8)),
      usEtfFee,
      usMinFee,
      ukRate: Number((ukRate / 100).toFixed(8)),
      ukMinFee,
      twDcaFee,
      usDcaRate: usDcaRate == null ? null : Number((usDcaRate / 100).toFixed(8)),
      usDcaFee,
    },
    errors,
  };
}

/**
 * 一家券商的手續費率（設定 → 費率 → 某一列鑽進來）。
 *
 * 單位用券商的講法：台股「幾折」、複委託「%」。證交稅與美國證管會徵費是法定的，
 * 不分券商、不能改，只寫在說明裡。
 */
export default function FeesView({ code, fees, editable, formId, onState, onSaved, saved, onDraft }: Props) {
  const isMobile = useIsMobile();
  const stack = isMobile ? 'mx-set-panel' : 'mf-stack';
  const formRef = useRef<HTMLFormElement>(null);
  const profile = useMemo(() => feeProfileOf(fees, code), [fees, code]);
  // 舊後端（snapshot 沒有 default）只看得到台股兩欄，整頁唯讀
  const canEdit = editable && Boolean(fees?.default);
  const [draft, setDraft] = useState<FeeDraft | null>(() => saved ?? (profile ? toDraft(profile) : null));
  const [errors, setErrors] = useState<Errors>({});
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<Msg>(null);

  // 換了券商、snapshot 剛到、或儲存後費率真的變了才重新帶入。比內容不比物件：
  // 自動更新每隔一段時間就換一份 snapshot，比物件的話打到一半會被洗掉
  const profileKey = JSON.stringify(profile);
  const seenKey = useRef(profileKey);
  useEffect(() => {
    // 剛掛上時草稿已經帶好了（可能是上次沒存的那份），不要用費率蓋掉
    if (seenKey.current === profileKey) return;
    seenKey.current = profileKey;
    setDraft(profile ? toDraft(profile) : null);
    setErrors({});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [profileKey]);

  const dirty = Boolean(draft && profile && JSON.stringify(draft) !== JSON.stringify(toDraft(profile)));
  const canSubmit = canEdit && dirty && !busy;
  useEffect(() => {
    onState({ busy, canSubmit });
  }, [busy, canSubmit, onState]);
  useEffect(() => {
    onDraft?.(code, dirty && draft ? draft : undefined);
  }, [code, dirty, draft, onDraft]);

  // 儲存鈕黏在畫面底部，填錯的欄位多半在畫面外：帶過去並給焦點，不然看起來像按了沒反應
  const [reveal, setReveal] = useState(0);
  useEffect(() => {
    if (reveal && formRef.current) revealFirstError(formRef.current);
  }, [reveal]);
  const wrong = Object.values(errors).filter(Boolean).length;

  const set = (key: keyof FeeDraft) => (e: { target: { value: string } }) => {
    const value = e.target.value;
    setDraft((cur) => (cur ? { ...cur, [key]: value } : cur));
    setErrors((cur) => ({ ...cur, [key]: undefined }));
  };

  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (!draft || !canSubmit) return;
    const { profile: next, errors: errs } = fromDraft(draft);
    if (!next) {
      setErrors(errs);
      if (isMobile) {
        setMsg(null);
        setReveal((n) => n + 1);
      }
      return;
    }
    setBusy(true);
    setMsg(null);
    try {
      const body = code === 'default' ? { default: next } : { brokers: { [code]: next } as Partial<Record<FeeBroker, FeeProfile>> };
      const snap = await api.setFees(body);
      onDraft?.(code, undefined);
      onSaved(snap);
      setMsg({ kind: 'ok', text: '已儲存，之後的記帳試算與持股的賣出估算都會用新的費率。' });
    } catch (e) {
      setMsg({ kind: 'err', text: e instanceof Error ? e.message : '儲存失敗' });
    } finally {
      setBusy(false);
    }
  };

  if (!draft && isMobile) {
    // 費率跟著 snapshot 來；讀不到時最上面已經有橫幅與重試，這裡不要一直寫「讀取中」
    return <p className="mx-empty">費率跟資產資料一起讀取，讀到之後會出現在這裡。</p>;
  }
  if (!draft) {
    return <p className="notice info">讀取費率中…</p>;
  }

  const ro = !canEdit || busy;
  const field = (key: keyof FeeDraft, label: string, hint?: string, placeholder?: string) => {
    const input = { value: draft[key], onChange: set(key), readOnly: ro, placeholder };
    if (!isMobile) return <Field label={label} hint={hint} error={errors[key]}><NumberInput {...input} /></Field>;
    const { name, unit, lead } = splitUnit(label);
    return (
      <Field label={name} hint={hint} error={errors[key]}>
        <FeeInput {...input} aria-label={label} unit={unit} lead={lead} />
      </Field>
    );
  };

  if (isMobile) {
    return (
      <div className={cx(stack, ro && !busy && 'is-ro')}>
        {msg ? <Notice msg={msg} /> : wrong > 0 && <Notice msg={{ kind: 'err', text: `有 ${wrong} 個欄位要修正` }} />}
        <p className="mx-set-foot mx-set-who">
          {code === 'default'
            ? '沒有標券商、或不是國泰／永豐／富邦的交易與持股，都用這組費率。'
            : '預設值是 2026 年 11 月查到的電子下單牌告，實際依你的優惠調整。'}
          {!editable && <span>費率存在桌面版，要修改請到桌面版的設定。</span>}
        </p>
        <form id={formId} ref={formRef} className={stack} onSubmit={save} noValidate>
          <Section label="台股">
            {() => (
              <>
                {field('twDiscount', '手續費折扣（折）', '0.1425% × 折扣；10 = 無折扣')}
                {field('twMinFee', '每筆最低手續費（元）')}
              </>
            )}
          </Section>
          <Section label="美股（複委託）">
            {() => (
              <>
                {field('usRate', '手續費率（%）')}
                {field('usEtfFee', 'ETF 每筆均一價（US$）', '留空 = ETF 也照手續費率', '照費率')}
                {field('usMinFee', '每筆最低手續費（US$）', '0 = 無最低收費')}
              </>
            )}
          </Section>
          <Section label="定期定額">
            {() => (
              <>
                {field('twDcaFee', '台股每筆手續費（元）', '每次扣款固定收；留空 = 照上面的台股費率', '照台股費率')}
                {field('usDcaFee', '美股每筆手續費（US$）', '有填就優先，ETF 也是', '照費率')}
                {field('usDcaRate', '美股手續費率（%）', '無最低收費；兩格都留空 = 照上面的美股費率', '照美股費率')}
              </>
            )}
          </Section>
          <Section label="英股（複委託）">
            {() => (
              <>
                {field('ukRate', '手續費率（%）')}
                {field('ukMinFee', '每筆最低手續費', '跟著成交幣別；0 = 無最低收費')}
              </>
            )}
          </Section>
        </form>
        <p className="mx-set-foot">
          <span>費率用在記帳試算與持股的賣出估算。</span>
          <span>
            證交稅是法定稅率，不分券商：一般股票 {TAX_TEXT.stock}、{TAX_TEXT.etf}；美股賣出另收美國證管會徵費 0.00206%。
          </span>
        </p>
      </div>
    );
  }

  return (
    <div className={stack}>
      {msg && <Notice msg={msg} />}
      <p className="notice info">
        {code === 'default'
          ? '沒有標券商、或不是國泰／永豐／富邦的交易與持股，都用這組費率。'
          : '預設值是 2026 年 11 月查到的電子下單牌告，實際依你的優惠（新戶、月退、交易量級距）調整。'}
        {!editable && ' 費率存在桌面版，要修改請到桌面版的設定。'}
      </p>
      <form id={formId} className={stack} onSubmit={save} noValidate>
        <Section label="台股">
          {() => (
            <div className="st-grid-2">
              {field('twDiscount', '手續費折扣（折）', '0.1425% × 折扣；10 = 無折扣')}
              {field('twMinFee', '每筆最低手續費（元）')}
            </div>
          )}
        </Section>
        <Section label="美股（複委託）">
          {() => (
            <>
              <div className="st-grid-2">
                {field('usRate', '手續費率（%）')}
                {field('usEtfFee', 'ETF 每筆均一價（US$）', '留空 = ETF 也照手續費率', '照費率')}
              </div>
              <div className="st-grid-2">{field('usMinFee', '每筆最低手續費（US$）', '0 = 無最低收費')}</div>
            </>
          )}
        </Section>
        <Section label="定期定額">
          {() => (
            <>
              <div className="st-grid-2">
                {field('twDcaFee', '台股每筆手續費（元）', '每次扣款固定收；留空 = 照上面的台股費率', '照台股費率')}
              </div>
              <div className="st-grid-2">
                {field('usDcaFee', '美股每筆手續費（US$）', '有填就優先，ETF 也是', '照費率')}
                {field('usDcaRate', '美股手續費率（%）', '無最低收費；兩格都留空 = 照上面的美股費率', '照美股費率')}
              </div>
            </>
          )}
        </Section>
        <Section label="英股（複委託）">
          {() => (
            <div className="st-grid-2">
              {field('ukRate', '手續費率（%）')}
              {field('ukMinFee', '每筆最低手續費', '跟著成交幣別；0 = 無最低收費')}
            </div>
          )}
        </Section>
      </form>
      <p className="st-note">
        證交稅是法定稅率，不分券商：一般股票 {TAX_TEXT.stock}、{TAX_TEXT.etf}；美股賣出另收美國證管會徵費 0.00206%。
      </p>
    </div>
  );
}
