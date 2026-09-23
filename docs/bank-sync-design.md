# 銀行與集保同步 — 設計文件

狀態：**Phase 1–3、5a、5b 已實作並通過離線測試；尚未對真實銀行／集保跑過；Phase 4（遠端觸發）未做**　　日期：2026/09/23

目的是把「現金餘額」和「信用卡本期應繳」從人工抄寫改成從來源帶進來，同時守住這個 App 既有的規則：只讀不寫、機密不離開這台機器、同步只動屬於該來源的列。

參考專案：[TedLin1993/all-set-tw](https://github.com/TedLin1993/all-set-tw)（MIT）。它把台灣 11 個資料來源（銀行、信用卡、集保、發票）做成 Cloudflare Workers 上的 connector。這裡**移植的是協定與解析**，不是架構 —— 它的憑證放雲端 D1、用 Cloudflare 瀏覽器登入、排程時會自動辨識驗證碼；這三件事都跟 mywallet 的前提相反，所以沒有照抄。第九節列了刻意不抄的東西。

---

## 一、目標與非目標

### 目標

1. 資金 › 帳戶的現金列，可以綁到一個外部來源帳戶，按「更新餘額」把餘額帶進來。
2. 資金 › 負債的信用卡列，可以綁到銀行的信用卡帳單，帶入本期剩餘應繳。
3. 用集保 e 存摺一次拿到所有券商的庫存股數，對照沒有 API 的券商（國泰、凱基…）手動維護的批次有沒有漏記。

### 非目標

- **不下單、不轉帳、不繳費。** 所有 connector 的端點白名單裡沒有任何寫入路徑，測試會掃。
- **不匯入交易明細。** 支出流水帳刻意跟現金脫鉤（見 `docs/cashflow-ledger-design.md`），銀行明細進去會跟刷卡與繳費重複計算。集保 TSP007、TR002 與各銀行的明細端點都沒有實作。
- **不記住銀行密碼。** 使用者的決定。集保只留登入 token；中信、玉山每次查詢都輸入密碼。
- **不在背景自動登入。** 每一次登入都是使用者按鈕觸發的；排程與遠端指令佇列不會拿密碼去試（Phase 4 未做，做的話也只能沿用還有效的 token）。
- 不改 `cash` / `liability` 的欄位，不動雲端 schema（見第四節的理由）。

### 一個無法迴避的限制

> 集保、中信、玉山都是**非公開的 App／網銀介面**，改版就會壞。

上游 all-set-tw 三週內就改了 firstbank 7 次、sinopac 5 次、ctbc 4 次。這裡的對策不是「不會壞」，而是**壞的時候一定看得出來**：形狀不符就 `ProtocolError`、狀態標 `broken`、UI 講出來；絕不把錯誤頁當成餘額 0 寫進去（那會讓資產憑空少一截，而且看起來像真的）。

---

## 二、架構

```
                 ┌─────────────────────── 本機後端（127.0.0.1:8756）────────────────────────┐
                 │                                                                          │
  資金 › 帳戶     │  routers/cashsync.py                                                     │
  「更新餘額」 ──▶│    GET  /api/cash-sync/{source}/plan     只讀比對                         │
                 │    POST /api/cash-sync/{source}/query    需要密碼的來源：登入一次、抓快照   │
                 │    POST /api/cash-sync/{source}/apply    寫入（現金 + 卡片負債）            │
                 │         │                                                                │
                 │         ▼                                                                │
                 │  runtime.cash_source_accounts(source) / card_source_cards(source)         │
                 │         │                                                                │
                 │    ┌────┴─────┬──────────────┬──────────────┬──────────────┐             │
                 │  sinopac    tdcc           ctbc           esun          （富邦：之後）    │
                 │  shioaji    tdcc.py        ctbc.py        esun.py                        │
                 │  bank_      tdcc_client    ctbc_client    esun_client   ← 協定層（純）    │
                 │  balance()  tdcc_logic     ctbc_logic     esun_logic    ← 解析層（純）    │
                 │                                                                          │
                 │  cash_sync_logic.py / card_sync_logic.py   ← 比對與套用（純函式）          │
                 │  source_links.py                           ← 綁定 sidecar（本機 JSON）    │
                 │  secret_store.py                           ← DPAPI / 鑰匙圈              │
                 └──────────────────────────────────────────────────────────────────────────┘
                                          │ 寫入
                          enabled=false   │            enabled=true
                     portfolio.mutate() ◀─┴─▶ POST /api/portfolio/apply（現金，整包）
                                                PUT/POST /api/liabilities（卡片，逐筆）
```

每家來源三層，**依賴單向**：

| 層 | 檔案 | 可以 import 什麼 | 測試方式 |
|---|---|---|---|
| 協定 | `*_client.py` | 標準庫、`cryptography`（guarded） | fake transport ＋ golden vector |
| 解析 | `*_logic.py` | 標準庫 | 合成 payload，斷言輸出裡沒有完整帳號 |
| 有 I/O | `tdcc.py` / `ctbc.py` / `esun.py` | 上面兩層、`secret_store`、`portfolio.resolve_data_dir` | patch transport 與 secret store |

這幾個模組都**不進雲端容器**（不在 `cloud/Dockerfile` 的 COPY 清單），也不被 `portfolio.py` 等共用模組 import。

---

## 三、同步流程與不變條件

跟券商庫存同步（`sync.py`）同一個形狀：**plan（只讀比對）→ 使用者勾選 → apply（寫入）**。

### 3.1 五條不變條件

1. **只動綁定到該來源的列。** 沒綁定的 cash／liability 一個位元組都不碰。寫入前 `only_targets_changed()` 再比對一次 before／after，動到別的列就整個中止。這是規則 3「同步只能動該券商的批次」延伸到現金。
2. **沒有刪除路徑。** 來源查不到的帳戶（`source-missing`）只能解除綁定，餘額不歸零。
3. **id 不換。** cash id 被 liability／trade／fx／dividend／repayment 用 `cashId` 指著；換 id 這些連結全斷。新列的 id 由後端事先產生，`normalize_cash` 會原樣保留。
4. **金額由後端決定，不信任前端。** apply 的 body 只有意圖（哪些 key、綁到哪列、要不要新增）；就算帶了 amount 也不看。永豐與集保在 apply 當下重查；中信、玉山用 `query` 時抓的後端快照（見 3.3）。
5. **絕對餘額 vs 增量流水帳。** 交易、換匯、股息、還款是以增減量改 `cash.amount`，銀行給的是絕對值。剛記了一筆交割 T+2 的交易時，銀行那邊還沒反映，套用會把它蓋掉、等交割後又扣一次。所以近 3 天有流水帳連動的列標 `recentLedger`，**不進 `recommended`**，畫面上會講。

### 3.2 plan 的狀態

現金列：`update`（金額不同）、`same`、`unbound`（來源帳戶還沒對應到任何一列）、`ignored`、`link-missing`（綁定的列被刪了）、`source-missing`（來源這次沒回報）、`currency-mismatch`、`no-rate`（沒有這個幣別的匯率 —— `portfolio.compute` 對缺匯率是 `rates.get(cur, 1.0)`，原幣會直接當台幣算，所以在 plan 就擋）。卡片負債同一組少一個 `no-rate`。

`unbound` 的列使用者要選「綁到既有列」（候選只列同幣別、還沒綁別的來源的列；卡片只列 `kind=card`）或「新增一列」，也可以「忽略」。

### 3.3 需要密碼的來源（中信、玉山）

沒有可復用的 session，每次查詢都要密碼。流程：

1. `POST /api/cash-sync/{source}/query {password, userId?, account?, confirm?}` —— 後端登入一次，把活存與信用卡抓成記憶體快照（10 分鐘），登出，回 plan。密碼只活在這個請求裡，前端送出後也清掉。
2. 之後的 `GET plan` 與 `POST apply` 都用那份快照，**不登入第二次**。過期回 `*_NEEDS_QUERY`。
3. 銀行問「另一處已登入／新裝置，要繼續嗎？」時回 `*_CONFIRM_REQUIRED`，**程式不替使用者按確定**（上游會自動重送，等於把手機上的官方 App 踢掉）。使用者按「確認並繼續」後才帶 `confirm=true` 重送一次。

需要使用者處理的情況（`bank_common.needs_user()`：`*_NEEDS_QUERY` / `*_NEEDS_IDENTITY` / `*_NEEDS_VERIFICATION` / `*_CONFIRM_REQUIRED` / `*_VERIFICATION` / `NO_CRYPTO` / `NO_SECRET_STORE` / `BROKEN`）在 query／plan 回 200 + `ok:false` + `errorCode`，在 apply 回 **428**。不用 409 —— 前端把 409 一律當成樂觀鎖衝突。前端只看錯誤碼**後綴**，不看是哪家銀行，接新銀行不必改 `CashSyncModal`。

### 3.4 雲端 SoT（`enabled=true`）時的寫入

- 現金走既有的 `POST /api/portfolio/apply`。它對 cash 是**整包替換**（陣列裡沒有的列會被刪），所以一定送**完整** cash 陣列、stocks 原樣帶上、一次 apply 只 bump 一次 version。
- 卡片負債沒有整包端點：逐筆 `PUT/POST /api/liabilities/{id}`，每筆之後 `refresh_cache_after_cloud_write` 再取新 version。
- 新綁定先以 `pending` 寫進 sidecar；雲端回 409／400／404（確定沒寫入）就回滾；**502 或逾時標 `unknown`，不回滾** —— 雲端可能已經寫進去了，回滾會讓新建的列變成孤兒，下次再「新增一列」就重複計算。等下一次 pull 看到那列存在才轉 `active`。
- 雲端 schema 一個都沒動：`SCHEMA_VERSION` 仍是 9、`REQUIRED_CLOUD_SCHEMA` 仍是 3，不必 `fly deploy`。

---

## 四、資料放哪裡

| 檔案（`<data>/` = `MYWALLET_DATA_DIR`） | 內容 | 上雲？ | 進 git？ |
|---|---|---|---|
| `source_links.json` | `cash` / `liabilities` 兩張綁定表（`rowId → {source, key, label, state, lastSyncedAt, lastAppliedAmount}`）、`ignored`、`brokerMap`（集保 brokerNo → 券商代碼）、`salt` | 否（不在 `ENVELOPE_KEYS`） | 否 |
| `cash_sync_log.jsonl` | 每次套用的 before／after，append-only，超過 2000 行壓縮到 1500 | 否 | 否 |
| `tdcc_state.json` / `ctbc_state.json` / `esun_state.json` | 狀態、時間、錯誤碼、OTP 節流計數。**沒有個資** | 否 | 否 |
| `secrets/*.dpapi`（Windows）／ 鑰匙圈（macOS） | 集保：身分證字號、deviceId、tokenId；中信：身分證字號、使用者代號、deviceCode；玉山：身分證字號、使用者名稱。**沒有密碼** | 否 | 否 |

**綁定為什麼不放在 cash 列上。** cash 的欄位清單在十幾個地方逐欄寫死（`normalize_cash`、雲端 `CashAccount`、`_ADDED_COLUMNS`、`write_store.sync_cash`、`agent_store`、`snapshot.py`、`cloud_migrate`、`runtime.apply_cache_from_cloud_snapshot`…），漏改任一處，agent 每 30 秒 pull 一次就會把新欄位洗掉；`PUT /api/cash/{id}` 也是整列 normalize 替換，手動改個名稱就洗掉了。sidecar 沒有這兩個問題。代價是刪 cash／liability 時要順手 `source_links.unlink()`（`routers/cash.py`、`routers/debt.py` 已做），遠端刪掉的則在下次 plan 以 `link-missing` 呈現。

**來源帳戶的 key** 不含完整帳號：`tdcc:{bankId}:{末四碼}:{幣別}:{hmac4}`、`ctbc:{末四碼}:TWD:{hmac4}`、`esun:{末四碼}:{幣別}:{hmac4}`、`ctbc:card:{幣別}`、`esun:card:TWD`、`sinopac:settlement:TWD`。HMAC 用 `source_links.json` 裡的 salt，只是為了區分同末四碼的帳戶；salt 放一般資料檔而不是 DPAPI，重灌後綁定不會跟著失效。

`snapshot()` 多兩個鍵 `cashLinks` / `liabilityLinks`（`rowId → {source, label, state, lastSyncedAt}`），不上雲；前端以 `cashLinks !== undefined` 判斷要不要顯示「更新餘額」入口（雲端 snapshot 沒有它，遠端瀏覽器就看不到入口）。

---

## 五、集保 e 存摺（`tdcc_client.py` / `tdcc_logic.py` / `tdcc.py` / `routers/epassbook.py`）

一次登入拿到：所有券商的集保庫存股數（TR001）、所有綁成證券交割戶的銀行帳戶餘額（TSP006，多家、含外幣）。對這位使用者而言，這一個來源就涵蓋國泰證券的交割戶（國泰沒有 API）、永豐 807 交割戶（跟 shioaji 拿到的是同一個帳戶，plan 會標 `possible-duplicate` 提示）、以及未來的富邦交割戶。

### 協定

逆向的 Android App JSON REST API（`epassbooksys.tdcc.com.tw/MPSBKV2/rest/`）。加密只是混淆、沒有伺服器發的秘密：只有 userID／loginCode／otp 用 AES-256-CBC，金鑰由 `base64(ts + appInfo + devType)` 前後交錯取 32 字元，IV 是 ASCII `"0"×16`；header 帶 `sequence = base64(ts)`、`signature = base64(sha256(requestBody JSON))`。`backend/fixtures/tdcc_golden.json` 是用上游 TS 函式在 Node 產的預期值，Python 版逐位元組對上。

端點白名單：CM001（初始 token）、AU001（登入）、AU013／AU014（寄 Email／簡訊 OTP）、AU015（驗證）、TR001、tsp/TSP006。**沒有** TSP007（交割明細）、TR002（集保異動）、TR087（走勢 —— 它的 richUrl query 本身就是憑證）。

### OTP 狀態機

```
unconfigured ─connect→ awaiting_otp(email) ─otp→ [isMobileValid=N] awaiting_otp(sms) ─otp→ healthy
             └──────────────────────────────────────────────────────────────────────────→ healthy（已受信任的裝置）
healthy ─token 死（D0006/D0007/A0001/A0002/T8000）→ needs_action ─connect→ …
任何一步回應形狀不符 → broken（直到 tdcc_client.PROTOCOL_REV +1）
```

- `connect(userId, password)`：CM001 → AU001。密碼用完就丟。需要驗證（`isDiffDevice=Y`／`isEmailValid=N`／C9999／D0005）就寄 Email OTP，client 物件留在記憶體 5 分鐘等使用者輸入。
- **帳密錯只送一次 AU001**（`max_login_attempts = 1`）。
- **寄 OTP 只在使用者按鈕的請求裡**（client 層強制 `user_triggered=True`），60 秒 1 次、15 分鐘 3 次，計數落在 `tdcc_state.json`，重載後端不會歸零。
- `deviceId` 在**第一個請求之前**就寫進 secret store，同一個身分證沿用。上游是成功後才存，OTP 前後可能是兩台不同的「裝置」。
- 背景路徑（`cash_source_accounts('tdcc')`）只沿用 token：絕不登入、絕不寄 OTP；token 死了回 `TDCC_NEEDS_VERIFICATION` 請使用者回設定頁。

### 庫存對帳（Phase 3，只讀）

`GET /api/tdcc/reconcile`：TR001 各券商股數 vs 本地標記該券商的 lot，六種狀態（`match` / `diff` / `tdcc-only` / `local-only` / `untagged` / `unmapped-broker`）。**沒有套用端點**：集保沒有成本價、反映的是 T+2 交割後的數量、融資借券不一定在內，硬套會破壞 `lot.cost` 的定義（交易不變條件 1）與規則 3 對無 API 券商的保護。近 3 天有交易的代號只註記「可能在途」，不判錯。

集保用自己的券商代號（例如 `9A92`），第一次要由使用者確認對應到哪家券商（後端用名稱猜一個建議，按「儲存對應」才生效），存在 `source_links.json` 的 `brokerMap`。

---

## 六、中信（`ctbc_client.py` / `ctbc_logic.py` / `ctbc.py`）

行動銀行的 MobileFirst App API（`eb.ctbcbank.com/IMP`）。流程：`/oauth/token`（client_credentials，client secret 出自公開 Android 套件）→ `/main/init`（裝置指紋）→ handshake → `/twrbm-general/ot001/010` 登入 → 資源查詢 → 登出。每個資源請求 POST 同一個 endpoint，envelope 的 `resource` 指定要哪支，header 帶 `checksum = sha256hex(body)`、Bearer、滾動的 `x-auth-token`。

使用者代號與密碼用 App 的 `makeEncryptPINClear`（XOR → PBKDF2-SHA1 一輪 → AES-256-CBC IV 全零 → RSA PKCS#1 v1.5 包 AES key，公鑰寫死在程式裡）；`test_ctbc_client.py` 用 node-forge 以固定亂數產的 golden vector 釘住。身分證字號明文放在 `custId`（App 本來就這樣）。

資源白名單：登入／登出、`/twrbm-deposit/qu001/010`（活存總覽，只有台幣）、`/twrbm-card/qu002/010`（信用卡帳單）。

跟上游的兩個差異：**重複登入／裝置確認不自動按**（見 3.3）；**deviceCode 持久化**（同一身分沿用），不是每次隨機 —— 每次像新裝置會反覆觸發確認。裝置綁定／OTP（`0526`、`2802`、`2911`、`4002`、`4050`、`9015`、`9030` 或 `needBindDevice`）這裡做不到，回 `CTBC_VERIFICATION` 請使用者到官方 App。

---

## 七、玉山（`esun_client.py` / `esun_logic.py` / `esun.py`）

行動網銀（`ebank.esunbank.com.tw` 行動版）。上游正式路徑是用瀏覽器登入、之後帶 cookie 打網銀內部的 `*.json`；但它也留了一條**沒被啟用、沒在正式環境驗證過**的純 HTTP 登入（`EsunHttpClient.login()`）。這裡走的就是那條，所以不需要 Playwright；`status` 標 `experimental: true`，UI 有講。

登入：GET `indexMobile.jsp` → POST `fco08/fco08001/home/initData.json`（`txn`）→ GET `sys/loadAesData.do`（AES key／iv／factory）→ GET `sys/loadE2EData.do`（RSA 公鑰 PEM、timefactor）→ POST `FCO08001_LoginCheck.do`，body 是 `{custid, name: base64(AES-CBC(使用者名稱))__factory, pxsswd: "{長度},{base64(RSA(密碼+timefactor))}", …}`。`rsStatus.code` 9017 = 別處已登入 → `ESUN_CONFIRM_REQUIRED`，使用者確認後才帶 `duplicateLogin:"Y"` 重送。每個回應的 `txnduptoken` header 要帶回下一個請求。

路徑白名單：登入那幾支、`fms01029` 存款總覽（`twDetails` 台幣 ＋ `frDetails` 外幣，一個帳號多個幣別各一列）、`fcm01003` 卡片清單、`fcm01010` 信用卡總覽。

**如果實機登不進去**，備案是 Playwright 用系統的 Edge／Chrome channel 只做登入頁那一步，拿到 cookie 後其餘照舊走 HTTP。

---

## 八、信用卡 → 負債的口徑

`Liability.balance`（`kind=card`）寫的是**本期剩餘應繳**：中信 `currPmtAmt`，沒有就 `max(0, billAmt − pmtAmt + adjust)`；玉山 `bills[0].tamt − payam`。這正是 mywallet 對卡片 `balance` 的語意（`LiabilityModal` 標「本期應繳」），而且 `liability_logic.due_status` 的 `pending = not paid and balance > 0`，銀行回報已繳清時待繳提示自然消失。

上游各家口徑不一（玉山用 `trsam − useam` 總已用額度、含未出帳；台新用應繳減已繳；華南用應繳加未出帳），前端再一律 `Math.abs` 加總。這裡不混：總已用額度只放在 `outstanding` 供顯示。

只在 `dueDay == 0`（使用者沒設）時才從繳款截止日帶入；rate／monthlyPayment／termMonths／cashId／dueAckDate／note 一律不碰。**不產生還款紀錄、不寫 dueAckDate**（「待繳不自動扣款」）。一個已知的互動：同步把 balance 寫成 0 之後，使用者再補記那筆還款，會被「減本金超過負債餘額」擋下 —— 這是刻意的，還款要在同步之前記，或者不記。

---

## 九、從 all-set-tw 學到、但刻意不抄的

| 上游做法 | 這裡 | 理由 |
|---|---|---|
| 完整帳號放進 sourceId 與 raw（`bank:esun:<帳號>`、`settlement:<bankId>:<帳號>`） | key 只有末四碼＋HMAC；完整帳號只存在 `*_logic.py` 的一個函式裡 | 違反它自己的文件；mywallet 的 JSON 會被推上雲 |
| 餘額一律 `Math.trunc`、`Math.max(0)` | 保留小數 | USD 12.34 變 12 |
| 集保交易識別碼用 STAN，事後才發現會變，寫了三支 migration 收拾 | 不做交易明細 | 非目標 |
| 排程時圖形驗證碼類銀行自動 OCR 登入最多 3 次 | 沒有背景登入 | 類比規則 4：拿密碼去試會鎖帳號 |
| 王道 `forceLogin:true`、玉山自動點「確定登入」、中信自動帶時間戳重送 | 使用者確認才重送 | 那是把使用者手機上的 App 踢掉 |
| 中信每次隨機 deviceCode；集保 deviceId 成功後才存 | 第一個請求前就落地、同一身分沿用 | 每次都是新裝置就每次都要驗證 |
| 憑證加密的金鑰與密文放同一個 Cloudflare 帳號 | DPAPI／鑰匙圈；密碼根本不存 | 單機上把 key 和密文放同一個資料夾沒有意義 |
| 淨值走勢圖不扣卡債；缺匯率資產端算 0、收支端算 1 | plan 階段 `no-rate` 直接擋；history 本來就有 `liabilities` / `netWorth` | 口徑一致 |
| durable run、Queue、lease、D1 staging | 記憶體組好、一次 `portfolio.mutate()` 或一次 `cloud_write` | 那是 Workers 單次執行上限的產物 |

---

## 十、還沒做的

- **實機驗證。** 集保、中信、玉山都只在 fake transport 上跑過；真實回應的欄位（尤其 TR001 的位置陣列、玉山的登入）要等使用者第一次真的連才知道。第一次跑就是 go/no-go。
- **Phase 4：遠端觸發。** 雲端 `job_store` 加 `cash.plan` / `cash.apply`（自己一份來源白名單，不借用 `API_PROVIDERS`；payload 只有 `{source, keys}`，不能綁定、新增、解除）、雲端加窄寫入端點 `POST /api/cash/balances`（只改 amount、不帶 stocks、不能刪）、`SCHEMA_VERSION` 升 10（純功能，不列入 REQUIRED）、`capabilities.remoteCashSync`。要 `fly deploy`。而且既然不記密碼，遠端只有永豐證券和集保（token 還有效時）做得到；中信、玉山遠端本來就不行。job 執行期間沒有心跳，HTTP 逾時加總要壓在 45 秒內。
- **富邦銀行戶頭與交割戶。** 交割戶集保 TSP006 會涵蓋；一般戶頭 all-set-tw 沒有富邦 connector，要自己逆向或等上游。
- **玉山的 Playwright 備案**（見第七節）。
- **本機 API 上鎖**（Phase 0）在另一個分支 `claude/nice-hofstadter-d59062` 做了，要合併進來。合併會在 `CLAUDE.md`、`ci.yml`、`backend/runtime.py`、`backend/tools/verify_endpoints.py`、`src/api.ts`、`src/types.ts` 衝突，都是各自新增的段落。

---

## 十一、檔案清單

```
backend/
  bank_common.py            BankUserError、needs_user()、狀態檔、10 分鐘快照
  secret_store.py           DPAPI / 鑰匙圈 / 測試用記憶體後端
  source_links.py           綁定 sidecar、稽核 log、brokerMap
  cash_sync_logic.py        現金 plan / apply（純）
  card_sync_logic.py        卡片負債 plan / apply（純）
  tdcc_client.py  tdcc_logic.py  tdcc.py        集保
  ctbc_client.py  ctbc_logic.py  ctbc.py        中信
  esun_client.py  esun_logic.py  esun.py        玉山
  routers/cashsync.py       /api/cash-sync/*、/api/card-sync/*
  routers/epassbook.py      /api/tdcc/*（連線、OTP、狀態、對帳、券商對應）
  fixtures/tdcc_golden.json 上游 TS 產的加密預期值
  test_cash_sync_logic.py test_source_links.py test_cashsync_routes.py
  test_tdcc_client.py test_tdcc_logic.py test_tdcc_session.py test_tdcc_reconcile.py
  test_secret_store.py test_ctbc_client.py test_ctbc_logic.py test_ctbc_routes.py test_esun.py
src/
  components/CashSyncModal.tsx         更新餘額（來源 Chips、憑證表單、現金與卡片兩張表）
  components/TdccReconcileModal.tsx    集保庫存對帳
  components/settings/TdccView.tsx     設定 › 集保 e 存摺（三步）
  pages/pageActions.ts                 canCashSync / tdccReconcileItem
```
