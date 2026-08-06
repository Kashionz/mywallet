# 手機版面（C-1）

日期：2026-08-06  
狀態：已實作（待本機／Safari 驗收）  
前置：`2026-08-05-broker-consolidation-and-apple-platforms.md` Part C-1  
範圍：**純前端**。Safari / 手機瀏覽器開雲端網址即可驗收；不做 iOS 殼、不做 mobile OAuth（C-2/C-3）。

---

## 目標

在 `≤ 720px` 把桌面優先的版面**重排**成可單手操作的手機 UI：

1. 側邊欄 → **底部 tab bar**
2. 寬表 → **卡片列**
3. 置中 Modal → **bottom sheet**
4. 圓環／走勢的 hover → **pointer（滑鼠 + 觸控）統一聚焦**

桌面（`> 720px`）視覺與行為維持現狀；1040px 側欄強制收合邏輯不變。

**不做**

- 後端 API、資料模型、capabilities 變更
- Tauri iOS 設定、deep link、bearer token
- 新業務功能（新分頁、新欄位）
- 為手機另開一套完整頁面元件樹（避免雙倍維護）

---

## 斷點與環境

| 名稱 | 值 | 用途 |
|---|---|---|
| mobile | `max-width: 720px` | 殼層、卡片、sheet、安全區。與現有 CSS 中 720 斷點對齊 |
| narrow sidebar | `max-width: 1040px` | **僅**桌面側欄強制收合；手機不顯示側欄 |

- JS：`useMediaQuery('(max-width: 720px)')`（一個 hook，App 與 table／Modal 共用，避免各寫一次）
- CSS：同一媒體查詢；禁止「JS 用 720、CSS 用 768」這類漂移
- 安全區：`env(safe-area-inset-bottom)` 等，底 tab 與 sheet 底部都要加
- `tauri.conf.json` 的 `minWidth: 980` **不動**（那是桌面視窗；手機走瀏覽器／未來 iOS 殼）

---

## 架構：工具庫式重構

先 primitive，再接現有頁面。頁面與後端契約不變。

```
src/
  hooks/
    useMediaQuery.ts       // 訂閱 matchMedia，SSR/首幀安全預設 false（桌面）
    usePointerFocus.ts     // 統一「目前聚焦的 key/index」：hover + tap + 再點取消
  components/
    shell/
      AppShell.tsx         // 依 isMobile 掛 Sidebar 或 BottomTabBar + 可選頂條
      BottomTabBar.tsx     // 7 分頁圖示 + 短標；重用 Sidebar 的 SVG icons
    list/
      CardList.tsx         // 卡片清單容器（gap、分隔）
      CardRow.tsx          // 主列：左標題/副標、右主數字/次數字、可選動作
      CardMeta.tsx         // 次要欄 2 欄網格
    Modal.tsx              // 既有 API；窄螢幕加 modal--sheet 變體
  styles.css               // 新增 /* mobile */ 區塊；不改桌面選擇器語意
```

### 不變條件（沿用專案）

- 格式化一律 `format.ts`（`money` / `price` / `signed` / `pct` / `trendClass`）
- 圖示用 inline SVG（與 Sidebar 同源或抽出 `navIcons.tsx`）
- Radix Dialog 繼續用 **sub-path** import
- 負債 UI **不**套 `--up` / `--down`
- 漲跌語意：`.up` / `trendClass(正)` 永遠是上漲，只換色值

---

## 殼層

### AppShell

`App.tsx` 把「Sidebar + main」包進 `AppShell`（或等價結構），避免在 App 再堆一層條件地獄。

| 寬度 | 導覽 | 頂部 |
|---|---|---|
| `> 720` | 現有 `Sidebar` | 無（總資產在側欄） |
| `≤ 720` | `BottomTabBar` 固定底部；**不 mount** Sidebar（或 `display:none` 且不佔位） | 薄頂條：總資產（`AnimatedNumber`）+ 重新整理 + 設定（含 cloud alert 紅點） |

`BottomTabBar` 分頁與 `Sidebar` 的 `NAV` 相同：`overview` / `stocks` / `cash` / `liabilities` / `targets` / `trades` / `history`。  
`hidePages` 行為與 Sidebar 一致。

### 捲動與安全區

- `.scroll` 在 mobile：`padding` 改為較緊（約 14–16px 水平）；**底部 padding ≥ tab 高度 + safe-area**，避免最後一列被挡
- `body { overflow: hidden }` 若在 iOS Safari 造成橡皮筋／高度問題：僅在 mobile 改為 `overflow: auto` 或讓 `.app` 用 `100dvh` + 內部捲動
- 底 tab：`position: fixed; bottom: 0; padding-bottom: env(safe-area-inset-bottom)`；背景沿用 glass 語彙

### 偏好

- `page` 仍存 `localStorage`（`prefs.ts`）
- 側欄 `collapsed` 在手機無意義；不寫入錯誤狀態即可（保持現有 key）

---

## 列表：表格 → 卡片

### 涵蓋元件

`StockTable`、`CashTable`、`LiabilityTable`、`TradesTable`、`RepaymentTable`、`FxTable`、`DividendsTable`。

### 策略

每個 `*Table` **內部**用 `useMediaQuery`：

- 桌面：現有 `<table className="table">`，零行為 diff
- 手機：同一 props / 同一資料 → `CardList` + `CardRow`（+ 必要時 `CardMeta`）

**不要**為手機複製 `StocksPage` 等整頁。

### 卡片資訊層級（範例）

**持股主卡**

- 主：`symbol` + `name` ｜ 市值  
- 副：未實現 + 報酬率（`trendClass`）  
- Meta（可預設展開或二次展開）：股數、均價、現價、券商  
- 動作：編輯／刪除為**明確按鈕**（不可只靠 hover）  
- lot 明細：沿用現有 expand 狀態，改為卡內 accordion

**現金 / 負債 / 流水帳**

- 主列顯示機構或摘要 + 金額  
- 次要欄（幣別、到期、日期、備註）進 `CardMeta`  
- 動作列同桌面能力（`canEdit` 時才出現）

### CardRow API（建議）

```tsx
// 示意，實作時可微調命名
interface CardRowProps {
  title: ReactNode;
  subtitle?: ReactNode;
  primary: ReactNode;      // 右上主數字
  secondary?: ReactNode;   // 右下次數字（可帶 trend class）
  meta?: ReactNode;        // CardMeta 或自訂
  actions?: ReactNode;
  expanded?: boolean;
  onToggle?: () => void;
  children?: ReactNode;    // 展開區
}
```

---

## Modal → bottom sheet

### API

`Modal` 的 props（`title` / `description` / `maxWidth` / `height` / `footer` / `onClose` / `children`）**不變**。呼叫端（`ModalHost` 與各 *Modal）零改或僅在必要時加 class。

### 行為（`≤ 720`）

| 項目 | 桌面 | 手機 |
|---|---|---|
| 定位 | 置中 `translate(-50%,-50%)` | 底對齊、全寬、上圓角 |
| 高度 | `max-height: 86vh` | `max-height: min(92dvh, …)`；內容區捲動 |
| 動畫 | 現有 fadeScale | 自下而上 `y`（Motion） |
| 關閉 | Esc、遮罩、X | 同左 |
| 拖曳關閉 | 無 | **v1 不做**；列為 follow-up |
| 鍵盤 | 一般 | 盡量避免輸入框被擋：sheet 用 `max-height` + 內部 scroll；必要時聽 `visualViewport` 縮高度 |

CSS：`.modal.modal--sheet`（或 `data-sheet`），由 Modal 依 `useMediaQuery` 加上。

---

## 圖表 pointer

### `usePointerFocus<T extends string | number>`

- 狀態：`focus: T | null`、`setFocus`、`onPointerEnter(key)`、`onPointerLeave`（桌面）、`onPointerDown/Up`（觸控鎖定）
- **Tap 同一 key 再取消**（手機沒有 leave 時的退出路徑）
- 桌面可保留 hover 即 focus；離開容器時 clear（與現況一致）

### AllocationDonut

- 弧與 legend 都接 pointer API  
- 聚焦時中心讀數、opacity、strokeWidth 行為與現有 hover 相同  
- 語意：`focus` 取代內部名 `hover`（或保留 state 名但來源改 pointer）

### HistoryChart

- `onMove` 改吃 `clientX`（mouse 與 touch/pointer 共用）  
- `pointerdown` + `pointermove`（setPointerCapture 可選，改善拖曳）  
- 手機：不因 `pointerleave` 清讀數（或清了也可，但要保證拖曳過程中穩定）；至少 **按下拖動時**讀數跟著走  
- 區間切換 `seg-toggle` 在窄螢幕可橫向捲或縮小字級，避免溢出

---

## 樣式

在 `styles.css` 末段或明確區塊：

```css
/* ===== mobile (≤720px) ===== */
@media (max-width: 720px) {
  /* .app 改 column；.scroll 底 padding；.bottom-tab；.card-list；.modal--sheet */
}
```

沿用 glass、`--r-*`、主題 CSS 變數；不引入新色系。  
觸控目標：可點區域至少約 44×44px（tab、卡片動作鈕）。

---

## 實作順序（建議）

1. `useMediaQuery` + `usePointerFocus` + 單元／手動煙測  
2. `BottomTabBar` + `AppShell` 接 `App.tsx`  
3. `CardList` / `CardRow` / `CardMeta` + CSS  
4. 各 `*Table` 接卡片分支（持股 → 現金／負債 → 流水帳）  
5. `Modal` sheet 變體  
6. Donut + HistoryChart pointer  
7. 全頁走一遍驗收清單  

每步可單獨 typecheck；表格可分 commit。

---

## 驗收清單

在 Chrome DevTools 或 Safari，寬度 **390×844**（及 430×932）：

- [ ] 底 tab 可切 7 頁；目前頁有明確選中態  
- [ ] 內容最後一列不被 tab 擋住；劉海／Home indicator 區不遮住 tab  
- [ ] 持股／現金／負債／交易／還款／換匯／股息在手機為卡片；桌面仍為表  
- [ ] 可新增／編輯／刪除（`canEdit` 時）；sheet 從底部升起、可送出  
- [ ] 圓環：點切片或 legend 顯示該項；再點取消  
- [ ] 走勢：手指拖動時讀數／垂直線跟著變  
- [ ] 桌面 `≥ 980`：側欄、表格、置中 modal、hover 與改前一致  
- [ ] `npm run typecheck` 通過  

雲端實機：部署後用手機 Safari 開 `wallet.kashionzarchive.com` 再驗一輪（OAuth 仍走現有 cookie；C-1 不依賴 native shell）。

---

## 風險與取捨

| 風險 | 緩解 |
|---|---|
| `*Table` 內雙渲染變臃腫 | 卡片 JSX 抽成同檔 `StockCards` 函式或鄰檔，桌面表保持原樣 |
| iOS Safari 100vh 問題 | 優先 `dvh` + 內部 scroll |
| Modal 動畫分叉回歸 | 共用 Radix 開關與 footer 結構；只換 class + motion variants |
| 觸控與 hover 搶狀態 | 單一 `usePointerFocus`；禁止各圖表各自發明 |

**明確延後**

- Sheet 下拉關閉手勢  
- 卡片長按 context menu  
- 底 tab 超過 5 項時的「更多」摺疊（目前 7 項短標可接受）  
- C-2 mobile OAuth  

---

## 與母文件的關係

本檔是 Part C-1 的可實作規格。母文件 C-2～C-4（授權、iOS 殼、Face ID）不在此範圍。  
C-1 完成後即可單獨交付價值：雲端網頁在手機上可日常使用。
