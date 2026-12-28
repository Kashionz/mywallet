# 手機版重做（2026-12）

**2026-12-17 起手機只剩 3 頁。** 使用者手機上只拿來看資產，原本 12 頁的手機版太滿，所以縮成底部三個分頁、各一頁：總覽（淨資產、走勢、資產組成、損益與現金流、持股前 5 檔）、持股、帳戶（可動用現金、像 Apple 錢包那樣疊起來的帳戶卡、負債）。右下角是頭像（設定）；**2026-12-18 起手機殼層沒有記一筆**（個股明細裡的「記錄加碼／記錄賣出」照留），新增、同步、換匯等其他動作收在頁首 ⋯，編輯帳戶在攤開那張卡的右上角。持股頁的圓點列預設不選取，點了才把那一檔拉成膠囊。交易、配置、模擬、AI 健檢、收支、還款紀錄、同步來源與待辦都只在桌機，手機打開這些位置會導回對應的那一頁（`src/nav.ts` 的 `normalizeView`）。彈出視窗（個股明細、帳戶、負債、設定等）照舊是手機版面。下面的規則照樣適用在剩下的頁面與彈出上。

≤720px 的畫面全部重寫，跟桌機、舊手機樣式分開：class 一律 `mx-`，樣式在 `src/styles/mx/`，共用元件在 `src/components/mx/`。使用者給了兩組參考圖：淺色模式照第一組（冷灰底、白色大圓角面、電光藍、刻度感的比例條與圓環、黑色提示框），深色模式照第二組（深水鴨綠底、天藍行動色、整片上色的資產卡、圓形捷徑、尾數調淡的大數字）。

## 一句話的設計概念：刻度

這是一本只查帳的帳本，所以比例與進度都畫成**數得出來的刻度**，不畫實心條、不畫甜甜圈。一格永遠代表一件真的事：資產 1%、貸款一期、距離繳款一天。沒有對應的真實單位就不要畫刻度。這是全 App 唯一搶眼的手法，其他東西安靜。

標竿畫面：`src/pages/mobile/MobileOverview.tsx` ＋ `src/styles/mx/home.css`。新畫面的質感要跟它一樣，但**版面要從那一頁自己的任務長出來**，不要每頁都是「大數字＋一張白卡清單」。

## 版面規則

1. 殼層（頁首、底部三個分頁的膠囊與右邊的頭像圓鈕）由 `MobileShell` 畫好，頁面從 `<Screen>` 開始。**頁首已經有 h1（群組名）**，頁面內的區塊標題是 `Section` 的 h2。
2. 每頁最上面回答這一頁最重要的問題：用 `Hero`＋`BigAmount`（靠左；只有總覽首頁置中），或直接放代表圖（刻度盤、圖表）。不要在 Hero 外面包卡片。
3. 區塊標題在底色上，內容才是白面。不要卡片包卡片。清單用 `Rows`＋`Row`（每列自己一張小卡，間距 8px）；同一張 `Panel` 裡的小列才用髮絲線分隔。
4. 間距：區塊之間 28px（`Screen` 已處理）、標題到內容 12px、列之間 8px。圓角：面 24、列 20、內嵌 14、鈕與膠囊全圓。**沒有邊框、沒有陰影**，分層靠底色差。
5. 字級：12 / 12.5 / 13 / 14 / 15.5 / 18 / 22 / 主數字。字重 400 / 500–550 / 600–650。可讀的文字不小於 12px。金額靠右、全站已是 tabular-nums。
6. 動作：文字鈕 `TextButton`、三個以上的選項 `PickPill`、2～3 個分段 `Segmented`。點擊區 ≥40px（44 更好）。頁面上不放捷徑列：寫入動作收在頁首 ⋯（`*/routes.tsx`、`menus.ts`、`pageActions.ts`），手機只看資產，動作多了版面就滿了。
7. 橫滑的東西要露出下一張的邊，並出血到螢幕邊緣（`margin-inline: calc(-1 * var(--mx-gutter))`）。頁面本身不能橫向捲動；320、360、390、430 都要成立。

## 色

- 只用 token：底 `--mx-ground`、面 `--mx-card`、面上的凹槽 `--mx-well`、浮起 `--mx-raise`、髮絲線 `--mx-rule`／`--line-soft`、字 `--ink`／`-2`／`-3`（`--ink-4` 以下只給裝飾與大字）、行動與選取 `--accent`＋`--on-accent`、提示框 `--mx-tip`＋`--mx-tip-ink`。不要寫死色碼。
- 資產類別用 `ENTITY[key].color`（線、刻度）與 `--ef-*`／`--eo-*`（整片上色的卡與上面的字）。顏色跟著類別，不跟著排名。收支分類沿用既有的分類色函式；券商、帳戶、股票用 `identityStyle()`。
- `--up`／`--down` 只給價格漲跌與損益，收入／支出／負債不用。需要注意 `--warn`，錯誤與刪除 `--danger`，完成 `--ok-ink`。不要只靠顏色：一起給符號、文字或箭頭。
- 六套主題 × 深淺色都要成立（`THEME=rose MODE=dark` 這樣拍）。

## 不要做的

標題上面的小標籤（eyebrow）、單邊色條、玻璃模糊、漸層文字、發光、每段都一樣的進場動畫、emoji 或 Unicode 符號當圖示（用 `Icon`，缺的就加進 `icons.tsx`，同線寬）、編造的數字或假走勢。動態只用在回應使用者的動作；減少動態效果時要靜止。

## 不能變的

- 功能、資料語意、`null ≠ 0`（沒讀到寫「—」，讀取失敗要講）、隱私遮罩（`Masked`、`HoldingMasked`）、唯讀（`canEdit` 假時沒有寫入入口）、不下單（「記錄」，不寫「賣出」「下單」）。
- 既有的無障礙名稱（`aria-label`、role、按鈕文字、`data-focus-key`）。改版面時保留；真的要改就同步改測試，而且只改選擇器與版面斷言，**不能刪掉或放寬行為斷言**。
- 桌機畫面一個像素都不能變。共用元件（桌機也在用的）可以多一個手機分支，或把邏輯抽成 hook 兩邊共用；桌機那一側的 markup 與 class 不動。
- 不新增套件、不下載字型；圖表手寫 SVG。

## 元件（`src/components/mx/Kit.tsx`）

`Screen` `Section{title,meta,action,label}` `Panel` `Empty` · `Hero{label,big,align}` `BigAmount{value,signed,delta,mask,animKey}` `moneyParts` `Delta{label,value,sub,tone,metric}`（外面包 `.mx-deltas`）`Figures{items}` · `Row{lead,title,sub,mid,value,note,onClick}` `Rows` `IconDot{name,color}` `Tile{text,color}` `Spark{values,tone}` · `TickBar{parts,label,active,onPick}`（100 格＝100%）`TickDial{parts,label,active,marks,children}` `TickMeter{value,max,total,color,label}` · `TextButton(.is-primary/.is-danger)` `PickPill{label,value,options,onChange,text,icon}`。圖示 `icons.tsx`（`Icon`、`categoryIcon`）、分格 `ticks.ts`。

