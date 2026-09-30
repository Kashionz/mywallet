import { useState } from 'react';
import { api, ApiError } from '../api';
import { useLedger } from '../hooks/useLedger';
import type { BrokerDealsResponse } from '../types';

/** 成交查詢只由使用者按鈕觸發；清單重讀只讀取已保存的紀錄。 */
export function useBrokerDeals() {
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
      setSyncNote(result.added > 0
        ? '已新增 ' + result.added.toLocaleString('zh-TW') + ' 筆當日成交。'
        : '本次沒有新增成交；當日可能沒有成交，或紀錄已保存。');
      await ledger.reload();
    } catch (error) {
      setSyncError(error instanceof ApiError ? error.message : '查詢永豐成交失敗，請稍後再試');
    } finally {
      setSyncing(false);
    }
  };

  return { ledger, syncing, syncError, syncNote, sync };
}

export type BrokerDealsState = ReturnType<typeof useBrokerDeals>;

/** 放在交易紀錄卡內的券商查詢工具與狀態；成交列由交易表統一呈現。 */
export default function BrokerDeals({ state, canSync }: { state: BrokerDealsState; canSync: boolean }) {
  const { ledger, syncing, syncError, syncNote, sync } = state;
  const deals = ledger.data?.deals;

  return (
    <div className="broker-deals-toolbar">
      <div className="broker-deals-head">
        <div className="broker-deals-heading">
          <strong>永豐券商成交</strong>
          <span className="broker-deals-count">
            {deals ? '已保存 ' + deals.length.toLocaleString('zh-TW') + ' 筆' : ledger.error ? '讀取失敗' : '讀取中…'}
          </span>
          <small>券商成交未提供費稅與淨額；上方統計只計手動記帳。</small>
        </div>
        {canSync && (
          <button type="button" className="broker-deals-sync" onClick={() => void sync()} disabled={syncing}>
            {syncing ? '查詢中…' : '同步當日成交'}
          </button>
        )}
      </div>
      {syncing && <div className="broker-deals-progress" role="status">正在查詢永豐當日成交，請稍候…</div>}
      {syncError && (
        <div className="broker-deals-message error" role="alert">
          <strong>當日成交查詢失敗</strong>
          <span>{syncError}</span>
          {/逾時|沒有回應/.test(syncError) && <small>查詢逾時後，後端可能仍在處理。</small>}
          <small>重新讀取只檢查已保存資料，不會重新向券商查詢。</small>
          <button type="button" className="broker-deals-check" onClick={() => void ledger.reload()}>重新讀取紀錄</button>
        </div>
      )}
      {syncNote && <div className="broker-deals-message success" role="status">{syncNote}</div>}
      {ledger.error && (
        <div className="broker-deals-message error" role="alert">
          <div className="broker-deals-message-main">
            <span><strong>成交紀錄讀取失敗</strong><span>{ledger.error}</span></span>
            <button type="button" onClick={() => void ledger.reload()}>重新讀取</button>
          </div>
          {deals && <small>下方顯示上次讀取的成交紀錄，可能尚未包含最新資料。</small>}
        </div>
      )}
    </div>
  );
}
