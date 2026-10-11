"""負債（貸款／信用卡）與還款流水帳。

負債**不進 total** —— 總資產仍是股票 + 現金，負債另算 `totals.netWorth`。
還款是記帳：扣現金、減負債餘額，**不會對任何金融機構送出指令**。

檔名叫 `debt` 而不是 `liabilities`，是為了跟 `backend/liabilities.py`（本機
JSONL 適配器）在讀 code 時區分得開 —— 這裡是路由，那裡是儲存層。
"""

from __future__ import annotations

from datetime import date
from typing import Any

from fastapi import APIRouter, Body, HTTPException

import liabilities
import liability_logic
import portfolio
import runtime
import source_links

router = APIRouter()


def _check_cash_link(item: dict[str, Any]) -> None:
    """扣款帳戶幣別必須等於負債幣別。**設定當下就擋**，不要等到記還款才失敗。"""
    try:
        liability_logic.check_cash_link(portfolio.load(), item)
    except liability_logic.LiabilityError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


# --------------------------------------------------------------------------
# 雲端舊版會丟掉的欄位，寫入後補回本機
# --------------------------------------------------------------------------
#
# 這三個 helper 是 schema 漂移的急救。**雲端 schema ≥ 2 之後可以整段移除** ——
# 那一版起 `dueAckDate` 與 `termMonths` 都會原樣存回來（見
# `cloud/app/schema.py` 的版本紀錄）。在那之前拿掉的話，症狀是「按了忽略
# 本期沒反應」「期數存了又變回 0」。
#
# 判斷雲端跑的是哪個版本不必用猜的：`GET /api/status` 的 `cloud.cloudSchema`
# 會顯示，落後時前端也會跳橫幅（見 `cloud_agent.schema_drift`）。
# 確認線上已經 ≥ 2 之後，這段連同 `portfolio.merge_liability_acks` 一起拿掉。


def _set_local_due_ack(liability_id: str, due_ack_date: str) -> None:
    """把「忽略本期」截止日寫進本機 portfolio 快取。

    雲端舊版會丟掉 `dueAckDate`（回 200 但欄位沒了）。寫入後 pull 回來
    也是空的，提示看起來「按了沒反應」。這裡強制補回本機；agent pull 會
    用 `merge_liability_acks` 在雲端仍缺欄時保留它。
    """
    ack = str(due_ack_date or "").strip()
    if not ack:
        return

    def apply(d: dict[str, Any]) -> None:
        for row in d.get("liabilities") or []:
            if str(row.get("id") or "") == liability_id:
                row["dueAckDate"] = ack
                return

    portfolio.mutate(apply)


def _set_local_term_months(liability_id: str, term_months: Any) -> None:
    """把剩餘期數寫進本機快取。

    與 dueAckDate 同一類問題：雲端尚未部署 `term_months` 時，寫入看似成功，
    pull 回來沒有這個鍵，期數又變回 0。
    """
    try:
        term = max(0, min(600, int(float(term_months if term_months is not None else 0))))
    except (TypeError, ValueError):
        term = 0

    def apply(d: dict[str, Any]) -> None:
        for row in d.get("liabilities") or []:
            if str(row.get("id") or "") == liability_id:
                row["termMonths"] = term
                return

    portfolio.mutate(apply)


def _patch_local_liability_cloud_gaps(liability_id: str, body: dict[str, Any]) -> None:
    """雲端寫入後，把舊版會丟掉的欄位補回本機。"""
    if body.get("dueAckDate"):
        _set_local_due_ack(liability_id, str(body.get("dueAckDate") or ""))
    if "termMonths" in body:
        _set_local_term_months(liability_id, body.get("termMonths"))


# --------------------------------------------------------------------------
# 負債
# --------------------------------------------------------------------------


@router.post("/api/liabilities")
def create_liability(body: dict[str, Any] = Body(...)) -> dict[str, Any]:
    if runtime.CFG.cloud_ready:
        payload = {**body, "version": runtime.resolve_write_version(body)}
        cloud_res = runtime.cloud_write("/api/liabilities", "POST", payload)
        snap = runtime.snapshot_after_cloud(cloud_res)
        # 新建後 id 在雲端產生；從回應裡找剛寫入的那筆補 termMonths
        if "termMonths" in body and isinstance(cloud_res, dict):
            for row in cloud_res.get("liabilities") or []:
                if not isinstance(row, dict):
                    continue
                if str(row.get("institution") or "").strip() != str(
                    body.get("institution") or ""
                ).strip():
                    continue
                lid = str(row.get("id") or "")
                if lid:
                    _patch_local_liability_cloud_gaps(lid, body)
                    return runtime.snapshot()
        return snap

    item = portfolio.normalize_liability(body)
    if not item["institution"]:
        raise HTTPException(status_code=400, detail="負債名稱不可空白")
    _check_cash_link(item)
    portfolio.mutate(lambda d: d.setdefault("liabilities", []).append(item))
    return runtime.snapshot()


@router.put("/api/liabilities/{liability_id}")
def update_liability(liability_id: str, body: dict[str, Any] = Body(...)) -> dict[str, Any]:
    if runtime.CFG.cloud_ready:
        payload = {**body, "version": runtime.resolve_write_version(body)}
        cloud_res = runtime.cloud_write(f"/api/liabilities/{liability_id}", "PUT", payload)
        runtime.refresh_cache_after_cloud_write(cloud_res)
        # 雲端若尚未部署 dueAckDate / termMonths，pull 會洗掉 —— 本機補上
        _patch_local_liability_cloud_gaps(liability_id, body)
        return runtime.snapshot()

    item = portfolio.normalize_liability(body, existing_id=liability_id)
    if not item["institution"]:
        raise HTTPException(status_code=400, detail="負債名稱不可空白")
    _check_cash_link(item)
    found = {"hit": False}

    def apply(d: dict[str, Any]) -> None:
        rows = d.setdefault("liabilities", [])
        for i, l in enumerate(rows):
            if l.get("id") == liability_id:
                rows[i] = liability_logic.start_due_tracking(item, l, date.today())
                found["hit"] = True
                return

    portfolio.mutate(apply)
    if not found["hit"]:
        raise HTTPException(status_code=404, detail="找不到該負債")
    return runtime.snapshot()


@router.delete("/api/liabilities/{liability_id}")
def delete_liability(
    liability_id: str, body: dict[str, Any] | None = Body(None)
) -> dict[str, Any]:
    """刪負債**保留**既有還款紀錄 —— 紀錄有 liabilityName 快照，仍讀得懂。
    與刪股票不刪交易紀錄一致。"""
    proxied = runtime.proxy_write(
        f"/api/liabilities/{liability_id}", "DELETE", body, version_only=True
    )
    if proxied is not None:
        source_links.unlink(liability_id, kind="liabilities")
        return runtime.snapshot()

    portfolio.mutate(
        lambda d: d.__setitem__(
            "liabilities",
            [l for l in (d.get("liabilities") or []) if l.get("id") != liability_id],
        )
    )
    source_links.unlink(liability_id, kind="liabilities")
    return runtime.snapshot()


# --------------------------------------------------------------------------
# 還款紀錄
# --------------------------------------------------------------------------


@router.get("/api/liabilities")
def list_repayments(limit: int = 0) -> dict[str, Any]:
    return liabilities.load(limit=limit)


@router.post("/api/repayments/preview")
def preview_repayment(body: dict[str, Any] = Body(...)) -> dict[str, Any]:
    try:
        return liabilities.preview(body)
    except liabilities.LiabilityError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.post("/api/repayments")
def create_repayment(body: dict[str, Any] = Body(...)) -> dict[str, Any]:
    proxied = runtime.proxy_write(
        "/api/repayments", "POST", body, result_key="repaymentResult"
    )
    if proxied is not None:
        return proxied

    try:
        outcome = liabilities.record(body)
    except liabilities.LiabilityError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    snapshot = runtime.snapshot()
    snapshot["repaymentResult"] = outcome
    return snapshot


@router.put("/api/repayments/{repayment_id}")
def edit_repayment(repayment_id: str, body: dict[str, Any] = Body(...)) -> dict[str, Any]:
    proxied = runtime.proxy_write(
        f"/api/repayments/{repayment_id}", "PUT", body, result_key="repaymentResult"
    )
    if proxied is not None:
        return proxied

    try:
        outcome = liabilities.update(repayment_id, body)
    except liabilities.LiabilityError as exc:
        code = 404 if "找不到" in str(exc) else 400
        raise HTTPException(status_code=code, detail=str(exc)) from exc
    snapshot = runtime.snapshot()
    snapshot["repaymentResult"] = outcome
    return snapshot


@router.delete("/api/repayments/{repayment_id}")
def remove_repayment(repayment_id: str) -> dict[str, Any]:
    """只刪流水，**不還原現金與負債餘額**（與 trades / fx 一致）。"""
    proxied = runtime.proxy_ledger_delete(
        f"/api/repayments/{repayment_id}",
        repayment_id,
        lambda: liabilities.delete(repayment_id),
    )
    if proxied is not None:
        return proxied

    try:
        return liabilities.delete(repayment_id)
    except liabilities.LiabilityError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
