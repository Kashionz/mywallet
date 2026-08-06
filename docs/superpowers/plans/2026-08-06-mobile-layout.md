# 手機版面 C-1 Implementation Plan

> **For agentic workers:** Use executing-plans or implement inline. Spec: `docs/superpowers/specs/2026-08-06-mobile-layout-design.md`.

**Goal:** `≤720px` 重排為底 tab、卡片列、bottom sheet、圖表 pointer；桌面不變。

**Architecture:** 先 `useMediaQuery` / `usePointerFocus` 與 list/shell primitive，再讓 `*Table`、`Modal`、圖表消費它們。

**Tech Stack:** React 19、TypeScript、Motion、Radix Dialog、既有 `styles.css`。

## Global Constraints

- 斷點 `max-width: 720px`（JS 與 CSS 同一值）
- 格式化只走 `format.ts`；圖示 inline SVG
- 負債不套 `--up`/`--down`；Radix sub-path import
- 不做 C-2 OAuth、不做 iOS 殼、不改後端

---

### Task 1: Hooks

- Create: `src/hooks/useMediaQuery.ts`
- Create: `src/hooks/usePointerFocus.ts`

`useMediaQuery(query)` → `boolean`；首幀 false；subscribe `change`。  
`usePointerFocus<T>()` → `{ focus, clear, bind(key) }` 其中 `bind` 回傳 enter/leave/click handlers。

### Task 2: Shell

- Create: `src/navIcons.tsx`（從 Sidebar 抽出 ICONS + Glyph + NAV）
- Create: `src/components/shell/BottomTabBar.tsx`
- Create: `src/components/shell/MobileTopBar.tsx`
- Modify: `src/components/Sidebar.tsx` 改用 navIcons
- Modify: `src/App.tsx` + `styles.css` mobile 區塊

### Task 3: Card primitives + CSS

- Create: `src/components/list/CardList.tsx`, `CardRow.tsx`, `CardMeta.tsx`
- Modify: `styles.css` `.card-list` / `.card-row` / `.bottom-tab` / `.mobile-top` / sheet

### Task 4: Tables → cards

Each `*Table`: desktop table unchanged; mobile `CardList`.

Order: Stock → Cash → Liability → Trades → Repayment → Fx → Dividends

### Task 5: Modal sheet

- Modify: `Modal.tsx` + CSS `.modal--sheet` + sheet motion variants in `motion.ts` if needed

### Task 6: Charts pointer

- Modify: `AllocationDonut.tsx`, `HistoryChart.tsx` use `usePointerFocus` / shared pointer move

### Task 7: Verify

- `npm run typecheck`
- Manual: 390px checklist from spec

---
