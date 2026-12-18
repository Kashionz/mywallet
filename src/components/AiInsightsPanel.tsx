import { Fragment, useEffect, useRef, useState } from 'react';
import { motion, useReducedMotion } from 'motion/react';
import { api, ApiError, isAbortError } from '../api';
import { easeOutSoft } from '../motion';
import type { AiAnalysis, Snapshot } from '../types';
import SelectInput from './form/SelectInput';

/*
 * 新結果浮現（UI Stacks content-resolve）：摘要、每則觀察、每條建議依序往上 8px
 * 淡入，0.42s easeOutSoft、每塊晚 0.06s。不加模糊：毛玻璃面板多時 filter 會掉幀。
 * 減少動態效果時只淡入、不位移（從來源拿掉 y，見 motion.ts 的 calm）。
 */
const RESOLVE_FROM = { opacity: 0, y: 8 };
const RESOLVE_TO = { opacity: 1, y: 0 };
const RESOLVE_FROM_CALM = { opacity: 0 };
const RESOLVE_TO_CALM = { opacity: 1 };
/** 第幾塊之後不再往後延（觀察＋建議很多時，最後一塊也在 0.7s 內出現） */
const RESOLVE_MAX_STEP = 12;

const RISK_LABEL = {
  low: '較低',
  medium: '中等',
  high: '較高',
} as const;

const PRIORITY_LABEL = {
  high: '優先',
  medium: '其次',
  low: '可考慮',
} as const;

interface Props {
  snap: Snapshot;
}

/** 歷史紀錄的名稱：哪一天幾點分析的 */
const stamp = (createdAt: string): string =>
  new Date(createdAt).toLocaleString('zh-TW', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });

const failText = (cause: unknown): string => (cause instanceof ApiError ? cause.message : '產生分析時發生錯誤');

/** API Key 沒設定時，告訴使用者去哪裡設定 */
const KeyHint = () => (
  <small>
    本機請在 <code>backend/config.ini</code> 的 <code>[openai]</code> 設定；
    雲端請設定 <code>OPENAI_API_KEY</code> secret。
  </small>
);

/** 眉標前的小星芒（inline SVG：符號字元在 Windows 上會被字型替補成大小不一的字） */
function SparkGlyph() {
  return (
    <svg className="ai-glyph" viewBox="0 0 24 24" aria-hidden="true" fill="currentColor">
      <path d="M12 2.5c.5 4.6 2.4 6.9 7.5 7.5v.4c-5.1.6-7 2.9-7.5 7.5h-.4c-.5-4.6-2.4-6.9-7.5-7.5v-.4c5.1-.6 7-2.9 7.5-7.5z" />
    </svg>
  );
}

/** 隱私說明前的鎖頭 */
function LockGlyph() {
  return (
    <svg
      className="ai-glyph"
      viewBox="0 0 24 24"
      aria-hidden="true"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.9"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <rect x="5" y="10.5" width="14" height="10" rx="2.4" />
      <path d="M8.5 10.5V7.8a3.5 3.5 0 0 1 7 0v2.7" />
    </svg>
  );
}

/** 按需產生的 AI 健檢。結果保存為獨立歷史，不寫進資產或帳務資料。 */
export default function AiInsightsPanel({ snap }: Props) {
  const [analysis, setAnalysis] = useState<AiAnalysis | null>(null);
  const [history, setHistory] = useState<AiAnalysis[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const controller = useRef<AbortController | null>(null);
  // 哪一份分析要播浮現：按「開始／重新分析」拿到的、或從歷史紀錄切過去的。
  // 打開面板時讀回來的最新一份不播（子分頁切換已經淡入過一次）；輪詢重畫不改它
  const [revealId, setRevealId] = useState<string | null>(null);
  const calm = useReducedMotion();

  const show = (next: AiAnalysis) => {
    setRevealId(next.id);
    setAnalysis(next);
  };

  useEffect(() => {
    const historyController = new AbortController();
    void api
      .aiAnalyses(20, historyController.signal)
      .then((result) => {
        // 歷史讀得慢時，新的分析可能已經先回來了：合併，不要把剛做好的那份蓋掉
        setHistory((current) => {
          const have = new Set(current.map((item) => item.id));
          return [...current, ...result.analyses.filter((item) => !have.has(item.id))].slice(0, 20);
        });
        setAnalysis((current) => current ?? result.analyses[0] ?? null);
      })
      .catch((cause) => {
        if (!isAbortError(cause)) setError('讀取已保存的分析紀錄失敗');
      });
    return () => {
      historyController.abort();
      controller.current?.abort();
    };
  }, []);

  const run = async () => {
    controller.current?.abort();
    const next = new AbortController();
    controller.current = next;
    setLoading(true);
    setError(null);
    try {
      const result = await api.analyzePortfolio(next.signal);
      show(result);
      setHistory((current) => [result, ...current.filter((item) => item.id !== result.id)].slice(0, 20));
    } catch (cause) {
      if (isAbortError(cause)) return;
      setError(failText(cause));
    } finally {
      if (controller.current === next) setLoading(false);
    }
  };

  const hasAssets = snap.totals.total > 0 || snap.totals.liabilities > 0;

  const reveal = analysis !== null && analysis.id === revealId && import.meta.env.MODE !== 'test';
  /** 第 step 塊的浮現；不播時不帶任何動畫屬性（直接是最終樣子） */
  const resolve = (step: number) =>
    reveal
      ? {
          initial: calm ? RESOLVE_FROM_CALM : RESOLVE_FROM,
          animate: calm ? RESOLVE_TO_CALM : RESOLVE_TO,
          transition: { duration: 0.42, ease: easeOutSoft, delay: Math.min(step, RESOLVE_MAX_STEP) * 0.06 },
        }
      : {};
  const highlightCount = analysis?.highlights.length ?? 0;
  const suggestionStep = (index: number) => 1 + highlightCount + index;

  return (
    // 不另外做進場動畫：子分頁切換已經淡入過一次，面板再晚 90ms 滑進來是重複的第二段
    // 跟其他內容卡同一層（wb-card），不是舊版的 .glass.panel
    <section className="wb-card ai-insights">
      <div className="panel-head ai-insights-head">
        <div>
          <div className="ai-eyebrow">
            <SparkGlyph />
            AI 財務健檢
          </div>
          <h2>{analysis ? '你的資產觀察' : '即時分析資產配置'}</h2>
          <p className="sub">
            {analysis
              ? `風險程度：${RISK_LABEL[analysis.riskLevel]}`
              : '綜合資產配置、負債與最近 12 個月消費，找出改善空間'}
          </p>
        </div>
        <span className="grow" />
        {history.length > 1 && (
          <label className="ai-history-select">
            <span>歷史紀錄</span>
            <SelectInput
              value={analysis?.id ?? ''}
              onChange={(event) => {
                const selected = history.find((item) => item.id === event.target.value);
                if (selected) show(selected);
              }}
            >
              {history.map((item) => (
                <option key={item.id} value={item.id}>
                  {stamp(item.createdAt)}
                </option>
              ))}
            </SelectInput>
          </label>
        )}
        {/* 分析中不用 disabled：按下去之後鈕變 disabled，焦點會掉到 body（鍵盤使用者就迷路了）。
            沒有資料時才是真的不能按 */}
        <button
          type="button"
          className="pill primary ai-run"
          aria-disabled={loading || undefined}
          aria-busy={loading || undefined}
          onClick={() => {
            if (!loading) void run();
          }}
          disabled={!hasAssets}
        >
          {loading ? '分析中…' : analysis ? '重新分析' : '開始分析'}
        </button>
      </div>

      {!hasAssets && <div className="ai-empty">先加入資產或負債資料，AI 才能開始分析。</div>}

      {loading && (
        <div className="ai-loading" role="status" aria-live="polite">
          <span className="ai-pulse" aria-hidden="true" />
          正在整理資產結構並產生建議，通常需要幾秒鐘…
        </div>
      )}

      {error && (
        <div className="notice err ai-error" role="alert">
          {error}
          {error.includes('API Key') && <KeyHint />}
        </div>
      )}

      {analysis && !loading && (
        <div className="ai-result" aria-live="polite">
          {/* 以分析 id 為 key：換一份分析才整批重掛、播浮現；live region 本身留著，
              換歷史紀錄時讀屏照舊會念新內容 */}
          <Fragment key={analysis.id}>
            <motion.p className="ai-summary" {...resolve(0)}>
              {analysis.summary}
            </motion.p>

            {analysis.highlights.length > 0 && (
              <div className="ai-highlights">
                {analysis.highlights.map((item, index) => (
                  <motion.article
                    className={`ai-highlight ${item.tone}`}
                    key={`${item.title}-${index}`}
                    {...resolve(1 + index)}
                  >
                    <span className="ai-highlight-dot" aria-hidden="true" />
                    <div>
                      <h3>{item.title}</h3>
                      <p>{item.detail}</p>
                    </div>
                  </motion.article>
                ))}
              </div>
            )}

            <div className="ai-suggestions">
              {/* 小標跟第一條建議一起出現，不先孤零零掛在那裡 */}
              <motion.h3 {...resolve(suggestionStep(0))}>下一步建議</motion.h3>
              {analysis.suggestions.map((item, index) => (
                <motion.article className="ai-suggestion" key={`${item.title}-${index}`} {...resolve(suggestionStep(index))}>
                  <div className="ai-suggestion-number">{index + 1}</div>
                  <div>
                    <div className="ai-suggestion-title">
                      <h4>{item.title}</h4>
                      <span className={`ai-priority ${item.priority}`}>
                        {PRIORITY_LABEL[item.priority]}
                      </span>
                    </div>
                    <p>{item.reason}</p>
                    <strong>{item.action}</strong>
                  </div>
                </motion.article>
              ))}
            </div>

            <motion.footer className="ai-footnote" {...resolve(suggestionStep(analysis.suggestions.length))}>
              <span>{analysis.disclaimer}</span>
              <span>
                已保存於 {new Date(analysis.createdAt).toLocaleString('zh-TW')} · 模型：{analysis.model}
              </span>
            </motion.footer>
          </Fragment>
        </div>
      )}

      {!analysis && !loading && hasAssets && !error && (
        <div className="ai-privacy">
          <LockGlyph />
          會傳送彙整金額、持股比例、負債條件，以及最近 12 個月的消費品項與備註；不傳送帳號、銀行名稱、商家或憑證。
        </div>
      )}
    </section>
  );
}
