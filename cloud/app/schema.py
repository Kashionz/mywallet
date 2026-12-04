"""雲端的 schema 版本號。

## 為什麼需要這個

雲端與本機是**分開部署**的：本機一 `git pull` 就是新的，雲端要手動
更新服務才會動。中間那段空窗期，本機送出去的欄位雲端根本不認識 ——
它回 200，欄位卻被靜靜丟掉。

實際發生過三次：`dueAckDate`、`termMonths`、以及舊映像對 POST 回 405。
每次的急救都是**在本機補一個 workaround** 把欄位寫回本地快取。那是對的急救，
但不該是常態 —— 補洞的程式碼會一直留著，而且沒有人知道什麼時候可以拿掉。

所以改成：雲端宣告自己是第幾版，本機知道自己需要第幾版，對不上就**在 UI 上
講出來**（「雲端版本過舊，請部署」），而不是安靜地補洞。
既有的 workaround 也各自標明「雲端版本 ≥ N 之後可移除」。

## 什麼時候要 +1

**只要雲端多了一個外面（本機或瀏覽器）可能會依賴的欄位或端點就要 +1。**
純粹的內部重構、效能調整、bug 修正不用動。

本機的 `cloud_agent.REQUIRED_CLOUD_SCHEMA` **不一定要跟著改** —— 它只跟到
「少了它就會**安靜掉資料**」的那一版。新增一個純功能（例如版本 4 的指令
佇列）不會讓任何欄位消失，桌面版也用不到，就不該讓它一直亮著一條跟自己
無關的紅色橫幅。判斷方法寫在那個常數的註解裡。

**版本要回報在每一個 agent 端點上，不能只有心跳** —— App 視窗開著時每一輪
都在推報價，心跳那條分支不會執行，只掛在心跳上的話最常見的情境反而學不到
版本。

## 版本紀錄

| 版本 | 內容 |
|---|---|
| 1 | 初版：身分、agent 推送／拉取、snapshot、交易紀錄 |
| 2 | `liability.due_ack_date`（忽略本期）、`liability.term_months`（剩餘期數） |
| 3 | `history_point.liabilities` / `net_worth`（走勢圖的負債與淨資產） |
| 4 | 券商同步的指令佇列（`job` 表、`/api/jobs`、`/api/agent/jobs/*`） |
| 5 | 股息待領佇列（`dividend_reward` 表、`/api/dividend-rewards*`、agent pull） |
| 6 | 純消費流水帳（`expense` 表、`/api/expenses*`、agent pull） |
| 7 | 可自訂的消費分類（`expense_category_config`、分類 CRUD） |
| 8 | 固定收入規則與每月處理結果（`recurring_income`、`income_occurrence`） |
| 9 | 固定支出規則與每月處理結果（`recurring_expense`、`expense_occurrence`） |
| 10 | 負債待繳的 `due.nextDueDate`（還款分配到期別之後的下一次繳款日）；前端缺它時退回舊的推算，不掉資料 |
| 11 | 美股／加密貨幣：目標配置多 `usStock` / `crypto` 兩個鍵；持股 `market=US/CRYPTO` 以 USD 計價換成台幣（共用 `portfolio.py`） |
| 12 | 永豐當日成交保存與讀取（`broker_deal`；與記帳交易分開） |
| 13 | 單筆收支的方向（`expense.kind`：expense／income）。少了它，賣掉東西的收入會被存成消費 |
| 14 | 遷移匯入的 version 樂觀鎖、iOS 登入碼與 PKCE；遠端行情、銀行快照、信用卡明細、集保對帳、幣安與成交同步 |
| 15 | 對外 bot API（`api_token`／`bot_action`／`bot_record` 表、獨立的 `bot_app`）。桌面版用不到，`REQUIRED_CLOUD_SCHEMA` 不跟 |
| 16 | 英股：持股 `market=UK`（倫敦 USD 交易線）歸海外股 `usStock`、以 USD 計價。美股、英股的成本含買進手續費、賣出試算扣費（英股 0.15%；美股個股 0.08%、ETF 每筆 3 美元、證管會徵費；共用 `portfolio.py`／`fees.py`），ETF 靠 agent 推的報價 `instrumentType` 判斷；`POST /api/holdings/preview`；bot 的市場選項多 `UK` |
| 17 | 對外 bot API 擴充：批次記帳、現金流總結、淨值歷史走勢、待領股息、近期應繳總覽、流水帳日期篩選、唯讀成交與 AI 健檢報告 |
| 18 | 遷移匯入補齊已領股息（`dividends`）與換匯轉帳（`fxTransfers`）；還款與換匯試算支援 `excludeId` 反轉編輯筆 |
| 19 | 拆股／反向分割：`POST /api/stocks/{id}/split`（`ratioFrom`→`ratioTo`，共用 `portfolio.split_stock`）。舊雲端回 404／405 而不是靜默丟資料，`REQUIRED_CLOUD_SCHEMA` 不跟 |
| 20 | 使用者個人資料（`user_profile` 表：顯示名稱＋頭像 data URL，不沿用每次 Google 登入都會被蓋掉的 `User.name`／`picture`）：`GET`／`PUT /api/profile`、agent pull 與遷移匯入的 `profile`。舊雲端時桌面版改存本機、pull 缺鍵保留本機，不掉資料，`REQUIRED_CLOUD_SCHEMA` 不跟 |
"""

from __future__ import annotations

SCHEMA_VERSION = 20
