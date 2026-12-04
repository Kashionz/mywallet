"""端點依領域拆成幾個 router，`main.py` 只負責掛上去。

| 模組 | 管什麼 |
|---|---|
| `system` | 健康檢查、狀態、設定、snapshot / refresh / quote、歷史、券商清單、debug |
| `providers` | 券商登入登出、庫存同步（plan / apply） |
| `stocks` | 持股 CRUD、目標配置 |
| `cash` | 現金帳戶 CRUD |
| `cashsync` | 現金餘額同步（永豐交割戶、集保）：plan / apply / 綁定 |
| `epassbook` | 集保 e 存摺的連線、OTP、狀態（模組是 `tdcc.py`） |
| `debt` | 負債 CRUD、還款流水帳 |
| `ledger` | 消費紀錄、交易紀錄、已領股息、換匯／轉帳 |
| `export` | 資料匯出：把前端組好的檔案存到「下載」資料夾（不讀、不改資料） |
| `profile` | 使用者個人資料（顯示名稱＋頭像），雲端同步時以雲端為 SoT |

**檔名刻意跟 `backend/` 底下的同名模組錯開**（`debt` 不叫 `liabilities`、
`ledger` 不叫 `trades`）。Python 3 的絕對 import 其實不會搞混
（`routers.debt` 與 `liabilities` 是兩個不同的 key），但讀 code 的人會 ——
`routers/liabilities.py` 裡出現 `import liabilities` 只會讓人停下來想三秒。

所有 router 共用的東西在 `runtime.py`，而且**一律用 `runtime.xxx()` 屬性存取**，
理由見那個檔案開頭。
"""

from fastapi import FastAPI

from . import (
    cash,
    cashsync,
    debt,
    epassbook,
    export,
    insights,
    ledger,
    profile,
    providers,
    stocks,
    system,
)

# 掛載順序不影響行為（路徑沒有重疊），排成跟上表一樣方便對照
ROUTERS = (
    system.router,
    providers.router,
    stocks.router,
    cash.router,
    cashsync.router,
    epassbook.router,
    debt.router,
    ledger.router,
    insights.router,
    export.router,
    profile.router,
)


def install(app: FastAPI) -> None:
    for router in ROUTERS:
        app.include_router(router)
