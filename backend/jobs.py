"""執行從雲端領回來的指令。

## 這是券商邊界的內側

雲端只搬「意圖」（`cloud/app/job_store.py`），真正碰券商的是這裡 —— 用的是
本機的憑證、本機的 SDK，跟使用者自己按下「券商同步」走**完全同一條路徑**。
不另外寫一份「遠端版的同步」，因為兩份遲早會分岔，而分岔的那一天是在
`sync.py` 的不變條件上分岔。

## 移除持倉的路徑在這裡不存在

`sync_apply` 的 `removeSymbols` 一律不傳。雲端那一側已經擋掉了
（`payload.removeSymbols` → 400），這裡是第二道 —— 照 `sync.py` 的既有原則
（CLAUDE.md 規則 3）：**會讓持倉變少的路徑要有好幾道保險，而且每一道都要
自己站得住腳**，不能靠「上游應該擋過了」。

## 錯誤訊息會被使用者直接看到

丟出去的例外訊息會原樣寫進 job 的 `error`，然後顯示在遠端瀏覽器上。
所以是人話，不是 traceback（例：元大 `0112` → 「無此權限使用此功能」）。
"""

from __future__ import annotations

from typing import Any

from fastapi import HTTPException


class JobFailed(RuntimeError):
    """執行失敗。訊息會原樣回報給雲端，使用者看得到。"""


def run(kind: str, payload: dict[str, Any]) -> dict[str, Any]:
    """由 `cloud_agent` 在背景執行緒呼叫。回傳的 dict 會存進 job 的 `result`。

    **延後 import `routers`**：`routers` 會 import `runtime`，而 `runtime` 在
    模組層就會建立券商 hub。在 import 時就把這條鏈拉起來會讓
    `import jobs` 變成一件有副作用的事。
    """
    from routers import providers
    from remote_sync_contract import EXTENDED_JOB_KINDS

    if kind in EXTENDED_JOB_KINDS:
        from remote_sync_jobs import run as run_extended
        return _unwrap(lambda: run_extended(kind, payload))

    provider = str(payload.get("provider") or "")

    if kind == "sync.plan":
        plan = _unwrap(lambda: providers.sync_plan(provider))
        if not plan.get("ok"):
            # 券商回報的失敗（沒登入、權限沒開）也是失敗，不要回一個
            # ok=false 的「成功」讓遠端自己去看 error 欄位
            raise JobFailed(str(plan.get("error") or "查詢庫存失敗"))
        # `positions` 是券商回報的原始明細，前端沒有用到 —— 不搬上雲端。
        # 少存一份不需要的持倉資料，job 列表也不會變成幾百 KB。
        return {k: v for k, v in plan.items() if k != "positions"}

    if kind == "sync.apply":
        symbols = payload.get("symbols")
        symbols = [str(s) for s in symbols] if isinstance(symbols, list) else []
        if not symbols:
            raise JobFailed("沒有選擇要同步的項目")

        snap = _unwrap(
            lambda: providers.sync_apply(
                provider,
                {
                    "symbols": symbols,
                    "importDividends": bool(payload.get("importDividends")),
                    # **removeSymbols 永遠不傳。** 見檔案開頭。
                },
            )
        )
        # 只回同步結果，不回整份 snapshot —— 遠端瀏覽器本來就會重新抓一次
        # snapshot（它要的是雲端算出來的市值），把幾十 KB 的快照存進 job
        # 只是讓同一份資料有兩個來源，而它們會不一致。
        return {"syncResult": snap.get("syncResult")}

    raise JobFailed(f"不認得的指令：{kind}")


def _unwrap(call) -> dict[str, Any]:
    """把 FastAPI 的 HTTPException 轉成人話。

    這些 handler 平常是 HTTP 端點，錯誤靠 status code + detail 表達。從指令
    佇列呼叫時沒有 HTTP 那一層，`detail` 才是使用者要看的那一行。
    """
    try:
        return call()
    except HTTPException as exc:
        raise JobFailed(str(exc.detail)) from exc
