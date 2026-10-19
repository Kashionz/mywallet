"""遠端同步意圖的白名單；只有純驗證，不碰憑證、SDK 或檔案。"""
from __future__ import annotations

from typing import Any

EXTENDED_JOB_KINDS = (
    "quotes.refresh", "cash.plan", "cash.apply", "tdcc.reconcile", "tdcc.map",
    "binance.status", "binance.plan", "binance.apply", "deals.sync",
    "card.transactions", "card.import",
)
JOB_KINDS = ("sync.plan", "sync.apply", *EXTENDED_JOB_KINDS)
# 現金餘額來源的唯一一份清單：本機 runtime 與雲端 job_store 都讀這裡
CASH_SOURCES = ("sinopac", "fubon", "tdcc", "esun", "cathay")


def clean_payload(kind: str, raw: Any) -> dict[str, Any]:
    """拒絕憑證與額外欄位；金額仍由 Windows 查回的結果決定。"""
    if kind not in EXTENDED_JOB_KINDS:
        raise ValueError("不認得的同步指令")
    if not isinstance(raw, dict):
        raise ValueError("同步參數必須是物件")
    allowed: dict[str, tuple[str, ...]] = {
        "cash.plan": ("source",),
        "cash.apply": ("source", "keys", "cardKeys", "version"),
        "tdcc.map": ("map",),
        "binance.apply": ("symbols", "costs", "version"),
        "card.transactions": ("liabilityId",),
        "card.import": ("liabilityId", "ids", "category", "version"),
    }
    if set(raw) - set(allowed.get(kind, ())):
        raise ValueError("遠端同步不接受憑證、移除、綁定或其他額外參數；請在 Windows 操作")
    out = dict(raw)
    if kind.startswith("cash.") and out.get("source") not in CASH_SOURCES:
        raise ValueError("未知的現金同步來源")
    for name in ("keys", "cardKeys", "symbols", "ids"):
        if name not in out:
            continue
        values = out[name]
        if not isinstance(values, list) or len(values) > 200 or any(
            not isinstance(x, str) or not x.strip() or len(x) > 160 for x in values
        ):
            raise ValueError("同步項目必須是最多 200 筆的字串清單")
        out[name] = list(dict.fromkeys(values))
    if kind in ("cash.apply", "binance.apply", "card.import"):
        version = out.get("version")
        if type(version) is not int or version < 1:
            raise ValueError("請重新讀取資料版本後再套用同步")
        if not any(out.get(name) for name in ("keys", "cardKeys", "symbols", "ids")):
            raise ValueError("沒有選擇要同步的項目")
    if kind == "binance.apply":
        costs = out.get("costs", {})
        if not isinstance(costs, dict) or len(costs) > 200 or any(
            k not in out.get("symbols", []) or type(v) not in (int, float) or
            not 0 <= v < 1e15 for k, v in costs.items()
        ):
            raise ValueError("買入成本必須是選定幣種的有效非負數")
        out["costs"] = dict(costs)
    if kind == "tdcc.map":
        mapping = out.get("map")
        if not isinstance(mapping, dict) or len(mapping) > 100 or any(
            not isinstance(k, str) or not 1 <= len(k) <= 32 or
            not isinstance(v, str) or len(v) > 32 for k, v in mapping.items()
        ):
            raise ValueError("集保券商對應格式錯誤")
    if kind.startswith("card."):
        if not isinstance(out.get("liabilityId"), str) or not 1 <= len(out["liabilityId"]) <= 100:
            raise ValueError("缺少信用卡負債識別碼")
    if kind == "card.import" and (not isinstance(out.get("category"), str) or not 1 <= len(out["category"]) <= 100):
        raise ValueError("請選擇有效的收支分類")
    return out
