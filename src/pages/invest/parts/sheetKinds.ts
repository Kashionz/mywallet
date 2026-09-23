import type { Pending } from '../../types';

/** 投資群組自己的彈出視窗（交易／股息明細、累計統計、再平衡試算、全部賣出試算） */
export type InvestSheetModal = Extract<
  NonNullable<Pending>,
  { kind: 'tradeDetail' | 'dividendDetail' | 'tradeStats' | 'rebalanceSim' | 'sellEstimate' }
>;

const KINDS: ReadonlySet<string> = new Set(['tradeDetail', 'dividendDetail', 'tradeStats', 'rebalanceSim', 'sellEstimate']);

export const isInvestSheet = (modal: Pending): modal is InvestSheetModal => !!modal && KINDS.has(modal.kind);
