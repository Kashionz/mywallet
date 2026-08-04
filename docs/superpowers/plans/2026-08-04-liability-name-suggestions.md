# 負債名稱自動完成 Implementation Plan

> **For agentic workers:** Implement task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 新增負債時，名稱欄從現有同 kind 負債的 institution 提供 HTML datalist 建議，只帶名稱。

**Architecture:** 純前端。`App` 把 `snap.liabilities` 傳進 `LiabilityModal`；新增模式（`row == null`）時名稱 input 掛 `list` + `<datalist>`。名單用 `useMemo` 依目前 `kind` 過濾、trim、去重、排序。

**Tech Stack:** React + TypeScript（既有 Vite 前端）

**Spec:** `docs/superpowers/specs/2026-08-04-liability-name-suggestions-design.md`

## Global Constraints

- 只改前端；不改後端／雲端／schema／localStorage
- 選建議只帶名稱；可手打新名稱
- 編輯模式不掛 datalist
- 依目前 `kind` 過濾建議

---

### Task 1: LiabilityModal datalist + App 傳入 liabilities

**Files:**
- Modify: `src/components/LiabilityModal.tsx`
- Modify: `src/App.tsx`（`LiabilityModal` 呼叫處）

**Interfaces:**
- Consumes: `liabilities: Liability[]` from snapshot
- Produces: 新增模式名稱自動完成

- [x] **Step 1: 更新 LiabilityModal**

```tsx
import { useMemo, useState } from 'react';
// ...
const SUGGEST_LIST_ID = 'liability-institution-suggestions';

interface Props {
  row: Liability | null;
  liabilities: Liability[];
  cash: CashRow[];
  rates: Record<string, number>;
  onClose: () => void;
  onSave: (payload: Record<string, unknown>) => Promise<void>;
}

export default function LiabilityModal({ row, liabilities, cash, rates, onClose, onSave }: Props) {
  // ... existing state ...

  const nameSuggestions = useMemo(() => {
    const seen = new Set<string>();
    const names: string[] = [];
    for (const l of liabilities) {
      if (l.kind !== kind) continue;
      const name = l.institution.trim();
      if (!name || seen.has(name)) continue;
      seen.add(name);
      names.push(name);
    }
    names.sort((a, b) => a.localeCompare(b, 'zh-Hant'));
    return names;
  }, [liabilities, kind]);

  // 名稱 input：新增時 list={SUGGEST_LIST_ID}，並在下方（僅 !row）渲染
  // <datalist id={SUGGEST_LIST_ID}>{nameSuggestions.map(...)}</datalist>
}
```

- [x] **Step 2: App 傳 props**

```tsx
<LiabilityModal
  row={modal.row ?? null}
  liabilities={snap?.liabilities ?? []}
  cash={snap?.cash ?? []}
  // ...
/>
```

- [x] **Step 3: typecheck**

Run: `npm run typecheck`  
Expected: PASS（已通過）

- [x] **Step 4: Commit**

```bash
git add src/components/LiabilityModal.tsx src/App.tsx docs/superpowers/plans/2026-08-04-liability-name-suggestions.md
git commit -m "feat(ui): 新增負債時名稱可從既有同種類負債自動完成"
```

## Manual check

1. 已有 ≥1 張信用卡時開「新增負債」，點名稱欄應看到建議。
2. 選一項後只有名稱被填；餘額等仍空。
3. 切到「貸款」後建議換成貸款名稱。
4. 編輯既有負債時無 datalist。
