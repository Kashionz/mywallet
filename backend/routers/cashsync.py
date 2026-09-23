"""現金餘額同步：從外部來源（永豐交割戶、之後的集保）更新現金帳戶。

流程跟券商庫存同步一樣：plan（只讀比對）→ 使用者勾選 → apply（在本機**重查**
來源後寫入）。不變條件寫在 `cash_sync_logic.py` 開頭。

雲端 SoT 時的寫入走 `POST /api/portfolio/apply`：它對 cash 是**整包替換**
（沒出現的列會被刪），所以一定送完整的 cash 陣列、stocks 原樣帶上；一次 apply
只 bump 一次 version。寫入前用 `only_targets_changed` 再確認一次除了目標列
什麼都沒變。
"""

from __future__ import annotations

import copy
import time
from datetime import date, timedelta
from typing import Any

from fastapi import APIRouter, Body, HTTPException

import cash_sync_logic
import dividends
import fx_transfers
import liabilities
import portfolio
import runtime
import source_links
import trades

router = APIRouter()

# 近幾天內有流水帳連動的帳戶不預設勾選（交割 T+2 可能還沒反映在銀行端）
RECENT_LEDGER_DAYS = 3


def _source_or_404(source: str) -> None:
    if source not in runtime.CASH_SOURCES:
        raise HTTPException(status_code=404, detail="未知的餘額來源")


def _fetch_accounts(source: str) -> list[dict[str, Any]]:
    try:
        return runtime.cash_source_accounts(source)
    except runtime.CashSourceError as exc:
        # 需要使用者去設定頁驗證（集保 token 死了）用 428，不用 409 —— 前端把 409
        # 一律當成樂觀鎖衝突處理
        status = 428 if exc.code == "TDCC_NEEDS_VERIFICATION" else 502
        raise HTTPException(status_code=status, detail=str(exc)) from exc


def recent_ledger_cash_ids(days: int = RECENT_LEDGER_DAYS) -> set[str]:
    """最近 `days` 天內，交易／換匯／股息／還款有指定到的 cashId。"""
    cutoff = (date.today() - timedelta(days=days)).isoformat()
    out: set[str] = set()

    def recent(row: dict[str, Any]) -> bool:
        return str(row.get("date") or "") >= cutoff

    for row in trades.load().get("trades") or []:
        if recent(row) and row.get("cashId"):
            out.add(str(row["cashId"]))
    for row in fx_transfers.load().get("transfers") or []:
        if recent(row):
            for k in ("fromCashId", "toCashId"):
                if row.get(k):
                    out.add(str(row[k]))
    for row in dividends.load().get("dividends") or []:
        if recent(row) and row.get("cashId"):
            out.add(str(row["cashId"]))
    for row in liabilities.rows():
        if recent(row) and row.get("cashId"):
            out.add(str(row["cashId"]))
    return out


def _plan(source: str, accounts: list[dict[str, Any]]) -> dict[str, Any]:
    data = portfolio.load()
    cash = data.get("cash") or []
    source_links.reconcile({str(c.get("id")) for c in cash})
    links = source_links.links_for(source)
    fxinfo = runtime.rates()
    plan = cash_sync_logic.build_cash_plan(
        source,
        accounts,
        cash,
        links,
        ignored=set(source_links.load()["ignored"]),
        rates=fxinfo.get("rates") or {},
        fx_source=str(fxinfo.get("source") or "online"),
        recent_ledger=recent_ledger_cash_ids(),
    )
    plan["sourceLabel"] = runtime.CASH_SOURCE_LABELS.get(source, source)
    # 比對過、數字一致的列：更新「上次同步」時間，讓 UI 的「x 小時前」是真的
    same_ids = [it["cashId"] for it in plan["items"] if it["action"] == "same" and it.get("cashId")]
    if same_ids:
        source_links.touch_synced(same_ids)
    return plan


@router.get("/api/cash-sync/{source}/plan")
def cash_sync_plan(source: str) -> dict[str, Any]:
    """查來源餘額並與本地現金比對。只讀。查詢失敗回 ok:false 帶人話訊息。"""
    _source_or_404(source)
    try:
        accounts = runtime.cash_source_accounts(source)
    except runtime.CashSourceError as exc:
        return {
            "ok": False,
            "source": source,
            "sourceLabel": runtime.CASH_SOURCE_LABELS.get(source, source),
            "error": str(exc),
            "errorCode": exc.code or None,
            "items": [],
            "counts": {},
            "actionable": [],
            "recommended": [],
            "candidates": {},
        }
    return _plan(source, accounts)


@router.post("/api/cash-sync/{source}/apply")
def cash_sync_apply(source: str, body: dict[str, Any] = Body(...)) -> dict[str, Any]:
    """套用勾選的帳戶。body：`{keys, binds?, creates?, version?}`。

    - `keys`：要寫入的來源 key。
    - `binds`：`key → cashId`，綁到既有列。
    - `creates`：`key → {institution?, note?}`，新增一列（id 由這裡產生）。
    金額一律以套用當下重查的值為準，body 裡就算帶了 amount 也不看。
    """
    _source_or_404(source)

    keys = body.get("keys")
    keys = [str(k) for k in keys] if isinstance(keys, list) else []
    if not keys:
        raise HTTPException(status_code=400, detail="沒有選擇要更新的帳戶")
    raw_binds = body.get("binds") if isinstance(body.get("binds"), dict) else {}
    binds = {str(k): str(v) for k, v in raw_binds.items() if v}
    raw_creates = body.get("creates") if isinstance(body.get("creates"), dict) else {}
    creates: dict[str, dict[str, Any]] = {}
    for k, spec in raw_creates.items():
        spec = spec if isinstance(spec, dict) else {}
        creates[str(k)] = {
            "id": portfolio.new_id("cash"),
            "institution": str(spec.get("institution") or "").strip(),
            "note": str(spec.get("note") or "").strip(),
        }
    if set(binds) & set(creates):
        raise HTTPException(status_code=400, detail="同一個帳戶不能同時綁定既有列又新增一列")

    accounts = _fetch_accounts(source)
    acct_by_key = {a["key"]: a for a in accounts}
    for k in creates:
        if not creates[k]["institution"]:
            creates[k]["institution"] = str(acct_by_key.get(k, {}).get("label") or k)

    fxinfo = runtime.rates()
    before = portfolio.load()
    cash_before = before.get("cash") or []
    source_links.reconcile({str(c.get("id")) for c in cash_before})
    links = source_links.links_for(source)

    # 雲端 replace_holdings 對空白 institution 會整批 400；先擋，錯誤才講得清楚
    for c in cash_before:
        if not str(c.get("institution") or "").strip():
            raise HTTPException(
                status_code=400,
                detail="有現金帳戶名稱是空白的，請先到帳戶頁補上名稱再同步",
            )

    draft = copy.deepcopy(before)
    try:
        outcome = cash_sync_logic.apply_cash_plan_to_data(
            draft,
            source,
            accounts,
            keys,
            links,
            binds=binds,
            creates=creates,
            rates=fxinfo.get("rates") or {},
            fx_source=str(fxinfo.get("source") or "online"),
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    touched = {u["cashId"] for u in outcome["updated"]}
    created_ids = {c["cashId"] for c in outcome["created"]}
    if draft.get("stocks") != before.get("stocks") or not cash_sync_logic.only_targets_changed(
        cash_before, draft.get("cash") or [], touched, created_ids
    ):
        raise HTTPException(status_code=500, detail="套用結果動到了目標以外的資料，已中止")

    # 新綁定先以 pending 落地，寫入成功再轉 active。這樣當機或 502 時不會留下
    # 「雲端有這列、本機不知道它是誰」的孤兒列。
    new_link_ids: list[str] = []
    for key, cid in binds.items():
        if key in keys:
            source_links.bind(cid, source, key, str(acct_by_key[key].get("label") or key))
            new_link_ids.append(cid)
    for c in outcome["created"]:
        source_links.bind(c["cashId"], source, c["key"], str(c.get("label") or c["key"]))
        new_link_ids.append(c["cashId"])

    if runtime.CFG.cloud_ready:
        try:
            cloud_res = runtime.cloud_write(
                "/api/portfolio/apply",
                "POST",
                {
                    "version": runtime.resolve_write_version(body),
                    "stocks": before.get("stocks") or [],
                    "cash": draft.get("cash") or [],
                },
            )
        except HTTPException as exc:
            # 409／400／404：雲端確定沒寫入，綁定可以安全回滾。
            # 其他（502、逾時）：**不知道**有沒有寫進去，標 unknown 等 pull 對帳。
            if exc.status_code in (400, 404, 409):
                source_links.drop(new_link_ids)
            else:
                source_links.set_state(new_link_ids, "unknown")
            raise
        try:
            runtime.refresh_cache_after_cloud_write(cloud_res)
        except HTTPException:
            source_links.set_state(new_link_ids, "unknown")
            raise
    else:
        # 本機 SoT：在鎖裡重做一次，不直接 save(draft)（避免跟別的寫入交錯）
        def apply(d: dict[str, Any]) -> None:
            cash_sync_logic.apply_cash_plan_to_data(
                d,
                source,
                accounts,
                keys,
                links,
                binds=binds,
                creates=creates,
                rates=fxinfo.get("rates") or {},
                fx_source=str(fxinfo.get("source") or "online"),
            )

        portfolio.mutate(apply)

    applied = {u["cashId"]: u["after"] for u in outcome["updated"]}
    applied.update({c["cashId"]: c["after"] for c in outcome["created"]})
    source_links.activate(applied)

    now = time.time()
    source_links.append_log(
        [
            {
                "at": now,
                "source": source,
                "cashId": u["cashId"],
                "key": u["key"],
                "before": u["before"],
                "after": u["after"],
                "created": False,
            }
            for u in outcome["updated"]
        ]
        + [
            {
                "at": now,
                "source": source,
                "cashId": c["cashId"],
                "key": c["key"],
                "before": None,
                "after": c["after"],
                "created": True,
            }
            for c in outcome["created"]
        ]
    )

    snap = runtime.snapshot()
    snap["cashSyncResult"] = outcome
    return snap


@router.post("/api/cash-sync/links/{cash_id}/unlink")
def cash_sync_unlink(cash_id: str) -> dict[str, Any]:
    """解除綁定。只動 sidecar，現金餘額一毛都不變。"""
    source_links.unlink(cash_id)
    return runtime.snapshot()


@router.post("/api/cash-sync/{source}/ignore")
def cash_sync_ignore(source: str, body: dict[str, Any] = Body(...)) -> dict[str, Any]:
    """把來源的某個帳戶設為忽略（或取消忽略）。不動任何資產。"""
    _source_or_404(source)
    key = str(body.get("key") or "").strip()
    if not key:
        raise HTTPException(status_code=400, detail="缺少 key")
    source_links.set_ignored(key, bool(body.get("ignored", True)))
    return {"ok": True, "key": key, "ignored": bool(body.get("ignored", True))}
