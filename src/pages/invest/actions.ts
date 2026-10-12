import { api } from '../../api';
import { twdMoney } from '../../format';
import type { Ledger } from '../../hooks/useLedger';
import type { PageProps } from '../types';
import type {
  Dividend,
  DividendReward,
  DividendRewardsResponse,
  DividendsResponse,
  TargetKey,
  Trade,
  TradesResponse,
} from '../../types';

/**
 * 投資群組三本流水帳的刪除／丟棄。桌機（`props.ask`）與手機明細彈出
 * （`open({ kind: 'confirm' })`）走同一份文案 —— 確認框有義務講清楚什麼
 * **不會**還原（CLAUDE.md：刪流水帳不還原持倉／現金）。
 */

type Ask = (title: string, body: string, run: () => Promise<void>) => void;
type HandleConflict = (e: unknown) => Promise<boolean>;

export function deleteTrade(
  ask: Ask,
  handleConflict: HandleConflict,
  trades: Ledger<TradesResponse>,
  row: Trade,
): void {
  ask(
    '刪除交易紀錄',
    `確定要刪除 ${row.date}「${row.name} ${row.symbol}」這筆${
      row.side === 'buy' ? '買進' : '賣出'
    }嗎？\n\n刪除只會移除流水帳紀錄，不會還原持股或現金；若記錯，請先到持股／現金頁手動調整，再重新記錄。`,
    async () => {
      try {
        await api.deleteTrade(row.id);
        trades.setNotice('已刪除紀錄（持股與現金未還原）。');
        await trades.reload();
      } catch (e) {
        if (await handleConflict(e)) return;
        throw e;
      }
    },
  );
}

export function deleteDividend(ask: Ask, dividends: Ledger<DividendsResponse>, row: Dividend): void {
  ask(
    '刪除股息紀錄',
    `確定刪除 ${row.date}「${row.name} ${twdMoney(row.amount)}」？\n\n現金餘額與該檔累計已領股利都不會還原。`,
    async () => {
      await api.deleteDividend(row.id);
      dividends.setNotice('已刪除紀錄（現金與累計已領股利未還原）。');
      await dividends.reload();
    },
  );
}

export function discardReward(ask: Ask, rewards: Ledger<DividendRewardsResponse>, row: DividendReward): void {
  ask(
    '丟棄待領',
    `確定丟棄「${row.name || row.symbol} ${twdMoney(row.amount)}」？\n\n只從佇列移除，不會動到現金。`,
    async () => {
      await api.discardDividendReward(row.id);
      rewards.setNotice('已丟棄待領。');
      await rewards.reload();
    },
  );
}

/**
 * 目標配置頁直接存目標（桌機、手機的 `TargetsBoard`）。回傳 true = 存好了；
 * 寫入衝突已經處理掉（重抓了資料）回 false，讓草稿留著再存一次。
 */
export const saveTargets =
  ({ snap, apply, handleConflict }: Pick<PageProps, 'snap' | 'apply' | 'handleConflict'>) =>
  async (targets: Record<TargetKey, number>): Promise<boolean> => {
    try {
      apply(await api.setTargets(targets, snap?.version));
      return true;
    } catch (e) {
      if (await handleConflict(e)) return false;
      throw e;
    }
  };
