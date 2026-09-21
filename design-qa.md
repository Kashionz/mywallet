# 新增交易工作台 Design QA

## 比對素材

- Source visual truth: `C:\Users\Kashionz\.codex\generated_images\019fda0b-e76c-7632-93b2-036500f7b9f7\exec-7ea08934-4fe8-4f49-9e6d-e7a53f6f8f3c.png`
- Source pixels: `1487 x 1058`; generated concept image，沒有 CSS viewport 或 device pixel ratio 資訊，因此以內容區域與視覺比例比對，不做像素級縮放比對。
- Implementation desktop: `C:\Users\Kashionz\Desktop\Project\mywallet\test-results\trade-modal-新增交易工作台可一次賣出全部批次並編輯費用\trade-modal-desktop.png`
- Implementation mobile: `C:\Users\Kashionz\Desktop\Project\mywallet\test-results\trade-modal-新增交易工作台可一次賣出全部批次並編輯費用\trade-modal-mobile.png`
- Implementation pixels / CSS viewport: desktop `1280 x 900` / `1280 x 900`; mobile `390 x 844` / `390 x 844`; Playwright `deviceScaleFactor=1`，不需密度正規化。
- State: 新增交易、賣出、選取兩批持股、按下「全部賣出」、手續費 `7`、證交稅 `3`、預覽結果已載入。

## 比對結果

Source 與兩張 implementation screenshot 已在同一輪視覺檢視中比較。桌機版維持核准設計的左側共用表單／右側批次分配與試算雙欄結構；手機版改為單欄堆疊，沒有重疊、裁切或失去輸入欄位。

- Information architecture: 買賣別、日期、股票、成交資訊集中左側；批次分配、費用與試算集中右側，與 source 的工作流一致。
- Typography: 使用既有 MyWallet 字體與層級，標題、區段標籤、輔助說明及數字結果的權重清楚；小字在桌機仍可讀，手機沒有產生不自然截斷。
- Spacing and layout rhythm: 雙欄分隔線、區段間距、輸入欄高度、卡片圓角與底部操作列均保留 source 的節奏；手機以單欄重排，底部操作列固定且沒有遮住主要輸入操作。
- Colors and tokens: 使用既有背景、邊框、品牌藍、賣出語意色、成功提示綠與結果色；焦點中的證交稅欄位有清楚 focus ring。
- Image quality and asset fidelity: 此工作台 source 沒有產品插圖或照片；App logo、圖示仍由既有 inline SVG 實作，沒有新增以 CSS 或文字 glyph 偽造的圖片資產。
- Copy/content: 「全部賣出」、「已分配／總股數」、「手續費（留空自動試算）」、「證交稅（留空自動試算）」及「不會對券商下單」都直接對應操作結果與記帳限制。
- Interaction and accessibility: 表單欄位有 label，賣出批次可逐批輸入或用「全賣」，「全部賣出」會同步填入總股數與各批分配；主要按鈕在預覽警告不存在時可用。
- Responsive behavior: desktop `1280px` 維持雙欄；mobile `390px` 轉單欄，費用欄位仍存在於後續內容，沒有被隱藏。

## Findings

沒有可阻擋交付的 P0、P1 或 P2 視覺／流程問題。

## Comparison history

1. Initial implementation comparison: 曾因 screenshot 太早擷取而看到試算區顯示破折號；DOM 最終狀態確認預覽資料已載入，將 e2e 擷取前增加成交金額與實收淨額斷言，重新擷取後顯示 `804,000` 與 `803,990`。
2. Final comparison: desktop 與 mobile screenshot 重新擷取並檢視，未發現 P0/P1/P2 問題；新增流程、批次分配、費用編輯與預覽結果皆可見。

## Implementation checklist

- [x] 雙欄新增交易工作台
- [x] 多批次「全部賣出」與逐批分配
- [x] 手續費與證交稅可編輯
- [x] 桌機／手機響應式排版
- [x] 實際瀏覽器流程與 console error 檢查
- [x] 單元測試、型別檢查、完整測試與 production build

## Follow-up polish

- P3：手機版需要向下捲動才能看到批次分配與費用試算；這是單欄工作台的預期行為，未構成操作阻塞。

final result: passed
