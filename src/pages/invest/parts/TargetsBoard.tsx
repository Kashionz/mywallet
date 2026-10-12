import { useState } from 'react';
import Badge from '../../../components/wb/Badge';
import { RebalanceList, TargetHint } from '../../../components/wb/TargetsSplit';
import { twdMoney } from '../../../format';
import {
  TARGET_COLORS,
  TARGET_KEYS,
  TARGET_LABELS,
  cashDestination,
  currentLabels,
  goalText,
  ppText,
  previewRows,
  targetNum,
  targetPctText,
} from '../../../selectors/rebalance';
import type { Rebalance, RebalanceRow, TargetKey } from '../../../types';

type Targets = Record<TargetKey, number>;

interface Props {
  rebalance: Rebalance;
  /**
   * 存新的目標；回傳 true = 存好了（草稿收掉）。省略 = 唯讀，只看不調。
   * 寫入衝突已經處理掉（重抓了資料）時回 false，草稿留著讓人再存一次。
   */
  onSave?: (targets: Targets) => Promise<boolean>;
  /** 右卡標題列的「試算」 */
  onSimulate?: () => void;
  /**
   * 手機：兩張卡上下疊（`.m-card`），目標的 −／＋ 自己一行（一行放不下名稱、
   * 狀態與輸入框），沒有底部那句建議（下面那張卡就是建議）。
   */
  mobile?: boolean;
}

const savedTargets = (r: Rebalance): Targets => ({
  stock: r.targets.stock,
  usStock: r.targets.usStock ?? 0,
  crypto: r.targets.crypto ?? 0,
  cash: r.targets.cash,
});

const same = (a: number, b: number) => Math.abs(a - b) < 0.005;

/** 這一列差多少、該怎麼辦：講金額，不講百分點 */
function gapText(row: RebalanceRow, band: number, cashTo: string): string {
  const amt = twdMoney(Math.abs(row.amount));
  if (row.action === 'reduce') return `比目標多 ${amt} · ${row.key === 'cash' ? `可${cashTo}` : '建議賣出'}`;
  if (row.action === 'add') return `比目標少 ${amt}${row.key === 'cash' ? '' : ' · 建議買進'}`;
  return `在目標 ±${band}pp 以內`;
}

/**
 * 投資 › 目標配置的兩張卡（桌機左右、手機上下，同一份邏輯）。
 *
 * 左卡每一類一列：現在的比重（色條）、目標（刻度線）與容許範圍（淺色帶）畫在同
 * 一條上，下面直接講「比目標多／少多少錢」。目標在列上用 −／＋ 或直接打字就能改，
 * 改了馬上看得到條與金額怎麼變，按「儲存目標」才送出。
 *
 * 現金不能直接改：它永遠是「100% − 其他類」，所以各類加起來一定是 100%，不會有
 * 「加起來 95%」這種要人自己湊的狀況。還沒有的類別（美股、加密貨幣）從下面加。
 *
 * 右卡是逐檔的再平衡建議 —— 那是後端依**已存的**目標分攤的，草稿還沒存時先收起來，
 * 不拿舊目標的建議配新目標的條。
 */
export default function TargetsBoard({ rebalance: r, onSave, onSimulate, mobile = false }: Props) {
  const saved = savedTargets(r);
  /** 非現金各類的草稿（字串：打到一半可以是空的）；null = 沒在改 */
  const [draft, setDraft] = useState<Partial<Record<TargetKey, string>> | null>(null);
  /** 這次才加進來、後端還沒給列的類別 */
  const [added, setAdded] = useState<TargetKey[]>([]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');

  const keys = TARGET_KEYS.filter((k) => r.rows.some((row) => row.key === k) || added.includes(k));
  const movable = keys.filter((k) => k !== 'cash');
  const missing = TARGET_KEYS.filter((k) => !keys.includes(k));

  const valueOf = (k: TargetKey): number => {
    const raw = draft?.[k];
    if (raw === undefined) return saved[k];
    const n = Number(raw);
    return Number.isFinite(n) && n > 0 ? n : 0;
  };
  const others = (k: TargetKey) => movable.filter((x) => x !== k).reduce((a, x) => a + valueOf(x), 0);
  const targets: Targets = { stock: 0, usStock: 0, crypto: 0, cash: 0 };
  for (const k of movable) targets[k] = valueOf(k);
  targets.cash = Math.max(0, 100 - movable.reduce((a, k) => a + targets[k], 0));

  const dirty = TARGET_KEYS.some((k) => !same(targets[k], saved[k]));
  const rows = dirty || added.length > 0 ? previewRows(r, targets, keys) : r.rows;
  const labels = currentLabels(rows);
  const cashTo = cashDestination(rows);

  /** 改某一類：夾在 0 與「100 − 其他類」之間，現金才不會變負的 */
  const setTarget = (k: TargetKey, text: string) => {
    setErr('');
    const cleaned = text.replace(/[^\d.]/g, '');
    const max = 100 - others(k);
    const n = Number(cleaned);
    setDraft((cur) => ({ ...cur, [k]: cleaned !== '' && Number.isFinite(n) && n > max ? targetNum(max) : cleaned }));
  };
  /** −／＋：走到下一個整數（66.7 按 ＋ 是 67，不是 67.7） */
  const step = (k: TargetKey, dir: 1 | -1) => {
    const v = valueOf(k);
    const next = dir > 0 ? Math.floor(v + 1e-9) + 1 : Math.ceil(v - 1e-9) - 1;
    setTarget(k, String(Math.max(0, next)));
  };

  const reset = () => {
    setDraft(null);
    setAdded([]);
    setErr('');
  };

  const save = async () => {
    if (!onSave || busy) return;
    setBusy(true);
    setErr('');
    try {
      if (await onSave(targets)) reset();
    } catch (e) {
      setErr(e instanceof Error ? e.message : '儲存失敗');
    } finally {
      setBusy(false);
    }
  };

  const changes = TARGET_KEYS.filter((k) => !same(targets[k], saved[k]))
    .map((k) => `${TARGET_LABELS[k]} ${targetNum(saved[k])} → ${targetNum(targets[k])}%`)
    .join('、');

  return (
    <div className={mobile ? 'm-stack' : 'tg-split'}>
      <section className={mobile ? 'm-card iv-mg tgb sm' : 'wb-card tg-card tgb'} aria-label="類別配置">
        <div className="tg-head">
          {mobile ? (
            <div className="iv-mg-title">
              目標配置 <span className="num">{goalText({ targets, rows })}</span>
            </div>
          ) : (
            <h2 className="wb-card-title">類別配置</h2>
          )}
          <span className="tgb-legend" aria-hidden="true">
            <i className="k fill" />
            現在
            <i className="k tick" />
            目標
            <i className="k band" />
            容許範圍 ±{r.band}pp
          </span>
        </div>

        {rows.map((row) => {
          const over = row.action === 'reduce';
          const under = row.action === 'add';
          const editable = Boolean(onSave) && row.key !== 'cash';
          const bandLeft = Math.max(0, row.targetPct - r.band);
          const bandRight = Math.min(100, row.targetPct + r.band);
          return (
            <div key={row.key} className="tgb-row" role="group" aria-label={row.label}>
              <div className="tgb-top">
                <span className="tgb-name">
                  <i style={{ background: TARGET_COLORS[row.key] }} aria-hidden="true" />
                  {row.label}
                </span>
                {over || under ? (
                  <Badge tone={over ? 'warn' : 'neutral'}>
                    {over ? '超配' : '低配'} {ppText(row.driftPct)}
                  </Badge>
                ) : (
                  <Badge>已達標</Badge>
                )}
                <span className="tgb-target">
                  <span className="k">目標</span>
                  {editable ? (
                    <>
                      <button
                        type="button"
                        className="tgb-step"
                        aria-label={`${row.label}目標減 1%`}
                        disabled={busy || row.targetPct <= 0}
                        onClick={() => step(row.key, -1)}
                      >
                        −
                      </button>
                      <input
                        className="tgb-input num"
                        inputMode="decimal"
                        aria-label={`${row.label}目標（%）`}
                        value={draft?.[row.key] ?? targetNum(saved[row.key])}
                        disabled={busy}
                        onChange={(e) => setTarget(row.key, e.target.value)}
                        onFocus={(e) => e.target.select()}
                      />
                      <span className="u">%</span>
                      <button
                        type="button"
                        className="tgb-step"
                        aria-label={`${row.label}目標加 1%`}
                        disabled={busy || targets.cash <= 0}
                        onClick={() => step(row.key, 1)}
                      >
                        ＋
                      </button>
                    </>
                  ) : (
                    <span
                      className="tgb-fixed num"
                      title={row.key === 'cash' && onSave ? '現金＝100% − 其他類，調整其他類就會跟著變' : undefined}
                    >
                      {targetPctText(row.targetPct)}
                      {row.key === 'cash' && onSave && <span className="auto">自動</span>}
                    </span>
                  )}
                </span>
              </div>

              <div className="tgb-bar">
                <div className="band" style={{ left: `${bandLeft}%`, width: `${bandRight - bandLeft}%` }} />
                <div
                  className="fill"
                  style={{ width: `${Math.min(100, row.currentPct)}%`, background: TARGET_COLORS[row.key] }}
                />
                <div className="tick" style={{ left: `${Math.min(100, row.targetPct)}%` }} />
              </div>

              <div className="tgb-bot num">
                <span className="v">
                  現在 {labels[row.key]} · {twdMoney(row.current)}
                </span>
                <span className={`g${over ? ' warn' : ''}`}>{gapText(row, r.band, cashTo)}</span>
              </div>
            </div>
          );
        })}

        {onSave && missing.length > 0 && (
          <div className="tgb-add">
            <span className="k">加入類別</span>
            {missing.map((k) => (
              <button
                key={k}
                type="button"
                className="pill sm"
                disabled={busy}
                onClick={() => setAdded((cur) => [...cur, k])}
              >
                ＋ {TARGET_LABELS[k]}
              </button>
            ))}
          </div>
        )}

        {dirty ? (
          <div className="tgb-save" role="status">
            <span className="msg">
              <b>尚未儲存</b>
              <span className="num">{changes}</span>
              {err && <span className="err">{err}</span>}
            </span>
            <button type="button" className="pill" disabled={busy} onClick={reset}>
              取消
            </button>
            <button type="button" className="pill primary" disabled={busy} onClick={() => void save()}>
              {busy ? '儲存中…' : '儲存目標'}
            </button>
          </div>
        ) : (
          !mobile && <TargetHint rebalance={r} />
        )}
      </section>

      <section className={mobile ? 'm-card iv-m iv-mrb' : 'wb-card rb-card'} aria-label="再平衡建議">
        <div className={mobile ? 'm-card-title' : 'rb-title tgb-rb-title'}>
          {mobile ? <span>再平衡建議</span> : <h2 className="wb-card-title">再平衡建議</h2>}
          {onSimulate && !dirty && (
            <button type="button" className="fm-link" onClick={onSimulate}>
              試算
            </button>
          )}
        </div>
        {dirty ? (
          <div className="wb-empty">目標還沒儲存。儲存之後，這裡會依新的目標列出每一檔該買賣多少。</div>
        ) : (
          <RebalanceList rebalance={r} size={mobile ? 'sm' : 'lg'} />
        )}
      </section>
    </div>
  );
}
