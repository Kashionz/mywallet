# 前端可及性、效能與手機視覺驗證實作計畫

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 依前端審查結果修正表單與互動可及性、降低輪詢造成的重繪與重抓、分割首屏 bundle，並把桌面與手機截圖驗證納入 CI。

**Architecture:** 保留既有 `App.tsx` 外殼、`pages/` 頁面、`ModalHost` 集中掛載與 `api.ts` 單一請求入口。新增小型共用 UI 元件處理 icon button、欄位 label 與可選切換，並以 `AbortSignal` 和語意化 revision 控制資料載入；CI 使用 Playwright 啟動 Vite、攔截 API fixture，驗證 390px、768px、1280px 的實際 layout 與截圖 artifact。

**Tech Stack:** React 19、TypeScript strict、Vite、Vitest、Testing Library、Playwright、GitHub Actions。

## Global Constraints

- 永遠使用繁體中文回覆；不新增任何下單、改單或刪單路徑。
- 保留現有工作區 `TradeModal.tsx`、`format.ts`、`styles.css` 的未提交修改，不使用 reset、checkout 或清理命令。
- 圖示使用 inline SVG；格式化沿用 `format.ts`；偏好仍只使用既有 localStorage 機制。
- 不修改後端 API 契約；前端 fixture 僅供視覺測試使用，不進入 runtime。
- 每個行為變更先新增會失敗的測試，再寫最小實作；完成前重新執行完整 typecheck、test、build 與 visual check。

---

### Task 1: 建立前端測試與視覺驗證基礎

**Files:**
- Modify: `package.json`, `package-lock.json`
- Create: `vitest.config.ts`
- Create: `src/test/setup.ts`
- Create: `playwright.config.ts`
- Create: `e2e/fixtures/snapshot.ts`
- Create: `e2e/visual.spec.ts`
- Modify: `.github/workflows/ci.yml`
- Modify: `.gitignore`

**Interfaces:**
- `npm test` 執行 Vitest 單元／元件測試。
- `npm run test:visual` 啟動 Vite，使用 fixture API 執行截圖與 layout assertions。
- `e2e/fixtures/snapshot.ts` 匯出不含個人資料的 `Snapshot` fixture。

- [ ] **Step 1: Write the failing accessibility test**

建立 `src/components/__tests__/IconButton.test.tsx`，先驗證預期的 aria label 與按鈕語意：

```tsx
it('exposes the action name instead of a glyph', () => {
  render(<IconButton label="刪除" icon="trash" onClick={() => undefined} />);
  expect(screen.getByRole('button', { name: '刪除' })).toBeInTheDocument();
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npm test -- --run src/components/__tests__/IconButton.test.tsx`

Expected: FAIL because Vitest and `IconButton` do not exist yet.

- [ ] **Step 3: Add the test and visual commands**

加入 `test`、`test:run`、`test:visual` scripts；安裝 `vitest`、`jsdom`、`@testing-library/react`、`@testing-library/user-event`、`@playwright/test`。Playwright 使用 CI 內建 Chromium，截圖寫入 `test-results/`，不寫入 repo source。

- [ ] **Step 4: Run the focused test to verify the test harness passes**

Run: `npm test -- --run src/components/__tests__/IconButton.test.tsx`

Expected: FAIL only because `IconButton` is not implemented; test runner、DOM environment 與 TypeScript 設定已正常載入。

---

### Task 2: 修正表單、icon action 與互動元素的可及性

**Files:**
- Create: `src/components/IconButton.tsx`
- Create: `src/components/Field.tsx`
- Modify: `src/components/Modal.tsx`
- Modify: `src/components/StockModal.tsx`, `src/components/CashModal.tsx`, `src/components/TradeModal.tsx`, `src/components/FxModal.tsx`, `src/components/LiabilityModal.tsx`, `src/components/RepaymentModal.tsx`
- Modify: `src/components/StockTable.tsx`, `src/components/CashTable.tsx`, `src/components/TradesTable.tsx`, `src/components/FxTable.tsx`, `src/components/DividendsTable.tsx`, `src/components/LiabilityTable.tsx`, `src/components/RepaymentTable.tsx`
- Modify: `src/components/list/CardRow.tsx`, `src/components/AllocationDonut.tsx`
- Modify: `src/pages/OverviewPage.tsx`, `src/components/HistoryChart.tsx`
- Modify: `src/styles.css`
- Test: `src/components/__tests__/IconButton.test.tsx`, `src/components/__tests__/Field.test.tsx`

**Interfaces:**
- `IconButton` 接收 `label`、`icon`、標準 button props，輸出有 `aria-label` 的原生 button。
- `Field` 接收 `label`、`id`、`hint`、`error` 與 children，輸出關聯的 `label`、control、`aria-describedby`。

- [ ] **Step 1: Write failing field and interaction tests**

測試 `Field` 的 `htmlFor`／`id`／`aria-describedby`，以及 `CardRow`、donut legend、overview segmented controls 能由鍵盤操作並暴露選取狀態。

- [ ] **Step 2: Run focused tests and confirm expected failures**

Run: `npm test -- --run src/components/__tests__/IconButton.test.tsx src/components/__tests__/Field.test.tsx`

Expected: FAIL on missing components or missing ARIA attributes.

- [ ] **Step 3: Implement the minimal shared components**

用 inline SVG 提供 edit、trash、close icon；將所有普通表單欄位改為穩定 id + `htmlFor`；close、table action 與 modal remove 按鈕改用 `IconButton`。

- [ ] **Step 4: Replace pointer-only interactions**

把 `CardRow` 的可點文字改成 button；donut legend 改成 button，SVG arc 補 `tabIndex`、`role`、鍵盤 Enter/Space 與 `aria-pressed`；配置與走勢區間切換補 `aria-pressed`。

- [ ] **Step 5: Run focused tests and verify they pass**

Run: `npm test -- --run src/components/__tests__/IconButton.test.tsx src/components/__tests__/Field.test.tsx`

Expected: PASS，且 typecheck 不再出現未使用 props 或不相容事件型別。

- [ ] **Step 6: Fix focus and touch visibility**

讓 `.row-actions` 在 `:focus-within` 顯示，手機版固定顯示；補 button reset、focus-visible outline 與 legend button 的既有視覺樣式。

---

### Task 3: 降低輪詢重繪與歷史資料重抓

**Files:**
- Modify: `src/api.ts`
- Modify: `src/hooks/useLedger.ts`
- Modify: `src/App.tsx`
- Modify: `src/components/HistoryChart.tsx`
- Modify: `src/pages/OverviewPage.tsx`
- Create: `src/hooks/__tests__/useLedger.test.ts`

**Interfaces:**
- `request<T>(path, init)` 支援 `init.signal`，取消請求時不顯示錯誤。
- `HistoryChart` 使用語意化 `historyRevision`，不是每次 apply 的 wall-clock timestamp。

- [ ] **Step 1: Write failing stale-request test**

測試 ledger cleanup 後，已取消的舊請求不會覆蓋後一次載入結果；測試 `HistoryChart` 的 revision 不變時不重新呼叫 history API。

- [ ] **Step 2: Run tests to verify failure**

Run: `npm test -- --run src/hooks/__tests__/useLedger.test.ts`

Expected: FAIL because request currently沒有 AbortSignal，且 HistoryChart 依賴每次更新的 timestamp。

- [ ] **Step 3: Implement request cancellation and primitive dependencies**

`useLedger` 每次 active/fetcher 變更建立 AbortController；`App` 的 polling effect 只依賴 `refreshSeconds` 與 `activeProvider` 等 primitive；相對時間 tick 移到獨立元件或只更新 sidebar 時間區域。

- [ ] **Step 4: Implement history revision behavior**

由 snapshot 的 `freshness.quotesAt` 或最新 history point timestamp 組成 revision；revision 不變時保留 chart data，不重新請求。

- [ ] **Step 5: Run focused and full tests**

Run: `npm test -- --run src/hooks/__tests__/useLedger.test.ts`; `npm run typecheck`

Expected: PASS，且切換分頁或輪詢不會產生 stale state 更新。

---

### Task 4: 分割頁面與大型 modal bundle

**Files:**
- Modify: `src/App.tsx`, `src/components/ModalHost.tsx`
- Modify: `src/pages/types.ts`
- Modify: `vite.config.ts` only if build measurement proves manual chunk is needed

- [ ] **Step 1: Capture baseline build size**

Run: `npm run build`，記錄主 bundle 與 gzip 大小及 ineffective dynamic import warning。

- [ ] **Step 2: Remove ineffective import and lazy-load feature surfaces**

移除 `authToken.ts` 同檔案內重複的 dynamic import；頁面與設定／交易／同步 modal 以 `React.lazy` 搭配 `Suspense` 載入，保留首次畫面的 Overview 立即可用。

- [ ] **Step 3: Verify build and runtime loading**

Run: `npm run typecheck`; `npm run build`; `npm run test:visual`

Expected: build exit 0、warning 消失或只剩已解釋的 warning，頁面切換與 modal 開啟仍能正常顯示。

---

### Task 5: CI 截圖驗證桌面與手機視覺

**Files:**
- Create: `playwright.config.ts`, `e2e/fixtures/snapshot.ts`, `e2e/visual.spec.ts`
- Modify: `.github/workflows/ci.yml`, `.gitignore`

**Interfaces:**
- `e2e/visual.spec.ts` 在 fixture API 下測試首頁載入、設定切換、手機底部導覽與 viewport layout。
- 每個 viewport 產生 PNG artifact，並以 bounding box／overflow／主要文字存在 assertions 防止截圖只成功產生但畫面壞掉。

- [ ] **Step 1: Write failing visual assertions**

先加入三個 viewport：390×844、768×1024、1280×720。測試首頁有總資產、主內容不超出 viewport、手機有 bottom tab、桌面有 sidebar；設定按鈕可開啟 dialog。

- [ ] **Step 2: Run visual test before implementation changes**

Run: `npm run test:visual`

Expected: 若 fixture／script 尚未完成則 FAIL；完成後應輸出三組 screenshot artifact 與 console error 檢查結果。

- [ ] **Step 3: Add mock API routing and screenshot capture**

攔截 `/api/snapshot`、`/api/history`、`/api/status`，使用不含真實持倉的 fixture；對 390px 額外檢查 bottom tab 不被內容遮住、主要卡片沒有水平 overflow、按鈕文字不被截斷。

- [ ] **Step 4: Add CI job and artifact upload**

在 `.github/workflows/ci.yml` 新增 frontend visual job：`npm ci`、`npx playwright install --with-deps chromium`、`npm run test:visual`，失敗時上傳 `test-results/`。

- [ ] **Step 5: Run all final checks**

Run: `npm test -- --run`; `npm run typecheck`; `npm run build`; `npm run test:visual`; `git diff --check`

Expected: 所有命令 exit 0，三個 viewport 均有 screenshot，且 Browser／Playwright console 沒有 app error。
