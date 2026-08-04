# 負債名稱自動完成（既有名稱建議）

狀態：設計通過，待實作
日期：2026-08-04
上游：`docs/superpowers/specs/2026-08-04-liabilities-design.md`

## 一、目標與非目標

### 目標

1. **新增負債**時，名稱欄可從**現有負債**的名稱挑建議，多張卡／貸款建檔時少打字。
2. 選了建議**只帶入名稱**；幣別、餘額、繳款日、扣款帳戶等仍手填。
3. 仍可自由輸入清單裡沒有的新名稱。

### 非目標

- **不**另存「常用卡名」收藏清單，也不從已刪除負債／還款快照撈歷史。
- **不**帶入餘額或其他欄位模板。
- **不**改後端 API、`portfolio` schema、雲端表、或 localStorage。
- **不**做「選了名稱就編輯既有那一筆」——建議只是填字，儲存仍是新增一筆新負債。

## 二、行為

| 情境 | 行為 |
|---|---|
| 新增負債（`row == null`） | 名稱 `<input>` 掛 `list` → `<datalist>`；選項見下 |
| 編輯負債 | 名稱維持一般 input，不掛 datalist |
| 切換種類（card ↔ loan） | 建議名單依**目前** `kind` 重算 |
| 清單為空 | 無 option，行為與現在相同 |
| 手動輸入 | 不受影響；不必從清單選才能存 |

### 建議名單規則

來源：`LiabilityModal` 收到的 `liabilities`（即目前 snapshot 裡的負債）。

1. 只保留 `kind === 目前選擇的 kind` 的列。
2. 取 `institution.trim()`，空字串丟掉。
3. **去重**（字串完全相等；不對同義詞做正規化）。
4. 排序：穩定即可（建議 locale 字串排序，方便掃）。

不依 `id` 過濾「正在編輯的那一筆」——新增模式本來就沒有 `row`。

## 三、實作邊界

### 改動檔案

| 檔案 | 改動 |
|---|---|
| `src/components/LiabilityModal.tsx` | 新增 props `liabilities`；新增模式掛 `datalist`；用 `useMemo` 算名稱清單 |
| `src/App.tsx` | 開 `LiabilityModal` 時傳入 `snap?.liabilities ?? []` |

### 不改

- `backend/*`、`cloud/*`、`types.ts`（不新增型別）、`prefs.ts`
- 還款／待繳／同步路徑

### UI 細節

- `datalist` 的 `id` 固定為元件內常數（例如 `liability-institution-suggestions`），與 input 的 `list` 對上。
- placeholder 維持現有文案（信用卡／貸款各一）。
- 不另加「從既有選擇」下拉或說明文字——datalist 在瀏覽器原生行為下就夠。

### 相容

- 遠端瀏覽器（`capabilities.edit`）與本機桌面共用同一前端元件，行為一致。
- 無障礙：仍是標準 text input + datalist，不依賴自訂 combobox。

## 四、測試

- **手動**：有至少兩筆同 kind 負債時開「新增」，點名稱欄應看到建議；選一項後只改名稱；換 kind 後建議跟著換；編輯既有列時無 datalist。
- **自動化**：此輪不新增前端測試（repo 目前無對應 LiabilityModal 測試慣例）；若日後有元件測試再補「去重／依 kind 過濾」單元。

## 五、決策摘要

| 議題 | 決定 |
|---|---|
| 主要痛點 | 多張卡／貸款建檔省打字 |
| 帶入欄位 | 只帶名稱 |
| 名單來源 | 現有 snapshot 負債名稱 |
| UI | 名稱欄 HTML `datalist` |
| 後端 | 不動 |
| 編輯模式 | 不掛建議 |
| 依 kind 過濾 | 是 |
