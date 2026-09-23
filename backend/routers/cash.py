"""現金帳戶 CRUD。"""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Body, HTTPException

import portfolio
import runtime
import source_links

router = APIRouter()


@router.post("/api/cash")
def create_cash(body: dict[str, Any] = Body(...)) -> dict[str, Any]:
    proxied = runtime.proxy_write("/api/cash", "POST", body)
    if proxied is not None:
        return proxied

    item = portfolio.normalize_cash(body)
    if not item["institution"]:
        raise HTTPException(status_code=400, detail="帳戶名稱不可空白")
    portfolio.mutate(lambda d: d["cash"].append(item))
    return runtime.snapshot()


@router.put("/api/cash/{cash_id}")
def update_cash(cash_id: str, body: dict[str, Any] = Body(...)) -> dict[str, Any]:
    proxied = runtime.proxy_write(f"/api/cash/{cash_id}", "PUT", body)
    if proxied is not None:
        return proxied

    item = portfolio.normalize_cash(body, existing_id=cash_id)
    found = {"hit": False}

    def apply(d: dict[str, Any]) -> None:
        for i, c in enumerate(d["cash"]):
            if c.get("id") == cash_id:
                d["cash"][i] = item
                found["hit"] = True
                return

    portfolio.mutate(apply)
    if not found["hit"]:
        raise HTTPException(status_code=404, detail="找不到該帳戶")
    return runtime.snapshot()


@router.delete("/api/cash/{cash_id}")
def delete_cash(cash_id: str, body: dict[str, Any] | None = Body(None)) -> dict[str, Any]:
    proxied = runtime.proxy_write(f"/api/cash/{cash_id}", "DELETE", body, version_only=True)
    if proxied is not None:
        # 綁定是本機 sidecar，雲端不知道它；列刪掉了綁定要跟著走
        source_links.unlink(cash_id)
        return runtime.snapshot()

    portfolio.mutate(
        lambda d: d.__setitem__("cash", [c for c in d["cash"] if c.get("id") != cash_id])
    )
    source_links.unlink(cash_id)
    return runtime.snapshot()
