# 2026-12 UI 改版：排版原則

給平行開發四個群組（總覽／投資／帳戶／收支）的共同規則。方向與理由見
`PRODUCT.md` 與 `.impeccable/surfaces/src-app-tsx.md`（direction contract），
使用者選定的參考畫面是 `docs/redesign-2026-12-reference.html`（1440×900 第一屏草圖，數字是示意）。
品質標竿：Copilot Money、Monarch Money、Apple 股市／錢包。

## 已經完成（不要重做）

- 設計 token：`src/styles/01-tokens.css`（淺色＋深色）、`src/theme.ts`（六套主題只換行動色）。
- 殼層：`Sidebar`、`PageHeader`（h1 ＝群組名＋子分頁標籤）、`src/styles/11-app-shell.css`。
- 導覽：`src/nav.ts`，4 區 13 頁，桌機手機同一份清單；舊位置經 `MERGED` 導到新頁。
- 共用摘要列：`src/components/wb/PageSummary.tsx`（取代 `WbHero`）。

## 每一頁的版面

1. **不要頁面小標題。** 「投資 › 持股 · 市值」這種 eyebrow 全部拿掉：頁名在頁首。頁面裡不要再有 h1。
2. **摘要列用 `PageSummary`**，而且只在這一頁真的有一個代表數字時才用：一個 40px 主數字＋2～4 個次要數字＋右側動作。沒有代表數字的頁面直接從內容開始。
3. **分區靠留白與髮絲線，不靠外框卡片。** 區塊之間 32px，區塊標題 15px／600，標題下方 1px `var(--line)`。表格整寬、不加外框；只有真的是一組互動單元（例如一張可操作的帳戶卡）才用卡片。卡片不能巢狀。
4. **主要動作一個**：`.pill.primary` 放在摘要列右側（或區塊標題右側）。其他動作收進 `MoreMenu`（⋯）。
5. **桌機 1440×900 第一屏要看得到這一頁的重點數字**，不要為了留白把資訊拆到很多層；使用者明確不要「桌機一次看得到的資訊變少太多」。
6. **手機**：同一份子分頁、同樣的內容順序，單欄。不要刪功能。

## 視覺規則

- 只用 token（`var(--ink)`、`var(--line)`、`var(--accent)`、`var(--accent-soft)`、`var(--surface-solid)`…），不寫死顏色；淡色系：畫布與側欄跟著主題換色調，文字是藍灰不是黑；深色模式要能用。
- 紅綠只表示漲跌／損益（`.up` / `.down`，會隨「紅漲綠跌／綠漲紅跌」對調）。需要注意用 `--warn`，錯誤／刪除用 `--danger`，成功用 `--ok`。
- 字級：12 / 13 / 14 / 15 / 16 / 20 / 28 / 40；字重 400 / 500 / 600。字距不要比 -0.02em 更緊。
- 間距節奏：4 / 8 / 12 / 16 / 24 / 32 / 48。
- 數字：全站已是表格數字（tabular-nums）；金額靠右對齊。表格列高跟著密度偏好（`--rpy`）。
- **按鈕（Copilot Money 式，`src/styles/11b-buttons.css`）**：一律用 `.btn` / `.pill`（`.primary`、`.danger`、`.ghost`、`.sm`、`.icon`），不要自己畫按鈕。膠囊形；主要鈕有光澤層＋主色光暈；次要鈕白底淡邊、滑過文字轉主色；滑過浮起 1px、按下縮 97%。數值在 `--btn-*` token。
- 不要：玻璃／模糊、漸層文字、單邊色條、硬陰影、emoji 當圖示、每段都一樣的進場動畫。

## 不能變的

- 功能、資料語意、流水帳規則（見 `AGENTS.md`）。
- 隱私遮罩（`Masked`、`HoldingMasked`）、紅漲綠跌切換、主題色、深色模式、表格密度。
- 不下單：UI 用「記錄」，不用「賣出」「下單」。
- 無障礙名稱：改了按鈕文字就同步改測試。

## 檔案歸屬（平行開發時）

| 群組 | 可以改 | 自己的 CSS |
|---|---|---|
| 總覽 | `src/pages/overview/**`（`parts/CashflowCards.tsx` 除外）、`src/pages/mobile/MobileOverview.tsx`、`src/selectors/overview.ts`、`src/selectors/upcoming.ts`、`src/App.tsx`（只有總覽的情境欄與側欄待辦數字） | `src/styles/12-overview.css` |
| 投資 | `src/pages/invest/**`、`src/pages/mobile/Mobile{Holdings,Trades,Targets,Dividends}.tsx`、`src/components/HoldingsTable.tsx`、`src/components/wb/TargetsSplit.tsx` | `src/styles/13-invest.css` |
| 帳戶 | `src/pages/funds/**`、`src/pages/mobile/Mobile{Accounts,Liabilities}.tsx` | `src/styles/14-funds.css` |
| 收支 | `src/pages/flow/**`、`src/pages/overview/parts/CashflowCards.tsx`、`src/pages/mobile/MobileFlow*.tsx` | `src/styles/15-flow.css` |

**誰都不要改**：`src/styles/01-tokens.css`、`11-app-shell.css`、`src/components/wb/PageSummary.tsx`、`WbHero.tsx`、`Sidebar`、`PageHeader`、`nav.ts`、modal 元件。需要共用元件新功能時，在自己群組裡先做，報告裡寫出來，合併時再抽出。

## 彈窗（2026-12 第二階段）

共用框架已完成：`src/styles/11c-modal-base.css`（遮罩、卡片、標題列、膠囊分頁、內容區、操作列、確認框、手機底部彈出，以及 `fm-*` 表單元件：欄位 12.5px 標籤、40px 輸入框、chips、膠囊分段、淡主色彙總塊、「更多」）。元件在 `src/components/Modal.tsx` 與 `src/components/form/**`。

每個彈窗的版面規則：

1. **用框架，不要自己畫外框**：`<Modal>` 的 `title`／`description`／`tabs`／`footer`；表單用 `src/components/form` 的 `Field`、inputs、`Chips`、`FormSegmented`、`SummaryBlock`、`Disclosure`。按鈕只用 `.btn`（`.primary`、`.danger`、`.ghost`、`.danger-fill`）。
2. **欄位排法**：一欄一個問題，由上而下照填寫順序；同一件事的兩三個小欄位才並排（例如股數／成交價／手續費）。次要欄位收進「更多」。
3. **結果先講**：會動到金額的表單，底部上方放 `SummaryBlock`（預估總額、扣款後餘額）。
4. **只讀的明細彈窗**（個股明細、交易明細）：上面一列關鍵數字（同 `PageSummary` 的節奏），下面是分組的髮絲線列表，不要卡片套卡片。
5. **錯誤與空狀態**：錯誤講發生什麼、怎麼修；破壞性動作一律走確認框。
6. **手機**：同一份內容，底部彈出；主鈕撐滿、取消固定寬（框架已處理）。

### 彈窗檔案歸屬

| 類別 | 元件 | 自己的 CSS |
|---|---|---|
| 記帳 | `src/components/record/**`、`StockModal`、`CashModal`、`FxModal`、`src/pages/flow/parts/CategoriesModal.tsx` | `src/styles/17-modals-record.css` |
| 負債與收支 | `LiabilityModal`、`RepaymentModal`、`RecurringExpenseModal`、`RecurringIncomeModal`、`ExpensePayModal`、`IncomeReceiveModal`、`CardTransactionsModal`、`src/components/modals/recurring.tsx` | `src/styles/18-modals-ledger.css` |
| 同步與投資 | `SyncModal`、`CashSyncModal`、`BinanceSyncModal`、`TdccReconcileModal`、`TargetsModal`、`DividendClaimModal`、`DividendRewardModal`、`StockDetail`、`StockDetailSheet`、`src/pages/invest/parts/InvestSheet.tsx`（交易明細、股息明細、交易統計、再平衡試算、賣出試算）、`ConfirmDialog`、`CloseNow` | `src/styles/19-modals-sync.css` |

**誰都不要改**：`Modal.tsx`、`ModalHost.tsx`、`src/components/form/**`、`src/components/modals/parts.tsx`／`constants.ts`／`usePreview.ts`、`08-modals.css`（舊規則在自己的 CSS 裡蓋掉，清理由主工作階段在合併後做）、`11c-modal-base.css`、`SettingsModal` 與 `settings/**`（設定已另外改成頁面）。需要框架新功能就在自己的元件裡先做，報告裡寫出來。
