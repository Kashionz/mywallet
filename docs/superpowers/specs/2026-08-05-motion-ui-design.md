# Motion 全站系統層動畫

狀態：實作完成  
日期：2026-08-05  
套件：[`motion`](https://motion.dev/)（`import … from "motion/react"`）

## 目標

全站系統層動畫，風格**較有彈性、活潑**（spring），涵蓋：

- 分頁切換進出
- 對話框／確認框進出
- 側邊欄導覽 hover／tap、進場
- 摘要卡、面板、表格列 stagger 進場
- 主要按鈕 whileHover / whileTap
- 待繳列、登入卡進場

## 非目標

- 數字 ticker、圖表 path 動畫、layoutId 跨頁共享元素
- 不為動畫犧牲 `prefers-reduced-motion`（`MotionConfig reducedMotion="user"`）

## 架構

| 檔案 | 職責 |
|---|---|
| `src/motion.ts` | spring／variants 預設、stagger 延遲 |
| `src/components/PageTransition.tsx` | 分頁 `AnimatePresence mode="wait"` |
| `src/main.tsx` | `MotionConfig` |
| `Modal` / `ConfirmDialog` | overlay + content motion；關閉走 Radix Close → 退場後 `onClose` |
| 各 Table / Cards / Sidebar / DueNotice / Login | 套用 variants |

## 風格參數（活潑）

- 進場：`opacity 0→1`、`y 16→0`、`scale 0.96→1`
- spring：`stiffness ≈ 380–480`、`damping ≈ 26–32`（略彈）
- 列表 stagger：`0.04s`，上限約 12 列延遲
- 按鈕：`whileHover scale 1.03`、`whileTap 0.96`
