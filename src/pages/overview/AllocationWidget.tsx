import { AnimatePresence, motion } from 'motion/react';
import { useMemo, useState } from 'react';
import Badge from '../../components/wb/Badge';
import Donut from '../../components/wb/Donut';
import Segmented from '../../components/wb/Segmented';
import { holdingCurrencyPrice, money2, pct, qtyLabel, ratioPct, twdMoney, twdSigned } from '../../format';
import {
  allocation,
  type AllocCashItem,
  type AllocGroup,
  type AllocHoldingItem,
  type AllocKey,
  type AllocMode,
} from '../../selectors/allocation';
import { toneClass, trendOf } from '../../selectors/holdings';
import type { Snapshot } from '../../types';
import { HoldingMasked } from '../../components/TotalsPrivacy';
import { useHoldingAmountsHidden } from '../../privacy';

interface Props {
  snap: Snapshot;
  /** 手機：放進「結構」分段的 m-card，上下堆疊 */
  mobile?: boolean;
}

const MODES: readonly { value: AllocMode; label: string }[] = [
  { value: 'all', label: '總資產' },
  { value: 'invested', label: '已投資' },
];

/**
 * 互動式資產配置分析器（總覽 › 資產配置；手機在「結構」分段裡）。
 *
 * 甜甜圈 ＋ 圖例：預設選中比例最大的類別；點一段（或圖例那一列）換成那一類，圓心是
 * 那一類的名稱、台幣總額與比例，下面（桌機在右邊）展開明細；再點一次收起，圓心回到總額。
 *
 * 不套「隱藏總資產」：這一頁就是來看配置金額的（使用者決定）。
 * 「已投資」排除現金，各標的的權重以已投資部位為 100%。
 */
export default function AllocationWidget({ snap, mobile = false }: Props) {
  const [mode, setMode] = useState<AllocMode>('all');
  // undefined = 還沒點過：預設展開比例最大的那一類；null = 使用者收起（圓心回到總額）
  const [picked, setPicked] = useState<AllocKey | null | undefined>(undefined);
  const alloc = useMemo(() => allocation(snap, mode), [snap, mode]);
  const largest = alloc.groups.reduce<AllocGroup | null>((best, g) => (!best || g.value > best.value ? g : best), null);
  // 切到「已投資」時選中的現金類別不存在了 → 改成預設（最大的那一類）
  const group =
    picked === null ? null : (alloc.groups.find((g) => g.key === picked) ?? largest);

  const select = (key: string | null) => setPicked(key as AllocKey | null);
  const changeMode = (next: AllocMode) => {
    setMode(next);
    setPicked(undefined);
  };
  const summary = alloc.groups.map((g) => `${g.label} ${ratioPct(g.share)}`).join('、');

  return (
    <section className={`alloc${mobile ? ' is-mobile' : ' wb-card'}`} aria-label="資產配置分析">
      <div className="wb-card-head alloc-head">
        <h2 className="wb-card-title">資產配置</h2>
        <Segmented label="配置視角" options={MODES} value={mode} onChange={changeMode} />
      </div>

      {alloc.groups.length === 0 ? (
        <div className="wb-empty">{mode === 'all' ? '還沒有資產。' : '還沒有持股。'}</div>
      ) : (
        <div className="alloc-body">
          <div className="alloc-chart">
            <Donut
              segments={alloc.groups.map((g) => ({ key: g.key, label: g.label, value: g.value, color: g.color }))}
              selected={group?.key ?? null}
              onSelect={select}
              label={`資產配置：${summary}`}
            >
              <span className="alloc-c-k">{group ? group.label : mode === 'all' ? '總資產' : '已投資總市值'}</span>
              <span className="alloc-c-v num">{twdMoney(group ? group.value : alloc.total)}</span>
              <span className="alloc-c-p num">{group ? ratioPct(group.share) : `${alloc.groups.length} 類`}</span>
            </Donut>

            <ul className="alloc-legend" aria-label="類別">
              {alloc.groups.map((g) => (
                <li key={g.key}>
                  <button
                    type="button"
                    aria-pressed={group?.key === g.key}
                    onClick={() => select(group?.key === g.key ? null : g.key)}
                  >
                    <i className="sw" style={{ background: g.color }} aria-hidden="true" />
                    <span className="k">{g.label}</span>
                    <span className="p num">{ratioPct(g.share)}</span>
                    <span className="v num">{twdMoney(g.value)}</span>
                  </button>
                </li>
              ))}
            </ul>
          </div>

          <div className="alloc-detail" aria-live="polite">
            <AnimatePresence mode="wait" initial={false}>
              {group ? (
                <motion.div
                  key={`${mode}-${group.key}`}
                  className="alloc-detail-in"
                  initial={{ opacity: 0, height: 0 }}
                  animate={{ opacity: 1, height: 'auto' }}
                  exit={{ opacity: 0, height: 0 }}
                  transition={{ duration: 0.22, ease: [0.2, 0, 0, 1] }}
                >
                  <GroupDetail group={group} mode={mode} />
                </motion.div>
              ) : (
                <motion.p
                  key="hint"
                  className="alloc-hint"
                  initial={{ opacity: 0 }}
                  animate={{ opacity: 1 }}
                  exit={{ opacity: 0 }}
                  transition={{ duration: 0.14 }}
                >
                  點選圖表或圖例，查看該類別的明細。
                </motion.p>
              )}
            </AnimatePresence>
          </div>
        </div>
      )}
    </section>
  );
}

function GroupDetail({ group, mode }: { group: AllocGroup; mode: AllocMode }) {
  const basis = mode === 'all' ? '總資產' : '已投資部位';
  return (
    <>
      <div className="alloc-d-head">
        <i className="sw" style={{ background: group.color }} aria-hidden="true" />
        <h3>{group.label}</h3>
        <span className="num">{group.items.length} 項 · 佔{basis} {ratioPct(group.share)}</span>
      </div>
      <ul className="alloc-items">
        {group.items.map((item) =>
          item.kind === 'holding' ? (
            <HoldingItem key={item.id} item={item} color={group.color} />
          ) : (
            <CashItem key={item.id} item={item} color={group.color} fx={group.key === 'fx_cash'} />
          ),
        )}
      </ul>
    </>
  );
}

function ShareBar({ share, color }: { share: number; color: string }) {
  return (
    <span className="alloc-bar" aria-hidden="true">
      <i style={{ width: `${Math.min(100, Math.max(0, share * 100))}%`, background: color }} />
    </span>
  );
}

function HoldingItem({ item, color }: { item: AllocHoldingItem; color: string }) {
  const tone = item.hasLivePrice ? toneClass(trendOf(item.unrealized)) : '';
  const hideAmounts = useHoldingAmountsHidden();
  return (
    <li className="alloc-item">
      <div className="alloc-i-top">
        <Badge>{item.symbol}</Badge>
        <span className="alloc-i-name">{item.name}</span>
        <span className="alloc-i-v num">
          <HoldingMasked>{twdMoney(item.value)}</HoldingMasked>
        </span>
      </div>
      <dl className="alloc-i-facts">
        <div>
          <dt>{item.category === 'crypto' ? '數量' : '股數'}</dt>
          <dd className="num">
            <HoldingMasked>{qtyLabel(item.shares, item)}</HoldingMasked>
          </dd>
        </div>
        <div>
          <dt>平均成本</dt>
          <dd className="num">{holdingCurrencyPrice(item.avgCost, item, true)}</dd>
        </div>
        <div>
          <dt>未實現損益</dt>
          <dd className={`num${tone}`}>
            {item.hasLivePrice ? (
              hideAmounts ? (
                pct(item.unrealizedPct)
              ) : (
                <>
                  {twdSigned(item.unrealized)}
                  <span className="pct-in"> ({pct(item.unrealizedPct)})</span>
                </>
              )
            ) : (
              '—'
            )}
          </dd>
        </div>
      </dl>
      <div className="alloc-i-share">
        <ShareBar share={item.share} color={color} />
        <span className="num">{ratioPct(item.share)}</span>
      </div>
    </li>
  );
}

function CashItem({ item, color, fx }: { item: AllocCashItem; color: string; fx: boolean }) {
  return (
    <li className="alloc-item">
      <div className="alloc-i-top">
        <Badge>{item.currency}</Badge>
        <span className="alloc-i-name">{item.institution || '未指定'}</span>
        <span className="alloc-i-v num">{twdMoney(item.value)}</span>
      </div>
      {fx && (
        <dl className="alloc-i-facts">
          <div>
            <dt>原幣金額</dt>
            <dd className="num">{item.currency} {money2(item.amount)}</dd>
          </div>
          <div>
            <dt>折合台幣</dt>
            <dd className="num">{twdMoney(item.value)}</dd>
          </div>
        </dl>
      )}
      <div className="alloc-i-share">
        <ShareBar share={item.share} color={color} />
        <span className="num">{ratioPct(item.share)}</span>
      </div>
    </li>
  );
}
