import Badge from '../../../components/wb/Badge';
import { RebalanceList } from '../../../components/wb/TargetsSplit';
import { twdMoney } from '../../../format';
import { TARGET_COLORS, TARGET_LABELS, ppText, targetPctText } from '../../../selectors/rebalance';
import type { Rebalance, RebalanceRow } from '../../../types';
import { fillStyle } from '../../../components/wb/barFill';
import { useTargetsDraft, type Targets } from './useTargetsDraft';

interface Props {
  rebalance: Rebalance;
  /**
   * 存新的目標；回傳 true = 存好了（草稿收掉）。省略 = 唯讀，只看不調。
   * 寫入衝突已經處理掉（重抓了資料）時回 false，草稿留著讓人再存一次。
   */
  onSave?: (targets: Targets) => Promise<boolean>;
  /** 再平衡建議標題列的「試算」 */
  onSimulate?: () => void;
}

/** 這一列差多少、該怎麼辦：講金額，不講百分點 */
function gapText(row: RebalanceRow, band: number, cashTo: string): string {
  const amt = twdMoney(Math.abs(row.amount));
  if (row.action === 'reduce') return `比目標多 ${amt} · ${row.key === 'cash' ? `可${cashTo}` : '建議賣出'}`;
  if (row.action === 'add') return `比目標少 ${amt}${row.key === 'cash' ? '' : ' · 建議買進'}`;
  return `在目標 ±${band}pp 以內`;
}

/**
 * 桌機 投資 › 配置的「目標配置」兩段（左右兩欄，沒有外框卡片，靠區塊標題與髮絲線分開）。
 * 草稿邏輯在 `useTargetsDraft`。
 *
 * 左欄每一類一列：現在的比重（色條）、目標（刻度線）與容許範圍（淺色帶）畫在同
 * 一條上，下面直接講「比目標多／少多少錢」。目標在列上用 −／＋ 或直接打字就能改，
 * 改了馬上看得到條與金額怎麼變，按「儲存目標」才送出。
 *
 * 現金不能直接改：它永遠是「100% − 其他類」，所以各類加起來一定是 100%，不會有
 * 「加起來 95%」這種要人自己湊的狀況。還沒有的類別（美股、加密貨幣）從下面加。
 *
 * 右欄是逐檔的再平衡建議 —— 那是後端依**已存的**目標分攤的，草稿還沒存時先收起來，
 * 不拿舊目標的建議配新目標的條。
 */
export default function TargetsBoard({ rebalance: r, onSave, onSimulate }: Props) {
  const { rows, labels, cashTo, targets, missing, dirty, busy, err, changes, textOf, setTarget, step, add, reset, save } =
    useTargetsDraft(r, onSave);

  return (
    <div className="iv-tg">
      <section className="iv-sec iv-tg-cats tgb" aria-label="類別配置">
        <div className="iv-sec-head tg-head">
          <h2 className="iv-sec-title">類別配置</h2>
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
                        value={textOf(row.key)}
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
                  className="fill fx-fill"
                  style={fillStyle(row.currentPct, { background: TARGET_COLORS[row.key] })}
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
                onClick={() => add(k)}
              >
                ＋ {TARGET_LABELS[k]}
              </button>
            ))}
          </div>
        )}

        {dirty && (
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
        )}
      </section>

      <section className="iv-sec iv-tg-rb" aria-label="再平衡建議">
        <div className="iv-sec-head">
          <h2 className="iv-sec-title">再平衡建議</h2>
          {onSimulate && !dirty && (
            <button type="button" className="fm-link iv-sec-link" onClick={onSimulate}>
              試算
            </button>
          )}
        </div>
        {dirty ? (
          <div className="wb-empty">目標還沒儲存。儲存之後，這裡會依新的目標列出每一檔該買賣多少。</div>
        ) : (
          <RebalanceList rebalance={r} />
        )}
      </section>
    </div>
  );
}
