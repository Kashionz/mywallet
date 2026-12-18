import type { MoreItem } from '../../components/wb/MoreMenu';
import { driftWarn, headlineRow, ppParts } from '../../selectors/rebalance';
import type { Rebalance } from '../../types';
import type { PageProps } from '../types';

/**
 * 投資群組 › 交易紀錄／目標配置 hero 右上的「⋯」：hero 主鈕放不下、但既有功能需要的入口。
 */

type Open = PageProps['open'];

export function tradesMenu(open: Open, hasData: boolean): MoreItem[] {
  return hasData ? [{ key: 'stats', label: '累計統計', onSelect: () => open({ kind: 'tradeStats' }) }] : [];
}

export function targetsMenu(open: Open, r: Rebalance | undefined): MoreItem[] {
  if (!r?.enabled) return [];
  return [{ key: 'sim', label: '再平衡試算', onSelect: () => open({ kind: 'rebalanceSim' }) }];
}

/**
 * 目標配置 hero 的主數字：偏離最大的那一類（只有台股／現金時就是台股，+3.6pp）。
 * 沒設目標是 null。需要調整（超出容許範圍）才上 --warn，範圍內是中性色。數字與
 * 顏色的規則跟總覽的 KPI、下面的目標條同一份（`selectors/rebalance`）。
 */
export function driftHead(
  r: Rebalance,
): { sign: string; value: string; warn: boolean; label: string } | null {
  const row = headlineRow(r);
  if (!r.enabled || !row) return null;
  return { ...ppParts(row.driftPct), warn: driftWarn(r), label: row.label };
}
