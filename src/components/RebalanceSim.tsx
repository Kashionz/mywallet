import { useState } from 'react';
import type { Rebalance } from '../types';
import { money } from '../format';
import MotionPanel from './MotionPanel';

/**
 * 再平衡試算：輸入一筆要買進（或賣出）的金額，看配置會變成什麼樣。
 *
 * 純前端算術，總資產不變，只是在台股與現金之間搬。刻意不把手續費與證交稅
 * 算進去 —— 這裡要回答的是「該搬多少」，實收多少在持股頁的賣出試算。
 */

interface Props {
  rebalance: Rebalance;
  stockValue: number;
  cashTwd: number;
}

const num = (s: string): number => {
  const v = Number(s.replace(/[^\d.-]/g, ''));
  return Number.isFinite(v) ? v : 0;
};

export default function RebalanceSim({ rebalance, stockValue, cashTwd }: Props) {
  const suggestion = rebalance.rows.find((r) => r.key === 'stock');
  // 建議買進為正、賣出為負
  const suggested =
    !suggestion || suggestion.action === 'hold'
      ? 0
      : suggestion.action === 'add'
        ? Math.round(suggestion.amount)
        : -Math.round(suggestion.amount);

  const [raw, setRaw] = useState('');
  const amount = num(raw);

  const total = stockValue + cashTwd;
  const nextStock = stockValue + amount;
  const nextCash = cashTwd - amount;
  const valid = nextStock >= 0 && nextCash >= 0;

  const pctOf = (v: number) => (total > 0 ? (v / total) * 100 : 0);
  const nextStockPct = pctOf(nextStock);
  const nextCashPct = pctOf(nextCash);
  const targetStock = rebalance.targets.stock;
  const gap = Math.abs(nextStockPct - targetStock);

  if (!rebalance.enabled) {
    return (
      <MotionPanel index={1}>
        <div className="panel-head">
          <h2>再平衡試算</h2>
        </div>
        <div className="empty">設定目標比例後，這裡可以試算要搬多少錢。</div>
      </MotionPanel>
    );
  }

  return (
    <MotionPanel index={1}>
      <div className="panel-head">
        <h2>再平衡試算</h2>
        <span className="sub">正數買進、負數賣出</span>
      </div>

      <div className="sim-input">
        <input
          type="text"
          inputMode="numeric"
          value={raw}
          placeholder="0"
          onChange={(e) => setRaw(e.target.value)}
          aria-label="要買進或賣出的金額"
        />
        <span className="unit">TWD</span>
        {suggested !== 0 && (
          <button
            className={`btn sim-suggest ${suggested > 0 ? 'add' : 'reduce'}`}
            onClick={() => setRaw(String(suggested))}
          >
            {suggested > 0 ? '套用加碼' : '套用減碼'}{' '}
            {suggested > 0 ? '+' : '−'}
            {money(Math.abs(suggested))}
          </button>
        )}
        {raw && (
          <button className="btn ghost" onClick={() => setRaw('')}>
            清除
          </button>
        )}
      </div>

      {!valid ? (
        <div className="notice err">
          {nextCash < 0 ? '現金不夠買這麼多。' : '持股不夠賣這麼多。'}
        </div>
      ) : (
        <>
          <div className="sim-rows">
            <div className="sim-row">
              <span className="l">台股</span>
              <span className="a">{money(stockValue)}</span>
              <span className="arrow">→</span>
              <span className="b">{money(nextStock)}</span>
              <span className="p">
                {pctOf(stockValue).toFixed(1)}% → <b>{nextStockPct.toFixed(1)}%</b>
              </span>
            </div>
            <div className="sim-row">
              <span className="l">現金</span>
              <span className="a">{money(cashTwd)}</span>
              <span className="arrow">→</span>
              <span className="b">{money(nextCash)}</span>
              <span className="p">
                {pctOf(cashTwd).toFixed(1)}% → <b>{nextCashPct.toFixed(1)}%</b>
              </span>
            </div>
          </div>

          <div className={`notice ${gap <= rebalance.band ? 'ok' : 'info'}`}>
            {amount === 0
              ? `目前偏離目標 ${Math.abs(pctOf(stockValue) - targetStock).toFixed(1)} 個百分點。`
              : gap <= rebalance.band
                ? `搬完之後落在目標 ${targetStock.toFixed(0)}% 的容許範圍內。`
                : `搬完之後還差目標 ${gap.toFixed(1)} 個百分點。`}
          </div>
        </>
      )}
    </MotionPanel>
  );
}
