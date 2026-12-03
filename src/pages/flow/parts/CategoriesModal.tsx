import { useId, useState } from 'react';
import * as Dialog from 'radix-ui/dialog';
import { api } from '../../../api';
import Modal from '../../../components/Modal';
import { TextInput } from '../../../components/form';
import { FormError } from '../../../components/modals/parts';
import type { Ledger } from '../../../hooks/useLedger';
import { pendingText } from '../../../hooks/ledgerStatus';
import type { ExpensesResponse } from '../../../types';
import { PlusGlyph } from '../../../navIcons';

interface Props {
  expenses: Ledger<ExpensesResponse>;
  onClose: () => void;
}

/**
 * 管理消費分類（新增／刪除）。舊的消費頁有這個功能，新版收支沒有地方放，
 * 從「分類佔比」卡的「管理分類」或手機 ⋯ 打開。
 *
 * 刪除在視窗裡就地確認，不走共用的確認框 —— 那會把這個視窗換掉，刪一個
 * 就得重開一次。只動「新增時的選項」，既有紀錄的分類不會被改寫。
 *
 * 440px：目前的分類（藥丸 ＋ ×）→ 就地確認 → 新增分類（輸入框 ＋ 新增）。操作列只有「完成」。
 */
export default function CategoriesModal({ expenses, onClose }: Props) {
  const listId = `catm-${useId().replace(/:/g, '')}`;
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [pending, setPending] = useState<string | null>(null);
  // 支出流水帳還沒讀到（讀取中或讀取失敗）：分類清單是未知，不是「沒有分類」——
  // 顯示「—」與讀取狀態，新增也先擋著（重複檢查要有清單才做得了）
  const ready = expenses.data != null;
  const categories = expenses.data?.categories ?? [];
  const used = (category: string) =>
    (expenses.data?.expenses ?? []).filter((e) => e.category === category).length;

  const run = async (work: () => Promise<void>) => {
    setBusy(true);
    setError('');
    try {
      await work();
    } catch (e) {
      setError(e instanceof Error ? e.message : '操作失敗');
    } finally {
      setBusy(false);
    }
  };

  const add = () => {
    const value = name.trim();
    if (!value || busy || !ready) return;
    // 後端比對不分大小寫（Netflix = netflix），重複時它會默默不加 —— 這裡先講出來
    const same = categories.find((c) => c.toLocaleLowerCase() === value.toLocaleLowerCase());
    if (same) {
      setError(`已經有「${same}」這個分類。`);
      return;
    }
    void run(async () => {
      await api.createExpenseCategory(value);
      setName('');
      expenses.setNotice(`已新增分類「${value}」。`);
      await expenses.reload();
    });
  };

  const remove = (category: string) =>
    run(async () => {
      await api.deleteExpenseCategory(category);
      setPending(null);
      expenses.setNotice(`已刪除分類「${category}」，既有紀錄未變更。`);
      await expenses.reload();
    });

  const n = pending ? used(pending) : 0;

  return (
    <Modal
      title="管理分類"
      description="新增常用的消費分類，或移除不需要的選項；既有紀錄的分類不會被改寫。"
      maxWidth={440}
      className="mf-modal rx-cats"
      onClose={onClose}
      footer={
        <Dialog.Close asChild>
          <button type="button" className="btn primary">
            完成
          </button>
        </Dialog.Close>
      }
    >
      <div className="rec-form">
        <div className="fm-field">
          <div className="fm-label-row">
            <span id={listId} className="fm-label">
              目前的分類
            </span>
            <span className="fm-aside">
              <span className="num">{ready ? categories.length : '—'}</span> 個
            </span>
          </div>
          <div className="mf-tags" role="list" aria-labelledby={listId}>
            {!ready && (
              <span className="mf-tags-empty" role={expenses.error ? 'alert' : 'status'}>
                {pendingText([expenses], true)}
                {expenses.error && (
                  <>
                    {' '}
                    <button type="button" className="fm-link" onClick={() => void expenses.reload()}>
                      重試
                    </button>
                  </>
                )}
              </span>
            )}
            {ready && categories.length === 0 && (
              <span className="mf-tags-empty">目前沒有分類，可以在下面新增。</span>
            )}
            {categories.map((c) => (
              <span key={c} role="listitem" className="mf-tag" data-pending={pending === c || undefined}>
                {c}
                <button
                  type="button"
                  aria-label={`刪除分類 ${c}`}
                  title={`刪除分類 ${c}`}
                  disabled={busy}
                  onClick={() => setPending(pending === c ? null : c)}
                >
                  <svg viewBox="0 0 24 24" aria-hidden="true">
                    <path d="M7 7l10 10M17 7L7 17" />
                  </svg>
                </button>
              </span>
            ))}
          </div>
        </div>

        {pending && (
          <div className="mf-inline-confirm" role="alert">
            <span className="t">
              刪除「{pending}」？
              {n > 0 ? (
                <>
                  仍有 <span className="num">{n}</span> 筆紀錄使用這個分類，那些紀錄不會變更，只是之後新增時不再出現這個選項。
                </>
              ) : (
                '目前沒有紀錄使用這個分類。'
              )}
            </span>
            <span className="a">
              <button type="button" className="btn mf-btn-sm" disabled={busy} onClick={() => setPending(null)}>
                取消
              </button>
              <button
                type="button"
                className="btn mf-btn-sm mf-danger-fill"
                disabled={busy}
                onClick={() => void remove(pending)}
              >
                刪除
              </button>
            </span>
          </div>
        )}

        <div className="fm-field">
          <div className="fm-label-row">
            <label className="fm-label" htmlFor={`${listId}-new`}>
              新增分類
            </label>
          </div>
          <div className="mf-add-row">
            <TextInput
              id={`${listId}-new`}
              value={name}
              maxLength={30}
              placeholder="例如：攝影器材"
              onChange={(e) => setName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  add();
                }
              }}
            />
            {/* 次要樣式（髮絲框白底）：操作列的「完成」在 16px 下方，那是這個視窗
                唯一該有 --accent 實底的按鈕。兩顆一起填色會變成兩個主要動作。 */}
            <button type="button" className="btn with-icon" disabled={!name.trim() || busy || !ready} onClick={add}>
              {!busy && <PlusGlyph strokeWidth={2.1} />}
              <span>{busy ? '處理中…' : '新增'}</span>
            </button>
          </div>
        </div>

        <FormError>{error}</FormError>
      </div>
    </Modal>
  );
}
