# 對外 bot API 設計

讓 Grok 之類的機器人直接記帳與查詢帳務：新增單筆／批次收支、標記固定收支、查詢現金流總結、淨值歷史走勢、近期應繳帳單、待領股息，以及記錄交易與還款。對外只有一個獨立的小 app，網頁與 `/api/agent/*` 仍然只在 tailnet 內。

## 邊界

- **獨立的 app、獨立的 port。** `cloud/app/bot_app.py` 是另一個 FastAPI app，只有健康檢查、`/mcp`、`/v1/*`，以及選配的 OAuth 端點。公網入口只指向它；主服務（`app.main`）不得 Funnel。
- **三套憑證互不相通。** bot token（`mwb_` 開頭，表 `api_token`）只能打 bot app；session 與 agent token 打不到 bot app，bot token 也打不到主服務的任何端點。
- **只做記帳與查詢。** 沒有下單路徑、沒有移除持倉、不派 job、不碰 `/api/portfolio/apply` 與配置目標寫入。券商連線仍然只從本機發出。
- **bot 只能刪改自己建立的紀錄**（表 `bot_record`）。bot 會讀網頁與貼文，被注入指令時損害限於它自己記的那幾筆。例外只有三種，都是記帳本身的語意：標記固定收支的某一期（規則是使用者建的）、將待領股息領取入帳（待領項目可能是使用者建的）、賣出交易指定既有 lot。
- **失敗要報錯。** 輸入不合法、找不到、版本衝突都回錯誤，不回空陣列或 0。
- 讀出去的資料會進 bot 供應商。`summary:read`、`portfolio:read` 不給就讀不到；任何工具都不回帳號、券商憑證、token 或持倉／帳戶的私人備註。

## 模組

| 檔案 | 職責 |
|---|---|
| `bot_store.py` | token、稽核／冪等、「誰建立的」三張表的存取。只 flush 不 commit |
| `bot_registry.py` | `@tool` 登記表、`BotContext`、`BotToolError`。工具模組與傳輸層之間唯一的介面 |
| `bot_tools_ledger.py` | 收支、批次記帳、分類、固定收支、月度／年度現金流總結、資產摘要、淨值歷史走勢、歷史 AI 健檢報告 |
| `bot_tools_portfolio.py` | 現金、持股、交易、股息、待領股息、換匯、負債與還款、近期應繳總覽、唯讀券商成交明細 |
| `bot_dispatch.py` | 驗 token → 查 scope → 限流 → 冪等 → 呼叫 handler → 稽核 |
| `bot_app.py` | 傳輸層：MCP（Streamable HTTP）與 REST，兩者都只呼叫 dispatcher |
| `bot_oauth.py` | OAuth 的純邏輯：回呼主機檢查、行程內的授權碼暫存、PKCE。不碰資料庫 |
| `bot_tokens.py` | 簽發／列出／撤銷 token 的 CLI（`python -m app.bot_tokens`） |

工具模組只 import `bot_registry` 與既有的 store；傳輸層只讀 `TOOLS`。兩邊互不 import。

## 權限

| scope | 能做的事 |
|---|---|
| `ledger:read` | 讀收支（支援年／月／日期區間）、分類、固定收支、月度／年度現金流總結 |
| `ledger:write` | 新增單筆／批次收支與固定收支規則、標記某一期、刪改自己建立的 |
| `summary:read` | 淨資產、整體損益與各類別佔比（不含逐筆持倉）、每日淨值歷史走勢、歷史 AI 健檢報告 |
| `portfolio:read` | 持倉（含報酬率、佔比、當日損益、匯率、再平衡試算、負債到期狀態）、現金、負債、交易／股息／待領股息／換匯／還款紀錄、近期應繳總覽、唯讀券商成交明細，以及各種試算 |
| `portfolio:write` | 記錄交易、股息、待領股息（新增／領取入帳／捨棄）、換匯、還款；新增持股、現金、負債；刪改自己建立的 |

## Dispatcher 的規則

1. `Authorization: Bearer mwb_…`。不存在、已撤銷、格式不對一律 401，不說原因。
2. 工具的 scope 不在 token 上 → `forbidden`。`tools/list` 只列出這把 token 用得到的工具。
3. 寫入工具（`write=True`）才做限流、冪等與稽核：
   - **限流**：每把 token 每分鐘 30 次寫入，超過回 `rate_limited`。行程內計數即可（單一容器）。
   - **冪等**：MCP 走工具參數 `idempotencyKey`（dispatcher 自動加進每個寫入工具的 schema，並在交給 handler 前拿掉），REST 走 `Idempotency-Key` header。同一把 token 同一把鍵重送時回傳第一次的結果，不再執行。沒帶鍵就不去重。
   - **稽核**：handler 成功後寫一列 `bot_action`，並把 `ctx.created` 登記進 `bot_record`。既有 store 會自己 commit，所以稽核列是緊接著的第二筆交易；它失敗時帳已經記了，回的錯誤會明講「請先查詢確認，不要直接重送」。
   - 同一把 token 的寫入在行程內排隊，一次只跑一個，兩個帶同一把鍵的請求才不會都查不到而各執行一次。
4. 每次成功呼叫更新 `last_used_at`。
5. token 所屬使用者的 email 不等於 `ALLOWED_EMAIL` 時同樣 401。
6. 未預期的例外只寫進伺服器 log，對外一律回固定訊息的 `unavailable`。
7. 請求大小（256 KiB）與並行沿用 `body_limit.BodyLimit`。
8. 每次 `call()`（MCP 與 REST）都在 `mywallet.bot.calls` 記一行 INFO：工具名稱（截到 64 字）、token id、結果碼（`ok` 或錯誤碼）。MCP 的工具層錯誤是 HTTP 200，access log 看不出成敗，只能靠這行。**不記參數與回傳內容**（有金額、備註，請求來自公網）。handler 由 `bot_app` 啟動時掛在這個 logger 上，不動 root logger。

錯誤碼與 REST 狀態：`invalid_request` 400、`forbidden`／`not_owned` 403、`not_found` 404、`conflict` 409、`rate_limited` 429、`unavailable` 503。MCP 一律回 `isError: true`，內容是 `{"error": {"code", "message"}}`。

## 傳輸

- `GET /healthz`：不需驗證，只回 `{"ok": true}`。
- `POST /mcp`：無狀態的 JSON-RPC（`initialize`、`ping`、`tools/list`、`tools/call`、`notifications/*`），以 `application/json` 回單一回應；`GET /mcp` 回 405。沒有 `id` 的訊息是通知，永遠不執行工具；不存在的工具回 `isError`（`not_found`）。不引入 MCP SDK，對外入口的相依愈少愈好。
- `GET /v1/tools`、`POST /v1/tools/{name}`：同一批工具的 REST 版，body 就是工具參數。`GET /v1/openapi.json` 由 `TOOLS` 產生。三個都要 token，而且只看得到這把 token 用得到的工具。
- FastAPI 內建的 `/docs`、`/redoc`、`/openapi.json` 關掉。

## OAuth（選配）

grok.com 的自訂連接器沒有貼 bearer token 的欄位，只會走 OAuth 授權碼流程。為了接它，bot app 提供一組最小的 OAuth 端點；`BOT_BASE_URL`（bot app 對外的 HTTPS 網址）沒設定時這些路徑全部是 404。

**不引進第四套憑證。** client_id 是 token 的 id（`bot-xxxxxxxx`），client_secret 是 `mwb_` 明文，換到的 access token 就是同一把 `mwb_` token。所以 scope、限流、稽核、撤銷都跟直接帶 bearer 完全相同；撤銷那把 token，OAuth 發出去的 access token 也一起失效。access token 不會過期，沒有 refresh token。

- `GET /oauth/authorize`：**沒有登入頁，也沒有「按同意」**，只發一張 60 秒內有效、只能用一次的授權碼並轉回 `redirect_uri`。它不查資料庫（不能用來探哪些 token 存在），只認 `response_type=code` 與 PKCE `S256`。
- `POST /oauth/token`：`client_secret_post` 或 `client_secret_basic`。先驗 client（secret 對得上 client_id、token 沒被撤銷），再兌換授權碼；授權碼要綁同一個 client_id、同一個 `redirect_uri`，PKCE 要對得上。不接受 `none`（公開 client）。
- `GET /.well-known/oauth-protected-resource`、`/.well-known/oauth-authorization-server`：中繼資料；401 的 `WWW-Authenticate` 會帶 `resource_metadata` 指過去。不提供動態 client 註冊。

這個流程的取捨要講清楚：

- **安全性完全靠 client_secret。** 授權端點不驗身分，任何人都能要到授權碼；但授權碼本身換不到任何東西。client_secret 本來就等同那把 token，所以沒有比「直接帶 bearer」多開一道門。
- **回呼主機有允許清單**（`BOT_OAUTH_REDIRECT_HOSTS`，預設 `grok.com,x.ai`，含子網域，只收 https）。沒有它，授權端點就是掛在公網上的任意轉址器。接新的 bot 時若被拒，回應與 log 會寫出被拒的主機，把它加進清單。實測 Grok 的回呼是 `https://grok.com/connectors-oauth-exchange-code/`。
- 授權碼存在行程記憶體裡（單一容器，比照限流），上限 200 張；重啟容器只會讓進行中的那一次授權重來。

## 工具

沒給日期時用台灣的今天（`bot_registry.today()`）。金額驗證一律走共用的 `*_logic.parse`，不在工具裡重寫。參數一律 camelCase；不認得的參數直接報錯（拼錯的欄位被悄悄略過，update 會變成「成功但什麼都沒改」）；update 類工具是部分更新，沒給的欄位維持原值。

### `bot_tools_ledger.py`

| 工具 | scope | 說明 |
|---|---|---|
| `list_categories` | ledger:read | 分類清單 |
| `add_category` | ledger:write | 新增分類。不提供刪除 |
| `list_ledger_entries` | ledger:read | 年度、月份、日期區間、分類、關鍵字、支出／收入、筆數上限；附單筆支出與單筆收入合計 |
| `add_ledger_entry` | ledger:write | 一筆支出或單筆收入 |
| `add_ledger_entries` | ledger:write | 批次新增 1～20 筆支出或單筆收入（整批驗證、原子寫入） |
| `update_ledger_entry` | ledger:write | 限自己建立的 |
| `delete_ledger_entry` | ledger:write | 限自己建立的 |
| `list_recurring` | ledger:read | `kind` = income／expense；規則、各期紀錄、尚未處理的期別 |
| `create_recurring_rule` | ledger:write | 新增固定收入或固定支出規則 |
| `update_recurring_rule` | ledger:write | 限自己建立的 |
| `archive_recurring_rule` | ledger:write | 限自己建立的 |
| `resolve_recurring_period` | ledger:write | 把某規則的某一期標成已收／已付／略過。任何規則都可以；產生的紀錄歸這把 token |
| `update_recurring_occurrence` | ledger:write | 限自己建立的 |
| `delete_recurring_occurrence` | ledger:write | 限自己建立的 |
| `get_cashflow_summary` | ledger:read | 單月或整年的現金流總結：合併單筆收支與已處理固定收支、支出分類排行、待處理固定收支 |
| `get_summary` | summary:read | 淨資產、總資產、總負債、整體損益指標、各類別金額與佔比、資料新鮮度。不含逐筆持倉與帳戶名稱 |
| `get_history` | summary:read | 每日淨值與總資產歷史走勢（支援 `days` 與 `daily`／`weekly`／`monthly` 密度）與區間漲跌統計 |
| `list_ai_analyses` | summary:read | 唯讀查詢過去在 App 裡產生的 AI 資產健檢報告（不觸發新分析） |

### `bot_tools_portfolio.py`

寫入工具都要帶 `version`（從 `get_portfolio` 取得）；版本不符回 `conflict`，請 bot 重讀後再試。

| 工具 | scope | 說明 |
|---|---|---|
| `get_portfolio` | portfolio:read | `version`、持股（含 lot id、報酬率、淨損益、佔比、今日損益）、現金、負債（含 `due` 到期狀態）、匯率 `fx`、再平衡試算 `rebalance` |
| `list_trades`／`list_dividends`／`list_fx_transfers`／`list_repayments` | portfolio:read | 各類流水帳（支援年度、日期區間與條件篩選） |
| `list_dividend_rewards` | portfolio:read | 待領股息清單與統計 |
| `create_dividend_reward`／`claim_dividend_reward`／`discard_dividend_reward` | portfolio:write | 待領股息登記、領取入帳（任何待領項目皆可領取，產生的股息紀錄歸這把 token）、捨棄（限自己建立的） |
| `get_upcoming_dues` | portfolio:read | 近期應繳帳單總覽：待繳與即將到期負債、待領股息，以及（若同時有 `ledger:read`）待處理固定收支 |
| `list_broker_deals` | portfolio:read | 唯讀查詢從本機券商 SDK 同步匯入的成交明細（支援代碼、買賣別、日期區間篩選） |
| `preview_trade`／`preview_dividend`／`preview_fx_transfer`／`preview_repayment` | portfolio:read | 試算，不寫入 |
| `record_trade` | portfolio:write | 買進或賣出的**記帳**。賣出必須指定 lot |
| `record_dividend` | portfolio:write | |
| `record_fx_transfer` | portfolio:write | |
| `record_repayment` | portfolio:write | |
| `delete_trade`／`delete_dividend`／`delete_fx_transfer`／`delete_repayment` | portfolio:write | 限自己建立的。刪除紀錄不還原持倉與現金 |
| `add_stock_holding`／`update_stock_holding` | portfolio:write | 更新限自己建立的 |
| `add_cash_account`／`update_cash_account` | portfolio:write | 更新限自己建立的 |
| `add_liability`／`update_liability`／`delete_liability` | portfolio:write | 更新與刪除限自己建立的 |

比既有 store 更嚴的地方：

- 賣出一律要帶 `lotId` 或 `lotAllocations`，整檔只有一批也不自動挑。
- `update_stock_holding` 的批次只能新增或修改，不能拿掉，也不能改代碼；要減少持有只能記一筆賣出。
- 已持有的代碼不能再 `add_stock_holding`，加碼用 `record_trade`。買進時自動新建的持股不算這把 token 所有。
- 記錄賣出把整檔賣完時，該持股會從清單消失。這是記帳的語意，也是 bot 唯一能讓持股不見的路徑。

刻意不提供：移除持股或現金帳戶、修改配置目標、`portfolio/apply`、指令佇列、券商成交匯入（寫入）、觸發新的 AI 分析。

## 部署

`cloud/selfhost/compose.yaml` 多一個 `bot` 服務：同一個映像，指令改成 `uvicorn app.bot_app:app`，只綁 `127.0.0.1:${BOT_PORT:-18757}`，環境變數只有 `DATABASE_URL`、`ALLOWED_EMAIL`、`DEV` 與選配的 `BOT_BASE_URL`、`BOT_OAUTH_REDIRECT_HOSTS`（都不是機密），拿不到 Google OAuth secret、session 金鑰與 agent token 雜湊。公網入口用 Tailscale Funnel 的 **8443** 指到這個 port —— Funnel 是整個連接埠一起公開的，443 已經是主服務的私人 Serve，不能共用。所以 bot 的網址是 `https://<host>:8443/mcp`。步驟與驗收寫在 `docs/selfhost-macos.md` 第 8 節，已在那台 Mac 上實際走過（Funnel、Grok 連接器以 OAuth 連上並記帳）。

token 在容器裡簽發，明文只印一次：

```bash
docker compose exec app python -m app.bot_tokens issue --label grok --scopes ledger:read,ledger:write
docker compose exec app python -m app.bot_tokens list
docker compose exec app python -m app.bot_tokens revoke bot-xxxxxxxx
```

## 測試

- `cloud/test_bot_store.py`：token、冪等、所有權、登記表的約束。
- `cloud/test_bot_tools_ledger.py`、`cloud/test_bot_tools_portfolio.py`：直接呼叫 handler（`cloud/_bottest.py`），不經傳輸層。
- `cloud/test_bot_app.py`：驗證、scope 矩陣、限流、冪等、稽核、MCP 與 REST；bot token 打不到主服務、agent token 與 session 打不到 bot app。`OAuthTest` 驗授權碼流程：沒有 secret 換不到 token、授權碼一次性與過期、PKCE、回呼主機允許清單、未設定 `BOT_BASE_URL` 時全部 404。

四個模組都要列在 `.github/workflows/ci.yml` 的 cloud 清單與 `AGENTS.md` 的指令裡。
