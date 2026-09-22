import type { MoreItem } from '../../components/wb/MoreMenu';
import type { Rebalance } from '../../types';
import type { PageProps } from '../types';

/**
 * 投資群組 › 交易紀錄／目標配置／股息的「⋯」。桌機在 hero 右上，手機在 hero
 * 右上的圓鈕 —— 同一份清單，兩邊不會各自漏掉一項。手機沒有 hero 按鈕列，
 * 桌機 hero 上已經有的主鈕（調整目標、登記股利）手機要收進來。
 */

type Open = PageProps['open'];

export function tradesMenu(open: Open, hasData: boolean): MoreItem[] {
  return hasData ? [{ key: 'stats', label: '累計統計', onSelect: () => open({ kind: 'tradeStats' }) }] : [];
}

export function targetsMenu(open: Open, canEdit: boolean, r: Rebalance | undefined, mobile: boolean): MoreItem[] {
  if (!r) return [];
  return [
    ...(mobile && canEdit
      ? [{ key: 'edit', label: r.enabled ? '調整目標' : '設定目標', onSelect: () => open({ kind: 'targets' }) }]
      : []),
    ...(r.enabled ? [{ key: 'sim', label: '再平衡試算', onSelect: () => open({ kind: 'rebalanceSim' }) }] : []),
  ];
}

export function dividendsMenu(open: Open, canEdit: boolean, mobile: boolean): MoreItem[] {
  return mobile && canEdit
    ? [{ key: 'add', label: '登記股利', onSelect: () => open({ kind: 'dividendReward' }) }]
    : [];
}

/**
 * 目標配置 hero 的主數字：台股那一列的偏離（+3.6pp）。沒設目標是 null。
 * 需要調整（超出容許範圍）才上 --warn，範圍內是中性色。
 */
export function driftHead(r: Rebalance): { sign: string; value: string; warn: boolean } | null {
  const row = r.rows.find((x) => x.key === 'stock');
  if (!r.enabled || !row) return null;
  const d = row.driftPct;
  return {
    sign: d > 0 ? '+' : d < 0 ? '−' : '',
    value: Math.abs(d).toLocaleString('zh-TW', { minimumFractionDigits: 1, maximumFractionDigits: 1 }),
    warn: !r.balanced && row.action !== 'hold',
  };
}
