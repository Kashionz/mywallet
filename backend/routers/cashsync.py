"""現金餘額與信用卡帳單同步：從外部來源（永豐交割戶、集保、玉山）更新現金帳戶與卡片負債。

流程跟券商庫存同步一樣：plan（只讀比對）→ 使用者勾選 → apply（寫入）。不變條件寫在
`cash_sync_logic.py` / `card_sync_logic.py` 開頭。

三種來源三種取得方式，但比對與寫入共用同一條路：
- sinopac／tdcc：`GET plan` 當下向來源查；apply 再查一次（payload 只搬意圖）。
- esun（`CREDENTIAL_SOURCES`）：沒有可復用的 session，每次查詢都要密碼。`POST query`
  帶密碼登入一次，把活存與信用卡抓成後端快照（10 分鐘）；plan 與 apply 都用那份快照，
  不再登入第二次。金額仍然是後端自己查的，不信任前端。

雲端 SoT 時：現金走 `POST /api/portfolio/apply`（整包替換：送完整 cash 陣列、stocks
原樣、一次 bump 一次 version）；負債沒有整包端點，逐筆 `PUT/POST /api/liabilities`，
每筆之後 refresh 再取新 version。
"""

from __future__ import annotations

import copy
import time
from datetime import date, timedelta
from typing import Any

from fastapi import APIRouter, Body, HTTPException

import bank_common
import card_sync_logic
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

# 「要使用者先去做一件事」的錯誤碼（bank_common.needs_user）回 428 而不是 502／409
# （前端把 409 一律當成樂觀鎖衝突）


def _source_or_404(source: str) -> None:
    if source not in runtime.CASH_SOURCES:
        raise HTTPException(status_code=404, detail="未知的餘額來源")


def _raise_source_error(exc: runtime.CashSourceError) -> None:
    status = 428 if bank_common.needs_user(exc.code) else 502
    raise HTTPException(status_code=status, detail=str(exc)) from exc


def _fetch_accounts(source: str) -> list[dict[str, Any]]:
    try:
        return runtime.cash_source_accounts(source)
    except runtime.CashSourceError as exc:
        _raise_source_error(exc)
        raise  # unreachable


def _fetch_cards(source: str) -> list[dict[str, Any]]:
    if source not in runtime.CARD_SOURCES:
        return []
    try:
        return runtime.card_source_cards(source)
    except runtime.CashSourceError as exc:
        _raise_source_error(exc)
        raise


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


def _empty_plan(source: str, error: str, code: str | None, extra: dict[str, Any] | None = None) -> dict[str, Any]:
    return {
        "errorExtra": extra or {},
        "ok": False,
        "source": source,
        "sourceLabel": runtime.CASH_SOURCE_LABELS.get(source, source),
        "needsCredentials": source in runtime.CREDENTIAL_SOURCES,
        "error": error,
        "errorCode": code or None,
        "items": [],
        "counts": {},
        "actionable": [],
        "recommended": [],
        "candidates": {},
    }


def _cards(source: str) -> tuple[list[dict[str, Any]] | None, str | None]:
    """信用卡帳單。查不到（CARDS_UNAVAILABLE）時回 (None, 原因)：活存照常比對，
    卡片那一段換成一句說明，而不是整個同步失敗。"""
    if source not in runtime.CARD_SOURCES:
        return [], None
    try:
        return runtime.card_source_cards(source), None
    except runtime.CashSourceError as exc:
        if exc.code != "CARDS_UNAVAILABLE":
            raise
        return None, str(exc)


def _plan(
    source: str,
    accounts: list[dict[str, Any]],
    cards: list[dict[str, Any]] | None,
    cards_error: str | None = None,
) -> dict[str, Any]:
    data = portfolio.load()
    cash = data.get("cash") or []
    lias = data.get("liabilities") or []
    source_links.reconcile({str(c.get("id")) for c in cash})
    source_links.reconcile({str(l.get("id")) for l in lias}, kind="liabilities")
    fxinfo = runtime.rates()
    ignored = set(source_links.load()["ignored"])
    plan = cash_sync_logic.build_cash_plan(
        source,
        accounts,
        cash,
        source_links.links_for(source),
        ignored=ignored,
        rates=fxinfo.get("rates") or {},
        fx_source=str(fxinfo.get("source") or "online"),
        recent_ledger=recent_ledger_cash_ids(),
        bound_elsewhere=source_links.bound_elsewhere(source),
    )
    plan["sourceLabel"] = runtime.CASH_SOURCE_LABELS.get(source, source)
    plan["needsCredentials"] = source in runtime.CREDENTIAL_SOURCES
    # 比對過、數字一致的列：更新「上次同步」時間，讓 UI 的「x 小時前」是真的
    same_ids = [it["cashId"] for it in plan["items"] if it["action"] == "same" and it.get("cashId")]
    if same_ids:
        source_links.touch_synced(same_ids)
    if cards_error:
        plan["cardsError"] = cards_error
    notes = runtime.cash_source_notes(source)
    if notes:
        plan["notes"] = notes
    if source in runtime.CARD_SOURCES and cards is not None:
        card_plan = card_sync_logic.build_card_plan(
            source,
            cards,
            lias,
            source_links.links_for(source, kind="liabilities"),
            ignored=ignored,
            bound_elsewhere=source_links.bound_elsewhere(source, kind="liabilities"),
        )
        same_lias = [it["liabilityId"] for it in card_plan["items"] if it["action"] == "same" and it.get("liabilityId")]
        # 已綁定的卡：記下銀行的本期繳款截止日（待繳提示以它為準）
        now = time.time()
        source_links.note_card_meta(
            {
                it["liabilityId"]: {
                    "paymentDueDate": it.get("paymentDueDate"),
                    "unpostedAmount": it.get("unpostedAmount"),
                    "unpostedAsOf": now if it.get("unpostedAmount") is not None else None,
                    "statementClosingDate": it.get("statementClosingDate"),
                }
                for it in card_plan["items"]
                if it.get("liabilityId")
            }
        )
        if same_lias:
            source_links.touch_synced(same_lias, kind="liabilities")
        plan["cards"] = card_plan
    return plan


@router.get("/api/cash-sync/{source}/plan")
def cash_sync_plan(source: str) -> dict[str, Any]:
    """查來源餘額並與本地比對。只讀。查詢失敗回 ok:false 帶人話訊息與 errorCode。"""
    _source_or_404(source)
    try:
        accounts = runtime.cash_source_accounts(source)
        cards, cards_error = _cards(source)
    except runtime.CashSourceError as exc:
        return _empty_plan(source, str(exc), exc.code)
    return _plan(source, accounts, cards, cards_error)


@router.post("/api/cash-sync/{source}/query")
def cash_sync_query(source: str, body: dict[str, Any] = Body(...)) -> dict[str, Any]:
    """需要密碼的來源（玉山、國泰）：登入一次抓回快照，再回 plan。

    body：`{password, userId?, account?, confirm?, otpChannel?, otp?, trustDevice?}`。`confirm=true` 是使用者對
    「另一個裝置登入中／新裝置」按了確認後的重送。密碼不落地、不 log。
    需要使用者處理的情況回 200 + `ok:false` + `errorCode`（不是 4xx），前端據此分流。
    """
    _source_or_404(source)
    if source not in runtime.CREDENTIAL_SOURCES:
        return cash_sync_plan(source)
    try:
        runtime.bank_query(source, body)
        accounts = runtime.cash_source_accounts(source)
        cards, cards_error = _cards(source)
    except runtime.CashSourceError as exc:
        if bank_common.needs_user(exc.code):
            return _empty_plan(source, str(exc), exc.code, exc.extra)
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    return _plan(source, accounts, cards, cards_error)


@router.post("/api/cash-sync/{source}/apply")
def cash_sync_apply(source: str, body: dict[str, Any] = Body(...)) -> dict[str, Any]:
    """套用勾選的帳戶與卡片。

    body：`{keys, binds?, creates?, cardKeys?, cardBinds?, cardCreates?, version?}`。
    - `keys`／`binds`（key → cashId）／`creates`（key → {institution?, note?}）：現金。
    - `cardKeys`／`cardBinds`（key → liabilityId）／`cardCreates`：卡片負債。
    金額一律以套用當下（或還新鮮的快照）為準，body 裡就算帶了 amount 也不看。
    """
    _source_or_404(source)

    keys = [str(k) for k in body.get("keys")] if isinstance(body.get("keys"), list) else []
    card_keys = [str(k) for k in body.get("cardKeys")] if isinstance(body.get("cardKeys"), list) else []
    if not keys and not card_keys:
        raise HTTPException(status_code=400, detail="沒有選擇要更新的帳戶")

    binds = {str(k): str(v) for k, v in (body.get("binds") or {}).items() if v} if isinstance(body.get("binds"), dict) else {}
    creates = _creates(body.get("creates"), "cash")
    card_binds = {str(k): str(v) for k, v in (body.get("cardBinds") or {}).items() if v} if isinstance(body.get("cardBinds"), dict) else {}
    card_creates = _creates(body.get("cardCreates"), "lia")
    if set(binds) & set(creates) or set(card_binds) & set(card_creates):
        raise HTTPException(status_code=400, detail="同一個帳戶不能同時綁定既有帳戶又建立新帳戶")

    accounts = _fetch_accounts(source) if keys else []
    cards = _fetch_cards(source) if card_keys else []
    acct_by_key = {a["key"]: a for a in accounts}
    card_by_key = {c["key"]: c for c in cards}
    for k in creates:
        creates[k]["institution"] = creates[k]["institution"] or str(acct_by_key.get(k, {}).get("label") or k)
    for k in card_creates:
        card_creates[k]["institution"] = card_creates[k]["institution"] or str(card_by_key.get(k, {}).get("label") or k)

    fxinfo = runtime.rates()
    fx_kwargs = {"rates": fxinfo.get("rates") or {}, "fx_source": str(fxinfo.get("source") or "online")}
    before = portfolio.load()
    cash_before = before.get("cash") or []
    source_links.reconcile({str(c.get("id")) for c in cash_before})
    source_links.reconcile({str(l.get("id")) for l in before.get("liabilities") or []}, kind="liabilities")
    links = source_links.links_for(source)
    card_links = source_links.links_for(source, kind="liabilities")
    elsewhere = source_links.bound_elsewhere(source)
    card_elsewhere = source_links.bound_elsewhere(source, kind="liabilities")

    # 雲端 replace_holdings 對空白 institution 會整批 400；先擋，錯誤才講得清楚
    if keys:
        for c in cash_before:
            if not str(c.get("institution") or "").strip():
                raise HTTPException(status_code=400, detail="有現金帳戶名稱是空白的，請先到帳戶頁補上名稱再同步")

    draft = copy.deepcopy(before)
    try:
        outcome = (
            cash_sync_logic.apply_cash_plan_to_data(
                draft, source, accounts, keys, links, binds=binds, creates=creates, bound_elsewhere=elsewhere, **fx_kwargs
            )
            if keys
            else {"source": source, "updated": [], "created": [], "count": 0}
        )
        card_outcome = (
            card_sync_logic.apply_card_plan_to_data(
                draft, source, cards, card_keys, card_links, binds=card_binds, creates=card_creates, bound_elsewhere=card_elsewhere
            )
            if card_keys
            else {"source": source, "updated": [], "created": [], "count": 0}
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    touched = {u["cashId"] for u in outcome["updated"]}
    created_ids = {c["cashId"] for c in outcome["created"]}
    if draft.get("stocks") != before.get("stocks") or not cash_sync_logic.only_targets_changed(cash_before, draft.get("cash") or [], touched, created_ids):
        raise HTTPException(status_code=500, detail="套用結果動到了目標以外的資料，已中止")

    # 新綁定先以 pending 落地，寫入成功再轉 active（當機或 502 時不會留下孤兒列）
    new_cash_links: list[str] = []
    new_card_links: list[str] = []
    try:
        for key, cid in binds.items():
            if key in keys:
                source_links.bind(cid, source, key, str(acct_by_key[key].get("label") or key))
                new_cash_links.append(cid)
        for c in outcome["created"]:
            source_links.bind(c["cashId"], source, c["key"], str(c.get("label") or c["key"]))
            new_cash_links.append(c["cashId"])
        for key, lid in card_binds.items():
            if key in card_keys:
                source_links.bind(lid, source, key, str(card_by_key[key].get("label") or key), kind="liabilities")
                new_card_links.append(lid)
        for c in card_outcome["created"]:
            source_links.bind(c["liabilityId"], source, c["key"], str(c.get("label") or c["key"]), kind="liabilities")
            new_card_links.append(c["liabilityId"])
    except ValueError as exc:
        # 上面的套用已擋過；這裡是綁定表自己的不變條件（一列一個來源）。寫到一半的先撤掉
        # （原本就綁著這個來源的列不動）
        source_links.drop([cid for cid in new_cash_links if cid not in links])
        source_links.drop([lid for lid in new_card_links if lid not in card_links], kind="liabilities")
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    if runtime.CFG.cloud_ready:
        _cloud_write_cash(body, before, draft, keys, new_cash_links)
        _cloud_write_cards(draft, card_outcome, new_card_links)
    else:

        def apply(d: dict[str, Any]) -> None:
            if keys:
                cash_sync_logic.apply_cash_plan_to_data(
                    d, source, accounts, keys, links, binds=binds, creates=creates, bound_elsewhere=elsewhere, **fx_kwargs
                )
            if card_keys:
                card_sync_logic.apply_card_plan_to_data(
                    d, source, cards, card_keys, card_links, binds=card_binds, creates=card_creates, bound_elsewhere=card_elsewhere
                )

        portfolio.mutate(apply)

    source_links.activate({**{u["cashId"]: u["after"] for u in outcome["updated"]}, **{c["cashId"]: c["after"] for c in outcome["created"]}})
    source_links.activate(
        {**{u["liabilityId"]: u["after"] for u in card_outcome["updated"]}, **{c["liabilityId"]: c["after"] for c in card_outcome["created"]}},
        kind="liabilities",
    )
    card_by_key_all = {str(c.get("key")): c for c in (cards or [])}
    source_links.note_card_meta(
        {
            r["liabilityId"]: {
                "paymentDueDate": card_by_key_all.get(r["key"], {}).get("paymentDueDate"),
                "unpostedAmount": card_by_key_all.get(r["key"], {}).get("unpostedAmount"),
                "unpostedAsOf": time.time() if card_by_key_all.get(r["key"], {}).get("unpostedAmount") is not None else None,
                "statementClosingDate": card_by_key_all.get(r["key"], {}).get("statementClosingDate"),
            }
            for r in card_outcome["updated"] + card_outcome["created"]
        }
    )

    now = time.time()
    source_links.append_log(
        [{"at": now, "source": source, "cashId": u["cashId"], "key": u["key"], "before": u["before"], "after": u["after"], "created": False} for u in outcome["updated"]]
        + [{"at": now, "source": source, "cashId": c["cashId"], "key": c["key"], "before": None, "after": c["after"], "created": True} for c in outcome["created"]]
        + [{"at": now, "source": source, "liabilityId": u["liabilityId"], "key": u["key"], "before": u["before"], "after": u["after"], "created": False} for u in card_outcome["updated"]]
        + [{"at": now, "source": source, "liabilityId": c["liabilityId"], "key": c["key"], "before": None, "after": c["after"], "created": True} for c in card_outcome["created"]]
    )

    snap = runtime.snapshot()
    snap["cashSyncResult"] = outcome
    snap["cardSyncResult"] = card_outcome
    return snap


def _creates(raw: Any, prefix: str) -> dict[str, dict[str, Any]]:
    out: dict[str, dict[str, Any]] = {}
    if not isinstance(raw, dict):
        return out
    for k, spec in raw.items():
        spec = spec if isinstance(spec, dict) else {}
        out[str(k)] = {
            "id": portfolio.new_id(prefix),
            "institution": str(spec.get("institution") or "").strip(),
            "note": str(spec.get("note") or "").strip(),
        }
    return out


def _cloud_write_cash(body: dict[str, Any], before: dict[str, Any], draft: dict[str, Any], keys: list[str], new_links: list[str]) -> None:
    if not keys:
        return
    try:
        cloud_res = runtime.cloud_write(
            "/api/portfolio/apply",
            "POST",
            {"version": runtime.resolve_write_version(body), "stocks": before.get("stocks") or [], "cash": draft.get("cash") or []},
        )
    except HTTPException as exc:
        # 409／400／404：雲端確定沒寫入，綁定可以安全回滾。其他（502、逾時）：不知道有沒有
        # 寫進去，標 unknown 等 pull 對帳。
        if exc.status_code in (400, 404, 409):
            source_links.drop(new_links)
        else:
            source_links.set_state(new_links, "unknown")
        raise
    try:
        runtime.refresh_cache_after_cloud_write(cloud_res)
    except HTTPException:
        source_links.set_state(new_links, "unknown")
        raise


def _cloud_write_cards(draft: dict[str, Any], card_outcome: dict[str, Any], new_links: list[str]) -> None:
    """負債沒有整包端點：逐筆 PUT／POST，每筆之後 refresh 取新 version。"""
    by_id = {str(r.get("id")): r for r in draft.get("liabilities") or []}
    pending = list(new_links)
    try:
        for u in card_outcome["updated"]:
            row = by_id[u["liabilityId"]]
            res = runtime.cloud_write(f"/api/liabilities/{u['liabilityId']}", "PUT", {**row, "version": runtime.cloud_write_version()})
            runtime.refresh_cache_after_cloud_write(res)
        for c in card_outcome["created"]:
            row = by_id[c["liabilityId"]]
            res = runtime.cloud_write("/api/liabilities", "POST", {**row, "version": runtime.cloud_write_version()})
            runtime.refresh_cache_after_cloud_write(res)
            pending.remove(c["liabilityId"]) if c["liabilityId"] in pending else None
    except HTTPException as exc:
        if exc.status_code in (400, 404, 409):
            source_links.drop(pending, kind="liabilities")
        else:
            source_links.set_state(pending, "unknown", kind="liabilities")
        raise


@router.post("/api/cash-sync/links/{cash_id}/unlink")
def cash_sync_unlink(cash_id: str) -> dict[str, Any]:
    """解除現金列的綁定。只動 sidecar，餘額一毛都不變。"""
    source_links.unlink(cash_id)
    return runtime.snapshot()


@router.post("/api/card-sync/links/{liability_id}/unlink")
def card_sync_unlink(liability_id: str) -> dict[str, Any]:
    """解除負債列的綁定。只動 sidecar，餘額不變。"""
    source_links.unlink(liability_id, kind="liabilities")
    return runtime.snapshot()


@router.post("/api/cash-sync/{source}/ignore")
def cash_sync_ignore(source: str, body: dict[str, Any] = Body(...)) -> dict[str, Any]:
    """把來源的某個帳戶（或卡片）設為忽略／取消忽略。不動任何資產。"""
    _source_or_404(source)
    key = str(body.get("key") or "").strip()
    if not key:
        raise HTTPException(status_code=400, detail="缺少 key")
    source_links.set_ignored(key, bool(body.get("ignored", True)))
    return {"ok": True, "key": key, "ignored": bool(body.get("ignored", True))}


@router.post("/api/cash-sync/{source}/forget")
def cash_sync_forget(source: str) -> dict[str, Any]:
    """忘記這個來源存在本機的身分（玉山：身分證字號、網銀使用者名稱）。綁定不動。"""
    _source_or_404(source)
    if source in runtime.CREDENTIAL_SOURCES:
        return {"ok": True, **runtime.bank_connector(source).forget()}
    raise HTTPException(status_code=400, detail="這個來源沒有可忘記的身分")


@router.get("/api/cash-sync/{source}/status")
def cash_sync_status(source: str) -> dict[str, Any]:
    """需要密碼的來源的狀態（有沒有設定過身分、快照還新不新鮮）。沒有任何識別資料。"""
    _source_or_404(source)
    if source in runtime.CREDENTIAL_SOURCES:
        return runtime.bank_connector(source).status()
    return {"configured": True}


@router.get("/api/card-sync/transactions/{liability_id}")
def card_sync_transactions(liability_id: str) -> dict[str, Any]:
    """綁定銀行帳單的卡片負債：最近一次查詢存下的刷卡明細。只讀、只有本機。"""
    return runtime.card_transactions_for(liability_id)


@router.post("/api/card-sync/transactions/{liability_id}/import")
def card_sync_import(liability_id: str, body: dict[str, Any] = Body(default={})) -> dict[str, Any]:
    """勾選的刷卡明細 → 收支的消費紀錄。不改任何餘額。"""
    try:
        return runtime.import_card_transactions(liability_id, body)
    except runtime.CashSourceError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc  # 不用 409：前端把 409 一律當樂觀鎖衝突
