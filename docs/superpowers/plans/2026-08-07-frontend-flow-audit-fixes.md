# Frontend Flow Audit Fixes Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 審查並修正 MyWallet 所有前端分頁的主要操作流程，優先確保交易記錄（尤其賣出）、持股、現金、負債／還款、目標、股利與設定流程不會產生錯誤資料或讓使用者卡住。

**Architecture:** 以現有 React + Vite 前端、FastAPI REST 後端與集中式 `ModalHost` 為基礎。先用 Playwright／瀏覽器重現每個流程，再把可重現的行為抽成 Vitest／Testing Library 測試；修正只放在正確的 modal、page、hook 或 API adapter，資料計算仍由後端負責。

**Tech Stack:** React 19、TypeScript、Vite、Vitest、Testing Library、Playwright、FastAPI、Python unittest。

## Global Constraints

- 全程以繁體中文回覆。
- App 只讀不寫券商，不新增任何下單、改單或刪單路徑。
- 交易記錄是記帳，不是送單；UI 文案使用「記錄」而非讓人誤以為會下單的措辭。
- 賣出一定指定 lot；跨批賣出要逐批核對股數，不能猜測成本批次。
- 寫入成功後以完整 snapshot 更新前端；雲端版本衝突不得自動重送。
- 格式化使用 `src/format.ts`；圖示使用 inline SVG；Radix 使用 sub-path import。
- 不修改使用者既有的 `AGENTS.md`，不把機密或本機資料加入 staged diff。
- 前端變更至少執行 `npm run typecheck`；動到後端交易／共用邏輯時同步執行對應 Python 測試。

---

### Task 1: 建立流程盤點與可重現證據

**Files:**
- Read: `src/App.tsx`
- Read: `src/pages/*.tsx`
- Read: `src/components/ModalHost.tsx`
- Read: `src/components/*Modal.tsx`
- Read: `src/hooks/useLedger.ts`
- Read: `src/api.ts`
- Read: `e2e/visual.spec.ts`
- Create outside repository: temporary browser audit screenshots and notes under the system temporary directory

**Interfaces:**
- Consumes: existing Vite app at `http://127.0.0.1:1420`, existing snapshot fixtures and API response shapes.
- Produces: a numbered list of reproducible flow findings with the exact control path, expected state transition, observed state, and owning file; no production code change is made in this task.

- [x] **Step 1: Start the frontend with the existing Playwright web-server command**

Run `npm run dev -- --host 127.0.0.1` through the existing test/browser workflow and confirm the first meaningful screen renders.

- [x] **Step 2: Capture the initial screen and every main page transition**

Exercise `總覽`、`持股`、`現金`、`負債`、`目標`、`交易紀錄`、`歷史` and capture the DOM state plus a screenshot after each transition.

- [x] **Step 3: Exercise each write modal with valid and invalid input**

Cover stock add/edit/delete, cash add/edit/delete, target edit, FX transfer, liability add/edit/delete, repayment record/delete, trade buy/sell/delete, dividend record/claim, reward record/claim, settings save, and broker sync preview/apply. Record any missing validation, stale state, incorrect confirmation, or failed navigation.

- [x] **Step 4: Run the existing visual smoke tests**

  `npm run test:visual` was attempted but the local Playwright Chromium executable is not installed; the same desktop/mobile flows were verified through the in-app browser instead.

Run `npm run test:visual` and retain its pass/fail output as the baseline for the audit.

---

### Task 2: Turn the transaction-recording finding into a failing regression test

**Files:**
- Test: `src/components/__tests__/TradeModal.test.tsx` or a focused test file under `src/components/__tests__/`
- Read: `src/components/TradeModal.tsx`
- Read: `src/components/ModalHost.tsx`
- Read: `src/types.ts`

**Interfaces:**
- Consumes: the real `TradeModal` component, a snapshot with one stock and one or more lots, and a test `onSave` callback.
- Produces: a test that fails before the fix for the exact sell flow, including the payload shape and user-visible validation state.

- [x] **Step 1: Write the smallest test for the observed sell failure**

Render `TradeModal` with a stock that has multiple lots, choose `賣出`, select a symbol, enter a valid total quantity, allocate it across two lots, and assert the modal calls `onSave` with the intended `side`, `symbol`, `lotAllocations`, `shares`, `price`, `fee`, `tax`, and `cashId` values.

- [x] **Step 2: Run only the new test and verify it fails for the expected reason**

Run `npm test -- --run src/components/__tests__/TradeModal.test.tsx`; confirm the failure is a real missing or malformed sell payload/state transition rather than a test setup error.

- [x] **Step 3: Add invalid-input regression cases before implementing**

Assert that the modal rejects zero or negative shares, shares above the selected lot, an unselected lot when more than one lot exists, and a sell without a symbol; assert that the error remains visible and `onSave` is not called.

- [x] **Step 4: Run the focused tests and keep them red**

Run the same focused command and preserve the expected failing assertions as the implementation target.

---

### Task 3: Fix the transaction modal and transaction-page flow

**Files:**
- Modify: `src/components/TradeModal.tsx`
- Modify: `src/components/ModalHost.tsx` only if the audit proves the modal result is not applied or the ledger is not refreshed
- Modify: `src/pages/TradesPage.tsx` only if the audit proves the page action or delete confirmation is incorrect
- Test: `src/components/__tests__/TradeModal.test.tsx`
- Test: `src/components/__tests__/ModalHost.test.tsx` when the page-to-modal integration is the failing boundary

**Interfaces:**
- Consumes: the failing tests from Task 2 and the existing backend contract in `src/api.ts`.
- Produces: valid buy/sell recording, clear lot selection, correct preview totals, successful snapshot refresh, and a delete confirmation that states deletion does not restore holdings.

- [x] **Step 1: Implement the minimum state or payload correction**

Keep one consistent total-share input for single-lot and multi-lot sells. Multi-lot records must explicitly allocate the total across named lots; the allocation sum must match the total and cannot exceed any lot. Ensure the visible fields, preview request, and save payload all derive from the same lot and share state; do not duplicate fee or tax formulas in the frontend.

- [x] **Step 2: Verify the focused regression tests pass**

Run `npm test -- --run src/components/__tests__/TradeModal.test.tsx` and, if present, the focused `ModalHost` test.

- [x] **Step 3: Run all frontend unit tests**

Run `npm run test:run` and fix any regression before moving to another flow.

---

### Task 4: Fix other confirmed cross-page flow defects one at a time

**Files:**
- Modify only the owning page/modal/hook identified by the audit, selected from `src/pages/`, `src/components/`, `src/hooks/`, or `src/api.ts`
- Test: a focused test adjacent to the owning module under `src/**/__tests__/`

**Interfaces:**
- Consumes: one confirmed finding from Task 1 at a time.
- Produces: one independently tested fix per confirmed flow defect; unrelated visual refactors are out of scope.

- [x] **Step 1: Write one failing test for the next confirmed defect**

The test must assert observable behavior such as navigation, modal opening, validation, API payload, confirmation copy, snapshot application, or error recovery.

- [x] **Step 2: Run the focused test and verify the expected failure**

Run the exact test file with Vitest and confirm it catches the defect.

- [x] **Step 3: Implement the smallest fix in the owning boundary**

Preserve shared modal ownership, `Pending` union state, backend-calculated values, and the project's existing copy and styling conventions.

- [x] **Step 4: Run the focused test, then the full frontend unit suite**

Run the focused Vitest command followed by `npm run test:run`.

- [x] **Step 5: Re-run the corresponding browser flow**

Reload the app, execute the same user steps, confirm the expected visible state transition, and capture an accepted screenshot for the repaired flow.

---

### Task 5: Final verification and handoff

**Files:**
- Read: all changed files and their staged diff
- Do not modify: user-owned unrelated changes, secrets, local data, or generated test artifacts

**Interfaces:**
- Consumes: all completed fixes and their focused tests.
- Produces: a verified frontend build, test results, browser evidence, and a concise list of remaining untested risk.

- [x] **Step 1: Run the full frontend checks**

  `npm run test:visual` remains environment-blocked by the missing local Playwright Chromium executable; the in-app browser smoke pass succeeded.

Run `npm run test:run`, `npm run typecheck`, `npm run build`, and `npm run test:visual`.

- [x] **Step 2: Run backend tests when shared/API behavior changed**

If any backend or shared Python module changed, run `cd backend && python -m unittest test_trades test_trade_logic test_cloud_proxy test_liabilities test_liability_logic -v`; if routers/runtime changed, also run `cd backend && python tools/verify_endpoints.py`.

- [x] **Step 3: Re-check desktop and mobile operation**

Run the repaired flows at 390px and 1280px, confirm no horizontal overflow, no runtime errors, no framework overlay, and at least one successful interaction per repaired flow.

- [x] **Step 4: Inspect the final diff and recent commit style before any optional commit**

Run `git diff`, `git diff --check`, `git diff --cached`, and `git log -5 --oneline`; verify no secrets are present and any commit message follows the existing Conventional Commit style.
