import { useEffect, useRef, useState } from 'react';
import { api, ApiError, isAbortError } from '../api';
import type { AiAnalysis, Snapshot } from '../types';
import MotionPanel from './MotionPanel';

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

/** 按需產生的 AI 健檢。結果保存為獨立歷史，不寫進資產或帳務資料。 */
export default function AiInsightsPanel({ snap }: Props) {
  const [analysis, setAnalysis] = useState<AiAnalysis | null>(null);
  const [history, setHistory] = useState<AiAnalysis[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const controller = useRef<AbortController | null>(null);

  useEffect(() => {
    const historyController = new AbortController();
    void api
      .aiAnalyses(20, historyController.signal)
      .then((result) => {
        setHistory(result.analyses);
        setAnalysis(result.analyses[0] ?? null);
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
      setAnalysis(result);
      setHistory((current) => [result, ...current.filter((item) => item.id !== result.id)].slice(0, 20));
    } catch (cause) {
      if (isAbortError(cause)) return;
      setError(cause instanceof ApiError ? cause.message : '產生分析時發生錯誤');
    } finally {
      if (controller.current === next) setLoading(false);
    }
  };

  const hasAssets = snap.totals.total > 0 || snap.totals.liabilities > 0;

  return (
    <MotionPanel className="glass panel ai-insights" index={3}>
      <div className="panel-head ai-insights-head">
        <div>
          <div className="ai-eyebrow">✦ AI 財務健檢</div>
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
            <select
              value={analysis?.id ?? ''}
              onChange={(event) => {
                const selected = history.find((item) => item.id === event.target.value);
                if (selected) setAnalysis(selected);
              }}
            >
              {history.map((item) => (
                <option key={item.id} value={item.id}>
                  {new Date(item.createdAt).toLocaleString('zh-TW', {
                    month: 'numeric',
                    day: 'numeric',
                    hour: '2-digit',
                    minute: '2-digit',
                  })}
                </option>
              ))}
            </select>
          </label>
        )}
        <button
          type="button"
          className="btn primary ai-run"
          onClick={() => void run()}
          disabled={loading || !hasAssets}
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
          {error.includes('API Key') && (
            <small>
              本機請在 <code>backend/config.ini</code> 的 <code>[openai]</code> 設定；
              雲端請設定 <code>OPENAI_API_KEY</code> secret。
            </small>
          )}
        </div>
      )}

      {analysis && !loading && (
        <div className="ai-result" aria-live="polite">
          <p className="ai-summary">{analysis.summary}</p>

          {analysis.highlights.length > 0 && (
            <div className="ai-highlights">
              {analysis.highlights.map((item, index) => (
                <article className={`ai-highlight ${item.tone}`} key={`${item.title}-${index}`}>
                  <span className="ai-highlight-dot" aria-hidden="true" />
                  <div>
                    <h3>{item.title}</h3>
                    <p>{item.detail}</p>
                  </div>
                </article>
              ))}
            </div>
          )}

          <div className="ai-suggestions">
            <h3>下一步建議</h3>
            {analysis.suggestions.map((item, index) => (
              <article className="ai-suggestion" key={`${item.title}-${index}`}>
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
              </article>
            ))}
          </div>

          <footer className="ai-footnote">
            <span>{analysis.disclaimer}</span>
            <span>
              已保存於 {new Date(analysis.createdAt).toLocaleString('zh-TW')} · 模型：{analysis.model}
            </span>
          </footer>
        </div>
      )}

      {!analysis && !loading && hasAssets && !error && (
        <div className="ai-privacy">
          <span aria-hidden="true">◎</span>
          會傳送彙整金額、持股比例、負債條件，以及最近 12 個月的消費品項與備註；不傳送帳號、銀行名稱、商家或憑證。
        </div>
      )}
    </MotionPanel>
  );
}
