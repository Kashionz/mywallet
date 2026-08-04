# Motion 全站系統層動畫

狀態：實作完成（含第二輪補完）  
日期：2026-08-05  
套件：[`motion`](https://motion.dev/)（`import … from "motion/react"`）

## 目標

全站系統層動畫，風格**較有彈性、活潑**（spring），涵蓋：

- 分頁切換進出
- 對話框／確認框進出
- 側邊欄**寬度 spring 滑動**收合／展開、導覽 hover／tap、`layoutId` 作用中膠囊
- 摘要卡、**玻璃面板**、表格列 stagger 進場
- 主要按鈕 whileHover / whileTap
- 待繳列、登入卡進場
- **數字 ticker**（`AnimatedNumber`）
- **走勢圖 path 描線**、**圓環弧長進場**

## 非目標

- 不為動畫犧牲 `prefers-reduced-motion`（`MotionConfig reducedMotion="user"`）
- 不做完整 3D／粒子特效

## 架構

| 檔案 | 職責 |
|---|---|
| `src/motion.ts` | spring／variants 預設、stagger、側欄寬度常數 |
| `src/components/PageTransition.tsx` | 分頁 `AnimatePresence mode="wait"` |
| `src/components/MotionPanel.tsx` | 玻璃面板進場 |
| `src/components/AnimatedNumber.tsx` | 金額 spring ticker |
| `src/main.tsx` | `MotionConfig` |
| `Modal` / `ConfirmDialog` | overlay + content motion |
| Sidebar / Tables / Charts / Donut | 各項進場與 path |

## 風格參數（更彈）

- 進場：`opacity 0→1`、`y 22→0`、`scale 0.94→1`
- springPop：`stiffness ≈ 520`、`damping ≈ 20`
- 側欄寬度：216 ↔ 64，`springSidebar`
- 列表 stagger：`0.04s`，上限約 0.48s
- 按鈕：`whileHover scale 1.045`、`whileTap 0.95`
