# 新增交易工作台重設實作計畫

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 將新增交易 modal 重設為精簡的雙欄交易工作台，保留買進／賣出共用欄位、多批同筆賣出、可編輯費用與全部賣出快捷操作。

**Architecture:** 沿用 `TradeModal` 的既有狀態、`previewTrade` API、`lotAllocations` payload 與 `Modal` / Radix Dialog 外框，只重組 JSX 結構並新增交易專用 CSS。左側承載共用輸入與交割，右側承載批次分配與可編輯費用／摘要；窄視窗改為單欄，不改後端資料模型。

**Tech Stack:** React 19、TypeScript、Vite、Radix Dialog、Vitest、Testing Library、既有 `styles.css` design tokens。

## Global Constraints

- 交易紀錄是記帳，不是下單；不得新增任何券商委託、模擬下單或改單路徑。
- 買進／賣出都使用同一個總股數欄位；賣出多批次必須明確送 `lotAllocations`，不可猜 FIFO/LIFO。
- `lot.cost` 保持純成交價，手續費與證交稅只存在交易欄位，不併入成本。
- 手續費與證交稅試算一律走 `/api/trades/preview`，前端不可複製費率公式。
- 格式化使用 `format.ts`；圖示使用既有 inline SVG / icon component，不新增文字符號圖示。
- 不使用 localStorage 儲存交易表單內容，不新增第三方依賴。
- 保留現有 `Modal` 的 Radix 語意、焦點鎖定、Esc 關閉與 mobile bottom sheet 行為。

---

### Task 1: 先補交易工作台的失敗測試

**Files:**
- Modify: `src/components/__tests__/TradeModal.test.tsx`
- Test target: `src/components/__tests__/TradeModal.test.tsx`

**Interfaces:**
- Consumes: 目前 `TradeModal` 的 labels、`api.previewTrade` spy、`onSave` payload。
- Produces: 可驗證「全部賣出」、可編輯 fee/tax、主按鈕文案與多批送出格式的測試。

- [x] **Step 1: 將既有主按鈕查找從 `記錄` 改成核准設計文案 `記錄交易`**

  保留原本單批、多批與禁用狀態的斷言，只更新 UI 文案查找，讓測試反映設計規格。

- [x] **Step 2: 新增「全部賣出」快捷操作的 failing test**

  在多批賣出情境選擇 `009816` 後，點擊 `全部賣出`，斷言總股數輸入變成 `15`，兩個批次輸入分別變成 `5` 與 `10`，再點 `記錄交易` 並斷言 `onSave` 收到兩筆 `lotAllocations`。

```tsx
it('fills every lot and the total when choosing 全部賣出', async () => {
  const user = userEvent.setup();
  const { onSave } = renderModal();

  await user.click(screen.getByRole('button', { name: '賣出' }));
  await user.selectOptions(screen.getByLabelText('賣出哪一檔'), '009816');
  await user.click(screen.getByRole('button', { name: '全部賣出' }));

  expect(screen.getByPlaceholderText('例如 1000 或 7335')).toHaveValue('15');
  expect(screen.getAllByPlaceholderText('0').map((input) => input)).toHaveLength(2);
  expect(screen.getAllByPlaceholderText('0')[0]).toHaveValue('5');
  expect(screen.getAllByPlaceholderText('0')[1]).toHaveValue('10');

  await user.click(screen.getByRole('button', { name: '記錄交易' }));
  await waitFor(() =>
    expect(onSave).toHaveBeenCalledWith(
      expect.objectContaining({
        shares: 15,
        lotAllocations: [
          { lotId: 'lot-a', shares: 5 },
          { lotId: 'lot-b', shares: 10 },
        ],
      }),
    ),
  );
});
```

- [x] **Step 3: 新增手續費／證交稅可編輯且進入 preview payload 的 failing test**

  使用單批賣出，填入總股數與自動帶入的成交價後，修改兩個欄位，等待 `api.previewTrade` 被呼叫且 payload 含 `fee: 7`、`tax: 3`；同時確認欄位仍保有輸入值。

```tsx
it('allows manual fee and tax values in the preview', async () => {
  const user = userEvent.setup();
  renderModal();

  await user.click(screen.getByRole('button', { name: '賣出' }));
  await user.selectOptions(screen.getByLabelText('賣出哪一檔'), '3010');
  await user.type(screen.getByPlaceholderText('例如 1000 或 7335'), '1');
  await user.type(screen.getByLabelText('手續費（留空自動試算）'), '7');
  await user.type(screen.getByLabelText('證交稅（留空自動試算）'), '3');

  await waitFor(() =>
    expect(api.previewTrade).toHaveBeenCalledWith(
      expect.objectContaining({ fee: 7, tax: 3 }),
    ),
  );
  expect(screen.getByLabelText('手續費（留空自動試算）')).toHaveValue('7');
  expect(screen.getByLabelText('證交稅（留空自動試算）')).toHaveValue('3');
});
```

- [x] **Step 4: 執行單檔測試確認它們以預期原因失敗**

  Run: `npm run test:run -- src/components/__tests__/TradeModal.test.tsx`

  Expected: FAIL because the current component still uses `記錄`, `全部賣光`，且 fee/tax label 尚未符合新設計；不得因 TypeScript 或測試語法錯誤而失敗。

---

### Task 2: 重組 `TradeModal` 為雙欄工作台並讓費用可編輯

**Files:**
- Modify: `src/components/TradeModal.tsx`
- Test: `src/components/__tests__/TradeModal.test.tsx`

**Interfaces:**
- Consumes: Task 1 的測試；既有 `stocks`、`cash`、`previewBody`、`activeAllocs`、`onSave`。
- Produces: 新的 DOM 結構、`記錄交易` 主按鈕、`全部賣出` 操作與原 payload 相容的表單。

- [x] **Step 1: 將 modal 寬度調整為工作台所需的桌面寬度並建立兩個 pane**

  將 `maxWidth` 從 `640` 調為約 `960`，在內容根節點加入 `trade-workbench`，左側使用 `trade-form-pane`，右側使用 `trade-summary-pane`。左側保留方向、日期、股票、總股數、成交價、現金帳戶與備註；右側放多批分配與費用摘要。

- [x] **Step 2: 保持買進／賣出共用的總股數與成交價輸入**

  不把 `shares` 放進 `multiSell` 條件；選股後維持同一個 `trade-shares` 與 `trade-price`，並保留整張快捷操作與提示。賣出批次區塊只作為右側附加內容，不得取代總股數欄位。

- [x] **Step 3: 將批次標題快捷鍵改成 `全部賣出` 並沿用 `fillAllLots`**

  不新增另一套分配狀態。按鈕只呼叫既有 `fillAllLots`，其結果必須同時更新 `alloc` 與 `sharesText`；每列 `全賣` 維持只填單一 lot。

- [x] **Step 4: 將 fee/tax 輸入放到右側摘要並保留可編輯 state**

  新增 `trade-fee` 與 `trade-tax` 的工作台欄位，labels 使用 `手續費（留空自動試算）` 與 `證交稅（留空自動試算）`。賣出可編輯證交稅；買進維持 disabled 且說明買進不收。不要把 `pv.fee`／`pv.tax` 回填到輸入 state，避免後端試算覆蓋使用者手動值。

- [x] **Step 5: 將 `pv` 摘要移到右側並保留實現損益資訊**

  摘要繼續使用 `money`、`price`、`signed`、`trendClass` 與後端回傳值。費用與證交稅顯示輸入欄，成交金額與實收／實付、已實現損益維持唯讀摘要；`pv.warning` 顯示在摘要區上方。

- [x] **Step 6: 更新按鈕與描述文案並跑單檔測試**

  新增模式標題改為 `新增交易紀錄`，主按鈕改為 `記錄交易`；不出現「下單」。

  Run: `npm run test:run -- src/components/__tests__/TradeModal.test.tsx`

  Expected: PASS；買進、單批賣出、多批賣出、全部賣出、費用手動輸入測試全部通過。

---

### Task 3: 實作工作台樣式與窄視窗排列

**Files:**
- Modify: `src/styles.css`
- Test: `src/components/__tests__/TradeModal.test.tsx`

**Interfaces:**
- Consumes: Task 2 的 class names 與 pane 結構。
- Produces: 符合已確認 mockup 的桌面雙欄、窄視窗單欄與可讀批次列。

- [x] **Step 1: 新增交易工作台的布局 token 與 pane 樣式**

  以既有 `--canvas`、`--glass-strong`、`--stroke`、`--accent`、`--r-md` 為基礎，建立 `trade-workbench` grid、`trade-form-pane`、`trade-summary-pane`、`trade-summary`、`trade-summary-edit` 與 `trade-summary-total`；不新增漸層、深色主題或巢狀 dashboard 卡片。

- [x] **Step 2: 統一方向、股票、股數與費用欄位的視覺層級**

  讓方向切換、股票選擇、總股數與成交價成為主要操作；費用欄位使用一般輸入控制，不以漲跌色強調。移除交易視窗中可避免的 inline style，改由具名 class 控制間距。

- [x] **Step 3: 調整批次列表與 `全部賣出` 狀態**

  桌面版用清楚的欄位對齊顯示成本／持有／分配，`全部賣出` 使用次要 outline 樣式，每列 `全賣` 保持輕量按鈕；錯誤列使用既有 `--down` 語意但不改變資料內容，成功檢核使用既有 `.notice.ok`。

- [x] **Step 4: 加入窄視窗 media query 並驗證 footer**

  在約 `760px` 以下把兩欄改成單欄，批次列改成可讀的上下排列；`modal-body` 可垂直捲動，底部 `.modal-actions` 不被批次列表遮住，主按鈕在窄視窗仍可操作。

- [x] **Step 5: 重新跑單檔測試與型別檢查**

  Run: `npm run test:run -- src/components/__tests__/TradeModal.test.tsx`

  Run: `npm run typecheck`

  Expected: 交易視窗測試與 TypeScript 均 PASS。

---

### Task 4: 全套自動化驗證與瀏覽器流程

**Files:**
- Verify: `src/components/TradeModal.tsx`
- Verify: `src/styles.css`
- Verify: `src/components/__tests__/TradeModal.test.tsx`
- Create: `design-qa.md`（只有 Product Design QA 要求時產生）

**Interfaces:**
- Consumes: Task 3 的工作台實作。
- Produces: 可重現的測試、建置與核心交易流程驗證證據。

- [x] **Step 1: 執行完整前端測試**

  Run: `npm run test:run`

  Expected: 所有 Vitest test files 通過，無 failure。

- [x] **Step 2: 執行型別檢查與正式建置**

  Run: `npm run typecheck`

  Run: `npm run build`

  Expected: `tsc --noEmit` 與 Vite build 均以 exit code 0 完成。

- [x] **Step 3: 使用 Browser/IAB 驗證桌面核心流程**

  開啟交易紀錄頁並完成：開啟新增交易 → 切賣出 → 選擇多批股票 → 確認總股數仍存在 → 按「全部賣出」→ 修改手續費／證交稅 → 確認預覽更新 → 觀察 `記錄交易` 可用。再把任一批分配改成不相等，確認錯誤訊息與 disabled 狀態。

- [x] **Step 4: 使用窄視窗驗證響應式排列**

  在 mobile-sized viewport 重做同一流程，確認欄位不水平溢出、批次輸入可見、費用欄位可編輯、footer 可操作。

- [x] **Step 5: 對照核准視覺與實作截圖**

  使用已確認修正版 `exec-7ea08934-4fe8-4f49-9e6d-e7a53f6f8f3c.png` 作為來源，對照相同桌面 viewport 的實作截圖，檢查欄位文案、雙欄比例、間距、字級、顏色 token、批次表與摘要區。若 Browser/IAB 或來源截圖不可用，於 `design-qa.md` 明確記錄 `final result: blocked`，不宣稱視覺驗證通過。

- [x] **Step 6: 完成前檢查工作樹與敏感資料**

  Run: `git diff --check`

  Run: `git diff -- src/components/TradeModal.tsx src/styles.css src/components/__tests__/TradeModal.test.tsx`

  確認 staged diff（若有）沒有身分證字號、密碼、API key 或券商憑證內容；不要修改使用者提供的 `AGENTS.md` 與不相關的既有工作樹變更。
