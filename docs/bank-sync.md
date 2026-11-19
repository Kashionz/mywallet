# 銀行與集保同步 — 架構與維護指南

本文件說明「現金餘額（銀行／交割戶）」、「信用卡本期應繳」與「集保 e 存摺庫存對帳」的同步機制、安全邊界及各家來源的協定細節。

同步設計的核心原則與本專案其他部分一致：**只讀不寫、機密不離開本機、同步只動屬於該來源的綁定列、外部查詢失敗必須報錯而非寫入 0**。

> **致謝與架構差異**：協定與解析參考自 [TedLin1993/all-set-tw](https://github.com/TedLin1993/all-set-tw)（MIT），但**完全不採用其雲端架構**（本專案不將憑證放雲端、不自動重試登入、不強制踢除手機已登入工作階段、不自動將裝置加入銀行信任清單）。詳見第 7 節。

---

## 一、架構與分層

```text
                 ┌─────────────────────── 本機後端（127.0.0.1:8756）────────────────────────┐
                 │                                                                          │
  資金 › 帳戶     │  routers/cashsync.py                                                     │
  「同步帳戶」 ──▶│    GET  /api/cash-sync/{source}/plan     只讀比對                         │
                 │    POST /api/cash-sync/{source}/query    需要密碼的來源：登入一次、抓快照   │
                 │    POST /api/cash-sync/{source}/apply    寫入（現金 + 卡片負債）            │
                 │         │                                                                │
                 │         ▼                                                                │
                 │  runtime.cash_source_accounts(source) / card_source_cards(source)         │
                 │         │                                                                │
                 │    ┌────┴─────┬──────────┬──────────┬──────────┐                         │
                 │  sinopac/   tdcc       esun       cathay                                 │
                 │  fubon      tdcc.py    esun.py    cathay.py                              │
                 │  交割戶      tdcc_      esun_      cathay_      ← 瀏覽器／協定層            │
                 │  API        client     portal     portal                                 │
                 │             tdcc_      esun_      cathay_      ← 解析層（純函式）          │
                 │             logic      logic      logic                                  │
                 │                                                                          │
                 │  cash_sync_logic.py / card_sync_logic.py   ← 比對與套用（純函式）          │
                 │  source_links.py                           ← 綁定 sidecar（本機 JSON）    │
                 │  secret_store.py                           ← DPAPI (Win) / 鑰匙圈 (Mac)  │
                 └──────────────────────────────────────────────────────────────────────────┘
                                          │ 寫入
                          enabled=false   │            enabled=true
                     portfolio.mutate() ◀─┴─▶ POST /api/portfolio/apply（現金，整包）
                                                PUT/POST /api/liabilities（卡片，逐筆）
```

每家外部來源皆分為三層，**依賴單向**，且均**不進入雲端容器**（不在 `cloud/Dockerfile` 的 `COPY` 清單內）：

| 層級 | 檔案命名 | 允許 import 範圍 | 測試方式 |
|---|---|---|---|
| **協定／瀏覽器層** | `*_client.py` / `*_portal.py` | 標準庫、`cryptography`（guarded）、`bank_browser` | Fake transport ＋ golden vector／假頁面 |
| **解析層（純函式）** | `*_logic.py` | 標準庫 | 合成 payload，斷言輸出不含完整銀行帳號 |
| **I/O 協調層** | `tdcc.py` / `esun.py` / `cathay.py` | 上述兩層、`secret_store`、`portfolio.resolve_data_dir` | Patch transport 與 secret store |

---

## 二、同步流程與五條不變條件

同步流程與券商庫存同步（`sync.py`）一致，分為 **plan（只讀比對）→ 使用者勾選 → apply（寫入）**。

### 2.1 五條不變條件

1. **只動綁定到該來源的列**：未綁定的 `cash`／`liability` 一個位元組都不碰。寫入前由 `only_targets_changed()` 再次比對 before／after，若動到其他列則整筆中止。
2. **沒有刪除路徑**：來源查不到的帳戶（`source-missing`）只能解除綁定，餘額**絕不歸零**。
3. **ID 永遠不換**：`cash.id` 被交易、換匯、股息與還款紀錄以 `cashId` 引用；新列的 ID 由後端事先產生並保留。
4. **金額由後端決定，不信任前端**：`apply` 請求只傳遞意圖（勾選哪些 key、綁到哪一列、是否新增）；永豐／富邦在 `apply` 當下重查；玉山／國泰使用 `query` 時取得的後端 10 分鐘記憶體快照；集保使用登入當下（或上一次 token 查詢）抓回的 10 分鐘快照，過期才用 token 重查。
5. **T+2 在途流水保護（`recentLedger`）**：交易、換匯、股息、還款是以增減量修改 `cash.amount`，而銀行回傳的是絕對餘額。若近 3 天內該帳戶有流水帳變動（例如剛記了一筆 T+2 交割的股票買進，銀行尚未扣款），`plan` 會標記 `recentLedger` 並**排除於預設勾選（`recommended`）之外**，避免套用後覆蓋待交割金額。

### 2.2 Plan 狀態碼

- **現金列**：`update`（金額不同）、`same`、`unbound`（來源帳戶尚未對應）、`ignored`、`link-missing`（綁定的本地列已刪除）、`source-missing`（來源本次未回報）、`currency-mismatch`、`no-rate`（缺少該外幣匯率，直接在 plan 擋下，避免當成 1:1 台幣計算）。
- **卡片負債列**：同上（無 `no-rate`）。

### 2.3 需要密碼的直連銀行流程（玉山、國泰）

直連網銀不保存密碼、也沒有長效 session：

1. `POST /api/cash-sync/{source}/query`：後端啟動本機 Edge（headless）登入一次，將活存、信用卡應繳與刷卡明細存為 **10 分鐘記憶體快照**後立即登出。密碼僅存活於此請求記憶體中。
2. 後續的 `GET plan` 與 `POST apply` 均讀取該記憶體快照，**不重複登入**；快照過期則回傳 `*_NEEDS_QUERY`。
3. 若網銀詢問「另一處已登入／新裝置，是否繼續？」，後端回傳 `*_CONFIRM_REQUIRED`，**絕不自動代按確認**（避免將使用者手機 App 踢下線）。唯有使用者在 UI 點擊「確認並繼續」並帶 `confirm=true` 時才繼續。
4. 需要使用者介入的狀態（`bank_common.needs_user()`）在 `query`／`plan` 回傳 `200` + `ok: false` + `errorCode`，在 `apply` 回傳 `428 Precondition Required`（不與樂觀鎖的 `409 Conflict` 混用）。

### 2.4 雲端模式（`cloud.enabled = true`）下的寫入保護

- **現金**：呼叫雲端 `POST /api/portfolio/apply`（整包替換 cash 陣列，帶完整 `cash` 與原樣 `stocks`，單次遞增 `version`）。
- **信用卡負債**：逐筆呼叫 `PUT/POST /api/liabilities/{id}`，每筆成功後刷新本地快取與 `version`。
- **新綁定的孤兒防護**：新綁定先以 `pending` 寫入本機 `source_links.json`；若雲端回 `400/404/409`（確定未寫入）則回滾；若遇 **`502` 或網路逾時則標記為 `unknown` 且不回滾**（因為雲端可能已寫入成功，回滾會導致下次重複新增同一列），待下次 pull 確認該列存在後自動轉為 `active`。

---

## 三、本機儲存與 Sidecar 設計

所有綁定與狀態檔皆存於本機 `MYWALLET_DATA_DIR`，**不上雲、不進版控**：

| 檔案名稱 | 內容與用途 |
|---|---|
| `source_links.json` | `cash` 與 `liabilities` 綁定表（`rowId → {source, key, label, state, lastSyncedAt, lastAppliedAmount}`）、`ignored` 清單、`brokerMap`（集保券商代號對應）、HMAC `salt`。 |
| `cash_sync_log.jsonl` | 每次套用的 before／after 稽核紀錄（append-only，超過 2000 行自動壓縮保留最新 1500 行）。 |
| `tdcc_state.json` / `esun_state.json` / `cathay_state.json` | 連線狀態、最後時間、錯誤碼、OTP 失敗計數與冷卻到期時間（不含個資）。 |
| `card_transactions.json` | 玉山／國泰抓回的刷卡明細本機快取與已匯入收支的紀錄 ID（`imported`）。 |
| `secrets/*.dpapi` (Win) ／ 鑰匙圈 (Mac) | 集保（身分證字號、`deviceId`、`tokenId`）、玉山與國泰（身分證字號、使用者代號）。**絕不儲存任何銀行或集保密碼**。 |

- **為什麼綁定關係放在 `source_links.json`（Sidecar）而不放進 `cash` 欄位？**
  `cash` 的結構橫跨本機與雲端十幾個正規化與資料表模組，若直接加欄位，只要任一處漏改，每 30 秒一次的雲端快取同步就會把綁定洗掉。採用本機 Sidecar 可完全隔離。刪除現金或負債時，`routers/cash.py` 與 `routers/debt.py` 會一併呼叫 `source_links.unlink()`。
- **帳號去識別化 Key**：來源帳戶的 key 不含完整帳號，格式為 `tdcc:{bankId}:{末四碼}:{幣別}:{hmac4}`、`esun:{末四碼}:{幣別}:{hmac4}`、`sinopac:settlement:TWD`、`fubon:settlement:TWD`。

---

## 四、各來源協定細節與維護注意事項

### 4.1 集保 e 存摺（`tdcc_client.py` / `tdcc_logic.py` / `tdcc.py`）

- **取得資料**：所有券商的集保庫存股數（`TR001`，供唯讀對帳）、所有綁定為證券交割戶的銀行餘額（`TSP006`，含多家銀行與外幣）。
- **協定與版本號（`APP_INFO`）**：
  - 使用逆向自 Android App 的 JSON REST API（`epassbooksys.tdcc.com.tw/MPSBKV2/rest/`），以 `AES-256-CBC` 混淆 `userID`／`loginCode`／`otp`（預期值由 `backend/fixtures/tdcc_golden.json` 測試鎖定）。
  - **重要踩坑紀錄（D9993 / D9998）**：集保 App 強制檢查 `APP_INFO` 版本（目前已更新至 `3.3.8`）。當集保強制升版時，舊版連線會回傳 `D9993` 或 `D9998`；系統已將這兩個代碼列為 session 過期碼（清除舊 token、標記 `needs_action`，請使用者重新連線，**絕不自動重登**）。
- **登入與快照（為什麼不只靠 token）**：
  - 集保的 token 閒置一下就被登出（`T8000`「閒置時間過久或您已於其它裝置登入」），存著的 token 下次多半已經失效。所以 `connect()`／OTP 驗證成功的**當下**就把 `TSP006` 與 `TR001` 一起抓回來，放在記憶體 10 分鐘（`bank_common.SNAPSHOT_TTL`）；同一次的比對、套用、對帳都用這份快照。預抓失敗不影響登入結果。
  - 快照過期才用存著的 token 查；token 失效回 `TDCC_NEEDS_VERIFICATION`，前端在**當下的視窗**（同步帳戶、集保對帳、設定頁共用 `TdccLoginPanel`）就地請使用者輸入密碼，不必跳到設定頁。
  - 身分證字號與 `deviceId` 存在 `secret_store`，重新登入只要密碼（`connect(user_id="")` 沿用存著的身分）；同一個 `deviceId` 通常不必再收 OTP。**密碼仍然不記住、背景路徑仍然絕不登入或寄 OTP。**
- **錯誤分類**：`HTTP 5xx`／`429`、網路逾時（`TdccError.is_transient`）是集保忙碌或維護，**狀態不變、token 不清**，只記錯誤；回應形狀不符（`BAD_JSON`／`BAD_SHAPE`、解析失敗）才標 `broken`，並在 `BROKEN_COOLDOWN`（6 小時）後自動解除、再試一次。
- **OTP 節流與防鎖定**：
  - 帳密錯誤最多只送一次 `AU001`（`max_login_attempts = 1`）。
  - 寄送 OTP 僅限使用者按鈕觸發（60 秒最多 1 次、15 分鐘最多 3 次）。
  - **OTP 驗證最多容許 3 次失敗**：達到上限立即作廢 challenge，並強制**冷卻 15 分鐘**（期間禁止驗證、重寄或重新登入，計數持久化於 `tdcc_state.json`，重啟後端不會重置）。
- **集保庫存對帳（`GET /api/tdcc/reconcile`，唯讀）**：
  - 比對集保各券商股數與本地 `lot.broker` 股數，回傳 `match` / `diff` / `tdcc-only` / `local-only` / `untagged` / `unmapped-broker`。
  - **為什麼不提供一鍵套用？** 集保無買入成本價、僅反映 T+2 交割後股數，且不含融資／借券部位，直接覆寫會破壞 `lot.cost` 成本基礎。近 3 天有交易的代號會自動標註「可能在途」。

### 4.2 玉山銀行（`esun_portal.py` / `esun_logic.py` / `esun.py`）

- **協定與瀏覽器自動化**：
  - 玉山舊版行動網銀已於 2026-09 關閉，現行新版網銀（`/esb/`）為 Angular SPA，每次請求需帶動態計算的 `uniqueKey` 與 `txnFlowToken`。因此採用 **Playwright 驅動本機 Microsoft Edge**（`channel="msedge"`，於單一專屬執行緒 `bank_browser.WORKER` 執行）。
  - 進入登入頁後先檢查 `#id`、`userName`、`pxssword` 與登入鈕是否存在；**若任一元素缺失立即報 `SITE_CHANGED` 並中止，不輸入任何字元**。
  - 登入回應 `9005`（別處已登入）時回傳 `ESUN_CONFIRM_REQUIRED`，瀏覽器保留 90 秒等待使用者決定。
- **存款、信用卡與刷卡明細**：
  - 查完 `ctw01002`（台外幣存款）與 `ccmB1001`（卡片總覽）後，自動開啟信用卡網銀（`iesc`）分頁取得 `creditBill/getSummaryResult`（本期帳單）、近一年已入帳明細（`creditLastYear/getFilterResult`）與未入帳即時消費（`realTime/getDetailResult`）。
  - **未入帳去重邏輯**：即時消費常以支付通道命名（如 `LINEPAY*…`），入帳後才改為特店名稱；因此去重比對採用「**同日、同金額一對一比對，不比對店名**」。
  - **部分繳款口徑限制**：新版玉山帳單摘要僅提供「本期是否已繳清」旗標而無「已繳金額」。若已繳清則應繳為 `0`；若未繳清則回報整期帳單金額並標記 `remainingDueEstimated: true`，於 UI 提示使用者。

### 4.3 國泰世華銀行（`cathay_portal.py` / `cathay_logic.py` / `cathay.py`）

- **協定與瀏覽器自動化**：
  - 與玉山共用 `bank_browser`（本機 Edge），於 `/MyBank/` 登入頁填入身分證、用戶代號與密碼後呼叫頁面原生的 `NormalDataCheck()` 執行 RSA 加密登入。
  - 若出現「未完成正常的登出程序」，**絕不自動重送帳密**（避免鎖帳），而是提示使用者稍後再試。
  - **「頁面跟預期不同」分兩種**（玉山同一套規則，見 `bank_common.StateFile.latched`）：
    - 登入頁（`STEP_LOGIN_PAGE`）：欄位不對就中止、一個字都不輸入，但**不暫停**；下次查詢開頁時再檢查一次，欄位恢復就自動解除。登入頁載入逾時（`TIMEOUT`）、維護公告（`MAINTENANCE`）是暫時的，從來不算改版。登入頁的 `goto` 只等 `domcontentloaded`，`networkidle` 最多多等 10 秒（國泰首頁掛著長連線，常等不到）。
    - 驗證碼那兩步（`寄驗證碼`、`驗證碼`）：頁面不對**不暫停**（每次都是使用者自己按的，重試只是再登入一次、再寄一封），改把頁面結構（標籤、id、class、可見與否、數字與 Email 遮掉的短字，**不含任何輸入值**）記到 `cathay_state.json` 的 `diag`，好照著修。
    - 讀資料那幾步（存款、信用卡解析）才暫停 `BROKEN_COOLDOWN`（6 小時），之後自動再試一次；暫停訊息附上當初是哪一步、哪個欄位不對。`forget()` 與任何一次成功都會解除。
    - 寄驗證碼：按下「寄到 Email／簡訊」之後**不再報錯關瀏覽器**（那封信多半已寄出）。等輸入欄用「任一個符合的元素可見」判斷，不用 `wait_for_selector`：Playwright 只看第一個符合的元素，國泰的簡訊／Email 兩組輸入欄同在頁面上、排前面的那組是隱藏的，舊寫法一定逾時（上游用 Puppeteer，只要求元素存在，所以沒事）。
    - 送出驗證碼：只挑「真的看得到、可以輸入」的欄位（`checkVisibility`＋非唯讀／停用），先在剛按下的寄送鈕附近找；送出鈕從輸入欄往外找，排除「寄送／重新寄送」那顆。舊寫法只看尺寸，會挑到 `visibility:hidden` 的簡訊欄位，`fill` 等 30 秒逾時。
    - 驗證碼的「前四碼英文」只顯示在國泰網銀畫面上（給人核對信裡那組是不是同一封），背景瀏覽器的畫面使用者看不到：寄出後由 `_OTP_PREFIX` 讀出來，經 `errorExtra.otpPrefix` 交給 UI 唯讀顯示。使用者只輸入 6 位數字；貼上的整組代碼前四碼跟畫面不同時，UI 擋下並說明可能是舊的那封。讀不到前四碼就不顯示那一欄。
    - Playwright 自己丟出的例外一律轉成 `BROWSER` 錯誤（只留第一行、遮過身分證字號），不會再以「後端發生未預期的錯誤」冒出去。
    - 2026-11：舊版把「登入頁 networkidle 逾時」當成 `SITE_CHANGED`，一次暫時性的慢就永久鎖死（只能等改版號）。`PROTOCOL_REV` 已 +1，舊的誤判會自動解除。
- **OTP 與信任裝置**：
  - 新裝置需經三階段驗證（選擇 Email／簡訊 → 寄送 → 輸入驗證碼）。同樣受 **OTP 3 次失敗即關閉瀏覽器並冷卻 15 分鐘** 的保護（持久化於 `cathay_state.json`）。
  - **信任裝置由使用者決定**：唯有使用者在 UI 明確勾選「加入國泰信任裝置」，程式才會勾選並命名為 `mywallet 資產配置` 並保存 `CUB.eBank.DeviceId`（上游專案為強制自動加入）。
- **取得資料**：台幣活存餘額、信用卡本期應繳，以及 `C_BILL_Q_HistoryBillList`／`C_BILL_Q_RecentBillDetail` 已出帳刷卡明細。

### 4.4 永豐與富邦交割戶

- **永豐交割戶**（`sinopac:settlement:TWD`）：直接透過已登入的 Shioaji `account_balance()` 查詢台幣交割戶餘額。
- **富邦交割戶**（`fubon:settlement:TWD`）：透過富邦新一代 API `bank_remain` 查詢台幣交割戶餘額（交割銀行須為台北富邦或 LINE Bank）。
- **重複綁定提醒**：集保 e 存摺（`TSP006`）也會列出永豐與富邦的交割戶，若兩邊同時綁定，系統會在 `plan` 標示 `possible-duplicate` 提醒使用者勿重複綁到不同現金列。

### 4.5 中信銀行（已於 2026-09 移除）

- **移除原因與教訓**：中信對部分帳號在**帳密驗證通過之後**才回傳 `SVC 0131 / 0133`「此功能有重要調整，請至商店更新」，且 App 具憑證釘選（Certificate Pinning）無法自行攔截新版參數。由於該檢查發生在驗密之後，無法用假帳號探測，**切勿拿真實使用者帳號盲目修改版本號重試**。相關歷史程式碼已封存於 Git 歷史中。

---

## 五、信用卡同步至「負債」的口徑規則

- `Liability.balance`（`kind="card"`）寫入的是**本期剩餘應繳金額**。當銀行回報本期已繳清時，`balance` 更新為 `0`，頂部的「待繳」提示即自動消失。
- 信用卡同步**只更新 `balance`**（若原 `dueDay == 0` 未設定，才會順便帶入繳款截止日）；利率、每月還款額、扣款帳戶（`cashId`）與備註一律不改動，也**不會自動產生還款紀錄或扣除銀行現金**。
- **操作順序提醒**：若你打算手動按「記一筆還款」來扣減銀行現金並留存還款流水，請在**執行信用卡同步之前**先記還款；若先跑同步把卡片應繳餘額刷成 `0`，後續補記還款時會因「減本金超過負債餘額」而被系統擋下。

---

## 六、與上游 `all-set-tw` 的關鍵安全差異

維護或移植新銀行 connector 時，請嚴格遵守以下與上游不同的安全邊界：

| 上游 `all-set-tw` 做法 | MyWallet 做法 | 為什麼這樣改 |
|---|---|---|
| 將完整銀行帳號放進 `sourceId` 與原始紀錄 | Key 僅留「末四碼＋HMAC」，完整帳號絕不離開 `*_logic.py` | 避免完整帳號進入 JSON 快取或雲端資料庫 |
| 餘額一律 `Math.trunc` 取整數 | 保留小數（Decimal / float） | 外幣帳戶（如 USD 12.34）取整會失真 |
| 背景排程自動 OCR 圖形驗證碼並重試登入最多 3 次 | **無背景登入，失敗 1 次即停** | 避免重試觸發銀行風控鎖定帳號 |
| 遇到重複登入提示時自動帶 `forceLogin: true` 或代點確認 | 回傳 `*_CONFIRM_REQUIRED` 由使用者決定 | 自動確認會將使用者手機上的官方網銀 App 踢下線 |
| 國泰 OTP 後強制自動加入信任裝置 | 使用者勾選才加入 | 不擅自變更使用者網銀的安全設定 |
| 存款或應繳讀取失敗時以 `\|\| 0` 退回 0 | 拋出 `CashSourceError` / `ProtocolError` | 錯誤頁當成 0 寫入會導致淨資產憑空暴跌 |
