import { money } from '../../format';
import type { TradeResult } from '../../types';

/**
 * 記完一筆交易之後的那句話。賣光一批、整檔移除（連累計股利一起消失）、
 * 現金撥入／扣款都要講出來 —— 記帳的連帶後果不能安靜地發生。
 */
export function tradeNotice(r: TradeResult | undefined, edited: boolean): string {
  const parts: string[] = [];
  if (edited) {
    parts.push('已更新這筆交易紀錄。');
  } else {
    const n = r?.trades?.length ?? 1;
    parts.push(n > 1 ? `已記錄 ${n} 筆賣出（各批一列）。` : '已記錄交易。');
  }
  if (r?.lotClosed) parts.push('有批次已全部賣出並移除。');
  if (r?.stockRemoved) {
    parts.push(
      `${r.trade.symbol} 已無任何持有批次，該檔一併從持股移除` +
        (r.lostDividends > 0 ? `，累計已領股利 ${money(r.lostDividends)} 元也跟著消失。` : '。'),
    );
  }
  if (r?.cashDelta && r.cashDelta !== 0) {
    parts.push(
      r.cashDelta > 0
        ? `已將實收 ${money(r.cashDelta)} 撥入選定的現金帳戶。`
        : `已從選定的現金帳戶扣除實付 ${money(-r.cashDelta)}。`,
    );
  }
  return parts.join('');
}
