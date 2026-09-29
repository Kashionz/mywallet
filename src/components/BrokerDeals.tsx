import { useState } from 'react';
import { api, ApiError } from '../api';
import { twdTradePrice } from '../format';
import { useLedger } from '../hooks/useLedger';
import type { BrokerDealsResponse } from '../types';

/** 券商成交與手動記帳分開顯示，避免同步庫存後又重複加減股數。 */
export default function BrokerDeals({ canSync }: { canSync: boolean }) {
  const ledger = useLedger<BrokerDealsResponse>('永豐成交紀錄', api.brokerDeals, true);
  const [syncing, setSyncing] = useState(false);
  const [syncError, setSyncError] = useState('');
  const [syncNote, setSyncNote] = useState('');

  const sync = async () => {
    if (syncing) return;
    setSyncing(true);
    setSyncError('');
    setSyncNote('');
    try {
      const result = await api.syncSinopacDeals();
      setSyncNote(`已保存當日成交，新增 ${result.added} 筆。`);
      await ledger.reload();
    } catch (error) {
      setSyncError(error instanceof ApiError ? error.message : '查詢永豐成交失敗');
    } finally {
      setSyncing(false);
    }
  };

  return (
    <section className="wb-card broker-deals" aria-label="永豐券商成交">
      <div className="broker-deals-head">
        <div>
          <h2>永豐券商成交</h2>
          <p>券商只提供當日成交查詢；同步後會保存。此處不含手續費與交易稅，也不調整持股或現金。</p>
        </div>
        {canSync && <button type="button" onClick={() => void sync()} disabled={syncing}>{syncing ? '查詢中…' : '同步當日成交'}</button>}
      </div>
      {syncError && <p role="alert">{syncError}</p>}
      {syncNote && <p role="status">{syncNote}</p>}
      {ledger.error && <p role="alert">{ledger.error}</p>}
      {ledger.data === null && !ledger.error && <p>讀取中…</p>}
      {ledger.data?.deals.length === 0 && <p>尚無已保存的永豐成交。</p>}
      {ledger.data && ledger.data.deals.length > 0 && (
        <div className="broker-deals-list" role="table" aria-label="永豐已成交紀錄">
          <div className="broker-deals-row broker-deals-labels" role="row">
            <span role="columnheader">日期</span><span role="columnheader">別</span>
            <span role="columnheader">代號</span><span role="columnheader">股數</span>
            <span role="columnheader">成交價</span>
          </div>
          {ledger.data.deals.map((deal) => (
            <div className="broker-deals-row" role="row" key={deal.id}>
              <span role="cell">{deal.date}</span>
              <span role="cell">{deal.side === 'buy' ? '買' : '賣'}</span>
              <span role="cell">{deal.symbol}</span>
              <span role="cell">{deal.shares.toLocaleString('zh-TW')}</span>
              <span role="cell">{twdTradePrice(deal.price)}</span>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
