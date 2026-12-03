"""MyWallet 後端服務。

啟動：python main.py
預設監聽 http://127.0.0.1:8756（可在 config.ini 調整）

行情來源：富邦新一代 API 為主，永豐金 Shioaji 為備援。

`cloud.enabled=true` 且 token/base 齊全時：持倉／交易寫入先打雲端（SoT），
成功後再刷新本機 JSON 快取；`cloud.enabled=false` 時行為與純本機相同。

**這個檔案只負責建 app 與掛 router。** 端點在 `routers/`，共用的設定、券商
連線、雲端 proxy 與 snapshot 組裝在 `runtime.py`。
"""

from __future__ import annotations

import sys
import traceback
from contextlib import asynccontextmanager

from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse

import jobs
import local_guard
import redact
import routers
import runtime
import settings

if sys.platform == "win32":
    try:
        sys.stdout.reconfigure(encoding="utf-8")
        sys.stderr.reconfigure(encoding="utf-8")
    except Exception:
        pass


@asynccontextmanager
async def lifespan(_app: FastAPI):
    # 讓 hub 在偵測到連線失效時能自己重登，並在背景跑一次自動登入
    runtime.start_background_login()
    # 指令佇列的執行器。cloud_agent 是純傳輸層，不認得券商邏輯 —— 由這裡把
    # 兩邊接起來（見 jobs.py）。`[cloud] enabled = false` 時 agent 執行緒
    # 根本不會啟動，掛上去也不會有人呼叫。
    runtime.AGENT.set_job_runner(jobs.run)
    # [cloud] enabled = false 時這裡什麼都不會起來，本機行為完全不變
    runtime.AGENT.configure(runtime.CFG)
    yield
    runtime.AGENT.stop()
    runtime.HUB.fubon.logout()
    runtime.HUB.sinopac.logout()


app = FastAPI(title="MyWallet API", version="1.1.0", lifespan=lifespan)


# 最先掛 → 在最裡層（CORS 之內）。沒接住的例外原本由最外層的 ServerErrorMiddleware
# 回 500，那個回應沒有 CORS 標頭，WebView 讀不到就變成 fetch TypeError，畫面上只剩
# 「無法連線到後端」—— 其實後端活著，只是某一行炸了。在這裡接住，前端才看得到原因。
@app.middleware("http")
async def unhandled_errors(request: Request, call_next):
    try:
        return await call_next(request)
    except Exception as exc:  # noqa: BLE001
        traceback.print_exc()
        safe = redact.mask_path(str(exc)[:200])
        return JSONResponse(
            {"detail": f"後端發生未預期的錯誤（{type(exc).__name__}: {safe}）"},
            status_code=500,
        )


# 後加的包在外層。門禁要在 CORS 裡面：preflight 由 CORS 回，門禁回的 403
# 也才會帶 CORS 標頭，前端讀得到 detail。為什麼需要門禁見 local_guard.py。
app.add_middleware(local_guard.LocalGuard)
app.add_middleware(
    CORSMiddleware,
    allow_origins=list(local_guard.ALLOWED_ORIGINS),
    allow_credentials=False,
    allow_methods=["GET", "POST", "PUT", "DELETE"],
    allow_headers=["Content-Type", "Authorization", local_guard.TOKEN_HEADER],
)

routers.install(app)


if __name__ == "__main__":
    import os

    import uvicorn

    # 開發時設 MYWALLET_RELOAD=1，改 .py 就自動重啟後端，
    # 不必為了讓 Python 生效而重建整個 Tauri App
    reload = os.environ.get("MYWALLET_RELOAD") == "1"
    cfg = runtime.CFG
    print(
        f"[mywallet] 後端啟動於 http://{cfg.host}:{cfg.port}"
        + ("（自動重載）" if reload else "")
    )
    if not local_guard.expected_token():
        raise SystemExit(f"[mywallet] 請先設定 {local_guard.TOKEN_ENV}，後端拒絕無權杖啟動")

    if reload:
        # 不是 uvicorn.run(reload=True)：它在 Windows 上重啟 worker 會卡死，
        # 原因見 dev_reload.py
        import dev_reload

        dev_reload.run(
            "main:app",
            host=cfg.host,
            port=cfg.port,
            log_level="warning",
            reload_dirs=[str(settings.BASE_DIR)],
        )
    else:
        uvicorn.run(app, host=cfg.host, port=cfg.port, log_level="warning")
